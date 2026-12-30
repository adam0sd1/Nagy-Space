import { useEffect, useState } from 'react';

export interface AudioOutputState {
  boardVolume: number; // 0..100
  boardMuted: boolean;
  participantsVolume: number; // 0..100
  participantsMuted: boolean;
}

const STORAGE_KEY = 'nb:audio_output_v1';

const DEFAULT_STATE: AudioOutputState = {
  boardVolume: 100,
  boardMuted: false,
  participantsVolume: 100,
  participantsMuted: false
};

function clampPercent(val: unknown, fallback = 100): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function loadInitialState(): AudioOutputState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STATE };
    const parsed = JSON.parse(raw) as Partial<AudioOutputState>;
    return {
      boardVolume: clampPercent(parsed.boardVolume, 100),
      boardMuted: Boolean(parsed.boardMuted),
      participantsVolume: clampPercent(parsed.participantsVolume, 100),
      participantsMuted: Boolean(parsed.participantsMuted)
    };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

let state: AudioOutputState = loadInitialState();
const listeners = new Set<(next: AudioOutputState) => void>();

function persist(next: AudioOutputState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {}
}

export function getAudioOutputState(): AudioOutputState {
  return state;
}

export function getEffectiveBoardVolume(s: AudioOutputState = state): number {
  if (s.boardMuted) return 0;
  return clampPercent(s.boardVolume, 100) / 100;
}

export function getEffectiveParticipantsVolume(s: AudioOutputState = state): number {
  if (s.participantsMuted) return 0;
  return clampPercent(s.participantsVolume, 100) / 100;
}

export function applyAudioVolumeToElement(
  el: HTMLMediaElement | null | undefined,
  kind: 'board' | 'participants' = 'board'
): void {
  if (!el) return;
  const vol = kind === 'participants' ? getEffectiveParticipantsVolume() : getEffectiveBoardVolume();
  try {
    el.volume = Math.max(0, Math.min(1, vol));
    el.muted = vol <= 0;
  } catch {}
}

export function syncBoardMediaDom(): void {
  if (typeof document === 'undefined') return;
  const boardMedia = document.querySelectorAll<HTMLMediaElement>(
    '#excal-root audio, #excal-root video, [data-nb-board-audio="1"]'
  );
  boardMedia.forEach((el) => applyAudioVolumeToElement(el, 'board'));
}

export function setAudioOutputState(patch: Partial<AudioOutputState>): AudioOutputState {
  const next: AudioOutputState = {
    boardVolume:
      patch.boardVolume !== undefined ? clampPercent(patch.boardVolume, state.boardVolume) : state.boardVolume,
    boardMuted: patch.boardMuted !== undefined ? Boolean(patch.boardMuted) : state.boardMuted,
    participantsVolume:
      patch.participantsVolume !== undefined
        ? clampPercent(patch.participantsVolume, state.participantsVolume)
        : state.participantsVolume,
    participantsMuted:
      patch.participantsMuted !== undefined ? Boolean(patch.participantsMuted) : state.participantsMuted
  };
  state = next;
  persist(next);
  syncBoardMediaDom();
  listeners.forEach((fn) => {
    try {
      fn(next);
    } catch {}
  });
  return next;
}

export function subscribeAudioOutput(fn: (next: AudioOutputState) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function useAudioOutput() {
  const [current, setCurrent] = useState<AudioOutputState>(() => getAudioOutputState());

  useEffect(() => {
    const sync = () => setCurrent(getAudioOutputState());
    sync();
    return subscribeAudioOutput((next) => setCurrent(next));
  }, []);

  return {
    ...current,
    boardVolume01: getEffectiveBoardVolume(current),
    participantsVolume01: getEffectiveParticipantsVolume(current),
    setAudioOutputState
  };
}
