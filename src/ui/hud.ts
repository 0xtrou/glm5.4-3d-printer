/**
 * The interface: what the viewer sees and clicks. It never changes the state itself:
 * it sends events out, then shows whatever the next `update` brings.
 */
import { CAMERA_SHOTS, SPEED_CHOICES } from '../core/constants.ts';
import type { CameraShot, FilamentPreset, Hud, HudEvents, HudState, MachineStatus, ModelPreset } from '../core/types.ts';

export interface HudOptions {
  models: readonly ModelPreset[];
  filaments: readonly FilamentPreset[];
  initialState: HudState;
}

type Handler<K extends keyof HudEvents> = (payload: HudEvents[K]) => void;

/** One plain sentence for each moment of the job, in words nobody has to know printers to follow. */
export function phaseCaption(status: MachineStatus): string {
  switch (status.phase) {
    case 'idle':
      return 'Ready to print';
    case 'homing':
      return 'Homing the axes';
    case 'heating':
      return status.nozzleTemp >= status.nozzleTarget - 1 ? 'Heating the bed' : 'Heating the nozzle';
    case 'priming':
      return 'Priming the nozzle';
    case 'printing':
      return `Printing layer ${status.layer} of ${status.layerCount}`;
    case 'finishing':
      return 'Cooling down';
    case 'done':
      return 'Print finished';
  }
}

/** `210 / 210 °C` while a heater has a target, `185 °C` once it is switched off. */
export function formatTemperature(current: number, target: number): string {
  const now = `${Math.round(current)}`;
  return target > 0 ? `${now} / ${Math.round(target)} °C` : `${now} °C`;
}

/** Whether the main button starts a print. Once the print is over there is nothing left to pause. */
export function primaryIsPlay(status: MachineStatus): boolean {
  return status.phase === 'idle' || status.phase === 'finishing' || status.phase === 'done' || status.paused;
}

/** What the main button says. */
export function primaryLabel(status: MachineStatus, busy: boolean): string {
  if (busy) return 'Slicing…';
  if (status.phase === 'idle') return 'Print';
  if (status.phase === 'finishing' || status.phase === 'done') return 'Print again';
  return status.paused ? 'Resume' : 'Pause';
}

/** `4h 12m`, `12m 30s` or `45s`. */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  if (minutes > 0) return `${minutes}m ${String(rest).padStart(2, '0')}s`;
  return `${rest}s`;
}

/** Simple line drawings, one per model, so the cards read at a glance. */
const SILHOUETTES: Record<string, string> = {
  vase: '<path d="M12 3h8l-1.5 5c5 3.5 7.5 9 7.5 14.5a10.5 10.5 0 0 1-20 0c0-5.5 2.5-11 7.5-14.5z"/>',
  pawn: '<path d="M9 29h14M11 26c0-3 3-4 4-6-2-1-2-4 0-5-1-2 0-4 2-5m2 0c2 1 3 3 2 5 2 1 2 4 0 5 1 2 4 3 4 6"/><circle cx="16" cy="8" r="4"/>',
  rocket: '<path d="M16 3c4 4 5 9 5 14l3 5-5-1a8 8 0 0 1-6 0l-5 1 3-5c0-5 1-10 5-14z"/><path d="M16 24v5"/>',
  gear: '<circle cx="16" cy="16" r="7"/><circle cx="16" cy="16" r="2.5"/><path d="M16 5v4M16 23v4M5 16h4M23 16h4M8.2 8.2 11 11M21 21l2.8 2.8M23.8 8.2 21 11M11 21l-2.8 2.8"/>',
  heart: '<path d="M16 27C8 21 5 17 5 12.5A5 5 0 0 1 16 10a5 5 0 0 1 11 2.5C27 17 24 21 16 27z"/>',
};

const SHOT_LABELS: Record<CameraShot, string> = { hero: 'Hero', front: 'Action', top: 'Top', nozzle: 'Nozzle' };

/** The progress ring's circle, as drawn in the markup. */
const RING_CIRCUMFERENCE = 2 * Math.PI * 31;

