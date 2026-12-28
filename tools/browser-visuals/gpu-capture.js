/**
 * Serialized into the dedicated page. The page's timers are exact where the helper's are not, so the page paces
 * the frames: the helper says how long until its next frame is due (`options.wait`), and the newest finished
 * picture is handed over then.
 *
 * Reading pixels back from the GPU waits for the GPU's own thread, about one display frame each time, so while a
 * feed asks, pictures are sampled on its frame period whether a request waits or not, and the reading is kept off
 * the page's thread: the page hands a copy of the canvas to a worker, which scales it for every feed and reads
 * all of them back at once. Sampling ends LINGER_MS after a feed's last request; at most FLYING copies are on
 * their way.
 *
 * A page without workers reads back on its own thread behind GPU fences, bounded by the slot's BUFFERS.
 */
export async function gpuCapture(options, source, view, valid = () => true) {
  const BUFFERS = 6, LINGER_MS = 100, FLYING = 3, SILENT_MS = 3000;
  const dispose = (slot) => {
    slot.disposed = true;
    if (!slot.gl) return;
    for (const item of slot.pending) slot.gl.deleteSync(item.sync);
    slot.pending.length = 0;
    slot.gl.getExtension('WEBGL_lose_context')?.loseContext();
  };
  const stopSampler = () => {
    const sampler = view?.__tyclabGpuSampler;
    if (!sampler) return;
    sampler.dead = true;
    sampler.worker.onerror = sampler.worker.onmessage = null;
    sampler.worker.terminate(); globalThis.URL.revokeObjectURL(sampler.url);
    delete view.__tyclabGpuSampler;
  };
  const clear = () => {
    for (const slot of view?.__tyclabGpuCaptures?.values() || []) dispose(slot);
    if (view) delete view.__tyclabGpuCaptures;
    stopSampler();
  };
  if (options.mode === 'cleanup') { clear(); return null; }
  const { width, height, fit } = options;
  if (!options.visible) { clear(); return { ok: true, width, height, data: new Array(width * height * 3).fill(0) }; }
  if (typeof globalThis.WebGL2RenderingContext !== 'function') return null;
  // Recover on this pull, before a failed capture would put the feed back into retry backoff.
  // Never keep restarting a worker that cannot deliver its first picture.
  const prior = view.__tyclabGpuSampler;
  if (prior?.flying >= FLYING && performance.now() - prior.heard > SILENT_MS) {
    if (!prior.delivered) view.__tyclabGpuNoWorker = 'silent';
    clear();
  }
  const cache = view.__tyclabGpuCaptures ??= new Map(), key = `${width}x${height}:${fit}`;
  let slot = cache.get(key);
  if (slot && (slot.source !== source || slot.sourceWidth !== source.width || slot.sourceHeight !== source.height || slot.gl?.isContextLost())) {
    dispose(slot); cache.delete(key); slot = null;
  }
  const threaded = !view.__tyclabGpuNoWorker && ['Worker', 'OffscreenCanvas', 'createImageBitmap'].every((name) => typeof globalThis[name] === 'function');
  if (!slot && cache.size >= 4) { for (const entry of cache.values()) dispose(entry); cache.clear(); }
  if (!slot && threaded) {
    slot = { id: view.__tyclabGpuSlots = (view.__tyclabGpuSlots || 0) + 1, key, width, height, fit, ready: null, taken: -Infinity, wantedUntil: 0, disposed: false, request: null,
      source, sourceWidth: source.width, sourceHeight: source.height };
    cache.set(key, slot);
  }
  if (!slot) {
    const canvas = globalThis.document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false });
    if (!gl) return null;
    try {
      const shader = (type, text) => {
        const result = gl.createShader(type); gl.shaderSource(result, text); gl.compileShader(result);
        if (!gl.getShaderParameter(result, gl.COMPILE_STATUS)) throw new Error('Capture shader unavailable');
        return result;
      };
      const vertex = shader(gl.VERTEX_SHADER, '#version 300 es\nin vec2 position;in vec2 uv;out vec2 tex;void main(){tex=uv;gl_Position=vec4(position,0.,1.);}');
      const fragment = shader(gl.FRAGMENT_SHADER, '#version 300 es\nprecision mediump float;uniform sampler2D image;in vec2 tex;out vec4 colour;void main(){colour=texture(image,tex);}');
      const program = gl.createProgram(); gl.attachShader(program, vertex); gl.attachShader(program, fragment); gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('Capture program unavailable');
      gl.deleteShader(vertex); gl.deleteShader(fragment); gl.useProgram(program);
      const vertices = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
      for (const [name, offset] of [['position', 0], ['uv', 8]]) {
        const at = gl.getAttribLocation(program, name); gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 16, offset);
      }
      const texture = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, texture);
      for (const [parameter, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, parameter, value);
      const buffers = Array.from({ length: BUFFERS }, () => {
        const buffer = gl.createBuffer(); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
        gl.bufferData(gl.PIXEL_PACK_BUFFER, width * height * 4, gl.STREAM_READ); return buffer;
      });
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      slot = { gl, vertices, buffers, rgba: new Uint8Array(width * height * 4), pending: [], ready: null, taken: -Infinity, nextStart: -Infinity, wantedUntil: 0, sampler: null, disposed: false, request: null,
        source, sourceWidth: source.width, sourceHeight: source.height };
      cache.set(key, slot);
    } catch { gl.getExtension('WEBGL_lose_context')?.loseContext(); return null; }
  }
  if (slot.request) return slot.request;
  const current = () => !slot.disposed && !slot.gl?.isContextLost() && source.isConnected && source.width === slot.sourceWidth && source.height === slot.sourceHeight && view.querySelector(options.page?.canvas ?? '.visualizer-layer__canvas') === source && valid();
  const fresh = (now, due) => {
    if (slot.ready && now - slot.ready.at >= 250) { if (slot.gl) slot.buffers.push(slot.ready.buffer); slot.ready = null; }
    return now >= due && slot.ready && slot.ready.at > slot.taken;
  };
  if (!slot.gl) {
    // Runs in the worker: one upload of the canvas copy, one scaled drawing per feed stacked in one small canvas, one readback.
    const work = () => {
      let gl = null, canvas = null;
      globalThis.onmessage = ({ data: { at, bitmap, jobs } }) => {
        try {
          if (!gl) {
            canvas = new globalThis.OffscreenCanvas(1, 1);
            gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false });
            const shader = (type, text) => {
              const result = gl.createShader(type); gl.shaderSource(result, text); gl.compileShader(result);
              if (!gl.getShaderParameter(result, gl.COMPILE_STATUS)) throw new Error('Capture shader unavailable');
              return result;
            };
            const program = gl.createProgram();
            gl.attachShader(program, shader(gl.VERTEX_SHADER, '#version 300 es\nin vec2 position;in vec2 uv;out vec2 tex;void main(){tex=uv;gl_Position=vec4(position,0.,1.);}'));
            gl.attachShader(program, shader(gl.FRAGMENT_SHADER, '#version 300 es\nprecision mediump float;uniform sampler2D image;in vec2 tex;out vec4 colour;void main(){colour=texture(image,tex);}'));
            gl.linkProgram(program);
            if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('Capture program unavailable');
            gl.useProgram(program); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
            for (const [name, offset] of [['position', 0], ['uv', 8]]) {
              const index = gl.getAttribLocation(program, name); gl.enableVertexAttribArray(index); gl.vertexAttribPointer(index, 2, gl.FLOAT, false, 16, offset);
            }
            gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
            for (const [parameter, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, parameter, value);
          }
          const wide = Math.max(...jobs.map((job) => job.width)), tall = jobs.reduce((sum, job) => sum + job.height, 0);
          if (canvas.width !== wide || canvas.height !== tall) { canvas.width = wide; canvas.height = tall; }
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
          gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
          let bottom = 0;
          for (const job of jobs) {
            const scale = (job.fit === 'contain' ? Math.min : Math.max)(job.width / bitmap.width, job.height / bitmap.height);
            const x = bitmap.width * scale / job.width, y = bitmap.height * scale / job.height;
            gl.viewport(0, bottom, job.width, job.height);
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-x, -y, 0, 1, x, -y, 1, 1, -x, y, 0, 0, x, y, 1, 0]), gl.STREAM_DRAW);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            bottom += job.height;
          }
          const rgba = new Uint8Array(wide * tall * 4);
          gl.readPixels(0, 0, wide, tall, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
          bitmap.close(); bottom = 0;
          const pictures = jobs.map((job) => {
            const data = new Uint8Array(job.width * job.height * 3);
            for (let row = 0; row < job.height; row++) for (let column = 0; column < job.width; column++) {
              const from = ((bottom + job.height - 1 - row) * wide + column) * 4, to = (row * job.width + column) * 3;
              data[to] = rgba[from]; data[to + 1] = rgba[from + 1]; data[to + 2] = rgba[from + 2];
            }
            bottom += job.height;
            return { id: job.id, data };
          });
          globalThis.postMessage({ at, pictures }, pictures.map((picture) => picture.data.buffer));
        } catch { bitmap.close(); globalThis.postMessage({ at, failed: true }); }
      };
    };
    // A worker that fails to start falls back to the page for the rest of this view.
    const unthreaded = (why) => {
      view.__tyclabGpuNoWorker = why; stopSampler();
      for (const [name, entry] of [...cache]) if (!entry.gl) { entry.disposed = true; cache.delete(name); }
    };
    const sample = async (sampler) => {
      try {
        for (;;) {
          const now = performance.now();
          const wanted = [...cache.values()].filter((entry) => !entry.gl && !entry.disposed && entry.source === source && now < entry.wantedUntil && entry.current());
          if (sampler.dead || !wanted.length) return;
          const period = Math.min(...wanted.map((entry) => entry.period));
          if (now >= sampler.nextStart && sampler.flying < FLYING) {
            if (!sampler.flying) sampler.heard = now; // Idle time says nothing about the worker.
            sampler.flying++;
            const jobs = wanted.map((entry) => ({ id: entry.id, width: entry.width, height: entry.height, fit: entry.fit }));
            globalThis.createImageBitmap(source).then((bitmap) => {
              if (sampler.dead) { bitmap.close(); return; }
              try { sampler.worker.postMessage({ at: now, bitmap, jobs }, [bitmap]); }
              catch { bitmap.close(); unthreaded('failed'); }
            }, () => { sampler.flying--; });
            // On the period's own grid, so a late pass does not slow the rate; more than half a period late starts a new grid.
            sampler.nextStart = Math.max(sampler.nextStart + period, now + period / 2);
          }
          await new Promise((resolve) => globalThis.setTimeout(resolve, Math.max(1, sampler.nextStart - now)));
        }
      } finally { sampler.loop = null; }
    };
    slot.request = (async () => {
      const started = performance.now(), due = started + Math.max(0, Math.min(1000, Number(options.wait) || 0));
      slot.current = current; slot.period = 1000 / Math.max(1, Math.min(60, options.fps || 44));
      slot.wantedUntil = due + 250 + LINGER_MS;
      try {
        let sampler = view.__tyclabGpuSampler;
        if (!sampler) {
          const url = globalThis.URL.createObjectURL(new globalThis.Blob([`(${work.toString()})()`], { type: 'text/javascript' }));
          let worker;
          try { worker = new globalThis.Worker(url); }
          catch (error) { globalThis.URL.revokeObjectURL(url); throw error; }
          sampler = view.__tyclabGpuSampler = { worker, url, flying: 0, heard: started, warm: false, delivered: false, nextStart: -Infinity, loop: null, dead: false };
          sampler.worker.onerror = () => unthreaded('error');
          sampler.worker.onmessage = ({ data }) => {
            sampler.flying--; sampler.heard = performance.now(); sampler.warm = true;
            if (data.failed) { unthreaded('failed'); return; }
            for (const picture of data.pictures) {
              const entry = [...(view.__tyclabGpuCaptures?.values() || [])].find((candidate) => candidate.id === picture.id);
              // Only the newest finished picture is kept: older ones are dropped, never queued behind it.
              if (entry && !entry.disposed && !(entry.ready && entry.ready.at > data.at)) entry.ready = { data: picture.data, at: data.at, took: sampler.heard - data.at };
            }
          };
        }
        if (!(sampler.nextStart > started - slot.period)) sampler.nextStart = started;
        sampler.loop ??= sample(sampler);
        for (;;) {
          const now = performance.now();
          // A new worker first has to start and compile: its first picture may take longer.
          if (slot.disposed || !current() || now - due > (sampler.warm ? 250 : 2000)) return { ok: false };
          if (fresh(now, due)) break;
          await new Promise((resolve) => globalThis.setTimeout(resolve, now < due ? Math.max(1, due - now) : 2));
        }
        const picture = slot.ready;
        sampler.delivered = true;
        slot.ready = null; slot.taken = picture.at;
        return { ok: true, width, height, data: Array.from(picture.data), took: Math.round(picture.took * 10) / 10, thread: 'worker' };
      } catch { unthreaded('unavailable'); return { ok: false }; }
      finally { slot.wantedUntil = performance.now() + LINGER_MS; }
    })();
    try { return await slot.request; } finally { slot.request = null; }
  }
  const { gl, vertices, rgba } = slot;
  const fail = () => { dispose(slot); cache.delete(key); };
  const sample = async () => {
    try {
      while (!slot.disposed && performance.now() < slot.wantedUntil && slot.current()) {
        const now = performance.now();
        for (const item of [...slot.pending]) {
          const status = gl.clientWaitSync(item.sync, 0, 0);
          if (status === gl.WAIT_FAILED) throw new Error('Capture fence failed');
          if (status === gl.TIMEOUT_EXPIRED) continue;
          slot.pending.splice(slot.pending.indexOf(item), 1); gl.deleteSync(item.sync);
          // Only the newest finished picture is kept: older ones are dropped, never queued behind it.
          if (now - item.at >= 250 || (slot.ready && slot.ready.at > item.at)) { slot.buffers.push(item.buffer); continue; }
          if (slot.ready) slot.buffers.push(slot.ready.buffer);
          slot.ready = { buffer: item.buffer, at: item.at, took: now - item.at };
        }
        if (slot.buffers.length && now >= slot.nextStart) {
          const buffer = slot.buffers.pop(), scale = (fit === 'contain' ? Math.min : Math.max)(width / source.width, height / source.height);
          const x = source.width * scale / width, y = source.height * scale / height;
          gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
          gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
          gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-x, -y, 0, 1, x, -y, 1, 1, -x, y, 0, 0, x, y, 1, 0]), gl.STREAM_DRAW);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer); gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, 0);
          const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush(); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
          if (!sync) throw new Error('Capture fence unavailable');
          slot.pending.push({ buffer, sync, at: now });
          // On the period's own grid, so a late pass does not slow the rate; more than half a period late starts a new grid.
          slot.nextStart = Math.max(slot.nextStart + slot.period, now + slot.period / 2);
        }
        await new Promise((resolve) => globalThis.setTimeout(resolve, slot.pending.length ? 2 : Math.max(1, slot.nextStart - now)));
      }
    } catch { fail(); }
    finally { slot.sampler = null; }
  };
  slot.request = (async () => {
    const started = performance.now(), due = started + Math.max(0, Math.min(1000, Number(options.wait) || 0));
    slot.current = current; slot.period = 1000 / Math.max(1, Math.min(60, options.fps || 44));
    if (!(slot.nextStart > started - slot.period)) slot.nextStart = started;
    slot.wantedUntil = due + 250 + LINGER_MS;
    slot.sampler ??= sample();
    try {
      for (;;) {
        const now = performance.now();
        if (slot.disposed || !current() || now - due > 250) return { ok: false };
        if (fresh(now, due)) break;
        await new Promise((resolve) => globalThis.setTimeout(resolve, now < due ? Math.max(1, due - now) : 2));
      }
      const picture = slot.ready;
      slot.ready = null; slot.taken = picture.at;
      try {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, picture.buffer); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, rgba); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        const data = new Array(width * height * 3);
        for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
          const from = ((height - 1 - row) * width + column) * 4, to = (row * width + column) * 3;
          data[to] = rgba[from]; data[to + 1] = rgba[from + 1]; data[to + 2] = rgba[from + 2];
        }
        return { ok: true, width, height, data, took: Math.round(picture.took * 10) / 10, thread: `page${typeof view.__tyclabGpuNoWorker === 'string' ? `: worker ${view.__tyclabGpuNoWorker}` : ''}` };
      } catch { fail(); return { ok: false }; }
      finally { if (!slot.disposed) slot.buffers.push(picture.buffer); }
    } finally { slot.wantedUntil = performance.now() + LINGER_MS; }
  })();
  try { return await slot.request; } finally { slot.request = null; }
}
