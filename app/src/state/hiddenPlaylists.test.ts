// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  HIDDEN_PLAYLISTS_KEY,
  isPlaylistHidden,
  playlistVisibilityKey,
  useHiddenPlaylists,
} from './hiddenPlaylists';

beforeEach(() => {
  localStorage.clear();
  useHiddenPlaylists.setState({ hidden: [] });
});

describe('hidden playlists store', () => {
  it('hides and restores a playlist, persisting the choice', () => {
    const key = playlistVisibilityKey('youtube', 'VLPL123');
    useHiddenPlaylists.getState().hide(key);
    expect(useHiddenPlaylists.getState().hidden).toEqual([key]);
    expect(JSON.parse(localStorage.getItem(HIDDEN_PLAYLISTS_KEY)!)).toEqual([key]);
    expect(isPlaylistHidden(useHiddenPlaylists.getState().hidden, 'youtube', 'VLPL123')).toBe(true);
    expect(isPlaylistHidden(useHiddenPlaylists.getState().hidden, 'spotify', 'VLPL123')).toBe(false);

    useHiddenPlaylists.getState().hide(key);
    expect(useHiddenPlaylists.getState().hidden).toHaveLength(1);

    useHiddenPlaylists.getState().show(key);
    expect(useHiddenPlaylists.getState().hidden).toEqual([]);
    expect(localStorage.getItem(HIDDEN_PLAYLISTS_KEY)).toBeNull();
  });

  it('toggles and clears every hidden playlist', () => {
    const a = playlistVisibilityKey('youtube', 'VLPL1');
    const b = playlistVisibilityKey('spotify', 'sp2');
    useHiddenPlaylists.getState().toggle(a);
    useHiddenPlaylists.getState().toggle(b);
    expect(useHiddenPlaylists.getState().hidden).toEqual([a, b]);
    useHiddenPlaylists.getState().toggle(a);
    expect(useHiddenPlaylists.getState().hidden).toEqual([b]);
    useHiddenPlaylists.getState().showAll();
    expect(useHiddenPlaylists.getState().hidden).toEqual([]);
  });

  it('matches YouTube playlist ids whether or not either side carries the VL browse prefix', () => {
    const hidden = ['youtube:VLPL123', 'spotify:VLPL123'];
    expect(isPlaylistHidden(hidden, 'youtube', 'PL123')).toBe(true);
    expect(isPlaylistHidden(['youtube:PL123'], 'youtube', 'VLPL123')).toBe(true);
    expect(isPlaylistHidden(hidden, 'youtube', 'PL999')).toBe(false);
    expect(isPlaylistHidden(hidden, 'spotify', 'PL123')).toBe(false);
    expect(isPlaylistHidden(hidden, 'youtube', '')).toBe(false);
  });
});
