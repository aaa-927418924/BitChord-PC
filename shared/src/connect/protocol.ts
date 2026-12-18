/**
 * BitChord Connect: the phone and the desktop app on the same network, one
 * playing and the other its remote. The Kotlin half is
 * app/src/main/java/com/music/bitchord/connect/ConnectProtocol.kt; the two are
 * kept field for field, and the crypto (desktop/src/connect/crypto.ts,
 * ConnectCrypto.kt) byte for byte.
 *
 * The phone listens, the desktop dials: see the Kotlin file for the handshake.
 */

export const CONNECT_VERSION = 1;
/** Relay mode speaks a separate authenticated protocol on the relay server. */
export const CONNECT_RELAY_VERSION = 2;
export const CONNECT_RELAY_PATH = '/connect';
export const CONNECT_SERVICE = '_bitchord._tcp';
export const CONNECT_DEFAULT_PORT = 47231;
export const CONNECT_PATH = '/connect';
export const QUEUE_AHEAD = 150;
export const QUEUE_BEHIND = 20;

export type Repeat = 'off' | 'all' | 'one';
export type DeviceForm = 'phone' | 'tablet' | 'laptop' | 'desktop';

export interface Hello {
  t: 'hello';
  v: number;
  id: string;
  name: string;
  platform: string;
  form: DeviceForm | string;
  app: string;
  /** Base64, 16 bytes. */
  nonce: string;
  /** Listener only: it holds a pairing key for the dialler. */
  known?: boolean;
}

export interface PairOffer {
  t: 'pair';
  /** Base64 X9.62 uncompressed P-256 point. */
  pub: string;
}

export interface Ready {
  t: 'ready';
  name?: string;
}

export interface ConnectError {
  t: 'error';
  code: 'declined' | 'busy' | 'version' | 'unplayable' | 'unpaired' | string;
  message?: string;
}

export interface Ping {
  t: 'ping';
  at: number;
}

export interface Pong {
  t: 'pong';
  at: number;
}

/**
 * Phone → computer foreground/background notice. `active: false` stops
 * app-level sync to that phone while it is in the background; `active: true`
 * asks the hub for an immediate full snapshot.
 */
export interface Sync {
  t: 'sync';
  active: boolean;
}

/** A track either side can play; `id` is a YouTube video id when the desktop is to play it. */
export interface ConnectTrack {
  id: string;
  title: string;
  artist?: string;
  artistId?: string;
  album?: string;
  albumId?: string;
  durationMs?: number;
  thumbnail?: string;
  explicit?: boolean;
  video?: boolean;
}

export interface State {
  t: 'state';
  /** Something is loaded and this device is the one playing it. */
  active: boolean;
  playing: boolean;
  buffering?: boolean;
  ended?: boolean;
  track?: ConnectTrack;
  /** As of the moment the frame was sent. */
  positionMs: number;
  durationMs: number;
  /** 0..1. */
  volume: number;
  repeat: Repeat;
  shuffle: boolean;
  /** How fast the track's own clock runs: 1, except while automix tempo-matches. Older phones leave it out. */
  rate?: number;
  /** Relay mode: server-clock timestamp (epoch ms) when positionMs was true. */
  sentAt?: number;
  /** The device actually playing, when the hub relays a phone's state to another phone. */
  sourceId?: string;
  sourceName?: string;
  sourcePlatform?: string;
  sourceForm?: DeviceForm | string;
}

export interface Queue {
  t: 'queue';
  /** A window of the queue; `index` is the playing track's place in it. */
  tracks: ConnectTrack[];
  index: number;
  /** The device whose queue this is, for frames the desktop relays. */
  sourceId?: string;
}

/** A device the phone can hand playback to, as the desktop's hub sees them. */
export interface ConnectTarget {
  id: string;
  name: string;
  platform: string;
  form: string;
  /** Relay mode extensions (ignored by legacy LAN clients). */
  connected?: boolean;
  presence?: DevicePresence | 'offline';
  state?: State | null;
  addons?: ConnectAddon[] | null;
}

/** The playable devices the hub knows about, and which one is currently playing. */
export interface Devices {
  t: 'devices';
  targets: ConnectTarget[];
  activeId: string | null;
}

/** A phone asks the desktop hub to move playback to this device. */
export interface Select {
  t: 'select';
  targetId: string;
}

