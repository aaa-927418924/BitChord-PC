import { create } from 'zustand';
import {
  isPortable,
  QUEUE_AHEAD,
  QUEUE_BEHIND,
  type ConnectAddon,
  type ConnectDevice,
  type ConnectEvent,
  type ConnectSnapshot,
  type ConnectTarget,
  type ConnectTrack,
  type Control,
  type Load,
  type LyricsAnswer,
  type Queue,
  type WireLyricLine,
  type Repeat,
  type SessionMessage,
  type State,
} from '@bitchord/shared/connect';
import { addonName, addonsEditor, duplicateOf, ensureAddonsLoaded, identifyAddon, useAddons } from '@/addons/store';
import { applyRemoteLike, onLocalLike } from '@/data/music/queries';
import type { LyricLine } from '@/lyrics/model';
import { setPeerLyrics, sharedResult, type LyricsResult, type LyricsTrack } from '@/lyrics/repository';
import type { LyricsSourceId } from '@/lyrics/sources';
import type { Track } from '@/data/music/types';
import { desktop } from '@/desktop';
import type { QueueSource } from '@/playback/queue/timeline';
import { trackLog } from '@/playback/trackLog';
import { connectPlayer, getAudio, getPlayhead, normalizeRepeat, setRemoteHooks, usePlayer } from '@/state/player';
import { replaySyncMessage, receiveReplaySync } from '@/state/replaySync';
import { useLocalListeningRevision } from '@/state/listeningStats';
import { toast } from '@/state/toast';

/**
 * BitChord Connect in the page: phones running BitChord on this network
 * (found and kept connected by the desktop's main process, connect/manager.ts),
 * and what this computer does with them.
 *
 * Two directions, as Spotify does it:
 *
 * - **A phone sends its music here.** It arrives as a Load: this computer plays
 *   the queue from the phone's place and publishes its State and Queue, which
 *   the phone shows as its own (the phone is then this computer's remote).
 * - **This computer sends its music to a phone** ([transferTo]). This computer
 *   goes quiet and becomes the remote: [useConnect]'s `remote` is that phone,
 *   the player pill shows the phone's track, and its buttons are Controls.
 *   [takeBack] brings the music home at the phone's place.
 *
 * Only YouTube tracks travel to here: a phone's local file is not something
 * this computer can open, so those are left out of the queue it plays.
 */

interface ConnectState {
  snapshot: ConnectSnapshot | null;
  /** The phone this computer is the remote of; null while it plays here. */
  remote: string | null;
  /** The hub's active device: a phone id, this computer's id, or null when none is chosen. */
  activeId: string | null;
}

export const useConnect = create<ConnectState>()(() => ({ snapshot: null, remote: null, activeId: null }));

export const connectAvailable = () => !!desktop?.connect;

const PHONE_SOURCE = (name: string): QueueSource => ({ title: `From ${name}`, type: 'other' });

/** The phone this computer plays for, when one sent its music here. */
let servingFor: string | null = null;
/** Where the last Queue published starts in the local queue. */
let windowStart = 0;
/** How long a stopped active device stays selected before the picker goes back to none. */
const ACTIVE_IDLE_MS = 15 * 60 * 1000;
let activeIdleSince: number | null = null;
/** A transfer in flight; no old active state may go out after its Load. */
let switchingTo: string | null = null;
/** Phones that asked to pause app-level sync while backgrounded. */
const sleepingPeers = new Set<string>();

// ---- Conversions -------------------------------------------------------------------------

export function toTrack(t: ConnectTrack): Track {
  return {
    videoId: t.id,
    title: t.title,
    artists: t.artist ? [{ name: t.artist, id: t.artistId ?? null }] : [],
    album: t.album ? { name: t.album, id: t.albumId ?? null } : null,
    durationSec: t.durationMs ? Math.round(t.durationMs / 1000) : null,
    explicit: !!t.explicit,
    thumbnail: t.thumbnail ?? null,
    index: null,
    plays: null,
  };
}

export function fromTrack(t: Track): ConnectTrack {
  return {
    id: t.videoId,
    title: t.title,
    artist: t.artists.map((a) => a.name).join(', '),
    artistId: t.artists[0]?.id ?? undefined,
    album: t.album?.name,
    albumId: t.album?.id ?? undefined,
    durationMs: t.durationSec ? t.durationSec * 1000 : undefined,
    thumbnail: t.thumbnail ?? undefined,
    explicit: t.explicit,
  };
}

/** A queue's portable tracks and where [index] lands among them; -1 when it is itself left out. */
function portable(tracks: ConnectTrack[], index: number): { tracks: ConnectTrack[]; index: number } {
  const out: ConnectTrack[] = [];
  let at = -1;
  tracks.forEach((t, i) => {
    if (!isPortable(t.id)) return;
    if (i === index) at = out.length;
    out.push(t);
  });
  return { tracks: out, index: at };
}

// ---- Devices --------------------------------------------------------------------------

export function deviceOf(id: string | null): ConnectDevice | null {
  if (!id) return null;
  return useConnect.getState().snapshot?.devices.find((d) => d.id === id) ?? null;
}

/** A phone's playhead now, run on from its last report. */
export function positionMsOf(device: ConnectDevice | null): number {
  const s = device?.state;
  if (!s) return 0;
  if (!s.playing || s.buffering) return s.positionMs;
  const ran = (Date.now() - device.stateAt) * (s.rate ?? 1);
  return s.durationMs > 0 ? Math.min(s.positionMs + ran, s.durationMs) : s.positionMs + ran;
}

function send(id: string, message: SessionMessage | Record<string, unknown>) {
  return desktop?.connect?.send(id, message as SessionMessage) ?? Promise.resolve(false);
}

