/**
 * Adaptive quality, as pure logic so it can be tested in Node. The controller only
 * decides; the stage applies what the shared `QualityState` says.
 */
import type { QualityState } from '../core/types.ts';

export interface Tier {
  /** Device pixel ratio is capped here. */
  pixelRatioCap: number;
  bloom: boolean;
  antialias: boolean;
  shadows: boolean;
}

/** From the best picture to the cheapest. Anti-aliasing is multisampling in the render target, so it is always on. */
export const TIERS: readonly Tier[] = [
  { pixelRatioCap: 2, bloom: true, antialias: true, shadows: true },
  { pixelRatioCap: 1.5, bloom: true, antialias: true, shadows: true },
  { pixelRatioCap: 1.25, bloom: false, antialias: true, shadows: true },
  { pixelRatioCap: 1, bloom: false, antialias: true, shadows: true },
  { pixelRatioCap: 0.8, bloom: false, antialias: true, shadows: false },
];

/** A frame slower than this counts against the current tier. */
export const SLOW_FRAME_MS = 26;
/** Only a long run of frames faster than this earns a tier back. */
export const FAST_FRAME_MS = 13;
export const SLOW_FRAMES = 120;
export const CALM_FRAMES = 600;
/** A frame this long came from a hidden tab; it says nothing about the machine. */
export const IGNORED_FRAME_MS = 250;

export class QualityController {
  readonly state: QualityState;
  private slow = 0;
  private calm = 0;

  constructor(state: QualityState) {
    this.state = state;
  }

  /** Feed one frame time. Returns true when the tier changed. */
  push(frameMs: number): boolean {
    if (!(frameMs > 0) || frameMs > IGNORED_FRAME_MS) return false;
    const average = this.state.avgFrameMs;
    this.state.avgFrameMs = average > 0 ? average + (frameMs - average) * 0.05 : frameMs;

    this.slow = frameMs > SLOW_FRAME_MS ? this.slow + 1 : 0;
    this.calm = frameMs < FAST_FRAME_MS ? this.calm + 1 : 0;
    const tier = this.state.tier;
    if (this.slow >= SLOW_FRAMES && tier < TIERS.length - 1) {
      this.use(tier + 1);
      return true;
    }
    if (this.calm >= CALM_FRAMES && tier > 0) {
      this.use(tier - 1);
      return true;
    }
    return false;
  }

  private use(tier: number): void {
    const state = this.state;
    const settings = TIERS[tier];
    state.tier = tier;
    state.bloom = settings.bloom;
    state.antialias = settings.antialias;
    state.shadows = settings.shadows;
    state.changes++;
    this.slow = 0;
    this.calm = 0;
  }
}
