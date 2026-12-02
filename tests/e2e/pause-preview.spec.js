// The preview pauses by itself only. The operator, 2026-12-02, on Pause preview in the stage's toolbar beside the header's
// Play and Stop ("doubled controlls?"): "yes remove button manual". No stage has a button to pause or resume. A disarmed
// page nobody touches for outputs.idleStopMin lets its own feeds go; the notice lies over the stage and is the control: a
// click on the stage, or Enter on the notice, brings the feeds back and starts nothing. The page's clock is faked, the
// server's is not.

import { test, expect } from '@playwright/test';
import { control, open, reset, set } from './helpers.js';
import { stageImage, stageMotion } from './stage-image.js';
import { watchControlWrites } from './audition-isolation.js';

const FEED = 'Preview (disarmed)';
const NOTE = 'Preview paused after 60 minutes without input. Click or tap to resume.';
const STOPPED_NOTE = 'Stopped: the stage shows the show as it stands. Play, in the header, starts it.';
const BACKGROUND_OFF = { version: 1, mode: 'off', level: 1, colour: { r: 0, g: 0, b: 0, w: 0, a: 0, uv: 0 } };
const FORMATS = ['3D', '2D'];
const HELD = { dmx: 'subscribe', picture: 'subscribe' };

// Each case reads the stage's motion before and after: a few seconds of screenshots in 3D.
test.describe.configure({ timeout: 90_000 });

test.beforeEach(async ({ request }) => {
  await reset(request);
  await set(request, { background: BACKGROUND_OFF, pattern: 'chase', basePalette: { colours: ['#FF0000'] } });
});
test.afterEach(async ({ request }) => {
  await request.put('/api/settings', { data: { outputs: { idleStopMin: 60 } } });
  await reset(request);
});

const awake = async (request) => (await (await request.get('/api/health')).json()).engine.awake;
const controlOf = async (request) => (await (await request.get('/api/control')).json()).control;
const byHand = (page) => page.getByRole('button', { name: /^(Pause|Resume) preview$/ });
const notice = (page) => page.getByRole('status').filter({ hasText: /^Preview paused after/ });
const tag = (page) => page.locator('.stage3d-tools .panel-tag');
/** The drawing in `format`. Paused, its notice covers it: a click on the drawing is a click on the notice. */
const stageOf = (page, format) => (format === '3D' ? page.locator('.stage3d-wrap') : page.getByRole('group', { name: 'Stage layout, viewed from the audience' }));

/** What this page's sockets asked of the topics, in order, and how many DMX frames they heard. */
function feeds(page) {
  const seen = { asked: [], dmxFrames: 0 };
  page.on('websocket', (ws) => {
    ws.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string' || !payload.startsWith('42')) return;
      const [event, topics] = JSON.parse(payload.slice(payload.indexOf('[')));
      if (event === 'subscribe' || event === 'unsubscribe') for (const topic of topics) seen.asked.push([topic, event]);
    });
    ws.on('framereceived', ({ payload }) => { if (typeof payload === 'string' && payload.includes('"dmx-frame"')) seen.dmxFrames++; });
  });
  return seen;
}
/** What was asked of each topic last, among `asked` from `since` on. */
const latest = (seen, since = 0) => Object.fromEntries(seen.asked.slice(since));

async function useFormat(page, format) {
  if (format === '2D') {
    await page.locator('.stage3d-tools').getByRole('button', { name: '2D plot', exact: true }).click();
    await expect(page.getByRole('group', { name: 'Stage layout, viewed from the audience' })).toBeVisible();
  }
}

/**
 * An hour of the page's clock without input: the page pauses. The jump also runs out socket.io's ping wait, so the page
 * may be reconnecting as it pauses and its unsubscribe never leaves: what the server holds is read from the server.
 */
async function idle(page) {
  await page.clock.fastForward('01:00:00');
  await expect(notice(page)).toHaveText(NOTE);
  await expect(byHand(page), 'no button resumes: the notice does').toHaveCount(0);
}

/** Every lamp of the 2D plot on every animation frame for `ms`. */
const lampFrames = (page, ms) => page.evaluate((ms) => new Promise((resolve) => {
  const lamps = [...document.querySelectorAll('.stage-surface .stage-fixture')];
  const out = [], end = performance.now() + ms;
  const step = () => { out.push(lamps.map((lamp) => lamp.dataset.light || '').join(' ')); if (performance.now() < end) requestAnimationFrame(step); else resolve(out); };
  requestAnimationFrame(step);
}), ms);

