/**
 * PrinterApp owns the simulation end to end: the machine, the rig, the views and the
 * render loop. The interface only sends commands in and reads `status` and `state` out.
 */
import * as THREE from 'three';
import type {
  CameraRig,
  CameraShot,
  ExtrusionView,
  Effects,
  HudState,
  MachineStatus,
  ModelPreset,
  Phase,
  PrinterAudio,
  PrinterPose,
  PrinterRig,
  SpeedChoice,
  Stage,
  Toolpath,
} from './core/types.ts';
import {
  BED_CENTER_MM,
  DEFAULTS,
  FILAMENTS,
  GHOST_FADE_END,
  MODEL_PRESETS,
  ORBIT_TARGET,
  PACING,
  PRINT_PROFILE,
  SPOOL,
  TEMPERATURES,
} from './core/constants.ts';
import { createModelGeometry, toSliceMesh } from './print/models.ts';
import { sliceMesh } from './print/slicer.ts';
import { Machine } from './print/machine.ts';
import { createPrinterRig } from './scene/printer.ts';
import { createStage } from './scene/stage.ts';
import { createCameraRig } from './scene/camera.ts';
import { createExtrusionView } from './scene/extrusion.ts';
import { createEffects } from './scene/effects.ts';
import { createPrinterAudio } from './ui/audio.ts';

export interface AppOptions {
  /** Element the canvas fills. */
  stage: HTMLElement;
  initialState?: Partial<HudState>;
}

export interface AppStats {
  phase: Phase;
  printProgress: number;
  frameMs: number;
  tier: number;
  pixelRatio: number;
  drawCalls: number;
  triangles: number;
  moves: number;
  slicingMs: number;
}

const IDLE_Z = 30;

function idleStatus(): MachineStatus {
  return {
    phase: 'idle',
    paused: false,
    progress: 0,
    printProgress: 0,
    layer: 0,
    layerCount: 0,
    x: BED_CENTER_MM,
    y: BED_CENTER_MM,
    z: IDLE_Z,
    nozzleTemp: TEMPERATURES.ambient,
    nozzleTarget: 0,
    bedTemp: TEMPERATURES.ambient,
    bedTarget: 0,
    fan: 0,
    speed: 0,
    moveIndex: 0,
    moveFraction: 0,
    filamentUsed: 0,
    printSeconds: 0,
    estimatedPrintSeconds: 0,
    speedMultiplier: 1,
  };
}

function filamentColor(id: string): string {
  return (FILAMENTS.find((f) => f.id === id) ?? FILAMENTS[0]).color;
}

export class PrinterApp {
  /** The one state object the interface shows. Mutated in place. */
  readonly state: HudState;
  /** Fires after any command changed `state`. */
  onStateChange?: () => void;
  onGcode?: (line: string) => void;
  /** Fires when a model has been sliced and loaded. */
  onLoaded?: (modelId: string) => void;

  private readonly stage: Stage;
  private readonly rig: PrinterRig;
  private readonly camera: CameraRig;
  private readonly extrusion: ExtrusionView;
  private readonly effects: Effects;
  private readonly audio: PrinterAudio;
  private machine: Machine | null = null;
  private toolpath: Toolpath | null = null;
  private ghostGeometry: THREE.BufferGeometry | null = null;
  private readonly fallbackStatus: MachineStatus = idleStatus();
  private readonly pose: PrinterPose = {
    x: BED_CENTER_MM,
    y: BED_CENTER_MM,
    z: IDLE_Z,
    spool: 0,
    fan: 0,
    hotendFan: 0,
  };
  private readonly followPoint = new THREE.Vector3();
  private readonly orbitTarget = new THREE.Vector3(ORBIT_TARGET.x, ORBIT_TARGET.y, ORBIT_TARGET.z);

  private frameHandle = 0;
  private lastTime = 0;
  private frozen = false;
  private disposed = false;
  private celebrated = false;
  private qualityChanges = -1;
  private sliceTimer = 0;
  private slicingMs = 0;
  private readonly hidden = new Set<string>();

  constructor(options: AppOptions) {
    this.state = { ...DEFAULTS, busy: false, ...options.initialState };

    this.stage = createStage(options.stage);
    // Every pass draws into the renderer, so count calls and triangles per frame by hand.
    this.stage.renderer.info.autoReset = false;

    this.rig = createPrinterRig();
    this.stage.scene.add(this.rig.group);

    this.camera = createCameraRig(this.stage.camera, this.stage.renderer.domElement, this.orbitTarget);
    this.camera.setAuto(this.state.autoCamera);
    // The close-up needs to know where the nozzle is before it is first placed.
    this.rig.setPose(this.pose);
    this.rig.parts.nozzleTip.getWorldPosition(this.followPoint);
    this.camera.setFollowPoint(this.followPoint);
    this.camera.setShot(this.state.shot, true);

    this.extrusion = createExtrusionView();
    this.rig.parts.bedGroup.add(this.extrusion.group);

    this.effects = createEffects(this.rig.parts);
    this.audio = createPrinterAudio();

    this.applyFilament(this.state.filamentId);
  }