function sendRelay(message: SessionMessage | Record<string, unknown>) {
  return send('server', message);
}

const isRelay = () => useConnect.getState().snapshot?.mode === 'relay';

/** A freshly taken-back phone can still have one old active state in flight. */
const releaseGrace = new Map<string, number>();
const RELEASE_GRACE_MS = 3000;

function releaseDevice(id: string) {
  releaseGrace.set(id, Date.now());
  void send(id, { t: 'release', stop: true });
}

function isRecentlyReleased(id: string) {
  const at = releaseGrace.get(id);
  if (at === undefined) return false;
  if (Date.now() - at <= RELEASE_GRACE_MS) return true;
  releaseGrace.delete(id);
  return false;
}

const connected = () => useConnect.getState().snapshot?.devices.filter((d) => d.connected) ?? [];

/** Connected peers still receiving app-level sync (not backgrounded). */
const livePeers = () => connected().filter((d) => !sleepingPeers.has(d.id));

/** Update one phone's cached state/queue without waiting for a manager snapshot. */
function patchDevice(id: string, update: (device: ConnectDevice) => ConnectDevice) {
  useConnect.setState((s) =>
    s.snapshot
      ? { snapshot: { ...s.snapshot, devices: s.snapshot.devices.map((d) => (d.id === id ? update(d) : d)) } }
      : s,
  );
}

/** Where a state/queue frame came from, for phones that receive a relayed copy. */
function sourceFields(id: string): Pick<State, 'sourceId' | 'sourceName' | 'sourcePlatform' | 'sourceForm'> {
  const snapshot = useConnect.getState().snapshot;
  if (snapshot?.id === id) {
    return { sourceId: id, sourceName: snapshot.name, sourcePlatform: snapshot.platform, sourceForm: snapshot.form };
  }
  const device = snapshot?.devices.find((d) => d.id === id);
  return { sourceId: id, sourceName: device?.name, sourcePlatform: device?.platform, sourceForm: device?.form };
}

function relayToOthers(from: string, message: SessionMessage) {
  for (const peer of livePeers()) if (peer.id !== from) void send(peer.id, message);
}

function relayState(from: string, state: State) {
  const fields = sourceFields(from);
  relayToOthers(from, {
    ...state,
    sourceId: state.sourceId ?? fields.sourceId,
    sourceName: state.sourceName ?? fields.sourceName,
    sourcePlatform: state.sourcePlatform ?? fields.sourcePlatform,
    sourceForm: state.sourceForm ?? fields.sourceForm,
  });
}

function relayQueue(from: string, queue: Queue) {
  relayToOthers(from, { ...queue, sourceId: queue.sourceId ?? from });
}

/** The picker every phone sees: this computer plus the paired phones that are online. */
let lastDevicesKey = '';

function devicesMessage(): SessionMessage | null {
  const snapshot = useConnect.getState().snapshot;
  if (!snapshot) return null;
  const targets: ConnectTarget[] = [
    { id: snapshot.id, name: snapshot.name, platform: snapshot.platform, form: snapshot.form },
  ];
  for (const device of snapshot.devices) {
    if (device.paired && device.connected) {
      targets.push({ id: device.id, name: device.name, platform: device.platform, form: device.form });
    }
  }
  return { t: 'devices', targets, activeId: useConnect.getState().activeId };
}

function syncDevices(force = false) {
  if (isRelay()) return;
  const message = devicesMessage();
  if (!message) return;
  const key = JSON.stringify(message);
  if (!force && key === lastDevicesKey) return;
  lastDevicesKey = key;
  for (const peer of livePeers()) void send(peer.id, message);
}

/** One immediate full snapshot for a phone returning from the background. */
function sendSnapshotTo(id: string) {
  const devices = devicesMessage();
  if (devices) void send(id, devices);
  const { remote } = useConnect.getState();
  if (remote) {
    const device = deviceOf(remote);
    const fields = sourceFields(remote);
    if (device?.state) {
      void send(id, {
        ...device.state,
        sourceId: device.state.sourceId ?? fields.sourceId,
        sourceName: device.state.sourceName ?? fields.sourceName,
        sourcePlatform: device.state.sourcePlatform ?? fields.sourcePlatform,
        sourceForm: device.state.sourceForm ?? fields.sourceForm,
      });
    }
    if (device?.queue) void send(id, { ...device.queue, sourceId: device.queue.sourceId ?? remote });
    return;
  }
  void send(id, snapshotState());
  const { queue, index } = usePlayer.getState();
  if (index < 0 || !queue[index]) return;
  const window = windowOf(
    queue.map((e) => e.track),
    index,
  );
  const sourceId = useConnect.getState().snapshot?.id;
  void send(id, { t: 'queue', tracks: window.tracks, index: window.index, sourceId });
}

// ---- This computer sending its music to a phone --------------------------------------------

