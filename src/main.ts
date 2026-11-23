/**
 * Boot: reads the URL parameters, wires the interface to the app, and exposes
 * `window.__printer` for checks.
 *
 * URL parameters (all optional):
 *   model=vase|pawn|rocket|gear|heart   filament=<id>   speed=auto|1|10|30|100
 *   cam=hero|front|top|nozzle           auto=0|1        ghost=0|1
 *   t=0..1    jump to that point of the print once the model is sliced
 *   still=1   freeze simulated time there (for screenshots)
 *   play=0    do not start printing by itself (it starts as soon as the first model is sliced)
 *   hud=0     hide the interface      debug=1   also record console errors
 *   bloom=0   no glow, to see the picture without it
 *   hide=a,b  keep the named scene parts a and b out of the picture
 *   report=1  publish the page's numbers in <html data-report> for a script to read
 */
import './ui/style.css';
import type * as THREE from 'three';
import type { CameraShot, HudState, SpeedChoice } from './core/types.ts';
import { CAMERA_SHOTS, DEFAULTS, FILAMENTS, MODEL_PRESETS } from './core/constants.ts';
import { PrinterApp } from './app.ts';
import type { AppStats } from './app.ts';
import { createHud } from './ui/hud.ts';

interface DebugStatus {
  phase: string;
  paused: boolean;
  printProgress: number;
  layer: number;
  moveIndex: number;
  moveFraction: number;
  nozzleTemp: number;
  bedTemp: number;
  x: number;
  y: number;
  z: number;
}

interface DebugView {
  position: number[];
  target: number[];
  tier: number;
  frameMs: number;
}

/** `window.__printer`: a handle for checks, with no effect on the experience. */
interface PrinterDebug {
  play(): void;
  pause(): void;
  restart(): void;
  setModel(id: string): void;
  seek(progress: number): void;
  setShot(shot: CameraShot): void;
  setFrozen(frozen: boolean): void;
  status(): DebugStatus;
  stats(): AppStats;
  view(): DebugView;
  /** Hides named parts of the scene. Returns the names it found. */
  hide(names: string): string[];
  /** Every named object in the scene, and whether it is visible. */
  names(): string[];
  /** The three.js scene, camera and renderer, for diagnosing the picture from the browser console. */
  scene(): THREE.Scene;
  camera(): THREE.PerspectiveCamera;
  renderer(): THREE.WebGLRenderer;
  /** What lies under a screen point, nearest first. */
  pick(clientX: number, clientY: number): string[];
  /** Uncaught errors and, with debug=1, console errors. */
  errors: string[];
}

const params = new URLSearchParams(window.location.search);

function flag(key: string, fallback: boolean): boolean {
  const value = params.get(key);
  return value === null ? fallback : value !== '0' && value !== 'false';
}

function oneOf<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  const value = params.get(key);
  return value !== null && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function speedChoice(): SpeedChoice {
  switch (params.get('speed')) {
    case '1':
      return 1;
    case '10':
      return 10;
    case '30':
      return 30;
    case '100':
      return 100;
    default:
      return DEFAULTS.speed;
  }
}

const hudRoot = document.getElementById('hud');
const stageRoot = document.getElementById('stage');
if (!hudRoot || !stageRoot) throw new Error('index.html needs a #stage and a #hud element');

const errors: string[] = [];
window.addEventListener('error', (event) => {
  errors.push(`${event.message} (${event.filename}:${event.lineno})`);
});
window.addEventListener('unhandledrejection', (event) => {
  errors.push(`Unhandled rejection: ${String(event.reason)}`);
});
if (flag('debug', false)) {
  const original = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(' '));
    original(...args);
  };
}
// bloom=0 takes the glow away, to see what a picture looks like without it.
const bloomWanted: boolean | null = params.has('bloom') ? params.get('bloom') !== '0' : null;

const initialState: Partial<HudState> = {
  modelId: oneOf('model', MODEL_PRESETS.map((m) => m.id), DEFAULTS.modelId),
  filamentId: oneOf('filament', FILAMENTS.map((f) => f.id), DEFAULTS.filamentId),
  speed: speedChoice(),
  shot: oneOf('cam', CAMERA_SHOTS, DEFAULTS.shot),
  autoCamera: flag('auto', DEFAULTS.autoCamera),
  ghost: flag('ghost', DEFAULTS.ghost),
};
if (!flag('hud', true)) hudRoot.style.display = 'none';

