/**
 * The simulated printer: what the axes, the heaters and the fan do over time.
 *
 * Pure logic, no three.js and no DOM, so it runs in Node. Every phase is a function of
 * its own simulated time, so the state is exact at any speed and seeking is free.
 */
import { BED_CENTER_MM, BED_SIZE, MOTION, PACING, TEMPERATURES } from '../core/constants.ts';
import type { MachineStatus, Phase, Toolpath } from '../core/types.ts';
import { GcodeFormatter, gcodeLayerLine, gcodePhaseLines } from './gcode.ts';

export interface MachineOptions {
  onGcode?: (line: string) => void;
  speedMultiplier?: number;
}

const IDLE_Z = 30;
const ACCEL = MOTION.accelXY;
/** Cornering model: how tight a curve the head takes at speed, in mm. */
const JUNCTION_DEVIATION = 0.05;
/** Speed the head may keep through a gentle corner, in mm/s. */
const JERK = 6;
/** Sharper than this, the head comes to a full stop: 150 degrees. */
const REVERSAL = Math.cos((150 * Math.PI) / 180);

/** Simulated seconds of the scripted phases. */
const HOMING_XY = 2.0;
const HOMING_DOWN = IDLE_Z / MOTION.zSpeed;
const HOMING_UP = 2 / MOTION.zSpeed;
const HOMING_TOTAL = HOMING_XY + HOMING_DOWN + HOMING_UP;
/** Heating ends once both are within one degree of their targets. */
const HEAT_TOTAL = Math.max(
  TEMPERATURES.nozzleHeatTau * Math.log(TEMPERATURES.nozzle - TEMPERATURES.ambient),
  TEMPERATURES.bedHeatTau * Math.log(TEMPERATURES.bed - TEMPERATURES.ambient),
);
const FINISH_LIFT = 10 / MOTION.zSpeed;
/** Simulated seconds in which the head leaves the finished part for the back right corner. */
const FINISH_PARK = 2;
/** The nozzle cools to 50 degrees before the job is over. */
const FINISH_COOL = TEMPERATURES.nozzleCoolTau * Math.log((TEMPERATURES.nozzle - TEMPERATURES.ambient) / (50 - TEMPERATURES.ambient));
const FINISH_TOTAL = FINISH_LIFT + FINISH_PARK + FINISH_COOL;

/** How fast simulated time runs in each phase; `printing` uses the viewer's multiplier. */
const RATE: Record<Phase, number> = {
  idle: 0,
  homing: PACING.homingRate,
  heating: PACING.heatingRate,
  priming: PACING.primingRate,
  printing: 0,
  finishing: PACING.finishingRate,
  done: 8,
};

const NEXT: Record<Phase, Phase | null> = {
  idle: null,
  homing: 'heating',
  heating: 'priming',
  priming: 'printing',
  printing: 'finishing',
  finishing: 'done',
  done: null,
};

const clamp = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), high);

export class Machine {
  readonly status: MachineStatus;
  private readonly toolpath: Toolpath;
  private onGcode: ((line: string) => void) | undefined;
  private readonly formatter: GcodeFormatter;

  // The motion plan at 1x: one entry per move.
  private readonly ta: Float64Array;
  private readonly tc: Float64Array;
  private readonly td: Float64Array;
  private readonly da: Float64Array;
  private readonly peak: Float64Array;
  private readonly startSpeed: Float64Array;
  private readonly endSpeed: Float64Array;
  private readonly cumTime: Float64Array;
  private readonly cumFilament: Float64Array;
  private readonly introTime: number;
  private readonly printTime: number;
  private readonly endX: number;
  private readonly endY: number;
  private readonly endZ: number;

  private phase: Phase = 'idle';
  private phaseTime = 0;
  private clock = 0;
  private doneTime = 0;
  private multiplier: number;
  private announced = 0;
  private announcedLayer = -1;
  private fanOn = false;

