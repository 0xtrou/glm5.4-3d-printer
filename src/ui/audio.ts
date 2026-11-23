/**
 * The sounds of the machine, synthesised as they play: a stepper hum that follows the
 * head's speed and the hiss of the fans. Nothing is recorded, nothing is downloaded.
 * Sound is off until the viewer turns it on, because only a click may start audio.
 */
import type { MachineStatus, PrinterAudio } from '../core/types.ts';

/** Pitch of the hum when the head creeps, and at full travel speed. */
const LOW_HZ = 70;
const HIGH_HZ = 590;
const FULL_SPEED = 150;
/** Loudness everything stays under. */
const PEAK = 0.12;

export interface AudioParams {
  humHz: number;
  humGain: number;
  fanGain: number;
}

/** Pure: what the synthesizers should play for this status. */
export function audioParams(status: MachineStatus): AudioParams {
  const running = status.phase !== 'idle' && status.phase !== 'done' && !status.paused;
  const speed = running ? Math.min(Math.max(status.speed, 0), FULL_SPEED) : 0;
  const fan = running ? Math.min(Math.max(status.fan, 0), 1) : 0;
  // The hotend has a fan of its own: it runs whenever the nozzle is hot, during a job and
  // for as long as it takes to cool afterwards. Idle and paused mean "quiet" to the viewer.
  const hot = status.nozzleTemp > 50 && status.phase !== 'idle' && !status.paused;
  return {
    humHz: LOW_HZ + ((HIGH_HZ - LOW_HZ) * speed) / FULL_SPEED,
    humGain: speed > 0.5 ? PEAK * Math.min(1, speed / 40) : 0,
    fanGain: 0.7 * PEAK * Math.max(fan, hot ? 0.18 : 0),
  };
}

interface Voices {
  oscillators: OscillatorNode[];
  humGain: GainNode;
  fanGain: GainNode;
  fanSource: AudioBufferSourceNode;
}

export function createPrinterAudio(): PrinterAudio {
  let context: AudioContext | null = null;
  let voices: Voices | null = null;
  let enabled = false;

  const build = (): void => {
    const audio = new AudioContext();

    // Steppers: two sawtooths a few cents apart, muffled by a low-pass filter.
    const humGain = audio.createGain();
    humGain.gain.value = 0;
    const humFilter = audio.createBiquadFilter();
    humFilter.type = 'lowpass';
    humFilter.frequency.value = 1100;
    humFilter.Q.value = 1.2;
    humFilter.connect(humGain);
    humGain.connect(audio.destination);
    const oscillators = [0, 9].map((cents) => {
      const oscillator = audio.createOscillator();
      oscillator.type = 'sawtooth';
      oscillator.frequency.value = LOW_HZ;
      oscillator.detune.value = cents;
      oscillator.connect(humFilter);
      oscillator.start();
      return oscillator;
    });

    // Fans: a loop of noise through a band-pass. The noise is deterministic, not random.
    const frames = audio.sampleRate * 2;
    const buffer = audio.createBuffer(1, frames, audio.sampleRate);
    const data = buffer.getChannelData(0);
    let seed = 12345;
    for (let i = 0; i < frames; i++) {
      seed = (seed * 48271) % 2147483647;
      data[i] = (seed / 2147483647) * 2 - 1;
    }
    const fanSource = audio.createBufferSource();
    fanSource.buffer = buffer;
    fanSource.loop = true;
    const fanFilter = audio.createBiquadFilter();
    fanFilter.type = 'bandpass';
    fanFilter.frequency.value = 900;
    fanFilter.Q.value = 0.6;
    const fanGain = audio.createGain();
    fanGain.gain.value = 0;
    fanSource.connect(fanFilter);
    fanFilter.connect(fanGain);
    fanGain.connect(audio.destination);
    fanSource.start();

    context = audio;
    voices = { oscillators, humGain, fanGain, fanSource };
  };

  const note = (frequency: number, delay: number, length: number): void => {
    if (!context) return;
    const start = context.currentTime + delay;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.value = frequency;
    // Fade in and out so nothing clicks.
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(0.08, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(start);
    oscillator.stop(start + length + 0.05);
  };

  return {
    get enabled() {
      return enabled;
    },
    setEnabled: (on: boolean) => {
      if (on) {
        if (!context) build();
        if (context?.state === 'suspended') void context.resume();
        enabled = true;
      } else {
        enabled = false;
        if (context) {
          // Fade before suspending, so switching off does not click either.
          voices?.humGain.gain.setTargetAtTime(0, context.currentTime, 0.02);
          voices?.fanGain.gain.setTargetAtTime(0, context.currentTime, 0.02);
          void context.suspend();
        }
      }
    },
    update: (status: MachineStatus) => {
      if (!enabled || !context || !voices) return;
      const params = audioParams(status);
      const now = context.currentTime;
      voices.oscillators[0]?.frequency.setTargetAtTime(params.humHz, now, 0.03);
      voices.oscillators[1]?.frequency.setTargetAtTime(params.humHz, now, 0.03);
      voices.humGain.gain.setTargetAtTime(params.humGain, now, 0.03);
      voices.fanGain.gain.setTargetAtTime(params.fanGain, now, 0.08);
    },
    chime: () => {
      if (!enabled || !context) return;
      note(880, 0, 0.25);
      note(1318.5, 0.14, 0.4);
    },
    dispose: () => {
      for (const oscillator of voices?.oscillators ?? []) oscillator.stop();
      voices?.fanSource.stop();
      void context?.close();
      context = null;
      voices = null;
      enabled = false;
    },
  };
}
