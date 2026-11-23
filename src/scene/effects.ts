/**
 * The life around the print: spinning fans, the filament running from the spool to the
 * extruder, the glow of a hot nozzle, the status strip and the printer's own display.
 * Everything is attached to the rig's own parts, so it follows them by itself.
 */
import * as THREE from 'three';
import type { Effects, MachineStatus, Phase, PrinterParts } from '../core/types.ts';
import { createFilamentMaterial } from './materials.ts';

interface LedLook {
  color: string;
  /** Flashes per second; 0 for a steady light. */
  pulse: number;
  intensity: number;
}

/**
 * An empty colour means "the filament colour". Intensities stay under the bloom threshold:
 * the strip is a light on the machine, not a flare across the print.
 */
const LED: Record<Phase, LedLook> = {
  idle: { color: '#8a93a3', pulse: 0, intensity: 0.7 },
  homing: { color: '#ffd27a', pulse: 2.2, intensity: 1.3 },
  heating: { color: '#ff9a3c', pulse: 1.2, intensity: 1.4 },
  priming: { color: '', pulse: 0, intensity: 1.5 },
  printing: { color: '', pulse: 0, intensity: 1.5 },
  finishing: { color: '#7dd3a8', pulse: 0.8, intensity: 1.2 },
  done: { color: '#4ade80', pulse: 0, intensity: 1.3 },
};

/** Seconds the "done" light holds before drifting back to idle. */
const CELEBRATION_SECONDS = 6;
/** How often the display is redrawn, per second. */
const DISPLAY_HZ = 6;
/** Rotor speed at full fan, radians per second. */
const FAN_SPEED = 45;
const HOTEND_FAN_SPEED = 50;

const clamp = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), high);

/** Formats simulated seconds the way a printer does: h:mm, or m:ss under an hour. */
function formatClock(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  return hours > 0 ? `${hours}h ${String(minutes).padStart(2, '0')}m` : `${minutes}m ${String(rest).padStart(2, '0')}s`;
}