  constructor(toolpath: Toolpath, options?: MachineOptions) {
    this.toolpath = toolpath;
    this.onGcode = options?.onGcode;
    this.multiplier = options?.speedMultiplier ?? 30;
    this.formatter = new GcodeFormatter(toolpath);

    const n = toolpath.moveCount;
    this.ta = new Float64Array(n);
    this.tc = new Float64Array(n);
    this.td = new Float64Array(n);
    this.da = new Float64Array(n);
    this.peak = new Float64Array(n);
    this.startSpeed = new Float64Array(n);
    this.endSpeed = new Float64Array(n);
    this.cumTime = new Float64Array(n + 1);
    this.cumFilament = new Float64Array(n + 1);
    this.plan();
    this.introTime = this.cumTime[toolpath.introMoves];
    this.printTime = this.cumTime[n] - this.introTime;
    const last = Math.max(0, n - 1);
    this.endX = toolpath.toX[last] ?? 0;
    this.endY = toolpath.toY[last] ?? 0;
    this.endZ = toolpath.layers[toolpath.layer[last] ?? 0]?.z ?? 0;

    this.status = {
      phase: 'idle',
      paused: false,
      progress: 0,
      printProgress: 0,
      layer: 0,
      layerCount: toolpath.layerCount,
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
      estimatedPrintSeconds: this.printTime,
      speedMultiplier: this.multiplier,
    };
  }

  /** Starts the job from idle; from done, it starts over. */
  start(): void {
    if (this.phase === 'done') this.reset();
    if (this.phase === 'idle') this.enter('homing');
    this.sync();
  }

  setPaused(paused: boolean): void {
    this.status.paused = paused && this.phase !== 'idle' && this.phase !== 'done';
  }

  setSpeedMultiplier(multiplier: number): void {
    if (Number.isFinite(multiplier) && multiplier > 0) this.multiplier = multiplier;
  }

  /** Jumps into the print at `printProgress` (0 to 1 over the model's own moves). */
  seek(printProgress: number): void {
    this.phase = 'printing';
    this.phaseTime = clamp(printProgress, 0, 1) * this.printTime;
    this.sync();
    this.announced = this.status.moveIndex;
    this.announcedLayer = Math.max(0, this.status.layer - 1);
  }

  reset(): void {
    this.phase = 'idle';
    this.phaseTime = 0;
    this.clock = 0;
    this.doneTime = 0;
    this.announced = 0;
    this.announcedLayer = -1;
    this.fanOn = false;
    this.status.paused = false;
    this.sync();
  }

  dispose(): void {
    this.onGcode = undefined;
  }

  /** Advances the job by a slice of real time. Safe to call with any `dt`. */
  update(dtRealSeconds: number): MachineStatus {
    const dt = clamp(dtRealSeconds || 0, 0, 0.1);
    if (dt > 0 && this.phase !== 'idle' && !this.status.paused) {
      if (this.phase === 'done') {
        this.doneTime += dt;
      } else {
        let simulated = dt * (this.phase === 'printing' ? this.multiplier : RATE[this.phase]);
        // Time left over when a phase ends carries into the next one.
        let guard = 0;
        while (simulated > 0 && guard++ < 16) {
          this.phaseTime += simulated;
          this.clock += simulated;
          const end = this.phaseEnd();
          const next = NEXT[this.phase];
          if (next === null || end === null || this.phaseTime < end) break;
          simulated = this.phaseTime - end;
          this.enter(next);
          this.phaseTime = simulated;
        }
      }
    }
    this.sync();
    return this.status;
  }

  /* ---------- Planning ---------- */

