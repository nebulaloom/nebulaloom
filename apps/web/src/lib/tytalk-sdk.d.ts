export interface ICEServerConfig {
  urls: string[];
  username?: string;
  credential?: string;
}

export interface SlotGrant {
  slot: number;
  uid: string;
  source_kind: 'mic' | 'music' | 'camera' | 'screen';
  epoch: number;
  expires_at: number;
}

export interface VideoTrackInfo {
  slot: number;
  uid: string;
  source_kind: 'camera' | 'screen';
  track_epoch: number;
  codec: 'VP8' | 'H264';
  layers?: Array<'q' | 'h' | 'f'>;
}

export interface TytalkRoomOptions {
  baseUrl?: string;
  roomToken: string;
  uid?: string;
  slotCount?: number;
  preferredRegion?: string;
  iceServers?: ICEServerConfig[];
  autoReconnect?: boolean;
  fetch?: typeof globalThis.fetch;
  RTCPeerConnection?: typeof globalThis.RTCPeerConnection;
}

export interface SpeakOptions {
  deviceId?: string;
  echoCancellation?: boolean;
  noiseSuppression?: boolean;
  autoGainControl?: boolean;
  stream?: MediaStream;
}

export interface MusicOptions {
  deviceId?: string;
  stream?: MediaStream;
  force?: boolean;
}

export interface CameraOptions {
  deviceId?: string;
  simulcast?: boolean;
  stream?: MediaStream;
}

export interface ScreenShareOptions {
  stream?: MediaStream;
  audioStream?: MediaStream;
  audio?: boolean;
  shareAudio?: boolean;
  mode?: 'document' | 'video';
  maxBitrate?: number;
  force?: boolean;
}

export type NetworkQualityLevel = 'excellent' | 'good' | 'fair' | 'poor';

export interface RoomStats {
  rxPackets: number;
  txPackets: number;
  packetsLost: number;
  lossPct: number;
  upKbps: number;
  downKbps: number;
  rttMs: number | null;
  networkQuality: NetworkQualityLevel;
  jitterMs: number;
  jbDelayMs: number;
  listenRttMs: number | null;
  publishRttMs: number | null;
  listenPath: string;
  publishPath: string;
  micLevel: number;
  remoteLevels: Record<number, number>;
  listenState: string;
  publishState: string;
  videoState: string;
}

export function extractOfferFingerprint(sdp?: string): string;

export class TytalkRoom extends EventTarget {
  listenNodeId: string;
  listenRegion: string;
  publishNodeId: string;
  speaking: boolean;
  micMuted: boolean;
  micStream: MediaStream | null;
  musicActive: boolean;
  cameraActive: boolean;
  screenActive: boolean;
  screenAudioActive: boolean;
  mySlot: number;
  roomEpoch: number;
  grants: SlotGrant[];
  videoTracks: VideoTrackInfo[];

  constructor(opts: TytalkRoomOptions);

  static listAudioDevices(): Promise<{ microphones: MediaDeviceInfo[]; speakers: MediaDeviceInfo[] }>;

  unlockAudio(): Promise<void>;
  setSpeakerDevice(deviceId: string): Promise<void>;

  join(): Promise<{ session_id: string; node_id: string; slot_count: number; room_epoch: number }>;
  startSpeaking(opts?: SpeakOptions): Promise<{ slot: number; slot_epoch: number; node_id: string }>;
  setMuted(muted: boolean): void;
  stopSpeaking(): Promise<void>;

  startMusic(opts?: MusicOptions): Promise<{ slot: number; slot_epoch: number; node_id: string }>;
  stopMusic(): Promise<void>;

  subscribeVideo(opts?: { videoSlots?: number }): Promise<{ session_id: string; node_id: string; slot_count: number }>;
  getVideoStream(slot: number): MediaStream | null;
  refreshVideo(): Promise<void>;
  setRemoteMusicVolume(volume: number): void;
  setVideoLayer(targetUid: string, layer: 'q' | 'h' | 'f' | 'auto'): void;
  startCamera(opts?: CameraOptions): Promise<{ slot: number; node_id: string }>;
  stopCamera(): Promise<void>;
  startScreenShare(opts?: ScreenShareOptions): Promise<{ slot: number; node_id: string; hasAudio?: boolean; mode?: 'document' | 'video' }>;
  stopScreenShare(): Promise<void>;
  setScreenAudioGain(gain: number): void;

  kick(targetUid: string, reason?: string): Promise<{ ok: boolean }>;
  refreshRoom(): Promise<{ grants: SlotGrant[]; room_epoch: number }>;
  leave(): Promise<void>;
}
