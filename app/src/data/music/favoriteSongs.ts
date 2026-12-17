import {
  addToPlaylistWithEntryId,
  fetchLibrary,
  fetchPlaylist,
  movePlaylistItemBefore,
  removeFromPlaylist,
  type Paged,
} from './api';
import type { BrowsePage, MusicItem, Track } from './types';

/** The ordinary user playlist the favorite star adds tracks to. */
export const FAVORITE_PLAYLIST_TITLE = 'Favorite Songs';

export class FavoritePlaylistNotFoundError extends Error {
  constructor() {
    super(`No playlist named “${FAVORITE_PLAYLIST_TITLE}” was found`);
    this.name = 'FavoritePlaylistNotFoundError';
  }
}

export interface FavoritePlaylist {
  playlistId: string;
  title: string;
}

export interface FavoriteSongsState extends FavoritePlaylist {
  /** videoId → the playlist entry's setVideoId, when YouTube exposes it. */
  entries: Record<string, string | null>;
}

/** Exact title match among the account's editable playlists; trims only outer whitespace. */
export function findFavoritePlaylist(
  items: readonly Pick<MusicItem, 'kind' | 'id' | 'title'>[],
): FavoritePlaylist | null {
  const found = items.find(
    (item) => item.kind === 'playlist' && item.title.trim() === FAVORITE_PLAYLIST_TITLE,
  );
  return found ? { playlistId: found.id, title: found.title } : null;
}

export function favoriteErrorMessage(error: unknown): string {
  if (error instanceof FavoritePlaylistNotFoundError) {
    return `Create a playlist named “${FAVORITE_PLAYLIST_TITLE}” to use favorites.`;
  }
  const detail = error instanceof Error ? error.message.trim() : '';
  return detail ? `Couldn’t update ${FAVORITE_PLAYLIST_TITLE}: ${detail}` : `Couldn’t update ${FAVORITE_PLAYLIST_TITLE}`;
}

/** The user's playlists can span continuations; find the named one on any page. */
async function resolveFavoritePlaylist(): Promise<FavoritePlaylist | null> {
  let page: Paged<BrowsePage> | null = await fetchLibrary('playlists');
  while (page) {
    const found = findFavoritePlaylist(page.data.grid);
    if (found) return found;
    page = page.next ? await page.next() : null;
  }
  return null;
}

function collectEntries(entries: Record<string, string | null>, tracks: readonly Track[]): void {
  for (const track of tracks) {
    if (!(track.videoId in entries)) {
      entries[track.videoId] = track.removal?.setVideoId ?? null;
    }
  }
}

async function fetchPlaylistEntries(playlistId: string): Promise<Record<string, string | null>> {
  const entries: Record<string, string | null> = {};
  const first = await fetchPlaylist(playlistId);
  collectEntries(entries, first.page.tracks);
  let more = first.more;
  while (more) {
    const next = await more();
    collectEntries(entries, next.data);
    more = next.next;
  }
  return entries;
}

/** The Favorite Songs playlist and its membership, or null when the playlist does not exist. */
export async function fetchFavoriteSongs(): Promise<FavoriteSongsState | null> {
  const playlist = await resolveFavoritePlaylist();
  if (!playlist) return null;
  return { ...playlist, entries: await fetchPlaylistEntries(playlist.playlistId) };
}

/**
 * Adds or removes one track from Favorite Songs. Adding inserts at the top of
 * the playlist; removing needs the entry's setVideoId, which is read from the
 * playlist itself. A missing playlist is an explicit error rather than a
 * silently created one.
 */
export async function setFavoriteSong(
  videoId: string,
  favorite: boolean,
): Promise<{ playlistId: string }> {
  if (favorite) {
    const playlist = await resolveFavoritePlaylist();
    if (!playlist) throw new FavoritePlaylistNotFoundError();
    // Read the current top before adding: the new entry is appended at the
    // bottom, so moving it before the old first row puts it at the top.
    const first = await fetchPlaylist(playlist.playlistId);
    const oldFirst = first.page.tracks[0];
    const entryId = await addToPlaylistWithEntryId(playlist.playlistId, videoId);
    if (!oldFirst) return { playlistId: playlist.playlistId };
    const successor = oldFirst.removal?.setVideoId;
    if (!successor) return { playlistId: playlist.playlistId };
    let newEntry = entryId;
    if (!newEntry) {
      const entries = await fetchPlaylistEntries(playlist.playlistId);
      newEntry = entries[videoId] ?? null;
    }
    if (newEntry && newEntry !== successor) {
      await movePlaylistItemBefore(playlist.playlistId, newEntry, successor);
    }
    return { playlistId: playlist.playlistId };
  }

  const state = await fetchFavoriteSongs();
  if (!state) throw new FavoritePlaylistNotFoundError();
  if (!(videoId in state.entries)) return { playlistId: state.playlistId };
  const setVideoId = state.entries[videoId];
  if (!setVideoId) throw new Error('YouTube didn’t return the playlist entry to remove');
  await removeFromPlaylist(state.playlistId, videoId, setVideoId);
  return { playlistId: state.playlistId };
}
