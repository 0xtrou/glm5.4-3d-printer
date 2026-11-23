/**
 * The printer, built from primitives, and the kinematics that put the nozzle where the
 * toolpath says. Scene units are centimetres, the floor is y = 0 and the printer faces
 * the viewer at +z.
 *
 * The bed never moves. The crossbar slides front to back on two side rails, those rails
 * rise on two posts at the back (lead screws turn with them), and the carriage slides
 * along the crossbar. So x moves the carriage, y moves the crossbar and z lifts the frame.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BED_CENTER_MM, RIG, sceneX, sceneY, sceneZ } from '../core/constants.ts';
import type { MaterialLibrary, PrinterPose, PrinterRig } from '../core/types.ts';
import { createFilamentMaterial, createMaterials } from './materials.ts';

/** Height of the X rail's centre above the nozzle tip. */
const RAIL_ABOVE_TIP = 4.4;
/** How far behind the nozzle tip the X rail's centre sits, towards the back. */
const RAIL_BEHIND_TIP = 3.6;
/** Top of the base frame: rubber feet plus a 4 cm extrusion. */
const BASE_TOP = 4.8;
/** x of the two uprights and of everything bolted to them. */
const UPRIGHT_X = 19.5;
/** One turn of a lead screw lifts the gantry 8 mm. */
const LEAD_SCREW_PITCH = 8;
/** Depth of the two posts that carry the lifting frame, and of the top bar. */
const POST_Z = -17.5;
/** The side rails start on the front face of the posts and reach forward over the bed. */
const SIDE_RAIL_FROM = POST_Z + 2;
const SIDE_RAIL_LENGTH = 26;
const SIDE_RAIL_Z = SIDE_RAIL_FROM + SIDE_RAIL_LENGTH / 2;
const HALF = Math.PI / 2;

const UNIT_SCALE = new THREE.Vector3(1, 1, 1);

function at(x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.Matrix4 {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
    UNIT_SCALE,
  );
}