/** Hands what plays here (or on the active phone) to [id] and becomes its remote. */
export async function transferTo(id: string) {
  const device = deviceOf(id);
  if (!device?.connected) return;
  if (isRelay()) {
    if (useConnect.getState().activeId === id) return;
    void sendRelay({ t: 'select', targetId: id });
    return;
  }
  if (switchingTo) return;
  const activeId = useConnect.getState().activeId;
  if (activeId === id) {
    syncDevices();
    return;
  }
  const previous = useConnect.getState().remote;
  const { queue, index, repeat, shuffle } = usePlayer.getState();
  const activeDevice = deviceOf(previous);
  const activeState = activeDevice?.state;
  if (index < 0 || !queue[index]) {
    if (previous) releaseDevice(previous);
    servingFor = null;
    activeIdleSince = null;
    enterRemote(id);
    if (!previous) connectPlayer.pause();
    return;
  }
  const { tracks, index: at } = windowOf(
    queue.map((e) => e.track),
    index,
  );
  const positionMs = activeDevice?.state
    ? positionMsOf(activeDevice)
    : Math.round((getPlayhead()?.sec ?? 0) * 1000);
  const load: Load = {
    t: 'load',
    tracks,
    index: at,
    positionMs,
    // Picking a device moves the session there and continues from its place.
    playing: true,
    repeat: activeState?.repeat ?? repeat,
    shuffle: activeState?.shuffle ?? shuffle,
  };
  // Keep old active state from being published or relayed while the Load is
  // in flight: the phone-originated `select` also produces a snapshot event,
  // and an old active frame arriving after Load would make the new device
  // start mirroring the old one again (a two-way remote deadlock).
  switchingTo = id;
  let sent = false;
  try {
    sent = await send(id, load);
  } catch {
    sent = false;
  }
  if (!sent) {
    switchingTo = null;
    toast(`Couldn’t reach ${device.name}`);
    publish(true);
    return;
  }
  if (previous) releaseDevice(previous);
  servingFor = null;
  activeIdleSince = null;
  enterRemote(id);
  connectPlayer.pause();
  switchingTo = null;
}

/** This computer's own settings while it mirrors a phone, to put back after. */
let localSettings: { volume: number; muted: boolean; repeat: Repeat; shuffle: boolean } | null = null;

function enterRemote(id: string) {
  if (!useConnect.getState().remote && !localSettings) {
    const { volume, muted, repeat, shuffle } = usePlayer.getState();
    localSettings = { volume, muted, repeat, shuffle };
  }
  activeIdleSince = null;
  useConnect.setState({ remote: id, activeId: id });
  mirror(id);
  syncDevices();
}

/**
 * Stops being a phone's remote. The phone's queue is put on this computer at
 * the phone's place either way, so the player is never left showing a track
 * its audio isn't holding; [play] starts it (the listener chose this computer).
 * When [becomeLocal] is false the active device goes back to none.
 */
function leaveRemote(play: boolean, becomeLocal = true) {
  const id = useConnect.getState().remote;
  if (!id) return;
  const snapshot = useConnect.getState().snapshot;
  const device = deviceOf(id);
  activeIdleSince = null;
  useConnect.setState({ remote: null, activeId: becomeLocal ? snapshot?.id ?? null : null });
  syncDevices();
  if (localSettings) connectPlayer.restoreSettings(localSettings);
  localSettings = null;
  const queue = device?.queue;
  if (!device || !queue || !queue.tracks[queue.index]) {
    publish(true);
    return;
  }
  const { tracks, index } = portable(queue.tracks, queue.index);
  if (index < 0) {
    if (play) toast('That track can’t play on this computer');
    publish(true);
    return;
  }
  void connectPlayer
    .load(tracks.map(toTrack), index, positionMsOf(device) / 1000, play, PHONE_SOURCE(device.name))
    .then(() => publish(true));
}

/** Resume the local paused track — picking this computer continues from here. */
function resumeLocalPlayback() {
  const player = usePlayer.getState();
  if (!player.nowPlaying) return;
  if (player.status === 'playing' || player.status === 'loading' || player.status === 'buffering') return;
  player.togglePlay();
  setTimeout(() => publish(true), 80);
}

/** Shows the phone's playback on this computer's player. */
function mirror(id: string) {
  const device = deviceOf(id);
  if (!device || useConnect.getState().remote !== id) return;
  const state = device.state;
  const queue = device.queue;
  const tracks = queue?.tracks.map(toTrack) ?? (state?.track ? [toTrack(state.track)] : []);
  const index = queue ? queue.index : tracks.length ? 0 : -1;
  const track = state?.track;
  connectPlayer.mirror({
    queue: tracks,
    index,
    nowPlaying: track
      ? {
          videoId: track.id,
          title: track.title,
          artist: track.artist ?? '',
          artworkUrl: track.thumbnail ?? null,
          durationSec: Math.round((state?.durationMs || track.durationMs || 0) / 1000),
          streamInfo: null,
          stream: null,
        }
      : null,
    status: !state ? 'paused' : state.buffering ? 'buffering' : state.playing ? 'playing' : 'paused',
    volume: state?.volume ?? 1,
    repeat: state?.repeat ?? 'off',
    shuffle: !!state?.shuffle,
    source: PHONE_SOURCE(device.name),
  });
}

/** The music back on this computer, at the phone's place (or the paused session after none). */
export function takeBack() {
  const snapshot = useConnect.getState().snapshot;
  if (!snapshot) return;
  const { activeId, remote } = useConnect.getState();
  if (activeId === snapshot.id) return;
  if (isRelay()) {
    void sendRelay({ t: 'select', targetId: snapshot.id });
    return;
  }
  if (remote) {
    releaseDevice(remote);
    leaveRemote(true, true);
    return;
  }
  // Active went back to none: this computer still holds the paused session.
  activeIdleSince = null;
  useConnect.setState({ activeId: snapshot.id });
  syncDevices();
  resumeLocalPlayback();
  publish(true);
}

/** A Control to the phone this computer is the remote of. */
export function control(action: Control['action'], extra: Omit<Control, 't' | 'action'> = {}) {
  const id = useConnect.getState().remote;
  if (id) void send(id, { t: 'control', action, ...extra });
}

function windowOf(tracks: Track[], index: number): { tracks: ConnectTrack[]; index: number } {
  const start = Math.max(0, index - QUEUE_BEHIND);
  const end = Math.min(tracks.length, index + QUEUE_AHEAD + 1);
  return { tracks: tracks.slice(start, end).map(fromTrack), index: index - start };
}

// ---- A phone sending its music here ------------------------------------------------------------

