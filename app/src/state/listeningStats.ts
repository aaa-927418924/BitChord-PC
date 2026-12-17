import { create } from 'zustand';
import {
  addListeningSample,
  emptyListeningData,
  pruneListeningData,
  removeTrackFromListening,
  type ListeningData,
} from '@/lib/replay';
import { isOnline, watchConnectivity } from '@/lib/connectivity';
import { getAudio, usePlayer } from '@/state/player';

export const LISTENING_STATS_KEY = 'bitchord:listening-stats';
const SAVE_EVERY_MS = 3000;
const TICK_MS = 1000;

let data: ListeningData | null = null;
let lastTickAt = 0;
let lastSaveAt = 0;
let dirty = false;
let session: { id: string; playedSec: number; counted: boolean; thresholdSec: number } | null = null;
/** A track removed from Replay while it is still playing is not recorded again until playback moves on. */
let ignoredTrackId: string | null = null;

/** Bumped whenever Replay inputs change (local writes or a peer's sync), so an open Replay page refreshes. */
export const useListeningRevision = create<{ revision: number }>()(() => ({ revision: 0 }));
/** Bumped only when this device's own listening data changes, so Connect sends a fresh snapshot. */
export const useLocalListeningRevision = create<{ revision: number }>()(() => ({ revision: 0 }));

export function loadListeningData(): ListeningData {
  if (data) return data;
  try {
    const parsed = JSON.parse(localStorage.getItem(LISTENING_STATS_KEY) ?? 'null') as Partial<ListeningData> | null;
    if (parsed && parsed.version === 1 && parsed.months && typeof parsed.months === 'object' && !Array.isArray(parsed.months)) {
      data = parsed as ListeningData;
      return data;
    }
  } catch {
    // Corrupt or unavailable storage starts fresh.
  }
  data = emptyListeningData();
  return data;
}

export function saveListeningData(force = false): void {
  if (!data || !dirty) return;
  const now = Date.now();
  if (!force && now - lastSaveAt < SAVE_EVERY_MS) return;
  while (true) {
    try {
      localStorage.setItem(LISTENING_STATS_KEY, JSON.stringify(data));
      dirty = false;
      lastSaveAt = now;
      useListeningRevision.setState((s) => ({ revision: s.revision + 1 }));
      useLocalListeningRevision.setState((s) => ({ revision: s.revision + 1 }));
      return;
    } catch {
      // Full storage: drop the oldest month and try again; never keep throwing.
      const months = Object.keys(data.months).sort();
      if (!months.length) return;
      delete data.months[months[0]!];
    }
  }
}

function tick(): void {
  const nowMs = Date.now();
  if (!isOnline()) {
    // Offline playback is never counted; coming back online starts fresh.
    session = null;
    lastTickAt = 0;
    return;
  }
  const deltaMs = lastTickAt ? Math.min(Math.max(nowMs - lastTickAt, 0), 4000) : 0;
  lastTickAt = nowMs;

  const player = usePlayer.getState();
  const nowPlaying = player.nowPlaying;
  const id = nowPlaying?.videoId ?? null;
  if (!id) {
    session = null;
    ignoredTrackId = null;
    return;
  }
  if (ignoredTrackId) {
    if (id === ignoredTrackId) {
      session = null;
      return;
    }
    ignoredTrackId = null;
  }
  if (!session || session.id !== id) {
    const duration = nowPlaying?.durationSec ?? 0;
    const thresholdSec = duration > 0 ? Math.min(Math.max(duration / 2, 30), 240) : 30;
    session = { id, playedSec: 0, counted: false, thresholdSec };
  }
  const audio = getAudio();
  const playing = player.status === 'playing' && (player.mixing || (audio !== null && !audio.paused));
  if (!playing || deltaMs <= 0) return;

  session.playedSec += deltaMs / 1000;
  let counts = false;
  if (!session.counted && session.playedSec >= session.thresholdSec) {
    session.counted = true;
    counts = true;
  }
  const entry = player.queue[player.index]?.track;
  const meta = {
    title: nowPlaying?.title || entry?.title || '',
    artist: nowPlaying?.artist || entry?.artists.map((a) => a.name).join(', ') || '',
    album: entry?.album?.name ?? null,
    albumId: entry?.album?.id ?? null,
    artistId: entry?.artists[0]?.id ?? null,
    art: nowPlaying?.artworkUrl ?? entry?.thumbnail ?? null,
  };
  const store = loadListeningData();
  addListeningSample(store, id, meta, deltaMs, counts, new Date(nowMs));
  pruneListeningData(store);
  dirty = true;
  saveListeningData(false);
}

/** Marks the in-memory local data dirty after a mutation and writes it out now. */
export function commitListeningData(): void {
  if (!data) return;
  dirty = true;
  saveListeningData(true);
}

/**
 * Deletes a track from this device's Replay and records a tombstone so the
 * same play disappears from connected devices' Replay too.
 */
export function removeTrackFromReplay(trackId: string): void {
  if (!trackId) return;
  const store = loadListeningData();
  const changed = removeTrackFromListening(store, trackId);
  if (session?.id === trackId) {
    session = null;
    ignoredTrackId = trackId;
  }
  if (!changed) return;
  dirty = true;
  saveListeningData(true);
}

/** Samples listening time once a second while this page runs (mounted from AppShell). */
export function startListeningStats(): () => void {
  loadListeningData();
  lastTickAt = 0;
  session = null;
  const stopConnectivity = watchConnectivity((online) => {
    session = null;
    lastTickAt = 0;
    if (!online) saveListeningData(true);
  });
  const timer = setInterval(tick, TICK_MS);
  const flush = () => saveListeningData(true);
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') flush();
  };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    clearInterval(timer);
    stopConnectivity();
    window.removeEventListener('pagehide', flush);
    document.removeEventListener('visibilitychange', onVisibility);
    flush();
  };
}

/** Test helper: forget the in-memory cache and sampling session. */
export function resetListeningStatsForTests(): void {
  data = null;
  lastTickAt = 0;
  lastSaveAt = 0;
  dirty = false;
  session = null;
  ignoredTrackId = null;
  useListeningRevision.setState({ revision: 0 });
  useLocalListeningRevision.setState({ revision: 0 });
}
