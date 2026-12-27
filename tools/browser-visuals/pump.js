const sleep = ms => new Promise(resolve => setTimeout(resolve, Math.ceil(ms)));
// The page waits out up to this much of a frame's pacing; a longer wait starts on the helper's own timer.
const PAGE_WAIT_MS = 40;
// A frame may go out this much before its slot, where the server's limit leaves the room.
const EARLY_MS = 6;

const acceptedCodes = new Set(['DISARMED', 'BUSY', 'INVALID', 'RATE_LIMIT', 'NO_LEASE', 'ACKNOWLEDGEMENT_REQUIRED', 'STALE']);

/** The curtain panel's wire protocol: one fixture, a row-major RGB grid. */
export const panelProtocol = {
  events: { claim: 'pixel-input:claim', frame: 'pixel-input:frame', release: 'pixel-input:release' },
  claim: (pump) => ({ fixtureId: pump.fixtureId, width: pump.width, height: pump.height }),
  accepts: (pump, response) => response.format === 'rgb24' && response.order === 'row-major' && response.ttlMs === 2000 && Number.isFinite(response.maxFps) && response.maxFps >= 1,
  frame: (pump, lease, data) => ({ fixtureId: pump.fixtureId, leaseId: lease.id, data }),
  release: (pump, lease) => ({ fixtureId: pump.fixtureId, leaseId: lease.id }),
  image: (pump, image) => image && image.width === pump.width && image.height === pump.height && image.data instanceof Uint8Array && image.data.length === pump.width * pump.height * 3 ? image.data : null,
};

/** An unavailable browser decides first; otherwise the lightshow's reason wins, so a disarmed rig never counts as an idle visualizer. */
export function targetWithSource(source, lightshow) {
  const checked = source();
  if (!checked.ok && !checked.idle) return checked;
  const target = lightshow();
  return !target.ok || checked.ok ? target : checked;
}

