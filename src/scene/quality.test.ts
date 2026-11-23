import test from 'node:test';
import assert from 'node:assert/strict';
import type { QualityState } from '../core/types.ts';
import { QualityController, TIERS } from './quality.ts';

const fresh = (): QualityState => ({ tier: 0, pixelRatio: 2, bloom: true, antialias: true, shadows: true, avgFrameMs: 0, changes: 0 });

test('quality stays put on a fast machine and ignores frames from a hidden tab', () => {
  const state = fresh();
  const controller = new QualityController(state);
  for (let i = 0; i < 5000; i++) controller.push(10);
  assert.equal(state.tier, 0);
  for (let i = 0; i < 200; i++) controller.push(400);
  assert.equal(state.tier, 0);
  assert.ok(Math.abs(state.avgFrameMs - 10) < 0.5, `average is ${state.avgFrameMs}`);
});

test('quality steps down tier by tier on a slow machine, all the way to the cheapest', () => {
  const state = fresh();
  const controller = new QualityController(state);
  let changes = 0;
  for (let i = 0; i < 119; i++) controller.push(40);
  assert.equal(state.tier, 0, 'stepped down too early');
  for (let i = 0; i < 1300; i++) changes += controller.push(40) ? 1 : 0;
  assert.equal(state.tier, TIERS.length - 1);
  assert.equal(changes, TIERS.length - 1);
  assert.equal(state.bloom, false);
  assert.equal(state.antialias, true, 'multisampling is always on');
  assert.equal(state.shadows, false);
});

test('a fast frame now and then keeps a slow machine from ever stepping down', () => {
  const state = fresh();
  const controller = new QualityController(state);
  for (let i = 0; i < 5000; i++) controller.push(i % 50 === 0 ? 8 : 40);
  assert.equal(state.tier, 0);
});

test('quality climbs back one tier only after a long calm run', () => {
  const state = fresh();
  const controller = new QualityController(state);
  for (let i = 0; i < 1000; i++) controller.push(40);
  assert.equal(state.tier, TIERS.length - 1);
  for (let i = 0; i < 500; i++) controller.push(9);
  assert.equal(state.tier, TIERS.length - 1, 'climbed too soon');
  for (let i = 0; i < 200; i++) controller.push(9);
  assert.equal(state.tier, TIERS.length - 2);
  assert.equal(state.shadows, true);
  assert.equal(state.changes, TIERS.length);
});
