import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { BED_CENTER_MM, MODEL_PRESETS, PRINT_PROFILE } from '../core/constants.ts';
import { createMoveView, readMove } from '../core/toolpath.ts';
import { MOVE_KIND } from '../core/types.ts';
import type { SliceSettings, Toolpath } from '../core/types.ts';
import { createModelGeometry, toSliceMesh } from './models.ts';
import { sliceMesh } from './slicer.ts';

const COARSE: SliceSettings = { ...PRINT_PROFILE, layerHeight: 0.5 };
const NEAR = 1e-3;

const box = (): THREE.BufferGeometry => new THREE.BoxGeometry(20, 20, 10).translate(0, 0, 5);

const tube = (): THREE.BufferGeometry => {
  const shape = new THREE.Shape();
  shape.absarc(0, 0, 15, 0, Math.PI * 2, false);
  const hole = new THREE.Path();
  hole.absarc(0, 0, 8, 0, Math.PI * 2, true);
  shape.holes.push(hole);
  return new THREE.ExtrudeGeometry(shape, { depth: 10, bevelEnabled: false, curveSegments: 96 });
};

/** The perimeter rings of one layer, rebuilt from the toolpath. Each ring is a flat point list. */
function rings(toolpath: Toolpath, layer: number): number[][] {
  const info = toolpath.layers[layer];
  const found: number[][] = [];
  let ring: number[] = [];
  let lastX = NaN;
  let lastY = NaN;
  const view = createMoveView();
  for (let i = info.firstMove; i < info.firstMove + info.moveCount; i++) {
    readMove(toolpath, i, view);
    const continues = Math.abs(view.fromX - lastX) < NEAR && Math.abs(view.fromY - lastY) < NEAR;
    if (view.kind !== MOVE_KIND.perimeter || view.extrude <= 0 || (ring.length > 0 && !continues)) {
      if (ring.length > 0) found.push(ring);
      ring = [];
    }
    if (view.kind !== MOVE_KIND.perimeter || view.extrude <= 0) continue;
    if (ring.length === 0) ring.push(view.fromX, view.fromY);
    ring.push(view.toX, view.toY);
    lastX = view.toX;
    lastY = view.toY;
  }
  if (ring.length > 0) found.push(ring);
  return found;
}

function ringLength(ring: number[]): number {
  let total = 0;
  for (let i = 0; i + 3 < ring.length; i += 2) total += Math.hypot(ring[i + 2] - ring[i], ring[i + 3] - ring[i + 1]);
  return total;
}

function ringArea(ring: number[]): number {
  const loop = Float64Array.from(ring);
  let twice = 0;
  const n = loop.length / 2 - 1; // the last point repeats the first
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    twice += loop[i * 2] * loop[j * 2 + 1] - loop[j * 2] * loop[i * 2 + 1];
  }
  return twice / 2;
}

function meanRadius(ring: number[]): number {
  let total = 0;
  let count = 0;
  for (let i = 0; i + 1 < ring.length; i += 2) {
    total += Math.hypot(ring[i] - BED_CENTER_MM, ring[i + 1] - BED_CENTER_MM);
    count++;
  }
  return total / count;
}

function infillLength(toolpath: Toolpath, layer: number): number {
  const info = toolpath.layers[layer];
  let total = 0;
  for (let i = info.firstMove; i < info.firstMove + info.moveCount; i++) {
    if (toolpath.kind[i] === MOVE_KIND.infill) total += toolpath.length[i];
  }
  return total;
}

function checksum(toolpath: Toolpath): number {
  let sum = 0;
  for (let i = 0; i < toolpath.moveCount; i++) sum += toolpath.toX[i] * (i % 7) + toolpath.toY[i] * (i % 13) + toolpath.extrude[i] * 1000;
  return sum;
}

function assertFinite(toolpath: Toolpath): void {
  for (const column of [toolpath.fromX, toolpath.fromY, toolpath.toX, toolpath.toY, toolpath.length, toolpath.extrude, toolpath.feed, toolpath.retract]) {
    for (let i = 0; i < column.length; i++) assert.ok(Number.isFinite(column[i]), 'a coordinate is not a number');
  }
}