  /** Work out every move's trapezoidal speed profile once, with cumulative times. */
  private plan(): void {
    const tp = this.toolpath;
    const n = tp.moveCount;
    const junction = new Float64Array(n + 1);
    let prevX = 0;
    let prevY = 0;
    let prevFeed = 0;
    let hasPrev = false;

    for (let i = 0; i < n; i++) {
      const length = tp.length[i];
      const feed = tp.feed[i];
      const valid = length > 1e-6;
      const dirX = valid ? (tp.toX[i] - tp.fromX[i]) / length : 0;
      const dirY = valid ? (tp.toY[i] - tp.fromY[i]) / length : 0;

      let speed = 0;
      if (valid && hasPrev) {
        speed = Math.min(prevFeed, feed);
        if (tp.retract[i] !== 0) speed = 0; // a stop to retract or to prime
        else {
          const dot = clamp(prevX * dirX + prevY * dirY, -1, 1);
          if (dot <= REVERSAL) speed = 0;
          else if (dot < 0.99999) {
            const half = Math.sqrt(Math.max(0, (1 - dot) / 2));
            speed = Math.min(speed, Math.max(JERK, Math.sqrt((ACCEL * JUNCTION_DEVIATION * half) / (1 - half))));
          }
        }
      }
      junction[i] = speed;
      prevX = dirX;
      prevY = dirY;
      prevFeed = feed;
      hasPrev = valid;

      // Per-move totals for now; the prefix sum comes after the profiles are known.
      this.cumTime[i + 1] = this.retractDelay(i);
      this.cumFilament[i + 1] = this.cumFilament[i] + tp.extrude[i];
    }
    junction[n] = 0;

    for (let i = 0; i < n; i++) {
      const length = tp.length[i];
      const v0 = junction[i];
      const v1 = junction[i + 1];
      this.startSpeed[i] = v0;
      this.endSpeed[i] = v1;
      let peak = tp.feed[i];
      let da = Math.max(0, (peak * peak - v0 * v0) / (2 * ACCEL));
      let dd = Math.max(0, (peak * peak - v1 * v1) / (2 * ACCEL));
      if (da + dd > length) {
        // Too short to reach full speed: a triangle instead of a trapezoid.
        peak = Math.sqrt(Math.max((2 * ACCEL * length + v0 * v0 + v1 * v1) / 2, v0 * v0, v1 * v1));
        da = Math.max(0, (peak * peak - v0 * v0) / (2 * ACCEL));
        dd = Math.max(0, (peak * peak - v1 * v1) / (2 * ACCEL));
      }
      this.peak[i] = peak;
      this.da[i] = da;
      this.ta[i] = (peak - v0) / ACCEL;
      this.td[i] = (peak - v1) / ACCEL;
      this.tc[i] = peak > 0 ? Math.max(0, length - da - dd) / peak : 0;
      this.cumTime[i + 1] += this.ta[i] + this.tc[i] + this.td[i];
    }
    for (let i = 1; i <= n; i++) this.cumTime[i] += this.cumTime[i - 1];
  }

  /** Simulated seconds the current phase takes, or null if it has no fixed length. */
  private phaseEnd(): number | null {
    switch (this.phase) {
      case 'homing':
        return HOMING_TOTAL;
      case 'heating':
        return HEAT_TOTAL;
      case 'priming':
        return this.introTime;
      case 'printing':
        return this.printTime;
      case 'finishing':
        return FINISH_TOTAL;
      default:
        return null;
    }
  }

  private enter(phase: Phase): void {
    this.phase = phase;
    this.phaseTime = 0;
    if (phase === 'priming') {
      this.announced = 0;
      this.announcedLayer = -1;
      this.fanOn = false;
    }
    for (const line of gcodePhaseLines(phase)) this.onGcode?.(line);
  }

  /* ---------- State ---------- */

  private sync(): void {
    const s = this.status;
    s.phase = this.phase;
    s.speedMultiplier = this.multiplier;
    switch (this.phase) {
      case 'idle':
        this.rest();
        break;
      case 'homing':
        this.home(this.phaseTime);
        break;
      case 'heating':
        this.rest();
        s.x = 0;
        s.y = 0;
        s.z = 2;
        break;
      case 'priming':
        this.place(this.phaseTime, this.introTime);
        s.printSeconds = 0;
        s.printProgress = 0;
        break;
      case 'printing':
        this.place(this.introTime + this.phaseTime, this.cumTime[this.toolpath.moveCount]);
        s.printSeconds = Math.min(this.phaseTime, this.printTime);
        s.printProgress = this.printTime > 0 ? clamp(this.phaseTime / this.printTime, 0, 1) : 1;
        break;
      case 'finishing':
      case 'done':
        this.place(this.cumTime[this.toolpath.moveCount], this.cumTime[this.toolpath.moveCount]);
        s.printSeconds = this.printTime;
        s.printProgress = 1;
        this.finish(this.phase === 'done' ? FINISH_TOTAL : this.phaseTime);
        break;
    }
    this.emitMoves();
    this.temperatures();
    s.progress =
      this.phase === 'homing'
        ? 0.04 * clamp(this.phaseTime / HOMING_TOTAL, 0, 1)
        : this.phase === 'heating'
          ? 0.04 + 0.08 * clamp(this.phaseTime / HEAT_TOTAL, 0, 1)
          : this.phase === 'priming'
            ? 0.12 + 0.04 * clamp(this.safeRatio(this.phaseTime, this.introTime), 0, 1)
            : this.phase === 'printing'
              ? 0.16 + 0.8 * s.printProgress
              : this.phase === 'finishing'
                ? 0.96 + 0.04 * clamp(this.phaseTime / FINISH_TOTAL, 0, 1)
                : this.phase === 'done'
                  ? 1
                  : 0;
  }