/** Whether the stage in `format` moves: the canvas in 3D, the plot's lamps in 2D. */
async function moves(page, format, name) {
  if (format === '3D') {
    await stageImage(page, { remember: name });
    return (await stageMotion(page, name, { timeout: 4000 })) >= 50;
  }
  return new Set(await lampFrames(page, 2000)).size > 1;
}

/** Paused, the stage is dark and still. */
async function stillAndDark(page, format) {
  if (format === '3D') {
    await expect.poll(async () => (await stageImage(page)).litShare, { message: '3D: drawn off' }).toBeLessThan(0.001);
    await stageImage(page, { remember: 'paused' });
    expect(await stageMotion(page, 'paused', { timeout: 1500 }), '3D: still').toBe(0);
  } else {
    const frames = await lampFrames(page, 1500);
    expect(new Set(frames).size, '2D: still').toBe(1);
    expect(frames[0].split(' ').every((light) => light === '#000'), `2D: drawn off, got ${frames[0]}`).toBe(true);
  }
}

/** Whether the stage in `format` has come to rest. */
async function rests(page, format) {
  if (format === '3D') {
    await stageImage(page, { remember: 'rest' });
    return (await stageMotion(page, 'rest', { timeout: 1500 })) < 50;
  }
  return new Set(await lampFrames(page, 1500)).size === 1;
}

for (const format of FORMATS) {
  test(`${format}: stopped, an idle page lets its feeds go; a click on the stage brings them back and starts nothing`, async ({ page, request }) => {
    await control(request, 'stop');
    const socket = feeds(page);
    const writes = watchControlWrites(page);
    const stopped = page.getByRole('status').filter({ hasText: STOPPED_NOTE });
    await page.clock.install();
    await open(page, 'show');
    await useFormat(page, format);
    await expect(tag(page)).toHaveText(FEED);
    await expect(stopped).toBeVisible();
    await expect(byHand(page), 'no button pauses a stage').toHaveCount(0);
    await expect.poll(() => latest(socket)).toEqual(HELD);
    await expect.poll(() => awake(request)).toContain('dmx');

    await idle(page);
    await expect(tag(page)).toHaveText('Preview paused');
    await expect(stopped, 'the pause is the one note read').toHaveCount(0);
    await expect.poll(() => awake(request)).not.toContain('dmx');
    await stillAndDark(page, format);
    const asked = socket.asked.length;

    await stageOf(page, format).click();
    await expect(notice(page)).toHaveCount(0);
    await expect(tag(page)).toHaveText(FEED);
    await expect(stopped).toBeVisible();
    await expect.poll(() => latest(socket, asked)).toEqual(HELD);
    await expect.poll(() => awake(request)).toContain('dmx');
    await expect.poll(() => rests(page, format), { message: 'the stopped show stays still', timeout: 15_000 }).toBe(true);
    expect(writes, 'neither the pause nor the click sends anything that changes the show').toEqual([]);
    expect((await controlOf(request)).playing).toBe(false);
  });

  test(`${format}: with the show playing, an idle page lets only its own feeds go and changes nothing on the server`, async ({ page, browser, baseURL, request }) => {
    const socket = feeds(page);
    const writes = watchControlWrites(page);
    await page.clock.install();
    await open(page, 'show');
    await useFormat(page, format);
    // The other page is in a context of its own, on the real clock: nothing pauses it.
    const elsewhere = await browser.newContext({ baseURL });
    try {
      const other = await elsewhere.newPage();
      const otherSocket = feeds(other);
      await open(other, 'stage');
      await useFormat(other, format);
      for (const p of [page, other]) await expect(tag(p)).toHaveText(FEED);
      await expect.poll(() => latest(socket)).toEqual(HELD);
      await expect.poll(() => latest(otherSocket)).toEqual(HELD);
      expect(await moves(page, format, 'feed'), 'the feed moves').toBe(true);
      const before = await controlOf(request);
      const stateBefore = await (await request.get('/api/state/live')).json();

      await idle(page);
      await expect(tag(page)).toHaveText('Preview paused');
      await stillAndDark(page, format);
      const heard = socket.dmxFrames;
      const otherHeard = otherSocket.dmxFrames;
      // The server sends a frame only when it changed, so the count grows with the chase's steps.
      await expect.poll(() => otherSocket.dmxFrames, { message: 'the other page keeps receiving', timeout: 10_000 }).toBeGreaterThan(otherHeard + 2);
      expect(socket.dmxFrames, 'this page receives none').toBe(heard);
      expect(latest(otherSocket), 'the other page holds its feeds').toEqual(HELD);
      await expect(tag(other)).toHaveText(FEED);
      expect(await moves(other, format, 'other'), 'and draws them').toBe(true);

      expect(await controlOf(request), 'no control action: revision, playing, Freeze and Blackout as they were').toEqual(before);
      const stateAfter = await (await request.get('/api/state/live')).json();
      expect({ armed: stateAfter.armed, blackout: stateAfter.masterBlackout }).toEqual({ armed: stateBefore.armed, blackout: stateBefore.masterBlackout });
      expect(writes).toEqual([]);
    } finally {
      await elsewhere.close();
    }
  });

  test(`${format}: Arm ends the pause`, async ({ page, request }) => {
    await page.clock.install();
    await open(page, 'show');
    await useFormat(page, format);
    await idle(page);
    await expect.poll(() => awake(request)).not.toContain('dmx');
    await control(request, 'arm');
    await expect(notice(page)).toHaveCount(0);
    await expect(tag(page)).toHaveText('Live output');
    await expect.poll(() => awake(request)).toContain('dmx');
  });

  test(`${format}: the pause is not stored: a reload previews again`, async ({ page, request }) => {
    await control(request, 'stop');
    const socket = feeds(page);
    await page.clock.install();
    await open(page, 'show');
    await useFormat(page, format);
    await expect(tag(page)).toHaveText(FEED);
    await idle(page);
    await stillAndDark(page, format);
    const asked = socket.asked.length;

    await page.reload();
    await page.locator('.offline-veil').waitFor({ state: 'detached' });
    await useFormat(page, format);
    await expect(tag(page), 'the pause is not stored').toHaveText(FEED);
    await expect(notice(page)).toHaveCount(0);
    await expect.poll(() => latest(socket, asked), 'the reloaded page holds its feeds').toEqual(HELD);
  });
}