const app = new PrinterApp({ stage: stageRoot, initialState });
if (bloomWanted !== null) app.setBloom(bloomWanted);
// hide=<names> keeps named parts of the scene out of the picture, to see what it is made of.
const hiddenAtStart = params.has('hide') ? app.hide(params.get('hide') ?? '') : [];
const hud = createHud(hudRoot, { models: MODEL_PRESETS, filaments: FILAMENTS, initialState: app.state });

hud.on('play', () => app.play());
hud.on('pause', () => app.pause());
hud.on('restart', () => app.restart());
hud.on('model', (id) => app.setModel(id));
hud.on('filament', (id) => app.setFilament(id));
hud.on('speed', (choice) => app.setSpeed(choice));
hud.on('shot', (shot) => app.setShot(shot));
hud.on('autoCamera', (on) => app.setAutoCamera(on));
hud.on('ghost', (on) => app.setGhost(on));
hud.on('gcodeOpen', (on) => app.setGcodeOpen(on));
hud.on('sound', (on) => app.setSound(on));
hud.on('seek', (progress) => app.seek(progress));
app.onGcode = (line) => hud.appendGcode(line);

const seekTo = params.get('t');
app.onLoaded = () => {
  if (seekTo === null) return;
  const progress = Number(seekTo);
  if (!Number.isFinite(progress)) return;
  app.seek(progress);
  if (flag('still', false)) app.setFrozen(true);
};

// The show starts by itself: nobody opens a simulation to read "Ready to print".
if (flag('play', true)) {
  const afterSeek = app.onLoaded;
  app.onLoaded = (modelId) => {
    afterSeek?.(modelId);
    app.play();
  };
}

const debugApi: PrinterDebug = {
  play: () => app.play(),
  pause: () => app.pause(),
  restart: () => app.restart(),
  setModel: (id) => app.setModel(id),
  seek: (progress) => app.seek(progress),
  setShot: (shot) => app.setShot(shot),
  setFrozen: (frozen) => app.setFrozen(frozen),
  status: () => {
    const s = app.status;
    return {
      phase: s.phase,
      paused: s.paused,
      printProgress: s.printProgress,
      layer: s.layer,
      moveIndex: s.moveIndex,
      moveFraction: s.moveFraction,
      nozzleTemp: s.nozzleTemp,
      bedTemp: s.bedTemp,
      x: s.x,
      y: s.y,
      z: s.z,
    };
  },
  stats: () => app.stats(),
  view: () => app.view(),
  scene: () => app.scene,
  camera: () => app.stageCamera,
  renderer: () => app.stageRenderer,
  hide: (names: string) => app.hide(names),
  /** Every named object in the scene, and whether it is visible. */
  names: () => {
    const names: string[] = [];
    app.scene.traverse((object) => {
      if (object.name) names.push(`${object.name}${object.visible ? '' : ' (hidden)'}`);
    });
    return names;
  },
  pick: (clientX, clientY) => app.pick(clientX, clientY),
  errors,
};
(window as unknown as { __printer: PrinterDebug }).__printer = debugApi;

// With report=1 the page keeps its numbers where a script outside the browser can read them.
if (flag('report', false)) {
  window.setInterval(() => {
    // The layout sizes tell whether the page overflows: a scrollbar shrinks the fixed canvas.
    const root = document.documentElement;
    const layout = { inner: [window.innerWidth, window.innerHeight], client: [root.clientWidth, root.clientHeight], scroll: [root.scrollWidth, root.scrollHeight] };
    document.documentElement.dataset.report = JSON.stringify({ ...app.stats(), view: app.view(), layer: app.status.layer, layout, hidden: hiddenAtStart, names: debugApi.names(), errors });
  }, 250);
}

const updateHud = (): void => {
  hud.update(app.status, app.state);
  requestAnimationFrame(updateHud);
};
requestAnimationFrame(updateHud);

app.init();
