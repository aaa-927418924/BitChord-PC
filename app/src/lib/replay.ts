/**
 * Replay listening statistics: local, on-device aggregates of what was played,
 * modelled on the Apple app's ListeningStore/Replay. Days keep their own track
 * and hour totals so This Week and This Month can be sliced out of a month
 * bucket; Replay itself only reads the summary below.
 */

export type ReplayPeriod = 'thisWeek' | 'thisMonth' | 'thisYear' | 'allTime';

export const REPLAY_PERIODS: readonly { value: ReplayPeriod; label: string; chip: string }[] = [
  { value: 'thisWeek', label: 'This Week', chip: 'This Week' },
  { value: 'thisMonth', label: 'This Month', chip: 'This Month' },
  { value: 'thisYear', label: 'This Year', chip: 'This Year' },
  { value: 'allTime', label: 'All Time', chip: 'All Time' },
];

export interface ListeningTrackMeta {
  title: string;
  artist: string;
  album?: string | null;
  albumId?: string | null;
  artistId?: string | null;
  art?: string | null;
}

export interface StoredTrack extends ListeningTrackMeta {
  id: string;
  ms: number;
  plays: number;
  last?: number | null;
}

export interface DayBucket {
  hours: number[];
  tracks: Record<string, { ms: number; plays: number }>;
}

export interface MonthBucket {
  month: string;
  tracks: Record<string, StoredTrack>;
  days: Record<string, DayBucket>;
}

export interface ListeningData {
  version: 1;
  months: Record<string, MonthBucket>;
  /** Tracks removed from history, videoId -> time removed (ms). */
  deleted?: Record<string, number>;
}

export interface ReplaySong {
  id: string;
  title: string;
  artist: string;
  album: string | null;
  albumId: string | null;
  artistId: string | null;
  art: string | null;
  ms: number;
  plays: number;
}

export interface ReplayRanked {
  id: string;
  name: string;
  sub: string | null;
  art: string | null;
  browseId: string | null;
  ms: number;
  plays: number;
}

export interface ReplaySummary {
  period: ReplayPeriod;
  label: string;
  minutes: number;
  totalMs: number;
  totalPlays: number;
  distinctSongs: number;
  distinctArtists: number;
  distinctAlbums: number;
  songs: ReplaySong[];
  artists: ReplayRanked[];
  albums: ReplayRanked[];
  hourOfDay: number[];
  busiestDay: string | null;
  busiestDayMs: number;
  since: string | null;
}

const MAX_MONTHS = 24;

export const emptyListeningData = (): ListeningData => ({ version: 1, months: {}, deleted: {} });

const pad2 = (n: number) => String(n).padStart(2, '0');

export function monthKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;
}

export function dayKey(date: Date): string {
  return `${monthKey(date)}-${pad2(date.getDate())}`;
}

export function primaryArtistName(artist: string): string {
  const trimmed = artist.trim();
  if (!trimmed) return '';
  const lead = trimmed.split(/\s*(?:,|&|;|\bfeat\.?\b|\bft\.?\b|\bwith\b|\bx\b)\s*/i)[0]?.trim();
  return lead || trimmed;
}

function ensureDay(month: MonthBucket, key: string): DayBucket {
  return (month.days[key] ??= { hours: Array.from({ length: 24 }, () => 0), tracks: {} });
}

/**
 * Adds listened time to [data] for [meta] at [at]. Mutates [data] in place and
 * returns it. A qualifying play increments the play count once (the caller
 * decides when the track passed its threshold).
 */
export function addListeningSample(
  data: ListeningData,
  trackId: string,
  meta: ListeningTrackMeta,
  deltaMs: number,
  countsAsPlay: boolean,
  at: Date = new Date(),
): ListeningData {
  if (!Number.isFinite(deltaMs) || deltaMs <= 0) return data;
  const month = monthKey(at);
  const day = dayKey(at);
  const bucket = (data.months[month] ??= { month, tracks: {}, days: {} });
  const existing = bucket.tracks[trackId];
  // Playing the track again after it was removed from history makes it a new
  // entry, so a stale tombstone must not keep hiding it.
  if (data.deleted) delete data.deleted[trackId];
  const plays = (countsAsPlay ? 1 : 0) + (existing?.plays ?? 0);
  bucket.tracks[trackId] = {
    ...(existing ?? { id: trackId, ms: 0, plays: 0 }),
    ...meta,
    id: trackId,
    ms: (existing?.ms ?? 0) + deltaMs,
    plays,
    last: at.getTime(),
  };
  const dayBucket = ensureDay(bucket, day);
  const dayTrack = (dayBucket.tracks[trackId] ??= { ms: 0, plays: 0 });
  dayTrack.ms += deltaMs;
  if (countsAsPlay) dayTrack.plays += 1;
  const hour = at.getHours();
  dayBucket.hours[hour] = (dayBucket.hours[hour] ?? 0) + deltaMs;
  return data;
}

