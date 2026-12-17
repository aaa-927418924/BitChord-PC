// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

const pings: string[] = [];
const ended = new Set<() => void>();
const audio: { currentTime: number; ended?: boolean } = { currentTime: 0, ended: false };
let restoredPlayback = false;
const net = vi.hoisted(() => ({ online: true }));
vi.mock('@/lib/connectivity', () => ({ isOnline: () => net.online }));
const player = create<{ nowPlaying: { videoId: string } | null; status: string }>()(() => ({ nowPlaying: null, status: 'idle' }));

vi.mock('@/state/player', () => ({
  usePlayer: player,
  getAudio: () => audio,
  isRestoredPlayback: () => restoredPlayback,
  onTrackEnded: (listener: () => void) => {
    ended.add(listener);
    return () => ended.delete(listener);
  },
}));
vi.mock('@/extension/bridge', () => ({
  getBridge: () => ({
    call: async (_: string, { url }: { url: string }) => {
      pings.push(url);
      return { status: 204 };
    },
  }),
}));
vi.mock('@/extension/useExtension', () => ({ extensionQueryKey: ['extension'] }));
vi.mock('@/extension/useYtAuth', () => ({ ensureYtAuth: async () => ({ signedIn: true }) }));
vi.mock('@/lib/queryClient', () => ({
  queryClient: { getQueryData: () => ({ info: { capabilities: ['yt.stats'] } }), invalidateQueries: async () => {} },
}));
vi.mock('youtubei.js/web', () => ({ Constants: { CLIENTS: { YTMUSIC: { VERSION: '1.0' } } } }));
vi.mock('./youtube/innertube', () => ({
  getSignedInnertube: async () => ({
    session: { player: { signature_timestamp: 1 }, context: { client: { hl: 'en', gl: 'US', visitorData: 'v' } } },
    actions: {
      execute: async () => ({
        data: {
          playbackTracking: {
            videostatsPlaybackUrl: { baseUrl: 'https://s.youtube.com/api/stats/playback' },
            videostatsWatchtimeUrl: { baseUrl: 'https://s.youtube.com/api/stats/watchtime' },
          },
        },
      }),
    },
  }),
}));

const { startHistoryReporting } = await import('./historyReporting');
const playbacks = () => pings.filter((u) => u.includes('/playback')).length;

describe('history reporting', () => {
  let stop: (() => void) | null = null;
  afterEach(() => {
    stop?.();
    stop = null;
    pings.length = 0;
    audio.currentTime = 0;
    audio.ended = false;
    restoredPlayback = false;
    net.online = true;
    player.setState({ nowPlaying: null, status: 'idle' });
  });

  it('closes a play that ran to its end, so a repeat-one loop is a new play', async () => {
    stop = startHistoryReporting();
    player.setState({ nowPlaying: { videoId: 'abcdefghijk' }, status: 'playing' });
    await vi.waitFor(() => expect(playbacks()).toBe(1));

    audio.currentTime = 212;
    ended.forEach((listener) => listener());
    await vi.waitFor(() => expect(pings.some((u) => u.includes('/watchtime') && u.includes('final=1') && u.includes('et=212'))).toBe(true));

    // Repeat one: the same video starts over.
    audio.currentTime = 0;
    player.setState({ status: 'buffering' });
    player.setState({ status: 'playing' });
    await vi.waitFor(() => expect(playbacks()).toBe(2));
  });

  it('does not register a duplicate play when the audio element already ended while advancing', async () => {
    vi.useFakeTimers();
    try {
      stop = startHistoryReporting();
      player.setState({ nowPlaying: { videoId: 'abcdefghijk' }, status: 'playing' });
      await vi.advanceTimersByTimeAsync(100);
      expect(playbacks()).toBe(1);

      audio.currentTime = 212;
      audio.ended = true;
      ended.forEach((listener) => listener());
      await vi.advanceTimersByTimeAsync(11_000);

      expect(playbacks()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not re-register a restored track when resumed from saved playback or sync', async () => {
    restoredPlayback = true;
    stop = startHistoryReporting();
    player.setState({ nowPlaying: { videoId: 'abcdefghijk' }, status: 'playing' });
    await Promise.resolve();
    await Promise.resolve();
    expect(playbacks()).toBe(0);
  });

  it('does not register offline plays, and only reports time after reconnecting', async () => {
    vi.useFakeTimers();
    try {
      net.online = false;
      stop = startHistoryReporting();
      player.setState({ nowPlaying: { videoId: 'abcdefghijk' }, status: 'playing' });
      audio.currentTime = 180;
      await vi.advanceTimersByTimeAsync(11_000);
      expect(pings).toHaveLength(0);

      net.online = true;
      await vi.advanceTimersByTimeAsync(5_100);
      expect(playbacks()).toBe(1);

      // Thirty more seconds online: the report counts only that online time,
      // not the 180 seconds heard while offline.
      audio.currentTime = 210;
      ended.forEach((listener) => listener());
      await vi.advanceTimersByTimeAsync(100);
      const watchtime = pings.filter((u) => u.includes('/watchtime'));
      expect(watchtime.some((u) => u.includes('et=30') && u.includes('final=1'))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('discards the current play when connectivity drops mid-song', async () => {
    vi.useFakeTimers();
    try {
      stop = startHistoryReporting();
      player.setState({ nowPlaying: { videoId: 'abcdefghijk' }, status: 'playing' });
      await vi.advanceTimersByTimeAsync(5_100);
      expect(playbacks()).toBe(1);
      audio.currentTime = 30;
      await vi.advanceTimersByTimeAsync(5_000);
      net.online = false;
      audio.currentTime = 120;
      await vi.advanceTimersByTimeAsync(11_000);
      // No new pings while offline, and the offline stretch isn't sent later.
      const before = pings.length;
      net.online = true;
      audio.currentTime = 180;
      await vi.advanceTimersByTimeAsync(5_100);
      expect(playbacks()).toBe(2);
      expect(pings.slice(before).some((u) => /et=1[2-9]\d/.test(u))).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