export class LeasePump {
  constructor({ transport, capture, target, fixtureId, width, height, fps = 44, now = () => performance.now(), wait = sleep, report = () => {}, protocol = panelProtocol, refused = () => {} }) {
    Object.assign(this, { transport, capture, target, fixtureId, width, height, fps, now, wait, report, protocol, refused });
    this.generation = 0; this.lease = null; this.busy = false; this.retryAt = 0; this.failures = 0; this.frames = 0; this.stopped = false;
    this.nextCaptureAt = 0; this.nextSendAt = 0; this.sentAt = -Infinity; this.arrival = 0; this.waiting = null;
  }
  async release(lease, connectionId) {
    if (!lease || !this.transport.connected || this.transport.id !== connectionId) return;
    try { await this.transport.request(this.protocol.events.release, this.protocol.release(this, lease)); } catch {}
  }
  invalidate() {
    this.generation++;
    const lease = this.lease;
    this.lease = null;
    return this.release(lease, lease?.connectionId);
  }
  async stop() { this.stopped = true; await this.invalidate(); }
  backoff(reason) {
    this.retryAt = this.now() + Math.min(10_000, 1000 * 2 ** Math.min(this.failures++, 4));
    this.report(reason);
  }
  /** What a refusal waited for has changed (new units after STALE): the next step claims without waiting out the backoff. */
  retryNow() { this.retryAt = 0; }
  /** Nothing to send yet. Not a failure, so no backoff: frames resume on the first tick the target is back. */
  pause(reason, idle = false) {
    if (idle && this.waiting !== reason) this.telemetry?.count('idlePauses');
    this.waiting = reason;
    this.nextCaptureAt = this.now() + 250;
    this.report(reason);
  }
  valid(generation, connectionId, key) {
    const target = this.target();
    return !this.stopped && generation === this.generation && this.transport.connected && connectionId === this.transport.id && target.ok && target.key === key;
  }
  async step() {
    if (this.busy || this.stopped) return;
    const target = this.target();
    if (!this.transport.connected || !target.ok) {
      await this.invalidate();
      this.pause(this.transport.connected ? target.reason : 'Lightshow disconnected', this.transport.connected && target.idle === true);
      return;
    }
    this.waiting = null;
    if (this.lease && this.lease.key !== target.key) await this.invalidate();
    if (this.now() < this.retryAt || this.now() < this.nextCaptureAt) return;
    this.busy = true;
    const generation = this.generation, connectionId = this.transport.id, key = target.key;
    let failure = 'claimFailures';
    try {
      if (!this.lease) {
        const response = await this.transport.request(this.protocol.events.claim, this.protocol.claim(this, target));
        if (!response?.ok) { this.telemetry?.count('claimFailures'); this.backoff(acceptedCodes.has(response?.code) ? response.code : 'Pixel input unavailable'); this.refused(response?.code); return; }
        const lease = { id: response.leaseId, key, connectionId, claim: response };
        if (typeof lease.id !== 'string' || !lease.id) throw new Error('Missing pixel lease identity');
        if (!this.protocol.accepts(this, response)) {
          await this.release(lease, connectionId);
          throw new Error('Incompatible pixel input protocol');
        }
        if (!this.valid(generation, connectionId, key)) { await this.release(lease, connectionId); return; }
        this.lease = lease;
      }
      failure = 'captureFailures';
      // A system timer may fire only on its own tick (15.6 ms on Windows): the page, whose timers are exact, waits
      // out the frame's pacing and hands the picture over when the frame is due.
      const period = 1000 / Math.min(this.fps, this.lease.claim.maxFps), gap = 1000 / this.lease.claim.maxFps, early = Math.min(period - gap, EARLY_MS);
      const ahead = this.nextSendAt - this.now();
      if (ahead > PAGE_WAIT_MS) {
        await this.wait(ahead - PAGE_WAIT_MS);
        if (!this.valid(generation, connectionId, key)) { this.telemetry?.count('revokedFrames'); await this.invalidate(); return; }
      }
      const captureStarted = this.now();
      // A picture takes `arrival` at least to get here from the page: it is asked for that much sooner, and as much
      // sooner again as a frame may go out early, so the usual spread of that time needs no wait on this side.
      const wait = Math.max(0, Math.max(this.nextSendAt - Math.max(0, this.arrival + early - 1), this.sentAt + gap - this.arrival) - captureStarted);
      let image;
      // The readback's own time when the page reports it, so the pacing wait does not read as a slow capture.
      try { image = await this.capture(wait); }
      finally { this.telemetry?.sample('capture', image?.took ?? this.now() - captureStarted); }
      this.arrival = Math.min(Math.max(0, this.now() - captureStarted - wait), this.arrival + 0.1);
      this.captureThread = image?.thread ?? null;
      if (!this.valid(generation, connectionId, key)) { this.telemetry?.count('revokedFrames'); await this.invalidate(); return; }
      if (this.now() - captureStarted > 500) { failure = 'staleFrames'; throw new Error('Captured frame is stale'); }
      const data = this.protocol.image(this, image, this.lease);
      if (!data) throw new Error('Invalid captured pixels');
      const delay = Math.max(this.nextSendAt - early, this.sentAt + gap) - this.now();
      if (delay > 0) await this.wait(delay);
      if (!this.valid(generation, connectionId, key)) { this.telemetry?.count('revokedFrames'); await this.invalidate(); return; }
      if (this.now() - captureStarted > 500) { failure = 'staleFrames'; throw new Error('Captured frame is stale'); }
      // On the period's own grid, so the time a picture takes to arrive is not added to every frame, but never closer
      // to this frame than the server's limit; a frame a whole period late starts a new grid, not a burst.
      const sent = this.sentAt = this.now();
      this.nextSendAt = sent - this.nextSendAt >= period ? sent + period : Math.max(this.nextSendAt + period, sent + gap);
      failure = 'ackFailures';
      const send = () => this.transport.request(this.protocol.events.frame, this.protocol.frame(this, this.lease, data));
      const response = await (this.telemetry ? this.telemetry.measure('ack', send) : send());
      if (!this.valid(generation, connectionId, key)) { await this.invalidate(); return; }
      if (!response?.ok) {
        this.telemetry?.count('rejectedFrames');
        await this.invalidate();
        this.backoff(acceptedCodes.has(response?.code) ? response.code : 'Pixel frame rejected');
        this.refused(response?.code);
        return;
      }
      this.nextCaptureAt = this.now();
      this.failures = 0; this.frames++; this.report('Streaming');
    } catch (error) {
      // Music Assistant faded the visualizer out under this capture: the source is idle, not failing.
      if (error?.idle === true) { await this.invalidate(); this.pause('Visualizer idle', true); return; }
      this.telemetry?.count(failure);
      await this.invalidate();
      this.backoff('Capture or pixel connection unavailable');
    } finally { this.busy = false; }
  }
}
