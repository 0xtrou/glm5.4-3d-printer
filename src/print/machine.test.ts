import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { BED_SIZE, BUILD_HEIGHT, PRINT_PROFILE } from '../core/constants.ts';
import type { Toolpath } from '../core/types.ts';
import { Machine } from './machine.ts';
import { toSliceMesh } from './models.ts';
import { sliceMesh } from './slicer.ts';

const STEP = 1 / 60;
let cached: Toolpath | null = null;

/** A 20 x 20 x 10 mm box, sliced coarsely so the tests stay quick. */
function boxToolpath(): Toolpath {
  if (!cached) cached = sliceMesh(toSliceMesh(new THREE.BoxGeometry(20, 20, 10).translate(0, 0, 5)), { ...PRINT_PROFILE, layerHeight: 0.5 }, 'box');
  return cached;
}

/** Step a machine until `done` holds or `budget` real seconds have passed. Returns the seconds used. */
function run(machine: Machine, done: (m: Machine) => boolean, budget = 120): number {
  let used = 0;
  while (!done(machine) && used < budget) {
    machine.update(STEP);
    used += STEP;
  }
  return used;
}

test('the job runs homing, heating, priming, printing, finishing, done, each at a watchable pace', () => {
  const lines: string[] = [];
  const machine = new Machine(boxToolpath(), { onGcode: (line) => lines.push(line), speedMultiplier: 40 });
  const entered = new Map<string, number>();
  const order: string[] = [];
  let real = 0;
  let hottestNozzle = 0;
  let hottestBed = 0;
  machine.start();

  while (machine.status.phase !== 'done' && real < 120) {
    machine.update(STEP);
    real += STEP;
    const s = machine.status;
    if (order[order.length - 1] !== s.phase) {
      order.push(s.phase);
      entered.set(s.phase, real);
    }
    hottestNozzle = Math.max(hottestNozzle, s.nozzleTemp);
    hottestBed = Math.max(hottestBed, s.bedTemp);
    assert.ok(s.x >= -1e-6 && s.x <= BED_SIZE + 1e-6, `x = ${s.x}`);
    assert.ok(s.y >= -1e-6 && s.y <= BED_SIZE + 1e-6, `y = ${s.y}`);
    assert.ok(s.z >= -1e-6 && s.z <= BUILD_HEIGHT + 20, `z = ${s.z}`);
    assert.ok(s.progress >= 0 && s.progress <= 1);
  }

  assert.deepEqual(order, ['homing', 'heating', 'priming', 'printing', 'finishing', 'done']);
  assert.equal(machine.status.progress, 1);
  assert.ok(Math.abs(machine.status.x - BED_SIZE) < 1e-6 && Math.abs(machine.status.y - BED_SIZE) < 1e-6, 'the part is not presented');
  assert.ok(hottestNozzle <= 211 && hottestBed <= 61, `temperatures overshot: ${hottestNozzle} / ${hottestBed}`);
  assert.ok(machine.status.nozzleTemp <= 50, 'cooling did not finish');

  const homing = (entered.get('heating') ?? 0) - (entered.get('homing') ?? 0);
  const heating = (entered.get('priming') ?? 0) - (entered.get('heating') ?? 0);
  const priming = (entered.get('printing') ?? 0) - (entered.get('priming') ?? 0);
  assert.ok(homing > 2.5 && homing < 4.5, `homing took ${homing.toFixed(2)} s`);
  assert.ok(heating > 3.5 && heating < 6.5, `heating took ${heating.toFixed(2)} s`);
  assert.ok(priming > 0.5 && priming < 3.5, `priming took ${priming.toFixed(2)} s`);
  assert.ok(real < 60, `the whole job took ${real.toFixed(1)} s`);

  assert.ok(lines.includes('G28 ; home all axes'));
  assert.ok(lines.some((line) => line.startsWith('M109')));
  assert.ok(lines.some((line) => line.includes('; layer 5')));
  assert.equal(lines.filter((line) => line.startsWith('G1 X')).length, boxToolpath().extrudingMoves);
});