/**
 * Removes every trace of [trackId] from listening data — all months, days and
 * hourly totals tracked per track — and records a tombstone so a peer's copy
 * of the same play is hidden too. Returns whether anything changed.
 */
export function removeTrackFromListening(data: ListeningData, trackId: string, at: number = Date.now()): boolean {
  let changed = false;
  for (const month of Object.values(data.months)) {
    if (month.tracks[trackId]) {
      delete month.tracks[trackId];
      changed = true;
    }
    for (const day of Object.values(month.days)) {
      if (day.tracks[trackId]) {
        delete day.tracks[trackId];
        changed = true;
      }
    }
  }
  data.deleted ??= {};
  const previous = data.deleted[trackId] ?? 0;
  if (at > previous) {
    data.deleted[trackId] = at;
    changed = true;
  }
  return changed;
}

/**
 * Applies tombstones received from another device. A local play newer than the
 * tombstone is kept (the track was listened to again after the removal);
 * otherwise its local rows are deleted so this device's snapshot can't bring
 * it back. Returns whether local data changed.
 */
export function applyTombstones(data: ListeningData, tombstones: Record<string, number> | null | undefined): boolean {
  if (!tombstones) return false;
  let changed = false;
  data.deleted ??= {};
  for (const [trackId, rawTime] of Object.entries(tombstones)) {
    if (!Number.isFinite(rawTime) || rawTime <= 0) continue;
    let newestLocal = 0;
    for (const month of Object.values(data.months)) {
      const track = month.tracks[trackId];
      if (track && (track.last ?? 0) > newestLocal) newestLocal = track.last ?? 0;
    }
    if (newestLocal > rawTime) continue;
    const removed = removeTrackFromListening(data, trackId, rawTime);
    if (removed) changed = true;
  }
  return changed;
}

function newerMeta(into: StoredTrack, from: StoredTrack): void {
  if (!into.title && from.title) into.title = from.title;
  if (!into.artist && from.artist) into.artist = from.artist;
  if (!into.album && from.album) into.album = from.album;
  if (!into.albumId && from.albumId) into.albumId = from.albumId;
  if (!into.artistId && from.artistId) into.artistId = from.artistId;
  if (!into.art && from.art) into.art = from.art;
  if (from.last && (!into.last || from.last > into.last)) into.last = from.last;
}

/**
 * Merges this device's listening data with snapshots received from connected
 * devices. Each source contributes independently; a track removed from history
 * (any device's tombstone) is hidden unless a newer play exists. The result is
 * a normal [ListeningData] for [summarizeListening].
 */
export function combineListeningData(local: ListeningData, remotes: readonly ListeningData[]): ListeningData {
  const sources = [local, ...remotes];
  const tombstones: Record<string, number> = {};
  for (const source of sources) {
    for (const [trackId, time] of Object.entries(source.deleted ?? {})) {
      if (Number.isFinite(time) && time > (tombstones[trackId] ?? 0)) tombstones[trackId] = time;
    }
  }
  const out = emptyListeningData();
  for (const source of sources) {
    for (const [monthKey, month] of Object.entries(source.months)) {
      for (const [dayKey, day] of Object.entries(month.days)) {
        let allowedDay = false;
        let targetDay: DayBucket | null = null;
        for (const [trackId, listened] of Object.entries(day.tracks)) {
          const meta = month.tracks[trackId];
          if (!meta || !Number.isFinite(listened.ms) || listened.ms <= 0) continue;
          const removedAt = tombstones[trackId];
          if (removedAt != null && (meta.last ?? 0) <= removedAt) continue;
          allowedDay = true;
          const targetMonth = (out.months[monthKey] ??= { month: monthKey, tracks: {}, days: {} });
          const existingTrack = targetMonth.tracks[trackId];
          if (existingTrack) {
            existingTrack.ms += listened.ms;
            existingTrack.plays += listened.plays;
            newerMeta(existingTrack, meta);
          } else {
            targetMonth.tracks[trackId] = {
              ...meta,
              id: trackId,
              ms: listened.ms,
              plays: listened.plays,
            };
          }
          targetDay ??= (targetMonth.days[dayKey] ??= { hours: Array.from({ length: 24 }, () => 0), tracks: {} });
          const existingDay = targetDay.tracks[trackId];
          if (existingDay) {
            existingDay.ms += listened.ms;
            existingDay.plays += listened.plays;
          } else {
            targetDay.tracks[trackId] = { ms: listened.ms, plays: listened.plays };
          }
        }
        if (!allowedDay || !targetDay) continue;
        for (let hour = 0; hour < 24; hour++) {
          targetDay.hours[hour] = (targetDay.hours[hour] ?? 0) + (day.hours[hour] ?? 0);
        }
      }
    }
  }
  return out;
}

