/**
 * The printable presets, generated in code. Every mesh is watertight and manifold, in
 * print space: millimetres, Z up, base at z = 0, centred on x = y = 0.
 */
import * as THREE from 'three';
import type { SliceMesh } from '../core/types.ts';

/** Path of a surface of revolution: [radius, height], walked from one end to the other. */
type Profile = Array<[number, number]>;

/** Bends a radius field: returns the radius at (height, angle) for a body of `radius`. */
type Modulator = (radius: number, z: number, theta: number) => number;

function vertexKey(x: number, y: number, z: number): string {
  return `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
}

/** Signed volume of a closed triangle mesh: positive when the faces point outwards. */
function signedVolume(positions: ArrayLike<number>, indices: ArrayLike<number>): number {
  let total = 0;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i] * 3;
    const b = indices[i + 1] * 3;
    const c = indices[i + 2] * 3;
    const ax = positions[a];
    const ay = positions[a + 1];
    const az = positions[a + 2];
    const bx = positions[b];
    const by = positions[b + 1];
    const bz = positions[b + 2];
    const cx = positions[c];
    const cy = positions[c + 1];
    const cz = positions[c + 2];
    total += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  return total / 6;
}

function build(positions: number[], indices: number[]): THREE.BufferGeometry {
  if (signedVolume(positions, indices) < 0) {
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const second = indices[i + 1];
      indices[i + 1] = indices[i + 2];
      indices[i + 2] = second;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * Revolve a profile around the z axis. A profile that starts or ends on the axis closes
 * by itself; `modulate` turns a round body into a radius field (ridges, fins).
 */
function revolve(profile: Profile, modulate: Modulator | null, segments: number): THREE.BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];
  const vertexIndex = new Map<string, number>();
  const rings: number[][] = [];

  for (const [radius, z] of profile) {
    const ring: number[] = [];
    for (let j = 0; j < segments; j++) {
      const theta = (j / segments) * Math.PI * 2;
      // A radius of 0 is a pole: always a single point, never bent by a modulator.
      const r = radius === 0 ? 0 : modulate ? modulate(radius, z, theta) : radius;
      const x = r * Math.cos(theta);
      const y = r * Math.sin(theta);
      const key = vertexKey(x, y, z);
      let index = vertexIndex.get(key);
      if (index === undefined) {
        index = positions.length / 3;
        vertexIndex.set(key, index);
        positions.push(x, y, z);
      }
      ring.push(index);
    }
    rings.push(ring);
  }

  for (let i = 0; i + 1 < rings.length; i++) {
    const lower = rings[i];
    const upper = rings[i + 1];
    for (let j = 0; j < segments; j++) {
      const next = (j + 1) % segments;
      const a = lower[j];
      const b = lower[next];
      const c = upper[next];
      const d = upper[j];
      if (a !== b && b !== c && a !== c) indices.push(a, c, b);
      if (a !== c && c !== d && a !== d) indices.push(a, d, c);
    }
  }
  return build(positions, indices);
}

/** Smooth a list of control points into a dense profile with a centripetal Catmull-Rom curve. */
function smoothProfile(points: Profile, samples: number, floorZ = 0): Profile {
  const curve = new THREE.CatmullRomCurve3(
    points.map(([r, z]) => new THREE.Vector3(r, z, 0)),
    false,
    'centripetal',
  );
  return curve.getPoints(samples).map((p) => [Math.max(p.x, 0), Math.max(p.y, floorZ)]);
}

function indexed(positions: ArrayLike<number>): THREE.BufferGeometry {
  const indices: number[] = [];
  for (let i = 0; i < positions.length / 3; i++) indices.push(i);
  return build(Array.from(positions), indices);
}

/* ---------- Presets ---------- */

function vase(): THREE.BufferGeometry {
  const height = 80;
  const wall = 1.6;
  const floor = 2;
  const outer = smoothProfile(
    [
      [17.5, 0],
      [19.5, 3],
      [24, 10],
      [29.5, 20],
      [32.5, 32],
      [33, 42],
      [31, 52],
      [27, 61],
      [23.5, 69],
      [21.5, 75],
      [21, height],
    ],
    90,
  );
  // Up the outside, over the rim, down the inside, across the floor to the axis.
  const path: Profile = [[0, 0], ...outer];
  path.push([outer[outer.length - 1][0] - wall, height]);
  for (let i = outer.length - 1; i >= 0; i--) {
    const [r, z] = outer[i];
    if (z <= floor) break;
    path.push([Math.max(r - wall, 0.4), z]);
  }
  const lowest = path[path.length - 1];
  path.push([lowest[0], floor], [0, floor]);

  // Eight ridges, turning 60 degrees from base to rim.
  const twist = Math.PI / 3 / height;
  return revolve(path, (r, z, theta) => r * (1 + 0.065 * Math.cos(8 * theta - twist * z)), 160);
}

function pawn(): THREE.BufferGeometry {
  const path = smoothProfile(
    [
      [0, 0],
      [20.5, 0],
      [21, 1.0],
      [20.3, 2.4],
      [17, 4],
      [13, 6.5],
      [10.5, 9.5],
      [8.0, 15],
      [6.5, 22],
      [6.1, 30],
      [6.6, 36.5],
      [8.6, 39.8],
      [12.3, 41.6],
      [12.4, 43.4],
      [8.6, 45.2],
      [7.21, 48.16],
    ],
    110,
  );
  const centre = 53.2;
  const radius = 8.8;
  for (let k = 1; k <= 28; k++) {
    const phi = ((-35 + (125 * k) / 28) * Math.PI) / 180;
    path.push([k === 28 ? 0 : radius * Math.cos(phi), centre + radius * Math.sin(phi)]);
  }
  return revolve(path, null, 128);
}

function finHeight(z: number): number {
  if (z >= 40) return 0;
  if (z <= 4) return 12;
  return 12 * Math.pow(1 - (z - 4) / 36, 1.3);
}

function rocket(): THREE.BufferGeometry {
  const path: Profile = [[0, 0]];
  const rows = 84;
  for (let i = 0; i <= rows; i++) {
    // Rows stop short of the tip so the last ring is still 2.4 mm wide; the pole closes it.
    const z = (i / rows) * 112;
    const r = z <= 62 ? 19 : 19 * Math.pow(Math.cos(((z - 62) / 53) * Math.PI * 0.5), 0.85);
    path.push([r, z]);
  }
  path.push([0, 115]);
  // Three fins are part of the same surface: narrow lobes of the radius that fade out above.
  const fins: Modulator = (r, z, theta) => r + finHeight(z) * Math.pow((1 + Math.cos(3 * theta)) / 2, 10);
  return revolve(path, fins, 240);
}

function gear(): THREE.BufferGeometry {
  const teeth = 18;
  const tip = 39;
  const root = 34.4;
  const shape = new THREE.Shape();
  const pitch = (Math.PI * 2) / teeth;
  for (let i = 0; i < teeth; i++) {
    const base = i * pitch;
    const corners: Array<[number, number]> = [
      [0.0, root],
      [0.22, tip],
      [0.46, tip],
      [0.68, root],
    ];
    for (const [offset, radius] of corners) {
      const angle = base + offset * pitch;
      const x = radius * Math.cos(angle);
      const y = radius * Math.sin(angle);
      if (i === 0 && offset === 0) shape.moveTo(x, y);
      else shape.lineTo(x, y);
    }
  }
  shape.closePath();
  const hole = new THREE.Path();
  hole.absarc(0, 0, 6, 0, Math.PI * 2, true);
  shape.holes.push(hole);

  const bevel = 1;
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: 12,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: 0.9,
    bevelSegments: 2,
    curveSegments: 24,
  });
  geometry.translate(0, 0, bevel);
  return indexed(geometry.getAttribute('position').array);
}

function heart(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(5, 5);
  shape.bezierCurveTo(5, 5, 4, 0, 0, 0);
  shape.bezierCurveTo(-6, 0, -6, 7, -6, 7);
  shape.bezierCurveTo(-6, 11, -3, 15.4, 5, 19);
  shape.bezierCurveTo(12, 15.4, 16, 11, 16, 7);
  shape.bezierCurveTo(16, 7, 16, 0, 10, 0);
  shape.bezierCurveTo(7, 0, 5, 5, 5, 5);
  // 22 by 19 units become about 62 by 54 mm, centred, tip towards the front of the bed.
  const scale = 2.82;
  const points = shape.getPoints(16).map((p) => new THREE.Vector2((p.x - 5) * scale, (p.y - 9.5) * scale));
  const flat = new THREE.Shape(points);
  const bevel = 3;
  const geometry = new THREE.ExtrudeGeometry(flat, {
    depth: 24,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: 2.4,
    bevelSegments: 3,
    curveSegments: 16,
  });
  geometry.translate(0, 0, bevel);
  return indexed(geometry.getAttribute('position').array);
}

/* ---------- Public API ---------- */

/** The mesh of a preset, in print space. Throws a RangeError on an unknown id. */
export function createModelGeometry(id: string): THREE.BufferGeometry {
  switch (id) {
    case 'vase':
      return vase();
    case 'pawn':
      return pawn();
    case 'rocket':
      return rocket();
    case 'gear':
      return gear();
    case 'heart':
      return heart();
    default:
      throw new RangeError(`Unknown model id "${id}"`);
  }
}

/** Copy a three.js geometry into the flat form the slicer reads. */
export function toSliceMesh(geometry: THREE.BufferGeometry): SliceMesh {
  const position = geometry.getAttribute('position');
  const count = position.count;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    positions[i * 3] = position.getX(i);
    positions[i * 3 + 1] = position.getY(i);
    positions[i * 3 + 2] = position.getZ(i);
  }
  const index = geometry.getIndex();
  if (!index) return { positions, indices: null };
  const indices = new Uint32Array(index.count);
  for (let i = 0; i < index.count; i++) indices[i] = index.getX(i);
  return { positions, indices };
}