export function createEffects(parts: PrinterParts): Effects {
  let time = 0;
  let celebratedAt = -Infinity;
  let modelName = '';
  let lastDraw = -Infinity;
  let drawnPhase: Phase | null = null;
  let filamentCss = '#ff6a45';

  /* ---------- Fans: blades spin, and a faint disc stands in for the blur they become ---------- */
  const blurMaterial = new THREE.MeshBasicMaterial({ color: '#9aa0a8', transparent: true, opacity: 0, depthWrite: false });
  const blurDiscs: Array<{ rotor: THREE.Object3D; disc: THREE.Mesh; speed: () => number }> = [];
  const fanSpeeds = { part: 0, hotend: 0 };
  const addBlur = (rotor: THREE.Object3D, which: 'part' | 'hotend'): void => {
    const parent = rotor.parent;
    if (!parent) return;
    const disc = new THREE.Mesh(new THREE.CircleGeometry(1.1, 24), blurMaterial);
    disc.position.copy(rotor.position);
    disc.position.z += 0.1;
    parent.add(disc);
    blurDiscs.push({ rotor, disc, speed: () => fanSpeeds[which] });
  };
  addBlur(parts.partFanRotor, 'part');
  addBlur(parts.hotendFanRotor, 'hotend');

  /* ---------- Filament strand from the spool to the extruder ---------- */
  const strandMaterial = createFilamentMaterial('#ff6a45');
  const strand = new THREE.Mesh(new THREE.BufferGeometry(), strandMaterial);
  strand.castShadow = true;
  strand.name = "filament-strand";
  // The strand spans two parts of the rig, so it lives in their common parent.
  parts.spoolExit.parent?.add(strand);
  const start = new THREE.Vector3();
  const end = new THREE.Vector3();
  const builtAt = new THREE.Vector3(Infinity, Infinity, Infinity);
  const builtEnd = new THREE.Vector3();
  const points = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const curve = new THREE.CatmullRomCurve3(points);
  // It drops off the spool, hangs, and meets the extruder from above.
  const offSpool = new THREE.Vector3(0, -5, 1.2);
  const intoExtruder = new THREE.Vector3(0, 10, -0.6);
  const rebuildStrand = (): void => {
    parts.spoolExit.getWorldPosition(start);
    parts.filamentEntry.getWorldPosition(end);
    builtAt.copy(start);
    builtEnd.copy(end);
    points[0].copy(start);
    points[1].copy(start).add(offSpool);
    points[3].copy(end).add(intoExtruder);
    // The middle of the run hangs a little: a long gentle curve, with no corner in it.
    points[2].lerpVectors(points[1], points[3], 0.5);
    points[2].y -= 0.8;
    points[4].copy(end);
    strand.geometry.dispose();
    strand.geometry = new THREE.TubeGeometry(curve, 40, 0.0875, 6, false);
  };

  /* ---------- Nozzle glow ---------- */
  // A faint warm bead where the plastic melts: enough to find the nozzle in a dark frame,
  // and under the bloom threshold, so it never flares over the print.
  const glowMaterial = new THREE.MeshBasicMaterial({ color: '#ffa245', transparent: true, opacity: 0, depthWrite: false, toneMapped: false });
  const glow = new THREE.Mesh(new THREE.SphereGeometry(0.15, 16, 12), glowMaterial);
  glow.position.y = 0.1;
  glow.name = "nozzle-glow";
  parts.nozzleTip.add(glow);

  /* ---------- Display ---------- */
  const context = typeof parts.lcdCanvas.getContext === 'function' ? parts.lcdCanvas.getContext('2d') : null;
  const drawDisplay = (status: MachineStatus): void => {
    if (!context) return;
    const canvas = parts.lcdCanvas;
    const width = canvas.width;
    const height = canvas.height;
    const progress = status.printProgress;
    const finished = status.phase === 'done';
    const text = (line: string, y: number, size = 15, bold = false): void => {
      context.font = `${bold ? 'bold ' : ''}${size}px ui-monospace, Menlo, monospace`;
      context.fillStyle = '#eaf2fb';
      context.fillText(line, 16, y);
    };
    context.fillStyle = '#0b2b4b';
    context.fillRect(0, 0, width, height);
    context.fillStyle = filamentCss;
    context.fillRect(0, 0, width, 5);
    text(finished ? 'Print finished' : (modelName || 'Ready').slice(0, 20), 30, 18, true);
    context.strokeStyle = '#9fb6cf';
    context.lineWidth = 1.5;
    context.strokeRect(16, 44, width - 32, 16);
    context.fillStyle = filamentCss;
    context.fillRect(19, 47, (width - 38) * progress, 10);
    text(`${Math.round(progress * 100)}%`, 90, 18, true);
    // With the heaters off there is no target to show, so the display does not invent one.
    if (finished) {
      text(`Nozzle  ${Math.round(status.nozzleTemp)} °C`, 118);
      text(`Bed     ${Math.round(status.bedTemp)} °C`, 144);
    } else {
      text(`Layer   ${status.layer} / ${status.layerCount}`, 118);
      text(`Left    ${formatClock(status.estimatedPrintSeconds - status.printSeconds)}`, 144);
    }
    parts.lcdTexture.needsUpdate = true;
  };

  const ledIdle = LED.idle;
  const idleColor = new THREE.Color(ledIdle.color);
  const emissive = parts.statusLed.emissive;

  return {
    update: (status: MachineStatus, dt: number) => {
      const step = clamp(dt || 0, 0, 0.1);
      time += step;

      // Fans turn on real time, not simulated time: they are what they are.
      fanSpeeds.part = status.fan * FAN_SPEED;
      fanSpeeds.hotend = status.nozzleTemp > 50 ? HOTEND_FAN_SPEED : 0;
      parts.partFanRotor.rotation.z += fanSpeeds.part * step;
      parts.hotendFanRotor.rotation.z -= fanSpeeds.hotend * step;
      for (const { disc, speed } of blurDiscs) {
        const blur = Math.min(1, speed() / FAN_SPEED);
        disc.visible = blur > 0.35;
        (disc.material as THREE.MeshBasicMaterial).opacity = 0.26 * blur;
      }

      parts.spoolExit.getWorldPosition(start);
      parts.filamentEntry.getWorldPosition(end);
      if (start.distanceToSquared(builtAt) > 4e-4 || end.distanceToSquared(builtEnd) > 4e-4) rebuildStrand();

      // A nozzle only starts to glow well past the point where plastic melts.
      glowMaterial.opacity = 0.6 * clamp((status.nozzleTemp - 150) / 65, 0, 1);

      const look = LED[status.phase];
      let color = look.color || filamentCss;
      let intensity = look.intensity;
      if (look.pulse > 0) intensity *= 1 + 0.35 * Math.sin(time * Math.PI * 2 * look.pulse);
      if (status.phase === 'done') {
        const since = time - celebratedAt;
        if (since > CELEBRATION_SECONDS) {
          const fade = clamp((since - CELEBRATION_SECONDS) / 1.5, 0, 1);
          emissive.set(LED.done.color).lerp(idleColor, fade);
          intensity = LED.done.intensity + (ledIdle.intensity - LED.done.intensity) * fade;
          color = '';
        }
      }
      if (color) emissive.set(color);
      parts.statusLed.emissiveIntensity = intensity;

      if (status.phase !== drawnPhase || time - lastDraw >= 1 / DISPLAY_HZ) {
        drawnPhase = status.phase;
        lastDraw = time;
        drawDisplay(status);
      }
    },
    setFilamentColor: (color: string) => {
      filamentCss = color;
      strandMaterial.color.set(color);
    },
    setModelName: (name: string) => {
      modelName = name;
      drawnPhase = null; // redraw with the new name
    },
    celebrate: () => {
      celebratedAt = time;
    },
    dispose: () => {
      for (const { disc } of blurDiscs) {
        disc.removeFromParent();
        disc.geometry.dispose();
      }
      strand.geometry.dispose();
      strand.removeFromParent();
      glow.removeFromParent();
      glow.geometry.dispose();
      blurMaterial.dispose();
      strandMaterial.dispose();
      glowMaterial.dispose();
    },
  };
}