/** Keeps the newest [MAX_MONTHS] months so the local store stays small. */
export function pruneListeningData(data: ListeningData): ListeningData {
  const months = Object.keys(data.months).sort();
  while (months.length > MAX_MONTHS) {
    const oldest = months.shift();
    if (oldest) delete data.months[oldest];
  }
  return data;
}

/** Monday 00:00 of the week containing [now], matching the Apple app's week view. */
export function weekStart(now: Date): Date {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = start.getDay(); // 0 = Sunday
  const daysSinceMonday = day === 0 ? 6 : day - 1;
  start.setDate(start.getDate() - daysSinceMonday);
  return start;
}

export function periodLabel(period: ReplayPeriod, now: Date = new Date()): string {
  switch (period) {
    case 'thisWeek': {
      const start = weekStart(now);
      const fmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
      return `${fmt.format(start)} – ${fmt.format(now)}`;
    }
    case 'thisMonth':
      return new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(now);
    case 'thisYear':
      return String(now.getFullYear());
    case 'allTime':
      return 'All Time';
  }
}

function inPeriod(key: string, period: ReplayPeriod, startKey: string, endKey: string, thisMonth: string, thisYear: string): boolean {
  switch (period) {
    case 'thisWeek':
      return key >= startKey && key <= endKey;
    case 'thisMonth':
      return key.startsWith(`${thisMonth}-`);
    case 'thisYear':
      return key.startsWith(`${thisYear}-`);
    case 'allTime':
      return true;
  }
}

