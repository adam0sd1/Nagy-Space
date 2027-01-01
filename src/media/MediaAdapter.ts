import type { SessionRow } from '../types/classroom';

export type MediaProviderKind = 'p2p' | 'daily';

export type MediaConnectionQuality = 'good' | 'fair' | 'poor' | 'unknown';

export type MediaTrackKind = 'audio' | 'video' | 'screenVideo' | 'screenAudio' | 'agentAudio';

export interface MediaUserProfile {
  id: string;
  full_name: string;
  role: 'teacher' | 'student';
  email?: string;
}

export interface MediaPermissionFlags {
  mic: boolean;
  cam: boolean;
  screen: boolean;
}

export interface MediaParticipantState {
  userId: string;
  name: string;
  role: 'teacher' | 'student';
  isLocal: boolean;
  audioEnabled: boolean;
  videoEnabled: boolean;
  screenEnabled: boolean;
  micAllowed: boolean;
  camAllowed: boolean;
  screenAllowed: boolean;
  isSpeaking: boolean;
  audioLevel: number;
  quality: MediaConnectionQuality;
  pinned: boolean;
  audioTrack: MediaStreamTrack | null;
  videoTrack: MediaStreamTrack | null;
  screenVideoTrack: MediaStreamTrack | null;
  screenAudioTrack: MediaStreamTrack | null;
  /**
   * Virtual-mic (AI agent) audio track published by this participant,
   * independent of their real microphone (`audioTrack`). Null/absent
   * when no agent audio is being published.
   */
  agentAudioTrack?: MediaStreamTrack | null;
}

export interface MediaTrackEventPayload {
  userId: string;
  kind: MediaTrackKind;
  track: MediaStreamTrack;
}

export interface MediaTrackRemovedPayload {
  userId: string;
  kind: MediaTrackKind;
}

export interface ForceMutedPayload {
  kind: 'audio' | 'video' | 'screen';
  reason?: string;
  byTeacher?: boolean;
}

export interface ToggleScreenOptions {
  withAudio?: boolean;
  fallbackStream?: MediaStream;
}

export interface MediaDeviceSelection {
  audioInputId?: string;
  videoInputId?: string;
  audioOutputId?: string;
}

export interface MediaAdapter {
  readonly provider: MediaProviderKind;

  connect(
    session: SessionRow,
    userProfile: MediaUserProfile,
    initialPerms?: MediaPermissionFlags
  ): Promise<void>;
  disconnect(): Promise<void>;

  toggleMic(enabled: boolean, deviceId?: string): Promise<boolean>;
  /**
   * Publish a virtual-mic (AI agent) audio track alongside — never instead
   * of — the real microphone. The caller keeps ownership of `track`/`stream`
   * (adapters never stop them); call again with a new track to replace it.
   * Resolves false when the track cannot be published (e.g. not live audio).
   */
  publishAgentAudio(track: MediaStreamTrack, stream: MediaStream): Promise<boolean>;
  /** Unpublish the agent audio track (does not stop the caller's track). */
  stopAgentAudio(): Promise<void>;
  toggleCam(enabled: boolean, deviceId?: string): Promise<boolean>;
  toggleScreenShare(enabled: boolean, opts?: ToggleScreenOptions): Promise<boolean>;
  setDevices(devices: MediaDeviceSelection): Promise<void>;
  applyLocalPermissions(perms: MediaPermissionFlags): void;
  getPinnedParticipantId(): string | null;
  getParticipants(): MediaParticipantState[];

  // Unified Teacher Management Commands (identical behavior in P2P & Daily)
  muteStudent(userId: string): Promise<void>;
  muteAllStudents(): Promise<void>;
  setStudentMediaPermission(
    userId: string,
    perms: Partial<MediaPermissionFlags>
  ): Promise<void>;
  setAllMediaPermissions(perms: Partial<MediaPermissionFlags>): Promise<void>;
  stopStudentScreenShare(userId: string): Promise<void>;
  pinParticipant(userId: string | null): Promise<void>;
  ejectStudent(userId: string): Promise<void>;

  // Unified Events
  onParticipantsChanged(cb: (participants: MediaParticipantState[]) => void): () => void;
  onTrackAdded(cb: (payload: MediaTrackEventPayload) => void): () => void;
  onTrackRemoved(cb: (payload: MediaTrackRemovedPayload) => void): () => void;
  onActiveSpeaker(cb: (userId: string | null) => void): () => void;
  onConnectionQuality(
    cb: (overall: MediaConnectionQuality, byUser?: Record<string, MediaConnectionQuality>) => void
  ): () => void;
  onForceMuted(cb: (payload: ForceMutedPayload) => void): () => void;
  onPinnedChanged(cb: (pinnedUserId: string | null) => void): () => void;
  onMediaError(cb: (err: unknown, kind: 'microphone' | 'camera' | 'screen') => void): () => void;
}

export class TypedEmitter<Events extends Record<string, (...args: any[]) => void>> {
  private listeners = new Map<keyof Events, Set<Events[keyof Events]>>();

  on<K extends keyof Events>(event: K, cb: Events[K]): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(cb);
    return () => {
      set?.delete(cb);
    };
  }

  emit<K extends keyof Events>(event: K, ...args: Parameters<Events[K]>): void {
    const set = this.listeners.get(event);
    if (!set || !set.size) return;
    set.forEach((fn) => {
      try {
        (fn as (...a: any[]) => void)(...args);
      } catch (err) {
        console.error('[MediaAdapter listener error]', err);
      }
    });
  }

  clear(): void {
    this.listeners.clear();
  }
}
