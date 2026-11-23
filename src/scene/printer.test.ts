import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { BED_SIZE, BUILD_HEIGHT, RIG, sceneX, sceneY, sceneZ } from '../core/constants.ts';
import { createPrinterRig } from './printer.ts';

const NEAR = 1e-6;

test('the nozzle tip lands where the toolpath says, on the bed point being printed, all over the build volume', () => {
  const rig = createPrinterRig();
  const tip = new THREE.Vector3();
  const onBed = new THREE.Vector3();

  for (let i = 0; i <= 8; i++) {
    for (let j = 0; j <= 8; j++) {
      const x = (i / 8) * BED_SIZE;
      const y = (j / 8) * BED_SIZE;
      const z = ((i * 8 + j) / 64) * BUILD_HEIGHT;
      rig.setPose({ x, y, z, spool: i + j, fan: 0, hotendFan: 0 });

      rig.parts.nozzleTip.getWorldPosition(tip);
      assert.ok(Math.abs(tip.x - sceneX(x)) < NEAR, `tip x for (${x}, ${y}, ${z}): ${tip.x}`);
      assert.ok(Math.abs(tip.y - (RIG.bedSurfaceY + sceneY(z))) < NEAR, `tip y for (${x}, ${y}, ${z}): ${tip.y}`);
      // The bed is fixed, so the head itself travels to the back and the front.
      assert.ok(Math.abs(tip.z - sceneZ(y)) < NEAR, `tip z for (${x}, ${y}, ${z}): ${tip.z}`);

      // The bed point the toolpath names must have slid to sit right under the tip.
      onBed.set(sceneX(x), 0, sceneZ(y));
      rig.parts.bedGroup.localToWorld(onBed);
      assert.ok(Math.abs(onBed.x - tip.x) < NEAR && Math.abs(onBed.z - tip.z) < NEAR, `bed point for (${x}, ${y}) is at ${onBed.x}, ${onBed.z}`);
      assert.ok(Math.abs(tip.y - onBed.y - sceneY(z)) < NEAR, 'the tip is not at its printed height above the bed point');

      assert.equal(rig.parts.spool.rotation.x, i + j);
    }
  }
  rig.dispose();
});

test('the rig stays light and inside its envelope', () => {
  const rig = createPrinterRig();
  let meshes = 0;
  let triangles = 0;
  rig.group.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    meshes++;
    const geometry = object.geometry;
    const position = geometry.getAttribute('position');
    assert.ok(position.count > 0, 'an empty mesh');
    triangles += (geometry.index ? geometry.index.count : position.count) / 3;
  });
  const box = new THREE.Box3().setFromObject(rig.group);
  rig.dispose();

  assert.ok(meshes < 80, `${meshes} meshes`);
  assert.ok(triangles < 120000, `${triangles} triangles`);
  assert.ok(Math.abs(box.min.y) < 1e-6, `the printer floats at y = ${box.min.y}`);
  assert.ok(box.max.x - box.min.x < RIG.width + 10 && box.max.z - box.min.z < RIG.depth + 10, 'wider than its envelope');
  // The frame is 48 cm tall; the spool on its arm reaches 73.
  assert.ok(box.max.y < RIG.height + 26, `taller than its envelope: ${box.max.y}`);
});