/** A part that moves on its own: placed now, animated later. */
function part(geometry: THREE.BufferGeometry, material: THREE.Material, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  mesh.rotation.set(rx, ry, rz);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** Several geometries into one mesh, so the printer needs few draw calls. */
function fused(geometries: THREE.BufferGeometry[], material: THREE.Material): THREE.Mesh {
  const flat = geometries.map((geometry) => {
    const copy = geometry.index ? geometry.toNonIndexed() : geometry;
    if (copy !== geometry) geometry.dispose();
    return copy;
  });
  const mesh = part(mergeGeometries(flat, false), material);
  for (const geometry of flat) geometry.dispose();
  return mesh;
}

/** Collects the parts that never move and merges them by material. */
class StaticBatch {
  private readonly parts = new Map<THREE.Material, THREE.BufferGeometry[]>();

  add(source: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): void {
    this.addUnder(at(x, y, z, rx, ry, rz), source, material);
  }

  /** Place a part inside something already positioned: `base` first, then the offset. */
  addUnder(base: THREE.Matrix4, source: THREE.BufferGeometry, material: THREE.Material, lx = 0, ly = 0, lz = 0): void {
    const geometry = source.index ? source.toNonIndexed() : source;
    if (geometry !== source) source.dispose();
    if (lx !== 0 || ly !== 0 || lz !== 0) geometry.translate(lx, ly, lz);
    geometry.applyMatrix4(base);
    const list = this.parts.get(material);
    if (list) list.push(geometry);
    else this.parts.set(material, [geometry]);
  }

  flush(parent: THREE.Object3D): void {
    for (const [material, geometries] of this.parts) {
      const mesh = fused(geometries, material);
      // Named after its material colour, so a diagnostic can hide it: rig-static-1c1d21.
      mesh.name = `${parent.name || "part"}-static-${(material as THREE.MeshStandardMaterial).color.getHexString()}`;
      parent.add(mesh);
    }
    this.parts.clear();
  }
}

type Grooves = readonly [boolean, boolean, boolean, boolean];

/** Cross-section of an aluminium extrusion with a V-slot groove on each chosen face. */
function vslotShape(width: number, height: number, grooves: Grooves): THREE.Shape {
  const halfWidth = width / 2;
  const halfHeight = height / 2;
  const shape = new THREE.Shape();
  const edge = (fromX: number, fromY: number, toX: number, toY: number, groove: boolean, inwardX: number, inwardY: number): void => {
    shape.lineTo(fromX, fromY);
    if (!groove) return;
    const middleX = (fromX + toX) / 2;
    const middleY = (fromY + toY) / 2;
    const alongX = toX - fromX;
    const alongY = toY - fromY;
    const edgeLength = Math.hypot(alongX, alongY);
    const mouth = Math.min(width, height) * 0.36;
    const depth = Math.min(width, height) * 0.16;
    shape.lineTo(middleX - (alongX / edgeLength) * (mouth / 2), middleY - (alongY / edgeLength) * (mouth / 2));
    shape.lineTo(middleX + inwardX * depth, middleY + inwardY * depth);
    shape.lineTo(middleX + (alongX / edgeLength) * (mouth / 2), middleY + (alongY / edgeLength) * (mouth / 2));
  };
  shape.moveTo(-halfWidth, -halfHeight);
  edge(-halfWidth, -halfHeight, halfWidth, -halfHeight, grooves[0], 0, 1);
  edge(halfWidth, -halfHeight, halfWidth, halfHeight, grooves[1], -1, 0);
  edge(halfWidth, halfHeight, -halfWidth, halfHeight, grooves[2], 0, -1);
  edge(-halfWidth, halfHeight, -halfWidth, -halfHeight, grooves[3], 1, 0);
  shape.closePath();
  return shape;
}

/** An aluminium extrusion of this cross-section, running along z and centred on the origin. */
function vslot(width: number, height: number, length: number, grooves: Grooves): THREE.BufferGeometry {
  const geometry = new THREE.ExtrudeGeometry(vslotShape(width, height, grooves), { depth: length, bevelEnabled: false });
  geometry.translate(0, 0, -length / 2);
  return geometry;
}

/** A NEMA17 stepper: a 4.2 cm black cube whose shaft comes out of its top (+y). */
function stepper(batch: StaticBatch, m: MaterialLibrary, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): void {
  const base = at(x, y, z, rx, ry, rz);
  batch.addUnder(base, new THREE.BoxGeometry(4.2, 3.6, 4.2), m.plasticBlack, 0, -0.3, 0);
  batch.addUnder(base, new THREE.BoxGeometry(4.2, 0.6, 4.2), m.plasticBlack, 0, 1.8, 0);
  batch.addUnder(base, new THREE.BoxGeometry(4.2, 0.3, 4.2), m.plasticBlack, 0, -2.25, 0);
  batch.addUnder(base, new THREE.CylinderGeometry(1.1, 1.1, 0.4, 24), m.plasticBlack, 0, 2.3, 0);
  batch.addUnder(base, new THREE.CylinderGeometry(0.25, 0.25, 1.6, 12), m.steel, 0, 3.1, 0);
  batch.addUnder(base, new THREE.BoxGeometry(1.6, 0.9, 0.8), m.rubber, 0, -1.4, 2.4);
}

/** A fan's rotor: a hub with tilted blades, spinning about the group's local z. */
function rotor(material: THREE.Material, radius: number, blades: number): THREE.Group {
  const geometries: THREE.BufferGeometry[] = [];
  for (let i = 0; i < blades; i++) {
    const blade = new THREE.BoxGeometry(radius * 0.84, radius * 0.4, 0.07);
    blade.translate(radius * 0.56, 0, 0);
    blade.rotateX(0.55);
    blade.rotateZ((i / blades) * Math.PI * 2);
    geometries.push(blade);
  }
  const hub = new THREE.CylinderGeometry(0.5, 0.5, 0.36, 16);
  hub.rotateX(HALF);
  geometries.push(hub);
  const group = new THREE.Group();
  group.add(fused(geometries, material));
  return group;
}

/** The square frame a fan sits in, open in the middle. */
function fanFrame(material: THREE.Material, size: number, depth: number): THREE.Mesh {
  const bar = size * 0.14;
  const geometries = [
    new THREE.BoxGeometry(size, bar, depth).translate(0, (size - bar) / 2, 0),
    new THREE.BoxGeometry(size, bar, depth).translate(0, -(size - bar) / 2, 0),
    new THREE.BoxGeometry(bar, size - 2 * bar, depth).translate((size - bar) / 2, 0, 0),
    new THREE.BoxGeometry(bar, size - 2 * bar, depth).translate(-(size - bar) / 2, 0, 0),
  ];
  return fused(geometries, material);
}

/** The first picture on the printer's display, before the effects take it over. */
function paintBootScreen(canvas: HTMLCanvasElement): void {
  const context = canvas.getContext('2d');
  if (!context) return;
  context.fillStyle = '#0b2b4b';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#eaf2fb';
  context.font = 'bold 22px sans-serif';
  context.fillText('GLM 5.4 3D', 18, 52);
  context.font = '16px monospace';
  context.fillText('Ready to print', 18, 92);
  context.fillText('Nozzle  24 °C', 18, 122);
  context.fillText('Bed     24 °C', 18, 148);
}

const DEG = Math.PI / 180;

/** Build the printer. What never moves is merged by material; what moves keeps its own group. */
export function createPrinterRig(): PrinterRig {
  const m = createMaterials();
  const filament = createFilamentMaterial('#ff6a45');
  const heaterAlu = new THREE.MeshStandardMaterial({ color: '#9a9da4', metalness: 0.85, roughness: 0.55, envMapIntensity: 0.4 });
  // Powder-coated steel: a mirror here reflected the studio until it glared around the bed.
  const carriagePaint = new THREE.MeshStandardMaterial({ color: '#1b1c20', metalness: 0.2, roughness: 0.8, envMapIntensity: 0.25 });
  const statusLed = new THREE.MeshStandardMaterial({ color: '#0a0a0c', emissive: '#8a93a3', emissiveIntensity: 0.6, roughness: 0.4 });
  const group = new THREE.Group();
  group.name = "rig";
  const batch = new StaticBatch();

  /* ---------- Base: two side rails on feet, joined by crossbars ---------- */
  for (const side of [-1, 1]) {
    batch.add(vslot(4, 4, 44, [true, false, true, false]), m.aluBlack, side * 13.5, 0.8 + 2, 0);
    for (const end of [-1, 1]) batch.add(new THREE.BoxGeometry(4, 0.8, 4), m.rubber, side * 13.5, 0.4, end * 18);
  }
  for (const end of [-1, 1]) batch.add(vslot(4, 4, 35, [true, false, true, false]), m.aluBlack, 0, 2.8, end * 20, 0, HALF, 0);

  /* ---------- Uprights with their Z motors, and the top bar ---------- */
  for (const side of [-1, 1]) {
    batch.add(vslot(4, 4, 46, [false, true, true, true]), m.aluBlack, side * UPRIGHT_X, BASE_TOP + 23, POST_Z, HALF, 0, 0);
    stepper(batch, m, side * UPRIGHT_X, BASE_TOP + 2.2, POST_Z - 3.4);
    batch.add(new THREE.CylinderGeometry(0.7, 0.7, 1.6, 20), m.steelDark, side * UPRIGHT_X, BASE_TOP + 6.4, POST_Z - 3.4);
  }
  batch.add(vslot(4, 4, 43, [true, false, false, false]), m.aluBlack, 0, BASE_TOP + 48, POST_Z, 0, HALF, 0);

  /* ---------- Power supply on the right, controller box on the left ---------- */
  // The power supply: a plain box until its face gets vents, a rating plate and a switch.
  const psuX = UPRIGHT_X + 5.25;
  const psuFace = POST_Z + 9.5 / 2;
  batch.add(new THREE.BoxGeometry(6.5, 21, 9.5), m.plasticBlack, psuX, 24, POST_Z);
  for (let vent = 0; vent < 6; vent++) batch.add(new THREE.BoxGeometry(4.4, 0.32, 0.08), m.rubber, psuX, 16 + vent * 0.62, psuFace);
  batch.add(new THREE.BoxGeometry(4.6, 3.2, 0.06), m.steelDark, psuX, 30, psuFace + 0.01);
  batch.add(new THREE.BoxGeometry(1.3, 2, 0.4), m.accentOrange, psuX, 23.6, psuFace + 0.1);
  batch.add(new THREE.BoxGeometry(6, 6, 16), m.plasticBlack, -21.5, 3.4, -12);
  batch.add(new THREE.CylinderGeometry(2, 2, 0.2, 24), m.steelDark, -24.55, 3.4, -12, 0, 0, HALF);

  /* ---------- Spool holder: an arm reaching forward off the top bar ---------- */
  batch.add(new THREE.BoxGeometry(2.6, 1.4, 9.5 - POST_Z), m.aluBlack, 0, 55.5, (POST_Z - 0.5 + 9) / 2);
  batch.add(new THREE.BoxGeometry(2, 8.4, 2), m.aluBlack, 0, 59.3, 9);
  batch.add(new THREE.CylinderGeometry(0.45, 0.45, 12.4, 16), m.steelDark, 0, 63, 9, 0, 0, HALF);

  /* ---------- Bracket under the display ---------- */
  batch.add(new THREE.BoxGeometry(3, 2.6, 1.6), m.aluBlack, 17.6, 5.6, 19.6);

  batch.flush(group);

  /* ---------- Lead screws: they turn with z ---------- */
  const screws: THREE.Mesh[] = [];
  for (const side of [-1, 1]) {
    const screw = part(new THREE.CylinderGeometry(0.42, 0.42, 38, 18), m.steelDark, side * UPRIGHT_X, BASE_TOP + 26.2, POST_Z - 3.4);
    screw.name = side < 0 ? "lead-screw-left" : "lead-screw-right";
    group.add(screw);
    screws.push(screw);
  }

  /* ---------- Bed: the printed part rides on it, so its surface is the group's origin ---------- */
  const bedGroup = new THREE.Group();
  bedGroup.name = "bed";
  bedGroup.position.set(0, RIG.bedSurfaceY, 0);
  const named = <T extends THREE.Object3D>(object: T, name: string): T => {
    object.name = name;
    return object;
  };
  bedGroup.add(named(part(new THREE.BoxGeometry(23.5, 0.16, 23.5), m.bedPlate, 0, -0.08, 0), "bed-plate"));
  bedGroup.add(named(part(new THREE.BoxGeometry(23.5, 0.3, 23.5), heaterAlu, 0, -0.31, 0), "bed-heater"));
  bedGroup.add(named(part(new THREE.BoxGeometry(24.4, 0.3, 25.5), carriagePaint, 0, -1.5, 0), "bed-carriage"));
  const knobs: THREE.BufferGeometry[] = [];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      knobs.push(new THREE.CylinderGeometry(1.3, 1.1, 0.9, 20).translate(sx * 9.8, -0.93, sz * 9.8));
      knobs.push(new THREE.CylinderGeometry(0.9, 0.9, 0.16, 20).translate(sx * 9.8, -0.42, sz * 9.8));
    }
  }
  bedGroup.add(named(fused(knobs, m.accentOrange), "bed-knobs"));
  group.add(bedGroup);

  /* ---------- Lifting frame: two side rails that rise on the posts. The bed never moves. ---------- */
  const gantry = new THREE.Group();
  gantry.name = "gantry";
  const gantryBatch = new StaticBatch();
  for (const side of [-1, 1]) {
    const grooves: Grooves = side < 0 ? [true, true, true, false] : [true, false, true, true];
    gantryBatch.add(vslot(4, 4, SIDE_RAIL_LENGTH, grooves), m.aluBlack, side * UPRIGHT_X, 0, SIDE_RAIL_Z);
    // The toothed belt that drives the crossbar runs along the top of each rail.
    gantryBatch.add(new THREE.BoxGeometry(0.22, 0.1, SIDE_RAIL_LENGTH - 2), m.rubber, side * UPRIGHT_X, 2.06, SIDE_RAIL_Z);
    // Wheels that ride in the groove on the front face of each post.
    for (const dy of [-1.5, 1.5]) {
      gantryBatch.add(new THREE.CylinderGeometry(0.85, 0.85, 0.7, 18), m.plasticBlack, side * UPRIGHT_X, dy, POST_Z + 2.5, HALF, 0, 0);
    }
  }
  // Its motor sits outboard of the right rail.
  stepper(gantryBatch, m, UPRIGHT_X + 4.4, 0, POST_Z + 6.2, 0, 0, HALF);
  gantryBatch.flush(gantry);
  group.add(gantry);

  /* ---------- Crossbar: slides along the side rails in y; its origin is the X rail's centre ---------- */
  const crossbar = new THREE.Group();
  crossbar.name = "crossbar";
  const crossbarBatch = new StaticBatch();
  crossbarBatch.add(vslot(2, 4, 35, [false, true, false, true]), m.aluBlack, 0, 0, -RAIL_BEHIND_TIP, 0, HALF, 0);
  for (const dy of [-0.75, 0.75]) crossbarBatch.add(new THREE.BoxGeometry(32, 0.22, 0.1), m.rubber, 0, dy, -RAIL_BEHIND_TIP + 1.06);
  stepper(crossbarBatch, m, -14.6, 0, -RAIL_BEHIND_TIP - 3.4, HALF, 0, 0);
  // Black POM idlers, as on most belt printers: a steel one mirrored the studio's light
  // panels and flared at some angles, whatever its roughness.
  for (const x of [-17, 16.6]) crossbarBatch.add(new THREE.CylinderGeometry(0.85, 0.85, 0.6, 20), m.plasticBlack, x, 0, -RAIL_BEHIND_TIP + 1.4, HALF, 0, 0);
  // A block at each end rides a side rail.
  for (const side of [-1, 1]) {
    crossbarBatch.add(new THREE.BoxGeometry(3, 6, 2), m.plasticBlack, side * UPRIGHT_X, 0, -RAIL_BEHIND_TIP);
    crossbarBatch.add(new THREE.BoxGeometry(2.2, 5, 1.6), m.plasticBlack, side * 17.6, 0, -RAIL_BEHIND_TIP);
  }
  crossbarBatch.flush(crossbar);
  const led = new THREE.Mesh(new THREE.BoxGeometry(34, 0.2, 0.2), statusLed);
  led.name = "status-led";
  led.position.set(0, -2.15, -RAIL_BEHIND_TIP + 0.9);
  crossbar.add(led);
  gantry.add(crossbar);

  /* ---------- Carriage and hotend: the group's origin is the nozzle tip ---------- */
  const carriage = new THREE.Group();
  carriage.name = "carriage";
  carriage.position.set(0, -RAIL_ABOVE_TIP, RIG.nozzleZ);
  const carriageBatch = new StaticBatch();
  carriageBatch.add(new THREE.BoxGeometry(8, 8, 0.4), m.plasticBlack, 0, RAIL_ABOVE_TIP, -2.4);
  carriageBatch.add(new THREE.BoxGeometry(3, 1, 2.6), m.plasticBlack, 0, 5.3, -1.2);
  carriageBatch.add(new THREE.CylinderGeometry(0.42, 0.12, 0.7, 16), m.brass, 0, 0.35, 0);
  carriageBatch.add(new THREE.CylinderGeometry(0.5, 0.5, 0.5, 6), m.brass, 0, 0.95, 0);
  carriageBatch.add(new THREE.BoxGeometry(2, 0.9, 1.5), heaterAlu, 0, 1.6, 0);
  // Satin, not polished: a polished heatsink mirrors the studio's light panels and flares.
  carriageBatch.add(new THREE.CylinderGeometry(0.55, 0.55, 3, 16), m.steelDark, 0, 3.7, 0);
  for (let fin = 0; fin < 8; fin++) carriageBatch.add(new THREE.CylinderGeometry(1.15, 1.15, 0.1, 24), m.steelDark, 0, 2.5 + fin * 0.34, 0);
  stepper(carriageBatch, m, 0, 7.9, -1.3);
  carriageBatch.add(new THREE.CylinderGeometry(1, 1, 0.5, 20), m.brass, 2.45, 7.9, -1.3, 0, 0, HALF);
  carriageBatch.add(new THREE.BoxGeometry(1, 4.4, 1), m.plasticBlack, 2.5, 8.1, -0.2);
  carriageBatch.flush(carriage);

  const hotendFan = fanFrame(m.plasticBlack, 3, 1.1);
  hotendFan.position.set(-2.9, 3.7, 0);
  const hotendFanRotor = rotor(m.plasticBlack, 1.2, 5);
  hotendFanRotor.position.set(-2.9, 3.7, 0.3);
  const shroud = fanFrame(m.plasticBlack, 3, 1.3);
  shroud.position.set(2.9, 2.2, 0.2);
  const partFanRotor = rotor(m.plasticBlack, 1.2, 7);
  partFanRotor.position.set(2.9, 2.2, 0.55);
  const nozzleTip = new THREE.Object3D();
  const filamentEntry = new THREE.Object3D();
  filamentEntry.position.set(0, 9.9, -0.5);
  carriage.add(hotendFan, hotendFanRotor, shroud, partFanRotor, nozzleTip, filamentEntry);
  crossbar.add(carriage);

  /* ---------- Spool: the winding is the only part in the filament colour ---------- */
  const spool = new THREE.Group();
  spool.name = "spool";
  spool.position.set(0, 63, 9);
  // Built with the axle along y, then turned so the axle is the group's x.
  const flanges: THREE.BufferGeometry[] = [
    new THREE.CylinderGeometry(10, 10, 0.3, 48).translate(0, -3.35, 0),
    new THREE.CylinderGeometry(10, 10, 0.3, 48).translate(0, 3.35, 0),
    new THREE.CylinderGeometry(3.2, 3.2, 6.4, 24),
  ];
  const flangeMesh = fused(flanges, m.plasticBlack);
  flangeMesh.rotation.z = HALF;
  const winding = part(new THREE.CylinderGeometry(8.6, 8.6, 6, 40), filament, 0, 0, 0, 0, 0, HALF);
  spool.add(flangeMesh, winding);
  group.add(spool);
  const spoolExit = new THREE.Object3D();
  spoolExit.position.set(0, 63 - 8.6, 9);
  group.add(spoolExit);

  /* ---------- Display with a rotary knob ---------- */
  const lcdCanvas = (typeof document === 'undefined' ? null : document.createElement('canvas')) as HTMLCanvasElement | null;
  if (lcdCanvas) {
    lcdCanvas.width = 256;
    lcdCanvas.height = 160;
    paintBootScreen(lcdCanvas);
  }
  // Outside a browser there is no canvas to draw on; the texture is a stand-in then.
  const lcdTexture = new THREE.CanvasTexture((lcdCanvas ?? {}) as HTMLCanvasElement);
  lcdTexture.colorSpace = THREE.SRGBColorSpace;
  const screenMaterial = new THREE.MeshBasicMaterial({ map: lcdTexture, toneMapped: false });
  const display = new THREE.Group();
  display.name = "display";
  display.position.set(17.6, 7.7, 19.4);
  display.rotation.x = -55 * DEG;
  display.add(part(new THREE.BoxGeometry(10, 6, 2.8), m.plasticBlack));
  const screenFace = new THREE.Mesh(new THREE.PlaneGeometry(7.2, 4.5), screenMaterial);
  screenFace.position.set(-0.7, 0, 1.41);
  display.add(screenFace);
  display.add(part(new THREE.CylinderGeometry(1.15, 1.15, 1.1, 24), m.accentOrange, 3.6, -0.2, 1.7, HALF, 0, 0));
  group.add(display);

  /* ---------- Kinematics ---------- */
  const setPose = (pose: PrinterPose): void => {
    carriage.position.x = sceneX(pose.x);
    // The head does all the travelling: forwards and backwards on the side rails, sideways
    // on the crossbar. The bed, and the part growing on it, never move.
    crossbar.position.z = sceneZ(pose.y);
    gantry.position.y = RIG.bedSurfaceY + sceneY(pose.z) + RAIL_ABOVE_TIP;
    spool.rotation.x = pose.spool;
    for (const screw of screws) screw.rotation.y = (pose.z / LEAD_SCREW_PITCH) * Math.PI * 2;
  };
  // Start in the machine's idle pose, so the rig is never seen unposed.
  setPose({ x: BED_CENTER_MM, y: BED_CENTER_MM, z: 30, spool: 0, fan: 0, hotendFan: 0 });

  return {
    group,
    parts: {
      bedGroup,
      carriage,
      nozzleTip,
      partFanRotor,
      hotendFanRotor,
      spool,
      spoolExit,
      filamentEntry,
      lcdCanvas: lcdCanvas as HTMLCanvasElement,
      lcdTexture,
      statusLed,
    },
    setPose,
    setFilamentColor: (color: string) => {
      filament.color.set(color);
    },
    dispose: () => {
      group.traverse((object) => {
        if (object instanceof THREE.Mesh) object.geometry.dispose();
      });
      for (const material of [heaterAlu, carriagePaint, statusLed, screenMaterial, filament]) material.dispose();
      lcdTexture.dispose();
      m.dispose();
    },
  };
}
