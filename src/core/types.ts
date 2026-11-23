/**
 * Shared contracts for every module.
 *
 * Print space is in millimetres, Z up, origin at the front-left corner of the bed
 * (x to the right, y towards the back of the printer). Scene space is three.js units
 * with 1 unit = 1 cm, Y up. See the sceneX / sceneY / sceneZ helpers in constants.ts.
 *
 * This file holds types only. constants.ts holds shared values.
 */
import type * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';

/* ========== Toolpath (print space) ========== */

export const MOVE_KIND = { prime: 0, skirt: 1, perimeter: 2, infill: 3 } as const;
export type MoveKind = (typeof MOVE_KIND)[keyof typeof MOVE_KIND];

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface LayerInfo {
  /** 0-based. */
  index: number;
  /** Nozzle height while printing this layer, in mm: (index + 1) * layerHeight. */
  z: number;
  firstMove: number;
  moveCount: number;
  /** True for the first and the top layers, which get solid infill. */
  solid: boolean;
}

/**
 * A sliced print as flat typed arrays, so a few hundred thousand moves stay cheap.
 * Moves are in print order. Every array has `moveCount` entries, except `extrudedBefore`.
 */
export interface Toolpath {
  modelId: string;
  layerHeight: number;
  extrusionWidth: number;
  layerCount: number;
  moveCount: number;
  kind: Uint8Array;
  /** 0-based layer of each move. */
  layer: Uint16Array;
  fromX: Float32Array;
  fromY: Float32Array;
  toX: Float32Array;
  toY: Float32Array;
  /** Road length in mm. */
  length: Float32Array;
  /** Filament pushed through during the move, in mm. 0 = travel move. */
  extrude: Float32Array;
  /** Requested speed while the head is moving, in mm/s. */
  feed: Float32Array;
  /** Filament move BEFORE the head moves: > 0 retracts, < 0 un-retracts (primes), 0 = none. */
  retract: Float32Array;
  layers: LayerInfo[];
  /** Number of leading prime and skirt moves, played during the 'priming' phase. */
  introMoves: number;
  /** Bounds of the model's own extruding moves (perimeters and infill), not the skirt. */
  bounds: Bounds;
  /** Model height in mm. */
  height: number;
  filamentMm: number;
  /** Number of moves with extrude > 0. */
  extrudingMoves: number;
  /** extrudedBefore[i] = number of extruding moves among moves[0 .. i-1]. Length: moveCount + 1. */
  extrudedBefore: Uint32Array;
}

/** Reusable view of one move. Fill it with readMove() from core/toolpath.ts. */
export interface MoveView {
  kind: MoveKind;
  layer: number;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  length: number;
  extrude: number;
  feed: number;
  retract: number;
}

export interface SliceSettings {
  layerHeight: number;
  extrusionWidth: number;
  perimeters: number;
  /** Line spacing of sparse infill, in mm. */
  infillSpacing: number;
  /** Line spacing of solid infill, in mm. */
  solidSpacing: number;
  firstLayers: number;
  topLayers: number;
  skirtLoops: number;
  skirtDistance: number;
  /** Road width on the first layer (wider than the nozzle for squish). */
  firstLayerWidth: number;
  feed: {
    travel: number;
    firstLayer: number;
    perimeter: number;
    infill: number;
    prime: number;
  };
}

/** Triangle soup fed to the slicer: millimetres, Z up, base at z = 0, centred on x = y = 0. */
export interface SliceMesh {
  positions: Float32Array;
  /** Null when the positions are already a triangle list. */
  indices: Uint32Array | null;
}

/* ========== Machine (simulation) ========== */

export type Phase = 'idle' | 'homing' | 'heating' | 'priming' | 'printing' | 'finishing' | 'done';

