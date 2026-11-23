/** Marlin-flavoured G-code for the console. It mirrors what the machine is doing. */
import { BED_SIZE, MOTION, TEMPERATURES } from '../core/constants.ts';
import { createMoveView, readMove } from '../core/toolpath.ts';
import type { Phase, Toolpath } from '../core/types.ts';

const RETRACT_FEED = Math.round(MOTION.retractSpeed * 60);

/** The lines a real printer would run for each move of a toolpath. */
export class GcodeFormatter {
  private readonly toolpath: Toolpath;
  private readonly view = createMoveView();
  /** Filament pushed through before each move. */
  private readonly before: Float64Array;

  constructor(toolpath: Toolpath) {
    this.toolpath = toolpath;
    this.before = new Float64Array(toolpath.moveCount + 1);
    for (let i = 0; i < toolpath.moveCount; i++) this.before[i + 1] = this.before[i] + toolpath.extrude[i];
  }

  /** Lines for move `index`; a retraction or prime comes before the move itself. */
  moveLines(index: number): string[] {
    const toolpath = this.toolpath;
    if (index < 0 || index >= toolpath.moveCount) return [];
    const move = readMove(toolpath, index, this.view);
    const e = this.before[index];
    const lines: string[] = [];
    if (move.retract > 0) lines.push(`G1 E${(e - move.retract).toFixed(3)} F${RETRACT_FEED} ; retract`);
    // The filament returns to where it was before the hop, then the move carries on from there.
    if (move.retract < 0) lines.push(`G1 E${e.toFixed(3)} F${RETRACT_FEED} ; prime`);
    const feed = Math.round(move.feed * 60);
    if (move.extrude > 0) {
      lines.push(`G1 X${move.toX.toFixed(2)} Y${move.toY.toFixed(2)} E${(e + move.extrude).toFixed(3)} F${feed}`);
    } else {
      lines.push(`G0 X${move.toX.toFixed(2)} Y${move.toY.toFixed(2)} F${feed}`);
    }
    return lines;
  }
}

/** What the printer runs when a phase starts. */
export function gcodePhaseLines(phase: Phase): string[] {
  switch (phase) {
    case 'homing':
      return ['G28 ; home all axes'];
    case 'heating':
      return [
        `M140 S${TEMPERATURES.bed} ; set bed`,
        `M104 S${TEMPERATURES.nozzle} ; set nozzle`,
        `M190 S${TEMPERATURES.bed} ; wait for bed`,
        `M109 S${TEMPERATURES.nozzle} ; wait for nozzle`,
        'G92 E0',
      ];
    case 'priming':
      return ['G92 E0', '; prime line'];
    case 'printing':
      return ['; printing'];
    case 'finishing':
      return [
        'M104 S0',
        'M140 S0',
        'G91',
        `G1 Z10 F${Math.round(MOTION.zSpeed * 60)} ; lift`,
        'G90',
        `G0 X${BED_SIZE} Y${BED_SIZE} ; leave the part`,
        'M107 ; fan off',
        'M84 ; motors off',
      ];
    default:
      return [];
  }
}

/** The move up to a new layer. */
export function gcodeLayerLine(z: number, layer: number): string {
  return `G1 Z${z.toFixed(2)} F${Math.round(MOTION.zSpeed * 60)} ; layer ${layer + 1}`;
}
