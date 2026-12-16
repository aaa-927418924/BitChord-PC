// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MusicItem } from '@/data/music/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mockGrid: MusicItem[] = [];

vi.mock('@/data/music/queries', () => ({
  useYouTubeReady: () => ({ ready: true, missing: false }),
  useSignedIn: () => true,
  useLibrary: () => ({
    data: { pages: [{ data: { title: 'All Playlists', shelves: [], grid: mockGrid, tracks: [] } }] },
    hasNextPage: false,
    isFetchingNextPage: false,
    isFetchNextPageError: false,
    fetchNextPage: vi.fn(),
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
  prefetchPageData: () => {},
  useLibraryPlaylists: () => ({ data: [] }),
}));

vi.mock('@/extension/useYtAuth', () => ({
  useYtAuth: () => ({ state: 'ready', auth: { signedIn: true } }),
}));

vi.mock('@/components/music/TrackMenu', () => ({
  TrackMenu: () => null,
}));

vi.mock('@/state/player', () => ({
  usePlayer: Object.assign((selector: (state: unknown) => unknown) => selector({ nowPlaying: null, queue: [], index: -1, status: 'idle' }), {
    getState: () => ({ nowPlaying: null }),
  }),
}));

import { useHiddenPlaylists } from '@/state/hiddenPlaylists';
import LibraryPage from './LibraryPage';

const playlist = (id: string, title: string, thumbnail: string | null = null): MusicItem => ({
  kind: 'playlist',
  id,
  title,
  subtitle: 'Playlist',
  artists: [],
  album: null,
  thumbnail,
  wide: false,
  durationSec: null,
  explicit: false,
});

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="location">{`${location.pathname}${location.search}`}</span>;
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
  useHiddenPlaylists.setState({ hidden: [] });
  mockGrid = [playlist('VLPL1', 'Alpha', 'https://img.test/a'), playlist('VLPL2', 'Beta')];
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

function render(initialEntry = '/library/playlists') {
  act(() => {
    root.render(
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route
            path="/library/:section"
            element={
              <>
                <LibraryPage />
                <LocationProbe />
              </>
            }
          />
        </Routes>
      </MemoryRouter>,
    );
  });
}

const cardTexts = () =>
  Array.from(host.querySelectorAll('ul li')).map((li) => li.querySelector('a[aria-label]')?.getAttribute('aria-label') ?? li.textContent?.trim());

describe('LibraryPage playlist visibility', () => {
  it('hides a playlist from All Playlists and lets Show hidden reveal and restore it', () => {
    render();
    expect(cardTexts()).toEqual(['Alpha', 'Beta']);

    const hide = host.querySelector<HTMLButtonElement>('button[aria-label="Hide Alpha"]');
    expect(hide).not.toBeNull();
    act(() => hide!.click());

    expect(useHiddenPlaylists.getState().hidden).toEqual(['youtube:VLPL1']);
    expect(cardTexts()).toEqual(['Beta']);
    const toggle = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('Show hidden'))!;
    expect(toggle).toBeTruthy();
    expect(toggle.getAttribute('aria-pressed')).toBe('false');

    act(() => toggle.click());
    expect(host.querySelector('[data-testid="location"]')?.textContent).toBe('/library/playlists?hidden=1');
    expect(cardTexts()).toEqual(['Alpha', 'Beta']);
    // The hidden card is dimmed and its control offers to show it again.
    const hiddenCard = Array.from(host.querySelectorAll('ul li')).find((li) => li.querySelector('a[aria-label="Alpha"]'));
    expect(hiddenCard?.className).toContain('opacity-45');
    const restore = host.querySelector<HTMLButtonElement>('button[aria-label="Show Alpha"]');
    expect(restore).not.toBeNull();
    act(() => restore!.click());
    expect(useHiddenPlaylists.getState().hidden).toEqual([]);
    expect(hiddenCard?.className).not.toContain('opacity-45');
    expect(host.querySelector('button[aria-label="Hide Alpha"]')).not.toBeNull();
  });

  it('opens hidden playlists directly from ?hidden=1 and explains when every playlist is hidden', () => {
    useHiddenPlaylists.setState({ hidden: ['youtube:VLPL1', 'youtube:VLPL2'] });
    render('/library/playlists');

    expect(host.textContent).toContain('All playlists are hidden');
    expect(host.textContent).toContain('Use Show hidden to bring them back.');
    expect(cardTexts()).toEqual([]);

    const toggle = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('Show hidden'))!;
    act(() => toggle.click());
    expect(cardTexts()).toEqual(['Alpha', 'Beta']);
    expect(host.querySelector('button[aria-label="Show Alpha"]')).not.toBeNull();
    expect(host.querySelector('button[aria-label="Show Beta"]')).not.toBeNull();
  });
});