export interface MachineStatus {
  phase: Phase;
  paused: boolean;
  /** 0..1 across the whole job: homing, heating, priming, printing and finishing. */
  progress: number;
  /** 0..1 across the model's own moves only: 0 before printing, 1 once printed. */
  printProgress: number;
  /** 1-based layer being printed; 0 when no layer is active. */
  layer: number;
  layerCount: number;
  /** Head position in print space (mm). z = nozzle height above the bed. */
  x: number;
  y: number;
  z: number;
  nozzleTemp: number;
  nozzleTarget: number;
  bedTemp: number;
  bedTarget: number;
  /** Part-cooling fan, 0..1. */
  fan: number;
  /** Current head speed in mm/s. */
  speed: number;
  /** Index of the move being printed = number of moves already completed. */
  moveIndex: number;
  /** 0..1 along the current move. */
  moveFraction: number;
  /** Filament used so far, in mm. */
  filamentUsed: number;
  /** Simulated seconds spent on the model's own moves at 1x. */
  printSeconds: number;
  /** Simulated seconds the model's own moves take at 1x. */
  estimatedPrintSeconds: number;
  /** Time multiplier in force while printing. */
  speedMultiplier: number;
}

/* ========== Scene ========== */

export interface PrinterPose {
  /** Head position in print space (mm). */
  x: number;
  y: number;
  z: number;
  /** Spool rotation in radians; grows with filament used. */
  spool: number;
  /** Part-cooling fan, 0..1. */
  fan: number;
  /** Hotend fan, 0..1; on whenever the nozzle is hot. */
  hotendFan: number;
}

/** Named parts other modules drive. All Object3D handles live in world space once pose is applied. */
export interface PrinterParts {
  /** Parent of the printed object. Origin at the centre of the bed surface; moves with the bed. */
  bedGroup: THREE.Group;
  /** X carriage and hotend assembly; moves in x and z. */
  carriage: THREE.Group;
  /** Empty placed exactly at the nozzle tip. */
  nozzleTip: THREE.Object3D;
  /** Spin by adding to `rotation.z`: the axle is the rotor's local z axis. */
  partFanRotor: THREE.Object3D;
  /** Spin by adding to `rotation.z`: the axle is the rotor's local z axis. */
  hotendFanRotor: THREE.Object3D;
  /** Filament winding on the spool. The axle is its local x axis; the rig sets `rotation.x` from the pose. */
  spool: THREE.Group;
  /** Empty where the filament leaves the spool. */
  spoolExit: THREE.Object3D;
  /** Empty where the filament enters the extruder. */
  filamentEntry: THREE.Object3D;
  lcdCanvas: HTMLCanvasElement;
  lcdTexture: THREE.CanvasTexture;
  /** Emissive strip under the gantry; drive its emissive colour and intensity. */
  statusLed: THREE.MeshStandardMaterial;
}

export interface PrinterRig {
  group: THREE.Group;
  parts: PrinterParts;
  setPose(pose: PrinterPose): void;
  /** Recolours the filament wound on the spool. */
  setFilamentColor(color: string): void;
  dispose(): void;
}

export interface MaterialLibrary {
  /** Anodised black aluminium extrusion. */
  aluBlack: THREE.MeshStandardMaterial;
  /** Bright steel rods and rails. */
  steel: THREE.MeshStandardMaterial;
  /** Darker steel for lead screws and threaded rod. */
  steelDark: THREE.MeshStandardMaterial;
  /** Matte black moulded and printed parts. */
  plasticBlack: THREE.MeshStandardMaterial;
  /** Knobs and small accents, Ender orange. */
  accentOrange: THREE.MeshStandardMaterial;
  /** Dark textured PEI build plate with soft reflections. */
  bedPlate: THREE.MeshPhysicalMaterial;
  /** Belts, cables and feet. */
  rubber: THREE.MeshStandardMaterial;
  /** Brass nozzle block and nozzle. */
  brass: THREE.MeshStandardMaterial;
  dispose(): void;
}

export type CameraShot = 'hero' | 'front' | 'top' | 'nozzle';