/** Most lines of G-code kept on screen. */
const GCODE_LINES = 300;

export function createHud(root: HTMLElement, options: HudOptions): Hud {
  const find = <T extends Element>(id: string): T => {
    const element = root.querySelector<T>(`#${id}`);
    if (!element) throw new Error(`#hud is missing #${id}`);
    return element;
  };

  const statusLine = find<HTMLElement>('status-line');
  const percent = find<HTMLElement>('percent');
  const ring = find<SVGElement>('ring');
  const pausedBadge = find<HTMLElement>('paused-badge');
  const statLayer = find<HTMLElement>('stat-layer');
  const statNozzle = find<HTMLElement>('stat-nozzle');
  const statBed = find<HTMLElement>('stat-bed');
  const statSpeed = find<HTMLElement>('stat-speed');
  const timeLine = find<HTMLElement>('time-line');
  const scrubber = find<HTMLInputElement>('scrubber');
  const primary = find<HTMLButtonElement>('btn-primary');
  const restart = find<HTMLButtonElement>('btn-restart');
  const toggleAuto = find<HTMLButtonElement>('toggle-auto');
  const toggleGhost = find<HTMLButtonElement>('toggle-ghost');
  const toggleGcode = find<HTMLButtonElement>('toggle-gcode');
  const toggleSound = find<HTMLButtonElement>('toggle-sound');
  const help = find<HTMLButtonElement>('btn-help');
  const helpPopover = find<HTMLElement>('help-popover');
  const customize = find<HTMLButtonElement>('customize');
  const gcode = find<HTMLElement>('gcode');
  const busy = find<HTMLElement>('busy');
  const toast = find<HTMLElement>('toast');
  const models = find<HTMLElement>('models');
  const filaments = find<HTMLElement>('filaments');
  const speeds = find<HTMLElement>('speeds');
  const shots = find<HTMLElement>('shots');
  ring.style.strokeDasharray = String(RING_CIRCUMFERENCE);

  /* ---------- Events out ---------- */
  const listeners: { [K in keyof HudEvents]: Array<Handler<K>> } = {
    play: [],
    pause: [],
    restart: [],
    model: [],
    filament: [],
    speed: [],
    shot: [],
    autoCamera: [],
    ghost: [],
    gcodeOpen: [],
    sound: [],
    seek: [],
  };
  const emit = <K extends keyof HudEvents>(event: K, payload: HudEvents[K]): void => {
    for (const listener of listeners[event] as Array<Handler<K>>) listener(payload);
  };

  /* ---------- Choices: one button per model, colour, speed and shot ---------- */
  const modelButtons = new Map<string, HTMLElement>();
  const filamentButtons = new Map<string, HTMLElement>();
  const speedButtons = new Map<string, HTMLElement>();
  const shotButtons = new Map<string, HTMLElement>();

  const choice = (parent: HTMLElement, className: string, label: string, onPick: () => void): HTMLButtonElement => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', 'false');
    button.setAttribute('aria-label', label);
    button.addEventListener('click', onPick);
    parent.append(button);
    return button;
  };
  const mark = (buttons: Map<string, HTMLElement>, id: string): void => {
    for (const [key, button] of buttons) {
      const wanted = key === id ? 'true' : 'false';
      if (button.getAttribute('aria-checked') !== wanted) button.setAttribute('aria-checked', wanted);
    }
  };

  for (const model of options.models) {
    const button = choice(models, 'model', `${model.name}: ${model.tagline}`, () => emit('model', model.id));
    button.innerHTML = `<svg viewBox="0 0 32 32" aria-hidden="true">${SILHOUETTES[model.id] ?? ''}</svg><span class="model-text"><strong>${model.name}</strong><small>${model.tagline}</small></span>`;
    modelButtons.set(model.id, button);
  }
  for (const filament of options.filaments) {
    const button = choice(filaments, 'swatch', filament.name, () => emit('filament', filament.id));
    button.style.setProperty('--swatch', filament.color);
    button.title = filament.name;
    filamentButtons.set(filament.id, button);
  }
  for (const speed of SPEED_CHOICES) {
    const button = choice(speeds, 'segment', speed === 'auto' ? 'Automatic speed' : `${speed} times real time`, () =>
      emit('speed', speed),
    );
    button.textContent = speed === 'auto' ? 'Auto' : `${speed}×`;
    speedButtons.set(String(speed), button);
  }
  for (const shot of CAMERA_SHOTS) {
    const button = choice(shots, 'segment', `${SHOT_LABELS[shot]} camera`, () => emit('shot', shot));
    button.textContent = SHOT_LABELS[shot];
    shotButtons.set(shot, button);
  }

  /* ---------- Playback and toggles ---------- */
  let latest: HudState = options.initialState;
  let scrubbing = false;
  let gcodeDirty = false;
  let toastTimer = 0;
  let drawnProgress = -1;
  let drawnAccent = '';
  const lines: string[] = [];

  primary.addEventListener('click', () => {
    if (latest.busy) return;
    // The button offers what it says: "Print again" in the cooling phase starts a new job.
    if (latestPhase === 'idle' || latestPhase === 'finishing' || latestPhase === 'done' || paused) emit('play', undefined);
    else emit('pause', undefined);
  });
  restart.addEventListener('click', () => {
    if (!latest.busy) emit('restart', undefined);
  });
  // Each toggle asks for the opposite of what it shows now; the app decides.
  toggleAuto.addEventListener('click', () => emit('autoCamera', !latest.autoCamera));
  toggleGhost.addEventListener('click', () => emit('ghost', !latest.ghost));
  toggleGcode.addEventListener('click', () => emit('gcodeOpen', !latest.gcodeOpen));
  toggleSound.addEventListener('click', () => emit('sound', !latest.sound));

  const setHelp = (open: boolean): void => {
    helpPopover.hidden = !open;
    help.setAttribute('aria-expanded', String(open));
  };
  /** Opens the help when it is closed and closes it when it is open. */
  const toggleHelp = (): void => setHelp(helpPopover.hidden !== false);
  help.addEventListener('click', toggleHelp);
  customize.addEventListener('click', () => {
    const open = root.dataset.sheet === 'open';
    root.dataset.sheet = open ? 'closed' : 'open';
    customize.setAttribute('aria-expanded', String(!open));
  });

  scrubber.addEventListener('input', () => {
    scrubbing = true;
    emit('seek', Number(scrubber.value) / 1000);
  });
  for (const event of ['pointerup', 'keyup', 'pointercancel']) {
    scrubber.addEventListener(event, () => {
      scrubbing = false;
    });
  }

  const onKey = (event: KeyboardEvent): void => {
    const target = event.target as HTMLElement | null;
    const tag = target?.tagName ?? '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === ' ') {
      // The focused button takes the space itself; a link is followed with Enter.
      if (tag === 'BUTTON' || tag === 'A') return;
      event.preventDefault();
      primary.click();
    } else if (event.key === 'r' || event.key === 'R') restart.click();
    else if (event.key >= '1' && event.key <= '4') emit('shot', CAMERA_SHOTS[Number(event.key) - 1]);
    else if (event.key === 'c' || event.key === 'C') emit('autoCamera', !latest.autoCamera);
    else if (event.key === 'g' || event.key === 'G') emit('ghost', !latest.ghost);
    else if (event.key === '?') toggleHelp();
    else if (event.key === 'Escape') setHelp(false);
  };
  window.addEventListener('keydown', onKey);

  /* ---------- What the viewer sees ---------- */
  let latestPhase: MachineStatus['phase'] = 'idle';
  let paused = false;

  const setText = (element: HTMLElement, value: string): void => {
    if (element.textContent !== value) element.textContent = value;
  };
  const setPressed = (button: HTMLElement, on: boolean): void => {
    if (button.getAttribute('aria-pressed') !== String(on)) button.setAttribute('aria-pressed', String(on));
  };
  const flushGcode = (): void => {
    if (!gcodeDirty || !latest.gcodeOpen) return;
    gcode.textContent = lines.length > 0 ? lines.join('\n') : 'G-code appears here while the printer runs.';
    gcode.scrollTop = gcode.scrollHeight;
    gcodeDirty = false;
  };

  return {
    update: (status: MachineStatus, state: HudState) => {
      latest = state;
      latestPhase = status.phase;
      paused = status.paused;

      const progress = status.progress;
      // The filament colour is the accent everywhere in the interface.
      const preset = options.filaments.find((filament) => filament.id === state.filamentId);
      if (preset && preset.ui !== drawnAccent) {
        drawnAccent = preset.ui;
        root.style.setProperty('--accent', preset.ui);
      }
      setText(statusLine, phaseCaption(status));
      setText(percent, `${Math.round(progress * 100)}%`);
      if (Math.abs(progress - drawnProgress) > 0.0005) {
        drawnProgress = progress;
        ring.style.setProperty('--p', progress.toFixed(4));
      }
      pausedBadge.hidden = !status.paused;
      setText(statLayer, status.layer > 0 ? `${status.layer} / ${status.layerCount}` : `– / ${status.layerCount}`);
      setText(statNozzle, formatTemperature(status.nozzleTemp, status.nozzleTarget));
      setText(statBed, formatTemperature(status.bedTemp, status.bedTarget));
      setText(statSpeed, `${Math.round(status.speed)} mm/s`);

      const estimated = status.estimatedPrintSeconds;
      setText(
        timeLine,
        status.phase === 'idle'
          ? estimated > 0
            ? `About ${formatDuration(estimated)} at real speed`
            : 'Pick a model and press Print'
          : `Real print time ${formatDuration(estimated)} · watching at ${Math.round(status.speedMultiplier)}×`,
      );

      scrubber.style.setProperty('--fill', `${(Number(scrubber.value) / 10).toFixed(1)}%`);
      if (!scrubbing) {
        const value = Math.round(status.printProgress * 1000);
        if (Number(scrubber.value) !== value) scrubber.value = String(value);
      }

      setText(primary, primaryLabel(status, state.busy));
      primary.disabled = state.busy;
      primary.dataset.state = primaryIsPlay(status) ? 'play' : 'pause';
      // "Print again" already restarts: a second restart button only crowds the row.
      restart.hidden = status.phase === 'finishing' || status.phase === 'done';
      restart.disabled = state.busy || status.phase === 'idle';

      mark(modelButtons, state.modelId);
      mark(filamentButtons, state.filamentId);
      mark(speedButtons, String(state.speed));
      mark(shotButtons, state.shot);
      setPressed(toggleAuto, state.autoCamera);
      setPressed(toggleGhost, state.ghost);
      setPressed(toggleGcode, state.gcodeOpen);
      setPressed(toggleSound, state.sound);
      gcode.hidden = !state.gcodeOpen;
      busy.hidden = !state.busy;

      if (root.dataset.phase !== status.phase) root.dataset.phase = status.phase;
      if (root.dataset.busy !== String(state.busy)) root.dataset.busy = String(state.busy);
      flushGcode();
    },
    on: <K extends keyof HudEvents>(event: K, handler: Handler<K>) => {
      (listeners[event] as Array<Handler<K>>).push(handler);
      return () => {
        const list = listeners[event] as Array<Handler<K>>;
        const index = list.indexOf(handler);
        if (index >= 0) list.splice(index, 1);
      };
    },
    appendGcode: (line: string) => {
      lines.push(line);
      if (lines.length > GCODE_LINES) lines.splice(0, lines.length - GCODE_LINES);
      gcodeDirty = true;
    },
    toast: (message: string) => {
      toast.textContent = message;
      toast.hidden = false;
      window.clearTimeout(toastTimer);
      toastTimer = window.setTimeout(() => {
        toast.hidden = true;
      }, 3000);
    },
    dispose: () => {
      window.removeEventListener('keydown', onKey);
      window.clearTimeout(toastTimer);
    },
  };
}