export function formatListening(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} hr ${minutes % 60} min`;
  const hours = Math.floor(minutes / 60);
  return `${Math.floor(hours / 24)} d ${hours % 24} hr`;
}

export function formatMinutes(minutes: number): string {
  return new Intl.NumberFormat('en-US').format(minutes);
}

export function formatPeakHour(hour: number): string {
  switch (hour) {
    case 0:
      return 'midnight';
    case 12:
      return 'midday';
    case 1:
    case 2:
    case 3:
    case 4:
    case 5:
    case 6:
    case 7:
    case 8:
    case 9:
    case 10:
    case 11:
      return `${hour} AM`;
    default:
      return `${hour - 12} PM`;
  }
}

export function peakHourIndex(hours: readonly number[]): number | null {
  let best = -1;
  let value = 0;
  hours.forEach((ms, index) => {
    if (ms > value) {
      value = ms;
      best = index;
    }
  });
  return best >= 0 ? best % 24 : null;
}

export function formatDay(key: string): string {
  const parts = key.split('-');
  if (parts.length < 3) return key;
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (!Number.isInteger(month) || !Number.isInteger(day)) return key;
  const date = new Date(2000, month - 1, day);
  if (Number.isNaN(date.getTime())) return key;
  return new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'long' }).format(date);
}

/**
 * Summarises the listening data for [period]. Songs/artists/albums are ranked
 * by listened milliseconds (top 10 each), matching the Apple app's Replay.
 */
export function summarizeListening(data: ListeningData, period: ReplayPeriod, now: Date = new Date()): ReplaySummary {
  const start = weekStart(now);
  const startKey = dayKey(start);
  const endKey = dayKey(now);
  const thisMonth = monthKey(now);
  const thisYear = String(now.getFullYear());

  const songs = new Map<string, ReplaySong>();
  const hours = Array.from({ length: 24 }, () => 0);
  const dayTotals = new Map<string, number>();
  const monthKeys = Object.keys(data.months).sort();
  let earliest: string | null = null;

  for (const monthName of monthKeys) {
    const month = data.months[monthName];
    if (!month) continue;
    for (const [day, dayBucket] of Object.entries(month.days)) {
      if (!inPeriod(day, period, startKey, endKey, thisMonth, thisYear)) continue;
      if (!earliest || monthName < earliest) earliest = monthName;
      let dayMs = 0;
      for (const [trackId, listened] of Object.entries(dayBucket.tracks)) {
        if (!Number.isFinite(listened.ms) || listened.ms <= 0) continue;
        dayMs += listened.ms;
        const meta = month.tracks[trackId];
        if (!meta) continue;
        const prior = songs.get(trackId);
        if (prior) {
          prior.ms += listened.ms;
          prior.plays += listened.plays;
          if (!prior.art && meta.art) prior.art = meta.art;
          if (!prior.album && meta.album) prior.album = meta.album;
          if (!prior.albumId && meta.albumId) prior.albumId = meta.albumId;
          if (!prior.artistId && meta.artistId) prior.artistId = meta.artistId;
        } else {
          songs.set(trackId, {
            id: trackId,
            title: meta.title,
            artist: meta.artist,
            album: meta.album ?? null,
            albumId: meta.albumId ?? null,
            artistId: meta.artistId ?? null,
            art: meta.art ?? null,
            ms: listened.ms,
            plays: listened.plays,
          });
        }
      }
      if (dayMs > 0) dayTotals.set(day, (dayTotals.get(day) ?? 0) + dayMs);
      for (let h = 0; h < 24; h++) hours[h] = (hours[h] ?? 0) + (dayBucket.hours[h] ?? 0);
    }
  }

  const rankedSongs = [...songs.values()].sort((a, b) => b.ms - a.ms || b.plays - a.plays || a.title.localeCompare(b.title));
  let totalMs = 0;
  let totalPlays = 0;
  const artists = new Map<string, ReplayRanked>();
  const albums = new Map<string, ReplayRanked>();

  for (const song of rankedSongs) {
    totalMs += song.ms;
    totalPlays += song.plays;
    const lead = primaryArtistName(song.artist) || 'Unknown Artist';
    const artistKey = lead.toLowerCase();
    const artistRow = artists.get(artistKey);
    if (artistRow) {
      artistRow.ms += song.ms;
      artistRow.plays += song.plays;
      if (!artistRow.art && song.art) artistRow.art = song.art;
      if (!artistRow.browseId && song.artistId) artistRow.browseId = song.artistId;
    } else {
      artists.set(artistKey, {
        id: artistKey,
        name: lead,
        sub: song.artist || null,
        art: song.art,
        browseId: song.artistId,
        ms: song.ms,
        plays: song.plays,
      });
    }
    const albumName = song.album?.trim();
    if (albumName) {
      const albumKey = `${albumName.toLowerCase()}::${(song.artist || '').toLowerCase()}`;
      const albumRow = albums.get(albumKey);
      if (albumRow) {
        albumRow.ms += song.ms;
        albumRow.plays += song.plays;
        if (!albumRow.art && song.art) albumRow.art = song.art;
        if (!albumRow.browseId && song.albumId) albumRow.browseId = song.albumId;
      } else {
        albums.set(albumKey, {
          id: albumKey,
          name: albumName,
          sub: song.artist || null,
          art: song.art,
          browseId: song.albumId,
          ms: song.ms,
          plays: song.plays,
        });
      }
    }
  }

  let busiestDay: string | null = null;
  let busiestDayMs = 0;
  for (const [day, ms] of dayTotals) {
    if (ms > busiestDayMs) {
      busiestDayMs = ms;
      busiestDay = day;
    }
  }

  const artistsList = [...artists.values()].sort((a, b) => b.ms - a.ms || b.plays - a.plays).slice(0, 10);
  const albumsList = [...albums.values()].sort((a, b) => b.ms - a.ms || b.plays - a.plays).slice(0, 10);

  return {
    period,
    label: periodLabel(period, now),
    minutes: Math.floor(totalMs / 60_000),
    totalMs,
    totalPlays,
    distinctSongs: rankedSongs.length,
    distinctArtists: artists.size,
    distinctAlbums: albums.size,
    songs: rankedSongs.slice(0, 10),
    artists: artistsList,
    albums: albumsList,
    hourOfDay: hours,
    busiestDay,
    busiestDayMs,
    since: earliest,
  };
}