test('Enter on the notice resumes too, and sends nothing that changes the show', async ({ page, request }) => {
  await control(request, 'stop');
  const writes = watchControlWrites(page);
  await page.clock.install();
  await open(page, 'show');
  await expect(tag(page)).toHaveText(FEED);
  await idle(page);
  await page.getByRole('button', { name: NOTE, exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(notice(page)).toHaveCount(0);
  await expect(tag(page)).toHaveText(FEED);
  expect(writes).toEqual([]);
  expect((await controlOf(request)).playing).toBe(false);
});

// G7: Music's Auto show draws no stage; the full stage is Rig's Room, and on Effect settings the editor has a stage of its
// own, which draws its draft until the page pauses: paused, it is the stage as everywhere else.
test('the stage of every other view pauses and resumes the same way', async ({ page, request }) => {
  await control(request, 'stop');
  await page.clock.install();
  for (const view of ['stage', 'effects']) {
    await open(page, view);
    if (view === 'effects') {
      await page.getByLabel('Search effects').fill('Chase');
      await page.getByRole('button', { name: 'Edit Chase', exact: true }).first().click();
    }
    const drawn = view === 'effects' ? 'Draft · demo beat' : FEED;
    await expect(tag(page), view).toHaveText(drawn);
    await idle(page);
    await expect(notice(page), view).toHaveCount(1);
    await expect(tag(page), view).toHaveText('Preview paused');
    await stageOf(page, '3D').click();
    await expect(notice(page), view).toHaveCount(0);
    await expect(tag(page), view).toHaveText(drawn);
  }
});

// An audition is drawn in this browser whatever the pause: the stage that draws one shows no notice over it, and the
// notice is back when the audition closes.
test('paused, a stage that draws an audition shows no notice until the audition closes', async ({ page, request }) => {
  await control(request, 'stop');
  await page.clock.install();
  for (const format of FORMATS) {
    await open(page, 'stage');
    await useFormat(page, format);
    await idle(page);
    await page.getByRole('button', { name: 'Audition effects', exact: true }).first().click();
    await page.getByLabel('Audition effect', { exact: true }).first().selectOption('v2.wash');
    await expect(page.locator('.panel-tag', { hasText: 'Audition · browser only' }).first()).toBeVisible();
    await expect(notice(page), `${format}: auditioning`).toHaveCount(0);
    await page.getByRole('button', { name: 'Close audition', exact: true }).first().click();
    await expect(notice(page), `${format}: the audition closed`).toHaveCount(1);
    await stageOf(page, format).click();
    await expect(notice(page), `${format}: resumed`).toHaveCount(0);
  }
});

/** The plot header's boxes: the header's content edges, its overflow, its button and the tag's lines of text. */
const plotHead = (page) => page.locator('.stage-panel .panel-head').first().evaluate((head) => {
  const style = getComputedStyle(head), box = head.getBoundingClientRect();
  const position = [...head.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Position fixtures').getBoundingClientRect();
  const tag = head.querySelector('.panel-tag'), range = document.createRange();
  range.selectNodeContents(tag);
  return {
    left: box.left + parseFloat(style.paddingLeft), right: box.right - parseFloat(style.paddingRight),
    overflow: head.scrollWidth - head.clientWidth, tagLines: new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size,
    position: { left: position.left, right: position.right },
  };
});

// The plot header has one button, at its right end, and the feed's tags share one box as wide as the longest (StageTag).
for (const [width, height] of [[1280, 900], [390, 844]]) {
  test(`${width} wide, the plot header keeps Position fixtures at its right end and its tag on one line`, async ({ page, request }) => {
    await page.setViewportSize({ width, height });
    for (const armed of [false, true]) {
      await control(request, armed ? 'arm' : 'disarm');
      await control(request, 'stop');
      await open(page, 'show');
      await useFormat(page, '2D');
      const head = await plotHead(page);
      const what = `${width} wide, ${armed ? 'armed' : 'previewing'}`;
      expect(head.overflow, `${what}: nothing overflows`).toBeLessThanOrEqual(0);
      expect(head.tagLines, `${what}: the tag on one line`).toBe(1);
      expect(Math.abs(head.position.right - head.right), `${what}: Position fixtures at the right end`).toBeLessThanOrEqual(1);
      expect(head.position.left, `${what}: inside the header`).toBeGreaterThanOrEqual(head.left - 1);
    }
  });
}

// Nothing moves when the pause begins or ends (the operator, 2026-11-15: "fix all bugs"; 2026-12-01: "why does the layout
// jitter?"): the notice lies over the stage, the toolbar is the same paused or not, and the line under the 2D plot keeps
// its box. Each box is read against the stage view's own corner, so a scroll to the click changes nothing here.
// G7: #stage opens Rig's Room, whose panel is Rig's.
for (const [view, format] of [['show', '3D'], ['show', '2D'], ['stage', '3D'], ['stage', '2D']]) {
  test(`${view} ${format}: the notice lies over the stage, and neither the pause nor the click that ends it moves anything`, async ({ page, request }) => {
    const root = page.locator(`#panel-${view === 'stage' ? 'rig' : view} .stage3d-view`);
    await control(request, 'stop');
    await page.clock.install();
    await open(page, view);
    await useFormat(page, format);
    if (format === '3D') await expect(root.locator('.stage3d-canvas')).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: STOPPED_NOTE })).toBeVisible();
    const read = () => root.evaluate((view, plot) => {
      const origin = view.getBoundingClientRect();
      const at = (e) => { const r = e.getBoundingClientRect(); return { x: r.x - origin.x, y: r.y - origin.y, w: r.width, h: r.height }; };
      const boxes = { toolbar: at(view.querySelector('.stage3d-tools')), stage: at(view.querySelector(plot ? '.stage-surface' : '.stage3d-wrap')) };
      if (plot) boxes.plot = at(view.querySelector('.stage-panel'));
      const words = view.querySelector(`${plot ? '.stage-surface' : '.stage3d-wrap'} .preview-paused span`);
      return { boxes, words: words ? at(words) : null };
    }, format === '2D');
    const close = (now, was, when) => {
      for (const [name, box] of Object.entries(was)) for (const key of ['x', 'y', 'w', 'h']) {
        expect(Math.abs(now[name][key] - box[key]), `${when}: the ${name}, ${key}`).toBeLessThanOrEqual(0.5);
      }
    };
    const before = await read();
    expect(before.words, 'previewing: no notice').toBe(null);

    await idle(page);
    await expect(notice(page)).toHaveCount(1);
    const paused = await read();
    close(paused.boxes, before.boxes, 'paused');
    const { stage } = paused.boxes;
    expect(paused.words.y, 'the words over the stage').toBeGreaterThanOrEqual(stage.y);
    expect(paused.words.y + paused.words.h).toBeLessThanOrEqual(stage.y + stage.h + 0.5);
    expect(paused.words.x).toBeGreaterThanOrEqual(stage.x);
    expect(paused.words.x + paused.words.w).toBeLessThanOrEqual(stage.x + stage.w + 0.5);

    await stageOf(page, format).click();
    await expect(notice(page)).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: STOPPED_NOTE })).toBeVisible();
    close((await read()).boxes, before.boxes, 'resumed');
  });
}
