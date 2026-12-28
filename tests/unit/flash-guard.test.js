// tests/unit/flash-guard.test.js
import test from 'node:test';
import assert from 'node:assert';
import { HdFlashGuard } from '../../src/shared/effects/flash-guard.ts';

test("bright rises wait for the guard interval", () => {
  const g = new HdFlashGuard(350);
  assert.strictEqual(g.apply(0, 1, 0), 1);
  assert.strictEqual(g.apply(0, 0, 100), 0);
  assert.strictEqual(g.apply(0, 1, 200), 0, 'zeroed');
  assert.strictEqual(g.apply(0, 1, 400), 1, 'allowed again');
});

test("dim rises do not spend guard admission", () => {
  const g = new HdFlashGuard(350);
  g.apply(0, 1, 0);
  g.apply(0, 0, 50);
  assert.strictEqual(g.apply(0, 0.5, 100), 0.5);
});

test("flash guard admission is independent per lamp", () => {
  const g = new HdFlashGuard(350);
  g.apply(0, 1, 0);
  g.apply(0, 0, 50);
  assert.strictEqual(g.apply(1, 1, 100), 1);
});

test('interval 0 disables the guard', () => {
  const g = new HdFlashGuard(0);
  g.apply(0, 1, 0); g.apply(0, 0, 10);
  assert.strictEqual(g.apply(0, 1, 20), 1);
});

test("suppressed rises remain blocked until the inclusive interval", () => {
  const g = new HdFlashGuard(350);
  assert.strictEqual(g.apply(0, 0.55, 0), 0.55);
  assert.strictEqual(g.apply(0, 0.8, 10), 0.8, 'held brightness is not a new rise');
  assert.strictEqual(g.apply(0, 0.549, 20), 0.549);
  assert.strictEqual(g.apply(0, 0.55, 349), 0);
  assert.strictEqual(g.apply(0, 0.55, 350), 0.55, 'blocked requests never move the last accepted rise');
  assert.strictEqual(g.apply(0, 0.6, 351), 0.6);
});

test("guard reset clears lamp histories", () => {
  const g = new HdFlashGuard(100);
  g.apply(0, 1, 1000); g.apply(0, 0, 1010);
  assert.strictEqual(g.apply(0, 1, 1099), 0);
  assert.strictEqual(g.apply(0, 1, 1100), 1);
  g.apply(0, 0, 1110);
  g.reset();
  assert.strictEqual(g.apply(0, 1, 1111), 1);
});

// The renderer keeps one guard while the setting changes and while other
// layers win a lamp between two party rises.
test('a new interval applies from the next rise and keeps every lamp\'s history', () => {
  const g = new HdFlashGuard(350);
  g.apply(0, 1, 0); g.apply(0, 0, 50);
  g.setInterval(100);
  assert.strictEqual(g.apply(0, 1, 99), 0, 'the rise at 0 still counts');
  assert.strictEqual(g.apply(0, 1, 100), 1);
  g.apply(0, 0, 150);
  g.setInterval(0);
  assert.strictEqual(g.apply(0, 1, 151), 1, '0 turns it off');
  g.setInterval(350);
  g.apply(0, 0, 160);
  assert.strictEqual(g.apply(0, 1, 300), 0, 'the history survived the off spell: the rise at 100 counts');
  assert.strictEqual(g.apply(0, 1, 450), 1);
  assert.throws(() => g.setInterval(-1));
  assert.throws(() => g.setInterval(NaN));
});

test("another layer ends a held rise without spending one", () => {
  const g = new HdFlashGuard(350);
  assert.strictEqual(g.apply(0, 1, 0), 1);
  g.clear(0);
  assert.strictEqual(g.apply(0, 1, 100), 0, 'back from the other layer bright: a new rise, refused');
  assert.strictEqual(g.apply(0, 1, 350), 1, 'the refused rise never moved the last one');
  g.clear(7);
  assert.strictEqual(g.size, 1, 'clearing an unseen lamp keeps nothing for it');
});

test("guard counts its held lamps", () => {
  const g = new HdFlashGuard(350);
  g.apply(0, 1, 0); g.apply(1, 1, 0); g.apply(2, 0.2, 0);
  assert.strictEqual(g.brightCount, 2);
  g.apply(0, 0.1, 10);
  g.clear(1); g.clear(1); g.clear(9);
  assert.strictEqual(g.brightCount, 0);
  g.apply(0, 1, 400);
  g.reset();
  assert.strictEqual(g.brightCount, 0);
});

test('a clone keeps the interval and every lamp\'s history, and goes its own way after', () => {
  const g = new HdFlashGuard(350);
  g.apply(0, 1, 0);
  g.apply(1, 1, 100);
  g.apply(1, 0, 150);
  const c = g.clone();
  assert.strictEqual(c.brightCount, 1);
  assert.strictEqual(c.size, 2);
  assert.strictEqual(c.apply(1, 1, 300), 0, 'lamp 1 rose at 100: still inside the interval');
  assert.strictEqual(c.apply(1, 1, 460), 1);
  c.clear(0);
  assert.strictEqual(g.brightCount, 1, 'the original keeps its lamp 0 held');
  assert.strictEqual(g.apply(1, 1, 300), 0);
  g.setInterval(100);
  assert.strictEqual(c.apply(0, 1, 340), 0, 'the clone keeps its own interval');
});

// ── The strobe's permit per lamp ────────────────────────────────────────────
