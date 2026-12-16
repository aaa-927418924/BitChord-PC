import { create } from 'zustand';
import type { PlaylistSource } from './hiddenPlaylists';

export const PLAYLIST_ORDER_STORAGE_KEY = 'bitchord:playlist-order';

export type PlaylistOrder = Partial<Record<PlaylistSource, string[]>>;

function readOrder(): PlaylistOrder {
  try {
    const parsed = JSON.parse(localStorage.getItem(PLAYLIST_ORDER_STORAGE_KEY) ?? '{}') as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const raw = parsed as Partial<Record<PlaylistSource, unknown>>;
    const clean = (value: unknown): string[] | undefined =>
      Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : undefined;
    const youtube = clean(raw.youtube);
    const spotify = clean(raw.spotify);
    return {
      ...(youtube ? { youtube } : {}),
      ...(spotify ? { spotify } : {}),
    };
  } catch {
    return {};
  }
}

function saveOrder(order: PlaylistOrder): void {
  try {
    if (!order.youtube?.length && !order.spotify?.length) {
      localStorage.removeItem(PLAYLIST_ORDER_STORAGE_KEY);
    } else {
      localStorage.setItem(PLAYLIST_ORDER_STORAGE_KEY, JSON.stringify(order));
    }
  } catch {
    // Storage unavailable: the order still applies for this session.
  }
}

/**
 * Applies the saved order to [items]. Items not in [order] (new playlists,
 * or ones added since the order was saved) keep their original order at the
 * end, and stale ids are ignored.
 */
export function applyPlaylistOrder<T extends { id: string }>(items: readonly T[], order: readonly string[] | undefined): T[] {
  if (!order?.length) return [...items];
  const rank = new Map<string, number>();
  for (const [index, id] of order.entries()) {
    if (!rank.has(id)) rank.set(id, index);
  }
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const ra = rank.get(a.item.id);
      const rb = rank.get(b.item.id);
      if (ra === undefined && rb === undefined) return a.index - b.index;
      if (ra === undefined) return 1;
      if (rb === undefined) return -1;
      return ra - rb || a.index - b.index;
    })
    .map(({ item }) => item);
}

/** Moves [draggedId] before or after [targetId], returning a new array. */
export function movePlaylist<T extends { id: string }>(
  items: readonly T[],
  draggedId: string,
  targetId: string,
  position: 'before' | 'after',
): T[] {
  if (draggedId === targetId) return [...items];
  const from = items.findIndex((item) => item.id === draggedId);
  if (from < 0) return [...items];
  const next = [...items];
  const [moved] = next.splice(from, 1);
  if (!moved) return [...items];
  const targetIndex = next.findIndex((item) => item.id === targetId);
  if (targetIndex < 0) return [...items];
  next.splice(position === 'after' ? targetIndex + 1 : targetIndex, 0, moved);
  return next;
}

interface PlaylistOrderState {
  order: PlaylistOrder;
  setOrder: (source: PlaylistSource, ids: readonly string[]) => void;
  clearOrder: (source: PlaylistSource) => void;
}

/** The user's custom sidebar order per playlist source, kept on this device. */
export const usePlaylistOrder = create<PlaylistOrderState>()((set) => ({
  order: readOrder(),
  setOrder: (source, ids) =>
    set((state) => {
      const order: PlaylistOrder = { ...state.order, [source]: [...ids] };
      saveOrder(order);
      return { order };
    }),
  clearOrder: (source) =>
    set((state) => {
      const order: PlaylistOrder = { ...state.order };
      delete order[source];
      saveOrder(order);
      return { order };
    }),
}));