test('pausing freezes everything, resuming carries on', () => {
  const machine = new Machine(boxToolpath(), { speedMultiplier: 40 });
  machine.start();
  run(machine, (m) => m.status.phase === 'printing');
  machine.setPaused(true);
  assert.equal(machine.status.paused, true);
  const frozen = { ...machine.status };
  run(machine, () => false, 1);
  assert.deepEqual({ ...machine.status }, frozen);

  machine.setPaused(false);
  run(machine, () => false, 0.5);
  assert.notDeepEqual({ ...machine.status }, frozen);
});

test('seek jumps straight into the print, at temperature, and the end rolls into finishing', () => {
  const machine = new Machine(boxToolpath());
  machine.seek(0.5);
  assert.equal(machine.status.phase, 'printing');
  assert.ok(Math.abs(machine.status.printProgress - 0.5) < 0.02, `landed on ${machine.status.printProgress}`);
  assert.ok(Math.abs(machine.status.nozzleTemp - 210) < 1 && Math.abs(machine.status.bedTemp - 60) < 1);
  assert.ok(machine.status.layer > 0 && machine.status.moveIndex > 0);
  assert.ok(machine.status.printSeconds > 0);

  machine.seek(1);
  machine.update(STEP);
  assert.equal(machine.status.phase, 'finishing');
  assert.equal(machine.status.printProgress, 1);
});

test('at the end the head lifts off the part and leaves it at once, then cools away from it', () => {
  const machine = new Machine(boxToolpath());
  machine.seek(1);
  machine.update(STEP);
  assert.ok(machine.status.nozzleTemp > 150, 'the nozzle is still hot when the job ends');

  // 10 mm up at 8 mm/s, then two seconds of travel: less than four simulated seconds.
  run(machine, () => false, 0.14);
  const s = machine.status;
  assert.equal(s.phase, 'finishing', 'still cooling');
  assert.ok(Math.abs(s.x - BED_SIZE) < 1e-6 && Math.abs(s.y - BED_SIZE) < 1e-6, 'the head is still over the part');
  assert.ok(s.nozzleTemp > 60, 'the hot end has not cooled yet: the part is shown while it does');
  assert.equal(s.fan, 0);
});

test('doubling the multiplier halves the real time spent printing', () => {
  const printingTime = (multiplier: number): number => {
    const machine = new Machine(boxToolpath(), { speedMultiplier: multiplier });
    machine.start();
    run(machine, (m) => m.status.phase === 'printing');
    return run(machine, (m) => m.status.phase !== 'printing');
  };
  const slow = printingTime(20);
  const fast = printingTime(40);
  assert.ok(fast < slow * 0.6 && fast > slow * 0.4, `20x took ${slow.toFixed(2)} s, 40x took ${fast.toFixed(2)} s`);
});

test('odd time steps and a restart from done are handled', () => {
  const machine = new Machine(boxToolpath(), { speedMultiplier: 400 });
  machine.update(0.016);
  assert.equal(machine.status.phase, 'idle', 'idle does not advance');
  machine.start();
  for (const dt of [1000, -5, Number.NaN, 0]) machine.update(dt);
  const s = machine.status;
  assert.ok(['homing', 'heating', 'priming', 'printing', 'finishing', 'done'].includes(s.phase));
  for (const value of [s.x, s.y, s.z, s.nozzleTemp, s.bedTemp, s.progress]) assert.ok(Number.isFinite(value));

  machine.seek(1);
  run(machine, (m) => m.status.phase === 'done', 10);
  assert.equal(machine.status.phase, 'done');
  machine.start();
  assert.equal(machine.status.phase, 'homing');
  run(machine, () => false, 0.2);
  assert.ok(machine.status.progress < 0.04, 'the job did not start over');
});
