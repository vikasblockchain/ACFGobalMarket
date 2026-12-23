// Price-alert rules. Run: npm test (Node's own test runner; no extra packages).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canRearm, condFor, invalidAlert, liqProgress, MAX_ALERTS, MIN_REPEAT_MS, step, stepLiq, type PriceAlert,
} from '../src/lib/alertEngine.ts';

const T0 = 1_000_000;
const mk = (over: Partial<PriceAlert> = {}): PriceAlert => ({
  id: 'a', asset: 'XAU', cond: 'above', price: 100, repeat: false, createdAt: T0, armed: true, fired: 0, ...over,
});

test('condition follows the target: above the price waits for a rise, below for a fall', () => {
  assert.equal(condFor(110, 100), 'above');
  assert.equal(condFor(90, 100), 'below');
  assert.equal(condFor(100, 100), undefined);
  assert.equal(condFor(0, 100), undefined);
  assert.equal(condFor(-5, 100), undefined);
  assert.equal(condFor(Number.NaN, 100), undefined);
});

test('new alerts are refused when invalid', () => {
  assert.match(invalidAlert(0, 100, 0)!, /above 0/);
  assert.match(invalidAlert(Number.NaN, 100, 0)!, /above 0/);
  assert.match(invalidAlert(Infinity, 100, 0)!, /above 0/);
  assert.match(invalidAlert(110, undefined, 0)!, /No live price/);
  assert.match(invalidAlert(100, 100, 0)!, /above or below/);
  assert.match(invalidAlert(110, 100, MAX_ALERTS)!, /Delete some/);
  assert.equal(invalidAlert(110, 100, MAX_ALERTS - 1), undefined);
});

test('"above" fires once when the price reaches the level, including exactly at it', () => {
  const a = mk();
  assert.equal(step(a, 99.99, T0).fired, false);
  const r = step(a, 100, T0 + 1);
  assert.equal(r.fired, true);
  assert.equal(r.alert.armed, false);
  assert.equal(r.alert.fired, 1);
  assert.equal(r.alert.firedAt, T0 + 1);
  // one-time: never again, however the price moves
  let cur = r.alert;
  for (const px of [101, 90, 80, 120, 100]) {
    const s = step(cur, px, T0 + 10 * MIN_REPEAT_MS);
    assert.equal(s.fired, false);
    cur = s.alert;
  }
  assert.equal(cur.armed, false);
});

test('"below" fires when the price falls to the level; a gap past it also fires', () => {
  const a = mk({ cond: 'below', price: 50 });
  assert.equal(step(a, 50.01, T0).fired, false);
  assert.equal(step(a, 42, T0).fired, true); // jumped past the level between two ticks
});

test('an unchanged alert is returned as the same object (nothing to save)', () => {
  const a = mk();
  assert.equal(step(a, 90, T0).alert, a);
  assert.equal(step(a, 0, T0).alert, a);
  assert.equal(step(a, Number.NaN, T0).alert, a);
});

test('bad prices never fire', () => {
  for (const px of [0, -1, Number.NaN]) assert.equal(step(mk({ cond: 'below', price: 50 }), px, T0).fired, false);
});

test('repeat: re-arms only after the price moves 0.2% back AND a minute has passed', () => {
  let a = step(mk({ repeat: true }), 100.5, T0).alert; // fired
  assert.equal(a.armed, false);
  // moved back far enough, but too soon
  a = step(a, 99, T0 + MIN_REPEAT_MS - 1).alert;
  assert.equal(a.armed, false);
  // long enough, but hovering on the line (within 0.2%)
  a = step(a, 99.85, T0 + MIN_REPEAT_MS).alert;
  assert.equal(a.armed, false);
  // long enough and 0.2% back: armed again
  a = step(a, 99.8, T0 + MIN_REPEAT_MS).alert;
  assert.equal(a.armed, true);
  // and fires again on the next cross
  const r = step(a, 100.1, T0 + 2 * MIN_REPEAT_MS);
  assert.equal(r.fired, true);
  assert.equal(r.alert.fired, 2);
});

test('repeat on a "below" alert re-arms after the price rises back 0.2%', () => {
  let a = step(mk({ cond: 'below', price: 100, repeat: true }), 99, T0).alert;
  a = step(a, 100.19, T0 + MIN_REPEAT_MS).alert;
  assert.equal(a.armed, false);
  a = step(a, 100.2, T0 + MIN_REPEAT_MS).alert;
  assert.equal(a.armed, true);
});

test('a price jittering around the level fires a repeating alert at most once a minute', () => {
  let a = mk({ repeat: true });
  let fires = 0;
  // 10 minutes of ticks every second, swinging ±1% around the level
  for (let s = 0; s < 600; s++) {
    const r = step(a, s % 2 ? 101 : 99, T0 + s * 1000);
    if (r.fired) fires++;
    a = r.alert;
  }
  assert.ok(fires <= 10, `fired ${fires} times in 10 minutes`);
  assert.ok(fires >= 9, `should still repeat, fired ${fires}`);
});

test('re-arming a stopped alert is refused when the price is already past it', () => {
  const done = mk({ armed: false, fired: 1 });
  assert.match(canRearm(done, 105)!, /already/);
  assert.match(canRearm(done, 100)!, /already/);
  assert.equal(canRearm(done, 95), undefined);
  assert.match(canRearm(done, undefined)!, /No live price/);
  const below = mk({ cond: 'below', price: 50, armed: false });
  assert.match(canRearm(below, 49)!, /already/);
  assert.equal(canRearm(below, 51), undefined);
});

test('auto-close progress: 0 at the buy price, 1 at the auto-close price', () => {
  assert.equal(liqProgress(100, 90.5, 100), 0);
  assert.equal(liqProgress(100, 90.5, 90.5), 1);
  assert.ok(Math.abs(liqProgress(100, 90.5, 95.25)! - 0.5) < 1e-12);
  assert.ok(liqProgress(100, 90.5, 110)! < 0); // in profit
  // no auto-close (1x), or nonsense input
  assert.equal(liqProgress(100, 0, 95), undefined);
  assert.equal(liqProgress(100, 100, 95), undefined);
  assert.equal(liqProgress(100, 120, 95), undefined);
  assert.equal(liqProgress(0, 90, 95), undefined);
  assert.equal(liqProgress(100, 90, 0), undefined);
});

test('auto-close warning: once at 75%, again only after recovering below 60%', () => {
  let s = { warned: false, fire: false };
  const seq: [number, boolean][] = [
    [0.5, false], [0.74, false], [0.75, true], [0.9, false], [0.7, false], [0.61, false], [0.8, false],
    [0.59, false], [0.7, false], [0.76, true], [undefined as unknown as number, false],
  ];
  for (const [p, want] of seq) {
    s = stepLiq(s.warned, p);
    assert.equal(s.fire, want, `progress ${p}`);
  }
  assert.equal(stepLiq(true, undefined).warned, true); // no price: keep the state
});

test('real numbers: a 10x trade with a 95% auto-close warns ~7.1% below the buy price', () => {
  // the contract: liquidationUsd = entry * (lev*1e4 - 9500) / (lev*1e4)
  const entry = 3000, lev = 10;
  const liq = (entry * (lev * 1e4 - 9500)) / (lev * 1e4); // 2715
  assert.equal(liq, 2715);
  const warnAt = entry - 0.75 * (entry - liq); // 2786.25
  assert.equal(stepLiq(false, liqProgress(entry, liq, 2786.3)).fire, false);
  assert.equal(stepLiq(false, liqProgress(entry, liq, warnAt)).fire, true);
});