/** A phone started playing itself while no device is active. */
function activatePhone(from: string) {
  const { activeId, remote } = useConnect.getState();
  if (activeId === from) return;
  if (remote && remote !== from) releaseDevice(remote);
  servingFor = null;
  activeIdleSince = null;
  enterRemote(from);
  connectPlayer.pause();
}

function handlePhoneState(from: string, state: State) {
  patchDevice(from, (d) => ({ ...d, state, stateAt: Date.now() }));
  if (switchingTo || sleepingPeers.has(from)) return;
  const { activeId } = useConnect.getState();
  if (activeId === from) {
    if (state.playing) activeIdleSince = null;
    else if (activeIdleSince === null) activeIdleSince = Date.now();
    mirror(from);
    relayState(from, state);
    syncDevices();
    return;
  }
  // Only when no device is chosen does actually starting playback claim it.
  // Opening the app or publishing a restored paused track must not switch.
  if (activeId === null && state.playing && !isRecentlyReleased(from)) {
    activatePhone(from);
    const queue = deviceOf(from)?.queue;
    if (queue) relayQueue(from, queue);
    relayState(from, state);
    syncDevices();
  }
}

function handlePhoneQueue(from: string, queue: Queue) {
  patchDevice(from, (d) => ({ ...d, queue }));
  if (switchingTo || sleepingPeers.has(from)) return;
  onQueue(from, queue.tracks, queue.index);
  if (useConnect.getState().activeId === from) relayQueue(from, queue);
}

function onLoad(from: string, load: Load) {
  const { activeId, remote } = useConnect.getState();
  const snapshot = useConnect.getState().snapshot;
  if (remote) {
    // A remote phone picked music while another phone is the speaker.
    if (remote !== from) void send(remote, load);
    return;
  }
  if (!snapshot || activeId !== snapshot.id) return;
  const device = deviceOf(from);
  const { tracks, index } = portable(load.tracks, load.index);
  if (index < 0) {
    void send(from, { t: 'error', code: 'unplayable' });
    return;
  }
  servingFor = from;
  if (load.repeat) usePlayer.setState({ repeat: normalizeRepeat(load.repeat) });
  if (load.shuffle !== undefined) usePlayer.setState({ shuffle: load.shuffle });
  void connectPlayer
    .load(tracks.map(toTrack), index, load.positionMs / 1000, load.playing, PHONE_SOURCE(device?.name ?? 'your phone'))
    .then(() => publish(true));
  if (device) toast(`Playing here, from ${device.name}`);
}

function onControl(from: string, message: Control) {
  const relay = isRelay();
  const { activeId, remote } = useConnect.getState();
  const snapshot = useConnect.getState().snapshot;
  if (!relay) {
    if (remote) {
      // The controls of a phone that is not the speaker belong to the speaker.
      if (remote !== from) void send(remote, message);
      return;
    }
  } else if (remote) {
    return;
  }
  if (!snapshot || activeId !== snapshot.id) return;
  const player = usePlayer.getState();
  switch (message.action) {
    case 'play':
      if (player.status !== 'playing') player.togglePlay();
      break;
    case 'pause':
    case 'stop':
      connectPlayer.pause();
      break;
    case 'seek':
      if (message.positionMs !== undefined) connectPlayer.seekTo(message.positionMs / 1000);
      break;
    case 'next':
      player.next();
      break;
    case 'previous':
      player.previous();
      break;
    case 'jump': {
      const wanted = message.index !== undefined ? windowStart + message.index : -1;
      const at =
        player.queue[wanted]?.track.videoId === message.id ? wanted : player.queue.findIndex((e) => e.track.videoId === message.id);
      if (at >= 0) void connectPlayer.startAt(at);
      break;
    }
    case 'volume':
      if (message.volume !== undefined) player.setVolume(message.volume);
      break;
    case 'repeat':
      if (message.repeat) usePlayer.setState({ repeat: normalizeRepeat(message.repeat) });
      break;
    case 'shuffle':
      // The flag alone: the phone's new order arrives as its Queue.
      if (message.shuffle !== undefined) usePlayer.setState({ shuffle: message.shuffle });
      break;
  }
  // Soon after, so a seek lands on the other bar at once; the 250 ms check catches a slow one.
  setTimeout(() => publish(true), 80);
}

function onSelect(_from: string, targetId: string) {
  const snapshot = useConnect.getState().snapshot;
  if (!snapshot) return;
  if (targetId === snapshot.id) {
    takeBack();
    return;
  }
  const target = snapshot.devices.find((d) => d.id === targetId && d.paired && d.connected);
  if (!target) return;
  void transferTo(targetId);
}

/** The phone's queue changed while this computer plays it: what comes next follows. */
function onQueue(from: string, tracks: ConnectTrack[], index: number) {
  if (servingFor !== from || useConnect.getState().remote) return;
  const { queue, index: here } = usePlayer.getState();
  const playing = queue[here]?.track.videoId;
  if (!playing || tracks[index]?.id !== playing) return;
  const upcoming = tracks.slice(index + 1).filter((t) => isPortable(t.id));
  const device = deviceOf(from);
  connectPlayer.setUpcoming(upcoming.map(toTrack), PHONE_SOURCE(device?.name ?? 'your phone'));
}

// ---- Publishing this computer's playback ---------------------------------------------------

let lastSent: State | null = null;
let lastSentAt = 0;
let lastQueueKey = '';
let lastQueueRef: unknown = null;
let lastQueueIndex = -1;

