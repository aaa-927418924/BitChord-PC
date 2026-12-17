import { create } from 'zustand';

/** Which library a hidden playlist id belongs to. */
export type PlaylistSource = 'youtube' | 'spotify';

export const HIDDEN_PLAYLISTS_KEY = 'bitchord:hidden-playlists';

/** Stable across the sidebar, library pages and reloads. */
export function playlistVisibilityKey(source: PlaylistSource, id: string): string {
  return `${source}:${id}`;
}

export function isPlaylistHidden(hidden: readonly string[], source: PlaylistSource, id: string): boolean {
  if (!id) return false;
  if (source !== 'youtube') return hidden.includes(playlistVisibilityKey(source, id));
  const wanted = normalizeYoutubeId(id);
  return hidden.some((key) => {
    if (!key.startsWith('youtube:')) return false;
    return normalizeYoutubeId(key.slice('youtube:'.length)) === wanted;
  });
}

function normalizeYoutubeId(id: string): string {
  return id.startsWith('VL') ? id.slice(2) : id;
}

function readHidden(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(HIDDEN_PLAYLISTS_KEY) ?? '[]') as unknown;
    return Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === 'string') : [];
  } catch {
    return [];
  }
}

function saveHidden(hidden: string[]): void {
  try {
    if (hidden.length) localStorage.setItem(HIDDEN_PLAYLISTS_KEY, JSON.stringify(hidden));
    else localStorage.removeItem(HIDDEN_PLAYLISTS_KEY);
  } catch {
    // Private browsing or full storage: hiding still works for this session.
  }
}

interface HiddenPlaylistsState {
  hidden: string[];
  hide: (key: string) => void;
  show: (key: string) => void;
  toggle: (key: string) => void;
  showAll: () => void;
}

/**
 * Playlists the user chose to hide from the sidebar and library views.
 * Kept only on this device: YouTube Music itself has no "hidden playlist" flag.
 */
export const useHiddenPlaylists = create<HiddenPlaylistsState>()((set, get) => ({
  hidden: readHidden(),
  hide: (key) =>
    set((state) => {
      if (state.hidden.includes(key)) return state;
      const hidden = [...state.hidden, key];
      saveHidden(hidden);
      return { hidden };
    }),
  show: (key) =>
    set((state) => {
      if (!state.hidden.includes(key)) return state;
      const hidden = state.hidden.filter((entry) => entry !== key);
      saveHidden(hidden);
      return { hidden };
    }),
  toggle: (key) => {
    const state = get();
    if (state.hidden.includes(key)) state.show(key);
    else state.hide(key);
  },
  showAll: () => {
    saveHidden([]);
    set({ hidden: [] });
  },
}));