/** "Play this here": the sender stops being the speaker and becomes the remote. */
export interface Load {
  t: 'load';
  tracks: ConnectTrack[];
  index: number;
  positionMs: number;
  playing: boolean;
  repeat?: Repeat;
  shuffle?: boolean;
  /** Relay mode: who chose/owned this queue, for the "From …" context label. */
  sourceId?: string;
  sourceName?: string;
}

export type ControlAction = 'play' | 'pause' | 'seek' | 'next' | 'previous' | 'jump' | 'volume' | 'repeat' | 'shuffle' | 'stop';

export interface Control {
  t: 'control';
  action: ControlAction;
  positionMs?: number;
  /** jump: the track's id, as the last Queue listed it. */
  id?: string;
  /** jump: its place in that Queue. */
  index?: number;
  /** volume: 0..1. */
  volume?: number;
  repeat?: Repeat;
  /** shuffle: on or off. */
  shuffle?: boolean;
}

/** The sender has taken the music back; the receiver stops being the speaker. */
export interface Release {
  t: 'release';
  stop?: boolean;
}

/**
 * Replay sharing: the sender's own listening aggregates, and the tracks it
 * removed from history (videoId -> time removed, ms). The receiver keeps this
 * per peer and merges it into its Replay without ever writing it back into its
 * own listening bucket, so reconnects and repeated frames stay idempotent.
 */
export interface ReplaySyncTrack {
  id: string;
  title: string;
  artist: string;
  album?: string | null;
  albumId?: string | null;
  artistId?: string | null;
  art?: string | null;
  ms: number;
  plays: number;
  last?: number | null;
}

export interface ReplaySyncDay {
  hours: number[];
  tracks: Record<string, { ms: number; plays: number }>;
}

export interface ReplaySyncMonth {
  month: string;
  tracks: Record<string, ReplaySyncTrack>;
  days: Record<string, ReplaySyncDay>;
}

export interface ReplaySync {
  t: 'replaySync';
  months: ReplaySyncMonth[];
  deleted?: Record<string, number>;
  /** Relay mode: the device whose snapshot this is and its server revision. */
  sourceId?: string;
  revision?: number;
  updatedAt?: number;
}

export interface DeviceInfo {
  t: 'device';
  name: string;
}

export interface AddonsRequest {
  t: 'addonsRequest';
  sourceId?: string;
}

export interface ConnectAddon {
  /** Can carry its user's token: only ever sent sealed. */
  url: string;
  name: string;
  /** addon, or module (a source only the phone can run). */
  kind?: 'addon' | 'module' | string;
}

export interface Addons {
  t: 'addons';
  addons: ConnectAddon[];
  sourceId?: string;
}

/** A song liked or unliked on one device, so the other's star follows at once. */
export interface Favorite {
  t: 'favorite';
  id: string;
  liked: boolean;
  sourceId?: string;
}

/** The computer asking the phone for a track's lyrics, so only one device looks them up. */
export interface LyricsRequest {
  t: 'lyricsRequest';
  id: string;
  title: string;
  artist: string;
  durationMs: number;
  album?: string | null;
  sourceId?: string;
}

export interface WireLyricLine {
  timeMs: number;
  text: string;
  words: { startMs: number; endMs: number; text: string; syllables: { startMs: number; endMs: number; startChar: number; endChar: number }[] }[];
  sungUntilMs: number | null;
  background: WireLyricLine | null;
  alignment: 'start' | 'end';
}

/** The phone's answer: found false is "none anywhere". */
export interface LyricsAnswer {
  t: 'lyrics';
  id: string;
  found: boolean;
  source?: string | null;
  label?: string | null;
  lines?: WireLyricLine[];
  sourceId?: string;
}

export type DevicePresence = 'foreground' | 'background' | 'inactive';

/** Relay mode: authentication/enrollment preface sent right after connecting. */
export interface RelayHello {
  t: 'hello';
  v: number;
  id: string;
  name: string;
  platform: string;
  form: DeviceForm | string;
  app: string;
  /** Long-lived per-device secret issued on first enrollment. */
  token?: string;
  /** One-time setup code, only for first enrollment or re-enrollment. */
  invite?: string;
}

/** Relay mode: authentication succeeded. `token` is present only on first enrollment. */
export interface RelayWelcome {
  t: 'welcome';
  v: number;
  deviceId: string;
  token?: string;
  serverTime: number;
}

/** Relay mode: app lifecycle state; background playing devices still sync. */
export interface RelayPresence {
  t: 'presence';
  phase: DevicePresence;
}

/** Relay mode: remove another device from this relay space. */
export interface RelayRevoke {
  t: 'revoke';
  deviceId: string;
}