  private safeRatio(value: number, total: number): number {
    return total > 0 ? value / total : 1;
  }

  /** Standing still at the idle pose. */
  private rest(): void {
    const s = this.status;
    s.x = BED_CENTER_MM;
    s.y = BED_CENTER_MM;
    s.z = IDLE_Z;
    s.speed = 0;
    s.moveIndex = 0;
    s.moveFraction = 0;
    s.layer = 0;
    s.fan = 0;
    s.filamentUsed = 0;
    s.printSeconds = 0;
    s.printProgress = 0;
  }

  private home(t: number): void {
    const s = this.status;
    s.speed = 0;
    s.fan = 0;
    s.moveIndex = 0;
    s.moveFraction = 0;
    s.layer = 0;
    if (t < HOMING_XY) {
      const u = (1 - Math.cos((Math.PI * t) / HOMING_XY)) / 2;
      s.x = BED_CENTER_MM * (1 - u);
      s.y = BED_CENTER_MM * (1 - u);
      s.z = IDLE_Z;
      s.speed = BED_CENTER_MM * Math.SQRT2 * (Math.PI / (2 * HOMING_XY)) * Math.sin((Math.PI * t) / HOMING_XY);
    } else if (t < HOMING_XY + HOMING_DOWN) {
      s.x = 0;
      s.y = 0;
      s.z = IDLE_Z * (1 - (t - HOMING_XY) / HOMING_DOWN);
    } else {
      s.x = 0;
      s.y = 0;
      s.z = 2 * clamp((t - HOMING_XY - HOMING_DOWN) / HOMING_UP, 0, 1);
    }
  }

  /** Put the head on the timeline at simulated time `t` (clamped to `limit`). */
  private place(t: number, limit: number): void {
    const tp = this.toolpath;
    const s = this.status;
    const n = tp.moveCount;
    if (n === 0) {
      this.rest();
      return;
    }
    const time = clamp(t, 0, limit);
    let low = 0;
    let high = n;
    while (low < high) {
      const mid = (low + high + 1) >>> 1;
      if (this.cumTime[mid] <= time) low = mid;
      else high = mid - 1;
    }
    s.moveIndex = low; // moves that are fully behind us

    const i = Math.min(low, n - 1);
    const local = time - this.cumTime[i];
    const length = tp.length[i];
    let distance = 0;
    let speed = 0;
    const delay = this.retractDelay(i);
    if (local >= delay && length > 1e-9) {
      const moving = local - delay;
      const ta = this.ta[i];
      const tc = this.tc[i];
      const peak = this.peak[i];
      if (moving < ta) {
        distance = this.startSpeed[i] * moving + 0.5 * ACCEL * moving * moving;
        speed = this.startSpeed[i] + ACCEL * moving;
      } else if (moving < ta + tc) {
        distance = this.da[i] + peak * (moving - ta);
        speed = peak;
      } else {
        const left = Math.min(moving - ta - tc, this.td[i]);
        distance = Math.min(this.da[i] + peak * tc + peak * left - 0.5 * ACCEL * left * left, length);
        speed = Math.max(peak - ACCEL * left, this.endSpeed[i]);
      }
      distance = clamp(distance, 0, length);
    }
    const fraction = length > 1e-9 ? distance / length : 1;
    s.x = tp.fromX[i] + (tp.toX[i] - tp.fromX[i]) * fraction;
    s.y = tp.fromY[i] + (tp.toY[i] - tp.fromY[i]) * fraction;
    s.speed = speed;
    s.moveFraction = fraction;
    const layer = tp.layer[i];
    s.layer = Math.min(layer + 1, tp.layerCount);
    s.z = tp.layers[layer]?.z ?? 0;
    s.fan = layer <= 0 ? 0 : layer >= 2 ? 1 : 0.5;
    s.filamentUsed = this.cumFilament[low] + (low < n && tp.extrude[i] > 0 ? tp.extrude[i] * fraction : 0);
  }

