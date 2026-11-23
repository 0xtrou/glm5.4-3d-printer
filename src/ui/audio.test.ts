import test from 'node:test';
import assert from 'node:assert/strict';
import type { MachineStatus } from '../core/types.ts';
import { audioParams } from './audio.ts';

const status = (patch: Partial<MachineStatus>): MachineStatus => ({
  phase: 'printing',
  paused: false,
  progress: 0.5,
  printProgress: 0.5,
  layer: 10,
  layerCount: 100,
  x: 110,
  y: 110,
  z: 3,
  nozzleTemp: 210,
  nozzleTarget: 210,
  bedTemp: 60,
  bedTarget: 60,
  fan: 1,
  speed: 48,
  moveIndex: 10,
  moveFraction: 0.5,
  filamentUsed: 10,
  printSeconds: 10,
  estimatedPrintSeconds: 20,
  speedMultiplier: 30,
  ...patch,
});

test('the machine is silent when idle or paused, whatever its temperature', () => {
  for (const patch of [{ phase: 'idle' as const }, { paused: true }]) {
    const params = audioParams(status(patch));
    assert.equal(params.humGain, 0, `${JSON.stringify(patch)} hums`);
    assert.equal(params.fanGain, 0, `${JSON.stringify(patch)} has fan noise`);
  }
});

test('after a job the hotend fan keeps cooling until the nozzle is cold', () => {
  const justFinished = audioParams(status({ phase: 'done' }));
  const cooled = audioParams(status({ phase: 'done', nozzleTemp: 40 }));
  assert.equal(justFinished.humGain, 0);
  assert.ok(justFinished.fanGain > 0, 'the hotend fan should still be heard');
  assert.equal(cooled.fanGain, 0);
});

test('the hum rises with the head speed and stays inside its range', () => {
  assert.ok(audioParams(status({ speed: 1 })).humHz < audioParams(status({ speed: 48 })).humHz);
  assert.ok(audioParams(status({ speed: 48 })).humHz < audioParams(status({ speed: 150 })).humHz);
  assert.equal(audioParams(status({ speed: 150 })).humHz, audioParams(status({ speed: 400 })).humHz);
  assert.ok(audioParams(status({ speed: 1 })).humGain < audioParams(status({ speed: 48 })).humGain);
  assert.ok(audioParams(status({ speed: 150 })).humGain <= 0.12);
});

test('the fan noise follows the part-cooling fan, with a floor while the nozzle is hot', () => {
  const off = audioParams(status({ fan: 0, nozzleTemp: 30 }));
  const hot = audioParams(status({ fan: 0, nozzleTemp: 200 }));
  const on = audioParams(status({ fan: 1, nozzleTemp: 200 }));
  assert.equal(off.fanGain, 0);
  assert.ok(hot.fanGain > 0 && hot.fanGain < on.fanGain);
  assert.ok(on.fanGain <= 0.12);
});
