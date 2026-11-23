/**
 * Shared values: units, print profile, pacing, palette.
 * Everything here must also run in Node without a bundler (the print tests import it).
 */
import type { CameraShot, FilamentPreset, ModelPreset, SliceSettings, SpeedChoice } from './types.ts';

/* ---------- Units: print space (mm) to scene space (1 unit = 1 cm, Y up) ---------- */

export const BED_SIZE = 220;
export const BUILD_HEIGHT = 250;
export const MM = 0.1;
export const BED_CENTER_MM = BED_SIZE / 2;

/** Bed-local scene x of a print-space x. */
export const sceneX = (mmX: number): number => (mmX - BED_CENTER_MM) * MM;
/** Bed-local scene y of a print-space height. */
export const sceneY = (mmZ: number): number => mmZ * MM;
/** Bed-local scene z of a print-space y (towards the back of the printer is -z). */
export const sceneZ = (mmY: number): number => -(mmY - BED_CENTER_MM) * MM;

/** Geometry of the rig, shared so the rig, the camera and the effects agree. */
export const RIG = {
  /** Height of the bed surface above the floor, scene cm. */
  bedSurfaceY: 9.6,
  /** Scene z of the nozzle at the middle of its travel (the bed is fixed). */
  nozzleZ: 0,
  /** Rough outer envelope of the printer, scene cm. */
  width: 46,
  depth: 48,
  height: 48,
};

/** Where the camera looks by default: the middle of the printer's working height. */
export const ORBIT_TARGET = Object.freeze({ x: 0, y: 22, z: 0 });

/* ---------- Print profile ---------- */

export const PRINT_PROFILE: SliceSettings = {
  layerHeight: 0.28,
  extrusionWidth: 0.46,
  perimeters: 2,
  infillSpacing: 4.2,
  solidSpacing: 0.5,
  firstLayers: 3,
  topLayers: 3,
  skirtLoops: 1,
  skirtDistance: 6,
  firstLayerWidth: 0.52,
  feed: { travel: 150, firstLayer: 25, perimeter: 48, infill: 70, prime: 20 },
};

export const TEMPERATURES = {
  ambient: 24,
  nozzle: 210,
  bed: 60,
  /** Seconds; the nozzle reaches ~99% of a step in about 4.6 of these. */
  nozzleHeatTau: 14,
  bedHeatTau: 30,
  nozzleCoolTau: 55,
  bedCoolTau: 120,
};

/** Motion limits, mm and mm/s. */
export const MOTION = {
  accelXY: 1000,
  accelZ: 200,
  zSpeed: 8,
  retractLength: 5,
  retractSpeed: 30,
};

/**
 * How fast simulated time runs in each phase, chosen for watching rather than for
 * realism: about 3 s of homing, 5 s of heating, 2 s of priming and 3 s of cooling.
 * 'printing' runs at the multiplier the viewer chose.
 */
export const PACING = {
  homingRate: 1.6,
  heatingRate: 22,
  primingRate: 12,
  finishingRate: 30,
  /**
   * Target length of a print on the 'auto' speed, in real seconds. At 75 the head crossed
   * the bed faster than the eye could follow; three minutes reads as a printer at work.
   */
  autoPrintSeconds: 180,
};

export const SPOOL = {
  /** Mean radius of the winding, mm, used to turn filament used into spool rotation. */
  windingRadiusMm: 95,
};

export const SPEED_CHOICES: readonly SpeedChoice[] = ['auto', 1, 10, 30, 100];

export const CAMERA_SHOTS: readonly CameraShot[] = ['hero', 'front', 'top', 'nozzle'];

export const MODEL_PRESETS: readonly ModelPreset[] = [
  { id: 'vase', name: 'Twist Vase', tagline: 'One wall, spiral ridges' },
  { id: 'pawn', name: 'Chess Pawn', tagline: 'Collars, a sphere, a dome' },
  { id: 'rocket', name: 'Rocket', tagline: 'Three fins, one piece' },
  { id: 'gear', name: 'Gear', tagline: 'Teeth and an axle hole' },
  { id: 'heart', name: 'Heart', tagline: 'Beveled and solid' },
];

export const FILAMENTS: readonly FilamentPreset[] = [
  { id: 'coral', name: 'Coral', color: '#ff6a45', ui: '#ff8a6b' },
  { id: 'tangerine', name: 'Tangerine', color: '#ff9f1c', ui: '#ffb84d' },
  { id: 'lime', name: 'Lime', color: '#a3e635', ui: '#b8f05c' },
  { id: 'jade', name: 'Jade', color: '#22c993', ui: '#4ddca9' },
  { id: 'cyan', name: 'Cyan', color: '#2fc4e6', ui: '#5fd3ee' },
  { id: 'violet', name: 'Violet', color: '#8b7cf6', ui: '#a89dfa' },
  { id: 'snow', name: 'Snow', color: '#e9edf2', ui: '#f3f5f8' },
  { id: 'graphite', name: 'Graphite', color: '#3b3e46', ui: '#a3aab6' },
];

export const DEFAULTS = {
  modelId: 'vase',
  filamentId: 'coral',
  speed: 'auto' as SpeedChoice,
  shot: 'hero' as CameraShot,
  autoCamera: true,
  ghost: false,
  gcodeOpen: false,
  sound: false,
};

/** The ghost of the model has stepped aside by this share of the print, unless the viewer keeps it on. */
export const GHOST_FADE_END = 0.03;
