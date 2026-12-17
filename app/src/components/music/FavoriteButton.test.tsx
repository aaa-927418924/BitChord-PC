// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FavoritePlaylistNotFoundError } from '@/data/music/favoriteSongs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockToast = vi.hoisted(() => vi.fn());
const mockMutate = vi.hoisted(() => vi.fn());
let mockFavorite = false;

vi.mock('@/state/toast', () => ({ toast: mockToast }));
vi.mock('@/data/music/queries', () => ({
  useSignedIn: () => true,
  useFavoriteStatus: () => ({ favorite: mockFavorite, isPending: false, isError: false }),
  useSetFavorite: () => ({ mutate: mockMutate, isPending: false }),
}));

import { FavoriteButton } from './FavoriteButton';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  mockFavorite = false;
  mockMutate.mockClear();
  mockToast.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('FavoriteButton', () => {
  it('toggles Favorite Songs membership and shows the filled star when saved', () => {
    act(() => root.render(<FavoriteButton videoId="v1" />));
    const button = host.querySelector('button') as HTMLButtonElement;
    expect(button.getAttribute('aria-label')).toBe('Add to Favorite Songs');
    expect(button.getAttribute('aria-pressed')).toBe('false');
    act(() => button.click());
    expect(mockMutate).toHaveBeenCalledWith(
      { videoId: 'v1', favorite: true },
      expect.objectContaining({ onError: expect.any(Function) }),
    );

    mockFavorite = true;
    act(() => root.render(<FavoriteButton videoId="v1" />));
    const saved = host.querySelector('button') as HTMLButtonElement;
    expect(saved.getAttribute('aria-label')).toBe('Remove from Favorite Songs');
    expect(saved.getAttribute('aria-pressed')).toBe('true');
  });

  it('reports a missing Favorite Songs playlist as an error toast', () => {
    act(() => root.render(<FavoriteButton videoId="v1" />));
    act(() => (host.querySelector('button') as HTMLButtonElement).click());
    const options = mockMutate.mock.calls[0]![1] as { onError: (error: Error) => void };
    act(() => options.onError(new FavoritePlaylistNotFoundError()));
    expect(mockToast).toHaveBeenCalledWith(expect.stringContaining('Favorite Songs'));
  });
});
