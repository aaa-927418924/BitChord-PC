// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import type { ReplaySync } from '@bitchord/shared/connect';
import { addListeningSample, summarizeListening } from '@/lib/replay';
import {
  commitListeningData,
  loadListeningData,
  removeTrackFromReplay,
  resetListeningStatsForTests,
} from './listeningStats';
import {
  combinedListeningData,
  receiveReplaySync,
  REMOTE_REPLAY_KEY,
  replaySyncMessage,
  resetReplaySyncForTests,
} from './replaySync';

const meta = (title: string, artist: string) => ({ title, artist, album: null, albumId: null, artistId: null, art: null });

const phoneSnapshot = (deleted: Record<string, number> = {}): ReplaySync => ({
  t: 'replaySync',
  months: [
    {
      month: '2026-12',
      tracks: {
        phone: { id: 'phone', title: 'Phone Song', artist: 'Phone Artist', ms: 90_000, plays: 1, last: 1000 },
        shared: { id: 'shared', title: 'Shared', artist: 'Shared Artist', ms: 60_000, plays: 1, last: 1000 },
      },
      days: {
        '2026-12-17': {
          hours: Array.from({ length: 24 }, (_, hour) => (hour === 20 ? 150_000 : 0)),
          tracks: {
            phone: { ms: 90_000, plays: 1 },
            shared: { ms: 60_000, plays: 1 },
          },
        },
      },
    },
  ],
  deleted,
});

describe('Replay sharing over Connect', () => {
  beforeEach(() => {
    localStorage.clear();
    resetListeningStatsForTests();
    resetReplaySyncForTests();
  });

  it('merges a peer snapshot once and never double-counts repeated frames', () => {
    const local = loadListeningData();
    const at = new Date(2026, 11, 17, 10, 0, 0);
    addListeningSample(local, 'pc', meta('PC Song', 'PC Artist'), 120_000, true, at);
    addListeningSample(local, 'shared', meta('Shared', 'Shared Artist'), 30_000, true, at);
    commitListeningData();

    receiveReplaySync('phone-1', phoneSnapshot());
    receiveReplaySync('phone-1', phoneSnapshot());
    const summary = summarizeListening(combinedListeningData(), 'allTime', new Date(2026, 11, 18));
    expect(summary.totalPlays).toBe(4);
    expect(summary.songs.find((song) => song.id === 'shared')?.ms).toBe(90_000);
    expect(summary.songs.find((song) => song.id === 'pc')?.ms).toBe(120_000);
    expect(summary.songs.find((song) => song.id === 'phone')?.ms).toBe(90_000);
    expect(localStorage.getItem(REMOTE_REPLAY_KEY)).toContain('phone-1');
  });

  it('removes a track locally and propagates a tombstone to peers', () => {
    const local = loadListeningData();
    addListeningSample(local, 'gone', meta('Gone', 'Artist'), 60_000, true, new Date(2026, 11, 17, 10, 0, 0));
    addListeningSample(local, 'kept', meta('Kept', 'Artist'), 30_000, true, new Date(2026, 11, 17, 10, 0, 0));
    commitListeningData();
    removeTrackFromReplay('gone');
    const snapshot = replaySyncMessage();
    expect(snapshot.deleted?.gone).toBeGreaterThan(0);
    expect(Object.values(snapshot.months).some((month) => 'gone' in month.tracks)).toBe(false);
    const summary = summarizeListening(combinedListeningData(), 'allTime', new Date(2026, 11, 18));
    expect(summary.songs.map((song) => song.id)).toEqual(['kept']);
  });

  it('applies a peer tombstone to local Replay and its next snapshot', () => {
    const local = loadListeningData();
    const old = new Date(Date.now() - 60_000);
    addListeningSample(local, 'shared', meta('Shared', 'Artist'), 45_000, true, old);
    addListeningSample(local, 'pc', meta('PC Song', 'Artist'), 30_000, true, old);
    commitListeningData();

    const now = Date.now() + 10_000;
    receiveReplaySync('phone-1', phoneSnapshot({ shared: now }));
    const snapshot = replaySyncMessage();
    expect(snapshot.deleted?.shared).toBe(now);
    const summary = summarizeListening(combinedListeningData(), 'allTime', new Date(2026, 11, 18));
    expect(summary.songs.map((song) => song.id)).toEqual(['phone', 'pc']);
    const stored = JSON.parse(localStorage.getItem('bitchord:listening-stats') ?? '{}') as {
      months?: Record<string, { tracks: Record<string, unknown> }>;
    };
    expect(stored.months?.['2026-12']?.tracks.shared).toBeUndefined();
  });
});
