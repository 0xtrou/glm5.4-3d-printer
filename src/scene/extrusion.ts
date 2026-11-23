/**
 * The deposited plastic: one instanced beam per road, revealed in print order, plus the
 * single beam being laid down right now and a ghost of the finished model.
 *
 * Nothing is written to the instance buffer after `setToolpath`: revealing is only a
 * change of `count`, so a print with a few hundred thousand roads costs nothing per frame.
 */
import * as THREE from 'three';
import { MM, sceneX, sceneZ } from '../core/constants.ts';
import { MOVE_KIND } from '../core/types.ts';
import type { ExtrusionView, Toolpath } from '../core/types.ts';
import { createFilamentMaterial } from './materials.ts';

/** A point of the road's cross-section: across the width, then height, both 0 to 1. */
type Profile = Array<[number, number]>;

/** The rounded top runs from one shoulder over to the other as one smooth band. */
const CROWN: Profile = [
  [1, 0.6],
  [0.933, 0.8],
  [0.75, 0.946],
  [0.5, 1],
  [0.25, 0.946],
  [0.067, 0.8],
  [0, 0.6],
];
const OUTLINE: Profile = [[0, 0], [1, 0], ...CROWN];

/**
 * A unit road: 1 long along +x starting at the origin, 1 wide across z (centred),
 * 1 tall from its base. Bands do not share vertices, so edges stay crisp where they should.
 */
function roadGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];
  const band = (profile: Profile, flip: boolean): void => {
    const base = positions.length / 3;
    for (const [across, up] of profile) {
      positions.push(0, up, across - 0.5, 1, up, across - 0.5);
    }
    for (let i = 0; i + 1 < profile.length; i++) {
      const a = base + i * 2;
      const b = a + 1;
      const c = a + 3;
      const d = a + 2;
      if (flip) indices.push(a, d, c, a, c, b);
      else indices.push(a, b, c, a, c, d);
    }
  };
  band(CROWN, false);
  // Sides climb from the base to the shoulder on the right and come back down on the left,
  // so both wind outwards.
  band(
    [
      [1, 0],
      [1, 0.6],
    ],
    false,
  );
  band(
    [
      [0, 0.6],
      [0, 0],
    ],
    false,
  );
  // End caps: the outline is convex, so a fan from its first point covers it.
  for (const end of [0, 1]) {
    const base = positions.length / 3;
    for (const [across, up] of OUTLINE) positions.push(end, up, across - 0.5);
    for (let i = 1; i + 1 < OUTLINE.length; i++) {
      if (end === 0) indices.push(base, base + i, base + i + 1);
      else indices.push(base, base + i + 1, base + i);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** A whole road is one colour; infill reads a touch darker where it shows between walls. */
const ROAD_TINT = new THREE.Color('#ffffff');
const INFILL_TINT = new THREE.Color('#d4d6dc');

export function createExtrusionView(): ExtrusionView {
  const geometry = roadGeometry();
  const material = createFilamentMaterial('#ff6a45');
  /** The ghost at full strength; it is drawn from these two as it fades. */
  const GHOST_OPACITY = 0.17;
  const GHOST_GLOW = 0.26;
  const ghostMaterial = new THREE.MeshStandardMaterial({
    color: '#ff6a45',
    emissive: '#ff6a45',
    emissiveIntensity: GHOST_GLOW,
    transparent: true,
    opacity: GHOST_OPACITY,
    roughness: 0.4,
    metalness: 0,
    depthWrite: false,
  });

  const group = new THREE.Group();
  // The ghost comes in print space (mm, Z up): turn it into bed space and scale it.
  const ghostHolder = new THREE.Group();
  ghostHolder.rotation.x = -Math.PI / 2;
  ghostHolder.scale.setScalar(MM);
  group.add(ghostHolder);

  const active = new THREE.Mesh(geometry, material);
  active.name = "active-road";
  active.visible = false;
  active.castShadow = true;
  active.receiveShadow = true;
  group.add(active);

  let mesh: THREE.InstancedMesh | null = null;
  let toolpath: Toolpath | null = null;
  let ghost: THREE.Mesh | null = null;
  let ghostWanted = false;
  let ghostAlpha = 1;
  let shadows = true;

  // Scratch objects for the frame loop.
  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);

  /** Brings the ghost in line with whether it is wanted and how far it has faded. */
  const showGhost = (): void => {
    if (!ghost) return;
    ghost.visible = ghostWanted && ghostAlpha > 0.01;
    ghostMaterial.opacity = GHOST_OPACITY * ghostAlpha;
    ghostMaterial.emissiveIntensity = GHOST_GLOW * ghostAlpha;
  };

  /** Where a road starts, how it is turned and how big it is. */
  const pose = (move: number, length: number): void => {
    const source = toolpath as Toolpath;
    const layer = source.layer[move];
    position.set(sceneX(source.fromX[move]), layer * source.layerHeight * MM, sceneZ(source.fromY[move]));
    // +y in print space is -z in bed space, so a road along +y turns by +90 degrees.
    quaternion.setFromAxisAngle(up, Math.atan2(source.toY[move] - source.fromY[move], source.toX[move] - source.fromX[move]));
    scale.set(length * MM, source.layerHeight * MM, source.extrusionWidth * (layer === 0 ? 1.1 : 1) * MM);
    matrix.compose(position, quaternion, scale);
  };

  return {
    group,
    setToolpath: (next: Toolpath) => {
      if (mesh) {
        mesh.removeFromParent();
        mesh.dispose();
      }
      toolpath = next;
      mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, next.extrudingMoves));
      mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
      mesh.frustumCulled = false;
      mesh.castShadow = shadows;
      mesh.receiveShadow = true;
      let instance = 0;
      for (let move = 0; move < next.moveCount; move++) {
        if (next.extrude[move] <= 0) continue;
        pose(move, next.length[move]);
        mesh.setMatrixAt(instance, matrix);
        mesh.setColorAt(instance, next.kind[move] === MOVE_KIND.infill ? INFILL_TINT : ROAD_TINT);
        instance++;
      }
      mesh.name = "roads";
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.count = 0;
      group.add(mesh);
      active.visible = false;
    },
    reveal: (moveIndex: number, moveFraction: number) => {
      if (!mesh || !toolpath) return;
      const total = toolpath.moveCount;
      const index = Math.min(Math.max(moveIndex, 0), total);
      mesh.count = toolpath.extrudedBefore[index];
      // The road under the nozzle is drawn by the single mesh, growing along the move.
      const printing = index < total && toolpath.extrude[index] > 0 && moveFraction > 0.002 && moveFraction < 0.998;
      active.visible = printing;
      if (printing) {
        pose(index, Math.max(toolpath.length[index] * moveFraction, 0.02));
        active.matrixAutoUpdate = false;
        active.matrix.copy(matrix);
        active.matrixWorldNeedsUpdate = true;
      }
    },
    setColor: (color: string) => {
      material.color.set(color);
      ghostMaterial.color.set(color);
      ghostMaterial.emissive.set(color);
    },
    setGhost: (model: THREE.BufferGeometry | null) => {
      if (ghost) {
        ghost.removeFromParent();
        ghost.geometry.dispose();
        ghost = null;
      }
      if (!model) return;
      ghost = new THREE.Mesh(model, ghostMaterial);
      ghost.name = "ghost";
      ghostHolder.add(ghost);
      showGhost();
    },
    setGhostVisible: (visible: boolean) => {
      ghostWanted = visible;
      showGhost();
    },
    setGhostOpacity: (alpha: number) => {
      ghostAlpha = Math.min(Math.max(Number.isFinite(alpha) ? alpha : 0, 0), 1);
      showGhost();
    },
    setShadows: (enabled: boolean) => {
      shadows = enabled;
      if (mesh) mesh.castShadow = enabled;
      active.castShadow = enabled;
    },
    clear: () => {
      if (mesh) mesh.count = 0;
      active.visible = false;
    },
    dispose: () => {
      if (mesh) mesh.dispose();
      if (ghost) ghost.geometry.dispose();
      geometry.dispose();
      material.dispose();
      ghostMaterial.dispose();
      group.removeFromParent();
    },
  };
}