function snapshotState(): State {
  const { nowPlaying, status, volume, muted, repeat, shuffle } = usePlayer.getState();
  const snapshot = useConnect.getState().snapshot;
  const relay = snapshot?.mode === 'relay';
  const activeId = useConnect.getState().activeId;
  const localActive = !!snapshot && (relay ? activeId === snapshot.id || activeId === null : activeId === snapshot.id);
  const head = getPlayhead();
  return {
    t: 'state',
    active: localActive && !!nowPlaying,
    playing: localActive && (status === 'playing' || status === 'loading' || status === 'buffering'),
    buffering: localActive && (status === 'loading' || status === 'buffering'),
    ended: false,
    track: nowPlaying
      ? {
          id: nowPlaying.videoId,
          title: nowPlaying.title,
          artist: nowPlaying.artist,
          thumbnail: nowPlaying.artworkUrl ?? undefined,
          durationMs: nowPlaying.durationSec > 0 ? nowPlaying.durationSec * 1000 : undefined,
        }
      : undefined,
    positionMs: Math.round((head?.sec ?? 0) * 1000),
    durationMs: nowPlaying?.durationSec ? nowPlaying.durationSec * 1000 : 0,
    volume: muted ? 0 : volume,
    repeat: repeat as Repeat,
    shuffle,
    rate: localActive ? (getAudio()?.playbackRate ?? 1) : 1,
    sourceId: snapshot?.id,
    sourceName: snapshot?.name,
    sourcePlatform: snapshot?.platform,
    sourceForm: snapshot?.form,
  };
}

/** How often the playhead is compared with what the phone was last told, and how far it may stray. */
const PUBLISH_TICK_MS = 250;
const DRIFT_MS = 250;

/** After fifteen quiet minutes the active device goes back to none. */
function checkActiveIdle() {
  const snapshot = useConnect.getState().snapshot;
  const { activeId, remote } = useConnect.getState();
  if (!snapshot || activeId === null) {
    activeIdleSince = null;
    return;
  }
  let playing = true;
  if (activeId === snapshot.id) {
    const { status } = usePlayer.getState();
    playing = status === 'playing' || status === 'loading' || status === 'buffering';
  } else if (remote === activeId) {
    playing = !!deviceOf(activeId)?.state?.playing;
  }
  if (playing) {
    activeIdleSince = null;
    return;
  }
  if (activeIdleSince === null) {
    activeIdleSince = Date.now();
    return;
  }
  if (Date.now() - activeIdleSince < ACTIVE_IDLE_MS) return;
  activeIdleSince = null;
  if (activeId === snapshot.id) {
    useConnect.setState({ activeId: null });
    syncDevices();
  } else if (remote === activeId) {
    leaveRemote(false, false);
  }
}

function publish(force = false) {
  if (switchingTo) return;
  const relay = isRelay();
  if (!relay) {
    checkActiveIdle();
    syncDevices();
  }
  const snapshot = useConnect.getState().snapshot;
  if (!relay && snapshot && useConnect.getState().activeId === null) {
    const { status, nowPlaying } = usePlayer.getState();
    if (nowPlaying && (status === 'playing' || status === 'loading' || status === 'buffering')) {
      activeIdleSince = null;
      useConnect.setState({ activeId: snapshot.id });
      syncDevices();
    }
  }
  if (useConnect.getState().remote) return;
  const peers = relay ? [] : livePeers();
  if (relay ? snapshot?.relay?.connected !== true : !peers.length) return;
  const now = Date.now();
  const state = snapshotState();
  if (relay) state.sentAt = now;
  const prev = lastSent;
  const expected = prev ? (prev.playing && !prev.buffering ? prev.positionMs + (now - lastSentAt) * (prev.rate ?? 1) : prev.positionMs) : 0;
  const same =
    prev &&
    JSON.stringify({ ...prev, positionMs: 0, sentAt: 0 }) === JSON.stringify({ ...state, positionMs: 0, sentAt: 0 }) &&
    Math.abs(expected - state.positionMs) <= DRIFT_MS &&
    now - lastSentAt < 15_000;
  if (force || !same) {
    lastSent = state;
    lastSentAt = now;
    if (relay) void sendRelay(state);
    else for (const peer of peers) void send(peer.id, state);
  }
  const { queue, index } = usePlayer.getState();
  if (index < 0) return;
  // Checked four times a second for the playhead; the queue only needs work when it moved.
  if (!force && queue === lastQueueRef && index === lastQueueIndex) return;
  lastQueueRef = queue;
  lastQueueIndex = index;
  const window = windowOf(
    queue.map((e) => e.track),
    index,
  );
  const key = window.tracks.map((t) => t.id).join(',') + `@${window.index}`;
  if (key !== lastQueueKey || force) {
    lastQueueKey = key;
    windowStart = Math.max(0, index - QUEUE_BEHIND);
    const sourceId = useConnect.getState().snapshot?.id;
    const message: Queue = { t: 'queue', tracks: window.tracks, index: window.index, sourceId };
    if (relay) void sendRelay(message);
    else for (const peer of peers) void send(peer.id, message);
  }
}

// ---- Addons across devices ------------------------------------------------------------------

/** What this computer offers a phone that asks: its addons, by URL. */
function localAddons(): ConnectAddon[] {
  return useAddons.getState().sources.map((s) => ({ url: s.baseUrl, name: addonName(s), kind: 'addon' }));
}