  get status(): MachineStatus {
    return this.machine?.status ?? this.fallbackStatus;
  }

  /** Slices the first model and starts rendering. Call once, after the interface is wired. */
  init(): void {
    this.setModel(this.state.modelId, false);
    this.lastTime = performance.now();
    this.frameHandle = requestAnimationFrame(this.frame);
  }

  play(): void {
    const machine = this.machine;
    if (!machine || this.state.busy) return;
    const phase = machine.status.phase;
    if (phase === 'idle') machine.start();
    // Once the print is over, "play" can only mean another one.
    else if (phase === 'finishing' || phase === 'done') this.restart();
    else machine.setPaused(false);
  }

  pause(): void {
    this.machine?.setPaused(true);
  }

  restart(): void {
    const machine = this.machine;
    if (!machine || this.state.busy) return;
    this.extrusion.clear();
    this.celebrated = false;
    machine.reset();
    machine.start();
  }

  /** Picks a model. It is sliced, and printed straight away unless `autostart` is false. */
  setModel(id: string, autostart = true): void {
    const preset = MODEL_PRESETS.find((m) => m.id === id);
    if (!preset) return;
    clearTimeout(this.sliceTimer);
    this.state.modelId = preset.id;
    this.state.busy = true;
    this.notify();
    // Let the interface paint "Slicing" before the main thread blocks.
    this.sliceTimer = window.setTimeout(() => this.sliceAndLoad(preset, autostart), 40);
  }

  setFilament(id: string): void {
    if (!FILAMENTS.some((f) => f.id === id)) return;
    this.state.filamentId = id;
    this.applyFilament(id);
    this.notify();
  }

  setSpeed(choice: SpeedChoice): void {
    this.state.speed = choice;
    this.applySpeed();
    this.notify();
  }

  setShot(shot: CameraShot): void {
    this.state.shot = shot;
    this.camera.setShot(shot);
    this.notify();
  }

  setAutoCamera(on: boolean): void {
    this.state.autoCamera = on;
    this.camera.setAuto(on);
    this.notify();
  }

  setGhost(on: boolean): void {
    this.state.ghost = on;
    this.notify();
  }

  setGcodeOpen(on: boolean): void {
    this.state.gcodeOpen = on;
    this.notify();
  }

  /** Call it straight from the user's click: browsers only unlock audio from a gesture. */
  setSound(on: boolean): void {
    this.state.sound = on;
    this.audio.setEnabled(on);
    this.notify();
  }

  /** Jumps to a point of the print, 0 to 1, measured over the model's own moves. */
  seek(printProgress: number): void {
    this.machine?.seek(Math.min(Math.max(printProgress, 0), 1));
  }

  /** Stops simulated time while the scene keeps rendering. For screenshots. */
  setFrozen(frozen: boolean): void {
    this.frozen = frozen;
    this.lastTime = performance.now();
  }

  /** Forces the bloom on or off regardless of the machine's speed. For checks. */
  setBloom(enabled: boolean | null): void {
    this.stage.setBloom(enabled);
  }

