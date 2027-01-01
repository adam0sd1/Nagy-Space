import type { RealtimeChannel } from '@supabase/supabase-js';
import {
  requestCameraStream,
  requestMicrophoneStream,
  requestScreenShareStream,
  setActiveRoomStreams,
  stopMediaStream
} from '../core/media-permissions';
import { getMediaPrefs } from '../core/storage';
import { supabase } from '../lib/supabase.js';
import { awardAuto } from '../lib/gamification.js';
import type { SessionRow } from '../types/classroom';
import {
  TypedEmitter,
  type ForceMutedPayload,
  type MediaAdapter,
  type MediaConnectionQuality,
  type MediaDeviceSelection,
  type MediaParticipantState,
  type MediaPermissionFlags,
  type MediaTrackEventPayload,
  type MediaTrackRemovedPayload,
  type MediaUserProfile,
  type ToggleScreenOptions
} from './MediaAdapter';

interface RemoteStreamsMeta {
  camStreamId: string | null;
  screenStreamId: string | null;
  audioTrackId: string | null;
  camTrackId: string | null;
  screenVideoTrackId: string | null;
  screenAudioTrackId: string | null;
  // Virtual-mic (AI agent) audio: lets receivers classify the extra audio
  // track as agentAudio instead of mistaking it for the mic/screen audio.
  agentStreamId: string | null;
  agentAudioTrackId: string | null;
}

interface ReceivedRemoteTrack {
  track: MediaStreamTrack;
  streamId: string | null;
}

interface PeerSlots {
  pc: RTCPeerConnection;
  audioSender: RTCRtpSender | null;
  camSender: RTCRtpSender | null;
  screenSender: RTCRtpSender | null;
  screenAudioSender: RTCRtpSender | null;
  agentSender: RTCRtpSender | null;
  makingOffer: boolean;
  needsNegotiation: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  pendingIce: RTCIceCandidateInit[];
  remoteStreamsMeta: RemoteStreamsMeta;
  receivedTracks: Map<string, ReceivedRemoteTrack>;
  remoteAudioTrack: MediaStreamTrack | null;
  remoteVideoTrack: MediaStreamTrack | null;
  remoteScreenVideoTrack: MediaStreamTrack | null;
  remoteScreenAudioTrack: MediaStreamTrack | null;
  remoteAgentAudioTrack: MediaStreamTrack | null;
  // Every track id ever announced as this peer's agent audio. Remembered so
  // a stopped/replaced agent track (muted, not ended, after replaceTrack
  // (null)) is never reclassified as the peer's microphone.
  knownAgentTrackIds: Set<string>;
}

interface PresenceMediaMeta {
  userId: string;
  name: string;
  role: 'teacher' | 'student';
  audioEnabled: boolean;
  videoEnabled: boolean;
  screenEnabled: boolean;
  agentAudioEnabled: boolean;
  micAllowed: boolean;
  camAllowed: boolean;
  screenAllowed: boolean;
  camStreamId: string | null;
  screenStreamId: string | null;
  audioTrackId: string | null;
  camTrackId: string | null;
  screenVideoTrackId: string | null;
  screenAudioTrackId: string | null;
  agentStreamId: string | null;
  agentAudioTrackId: string | null;
  joinedAt: number;
  updatedAt: number;
}

interface AudioAnalyserEntry {
  ctx: AudioContext;
  analyser: AnalyserNode;
  source: MediaStreamAudioSourceNode;
  data: Uint8Array<ArrayBuffer>;
  trackId: string;
}

type AdapterEvents = {
  participants: (participants: MediaParticipantState[]) => void;
  trackAdded: (payload: MediaTrackEventPayload) => void;
  trackRemoved: (payload: MediaTrackRemovedPayload) => void;
  activeSpeaker: (userId: string | null) => void;
  quality: (overall: MediaConnectionQuality, byUser?: Record<string, MediaConnectionQuality>) => void;
  forceMuted: (payload: ForceMutedPayload) => void;
  pinned: (userId: string | null) => void;
  error: (err: unknown, kind: 'microphone' | 'camera' | 'screen') => void;
};

function buildIceServers(): RTCIceServer[] {
  const servers: RTCIceServer[] = [
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:stun.l.google.com:19302' }
  ];
  const turnUrlRaw = (import.meta.env.TURN_URL || '').trim();
  const turnUser = (import.meta.env.TURN_USER || '').trim();
  const turnPass = (import.meta.env.TURN_PASS || '').trim();
  if (turnUrlRaw) {
    const urls = turnUrlRaw
      .split(',')
      .map((u: string) => u.trim())
      .filter(Boolean);
    if (urls.length) {
      const entry: RTCIceServer = { urls };
      if (turnUser) entry.username = turnUser;
      if (turnPass) entry.credential = turnPass;
      servers.push(entry);
    }
  }
  return servers;
}

export class P2PAdapter implements MediaAdapter {
  readonly provider = 'p2p' as const;

  private emitter = new TypedEmitter<AdapterEvents>();
  private session: SessionRow | null = null;
  private profile: MediaUserProfile | null = null;
  private channel: RealtimeChannel | null = null;
  private connected = false;
  private disposed = false;

  private localPerms: MediaPermissionFlags = { mic: false, cam: false, screen: false };
  private localMicStream: MediaStream | null = null;
  private localCamStream: MediaStream | null = null;
  private localScreenStream: MediaStream | null = null;
  // Virtual-mic (AI agent) audio. Caller-owned: never stopped here, only
  // unpublished. Stored so peers joining later get it in ensurePeerSlot.
  private localAgentTrack: MediaStreamTrack | null = null;
  private localAgentStream: MediaStream | null = null;

  private peers = new Map<string, PeerSlots>();
  private remotePresence = new Map<string, PresenceMediaMeta>();
  private analysers = new Map<string, AudioAnalyserEntry>();
  private audioLevels = new Map<string, number>();
  private qualities = new Map<string, MediaConnectionQuality>();
  private pinnedUserId: string | null = null;
  private currentActiveSpeaker: string | null = null;

  private audioTimer: ReturnType<typeof setInterval> | null = null;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private lastMicLogAt = 0;