/** Every perimeter and infill road lies inside the model's outline plus half a road. */
function assertInside(toolpath: Toolpath, halfWidth: number, halfDepth: number): void {
  for (let i = 0; i < toolpath.moveCount; i++) {
    if (toolpath.extrude[i] <= 0) continue;
    if (toolpath.kind[i] !== MOVE_KIND.perimeter && toolpath.kind[i] !== MOVE_KIND.infill) continue;
    for (const x of [toolpath.fromX[i], toolpath.toX[i]]) assert.ok(Math.abs(x - BED_CENTER_MM) <= halfWidth + 0.3, `x = ${x}`);
    for (const y of [toolpath.fromY[i], toolpath.toY[i]]) assert.ok(Math.abs(y - BED_CENTER_MM) <= halfDepth + 0.3, `y = ${y}`);
  }
}

const average = (values: number[]): number => values.reduce((a, b) => a + b, 0) / values.length;

test('a 20 x 20 x 10 box at 0.5 mm: 20 layers, two closed perimeters, solid skin over a sparse core', () => {
  const toolpath = sliceMesh(toSliceMesh(box()), COARSE, 'box');
  assert.equal(toolpath.layerCount, 20);
  assert.ok(toolpath.introMoves > 0);
  const skin: number[] = [];
  const core: number[] = [];

  for (let layer = 0; layer < toolpath.layerCount; layer++) {
    const found = rings(toolpath, layer);
    assert.equal(found.length, 2, `layer ${layer} has ${found.length} perimeter rings`);
    const lengths = found.map(ringLength).sort((a, b) => b - a);
    for (const ring of found) {
      const first = ring.slice(0, 2);
      const last = ring.slice(-2);
      assert.ok(Math.hypot(first[0] - last[0], first[1] - last[1]) < 0.02, 'the ring does not close on itself');
    }
    assert.ok(Math.abs(lengths[0] - 4 * (20 - 0.46)) < 0.5, `outer ring is ${lengths[0]} mm`);
    assert.ok(Math.abs(lengths[1] - 4 * (20 - 3 * 0.46)) < 0.5, `inner ring is ${lengths[1]} mm`);
    (layer < 3 || layer >= 17 ? skin : core).push(infillLength(toolpath, layer));
  }
  assert.ok(average(skin) > 5 * average(core), `skin ${average(skin)} vs core ${average(core)}`);
  assertInside(toolpath, 10, 10);

  let travels = 0;
  for (let i = 0; i < toolpath.moveCount; i++) {
    if (toolpath.extrude[i] === 0) {
      travels++;
      assert.equal(toolpath.feed[i], COARSE.feed.travel);
      assert.ok(toolpath.length[i] > 0);
    } else {
      assert.ok(toolpath.length[i] > 0);
    }
  }
  assert.ok(travels > 20, 'layers should be joined by travels');
  assertFinite(toolpath);
});

test('the skirt sits outside the box and the prime line runs down the left edge of the bed', () => {
  const toolpath = sliceMesh(toSliceMesh(box()), COARSE, 'box');
  let skirt = 0;
  let prime = 0;
  let closest = Infinity;
  for (let i = 0; i < toolpath.moveCount; i++) {
    const x = toolpath.toX[i] - BED_CENTER_MM;
    const y = toolpath.toY[i] - BED_CENTER_MM;
    if (toolpath.kind[i] === MOVE_KIND.skirt) {
      skirt++;
      // How far the point is outside the box outline, a 20 mm square.
      closest = Math.min(closest, Math.hypot(Math.max(Math.abs(x) - 10, 0), Math.max(Math.abs(y) - 10, 0)));
    }
    if (toolpath.kind[i] === MOVE_KIND.prime && toolpath.extrude[i] > 0) {
      prime++;
      assert.ok(Math.abs(x + BED_CENTER_MM - 12) < 0.01 || Math.abs(x + BED_CENTER_MM - 13.2) < 0.01);
    }
  }
  assert.ok(skirt > 8);
  assert.ok(Math.abs(closest - COARSE.skirtDistance) < 0.1, `the closest skirt point is ${closest.toFixed(2)} mm outside the box`);
  assert.equal(prime, 2);
  assert.ok(toolpath.introMoves >= 3);
  assert.equal(toolpath.layer[toolpath.introMoves - 1], 0);
});

