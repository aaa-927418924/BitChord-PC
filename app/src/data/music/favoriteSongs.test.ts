import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowsePage, MusicItem, PlaylistPage, Track } from './types';

const api = vi.hoisted(() => ({
  fetchLibrary: vi.fn(),
  fetchPlaylist: vi.fn(),
  addToPlaylistWithEntryId: vi.fn(),
  movePlaylistItemBefore: vi.fn(),
  removeFromPlaylist: vi.fn(),
}));

vi.mock('./api', () => api);

import {
  FAVORITE_PLAYLIST_TITLE,
  FavoritePlaylistNotFoundError,
  favoriteErrorMessage,
  fetchFavoriteSongs,
  findFavoritePlaylist,
  setFavoriteSong,
} from './favoriteSongs';

const playlist = (id: string, title: string): MusicItem => ({
  kind: 'playlist',
  id,
  title,
  subtitle: 'Playlist',
  artists: [],
  album: null,
  thumbnail: null,
  wide: false,
  durationSec: null,
  explicit: false,
});

const track = (videoId: string, setVideoId?: string): Track => ({
  videoId,
  title: `Track ${videoId}`,
  artists: [],
  album: null,
  durationSec: 180,
  explicit: false,
  thumbnail: null,
  index: null,
  plays: null,
  removal: setVideoId ? { playlistId: 'PL_FAV', setVideoId } : null,
});

const browsePage = (items: MusicItem[]): BrowsePage => ({
  title: 'All Playlists',
  shelves: [],
  grid: items,
  tracks: [],
});

const playlistPage = (tracks: Track[]): PlaylistPage => ({
  id: 'VLPL_FAV',
  title: FAVORITE_PLAYLIST_TITLE,
  subtitle: 'Playlist',
  meta: '2 songs',
  description: null,
  thumbnail: null,
  artists: [],
  explicit: false,
  library: null,
  tracks,
});

beforeEach(() => {
  api.fetchLibrary.mockReset();
  api.fetchPlaylist.mockReset();
  api.addToPlaylistWithEntryId.mockReset().mockResolvedValue('set-new');
  api.movePlaylistItemBefore.mockReset().mockResolvedValue(undefined);
  api.removeFromPlaylist.mockReset().mockResolvedValue(undefined);
});