  async connect(
    session: SessionRow,
    userProfile: MediaUserProfile,
    initialPerms?: MediaPermissionFlags
  ): Promise<void> {
    if (this.connected) await this.disconnect();
    this.disposed = false;
    this.session = session;
    this.profile = userProfile;
    this.localPerms =
      userProfile.role === 'teacher'
        ? { mic: true, cam: true, screen: true }
        : initialPerms || { mic: false, cam: false, screen: false };

    if (!supabase) {
      this.connected = true;
      this.emitParticipants();
      return;
    }

    const ch = supabase.channel(`rtc:${session.id}`, {
      config: {
        broadcast: { self: false },
        presence: { key: userProfile.id }
      }
    });

    ch.on('presence', { event: 'sync' }, () => {
      if (this.disposed) return;
      this.handlePresenceSync();
    });

    ch.on('broadcast', { event: 'signal' }, ({ payload }: any) => {
      if (this.disposed || !payload || payload.to !== this.profile?.id) return;
      void this.handleSignal(payload);
    });

    ch.on('broadcast', { event: 'media-state' }, ({ payload }: any) => {
      if (this.disposed || !payload?.userId || payload.userId === this.profile?.id) return;
      this.mergeRemotePresence(payload);
      const slot = this.ensurePeerSlot(payload.userId, this.remotePresence.get(payload.userId));
      this.applyRemoteMetaToSlot(payload.userId, slot, payload.mediaMeta || payload);
      this.emitParticipants();
    });

    ch.on('broadcast', { event: 'media-cmd' }, ({ payload }: any) => {
      if (this.disposed || !payload || !this.profile) return;
      void this.handleTeacherCommand(payload);
    });

    await new Promise<void>((resolve) => {
      ch.subscribe(async (status) => {
        if (this.disposed) {
          resolve();
          return;
        }
        if (status === 'SUBSCRIBED') {
          this.channel = ch;
          this.connected = true;
          await this.trackLocalPresence();
          this.handlePresenceSync();
          this.startTimers();
          this.emitParticipants();
          resolve();
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          resolve();
        }
      });
    });
  }

  async disconnect(): Promise<void> {
    this.disposed = true;
    this.connected = false;

    if (this.audioTimer) {
      clearInterval(this.audioTimer);
      this.audioTimer = null;
    }
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }

    stopMediaStream(this.localMicStream);
    stopMediaStream(this.localCamStream);
    stopMediaStream(this.localScreenStream);
    this.localMicStream = null;
    this.localCamStream = null;
    this.localScreenStream = null;
    // Peer connections are closed below, which unpublishes agent audio;
    // the caller's track itself is not stopped.
    this.localAgentTrack = null;
    this.localAgentStream = null;
    this.syncRecorderStreams();

    for (const userId of Array.from(this.analysers.keys())) {
      this.teardownAnalyser(userId);
    }

    for (const [, slot] of this.peers.entries()) {
      try {
        slot.pc.ontrack = null;
        slot.pc.onicecandidate = null;
        slot.pc.onnegotiationneeded = null;
        slot.pc.onconnectionstatechange = null;
        slot.pc.close();
      } catch {}
    }
    this.peers.clear();
    this.remotePresence.clear();
    this.audioLevels.clear();
    this.qualities.clear();
    this.pinnedUserId = null;
    this.currentActiveSpeaker = null;

    if (supabase && this.channel) {
      try {
        await this.channel.untrack();
      } catch {}
      void supabase.removeChannel(this.channel);
      this.channel = null;
    }