  /** Delay before the head of move `i` starts moving: the retract and the step up to a new layer. */
  private retractDelay(i: number): number {
    const tp = this.toolpath;
    const newLayer = i > 0 && tp.layer[i] !== tp.layer[i - 1] ? tp.layerHeight / MOTION.zSpeed : 0;
    return Math.abs(tp.retract[i]) / MOTION.retractSpeed + newLayer;
  }

  /** The end of the job: lift, leave the part, then cool with the fan on it. */
  private finish(t: number): void {
    const s = this.status;
    const parked = t >= FINISH_LIFT + FINISH_PARK;
    const u = (1 - Math.cos(Math.PI * clamp((t - FINISH_LIFT) / FINISH_PARK, 0, 1))) / 2;
    s.x = this.endX + (BED_SIZE - this.endX) * u;
    s.y = this.endY + (BED_SIZE - this.endY) * u;
    s.z = this.endZ + 10 * clamp(t / FINISH_LIFT, 0, 1);
    s.speed = 0;
    s.layer = this.toolpath.layerCount;
    s.fan = parked ? 0 : 1;
  }

  /** Tell the console about every move finished since the last call. */
  private emitMoves(): void {
    const target = this.status.moveIndex;
    const tp = this.toolpath;
    if (this.onGcode && (this.phase === 'priming' || this.phase === 'printing' || this.phase === 'finishing' || this.phase === 'done')) {
      for (let k = this.announced; k < target && k < tp.moveCount; k++) {
        const layer = tp.layer[k];
        if (layer !== this.announcedLayer) {
          this.announcedLayer = layer;
          const z = tp.layers[layer]?.z;
          if (z !== undefined) this.onGcode(gcodeLayerLine(z, layer));
        }
        for (const line of this.formatter.moveLines(k)) this.onGcode(line);
      }
      if (this.status.fan > 0 && !this.fanOn) {
        this.fanOn = true;
        this.onGcode('M106 S255 ; part cooling on');
      }
    }
    this.announced = target;
  }

  private temperatures(): void {
    const s = this.status;
    const ambient = TEMPERATURES.ambient;
    const hot = this.phase === 'heating' || this.phase === 'priming' || this.phase === 'printing';
    s.nozzleTarget = hot ? TEMPERATURES.nozzle : 0;
    s.bedTarget = hot ? TEMPERATURES.bed : 0;
    const wobble = this.phase === 'priming' || this.phase === 'printing' ? 0.3 * Math.sin(1.7 * this.clock) * Math.sin(0.63 * this.clock) : 0;

    if (this.phase === 'heating') {
      s.nozzleTemp = TEMPERATURES.nozzle - (TEMPERATURES.nozzle - ambient) * Math.exp(-this.phaseTime / TEMPERATURES.nozzleHeatTau);
      s.bedTemp = TEMPERATURES.bed - (TEMPERATURES.bed - ambient) * Math.exp(-this.phaseTime / TEMPERATURES.bedHeatTau);
    } else if (hot) {
      s.nozzleTemp = TEMPERATURES.nozzle + wobble;
      s.bedTemp = TEMPERATURES.bed + wobble;
    } else if (this.phase === 'finishing' || this.phase === 'done') {
      // Cooling started when finishing did.
      const cooled = (this.phase === 'done' ? FINISH_TOTAL : 0) + this.phaseTime + this.doneTime * RATE.done;
      s.nozzleTemp = ambient + (TEMPERATURES.nozzle - ambient) * Math.exp(-cooled / TEMPERATURES.nozzleCoolTau);
      s.bedTemp = ambient + (TEMPERATURES.bed - ambient) * Math.exp(-cooled / TEMPERATURES.bedCoolTau);
    } else {
      s.nozzleTemp = ambient;
      s.bedTemp = ambient;
    }
  }
}