describe('favoriteSongs', () => {
  it('matches only an exact trimmed Favorite Songs playlist title', () => {
    expect(
      findFavoritePlaylist([
        playlist('VLPL_OTHER', 'Favorite Songs 2'),
        playlist('VLPL_FAV', ' Favorite Songs '),
      ]),
    ).toEqual({ playlistId: 'VLPL_FAV', title: ' Favorite Songs ' });
    expect(findFavoritePlaylist([playlist('VLPL_OTHER', 'My Favorites')])).toBeNull();
  });

  it('resolves the playlist across library pages and reads every playlist continuation', async () => {
    api.fetchLibrary.mockResolvedValueOnce({
      data: browsePage([playlist('VLPL_OTHER', 'Liked Songs')]),
      next: async () => ({
        data: browsePage([playlist('VLPL_FAV', FAVORITE_PLAYLIST_TITLE)]),
        next: null,
      }),
    });
    api.fetchPlaylist.mockResolvedValueOnce({
      page: playlistPage([track('v1', 'set-1')]),
      more: async () => ({
        data: [track('v2', 'set-2')],
        next: null,
      }),
    });

    const state = await fetchFavoriteSongs();
    expect(state).toEqual({
      playlistId: 'VLPL_FAV',
      title: FAVORITE_PLAYLIST_TITLE,
      entries: { v1: 'set-1', v2: 'set-2' },
    });
    expect(api.fetchLibrary).toHaveBeenCalledWith('playlists');
  });

  it('adds to the top of an existing Favorite Songs playlist', async () => {
    api.fetchLibrary.mockResolvedValueOnce({
      data: browsePage([playlist('VLPL_FAV', FAVORITE_PLAYLIST_TITLE)]),
      next: null,
    });
    api.fetchPlaylist.mockResolvedValueOnce({
      page: playlistPage([track('old-top', 'set-old-top')]),
      more: null,
    });
    await expect(setFavoriteSong('v1', true)).resolves.toEqual({ playlistId: 'VLPL_FAV' });
    expect(api.addToPlaylistWithEntryId).toHaveBeenCalledWith('VLPL_FAV', 'v1');
    expect(api.movePlaylistItemBefore).toHaveBeenCalledWith('VLPL_FAV', 'set-new', 'set-old-top');
  });

  it('leaves a newly added track first when the playlist was empty', async () => {
    api.fetchLibrary.mockResolvedValueOnce({
      data: browsePage([playlist('VLPL_FAV', FAVORITE_PLAYLIST_TITLE)]),
      next: null,
    });
    api.fetchPlaylist.mockResolvedValueOnce({ page: playlistPage([]), more: null });
    await expect(setFavoriteSong('v1', true)).resolves.toEqual({ playlistId: 'VLPL_FAV' });
    expect(api.addToPlaylistWithEntryId).toHaveBeenCalledWith('VLPL_FAV', 'v1');
    expect(api.movePlaylistItemBefore).not.toHaveBeenCalled();
  });

  it('finds the new entry from the playlist when the add response does not name it', async () => {
    api.fetchLibrary.mockResolvedValueOnce({
      data: browsePage([playlist('VLPL_FAV', FAVORITE_PLAYLIST_TITLE)]),
      next: null,
    });
    api.addToPlaylistWithEntryId.mockResolvedValueOnce(null);
    api.fetchPlaylist
      .mockResolvedValueOnce({ page: playlistPage([track('old-top', 'set-old-top')]), more: null })
      .mockResolvedValueOnce({
        page: playlistPage([track('old-top', 'set-old-top'), track('v1', 'set-discovered')]),
        more: null,
      });
    await expect(setFavoriteSong('v1', true)).resolves.toEqual({ playlistId: 'VLPL_FAV' });
    expect(api.movePlaylistItemBefore).toHaveBeenCalledWith(
      'VLPL_FAV',
      'set-discovered',
      'set-old-top',
    );
  });

  it('surfaces a missing Favorite Songs playlist as an error', async () => {
    api.fetchLibrary.mockResolvedValueOnce({
      data: browsePage([playlist('VLPL_OTHER', 'Liked Songs')]),
      next: null,
    });
    await expect(setFavoriteSong('v1', true)).rejects.toBeInstanceOf(FavoritePlaylistNotFoundError);
    expect(api.addToPlaylistWithEntryId).not.toHaveBeenCalled();
    expect(favoriteErrorMessage(new FavoritePlaylistNotFoundError())).toContain(FAVORITE_PLAYLIST_TITLE);
  });

  it('removes with the entry setVideoId and treats an absent entry as already unfavorited', async () => {
    api.fetchLibrary.mockResolvedValue({
      data: browsePage([playlist('VLPL_FAV', FAVORITE_PLAYLIST_TITLE)]),
      next: null,
    });
    api.fetchPlaylist.mockResolvedValueOnce({
      page: playlistPage([track('v1', 'set-1')]),
      more: null,
    });
    await expect(setFavoriteSong('v1', false)).resolves.toEqual({ playlistId: 'VLPL_FAV' });
    expect(api.removeFromPlaylist).toHaveBeenCalledWith('VLPL_FAV', 'v1', 'set-1');

    api.fetchPlaylist.mockResolvedValueOnce({
      page: playlistPage([track('v2', 'set-2')]),
      more: null,
    });
    await expect(setFavoriteSong('v1', false)).resolves.toEqual({ playlistId: 'VLPL_FAV' });
    expect(api.removeFromPlaylist).toHaveBeenCalledTimes(1);
  });

  it('refuses to remove an entry when YouTube did not expose its setVideoId', async () => {
    api.fetchLibrary.mockResolvedValue({
      data: browsePage([playlist('VLPL_FAV', FAVORITE_PLAYLIST_TITLE)]),
      next: null,
    });
    api.fetchPlaylist.mockResolvedValueOnce({
      page: playlistPage([track('v1')]),
      more: null,
    });
    await expect(setFavoriteSong('v1', false)).rejects.toThrow(/playlist entry/i);
  });
});
