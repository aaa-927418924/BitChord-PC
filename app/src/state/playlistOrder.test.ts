// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyPlaylistOrder,
  movePlaylist,
  PLAYLIST_ORDER_STORAGE_KEY,
  usePlaylistOrder,
} from './playlistOrder';

beforeEach(() => {
  localStorage.clear();
  usePlaylistOrder.setState({ order: {} });
});

const items = (...ids: string[]) => ids.map((id) => ({ id }));

describe('playlist order helpers', () => {
  it('applies saved order, appends new playlists, and ignores stale ids', () => {
    const list = items('a', 'b', 'c', 'd');
    expect(applyPlaylistOrder(list, undefined).map((i) => i.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(applyPlaylistOrder(list, ['c', 'a', 'stale']).map((i) => i.id)).toEqual(['c', 'a', 'b', 'd']);
    expect(applyPlaylistOrder([], ['a'])).toEqual([]);
  });

  it('moves a playlist before or after a target', () => {
    expect(movePlaylist(items('a', 'b', 'c'), 'c', 'a', 'before').map((i) => i.id)).toEqual(['c', 'a', 'b']);
    expect(movePlaylist(items('a', 'b', 'c'), 'c', 'a', 'after').map((i) => i.id)).toEqual(['a', 'c', 'b']);
    expect(movePlaylist(items('a', 'b', 'c'), 'a', 'c', 'after').map((i) => i.id)).toEqual(['b', 'c', 'a']);
    expect(movePlaylist(items('a', 'b', 'c'), 'a', 'a', 'before').map((i) => i.id)).toEqual(['a', 'b', 'c']);
    expect(movePlaylist(items('a', 'b', 'c'), 'missing', 'c', 'before').map((i) => i.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('playlist order store', () => {
  it('persists orders per source and clears empty ones', () => {
    usePlaylistOrder.getState().setOrder('youtube', ['b', 'a']);
    usePlaylistOrder.getState().setOrder('spotify', ['s2', 's1']);
    expect(JSON.parse(localStorage.getItem(PLAYLIST_ORDER_STORAGE_KEY)!)).toEqual({
      youtube: ['b', 'a'],
      spotify: ['s2', 's1'],
    });

    usePlaylistOrder.getState().clearOrder('youtube');
    expect(usePlaylistOrder.getState().order).toEqual({ spotify: ['s2', 's1'] });
    usePlaylistOrder.getState().clearOrder('spotify');
    expect(localStorage.getItem(PLAYLIST_ORDER_STORAGE_KEY)).toBeNull();
  });
});
