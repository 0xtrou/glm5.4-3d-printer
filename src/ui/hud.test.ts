import test from 'node:test';
import assert from 'node:assert/strict';
import type { MachineStatus } from '../core/types.ts';
import { formatDuration, formatTemperature, phaseCaption, primaryIsPlay, primaryLabel } from './hud.ts';

const status = (patch: Partial<MachineStatus>): MachineStatus => ({
  phase: 'printing',
  paused: false,
  progress: 0.5,
  printProgress: 0.5,
  layer: 37,
  layerCount: 214,
  x: 110,
  y: 110,
  z: 10,
  nozzleTemp: 210,
  nozzleTarget: 210,
  bedTemp: 60,
  bedTarget: 60,
  fan: 1,
  speed: 48,
  moveIndex: 10,
  moveFraction: 0.5,
  filamentUsed: 10,
  printSeconds: 3600,
  estimatedPrintSeconds: 7200,
  speedMultiplier: 150,
  ...patch,
});

test('each phase has one plain sentence', () => {
  assert.equal(phaseCaption(status({ phase: 'idle' })), 'Ready to print');
  assert.equal(phaseCaption(status({ phase: 'homing' })), 'Homing the axes');
  assert.equal(phaseCaption(status({ phase: 'heating', nozzleTemp: 120 })), 'Heating the nozzle');
  assert.equal(phaseCaption(status({ phase: 'heating', nozzleTemp: 210 })), 'Heating the bed');
  assert.equal(phaseCaption(status({ phase: 'priming' })), 'Priming the nozzle');
  assert.equal(phaseCaption(status({ phase: 'printing' })), 'Printing layer 37 of 214');
  assert.equal(phaseCaption(status({ phase: 'finishing' })), 'Cooling down');
  assert.equal(phaseCaption(status({ phase: 'done' })), 'Print finished');
});

test('durations read the way people say them', () => {
  assert.equal(formatDuration(15120), '4h 12m');
  assert.equal(formatDuration(750), '12m 30s');
  assert.equal(formatDuration(45), '45s');
  assert.equal(formatDuration(0), '0s');
  assert.equal(formatDuration(-5), '0s');
  assert.equal(formatDuration(3600), '1h 00m');
});

test('a heater shows its target only while it has one', () => {
  assert.equal(formatTemperature(210, 210), '210 / 210 °C');
  assert.equal(formatTemperature(209.6, 210), '210 / 210 °C');
  assert.equal(formatTemperature(185, 0), '185 °C');
  assert.equal(formatTemperature(24, 0), '24 °C');
});

test('the main button never offers a pause when there is nothing to pause', () => {
  const inPhase = (phase: MachineStatus['phase'], patch: Partial<MachineStatus> = {}): MachineStatus => status({ phase, nozzleTarget: 0, bedTarget: 0, ...patch });
  assert.equal(primaryLabel(inPhase('idle'), false), 'Print');
  assert.equal(primaryLabel(inPhase('printing'), false), 'Pause');
  assert.equal(primaryLabel(inPhase('printing', { paused: true }), false), 'Resume');
  assert.equal(primaryLabel(inPhase('finishing'), false), 'Print again');
  assert.equal(primaryLabel(inPhase('done'), false), 'Print again');
  assert.equal(primaryLabel(inPhase('printing'), true), 'Slicing…');
  assert.deepEqual(
    (['idle', 'homing', 'heating', 'priming', 'printing', 'finishing', 'done'] as const).map((phase) => primaryIsPlay(inPhase(phase))),
    [true, false, false, false, false, true, true],
  );
  assert.equal(primaryIsPlay(inPhase('printing', { paused: true })), true);
});
