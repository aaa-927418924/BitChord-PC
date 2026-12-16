// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MusicItem } from '@/data/music/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mockPlaylists: MusicItem[] = [];
let mockSpotifyPlaylists: { id: string; name: string; owner: string | null; imageUrl: string | null }[] = [];

vi.mock('@/data/music/queries', () => ({
  useLibraryPlaylists: () => ({ data: mockPlaylists }),
  useSignedIn: () => true,
  prefetchPageData: () => {},
}));

vi.mock('@/data/spotify/queries', () => ({
  useSpotifyPlaylists: () => ({ data: mockSpotifyPlaylists }),
}));

vi.mock('@/extension/useSpotifyAuth', () => ({
  useSpotifySignedIn: () => mockSpotifyPlaylists.length > 0,
}));

vi.mock('@/extension/useExtensionUpdate', () => ({
  useExtensionUpdate: () => ({ state: 'none' }),
}));

vi.mock('@/state/player', () => ({
  usePlayer: (selector: (state: unknown) => unknown) =>
    selector({ nowPlaying: null, queue: [], index: -1, status: 'idle' }),
}));

vi.mock('./AccountButton', () => ({
  AccountButton: () => null,
}));

vi.mock('./softwareUpdate', () => ({
  useSoftwareUpdate: () => null,
  openUpdateDialog: vi.fn(),
}));

import { useHiddenPlaylists } from '@/state/hiddenPlaylists';
import { useToast } from '@/state/toast';
import { useUi } from '@/state/ui';
import { Sidebar } from './Sidebar';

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

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
  mockPlaylists = [];
  mockSpotifyPlaylists = [];
  useHiddenPlaylists.setState({ hidden: [] });
  useToast.setState({ current: null });
  useUi.setState({ sidebarWidth: 260, sidePanelWidth: 300, drawerOpen: false });
  Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true, writable: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

function renderSidebar() {
  act(() => {
    root.render(
      <MemoryRouter initialEntries={['/home']}>
        <Sidebar />
      </MemoryRouter>,
    );
  });
}

function linkFor(title: string): HTMLAnchorElement | undefined {
  return Array.from(host.querySelectorAll<HTMLAnchorElement>('a')).find(
    (a) =>
      a.textContent?.trim() === title ||
      Array.from(a.querySelectorAll('span')).some((span) => span.textContent?.trim() === title),
  );
}

describe('Sidebar playlist customization', () => {
  it('shows a playlist cover when available and falls back to the note icon when not', () => {
    mockPlaylists = [
      playlist('VLPL1', 'With Cover', 'https://lh3.googleusercontent.com/cover=w60-h60'),
      playlist('VLPL2', 'No Cover', null),
    ];
    renderSidebar();

    const withCover = linkFor('With Cover');
    expect(withCover).toBeTruthy();
    const img = withCover!.querySelector('img');
    expect(img).not.toBeNull();
    expect(img!.getAttribute('src')).toContain('cover=w60-h60-l90-rj');

    const withoutCover = linkFor('No Cover');
    expect(withoutCover).toBeTruthy();
    expect(withoutCover!.querySelector('img')).toBeNull();
    expect(withoutCover!.querySelector('svg')).not.toBeNull();
  });

  it('hides a playlist from the sidebar and can undo or manage hidden playlists', () => {
    mockPlaylists = [
      playlist('VLPL1', 'With Cover', 'https://lh3.googleusercontent.com/cover=w60-h60'),
      playlist('VLPL2', 'No Cover', null),
    ];
    renderSidebar();

    const hide = host.querySelector<HTMLButtonElement>('button[aria-label="Hide With Cover"]');
    expect(hide).not.toBeNull();
    act(() => hide!.click());

    expect(useHiddenPlaylists.getState().hidden).toEqual(['youtube:VLPL1']);
    expect(linkFor('With Cover')).toBeUndefined();
    expect(linkFor('No Cover')).toBeTruthy();
    expect(linkFor('Hidden Playlists')?.getAttribute('href')).toBe('/library/playlists?hidden=1');
    expect(useToast.getState().current?.action?.label).toBe('Undo');

    act(() => useToast.getState().current?.action?.run());
    expect(linkFor('With Cover')).toBeTruthy();
    expect(useHiddenPlaylists.getState().hidden).toEqual([]);
  });

  it('uses Spotify covers and hides Spotify playlists separately', () => {
    mockPlaylists = [playlist('VLPL1', 'YT Playlist')];
    mockSpotifyPlaylists = [
      { id: 'sp1', name: 'Spotify Cover', owner: 'me', imageUrl: 'https://i.scdn.co/image/abc' },
      { id: 'sp2', name: 'Spotify Plain', owner: 'me', imageUrl: null },
    ];
    renderSidebar();

    expect(linkFor('Spotify Cover')?.querySelector('img')?.getAttribute('src')).toBe('https://i.scdn.co/image/abc');
    expect(linkFor('Spotify Plain')?.querySelector('img')).toBeNull();
    const hide = host.querySelector<HTMLButtonElement>('button[aria-label="Hide Spotify Cover"]');
    act(() => hide!.click());
    expect(useHiddenPlaylists.getState().hidden).toEqual(['spotify:sp1']);
    expect(linkFor('Spotify Cover')).toBeUndefined();
    expect(linkFor('Hidden Playlists')?.getAttribute('href')).toBe('/spotify?hidden=1');
  });

  it('renders a keyboard-accessible sidebar resize handle that updates and persists width', () => {
    renderSidebar();
    const handle = host.querySelector<HTMLElement>('[role="separator"][aria-label="Resize sidebar"]');
    expect(handle).not.toBeNull();
    expect(handle!.getAttribute('aria-valuenow')).toBe('260');

    act(() => {
      handle!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    });
    expect(useUi.getState().sidebarWidth).toBe(270);
    expect(localStorage.getItem('bitchord:sidebar-width')).toBe('270');

    act(() => {
      handle!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
    });
    expect(useUi.getState().sidebarWidth).toBe(260);
    expect(localStorage.getItem('bitchord:sidebar-width')).toBeNull();
  });
});
