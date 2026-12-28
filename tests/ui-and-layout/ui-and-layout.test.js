import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import esbuild from 'esbuild';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const STYLE_PATH = path.join(ROOT, 'public', 'style.css');
const PUBLIC_SRC = path.join(ROOT, 'public-src');

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractRuleBlock(css, selector) {
  const idx = css.indexOf(selector);
  assert.notEqual(idx, -1, `Expected CSS selector ${selector} in public/style.css`);
  const start = css.indexOf('{', idx);
  let depth = 0;
  for (let i = start; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return css.slice(start + 1, i);
  }
  throw new Error(`Unclosed CSS block for ${selector}`);
}

function parseCustomProps(block) {
  const vars = {};
  for (const match of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    vars[match[1].trim()] = match[2].trim();
  }
  return vars;
}

function resolveVar(name, tokens, seen = new Set()) {
  if (seen.has(name)) throw new Error(`Circular CSS variable ${name}`);
  seen.add(name);
  const raw = tokens[name];
  assert.ok(raw, `Missing CSS custom property ${name}`);
  const ref = raw.match(/^var\((--[a-z0-9-]+)\)$/i);
  return ref ? resolveVar(ref[1], tokens, seen) : raw;
}

function parseColor(raw, base = [0, 0, 0]) {
  const hex = raw.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].replace(/./g, (c) => c + c) : hex[1];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  const rgba = raw.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (rgba) {
    const a = rgba[4] === undefined ? 1 : Number(rgba[4]);
    return [0, 1, 2].map((i) => Number(rgba[i + 1]) * a + base[i] * (1 - a));
  }
  throw new Error(`Unsupported colour syntax: ${raw}`);
}

function relativeLuminance([r, g, b]) {
  const ch = [r, g, b].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

function contrastRatio(fg, bg) {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function rgbDistance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function rgbHue([r, g, b]) {
  const [rn, gn, bn] = [r / 255, g / 255, b / 255];
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn), d = max - min;
  if (d === 0) return 0;
  let h = max === rn ? ((gn - bn) / d) % 6 : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}

function hueDistance(a, b) {
  const d = Math.abs(rgbHue(a) - rgbHue(b));
  return Math.min(d, 360 - d);
}

function extractButtons(html) {
  return [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].map(([, attrs, inner]) => ({
    attrs,
    text: inner.replace(/<[^>]+>/g, '').trim(),
    ariaLabel: attrs.match(/\baria-label="([^"]*)"/)?.[1] || '',
  }));
}

function walkFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (/\.(js|jsx|mjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

// Bundles real public-src JSX modules in memory with a stubbed socket.io-client so SSR tests open no sockets.
let uiModulePromise = null;
function loadUiModules() {
  if (!uiModulePromise) {
    uiModulePromise = (async () => {
      const stubSocket = {
        name: 'stub-socket-io',
        setup(build) {
          build.onResolve({ filter: /^socket\.io-client$/ }, () => ({ path: 'socket.io-client', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: `export function io() { return { connected: false, active: false, on() {}, off() {}, emit() {}, connect() {}, close() {} }; }`,
            loader: 'js',
          }));
        },
      };
      const entry = `
        export { h } from 'preact';
        export { render as renderToString } from 'preact-render-to-string';
        export { store, connectedSig, librarySig } from './public-src/state.js';
        export { GlobalControls, controlStatus, playButton } from './public-src/components/GlobalControls.jsx';
        export { PictureSource } from './public-src/components/PictureSource.jsx';
        export { ShowEffects, effectsBox, pictureForm } from './public-src/components/ShowEffects.jsx';
        export { PictureGrade } from './public-src/components/PictureGrade.jsx';
        export { matchesSearch } from './public-src/components/Effects.jsx';
      `;
      const result = await esbuild.build({
        stdin: { contents: entry, resolveDir: ROOT, loader: 'jsx' },
        bundle: true,
        write: false,
        format: 'esm',
        platform: 'browser',
        jsx: 'automatic',
        jsxImportSource: 'preact',
        loader: { '.js': 'jsx' },
        plugins: [stubSocket],
      });
      const code = result.outputFiles[0].text;
      return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
    })();
  }
  return uiModulePromise;
}

describe('ui-and-layout rules', () => {
  it('Show CSS layout section contains zero hardcoded px values', () => {
    const css = fs.readFileSync(STYLE_PATH, 'utf8');
    const startMarker = 'SHOW VIEW — the room, the looks, the switches a party needs';
    const endMarker = 'EFFECT SETTINGS — its panels, Effects and Cues';
    const start = css.indexOf(startMarker);
    const end = css.indexOf(endMarker);
    assert.ok(start !== -1 && end > start, 'Show CSS section markers must exist in public/style.css');
    const showBlock = stripCssComments(css.slice(start, end));
    assert.ok(showBlock.includes('.show-view'), 'Extracted Show block must include .show-view rules');
    const matches = [...showBlock.matchAll(/\b\d*\.?\d+px\b/gi)].map((m) => m[0]);
    assert.deepEqual(matches, [], `Show layout CSS must not contain hardcoded px values, found: ${matches.join(', ')}`);
  });

  it('dark and light themes meet WCAG 2.1 AA contrast with distinct semantic accents', () => {
    const css = stripCssComments(fs.readFileSync(STYLE_PATH, 'utf8'));
    const darkTokens = parseCustomProps(extractRuleBlock(css, ':root {'));
    const lightOverrides = parseCustomProps(extractRuleBlock(css, ':root[data-theme="light"]'));
    const mediaBlock = extractRuleBlock(css, '@media (prefers-color-scheme: light)');
    const autoLightOverrides = parseCustomProps(extractRuleBlock(mediaBlock, ':root:not([data-theme])'));
    assert.deepEqual(autoLightOverrides, lightOverrides, 'prefers-color-scheme: light tokens must match [data-theme="light"]');

    const themes = {
      dark: darkTokens,
      light: { ...darkTokens, ...lightOverrides },
    };

    for (const [themeName, tokens] of Object.entries(themes)) {
      const col = (name, base) => parseColor(resolveVar(name, tokens), base);
      const bg = col('--bg');
      const surface = col('--surface', bg);
      const card = col('--card', bg);
      const washBlue = col('--wash-blue', card);
      const washAmber = col('--wash-amber', card);
      const washRed = col('--wash-red', card);

      const normalPairs = [
        ['--text on --bg', col('--text'), bg],
        ['--text on --surface', col('--text'), surface],
        ['--text on --card', col('--text'), card],
        ['--text-2 on --bg', col('--text-2'), bg],
        ['--text-2 on --card', col('--text-2'), card],
        ['--muted on --bg', col('--muted'), bg],
        ['--muted on --card', col('--muted'), card],
        ['--text-on-accent on --accent-fill', col('--text-on-accent'), col('--accent-fill')],
        ['--text-on-accent on --accent-hover', col('--text-on-accent'), col('--accent-hover')],
        ['--text-blue on --bg', col('--text-blue'), bg],
        ['--text-blue on --card', col('--text-blue'), card],
        ['--text-blue on --wash-blue', col('--text-blue'), washBlue],
        ['--text-amber on --bg', col('--text-amber'), bg],
        ['--text-amber on --card', col('--text-amber'), card],
        ['--text-on-amber on --wash-amber', col('--text-on-amber'), washAmber],
        ['--text-red on --bg', col('--text-red'), bg],
        ['--text-red on --card', col('--text-red'), card],
        ['--text-red on --wash-red', col('--text-red'), washRed],
        ['#07070e on --red (armed/blackout fill)', parseColor('#07070e'), col('--red')],
      ];
      for (const [label, fg, backdrop] of normalPairs) {
        const ratio = contrastRatio(fg, backdrop);
        assert.ok(ratio >= 4.5, `${themeName} theme ${label} contrast ${ratio.toFixed(2)}:1 is below WCAG AA 4.5:1`);
      }

      const largePairs = [
        ['--accent on --bg', col('--accent'), bg],
        ['--accent on --card', col('--accent'), card],
        ['--accent-2 on --bg', col('--accent-2'), bg],
        ['--accent-2 on --card', col('--accent-2'), card],
      ];
      for (const [label, fg, backdrop] of largePairs) {
        const ratio = contrastRatio(fg, backdrop);
        assert.ok(ratio >= 3.0, `${themeName} theme ${label} contrast ${ratio.toFixed(2)}:1 is below WCAG AA large 3.0:1`);
      }

      const accents = [
        ['accent', col('--accent')],
        ['accent-2', col('--accent-2')],
        ['amber', col('--text-amber')],
        ['red', col('--text-red')],
      ];
      for (let i = 0; i < accents.length; i++) {
        for (let j = i + 1; j < accents.length; j++) {
          const dist = rgbDistance(accents[i][1], accents[j][1]);
          const hue = hueDistance(accents[i][1], accents[j][1]);
          assert.ok(dist >= 40 && hue >= 25,
            `${themeName} accents ${accents[i][0]} and ${accents[j][0]} are too close (RGB ${dist.toFixed(1)}, hue ${hue.toFixed(1)}°)`);
        }
      }
    }
  });

  it('browser sources under public-src/ never import src/server/ or src/show/', () => {
    const files = walkFiles(PUBLIC_SRC);
    assert.ok(files.length > 20, 'Expected browser source files under public-src/');
    const forbidden = [];
    const importRe = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;
    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      for (const match of source.matchAll(importRe)) {
        const spec = match[1] || match[2];
        if (!spec) continue;
        const resolved = spec.startsWith('.') ? path.resolve(path.dirname(file), spec) : spec;
        const rel = path.relative(ROOT, resolved).replace(/\\/g, '/');
        if (/(^|\/)src\/(server|show)(\/|$)/.test(spec) || rel.startsWith('src/server/') || rel.startsWith('src/show/')) {
          forbidden.push(`${path.relative(ROOT, file)} -> ${spec}`);
        }
      }
    }
    assert.deepEqual(forbidden, [], `Browser bundle must not import server/show modules: ${forbidden.join('; ')}`);
  });
});

describe('ui-and-layout code proofs', () => {
  it('GlobalControls reflects disarmed, armed, playing, and frozen states cleanly', async () => {
    const { h, renderToString, store, connectedSig, GlobalControls, controlStatus } = await loadUiModules();
    connectedSig.value = true;
    const renderState = (control) => {
      store.applySnapshot({
        protocol: 2,
        versions: {},
        state: {
          masterDimmer: 255,
          control: { version: 1, session: 's1', revision: 1, appliedRevision: 1, ready: true, pending: false, programme: 'look', layers: false, ...control },
        },
      });
      return renderToString(h(GlobalControls, null));
    };

    const assertNoHeaderFreeze = (html) => {
      const buttons = extractButtons(html);
      assert.equal(buttons.some((b) => /\bfreeze\b/i.test(b.text) || /\bfreeze\b/i.test(b.ariaLabel)), false,
        'Header GlobalControls must never render a Freeze button');
    };

    const disarmedHtml = renderState({ playing: false, armed: false, blackout: false, frozen: false });
    assert.match(disarmedHtml, /class="btn global-control global-arm"[^>]*aria-pressed="false"[^>]*aria-label="Arm"/);
    assert.doesNotMatch(disarmedHtml, /global-arm-state/);
    assert.doesNotMatch(disarmedHtml, /global-resume|Resume/);
    assertNoHeaderFreeze(disarmedHtml);
    assert.doesNotMatch(disarmedHtml, /stat-pill[^>]*>[^<]*Armed/i);
    assert.match(disarmedHtml, /aria-label="Play selected picture"/);

    const armedHtml = renderState({ playing: false, armed: true, blackout: false, frozen: false });
    assert.match(armedHtml, /class="btn global-control global-arm armed active protective"[^>]*aria-pressed="true"[^>]*aria-label="Armed, Disarm"/);
    assert.match(armedHtml, /class="global-arm-state"[^>]*>● Armed<\/span>\s*<span>Disarm<\/span>/);
    assert.doesNotMatch(armedHtml, /global-resume|Resume/);
    assertNoHeaderFreeze(armedHtml);
    const withoutArmAndSr = armedHtml
      .replace(/<button[^>]*global-arm[^>]*>[\s\S]*?<\/button>/, '')
      .replace(/<span[^>]*sr-only[^>]*>[\s\S]*?<\/span>/, '');
    assert.doesNotMatch(withoutArmAndSr, /\bArmed\b/i, 'No separate Armed pill may appear outside the Arm button');

    const playingHtml = renderState({ playing: true, armed: true, blackout: false, frozen: false });
    assert.match(playingHtml, /aria-label="Stop selected picture"/);
    assert.match(playingHtml, /global-play-text">Stop<\/span>/);
    assert.doesNotMatch(playingHtml, /global-resume|Resume/);
    assertNoHeaderFreeze(playingHtml);

    const frozenHtml = renderState({ playing: true, armed: true, blackout: false, frozen: true });
    assert.match(frozenHtml, /class="btn global-control global-resume active"[^>]*>Resume<\/button>/);
    assertNoHeaderFreeze(frozenHtml);
    assert.match(controlStatus({ playing: true, armed: true, blackout: false, frozen: true, ready: true }, true, false), /Playing · Frozen · Armed/);
  });

  it('effectsBox, ShowEffects, PictureSource, matchesSearch, and PictureGrade report true control states', async () => {
    const { h, renderToString, store, connectedSig, librarySig, PictureSource, ShowEffects, effectsBox, PictureGrade, matchesSearch } = await loadUiModules();
    connectedSig.value = true;

    assert.deepEqual(effectsBox({ running: true, frozen: false, source: 'visualizer' }).picture, true);
    assert.match(effectsBox({ running: false, frozen: false, source: 'visualizer' }).text, /show is stopped/i);
    assert.match(effectsBox({ running: true, frozen: true, source: 'visualizer' }).text, /picture is frozen/i);
    assert.equal(effectsBox({ running: true, frozen: false, source: 'squid' }).picture, false);
    assert.equal(effectsBox({ running: true, frozen: false, source: 'squid' }).label, 'Current effect');
    assert.equal(effectsBox({ running: false, frozen: false, source: 'effects' }).label, 'Selected effect');
    assert.match(effectsBox({ running: false, frozen: false, source: 'effects' }).hint, /stopped/i);
    assert.match(effectsBox({ running: true, frozen: true, source: 'effects' }).hint, /frozen/i);
    assert.match(effectsBox({ running: false, frozen: true, source: 'effects' }).hint, /frozen and the show is stopped/i);

    const ddpPanelProfile = {
      id: 'panel-4x4',
      grid: { columns: 4, rows: 4 },
      cells: Array.from({ length: 16 }, (_, i) => ({ channelMap: { red: i * 3, green: i * 3 + 1, blue: i * 3 + 2 } })),
    };
    const stripProfile = {
      id: 'strip-1x8',
      grid: { columns: 8, rows: 1 },
      cells: Array.from({ length: 8 }, (_, i) => ({ channelMap: { red: i * 3, green: i * 3 + 1, blue: i * 3 + 2 } })),
    };
    const zonedPanelProfile = { ...ddpPanelProfile, id: 'zoned-4x4', zoned: true };
    const samplePatterns = [
      { id: 'chase', name: 'Chase', family: 'motion', desc: 'Running wave across fixtures', tags: ['smooth'] },
      { id: 'pulse', name: 'Bass Pulse', family: 'reactive', desc: 'Punches on the kick', tags: ['beat'], via: ['bass'] },
      { id: 'flash', name: 'Hyper Flash', family: 'energy', desc: 'Fast accent', rapidFlash: true },
    ];
    const families = [
      { id: 'motion', name: 'Motion' },
      { id: 'reactive', name: 'Audio Reactive' },
      { id: 'energy', name: 'Energy' },
    ];
    librarySig.value = { status: 'ready', families, builtin: samplePatterns, user: [], palettes: { builtin: [], user: [] } };

    store.applySnapshot({
      protocol: 2,
      versions: {},
      state: {
        running: true,
        pattern: 'chase',
        patterns: samplePatterns,
        effects: [],
        families,
        control: { version: 1, playing: true, armed: false, frozen: false },
        fixtures: [
          { id: 1, profileId: 'strip-1x8', output: { protocol: 'ddp', host: '127.0.0.1' } },
          { id: 2, profileId: 'zoned-4x4', output: { protocol: 'ddp', host: '127.0.0.1' } },
        ],
        profiles: { 'strip-1x8': stripProfile, 'zoned-4x4': zonedPanelProfile },
        picture: { source: 'effects', unmet: null, grade: { enabled: false, whiteLimit: 0.5, saturation: 1, ceiling: 1, hueCeiling: 1 } },
      },
    });
    const noPanelSrc = renderToString(h(PictureSource, null));
    assert.match(noPanelSrc, /data-source="effects"/);
    assert.match(noPanelSrc, /data-source="visualizer"/);
    assert.doesNotMatch(noPanelSrc, /data-source="squid"/);

    store.applySnapshot({
      protocol: 2,
      versions: {},
      state: {
        running: true,
        pattern: 'chase',
        patterns: samplePatterns,
        effects: [],
        families,
        control: { version: 1, playing: true, armed: false, frozen: false },
        fixtures: [{ id: 1, profileId: 'panel-4x4', output: { protocol: 'ddp', host: '127.0.0.1' } }],
        profiles: { 'panel-4x4': ddpPanelProfile },
        picture: { source: 'squid', unmet: [{ code: 'no-beat' }], grade: { enabled: false, whiteLimit: 0.5, saturation: 1, ceiling: 1, hueCeiling: 1 } },
      },
    });
    const withPanelSrc = renderToString(h(PictureSource, null));
    assert.match(withPanelSrc, /data-source="squid"[^>]*aria-pressed="true"/);
    assert.match(withPanelSrc, /picture-segment active unmet/);

    const squidEffectsHtml = renderToString(h(ShowEffects, null));
    assert.match(squidEffectsHtml, /class="contained-list"/, 'Squid keeps the Effects picker active');
    assert.match(squidEffectsHtml, /class="hint unmet-line"[^>]*>Squid: no beat from the clock/);

    store.applySnapshot({
      protocol: 2,
      versions: {},
      state: {
        running: true,
        pattern: 'chase',
        patterns: samplePatterns,
        effects: [],
        families,
        control: { version: 1, playing: true, armed: false, frozen: false },
        fixtures: [{ id: 1, profileId: 'panel-4x4', output: { protocol: 'ddp', host: '127.0.0.1' } }],
        profiles: { 'panel-4x4': ddpPanelProfile },
        picture: {
          source: 'visualizer',
          unmet: [{ code: 'disarmed' }],
          decode: true,
          blackPoint: 0.05,
          grade: { enabled: false, whiteLimit: 0.3, saturation: 1, ceiling: 0.9, hueCeiling: 0.8 },
        },
      },
    });
    const visEffectsHtml = renderToString(h(ShowEffects, null));
    assert.match(visEffectsHtml, /contained-picture/);
    assert.doesNotMatch(visEffectsHtml, /contained-list|Search effects/);
    assert.match(visEffectsHtml, /Visualizer: outputs disarmed/);

    assert.equal(matchesSearch(samplePatterns[0], 'chase', families), true);
    assert.equal(matchesSearch(samplePatterns[0], 'motion', families), true);
    assert.equal(matchesSearch(samplePatterns[1], 'kick', families), true);
    assert.equal(matchesSearch(samplePatterns[1], 'reactive', families), true);
    assert.equal(matchesSearch(samplePatterns[2], 'rapid', families), true);
    assert.equal(matchesSearch(samplePatterns[0], 'strobe', families), false);
    assert.equal(matchesSearch(samplePatterns[0], '', families), true);

    const disabledGradeHtml = renderToString(h(PictureGrade, null));
    for (const label of ['White limit', 'Saturation', 'Ceiling', 'Hue ceiling']) {
      assert.match(disabledGradeHtml, new RegExp(`<input[^>]*disabled[^>]*aria-label="${label}"`), `${label} slider must be disabled when grade is off`);
    }
    assert.doesNotMatch(disabledGradeHtml, /<input[^>]*disabled[^>]*aria-label="Black point"/);

    store.applySnapshot({
      protocol: 2,
      versions: {},
      state: {
        picture: {
          source: 'visualizer',
          decode: true,
          blackPoint: 0.05,
          grade: { enabled: true, whiteLimit: 0.3, saturation: 1, ceiling: 0.9, hueCeiling: 0.8 },
        },
      },
    });
    const enabledGradeHtml = renderToString(h(PictureGrade, null));
    for (const label of ['White limit', 'Saturation', 'Ceiling', 'Hue ceiling']) {
      assert.match(enabledGradeHtml, new RegExp(`aria-label="${label}"`));
      assert.doesNotMatch(enabledGradeHtml, new RegExp(`<input[^>]*disabled[^>]*aria-label="${label}"`), `${label} slider must be enabled when grade is on`);
    }
  });
});