export type RelayClientMessage = SessionMessage | RelayHello | RelayPresence | RelayRevoke;
export type RelayServerMessage = SessionMessage | RelayWelcome;

export type HandshakeMessage = Hello | PairOffer | ConnectError;
export type SessionMessage =
  | Ready
  | ConnectError
  | Ping
  | Pong
  | Sync
  | State
  | Queue
  | Load
  | Control
  | Release
  | ReplaySync
  | Devices
  | Select
  | DeviceInfo
  | AddonsRequest
  | Addons
  | Favorite
  | LyricsRequest
  | LyricsAnswer;

/** A YouTube video id: the only kind of track the desktop app can play. */
export const isPortable = (id: string) => /^[A-Za-z0-9_-]{11}$/.test(id);

// ---- What the desktop's main process tells its page ------------------------------------

/** A phone the desktop knows of: paired, found on the network, or both. */
export interface ConnectDevice {
  id: string;
  name: string;
  platform: string;
  form: string;
  paired: boolean;
  /** A session is up right now. */
  connected: boolean;
  /** What it last said it is playing; null until it says. */
  state: State | null;
  /** Date.now() when `state` arrived, to run its playhead on from. */
  stateAt: number;
  queue: Queue | null;
  addons: ConnectAddon[] | null;
}

/** A pairing in progress, started from this desktop. */
export interface ConnectPairing {
  deviceId: string;
  name: string;
  /** Six digits once both sides have their keys; null while connecting. */
  code: string | null;
  status: 'connecting' | 'waiting' | 'paired' | 'declined' | 'failed';
  message?: string;
}

export type ConnectMode = 'lan' | 'relay';
export type RelayStatus = 'disabled' | 'notConfigured' | 'connecting' | 'connected' | 'needsSetup' | 'error';

export interface RelayState {
  /** Whether the user selected relay mode (even before a URL is entered). */
  enabled?: boolean;
  url: string | null;
  status: RelayStatus;
  connected: boolean;
  error?: string | null;
}

export interface ConnectSnapshot {
  /** This desktop's own Connect id, for the device picker. */
  id: string;
  platform: string;
  enabled: boolean;
  /** This desktop's own name, as phones list it. */
  name: string;
  form: DeviceForm;
  devices: ConnectDevice[];
  pairing: ConnectPairing | null;
  /** Present on desktops: relay when a server URL is configured, LAN otherwise. */
  mode?: ConnectMode;
  relay?: RelayState;
  /** Relay mode: the device currently playing, if any. */
  activeId?: string | null;
}

/** What the page receives as it happens, beyond a fresh snapshot. */
export type ConnectEvent =
  | { kind: 'snapshot'; snapshot: ConnectSnapshot }
  | { kind: 'message'; from: string; message: SessionMessage };

/**
 * Normalises what a person typed into a relay server URL. The stored/displayed
 * base is https://host[:port]; clients connect to wss://host[:port]/connect.
 * Plain ws/http is accepted only for loopback development URLs.
 */
export function normalizeRelayUrl(
  raw: string,
): { ok: true; base: string; socket: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: 'Enter a relay server address.' };
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return { ok: false, error: 'That doesn’t look like a server address.' };
  }
  if (url.username || url.password) return { ok: false, error: 'Don’t include a username or password in the address.' };
  if (url.search || url.hash) return { ok: false, error: 'Enter the server address without a query or fragment.' };
  const scheme = url.protocol.replace(':', '').toLowerCase();
  let httpsScheme: 'https' | 'http';
  let wsScheme: 'wss' | 'ws';
  if (scheme === 'https' || scheme === 'wss') {
    httpsScheme = 'https';
    wsScheme = 'wss';
  } else if (scheme === 'http' || scheme === 'ws') {
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    if (!loopback) return { ok: false, error: 'Use https:// (or wss://) for the relay server.' };
    httpsScheme = 'http';
    wsScheme = 'ws';
  } else {
    return { ok: false, error: 'Use an https:// (or wss://) server address.' };
  }
  const path = url.pathname.replace(/\/+$/, '');
  if (path !== '' && path !== '/connect') {
    return { ok: false, error: 'Enter the server address without a path.' };
  }
  if (!url.hostname) return { ok: false, error: 'Enter a relay server address.' };
  const host = url.host;
  return {
    ok: true,
    base: `${httpsScheme}://${host}`,
    socket: `${wsScheme}://${host}/connect`,
  };
}