    this.emitter.emit('participants', []);
  }

  async toggleMic(enabled: boolean, deviceId?: string): Promise<boolean> {
    if (!this.profile) return false;
    if (enabled && this.profile.role === 'student' && !this.localPerms.mic) {
      this.emitter.emit('forceMuted', {
        kind: 'audio',
        reason: 'لم يمنحك المعلم إذن تشغيل الميكروفون بعد',
        byTeacher: true
      });
      return false;
    }

    if (!enabled) {
      stopMediaStream(this.localMicStream);
      this.localMicStream = null;
      this.teardownAnalyser(this.profile.id);
      this.audioLevels.set(this.profile.id, 0);
      await this.replaceTrackAcrossPeers('audio', null, null);
      this.syncRecorderStreams();
      await this.broadcastLocalMediaState();
      this.emitParticipants();
      return false;
    }

    try {
      const prefs = getMediaPrefs();
      const stream = await requestMicrophoneStream(deviceId || prefs.audioInputId || undefined);
      stopMediaStream(this.localMicStream);
      this.localMicStream = stream;
      const track = stream.getAudioTracks()[0] || null;
      if (track) {
        track.addEventListener('ended', () => {
          if (!this.disposed) void this.toggleMic(false);
        });
        this.attachAudioAnalyser(this.profile.id, stream, track.id);
      }
      await this.replaceTrackAcrossPeers('audio', track, stream);
      this.syncRecorderStreams();
      await this.broadcastLocalMediaState();
      this.emitParticipants();
      return true;
    } catch (err) {
      this.emitter.emit('error', err, 'microphone');
      return false;
    }
  }

  async publishAgentAudio(track: MediaStreamTrack, stream: MediaStream): Promise<boolean> {
    if (!track || track.kind !== 'audio' || track.readyState !== 'live') return false;
    if (this.profile?.role === 'student' && !this.localPerms.mic) {
      this.emitter.emit('forceMuted', {
        kind: 'audio',
        reason: 'لم يمنحك المعلم إذن تشغيل الميكروفون بعد',
        byTeacher: true
      });
      return false;
    }
    this.localAgentTrack = track;
    this.localAgentStream = stream;
    // Announce the agent track/stream ids BEFORE adding/replacing the track
    // on any peer connection, so receivers classify ontrack as agentAudio
    // rather than as the microphone. Peers joining later get the ids from
    // presence and the track itself from ensurePeerSlot.
    await this.broadcastLocalMediaState();
    // Extra sender per peer (created on first publish, which renegotiates;
    // later publishes replaceTrack on it). The mic sender is untouched.
    await this.replaceTrackAcrossPeers('agent', track, stream);
    this.emitParticipants();
    return true;
  }

  async stopAgentAudio(): Promise<void> {
    if (!this.localAgentTrack && !this.localAgentStream) return;
    this.localAgentTrack = null;
    this.localAgentStream = null;
    // Broadcast the cleared ids first so receivers drop agentAudioTrack,
    // then silence the sender (replaceTrack(null) mutes the remote track
    // without renegotiation; the sender is kept for a later re-publish).
    await this.broadcastLocalMediaState();
    await this.replaceTrackAcrossPeers('agent', null, null);
    this.emitParticipants();
  }

  async toggleCam(enabled: boolean, deviceId?: string): Promise<boolean> {
    if (!this.profile) return false;
    if (enabled && this.profile.role === 'student' && !this.localPerms.cam) {
      this.emitter.emit('forceMuted', {
        kind: 'video',
        reason: 'لم يمنحك المعلم إذن تشغيل الكاميرا بعد',
        byTeacher: true
      });
      return false;
    }

    if (!enabled) {
      stopMediaStream(this.localCamStream);
      this.localCamStream = null;
      await this.replaceTrackAcrossPeers('cam', null, null);
      this.syncRecorderStreams();
      await this.broadcastLocalMediaState();
      this.emitParticipants();
      return false;
    }

    try {
      const prefs = getMediaPrefs();
      const stream = await requestCameraStream(deviceId || prefs.videoInputId || undefined);
      stopMediaStream(this.localCamStream);
      this.localCamStream = stream;
      const track = stream.getVideoTracks()[0] || null;
      if (track) {
        track.addEventListener('ended', () => {
          if (!this.disposed) void this.toggleCam(false);
        });
      }
      await this.replaceTrackAcrossPeers('cam', track, stream);
      this.syncRecorderStreams();
      await this.broadcastLocalMediaState();
      this.emitParticipants();
      return true;
    } catch (err) {
      this.emitter.emit('error', err, 'camera');
      return false;
    }
  }

  async toggleScreenShare(enabled: boolean, opts?: ToggleScreenOptions): Promise<boolean> {
    if (!this.profile) return false;
    if (enabled && this.profile.role === 'student' && !this.localPerms.screen) {
      this.emitter.emit('forceMuted', {
        kind: 'screen',
        reason: 'لم يمنحك المعلم إذن مشاركة الشاشة بعد',
        byTeacher: true
      });
      return false;
    }

    if (!enabled) {
      stopMediaStream(this.localScreenStream);
      this.localScreenStream = null;
      await this.replaceTrackAcrossPeers('screen', null, null);
      await this.replaceTrackAcrossPeers('screenAudio', null, null);
      this.syncRecorderStreams();
      await this.broadcastLocalMediaState();
      this.emitParticipants();
      return false;
    }

    try {
      const stream =
        opts?.fallbackStream || (await requestScreenShareStream(opts?.withAudio ?? true));
      stopMediaStream(this.localScreenStream);
      this.localScreenStream = stream;

      const videoTrack = stream.getVideoTracks()[0] || null;
      const audioTrack = stream.getAudioTracks()[0] || null;

      if (videoTrack) {
        videoTrack.addEventListener('ended', () => {
          if (!this.disposed) void this.toggleScreenShare(false);
        });
      }

      await this.replaceTrackAcrossPeers('screen', videoTrack, stream);
      if (audioTrack) {
        await this.replaceTrackAcrossPeers('screenAudio', audioTrack, stream);
      }

      this.syncRecorderStreams();
      await this.broadcastLocalMediaState();
      this.emitParticipants();
      return true;
    } catch (err) {
      this.emitter.emit('error', err, 'screen');
      return false;
    }
  }

  async setDevices(devices: MediaDeviceSelection): Promise<void> {
    if (devices.audioInputId && this.localMicStream) {
      await this.toggleMic(true, devices.audioInputId);
    }
    if (devices.videoInputId && this.localCamStream) {
      await this.toggleCam(true, devices.videoInputId);
    }
  }

  applyLocalPermissions(perms: MediaPermissionFlags): void {
    if (!this.profile) return;
    if (this.profile.role === 'teacher') {
      this.localPerms = { mic: true, cam: true, screen: true };
      return;
    }

    const prev = this.localPerms;
    this.localPerms = { ...perms };

    if (!perms.mic && this.localAgentTrack) {
      // Agent audio must not bypass a revoked mic permission.
      void this.stopAgentAudio();
    }
    if (!perms.mic && this.localMicStream) {
      const track = this.localMicStream.getAudioTracks()[0];
      if (track) track.enabled = false;
      void this.toggleMic(false);
      if (prev.mic) {
        this.emitter.emit('forceMuted', {
          kind: 'audio',
          reason: 'تم إلغاء إذن الميكروفون من قبل المعلم',
          byTeacher: true
        });
      }
    }
    if (!perms.cam && this.localCamStream) {
      const track = this.localCamStream.getVideoTracks()[0];
      if (track) track.enabled = false;
      void this.toggleCam(false);
      if (prev.cam) {
        this.emitter.emit('forceMuted', {
          kind: 'video',
          reason: 'تم إلغاء إذن الكاميرا من قبل المعلم',
          byTeacher: true
        });
      }
    }
    if (!perms.screen && this.localScreenStream) {
      this.localScreenStream.getTracks().forEach((t) => t.stop());
      void this.toggleScreenShare(false);
      if (prev.screen) {
        this.emitter.emit('forceMuted', {
          kind: 'screen',
          reason: 'تم إيقاف مشاركة الشاشة من قبل المعلم',
          byTeacher: true
        });
      }
    }

    void this.broadcastLocalMediaState();
    this.emitParticipants();
  }

  getPinnedParticipantId(): string | null {
    return this.pinnedUserId;
  }

  getParticipants(): MediaParticipantState[] {
    const list: MediaParticipantState[] = [];
    if (this.profile) {
      const myAudio = this.localMicStream?.getAudioTracks()[0] || null;
      const myCam = this.localCamStream?.getVideoTracks()[0] || null;
      const myScreen = this.localScreenStream?.getVideoTracks()[0] || null;
      const myScreenAudio = this.localScreenStream?.getAudioTracks()[0] || null;
      const lvl = this.audioLevels.get(this.profile.id) || 0;
      list.push({
        userId: this.profile.id,
        name: this.profile.full_name,
        role: this.profile.role,
        isLocal: true,
        audioEnabled: Boolean(myAudio && myAudio.enabled && myAudio.readyState === 'live'),
        videoEnabled: Boolean(myCam && myCam.enabled && myCam.readyState === 'live'),
        screenEnabled: Boolean(myScreen && myScreen.enabled && myScreen.readyState === 'live'),
        micAllowed: this.profile.role === 'teacher' || this.localPerms.mic,
        camAllowed: this.profile.role === 'teacher' || this.localPerms.cam,
        screenAllowed: this.profile.role === 'teacher' || this.localPerms.screen,
        isSpeaking: Boolean(myAudio && lvl >= 14),
        audioLevel: lvl,
        quality: this.computeOverallQuality(),
        pinned: this.pinnedUserId === this.profile.id,
        audioTrack: myAudio,
        videoTrack: myCam,
        screenVideoTrack: myScreen,
        screenAudioTrack: myScreenAudio,
        agentAudioTrack:
          this.localAgentTrack && this.localAgentTrack.readyState === 'live'
            ? this.localAgentTrack
            : null
      });
    }

    for (const [uid, meta] of this.remotePresence.entries()) {
      if (uid === this.profile?.id) continue;
      const slot = this.peers.get(uid);
      const lvl = this.audioLevels.get(uid) || 0;
      const audioTrack =
        slot?.remoteAudioTrack && slot.remoteAudioTrack.readyState === 'live'
          ? slot.remoteAudioTrack
          : null;
      const videoTrack =
        slot?.remoteVideoTrack && slot.remoteVideoTrack.readyState === 'live'
          ? slot.remoteVideoTrack
          : null;
      const screenVideoTrack =
        slot?.remoteScreenVideoTrack && slot.remoteScreenVideoTrack.readyState === 'live'
          ? slot.remoteScreenVideoTrack
          : null;
      const screenAudioTrack =
        slot?.remoteScreenAudioTrack && slot.remoteScreenAudioTrack.readyState === 'live'
          ? slot.remoteScreenAudioTrack
          : null;
      // Only expose agent audio while the peer still announces it (presence
      // flag or the slot's media meta, whichever landed first); a stopped
      // agent track stays muted-but-live on this side and is cleared from
      // remoteAgentAudioTrack by reclassifySlotTracks.
      const agentAudioTrack =
        (meta.agentAudioEnabled || Boolean(slot?.remoteStreamsMeta.agentAudioTrackId)) &&
        slot?.remoteAgentAudioTrack &&
        slot.remoteAgentAudioTrack.readyState === 'live'
          ? slot.remoteAgentAudioTrack
          : null;
      const audioEnabled = Boolean(audioTrack && (meta.audioEnabled || !audioTrack.muted));
      const videoEnabled = Boolean(videoTrack && (meta.videoEnabled || !videoTrack.muted));
      const screenEnabled = Boolean(screenVideoTrack && (meta.screenEnabled || !screenVideoTrack.muted));
      list.push({
        userId: uid,
        name: meta.name || 'مشارك',
        role: meta.role,
        isLocal: false,
        audioEnabled,
        videoEnabled,
        screenEnabled,
        micAllowed: meta.role === 'teacher' || meta.micAllowed,
        camAllowed: meta.role === 'teacher' || meta.camAllowed,
        screenAllowed: meta.role === 'teacher' || meta.screenAllowed,
        isSpeaking: Boolean((audioEnabled || agentAudioTrack) && lvl >= 14),
        audioLevel: lvl,
        quality: this.qualities.get(uid) || 'unknown',
        pinned: this.pinnedUserId === uid,
        audioTrack,
        videoTrack,
        screenVideoTrack,
        screenAudioTrack,
        agentAudioTrack
      });
    }

    return list.sort((a, b) => {
      if (a.role !== b.role) return a.role === 'teacher' ? -1 : 1;
      if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1;
      return a.name.localeCompare(b.name, 'ar');
    });
  }

  // Unified Teacher Commands
  async muteStudent(userId: string): Promise<void> {
    if (!this.isTeacher()) return;
    await this.sendTeacherCmd({ cmd: 'mute', targetUserId: userId });
  }

  async muteAllStudents(): Promise<void> {
    if (!this.isTeacher()) return;
    await this.sendTeacherCmd({ cmd: 'mute-all' });
  }

  async setStudentMediaPermission(
    userId: string,
    perms: Partial<MediaPermissionFlags>
  ): Promise<void> {
    if (!this.isTeacher() || !this.session) return;
    const dbPatch: Record<string, boolean> = {};
    if (typeof perms.mic === 'boolean') dbPatch.mic_allowed = perms.mic;
    if (typeof perms.cam === 'boolean') dbPatch.cam_allowed = perms.cam;
    if (typeof perms.screen === 'boolean') dbPatch.screen_allowed = perms.screen;

    if (supabase && Object.keys(dbPatch).length) {
      await supabase
        .from('session_participants')
        .update(dbPatch)
        .eq('session_id', this.session.id)
        .eq('user_id', userId);
    }

    await this.sendTeacherCmd({
      cmd: 'perm-update',
      targetUserId: userId,
      perms
    });
  }

  async setAllMediaPermissions(perms: Partial<MediaPermissionFlags>): Promise<void> {
    if (!this.isTeacher() || !this.session) return;
    const dbPatch: Record<string, boolean> = {};
    if (typeof perms.mic === 'boolean') dbPatch.mic_allowed = perms.mic;
    if (typeof perms.cam === 'boolean') dbPatch.cam_allowed = perms.cam;
    if (typeof perms.screen === 'boolean') dbPatch.screen_allowed = perms.screen;

    if (supabase && Object.keys(dbPatch).length) {
      await supabase
        .from('session_participants')
        .update(dbPatch)
        .eq('session_id', this.session.id)
        .eq('status', 'admitted');
    }

    await this.sendTeacherCmd({
      cmd: 'perm-update-all',
      perms
    });
  }

  async stopStudentScreenShare(userId: string): Promise<void> {
    if (!this.isTeacher()) return;
    await this.sendTeacherCmd({ cmd: 'stop-screen', targetUserId: userId });
  }

  async pinParticipant(userId: string | null): Promise<void> {
    if (!this.isTeacher()) return;
    this.pinnedUserId = userId;
    this.emitter.emit('pinned', userId);
    this.emitParticipants();
    await this.sendTeacherCmd({ cmd: 'pin', pinnedUserId: userId });
  }

  async ejectStudent(userId: string): Promise<void> {
    if (!this.isTeacher() || !this.session) return;
    if (supabase) {
      await supabase
        .from('session_participants')
        .update({ status: 'kicked', mic_allowed: false, cam_allowed: false, screen_allowed: false })
        .eq('session_id', this.session.id)
        .eq('user_id', userId);
    }
    await this.sendTeacherCmd({ cmd: 'eject', targetUserId: userId });
  }

  // Events
  onParticipantsChanged(cb: (participants: MediaParticipantState[]) => void): () => void {
    return this.emitter.on('participants', cb);
  }
  onTrackAdded(cb: (payload: MediaTrackEventPayload) => void): () => void {
    return this.emitter.on('trackAdded', cb);
  }
  onTrackRemoved(cb: (payload: MediaTrackRemovedPayload) => void): () => void {
    return this.emitter.on('trackRemoved', cb);
  }
  onActiveSpeaker(cb: (userId: string | null) => void): () => void {
    return this.emitter.on('activeSpeaker', cb);
  }
  onConnectionQuality(
    cb: (overall: MediaConnectionQuality, byUser?: Record<string, MediaConnectionQuality>) => void
  ): () => void {
    return this.emitter.on('quality', cb);
  }
  onForceMuted(cb: (payload: ForceMutedPayload) => void): () => void {
    return this.emitter.on('forceMuted', cb);
  }
  onPinnedChanged(cb: (pinnedUserId: string | null) => void): () => void {
    return this.emitter.on('pinned', cb);
  }
  onMediaError(cb: (err: unknown, kind: 'microphone' | 'camera' | 'screen') => void): () => void {
    return this.emitter.on('error', cb);
  }

  // ---- Internal Helpers ----

  private isTeacher(): boolean {
    return this.profile?.role === 'teacher';
  }

  private async sendTeacherCmd(payload: Record<string, any>): Promise<void> {
    if (!this.channel || !this.profile) return;
    await this.channel.send({
      type: 'broadcast',
      event: 'media-cmd',
      payload: {
        ...payload,
        senderId: this.profile.id
      }
    });
  }

  private async handleTeacherCommand(payload: any): Promise<void> {
    if (!this.profile) return;
    const isTargetMe = !payload.targetUserId || payload.targetUserId === this.profile.id;

    if (payload.cmd === 'pin') {
      this.pinnedUserId = payload.pinnedUserId || null;
      this.emitter.emit('pinned', this.pinnedUserId);
      this.emitParticipants();
      return;
    }

    if (this.profile.role === 'teacher') return;

    if ((payload.cmd === 'mute' || payload.cmd === 'mute-all') && isTargetMe) {
      // A force-mute also silences any agent audio this student publishes.
      if (this.localAgentTrack) void this.stopAgentAudio();
      if (this.localMicStream) {
        this.localMicStream.getAudioTracks().forEach((t) => {
          t.enabled = false;
          t.stop();
        });
        await this.toggleMic(false);
        this.emitter.emit('forceMuted', {
          kind: 'audio',
          reason: 'قام المعلم بكتم صوتك',
          byTeacher: true
        });
      }
    } else if (payload.cmd === 'stop-screen' && isTargetMe) {
      if (this.localScreenStream) {
        this.localScreenStream.getTracks().forEach((t) => t.stop());
        await this.toggleScreenShare(false);
        this.emitter.emit('forceMuted', {
          kind: 'screen',
          reason: 'أوقف المعلم مشاركة شاشتك',
          byTeacher: true
        });
      }
    } else if (
      (payload.cmd === 'perm-update' && isTargetMe) ||
      payload.cmd === 'perm-update-all'
    ) {
      const p = payload.perms || {};
      this.applyLocalPermissions({
        mic: typeof p.mic === 'boolean' ? p.mic : this.localPerms.mic,
        cam: typeof p.cam === 'boolean' ? p.cam : this.localPerms.cam,
        screen: typeof p.screen === 'boolean' ? p.screen : this.localPerms.screen
      });
    } else if (payload.cmd === 'eject' && isTargetMe) {
      await this.disconnect();
    }
  }

  private buildLocalMediaMeta(): RemoteStreamsMeta {
    return {
      camStreamId: this.localCamStream?.id || null,
      screenStreamId: this.localScreenStream?.id || null,
      audioTrackId: this.localMicStream?.getAudioTracks()[0]?.id || null,
      camTrackId: this.localCamStream?.getVideoTracks()[0]?.id || null,
      screenVideoTrackId: this.localScreenStream?.getVideoTracks()[0]?.id || null,
      screenAudioTrackId: this.localScreenStream?.getAudioTracks()[0]?.id || null,
      agentStreamId: this.localAgentStream?.id || null,
      agentAudioTrackId:
        this.localAgentTrack && this.localAgentTrack.readyState === 'live'
          ? this.localAgentTrack.id
          : null
    };
  }

  private buildPresenceMeta(): PresenceMediaMeta {
    const mediaMeta = this.buildLocalMediaMeta();
    const now = Date.now();
    return {
      userId: this.profile!.id,
      name: this.profile!.full_name,
      role: this.profile!.role,
      audioEnabled: Boolean(this.localMicStream?.getAudioTracks().some((t) => t.readyState === 'live')),
      videoEnabled: Boolean(this.localCamStream?.getVideoTracks().some((t) => t.readyState === 'live')),
      screenEnabled: Boolean(this.localScreenStream?.getVideoTracks().some((t) => t.readyState === 'live')),
      agentAudioEnabled: Boolean(
        this.localAgentTrack && this.localAgentTrack.readyState === 'live'
      ),
      micAllowed: this.profile!.role === 'teacher' || this.localPerms.mic,
      camAllowed: this.profile!.role === 'teacher' || this.localPerms.cam,
      screenAllowed: this.profile!.role === 'teacher' || this.localPerms.screen,
      ...mediaMeta,
      joinedAt: now,
      updatedAt: now
    };
  }

  private mergeRemotePresence(incoming: Partial<PresenceMediaMeta> & { userId: string }): void {
    const existing = this.remotePresence.get(incoming.userId);
    const incomingTs = Number(incoming.updatedAt || incoming.joinedAt || 0);
    const existingTs = Number(existing?.updatedAt || existing?.joinedAt || 0);
    if (existing && incomingTs > 0 && existingTs > incomingTs) {
      return;
    }
    const merged: PresenceMediaMeta = {
      userId: incoming.userId,
      name: incoming.name || existing?.name || 'مشارك',
      role: incoming.role || existing?.role || 'student',
      audioEnabled:
        typeof incoming.audioEnabled === 'boolean'
          ? incoming.audioEnabled
          : existing?.audioEnabled ?? false,
      videoEnabled:
        typeof incoming.videoEnabled === 'boolean'
          ? incoming.videoEnabled
          : existing?.videoEnabled ?? false,
      screenEnabled:
        typeof incoming.screenEnabled === 'boolean'
          ? incoming.screenEnabled
          : existing?.screenEnabled ?? false,
      agentAudioEnabled:
        typeof incoming.agentAudioEnabled === 'boolean'
          ? incoming.agentAudioEnabled
          : existing?.agentAudioEnabled ?? false,
      micAllowed:
        typeof incoming.micAllowed === 'boolean' ? incoming.micAllowed : existing?.micAllowed ?? false,
      camAllowed:
        typeof incoming.camAllowed === 'boolean' ? incoming.camAllowed : existing?.camAllowed ?? false,
      screenAllowed:
        typeof incoming.screenAllowed === 'boolean'
          ? incoming.screenAllowed
          : existing?.screenAllowed ?? false,
      camStreamId:
        incoming.camStreamId !== undefined ? incoming.camStreamId : existing?.camStreamId ?? null,
      screenStreamId:
        incoming.screenStreamId !== undefined
          ? incoming.screenStreamId
          : existing?.screenStreamId ?? null,
      audioTrackId:
        incoming.audioTrackId !== undefined ? incoming.audioTrackId : existing?.audioTrackId ?? null,
      camTrackId:
        incoming.camTrackId !== undefined ? incoming.camTrackId : existing?.camTrackId ?? null,
      screenVideoTrackId:
        incoming.screenVideoTrackId !== undefined
          ? incoming.screenVideoTrackId
          : existing?.screenVideoTrackId ?? null,
      screenAudioTrackId:
        incoming.screenAudioTrackId !== undefined
          ? incoming.screenAudioTrackId
          : existing?.screenAudioTrackId ?? null,
      agentStreamId:
        incoming.agentStreamId !== undefined
          ? incoming.agentStreamId
          : existing?.agentStreamId ?? null,
      agentAudioTrackId:
        incoming.agentAudioTrackId !== undefined
          ? incoming.agentAudioTrackId
          : existing?.agentAudioTrackId ?? null,
      joinedAt: incoming.joinedAt ?? existing?.joinedAt ?? Date.now(),
      updatedAt: Math.max(existingTs, incomingTs || Date.now())
    };
    this.remotePresence.set(incoming.userId, merged);
  }

  private applyRemoteMetaToSlot(
    remoteUserId: string,
    slot: PeerSlots,
    metaLike?: Partial<RemoteStreamsMeta> | null
  ): void {
    if (!metaLike) return;
    slot.remoteStreamsMeta = {
      camStreamId:
        metaLike.camStreamId !== undefined ? metaLike.camStreamId : slot.remoteStreamsMeta.camStreamId,
      screenStreamId:
        metaLike.screenStreamId !== undefined
          ? metaLike.screenStreamId
          : slot.remoteStreamsMeta.screenStreamId,
      audioTrackId:
        metaLike.audioTrackId !== undefined
          ? metaLike.audioTrackId
          : slot.remoteStreamsMeta.audioTrackId,
      camTrackId:
        metaLike.camTrackId !== undefined ? metaLike.camTrackId : slot.remoteStreamsMeta.camTrackId,
      screenVideoTrackId:
        metaLike.screenVideoTrackId !== undefined
          ? metaLike.screenVideoTrackId
          : slot.remoteStreamsMeta.screenVideoTrackId,
      screenAudioTrackId:
        metaLike.screenAudioTrackId !== undefined
          ? metaLike.screenAudioTrackId
          : slot.remoteStreamsMeta.screenAudioTrackId,
      agentStreamId:
        metaLike.agentStreamId !== undefined
          ? metaLike.agentStreamId
          : slot.remoteStreamsMeta.agentStreamId,
      agentAudioTrackId:
        metaLike.agentAudioTrackId !== undefined
          ? metaLike.agentAudioTrackId
          : slot.remoteStreamsMeta.agentAudioTrackId
    };
    if (slot.remoteStreamsMeta.agentAudioTrackId) {
      slot.knownAgentTrackIds.add(slot.remoteStreamsMeta.agentAudioTrackId);
    }
    this.reclassifySlotTracks(remoteUserId, slot);
  }

  private classifyTrackKind(
    remoteUserId: string,
    slot: PeerSlots,
    entry: ReceivedRemoteTrack
  ): 'audio' | 'video' | 'screenVideo' | 'screenAudio' | 'agentAudio' {
    const { track, streamId } = entry;
    const m = slot.remoteStreamsMeta;
    if (track.kind === 'audio') {
      // Agent audio first: it must never be mistaken for mic/screen audio,
      // including after it stops (knownAgentTrackIds) or when only its
      // stream id is known.
      if (m.agentAudioTrackId && track.id === m.agentAudioTrackId) return 'agentAudio';
      if (slot.knownAgentTrackIds.has(track.id)) return 'agentAudio';
      if (m.screenAudioTrackId && track.id === m.screenAudioTrackId) return 'screenAudio';
      if (m.audioTrackId && track.id === m.audioTrackId) return 'audio';
      if (streamId && m.agentStreamId && streamId === m.agentStreamId) return 'agentAudio';
      if (streamId && m.screenStreamId && streamId === m.screenStreamId) return 'screenAudio';
      return 'audio';
    }
    if (m.screenVideoTrackId && track.id === m.screenVideoTrackId) return 'screenVideo';
    if (m.camTrackId && track.id === m.camTrackId) return 'video';
    if (streamId && m.screenStreamId && streamId === m.screenStreamId) return 'screenVideo';
    if (streamId && m.camStreamId && streamId === m.camStreamId) return 'video';

    const presence = this.remotePresence.get(remoteUserId);
    if (presence?.screenEnabled && !presence.videoEnabled) return 'screenVideo';
    if (presence?.videoEnabled && !presence.screenEnabled) return 'video';
    if (slot.remoteVideoTrack && slot.remoteVideoTrack.id !== track.id) return 'screenVideo';
    return 'video';
  }

  private reclassifySlotTracks(remoteUserId: string, slot: PeerSlots): void {
    let audioTrack: MediaStreamTrack | null = null;
    let videoTrack: MediaStreamTrack | null = null;
    let screenVideoTrack: MediaStreamTrack | null = null;
    let screenAudioTrack: MediaStreamTrack | null = null;
    let agentAudioTrack: MediaStreamTrack | null = null;
    let agentExactMatch = false;

    for (const [trackId, entry] of slot.receivedTracks.entries()) {
      if (entry.track.readyState === 'ended') {
        slot.receivedTracks.delete(trackId);
        continue;
      }
      const kind = this.classifyTrackKind(remoteUserId, slot, entry);
      if (kind === 'audio') {
        audioTrack = entry.track;
      } else if (kind === 'video') {
        videoTrack = entry.track;
      } else if (kind === 'screenVideo') {
        screenVideoTrack = entry.track;
      } else if (kind === 'screenAudio') {
        screenAudioTrack = entry.track;
      } else if (kind === 'agentAudio') {
        slot.knownAgentTrackIds.add(entry.track.id);
        // Only expose agent audio while the peer currently announces it; a
        // stopped one stays classified as agent (never mic) but is not
        // handed out for playback. Exact id/stream match wins; otherwise
        // fall back to any agent-classified track, because replaceTrack()
        // re-publishing a new track keeps the old remote track/stream ids.
        const m = slot.remoteStreamsMeta;
        const exactMatch =
          (m.agentAudioTrackId && entry.track.id === m.agentAudioTrackId) ||
          (entry.streamId && m.agentStreamId && entry.streamId === m.agentStreamId);
        if (exactMatch) {
          agentAudioTrack = entry.track;
          agentExactMatch = true;
        } else if (!agentExactMatch && m.agentAudioTrackId) {
          agentAudioTrack = entry.track;
        }
      }
    }

    slot.remoteAudioTrack = audioTrack;
    slot.remoteVideoTrack = videoTrack;
    slot.remoteScreenVideoTrack = screenVideoTrack;
    slot.remoteScreenAudioTrack = screenAudioTrack;
    slot.remoteAgentAudioTrack = agentAudioTrack;

    // Level/speaking follows the mic when present, else the agent voice.
    const levelTrack = audioTrack || agentAudioTrack;
    if (levelTrack) {
      this.attachAudioAnalyser(remoteUserId, new MediaStream([levelTrack]), levelTrack.id);
    } else {
      this.teardownAnalyser(remoteUserId);
      this.audioLevels.set(remoteUserId, 0);
    }
  }

  private async trackLocalPresence(): Promise<void> {
    if (!this.channel || !this.profile) return;
    await this.channel.track(this.buildPresenceMeta());
  }

  private async broadcastLocalMediaState(): Promise<void> {
    if (!this.channel || !this.profile) return;
    const meta = this.buildPresenceMeta();
    const mediaMeta = this.buildLocalMediaMeta();
    await this.channel.track(meta);
    await this.channel.send({
      type: 'broadcast',
      event: 'media-state',
      payload: {
        ...meta,
        mediaMeta
      }
    });
  }

  private handlePresenceSync(): void {
    if (!this.channel || !this.profile || this.disposed) return;
    const state = this.channel.presenceState<PresenceMediaMeta>();
    const activeIds = new Set<string>();

    for (const entries of Object.values(state)) {
      const latest = entries[entries.length - 1];
      if (!latest?.userId || latest.userId === this.profile.id) continue;
      activeIds.add(latest.userId);
      this.mergeRemotePresence(latest);

      const merged = this.remotePresence.get(latest.userId) || latest;
      const slot = this.ensurePeerSlot(latest.userId, merged);
      this.applyRemoteMetaToSlot(latest.userId, slot, merged);
    }

    // Remove peers that left
    for (const uid of Array.from(this.peers.keys())) {
      if (!activeIds.has(uid)) {
        this.closePeerSlot(uid);
        this.remotePresence.delete(uid);
        this.teardownAnalyser(uid);
        this.audioLevels.delete(uid);
        this.qualities.delete(uid);
      }
    }

    if (this.pinnedUserId && this.pinnedUserId !== this.profile.id && !activeIds.has(this.pinnedUserId)) {
      this.pinnedUserId = null;
      this.emitter.emit('pinned', null);
    }

    this.emitParticipants();
  }

  private async negotiatePeer(remoteUserId: string, slot: PeerSlots): Promise<void> {
    if (this.disposed || !this.channel || !this.profile) return;
    const { pc } = slot;
    if (pc.signalingState !== 'stable' || slot.makingOffer) {
      slot.needsNegotiation = true;
      return;
    }

    try {
      slot.makingOffer = true;
      slot.needsNegotiation = false;
      await pc.setLocalDescription();
      await this.channel.send({
        type: 'broadcast',
        event: 'signal',
        payload: {
          from: this.profile.id,
          to: remoteUserId,
          kind: 'offer',
          sdp: pc.localDescription,
          mediaMeta: this.buildLocalMediaMeta()
        }
      });
    } catch (err) {
      slot.needsNegotiation = true;
      console.warn('[P2PAdapter] negotiation error:', err);
    } finally {
      slot.makingOffer = false;
      if (slot.needsNegotiation && pc.signalingState === 'stable' && !this.disposed) {
        void this.negotiatePeer(remoteUserId, slot);
      }
    }
  }

  private ensurePeerSlot(remoteUserId: string, remoteMeta?: PresenceMediaMeta): PeerSlots {
    const existing = this.peers.get(remoteUserId);
    if (existing) return existing;

    const pc = new RTCPeerConnection({
      iceServers: buildIceServers(),
      iceCandidatePoolSize: 4
    });

    const slot: PeerSlots = {
      pc,
      audioSender: null,
      camSender: null,
      screenSender: null,
      screenAudioSender: null,
      agentSender: null,
      makingOffer: false,
      needsNegotiation: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      pendingIce: [],
      remoteStreamsMeta: {
        camStreamId: remoteMeta?.camStreamId || null,
        screenStreamId: remoteMeta?.screenStreamId || null,
        audioTrackId: remoteMeta?.audioTrackId || null,
        camTrackId: remoteMeta?.camTrackId || null,
        screenVideoTrackId: remoteMeta?.screenVideoTrackId || null,
        screenAudioTrackId: remoteMeta?.screenAudioTrackId || null,
        agentStreamId: remoteMeta?.agentStreamId || null,
        agentAudioTrackId: remoteMeta?.agentAudioTrackId || null
      },
      receivedTracks: new Map(),
      remoteAudioTrack: null,
      remoteVideoTrack: null,
      remoteScreenVideoTrack: null,
      remoteScreenAudioTrack: null,
      remoteAgentAudioTrack: null,
      knownAgentTrackIds: new Set(
        remoteMeta?.agentAudioTrackId ? [remoteMeta.agentAudioTrackId] : []
      )
    };

    // Attach existing local tracks right away
    const audioTrack = this.localMicStream?.getAudioTracks()[0] || null;
    if (audioTrack && this.localMicStream) {
      slot.audioSender = pc.addTrack(audioTrack, this.localMicStream);
    }
    const camTrack = this.localCamStream?.getVideoTracks()[0] || null;
    if (camTrack && this.localCamStream) {
      slot.camSender = pc.addTrack(camTrack, this.localCamStream);
    }
    const scrVideoTrack = this.localScreenStream?.getVideoTracks()[0] || null;
    if (scrVideoTrack && this.localScreenStream) {
      slot.screenSender = pc.addTrack(scrVideoTrack, this.localScreenStream);
    }
    const scrAudioTrack = this.localScreenStream?.getAudioTracks()[0] || null;
    if (scrAudioTrack && this.localScreenStream) {
      slot.screenAudioSender = pc.addTrack(scrAudioTrack, this.localScreenStream);
    }
    // Peers joining after agent audio started publishing get it right away;
    // its ids ride in presence + the offer's mediaMeta for classification.
    if (
      this.localAgentTrack &&
      this.localAgentStream &&
      this.localAgentTrack.readyState === 'live'
    ) {
      slot.agentSender = pc.addTrack(this.localAgentTrack, this.localAgentStream);
    }

    pc.onicecandidate = (ev) => {
      if (!ev.candidate || !this.channel || !this.profile || this.disposed) return;
      void this.channel.send({
        type: 'broadcast',
        event: 'signal',
        payload: {
          from: this.profile.id,
          to: remoteUserId,
          kind: 'ice',
          candidate: ev.candidate.toJSON()
        }
      });
    };

    pc.onnegotiationneeded = () => {
      void this.negotiatePeer(remoteUserId, slot);
    };

    pc.onsignalingstatechange = () => {
      if (this.disposed) return;
      if (pc.signalingState === 'stable' && slot.needsNegotiation && !slot.makingOffer) {
        void this.negotiatePeer(remoteUserId, slot);
      }
    };

    pc.ontrack = (ev) => {
      if (this.disposed) return;
      const track = ev.track;
      const stream = ev.streams[0];
      const streamId = stream?.id || null;

      slot.receivedTracks.set(track.id, { track, streamId });
      this.reclassifySlotTracks(remoteUserId, slot);

      const kind = this.classifyTrackKind(remoteUserId, slot, { track, streamId });
      this.emitter.emit('trackAdded', { userId: remoteUserId, kind, track });
      this.emitParticipants();

      const cleanupTrack = () => {
        if (this.disposed) return;
        const removedKind = this.classifyTrackKind(remoteUserId, slot, { track, streamId });
        slot.receivedTracks.delete(track.id);
        this.reclassifySlotTracks(remoteUserId, slot);
        this.emitter.emit('trackRemoved', { userId: remoteUserId, kind: removedKind });
        this.emitParticipants();
      };

      track.onended = cleanupTrack;
      track.onmute = () => this.emitParticipants();
      track.onunmute = () => {
        this.reclassifySlotTracks(remoteUserId, slot);
        this.emitParticipants();
      };
    };

    pc.onconnectionstatechange = () => {
      if (this.disposed) return;
      if (pc.connectionState === 'failed') {
        try {
          pc.restartIce();
        } catch {}
      }
      if (pc.connectionState === 'connected') this.qualities.set(remoteUserId, 'good');
      else if (pc.connectionState === 'disconnected') this.qualities.set(remoteUserId, 'poor');
      this.emitQualityUpdate();
    };

    this.peers.set(remoteUserId, slot);
    return slot;
  }

  private async handleSignal(payload: any): Promise<void> {
    if (!this.profile || !this.channel) return;
    const fromId = String(payload.from || '');
    if (!fromId) return;

    const slot = this.ensurePeerSlot(fromId, this.remotePresence.get(fromId));
    if (payload.mediaMeta) {
      this.applyRemoteMetaToSlot(fromId, slot, payload.mediaMeta);
    }

    const { pc } = slot;
    const polite = this.profile.id > fromId;

    try {
      if (payload.kind === 'offer' && payload.sdp) {
        const readyForOffer =
          !slot.makingOffer &&
          (pc.signalingState === 'stable' || slot.isSettingRemoteAnswerPending);
        const offerCollision = !readyForOffer;
        slot.ignoreOffer = !polite && offerCollision;
        if (slot.ignoreOffer) return;

        if (offerCollision && pc.signalingState === 'have-local-offer') {
          try {
            await pc.setLocalDescription({ type: 'rollback' });
            slot.needsNegotiation = true;
          } catch {}
        }

        await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
        await this.flushPendingIce(slot);
        await pc.setLocalDescription();

        await this.channel.send({
          type: 'broadcast',
          event: 'signal',
          payload: {
            from: this.profile.id,
            to: fromId,
            kind: 'answer',
            sdp: pc.localDescription,
            mediaMeta: this.buildLocalMediaMeta()
          }
        });
        this.emitParticipants();
      } else if (payload.kind === 'answer' && payload.sdp) {
        if (pc.signalingState === 'have-local-offer') {
          slot.isSettingRemoteAnswerPending = true;
          await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          slot.isSettingRemoteAnswerPending = false;
          await this.flushPendingIce(slot);
        }
      } else if (payload.kind === 'ice' && payload.candidate) {
        if (pc.remoteDescription && pc.remoteDescription.type) {
          try {
            await pc.addIceCandidate(new RTCIceCandidate(payload.candidate));
          } catch (err) {
            if (!slot.ignoreOffer) console.warn('[P2PAdapter] ICE error:', err);
          }
        } else {
          slot.pendingIce.push(payload.candidate);
        }
      }
    } catch (err) {
      slot.isSettingRemoteAnswerPending = false;
      console.warn('[P2PAdapter] signal handling error:', err);
    }
  }

  private async flushPendingIce(slot: PeerSlots): Promise<void> {
    if (!slot.pendingIce.length) return;
    const queue = slot.pendingIce.splice(0, slot.pendingIce.length);
    for (const c of queue) {
      try {
        await slot.pc.addIceCandidate(new RTCIceCandidate(c));
      } catch {}
    }
  }

  private async replaceTrackAcrossPeers(
    slotKey: 'audio' | 'cam' | 'screen' | 'screenAudio' | 'agent',
    track: MediaStreamTrack | null,
    stream: MediaStream | null
  ): Promise<void> {
    for (const [remoteUserId, peer] of this.peers.entries()) {
      const senderKey =
        slotKey === 'audio'
          ? 'audioSender'
          : slotKey === 'cam'
          ? 'camSender'
          : slotKey === 'screen'
          ? 'screenSender'
          : slotKey === 'agent'
          ? 'agentSender'
          : 'screenAudioSender';

      const existingSender = peer[senderKey];
      if (existingSender) {
        try {
          await existingSender.replaceTrack(track);
        } catch {
          if (track && stream) {
            peer[senderKey] = peer.pc.addTrack(track, stream);
            void this.negotiatePeer(remoteUserId, peer);
          }
        }
      } else if (track && stream) {
        peer[senderKey] = peer.pc.addTrack(track, stream);
        void this.negotiatePeer(remoteUserId, peer);
      }
    }
  }

  private closePeerSlot(uid: string): void {
    const slot = this.peers.get(uid);
    if (!slot) return;
    try {
      slot.pc.ontrack = null;
      slot.pc.onicecandidate = null;
      slot.pc.onnegotiationneeded = null;
      slot.pc.close();
    } catch {}
    this.peers.delete(uid);
  }

  private attachAudioAnalyser(userId: string, stream: MediaStream, trackId: string): void {
    const prev = this.analysers.get(userId);
    if (prev && prev.trackId === trackId) return;
    this.teardownAnalyser(userId);

    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx: AudioContext = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 128;
      source.connect(analyser);
      const data = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      this.analysers.set(userId, { ctx, analyser, source, data, trackId });
    } catch {}
  }

  private teardownAnalyser(userId: string): void {
    const entry = this.analysers.get(userId);
    if (!entry) return;
    try {
      entry.source.disconnect();
      void entry.ctx.close();
    } catch {}
    this.analysers.delete(userId);
  }

  private startTimers(): void {
    if (!this.audioTimer) {
      this.audioTimer = setInterval(() => this.sampleAudioLevels(), 140);
    }
    if (!this.statsTimer) {
      this.statsTimer = setInterval(() => void this.pollConnectionStats(), 5000);
    }
  }

  private sampleAudioLevels(): void {
    if (this.disposed) return;
    let changed = false;
    let loudestId: string | null = null;
    let loudestVal = 14;

    for (const [uid, entry] of this.analysers.entries()) {
      entry.analyser.getByteFrequencyData(entry.data);
      let sum = 0;
      for (let i = 0; i < entry.data.length; i++) sum += entry.data[i];
      const level = Math.min(100, Math.round((sum / entry.data.length / 128) * 100));
      const prev = this.audioLevels.get(uid) || 0;
      if (Math.abs(level - prev) >= 3 || (prev >= 14) !== (level >= 14)) {
        this.audioLevels.set(uid, level);
        changed = true;
      }
      if (level > loudestVal) {
        loudestVal = level;
        loudestId = uid;
      }
    }

    if (loudestId !== this.currentActiveSpeaker) {
      this.currentActiveSpeaker = loudestId;
      this.emitter.emit('activeSpeaker', loudestId);
    }

    // Record mic_active engagement log for speaking students (at most once every 45s)
    if (
      this.profile?.role === 'student' &&
      this.session &&
      supabase &&
      (this.audioLevels.get(this.profile.id) || 0) >= 16
    ) {
      const now = Date.now();
      if (now - this.lastMicLogAt >= 45_000) {
        this.lastMicLogAt = now;
        awardAuto(this.session.id, 'voice');
        void supabase.from('engagement_logs').insert({
          session_id: this.session.id,
          student_id: this.profile.id,
          event_type: 'mic_active',
          meta: { provider: 'p2p', level: this.audioLevels.get(this.profile.id) }
        });
      }
    }

    if (changed) {
      this.emitParticipants();
    }
  }

  private async pollConnectionStats(): Promise<void> {
    if (this.disposed || !this.peers.size) return;
    for (const [uid, slot] of this.peers.entries()) {
      try {
        const report = await slot.pc.getStats();
        let rttMs = 0;
        let packetsLost = 0;
        let packetsReceived = 0;
        report.forEach((stat: any) => {
          if (stat.type === 'candidate-pair' && stat.state === 'succeeded' && stat.currentRoundTripTime) {
            rttMs = stat.currentRoundTripTime * 1000;
          }
          if (stat.type === 'inbound-rtp') {
            packetsLost += Number(stat.packetsLost || 0);
            packetsReceived += Number(stat.packetsReceived || 0);
          }
        });
        const lossRate = packetsReceived > 0 ? packetsLost / (packetsReceived + packetsLost) : 0;
        let q: MediaConnectionQuality = 'good';
        if (rttMs > 320 || lossRate > 0.08) q = 'poor';
        else if (rttMs > 150 || lossRate > 0.03) q = 'fair';
        this.qualities.set(uid, q);
      } catch {}
    }
    this.emitQualityUpdate();
  }

  private computeOverallQuality(): MediaConnectionQuality {
    if (!this.qualities.size) return this.connected ? 'good' : 'unknown';
    let worst: MediaConnectionQuality = 'good';
    for (const q of this.qualities.values()) {
      if (q === 'poor') return 'poor';
      if (q === 'fair') worst = 'fair';
    }
    return worst;
  }

  private emitQualityUpdate(): void {
    const byUser: Record<string, MediaConnectionQuality> = {};
    for (const [uid, q] of this.qualities.entries()) byUser[uid] = q;
    this.emitter.emit('quality', this.computeOverallQuality(), byUser);
  }

  private emitParticipants(): void {
    this.emitter.emit('participants', this.getParticipants());
  }

  private syncRecorderStreams(): void {
    setActiveRoomStreams({
      audio: this.localMicStream,
      camera: this.localCamStream,
      screen: this.localScreenStream
    });
  }
}