test('a tube: an outer wall and a hole wall per layer, wound the opposite way, and the hole stays empty', () => {
  const toolpath = sliceMesh(toSliceMesh(tube()), COARSE, 'tube');
  assert.equal(toolpath.layerCount, 20);
  for (let layer = 1; layer < toolpath.layerCount; layer++) {
    const found = rings(toolpath, layer);
    assert.equal(found.length, 4, `layer ${layer} has ${found.length} rings`);
    const outer = found.filter((ring) => ringArea(ring) > 0).map(meanRadius).sort((a, b) => b - a);
    const inner = found.filter((ring) => ringArea(ring) < 0).map(meanRadius).sort((a, b) => a - b);
    assert.ok(Math.abs(outer[0] - (15 - 0.23)) < 0.15 && Math.abs(outer[1] - (15 - 0.69)) < 0.15, `outer radii ${outer}`);
    assert.ok(Math.abs(inner[0] - (8 + 0.23)) < 0.15 && Math.abs(inner[1] - (8 + 0.69)) < 0.15, `hole radii ${inner}`);
  }
  const info = toolpath.layers[10];
  let lines = 0;
  for (let i = info.firstMove; i < info.firstMove + info.moveCount; i++) {
    if (toolpath.kind[i] !== MOVE_KIND.infill || toolpath.extrude[i] <= 0) continue;
    lines++;
    const mx = (toolpath.fromX[i] + toolpath.toX[i]) / 2 - BED_CENTER_MM;
    const my = (toolpath.fromY[i] + toolpath.toY[i]) / 2 - BED_CENTER_MM;
    const radius = Math.hypot(mx, my);
    assert.ok(radius > 8.4 && radius < 14.6, `an infill line crosses at radius ${radius}`);
  }
  assert.ok(lines > 3, 'the wall should carry infill');
});

for (const preset of MODEL_PRESETS) {
  test(`preset "${preset.id}" slices cleanly, and the same way twice`, () => {
    const geometry = createModelGeometry(preset.id);
    const first = sliceMesh(toSliceMesh(geometry), PRINT_PROFILE, preset.id);
    const second = sliceMesh(toSliceMesh(geometry), PRINT_PROFILE, preset.id);

    assert.equal(first.layerCount, Math.round(first.height / PRINT_PROFILE.layerHeight));
    assert.equal(first.extrudedBefore[first.moveCount], first.extrudingMoves);
    assert.ok(first.introMoves > 0);
    assert.ok(first.kind.some((kind) => kind === MOVE_KIND.skirt));
    assert.ok(first.moveCount < 400_000, `${first.moveCount} moves`);
    assert.ok(first.extrudingMoves > first.moveCount * 0.5, 'more printing than travelling');
    assert.equal(checksum(first), checksum(second));
    assertFinite(first);
    assert.ok(first.bounds.maxX - first.bounds.minX < 110 && first.bounds.maxY - first.bounds.minY < 110);
    for (let i = first.moveCount - 1; i >= 0; i--) {
      if (first.kind[i] === MOVE_KIND.perimeter || first.kind[i] === MOVE_KIND.infill) {
        const x = first.toX[i];
        const y = first.toY[i];
        assert.ok(x >= first.bounds.minX - 1e-3 && x <= first.bounds.maxX + 1e-3, 'a road lies outside the bounds');
        assert.ok(y >= first.bounds.minY - 1e-3 && y <= first.bounds.maxY + 1e-3, 'a road lies outside the bounds');
        break;
      }
    }
    if (preset.id === 'vase') assert.ok(first.moveCount < 150_000, `${first.moveCount} moves`);
  });
}

test('extruding moves chain: each starts where the last one stopped, or after a travel', () => {
  const toolpath = sliceMesh(toSliceMesh(box()), COARSE, 'box');
  for (let i = 1; i < toolpath.moveCount; i++) {
    const wasTravel = toolpath.extrude[i - 1] === 0;
    const joins = Math.abs(toolpath.fromX[i] - toolpath.toX[i - 1]) < NEAR && Math.abs(toolpath.fromY[i] - toolpath.toY[i - 1]) < NEAR;
    assert.ok(joins, `move ${i} starts away from where move ${i - 1} stopped`);
    if (toolpath.extrude[i - 1] > 0 && toolpath.extrude[i] > 0 && !wasTravel) {
      assert.ok(Math.abs(toolpath.fromX[i] - toolpath.toX[i - 1]) < NEAR);
    }
  }
});
