/** Helpers for reading the flat Toolpath arrays without allocating. */
import type { MoveView, Toolpath } from './types.ts';

/** Fill `out` with move `index` of the toolpath. Returns the same object. */
export function readMove(toolpath: Toolpath, index: number, out: MoveView): MoveView {
  out.kind = toolpath.kind[index] as MoveView['kind'];
  out.layer = toolpath.layer[index];
  out.fromX = toolpath.fromX[index];
  out.fromY = toolpath.fromY[index];
  out.toX = toolpath.toX[index];
  out.toY = toolpath.toY[index];
  out.length = toolpath.length[index];
  out.extrude = toolpath.extrude[index];
  out.feed = toolpath.feed[index];
  out.retract = toolpath.retract[index];
  return out;
}

/** Create an empty MoveView, all fields zero. */
export function createMoveView(): MoveView {
  return {
    kind: 0,
    layer: 0,
    fromX: 0,
    fromY: 0,
    toX: 0,
    toY: 0,
    length: 0,
    extrude: 0,
    feed: 0,
    retract: 0,
  };
}
