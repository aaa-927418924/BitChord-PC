import { describe, expect, it } from 'vitest';
import {
  addListeningSample,
  applyTombstones,
  combineListeningData,
  emptyListeningData,
  formatPeakHour,
  peakHourIndex,
  primaryArtistName,
  pruneListeningData,
  removeTrackFromListening,
  summarizeListening,
  weekStart,
} from './replay';

const meta = (title: string, artist: string, album: string | null = null) => ({
  title,
  artist,
  album,
  albumId: album ? `MPREb_${album}` : null,
  artistId: `UC_${artist}`,
  art: `https://img/${title}`,
});

describe('Replay listening statistics', () => {
  it('aggregates listening time, plays, hours and ranking for a period', () => {
    const data = emptyListeningData();
    const jan = new Date(2026, 0, 10, 21, 0, 0);
    addListeningSample(data, 'v1', meta('Loud Song', 'The Weeknd', 'After Hours'), 180_000, true, jan);
    addListeningSample(data, 'v2', meta('Quiet Song', 'M83, Guest', 'Hurry Up'), 90_000, true, new Date(2026, 0, 11, 8, 0, 0));
    addListeningSample(data, 'v2', meta('Quiet Song', 'M83, Guest', 'Hurry Up'), 30_000, false, new Date(2026, 0, 11, 8, 1, 0));
    addListeningSample(data, 'v3', meta('Last Year', 'Radiohead', 'OK Computer'), 240_000, true, new Date(2025, 5, 1, 12, 0, 0));

    const year = summarizeListening(data, 'thisYear', new Date(2026, 1, 1, 12, 0, 0));
    expect(year.label).toBe('2026');
    expect(year.minutes).toBe(5);
    expect(year.totalPlays).toBe(2);
    expect(year.distinctSongs).toBe(2);
    expect(year.songs.map((s) => s.id)).toEqual(['v1', 'v2']);
    expect(year.artists[0]?.name).toBe('The Weeknd');
    expect(year.artists.find((a) => a.name === 'M83')?.ms).toBe(120_000);
    expect(year.albums.map((a) => a.name)).toEqual(['After Hours', 'Hurry Up']);
    expect(year.hourOfDay[21]).toBe(180_000);
    expect(year.hourOfDay[8]).toBe(120_000);
    expect(year.busiestDay).toBe('2026-01-10');
    expect(year.busiestDayMs).toBe(180_000);
    expect(year.since).toBe('2026-01');

    const all = summarizeListening(data, 'allTime', new Date(2026, 1, 1, 12, 0, 0));
    expect(all.minutes).toBe(9);
    expect(all.distinctSongs).toBe(3);
    expect(all.since).toBe('2025-06');
    expect(all.artists.map((a) => a.name)).toEqual(['Radiohead', 'The Weeknd', 'M83']);
  });

  it('slices This Week and This Month from the day buckets', () => {
    const data = emptyListeningData();
    const now = new Date(2026, 11, 17, 10, 0, 0); // Thursday
    expect(weekStart(now).getDay()).toBe(1);
    const monday = new Date(2026, 11, 14, 9, 0, 0);
    const lastWeek = new Date(2026, 11, 12, 9, 0, 0);
    addListeningSample(data, 'a', meta('Monday Song', 'Artist A', 'Album A'), 120_000, true, monday);
    addListeningSample(data, 'b', meta('Last Week Song', 'Artist B', 'Album B'), 300_000, true, lastWeek);
    addListeningSample(data, 'c', meta('November Song', 'Artist C', null), 60_000, true, new Date(2026, 10, 20, 9, 0, 0));

    const week = summarizeListening(data, 'thisWeek', now);
    expect(week.songs.map((s) => s.id)).toEqual(['a']);
    expect(week.minutes).toBe(2);

    const month = summarizeListening(data, 'thisMonth', now);
    expect(month.songs.map((s) => s.id)).toEqual(['b', 'a']);
    expect(month.minutes).toBe(7);

    const year = summarizeListening(data, 'thisYear', now);
    expect(year.songs.map((s) => s.id)).toEqual(['b', 'a', 'c']);
    expect(year.since).toBe('2026-11');
  });

  it('keeps only the latest 24 months', () => {
    const data = emptyListeningData();
    for (let m = 0; m < 30; m++) {
      addListeningSample(data, `v${m}`, meta(`Song ${m}`, 'Artist'), 60_000, true, new Date(2024, m, 5, 12, 0, 0));
    }
    pruneListeningData(data);
    const months = Object.keys(data.months).sort();
    expect(months).toHaveLength(24);
    expect(months[0]).toBe('2024-07');
    expect(months.at(-1)).toBe('2026-06');
  });

  it('removes a track from every month and records a tombstone; a later play clears it', () => {
    const data = emptyListeningData();
    const at = new Date(2026, 0, 10, 21, 0, 0);
    addListeningSample(data, 'v1', meta('Gone', 'Artist A', 'Album A'), 120_000, true, at);
    addListeningSample(data, 'v2', meta('Kept', 'Artist B', 'Album B'), 60_000, true, at);
    expect(removeTrackFromListening(data, 'v1', 1234)).toBe(true);
    expect(summarizeListening(data, 'allTime', new Date(2026, 1, 1)).songs.map((s) => s.id)).toEqual(['v2']);
    expect(data.deleted?.v1).toBe(1234);
    const month = data.months['2026-01'];
    expect(month?.days['2026-01-10']?.tracks.v1).toBeUndefined();
    expect(month?.days['2026-01-10']?.hours[21]).toBe(180_000);
    // Playing it again starts fresh metadata and drops the tombstone.
    addListeningSample(data, 'v1', meta('Gone', 'Artist A', 'Album A'), 30_000, true, new Date(2026, 1, 2, 8, 0, 0));
    expect(data.deleted?.v1).toBeUndefined();
    const after = summarizeListening(data, 'allTime', new Date(2026, 2, 1));
    expect(after.songs.map((s) => s.id)).toEqual(['v2', 'v1']);
  });

  it('combines snapshots from two devices without double counting', () => {
    const pc = emptyListeningData();
    const phone = emptyListeningData();
    const at = new Date(2026, 0, 10, 21, 0, 0);
    addListeningSample(pc, 'pc-song', meta('PC Song', 'Artist A', 'Album A'), 120_000, true, at);
    addListeningSample(phone, 'phone-song', meta('Phone Song', 'Artist B', 'Album B'), 60_000, true, at);
    addListeningSample(phone, 'shared', meta('Shared', 'Artist C', 'Album C'), 180_000, true, at);
    addListeningSample(pc, 'shared', meta('Shared', 'Artist C', 'Album C'), 60_000, true, at);

    const combined = combineListeningData(pc, [phone]);
    const summary = summarizeListening(combined, 'allTime', new Date(2026, 1, 1));
    expect(summary.minutes).toBe(7);
    expect(summary.totalPlays).toBe(4);
    expect(summary.songs.find((s) => s.id === 'shared')?.ms).toBe(240_000);
    expect(summary.songs.find((s) => s.id === 'shared')?.plays).toBe(2);
    // Combining the same snapshots again is idempotent.
    const again = summarizeListening(combineListeningData(pc, [phone]), 'allTime', new Date(2026, 1, 1));
    expect(again.totalMs).toBe(summary.totalMs);
    expect(again.totalPlays).toBe(summary.totalPlays);
  });

  it('applies a peer tombstone locally and hides peer plays unless a newer play exists', () => {
    const pc = emptyListeningData();
    const phone = emptyListeningData();
    const old = new Date(2026, 0, 10, 21, 0, 0);
    addListeningSample(pc, 'v1', meta('Old Song', 'Artist A'), 120_000, true, old);
    addListeningSample(phone, 'v1', meta('Old Song', 'Artist A'), 120_000, true, old);
    addListeningSample(phone, 'v2', meta('Phone Song', 'Artist B'), 60_000, true, old);

    expect(applyTombstones(pc, { v1: Date.now() })).toBe(true);
    expect(pc.deleted?.v1).toBeGreaterThan(0);
    expect(summarizeListening(pc, 'allTime', new Date(2026, 1, 1)).songs.map((s) => s.id)).toEqual([]);
    const combined = summarizeListening(combineListeningData(pc, [phone]), 'allTime', new Date(2026, 1, 1));
    expect(combined.songs.map((s) => s.id)).toEqual(['v2']);
    // A second application changes nothing, so the sync cannot ping-pong.
    expect(applyTombstones(pc, { v1: pc.deleted?.v1 ?? 0 })).toBe(false);

    // A play newer than the tombstone survives on the peer's side.
    const newerPhone = emptyListeningData();
    addListeningSample(newerPhone, 'v1', meta('Old Song', 'Artist A'), 30_000, true, new Date(Date.now() + 60_000));
    const resurrected = summarizeListening(combineListeningData(pc, [newerPhone]), 'allTime', new Date(Date.now() + 120_000));
    expect(resurrected.songs.map((s) => s.id)).toEqual(['v1']);
  });

  it('handles empty data, primary artists, peak hours and formatting', () => {
    const empty = summarizeListening(emptyListeningData(), 'thisYear', new Date(2026, 0, 1));
    expect(empty.songs).toEqual([]);
    expect(empty.minutes).toBe(0);
    expect(empty.busiestDay).toBeNull();
    expect(empty.since).toBeNull();

    expect(primaryArtistName('M83, Guest')).toBe('M83');
    expect(primaryArtistName('Artist feat. Someone')).toBe('Artist');
    expect(primaryArtistName('Simon & Garfunkel')).toBe('Simon');
    expect(primaryArtistName('')).toBe('');
    expect(peakHourIndex(Array.from({ length: 24 }, (_, h) => (h === 22 ? 5 : 0)))).toBe(22);
    expect(peakHourIndex(Array.from({ length: 24 }, () => 0))).toBeNull();
    expect(formatPeakHour(0)).toBe('midnight');
    expect(formatPeakHour(12)).toBe('midday');
    expect(formatPeakHour(15)).toBe('3 PM');
  });
});
