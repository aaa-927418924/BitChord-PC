import type { ReplaySync } from '@bitchord/shared/connect';
import {
  applyTombstones,
  combineListeningData,
  type DayBucket,
  type ListeningData,
  type MonthBucket,
  type StoredTrack,
} from '@/lib/replay';
import {
  commitListeningData,
  loadListeningData,
  useListeningRevision,
} from '@/state/listeningStats';

/**
 * Replay sharing over BitChord Connect.
 *
 * Each device keeps its own listening bucket locally and sends it to the
 * peers it is connected to. A received snapshot is stored under that peer's
 * id and replaced wholesale on the next one; the Replay page reads
 * [combinedListeningData] (local + every peer's snapshot), so reconnects,
 * restarts and repeated frames never double-count a play. Deletions travel as
 * tombstones and are applied to the local bucket as well, so this device's
 * next snapshot cannot bring a removed track back.
 */

export const REMOTE_REPLAY_KEY = 'bitchord:listening-stats-remote';

let remotesCache: Record<string, ListeningData> | null = null;

function isValidMonths(value: unknown): value is Record<string, MonthBucket> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function loadRemoteReplay(): Record<string, ListeningData> {
  if (remotesCache) return remotesCache;
  try {
    const parsed = JSON.parse(localStorage.getItem(REMOTE_REPLAY_KEY) ?? 'null') as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      remotesCache = {};
      return remotesCache;
    }
    const out: Record<string, ListeningData> = {};
    for (const [deviceId, raw] of Object.entries(parsed)) {
      if (!raw || typeof raw !== 'object') continue;
      const candidate = raw as Partial<ListeningData>;
      if (candidate.version !== 1 || !isValidMonths(candidate.months)) continue;
      out[deviceId] = {
        version: 1,
        months: candidate.months,
        deleted: candidate.deleted && typeof candidate.deleted === 'object' ? candidate.deleted : {},
      };
    }
    remotesCache = out;
    return out;
  } catch {
    remotesCache = {};
    return remotesCache;
  }
}

function saveRemoteReplay(remotes: Record<string, ListeningData>): void {
  remotesCache = remotes;
  try {
    localStorage.setItem(REMOTE_REPLAY_KEY, JSON.stringify(remotes));
  } catch {
    // Storage full: the in-memory merge still works for this session.
  }
}

/** The ReplaySync wire months (array) → the local store's month map. */
function fromMessage(message: ReplaySync): ListeningData {
  const months: Record<string, MonthBucket> = {};
  for (const rawMonth of Array.isArray(message.months) ? message.months : []) {
    if (!rawMonth || typeof rawMonth.month !== 'string' || !rawMonth.month) continue;
    const tracks: Record<string, StoredTrack> = {};
    for (const [id, rawTrack] of Object.entries(rawMonth.tracks ?? {})) {
      if (!rawTrack || typeof rawTrack !== 'object') continue;
      if (!Number.isFinite(rawTrack.ms) || rawTrack.ms < 0) continue;
      tracks[id] = {
        id,
        title: typeof rawTrack.title === 'string' ? rawTrack.title : '',
        artist: typeof rawTrack.artist === 'string' ? rawTrack.artist : '',
        album: rawTrack.album ?? null,
        albumId: rawTrack.albumId ?? null,
        artistId: rawTrack.artistId ?? null,
        art: rawTrack.art ?? null,
        ms: rawTrack.ms,
        plays: Number.isFinite(rawTrack.plays) ? rawTrack.plays : 0,
        last: Number.isFinite(rawTrack.last) ? rawTrack.last : null,
      };
    }
    const days: Record<string, DayBucket> = {};
    for (const [dayKey, rawDay] of Object.entries(rawMonth.days ?? {})) {
      if (!rawDay || typeof rawDay !== 'object') continue;
      const hours = Array.from({ length: 24 }, (_, hour) => {
        const value = rawDay.hours?.[hour];
        return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
      });
      const dayTracks: DayBucket['tracks'] = {};
      for (const [id, listened] of Object.entries(rawDay.tracks ?? {})) {
        if (!listened || !Number.isFinite(listened.ms) || listened.ms <= 0) continue;
        dayTracks[id] = {
          ms: listened.ms,
          plays: Number.isFinite(listened.plays) && listened.plays > 0 ? listened.plays : 0,
        };
      }
      days[dayKey] = { hours, tracks: dayTracks };
    }
    months[rawMonth.month] = { month: rawMonth.month, tracks, days };
  }
  const deleted: Record<string, number> = {};
  for (const [id, time] of Object.entries(message.deleted ?? {})) {
    if (Number.isFinite(time) && time > 0) deleted[id] = time;
  }
  return { version: 1, months, deleted };
}

/** This device's own listening data as a wire snapshot. */
export function replaySyncMessage(): ReplaySync {
  const local = loadListeningData();
  return {
    t: 'replaySync',
    months: Object.values(local.months),
    deleted: { ...(local.deleted ?? {}) },
  };
}

/** A peer's snapshot arrived: replace its contribution and apply its removals. */
export function receiveReplaySync(from: string, message: ReplaySync): void {
  if (!from) return;
  const incoming = fromMessage(message);
  const remotes = loadRemoteReplay();
  remotes[from] = incoming;
  saveRemoteReplay(remotes);

  const local = loadListeningData();
  const localChanged = applyTombstones(local, incoming.deleted);
  if (localChanged) {
    commitListeningData();
  } else {
    useListeningRevision.setState((s) => ({ revision: s.revision + 1 }));
  }
}

/** Local listening data merged with every connected device's snapshot. */
export function combinedListeningData(): ListeningData {
  const remotes = loadRemoteReplay();
  return combineListeningData(loadListeningData(), Object.values(remotes));
}

export function resetReplaySyncForTests(): void {
  remotesCache = null;
}
