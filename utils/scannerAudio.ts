import { Platform } from 'react-native';
import * as Haptics from 'expo-haptics';

let sharedWebAudioCtx: AudioContext | null = null;
let listenersAttached = false;

function getWebAudioContext(): AudioContext | null {
  if (Platform.OS !== 'web' || typeof window === 'undefined') {
    return null;
  }
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) return null;

  if (!sharedWebAudioCtx || sharedWebAudioCtx.state === 'closed') {
    sharedWebAudioCtx = new AudioCtx();
  }
  if (sharedWebAudioCtx.state === 'suspended') {
    sharedWebAudioCtx.resume().catch(() => {});
  }
  return sharedWebAudioCtx;
}

/**
 * Unlocks Web Audio on the user's first tap/key gesture so asynchronous CV alarms
 * (like the lens-covered warning alarm) can play reliably without autoplay blocks.
 */
export function unlockScannerAudio(): void {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return;
  getWebAudioContext();

  if (listenersAttached) return;
  listenersAttached = true;

  const resumeHandler = () => {
    getWebAudioContext();
  };
  window.addEventListener('pointerdown', resumeHandler, { passive: true });
  window.addEventListener('touchstart', resumeHandler, { passive: true });
  window.addEventListener('keydown', resumeHandler, { passive: true });
}

function playWebToneSequence(
  notes: Array<{
    freq: number;
    startOffset: number;
    duration: number;
    gain: number;
    type?: OscillatorType;
  }>
): void {
  const ctx = getWebAudioContext();
  if (!ctx) return;

  try {
    const base = ctx.currentTime;
    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gainNode = ctx.createGain();
      osc.type = note.type || 'sine';
      osc.frequency.setValueAtTime(note.freq, base + note.startOffset);

      gainNode.gain.setValueAtTime(0.001, base + note.startOffset);
      gainNode.gain.linearRampToValueAtTime(
        note.gain,
        base + note.startOffset + 0.015
      );
      gainNode.gain.exponentialRampToValueAtTime(
        0.001,
        base + note.startOffset + note.duration
      );

      osc.connect(gainNode);
      gainNode.connect(ctx.destination);

      osc.start(base + note.startOffset);
      osc.stop(base + note.startOffset + note.duration + 0.01);
    }
  } catch {
    // Ignore Web Audio errors on restricted devices
  }
}

export function playSuccessBeep(): void {
  if (Platform.OS !== 'web') {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    return;
  }
  playWebToneSequence([
    { freq: 880, startOffset: 0, duration: 0.14, gain: 0.16, type: 'sine' },
  ]);
}

export function playScanErrorTone(): void {
  if (Platform.OS !== 'web') {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(
      () => {}
    );
    return;
  }
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    navigator.vibrate([120, 60, 120]);
  }
  playWebToneSequence([
    { freq: 320, startOffset: 0, duration: 0.14, gain: 0.18, type: 'triangle' },
    { freq: 220, startOffset: 0.16, duration: 0.2, gain: 0.18, type: 'triangle' },
  ]);
}

export function playLensCoveredAlarm(): void {
  if (Platform.OS !== 'web') {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(
      () => {}
    );
    return;
  }
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    navigator.vibrate([220, 90, 220, 90, 220]);
  }
  playWebToneSequence([
    { freq: 780, startOffset: 0, duration: 0.16, gain: 0.24, type: 'sawtooth' },
    { freq: 520, startOffset: 0.18, duration: 0.16, gain: 0.24, type: 'sawtooth' },
    { freq: 780, startOffset: 0.36, duration: 0.19, gain: 0.26, type: 'sawtooth' },
  ]);
}