/** Installs a phone's addon here; the auth service gives this computer a token of its own. */
export async function installAddon(addon: ConnectAddon) {
  if (addon.kind === 'module') return toast(`${addon.name} only runs on the phone`);
  await ensureAddonsLoaded();
  const duplicate = duplicateOf(addon.url);
  if (duplicate) return toast(`${addonName(duplicate)} is already here`);
  try {
    const source = await identifyAddon(addon.url);
    addonsEditor.add(source);
    toast(`Added ${addonName(source)}`);
  } catch (error) {
    toast(`Couldn’t add ${addon.name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export const hasAddon = (url: string) => !!duplicateOf(url);

// ---- Start --------------------------------------------------------------------------------------

/** Devices already sent this session's Replay snapshot. */
const replaySentTo = new Set<string>();
let relayWasConnected = false;

function sendReplayToNewPeers(snapshot: ConnectSnapshot) {
  const connectedIds = new Set(snapshot.devices.filter((d) => d.connected).map((d) => d.id));
  for (const id of replaySentTo) if (!connectedIds.has(id)) replaySentTo.delete(id);
  for (const id of connectedIds) {
    if (replaySentTo.has(id)) continue;
    replaySentTo.add(id);
    void send(id, replaySyncMessage()).then((sent) => {
      if (!sent) replaySentTo.delete(id);
    });
  }
}

/** Applies the relay's active device to local mirroring without talking to peers directly. */
function reconcileRelayActive(selfId: string, activeId: string | null) {
  const { remote } = useConnect.getState();
  if (activeId === selfId) {
    if (remote) {
      useConnect.setState({ remote: null });
      if (localSettings) {
        connectPlayer.restoreSettings(localSettings);
        localSettings = null;
      }
    }
    return;
  }
  if (activeId) {
    if (!remote) {
      enterRemote(activeId);
    } else if (remote !== activeId) {
      useConnect.setState({ remote: activeId, activeId });
      mirror(activeId);
    } else {
      mirror(activeId);
    }
    return;
  }
  if (remote) leaveRemote(false, false);
}

function handleRelaySnapshot(snapshot: ConnectSnapshot) {
  const previous = useConnect.getState().snapshot;
  const wasRelay = previous?.mode === 'relay';
  const wasConnected = wasRelay && previous?.relay?.connected === true;
  if (snapshot.mode !== 'relay') {
    if (wasRelay) {
      if (useConnect.getState().remote) leaveRemote(false, false);
      useConnect.setState({ snapshot, activeId: null, remote: null });
    } else {
      useConnect.setState({ snapshot });
    }
    relayWasConnected = false;
    return;
  }
  const activeId = snapshot.activeId !== undefined ? snapshot.activeId : wasRelay ? useConnect.getState().activeId : null;
  useConnect.setState({ snapshot, activeId });
  const connectedNow = snapshot.relay?.connected === true;
  if (connectedNow) reconcileRelayActive(snapshot.id, activeId);
  if (connectedNow && !wasConnected) {
    relayWasConnected = true;
    void sendRelay({ t: 'presence', phase: 'foreground' });
    void sendRelay(replaySyncMessage());
    publish(true);
  } else if (!connectedNow && wasConnected) {
    relayWasConnected = false;
  }
}

function onRelayLoad(load: Load, from: string) {
  const snapshot = useConnect.getState().snapshot;
  if (!snapshot) return;
  if (useConnect.getState().remote) {
    useConnect.setState({ remote: null });
    if (localSettings) {
      connectPlayer.restoreSettings(localSettings);
      localSettings = null;
    }
  }
  servingFor = load.sourceId ?? from;
  const { tracks, index } = portable(load.tracks, load.index);
  if (index < 0) {
    void sendRelay({ t: 'error', code: 'unplayable' });
    return;
  }
  if (load.repeat) usePlayer.setState({ repeat: normalizeRepeat(load.repeat) });
  if (load.shuffle !== undefined) usePlayer.setState({ shuffle: load.shuffle });
  const sourceId = load.sourceId && load.sourceId !== snapshot.id ? load.sourceId : from !== 'server' ? from : null;
  const sourceName = load.sourceName ?? (sourceId ? deviceOf(sourceId)?.name : undefined) ?? 'another device';
  useConnect.setState({ activeId: snapshot.id, remote: null });
  void connectPlayer
    .load(tracks.map(toTrack), index, load.positionMs / 1000, load.playing, PHONE_SOURCE(sourceName))
    .then(() => publish(true));
  if (sourceId) toast(`Playing here, from ${sourceName}`);
}

function handleRelayMessage(from: string, message: SessionMessage) {
  const snapshot = useConnect.getState().snapshot;
  if (!snapshot) return;
  switch (message.t) {
    case 'devices': {
      const existing = new Map(snapshot.devices.map((device) => [device.id, device]));
      const devices: ConnectDevice[] = message.targets
        .filter((target) => target.id !== snapshot.id)
        .map((target) => {
          const old = existing.get(target.id);
          const state = target.state ?? old?.state ?? null;
          return {
            id: target.id,
            name: target.name,
            platform: target.platform,
            form: target.form,
            paired: true,
            connected: target.connected ?? old?.connected ?? false,
            state,
            stateAt: state?.sentAt ?? old?.stateAt ?? Date.now(),
            queue: old?.queue ?? null,
            addons: target.addons ?? old?.addons ?? null,
          };
        });
      const activeId = message.activeId ?? null;
      useConnect.setState({ snapshot: { ...snapshot, devices }, activeId });
      reconcileRelayActive(snapshot.id, activeId);
      return;
    }
    case 'state': {
      const sourceId = message.sourceId ?? from;
      if (!sourceId || sourceId === snapshot.id) return;
      patchDevice(sourceId, (device) => ({ ...device, state: message, stateAt: message.sentAt ?? Date.now() }));
      const current = useConnect.getState();
      if (current.activeId === sourceId) {
        if (current.remote !== sourceId) enterRemote(sourceId);
        else mirror(sourceId);
      }
      return;
    }
    case 'queue': {
      const sourceId = message.sourceId ?? from;
      if (!sourceId || sourceId === snapshot.id) return;
      patchDevice(sourceId, (device) => ({ ...device, queue: message }));
      if (useConnect.getState().remote === sourceId) mirror(sourceId);
      return;
    }
    case 'load':
      return onRelayLoad(message, from);
    case 'control':
      return onControl(from, message);
    case 'release': {
      if (useConnect.getState().remote) return;
      if (useConnect.getState().activeId === snapshot.id) {
        servingFor = null;
        connectPlayer.pause();
      }
      return;
    }
    case 'replaySync':
      receiveReplaySync(message.sourceId ?? from, message);
      return;
    case 'lyrics':
      lyricsWaiting.get(message.id)?.(message);
      return;
    case 'favorite':
      if (isPortable(message.id)) applyRemoteLike(message.id, message.liked);
      return;
    case 'addonsRequest':
      void ensureAddonsLoaded().then(() => sendRelay({ t: 'addons', addons: localAddons() }));
      return;
    case 'error':
      if (message.code === 'unplayable') toast('That track can’t play on this device.');
      else if (message.code === 'targetOffline') toast('That device is offline.');
      else if (message.code === 'unknownTarget') toast('That device is no longer available.');
      return;
    default:
      return;
  }
}

function onEvent(event: ConnectEvent) {
  if (event.kind === 'snapshot') {
    if (event.snapshot.mode === 'relay') {
      handleRelaySnapshot(event.snapshot);
      return;
    }
    for (const id of [...sleepingPeers]) {
      if (!event.snapshot.devices.some((d) => d.id === id && d.connected)) sleepingPeers.delete(id);
    }
    const remote = useConnect.getState().remote;
    // The phone this computer was the remote of left the network: the music
    // stays where it was, and this computer stops pretending to drive it.
    const stillThere = !remote || event.snapshot.devices.some((d) => d.id === remote && d.connected);
    if (!stillThere) leaveRemote(false, false);
    useConnect.setState({ snapshot: event.snapshot });
    if (servingFor && !event.snapshot.devices.some((d) => d.id === servingFor && d.connected)) servingFor = null;
    sendReplayToNewPeers(event.snapshot);
    if (switchingTo) return;
    const active = useConnect.getState().remote;
    if (active) {
      const device = deviceOf(active);
      if (device?.state) relayState(active, device.state);
      if (device?.queue) relayQueue(active, device.queue);
    } else {
      publish(true);
    }
    syncDevices();
    return;
  }
  const { from, message } = event;
  if (useConnect.getState().snapshot?.mode === 'relay') {
    handleRelayMessage(from, message);
    return;
  }
  // State and queue frames update the device in place, so the pill moves without waiting for a snapshot.
  if (message.t === 'state') return handlePhoneState(from, message);
  if (message.t === 'queue') return handlePhoneQueue(from, message);
  switch (message.t) {
    case 'sync':
      if (message.active) {
        sleepingPeers.delete(from);
        sendSnapshotTo(from);
      } else {
        sleepingPeers.add(from);
      }
      return;
    case 'load':
      return onLoad(from, message);
    case 'control':
      return onControl(from, message);
    case 'select':
      return onSelect(from, message.targetId);
    case 'release':
      if (servingFor === from) {
        servingFor = null;
        connectPlayer.pause();
      }
      return;
    case 'replaySync':
      receiveReplaySync(from, message);
      return;
    case 'lyrics':
      lyricsWaiting.get(message.id)?.(message);
      return;
    case 'favorite':
      if (isPortable(message.id)) applyRemoteLike(message.id, message.liked);
      return;
    case 'addonsRequest':
      void ensureAddonsLoaded().then(() => send(from, { t: 'addons', addons: localAddons() }));
      return;
    case 'error':
      if (message.code === 'unplayable' && useConnect.getState().remote === from) {
        useConnect.setState({ remote: null, activeId: null });
        if (localSettings) connectPlayer.restoreSettings(localSettings);
        localSettings = null;
        syncDevices();
        toast(`That track can’t play on ${deviceOf(from)?.name ?? 'the phone'}`);
      }
      return;
    default:
      return;
  }
}

/** Mounted once, in the desktop app only. */
// ---- Lyrics: the phone looks them up, this computer asks it ----------------------------

/** How long a lookup waits on the phone before asking the lyrics servers itself. */
const LYRICS_WAIT_MS = 12_000;
const lyricsWaiting = new Map<string, (answer: LyricsAnswer) => void>();

function fromWire(l: WireLyricLine): LyricLine {
  return {
    timeMs: l.timeMs,
    text: l.text,
    words: (l.words ?? []).map((w) => ({ startMs: w.startMs, endMs: w.endMs, text: w.text, syllables: w.syllables ?? [] })),
    // The phone leaves nulls out of what it sends.
    sungUntilMs: l.sungUntilMs ?? null,
    background: l.background ? fromWire(l.background) : null,
    alignment: l.alignment === 'end' ? 'end' : 'start',
  };
}

/** The phone to ask: the one being driven, else any connected one. */
function lyricsPeer(): string | null {
  const devices = connected();
  const remote = useConnect.getState().remote;
  return devices.find((d) => d.id === remote)?.id ?? devices[0]?.id ?? null;
}

function askPhoneForLyrics(track: LyricsTrack): Promise<LyricsResult | null | undefined> {
  const peer = lyricsPeer();
  if (!peer || !isPortable(track.videoId)) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const done = (value: LyricsResult | null | undefined) => {
      clearTimeout(timer);
      if (lyricsWaiting.get(track.videoId) === listener) lyricsWaiting.delete(track.videoId);
      resolve(value);
    };
    const listener = (answer: LyricsAnswer) => {
      if (!answer.found || !answer.lines?.length) return done(null);
      const source = (answer.source ?? 'phone') as LyricsSourceId;
      done(sharedResult(source, answer.label ?? 'Phone', answer.lines.map(fromWire)));
    };
    const timer = setTimeout(() => done(undefined), LYRICS_WAIT_MS);
    lyricsWaiting.set(track.videoId, listener);
    void send(peer, {
      t: 'lyricsRequest',
      id: track.videoId,
      title: track.title,
      artist: track.artist,
      durationMs: track.durationMs,
      album: track.album,
    }).then((sent) => {
      if (!sent) done(undefined);
    });
  });
}

export function startConnect(): () => void {
  const api = desktop?.connect;
  if (!api) return () => {};
  replaySentTo.clear();
  sleepingPeers.clear();
  switchingTo = null;
  relayWasConnected = false;
  void api.snapshot().then((snapshot) => {
    if (!snapshot) return;
    if (snapshot.mode === 'relay') {
      handleRelaySnapshot(snapshot);
      return;
    }
    const { status, nowPlaying } = usePlayer.getState();
    const playing = !!nowPlaying && (status === 'playing' || status === 'loading' || status === 'buffering');
    useConnect.setState({ snapshot, activeId: playing ? snapshot.id : null });
    sendReplayToNewPeers(snapshot);
    syncDevices();
    publish(true);
  });
  const off = api.onEvent(onEvent);
  // A star tapped here repaints the phone's at once.
  const offLike = onLocalLike((id, liked) => {
    if (!isPortable(id)) return;
    if (isRelay()) {
      void sendRelay({ t: 'favorite', id, liked });
      return;
    }
    for (const peer of livePeers()) void send(peer.id, { t: 'favorite', id, liked });
  });
  setPeerLyrics(askPhoneForLyrics);
  const timer = setInterval(() => publish(false), PUBLISH_TICK_MS);
  const unsubscribe = usePlayer.subscribe((s, before) => {
    // A track change (an automix or crossfade handing over included) goes out at once, playhead and all.
    if (s.nowPlaying?.videoId !== before.nowPlaying?.videoId || s.status !== before.status || s.queue !== before.queue) publish(false);
  });
  // Local listening changes (samples saved or a history removal) go out as a
  // fresh snapshot, coalesced so a burst produces one frame.
  let replayTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleReplaySync = () => {
    if (replayTimer) return;
    replayTimer = setTimeout(() => {
      replayTimer = null;
      const snapshot = replaySyncMessage();
      if (isRelay()) {
        if (useConnect.getState().snapshot?.relay?.connected) void sendRelay(snapshot);
        return;
      }
      for (const peer of livePeers()) void send(peer.id, snapshot);
    }, 1500);
  };
  const unsubscribeReplay = useLocalListeningRevision.subscribe((s, before) => {
    if (s.revision !== before.revision) scheduleReplaySync();
  });
  const phone = () => deviceOf(useConnect.getState().remote);
  setRemoteHooks({
    active: () => useConnect.getState().remote !== null,
    playTracks(tracks, startIndex) {
      const remote = useConnect.getState().remote;
      if (!remote) return false;
      const { tracks: sent, index } = windowOf(tracks, startIndex);
      void send(remote, { t: 'load', tracks: sent, index, positionMs: 0, playing: true, repeat: usePlayer.getState().repeat });
      return true;
    },
    togglePlay() {
      const playing = !!phone()?.state?.playing;
      control(playing ? 'pause' : 'play');
      // Shown at once; the phone's next report confirms it.
      usePlayer.setState({ status: playing ? 'paused' : 'playing' });
    },
    next: () => control('next'),
    previous: () => control('previous'),
    seek: (seconds) => control('seek', { positionMs: Math.round(seconds * 1000) }),
    jumpTo(index) {
      const track = usePlayer.getState().queue[index]?.track;
      if (track) control('jump', { id: track.videoId, index });
    },
    setVolume(volume) {
      usePlayer.setState({ volume, muted: false });
      control('volume', { volume });
    },
    cycleRepeat() {
      const repeat = normalizeRepeat(usePlayer.getState().repeat) === 'one' ? 'all' : 'one';
      usePlayer.setState({ repeat });
      control('repeat', { repeat });
    },
    shuffleForPhone(on) {
      if (!servingFor || !deviceOf(servingFor)?.connected) return false;
      void send(servingFor, { t: 'control', action: 'shuffle', shuffle: on });
      return true;
    },
    toggleShuffle() {
      const shuffle = !usePlayer.getState().shuffle;
      usePlayer.setState({ shuffle });
      control('shuffle', { shuffle });
    },
    playhead() {
      const device = phone();
      if (!device?.state) return null;
      return { sec: positionMsOf(device) / 1000, paused: !device.state.playing || !!device.state.buffering };
    },
  });
  trackLog.d('connect: started');
  return () => {
    off();
    offLike();
    setPeerLyrics(null);
    clearInterval(timer);
    unsubscribe();
    unsubscribeReplay();
    if (replayTimer) clearTimeout(replayTimer);
    replaySentTo.clear();
    setRemoteHooks(null);
  };
}

export const setConnect = (change: { enabled?: boolean; name?: string | null; form?: 'laptop' | 'desktop' }) =>
  desktop?.connect?.set(change).then((snapshot) => {
    if (snapshot) {
      if (snapshot.mode === 'relay') {
        handleRelaySnapshot(snapshot);
      } else {
        useConnect.setState({ snapshot });
        syncDevices();
      }
    }
    return snapshot;
  });
export const setRelay = (change: { enabled?: boolean; url?: string | null; invite?: string }) =>
  desktop?.connect?.setRelay(change).then((snapshot) => {
    if (snapshot) {
      if (snapshot.mode === 'relay') handleRelaySnapshot(snapshot);
      else {
        useConnect.setState({ snapshot });
        syncDevices();
      }
    }
    return snapshot;
  });
export const pairWith = (id: string) => desktop?.connect?.pair(id);
export const cancelPairing = () => desktop?.connect?.cancelPairing();
export const forgetDevice = (id: string) => desktop?.connect?.forget(id);
export const rescan = () => desktop?.connect?.rescan();
