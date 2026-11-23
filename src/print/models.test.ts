import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createModelGeometry, toSliceMesh } from './models.ts';
import { BED_SIZE, MODEL_PRESETS } from '../core/constants.ts';
import type { SliceMesh } from '../core/types.ts';

/** Heights the presets were designed to, in mm. */
const HEIGHTS: Record<string, number> = { vase: 80, pawn: 62, rocket: 115, gear: 14, heart: 30 };

function extent(mesh: SliceMesh): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], p[i + axis]);
      max[axis] = Math.max(max[axis], p[i + axis]);
    }
  }
  return { min, max };
}

/** Edges that are not shared by exactly two triangles running in opposite directions. */
function openEdges(mesh: SliceMesh): number {
  const p = mesh.positions;
  const idx = mesh.indices;
  const corner = (k: number): number => (idx ? idx[k] : k);
  // Same precision as the builder's vertex welding.
  const key = (v: number): string => `${Math.round(p[v * 3] * 1e4)},${Math.round(p[v * 3 + 1] * 1e4)},${Math.round(p[v * 3 + 2] * 1e4)}`;
  const uses = new Map<string, number>();
  const count = idx ? idx.length : p.length / 3;
  for (let t = 0; t + 2 < count; t += 3) {
    const a = key(corner(t));
    const b = key(corner(t + 1));
    const c = key(corner(t + 2));
    for (const edge of [`${a}>${b}`, `${b}>${c}`, `${c}>${a}`]) uses.set(edge, (uses.get(edge) ?? 0) + 1);
  }
  let open = 0;
  for (const [edge, used] of uses) {
    const [from, to] = edge.split('>');
    if (used !== 1 || uses.get(`${to}>${from}`) !== 1) open++;
  }
  return open;
}

for (const preset of MODEL_PRESETS) {
  test(`model "${preset.id}" is a closed mesh in print space`, () => {
    const mesh = toSliceMesh(createModelGeometry(preset.id));
    const box = extent(mesh);
    const triangles = (mesh.indices ? mesh.indices.length : mesh.positions.length / 3) / 3;

    assert.ok(triangles > 500, `only ${triangles} triangles`);
    assert.equal(openEdges(mesh), 0, 'the mesh has holes or loose edges');
    assert.ok(Math.abs(box.min[2]) < 1e-3, `the base is at z = ${box.min[2]}`);
    assert.ok(Math.abs(box.max[2] - HEIGHTS[preset.id]) < 1.5, `height is ${box.max[2]}`);
    for (const axis of [0, 1]) {
      assert.ok(box.max[axis] - box.min[axis] <= 100, `spans ${box.max[axis] - box.min[axis]} mm`);
    }
    // Every preset stands on the bed's axis. (A three-finned rocket is not symmetric in outline.)
    assert.ok(box.min[0] < 0 && box.max[0] > 0 && box.min[1] < 0 && box.max[1] > 0, 'the axis is outside the footprint');
    assert.ok(box.max[0] - box.min[0] < BED_SIZE);
  });
}

test('an unknown model id throws a RangeError', () => {
  assert.throws(() => createModelGeometry('benchy'), RangeError);
});

test('toSliceMesh keeps indexed and non-indexed geometry intact', () => {
  const box = new THREE.BoxGeometry(2, 2, 2);
  const indexed = toSliceMesh(box);
  assert.equal(indexed.indices?.length, 36);
  assert.equal(indexed.positions.length, 24 * 3);
  const flat = toSliceMesh(box.toNonIndexed());
  assert.equal(flat.indices, null);
  assert.equal(flat.positions.length, 36 * 3);
  assert.deepEqual([...flat.positions.slice(0, 3)], [...indexed.positions.slice(indexed.indices![0] * 3, indexed.indices![0] * 3 + 3)]);
});
