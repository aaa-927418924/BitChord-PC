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
import { usePlaylistOrder } from '@/state/playlistOrder';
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
  usePlaylistOrder.setState({ order: {} });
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

function playlistTitles(): string[] {
  return Array.from(host.querySelectorAll<HTMLAnchorElement>('a[href^="/playlist/"]')).map(
    (a) => a.querySelector('span.min-w-0')?.textContent ?? '',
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

  it('hides a playlist from the sidebar without showing a Hidden Playlists row, and undo restores it', () => {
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
    expect(host.textContent).not.toContain('Hidden Playlists');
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
    expect(host.textContent).not.toContain('Hidden Playlists');
  });

  it('applies the saved custom playlist order in the sidebar', () => {
    mockPlaylists = [
      playlist('VLPL1', 'Alpha'),
      playlist('VLPL2', 'Beta'),
      playlist('VLPL3', 'Gamma'),
    ];
    usePlaylistOrder.setState({ order: { youtube: ['VLPL3', 'VLPL1'] } });
    renderSidebar();
    expect(playlistTitles()).toEqual(['Gamma', 'Alpha', 'Beta']);
    // Hidden playlists stay out of the ordered list too.
    useHiddenPlaylists.setState({ hidden: ['youtube:VLPL1'] });
    act(() => root.render(
      <MemoryRouter initialEntries={['/home']}>
        <Sidebar />
      </MemoryRouter>,
    ));
    expect(playlistTitles()).toEqual(['Gamma', 'Beta']);
  });

  it('reorders playlists by dragging a row and persists the new order', () => {
    mockPlaylists = [playlist('VLPL1', 'Alpha'), playlist('VLPL2', 'Beta')];
    renderSidebar();
    expect(playlistTitles()).toEqual(['Alpha', 'Beta']);

    const dataTransfer = {
      effectAllowed: '',
      dropEffect: '',
      data: {} as Record<string, string>,
      setData(type: string, value: string) {
        this.data[type] = value;
      },
      getData(type: string) {
        return this.data[type] ?? '';
      },
    };
    const dragEvent = (type: string, clientY: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperties(event, {
        clientX: { value: 100 },
        clientY: { value: clientY },
        dataTransfer: { value: dataTransfer },
      });
      return event;
    };
    const rowFor = (title: string) => linkFor(title)!.closest('li') as HTMLLIElement;
    const rowA = rowFor('Alpha');
    rowA.getBoundingClientRect = () =>
      ({ top: 100, bottom: 136, left: 0, right: 220, width: 220, height: 36, x: 0, y: 100, toJSON: () => ({}) }) as DOMRect;
    const rowB = rowFor('Beta');
    rowB.getBoundingClientRect = () =>
      ({ top: 136, bottom: 172, left: 0, right: 220, width: 220, height: 36, x: 0, y: 136, toJSON: () => ({}) }) as DOMRect;

    act(() => {
      rowB.dispatchEvent(dragEvent('dragstart', 150));
    });
    act(() => {
      rowA.dispatchEvent(dragEvent('dragover', 105));
    });
    expect(rowA.querySelector('span.inset-x-2')).not.toBeNull();
    act(() => {
      rowA.dispatchEvent(dragEvent('drop', 105));
    });

    expect(usePlaylistOrder.getState().order.youtube).toEqual(['VLPL2', 'VLPL1']);
    expect(JSON.parse(localStorage.getItem('bitchord:playlist-order')!)).toEqual({ youtube: ['VLPL2', 'VLPL1'] });
    expect(playlistTitles()).toEqual(['Beta', 'Alpha']);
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