  /** Hides named parts of the scene for the rest of the session, to see what a picture is made of. */
  hide(names: string): string[] {
    const hidden: string[] = [];
    for (const name of names
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)) {
      if (!this.stage.scene.getObjectByName(name)) continue;
      this.hidden.add(name);
      hidden.push(name);
    }
    this.applyHidden();
    return hidden;
  }

  private applyHidden(): void {
    for (const name of this.hidden) {
      const object = this.stage.scene.getObjectByName(name);
      if (object) object.visible = false;
    }
  }

  /** The scene graph, camera and renderer, for diagnosing the picture from the browser console. */
  get scene(): THREE.Scene {
    return this.stage.scene;
  }

  get stageCamera(): THREE.PerspectiveCamera {
    return this.stage.camera;
  }

  get stageRenderer(): THREE.WebGLRenderer {
    return this.stage.renderer;
  }

  /** What lies under a screen point, nearest first: for diagnosing the picture. */
  pick(clientX: number, clientY: number): string[] {
    const rect = this.stage.renderer.domElement.getBoundingClientRect();
    const pointer = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    const ray = new THREE.Raycaster();
    ray.setFromCamera(pointer, this.stage.camera);
    return ray
      .intersectObjects(this.stage.scene.children, true)
      .slice(0, 4)
      .map((hit) => {
        const mesh = hit.object as THREE.Mesh;
        const material = mesh.material as THREE.Material | undefined;
        const at = hit.point.toArray().map((value) => value.toFixed(1)).join(",");
        return `${mesh.type}/${material?.type ?? "-"}/${mesh.geometry?.type ?? "-"} at (${at}) depth ${hit.distance.toFixed(1)} in ${mesh.parent?.type ?? "-"}`;
      });
  }

  /** Where the camera is and what it looks at. For checks. */
  view(): { position: number[]; target: number[]; tier: number; frameMs: number } {
    return {
      position: this.stage.camera.position.toArray(),
      target: this.camera.controls.target.toArray(),
      tier: this.stage.quality.tier,
      frameMs: this.stage.quality.avgFrameMs,
    };
  }

  stats(): AppStats {
    const info = this.stage.renderer.info.render;
    const quality = this.stage.quality;
    const status = this.status;
    return {
      phase: status.phase,
      printProgress: status.printProgress,
      frameMs: quality.avgFrameMs,
      tier: quality.tier,
      pixelRatio: quality.pixelRatio,
      drawCalls: info.calls,
      triangles: info.triangles,
      moves: this.toolpath?.moveCount ?? 0,
      slicingMs: this.slicingMs,
    };
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameHandle);
    clearTimeout(this.sliceTimer);
    this.machine?.dispose();
    this.ghostGeometry?.dispose();
    this.camera.dispose();
    this.extrusion.dispose();
    this.effects.dispose();
    this.rig.dispose();
    this.audio.dispose();
    this.stage.dispose();
  }

  private notify(): void {
    this.onStateChange?.();
  }

  private applyFilament(id: string): void {
    const color = filamentColor(id);
    this.rig.setFilamentColor(color);
    this.extrusion.setColor(color);
    this.effects.setFilamentColor(color);
  }

  private applySpeed(): void {
    const machine = this.machine;
    if (!machine) return;
    const choice = this.state.speed;
    let multiplier: number = typeof choice === 'number' ? choice : 1;
    if (choice === 'auto') {
      const seconds = machine.status.estimatedPrintSeconds || 1;
      multiplier = seconds / PACING.autoPrintSeconds;
      multiplier = Math.min(Math.max(multiplier, 5), 400);
    }
    machine.setSpeedMultiplier(multiplier);
  }

  private sliceAndLoad(preset: ModelPreset, autostart: boolean): void {
    if (this.disposed) return;
    const started = performance.now();
    const geometry = createModelGeometry(preset.id);
    const toolpath = sliceMesh(toSliceMesh(geometry), PRINT_PROFILE, preset.id);
    this.slicingMs = performance.now() - started;

    this.ghostGeometry?.dispose();
    this.ghostGeometry = geometry;
    this.extrusion.setGhost(geometry);
    this.extrusion.setToolpath(toolpath);
    this.effects.setModelName(preset.name);

    this.machine?.dispose();
    this.toolpath = toolpath;
    const machine = new Machine(toolpath, { onGcode: (line) => this.onGcode?.(line) });
    this.machine = machine;
    this.applySpeed();
    this.celebrated = false;

    this.state.busy = false;
    this.notify();
    this.onLoaded?.(preset.id);
    if (autostart) machine.start();
  }

  private readonly frame = (now: number): void => {
    if (this.disposed) return;
    this.frameHandle = requestAnimationFrame(this.frame);
    const elapsed = Math.min(Math.max((now - this.lastTime) / 1000, 0), 5);
    // The simulation never takes a step longer than 0.1 s; the quality controller needs the
    // honest number, or a throttled background tab would pass for a slow machine.
    const dt = Math.min(elapsed, 0.1);
    this.lastTime = now;
    this.stage.renderer.info.reset();

    if (!this.frozen) this.machine?.update(dt);
    const status = this.status;

    const pose = this.pose;
    pose.x = status.x;
    pose.y = status.y;
    pose.z = status.z;
    pose.spool = status.filamentUsed / SPOOL.windingRadiusMm;
    pose.fan = status.fan;
    pose.hotendFan = status.nozzleTemp > 50 ? 1 : 0;
    this.rig.setPose(pose);
    this.rig.parts.nozzleTip.getWorldPosition(this.followPoint);

    // Always tell the camera where the nozzle is: it only uses it for the close-up.
    this.camera.setFollowPoint(this.followPoint);
    this.camera.update(dt);
    if (this.camera.shot !== this.state.shot) {
      this.state.shot = this.camera.shot;
      this.notify();
    }

    this.extrusion.reveal(status.moveIndex, status.moveFraction);
    if (this.hidden.size > 0) this.applyHidden();
    // Until the first layers go down, the ghost shows what is about to appear; then it
    // steps aside, unless the viewer switched it on to keep it.
    const printingStarted = status.phase !== 'idle' && status.phase !== 'homing' && status.phase !== 'heating' && status.phase !== 'priming';
    const arriving = printingStarted ? 1 - Math.min(Math.max(status.printProgress / GHOST_FADE_END, 0), 1) : 1;
    // Seen from inside, as the nozzle close-up does for the first layers, the ghost is a
    // coloured veil over the hotend, so that shot goes without it.
    const closeUp = this.camera.shot === 'nozzle';
    this.extrusion.setGhostVisible(this.state.ghost || (arriving > 0 && !closeUp));
    this.extrusion.setGhostOpacity(this.state.ghost ? 1 : arriving);
    this.effects.update(status, dt);
    if (status.phase === 'done' && !this.celebrated) {
      this.celebrated = true;
      this.effects.celebrate();
      this.audio.chime();
    }

    const quality = this.stage.quality;
    if (quality.changes !== this.qualityChanges) {
      this.qualityChanges = quality.changes;
      this.extrusion.setShadows(quality.shadows);
    }

    this.audio.update(status, dt);
    this.stage.render(elapsed);
  };
}