export interface QualityState {
  /** 0 = best, then one step lower per tier. */
  tier: number;
  pixelRatio: number;
  bloom: boolean;
  antialias: boolean;
  shadows: boolean;
  /** Rolling average of frame time over the last ~2 seconds. */
  avgFrameMs: number;
  /** Grows by one every time a setting above changes, so the app can react. */
  changes: number;
}

export interface Stage {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  keyLight: THREE.DirectionalLight;
  /** Same object, mutated in place. */
  quality: QualityState;
  render(dt: number): void;
  resize(): void;
  /** Overrides the quality controller's decision about bloom. `null` hands it back. For checks. */
  setBloom(enabled: boolean | null): void;
  dispose(): void;
}

export interface CameraRig {
  controls: OrbitControls;
  /** Shot in force; the auto director changes it too. */
  readonly shot: CameraShot;
  readonly auto: boolean;
  setShot(shot: CameraShot, immediate?: boolean): void;
  /** Cinematic mode: slow orbit, changes shot every ~20 s, pauses while the user drags. */
  setAuto(enabled: boolean): void;
  /** World-space point the 'nozzle' shot tracks. null = centre of the bed. */
  setFollowPoint(point: THREE.Vector3 | null): void;
  update(dt: number): void;
  dispose(): void;
}

export interface ExtrusionView {
  /** Add as a child of PrinterParts.bedGroup. */
  group: THREE.Group;
  setToolpath(toolpath: Toolpath): void;
  /** Call every frame. moveIndex = completed moves; moveFraction = along the current move. */
  reveal(moveIndex: number, moveFraction: number): void;
  setColor(color: string): void;
  /** Translucent stand-in of the finished model. Geometry in print space (mm, Z up). */
  setGhost(geometry: THREE.BufferGeometry | null): void;
  setGhostVisible(visible: boolean): void;
  /** How strongly the ghost shows, 0 to 1, so it can fade out as the real print begins. */
  setGhostOpacity(alpha: number): void;
  setShadows(enabled: boolean): void;
  clear(): void;
  dispose(): void;
}

export interface Effects {
  /** Call every frame, after PrinterRig.setPose. */
  update(status: MachineStatus, dt: number): void;
  setFilamentColor(color: string): void;
  setModelName(name: string): void;
  /** Call once when the job reaches 'done'. */
  celebrate(): void;
  dispose(): void;
}

/* ========== UI ========== */

export type SpeedChoice = 'auto' | 1 | 10 | 30 | 100;

export interface ModelPreset {
  id: string;
  name: string;
  tagline: string;
}

export interface FilamentPreset {
  id: string;
  name: string;
  /** Colour of the plastic. */
  color: string;
  /** Lighter variant that stays readable as a UI accent on the dark panels. */
  ui: string;
}

export interface HudState {
  modelId: string;
  filamentId: string;
  speed: SpeedChoice;
  shot: CameraShot;
  autoCamera: boolean;
  ghost: boolean;
  gcodeOpen: boolean;
  sound: boolean;
  /** True while a model is being sliced. */
  busy: boolean;
}

export interface HudEvents {
  play: undefined;
  pause: undefined;
  restart: undefined;
  /** modelId */
  model: string;
  /** filamentId */
  filament: string;
  speed: SpeedChoice;
  shot: CameraShot;
  autoCamera: boolean;
  ghost: boolean;
  gcodeOpen: boolean;
  sound: boolean;
  /** 0..1 across the model's own moves. */
  seek: number;
}

export interface Hud {
  /** Call every frame; writes to the DOM only when a value changed. */
  update(status: MachineStatus, state: HudState): void;
  on<K extends keyof HudEvents>(event: K, handler: (payload: HudEvents[K]) => void): () => void;
  appendGcode(line: string): void;
  toast(message: string): void;
  dispose(): void;
}

export interface PrinterAudio {
  readonly enabled: boolean;
  /** Call from a user gesture: it resumes the AudioContext. Starts disabled. */
  setEnabled(on: boolean): void;
  update(status: MachineStatus, dt: number): void;
  chime(): void;
  dispose(): void;
}
