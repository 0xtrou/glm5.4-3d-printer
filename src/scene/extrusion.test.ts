import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { MM, sceneX, sceneZ } from '../core/constants.ts';
import { MOVE_KIND } from '../core/types.ts';
import type { Toolpath } from '../core/types.ts';
import { createExtrusionView } from './extrusion.ts';

type Row = [kind: number, layer: number, fromX: number, fromY: number, toX: number, toY: number, extrude: number];

/** Two layers by hand: a square, a hop, then one long line, so every count is known. */
function synthetic(): Toolpath {
  const rows: Row[] = [
    [MOVE_KIND.perimeter, 0, 100, 100, 120, 100, 1],
    [MOVE_KIND.perimeter, 0, 120, 100, 120, 120, 1],
    [MOVE_KIND.perimeter, 0, 120, 120, 100, 120, 1],
    [MOVE_KIND.perimeter, 0, 100, 120, 100, 100, 1],
    [MOVE_KIND.perimeter, 0, 100, 100, 90, 90, 0], // a hop: no plastic
    [MOVE_KIND.infill, 1, 90, 90, 90, 130, 1],
  ];
  const count = rows.length;
  const extrudedBefore = new Uint32Array(count + 1);
  let extrudingMoves = 0;
  let filamentMm = 0;
  rows.forEach((row, i) => {
    extrudedBefore[i] = extrudingMoves;
    if (row[6] > 0) {
      extrudingMoves++;
      filamentMm += row[6];
    }
  });
  extrudedBefore[count] = extrudingMoves;
  const pick = (column: number): Float32Array => Float32Array.from(rows, (row) => row[column]);
  return {
    modelId: 'synthetic',
    layerHeight: 0.28,
    extrusionWidth: 0.46,
    layerCount: 2,
    moveCount: count,
    kind: Uint8Array.from(rows, (row) => row[0]),
    layer: Uint16Array.from(rows, (row) => row[1]),
    fromX: pick(2),
    fromY: pick(3),
    toX: pick(4),
    toY: pick(5),
    length: Float32Array.from(rows, (row) => Math.hypot(row[4] - row[2], row[5] - row[3])),
    extrude: pick(6),
    feed: Float32Array.from(rows, () => 48),
    retract: new Float32Array(count),
    layers: [
      { index: 0, z: 0.28, firstMove: 0, moveCount: 5, solid: true },
      { index: 1, z: 0.56, firstMove: 5, moveCount: 1, solid: true },
    ],
    introMoves: 0,
    bounds: { minX: 90, minY: 90, maxX: 120, maxY: 130 },
    height: 0.56,
    filamentMm,
    extrudingMoves,
    extrudedBefore,
  };
}

function partsOf(view: ReturnType<typeof createExtrusionView>): { roads: THREE.InstancedMesh; active: THREE.Mesh } {
  const roads = view.group.children.find((child) => child instanceof THREE.InstancedMesh) as THREE.InstancedMesh | undefined;
  const active = view.group.children.find((child) => child instanceof THREE.Mesh && !(child instanceof THREE.InstancedMesh)) as THREE.Mesh | undefined;
  assert.ok(roads && active, 'the view needs its instanced roads and its active road');
  return { roads, active };
}

test('roads are placed, turned and sized from the toolpath, and revealed in print order', () => {
  const view = createExtrusionView();
  const toolpath = synthetic();
  view.setToolpath(toolpath);
  const { roads, active } = partsOf(view);
  assert.equal(roads.instanceMatrix.count, 5, 'one instance per extruding move');
  assert.equal(roads.count, 0, 'nothing is printed yet');
  assert.equal(active.visible, false);

  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const heading = new THREE.Vector3();

  roads.getMatrixAt(0, matrix);
  matrix.decompose(position, rotation, scale);
  assert.ok(Math.abs(position.x - sceneX(100)) < 1e-6 && Math.abs(position.y) < 1e-6 && Math.abs(position.z - sceneZ(100)) < 1e-6, `starts at ${position.x}, ${position.z}`);
  assert.ok(Math.abs(scale.x - 20 * MM) < 1e-6, `20 mm long, got ${scale.x}`);
  assert.ok(Math.abs(scale.y - 0.28 * MM) < 1e-9, 'as tall as a layer');
  heading.set(1, 0, 0).transformDirection(matrix);
  assert.ok(Math.abs(heading.x - 1) < 1e-6, 'a road along +x heads into +x');

  roads.getMatrixAt(1, matrix);
  matrix.decompose(position, rotation, scale);
  assert.ok(Math.abs(position.z - sceneZ(100)) < 1e-6, 'the second road starts where the first ended');
  heading.set(1, 0, 0).transformDirection(matrix);
  assert.ok(Math.abs(heading.z + 1) < 1e-6, `a road along +y in print space heads into -z in bed space, got ${heading.z}`);

  roads.getMatrixAt(4, matrix);
  matrix.decompose(position, rotation, scale);
  assert.ok(Math.abs(position.y - 0.28 * MM) < 1e-9, 'the infill sits on the second layer');
  assert.ok(Math.abs(scale.x - 40 * MM) < 1e-6, '40 mm long');

  for (let i = 0; i < 5; i++) {
    roads.getMatrixAt(i, matrix);
    for (const value of matrix.elements) assert.ok(Number.isFinite(value), `matrix ${i} is not finite`);
  }

  view.reveal(3, 0.5);
  assert.equal(roads.count, toolpath.extrudedBefore[3]);
  assert.equal(active.visible, true);
  active.matrix.decompose(position, rotation, scale);
  assert.ok(Math.abs(scale.x - 20 * MM * 0.5) < 1e-6, `the active road is half laid, got ${scale.x}`);

  view.reveal(4, 0.5); // the hop
  assert.equal(roads.count, 4);
  assert.equal(active.visible, false, 'no road is laid during a hop');

  view.reveal(5, 0.25);
  assert.equal(roads.count, 4);
  assert.equal(active.visible, true);

  view.reveal(6, 0);
  assert.equal(roads.count, 5);
  assert.equal(active.visible, false);

  view.reveal(999, 1);
  assert.equal(roads.count, 5, 'past the end, everything is printed');

  view.clear();
  assert.equal(roads.count, 0);
  view.dispose();
});
