import { ArrowUpRight, CircleArrowDown, EyeOff, GripVertical, ListMusic, Settings } from 'lucide-react';
import type { CSSProperties, LiHTMLAttributes, MouseEvent } from 'react';
import { MdOutlineExtension } from 'react-icons/md';
import { useLocation, useNavigate } from 'react-router';
import { PrefetchLink, PrefetchNavLink } from '@/components/PrefetchLink';
import { LogoMark } from '@/components/icons/LogoMark';
import { Artwork } from '@/components/music/Artwork';
import {
  AlbumsIcon,
  AllPlaylistsIcon,
  ArtistsIcon,
  DownloadsNavIcon,
  HomeIcon,
  MadeForYouIcon,
  NewIcon,
  RecentlyAddedIcon,
  ReplayIcon,
  SearchIcon,
  SongsIcon,
  type NavIconProps,
} from '@/components/icons/NavIcons';
import { hrefFor } from '@/components/music/links';
import { isQueueSourceCurrent } from '@/components/music/nowPlayingMatch';
import { PlayingIndicator } from '@/components/music/PlayingIndicator';
import { config } from '@/config';
import { desktop } from '@/desktop';
import { LIBRARY_SECTIONS, type LibrarySection } from '@/data/music/library';
import { useLibraryPlaylists, useSignedIn } from '@/data/music/queries';
import { useSpotifyPlaylists } from '@/data/spotify/queries';
import { useExtensionUpdate } from '@/extension/useExtensionUpdate';
import { useSpotifySignedIn } from '@/extension/useSpotifyAuth';
import {
  isPlaylistHidden,
  playlistVisibilityKey,
  useHiddenPlaylists,
  type PlaylistSource,
} from '@/state/hiddenPlaylists';
import { usePlayer } from '@/state/player';
import {
  applyPlaylistOrder,
  movePlaylist,
  usePlaylistOrder,
} from '@/state/playlistOrder';
import { toast } from '@/state/toast';
import { useUi } from '@/state/ui';
import {
  clampSidebarWidth,
  maxSidebarWidth,
  SIDEBAR_RESIZE_MIN_VIEWPORT,
  SIDEBAR_WIDTH_MIN,
} from '@/lib/panelResize';
import { useViewportWidth } from '@/lib/useViewport';
import { AccountButton } from './AccountButton';
import { ResizeHandle } from './ResizeHandle';
import { usePlaylistDrag, type PlaylistDropPosition } from './usePlaylistDrag';
import { openUpdateDialog, useSoftwareUpdate } from './softwareUpdate';
import {
  getLastNonSettingsHref,
  getLastSearchHref,
  isSettingsPath,
  scrollPageToTop,
} from './navigationMemory';

interface NavItem {
  to: string;
  label: string;
  Icon: (props: NavIconProps) => React.ReactNode;
}

const PRIMARY: NavItem[] = [
  { to: '/search', label: 'Search', Icon: SearchIcon },
  { to: '/home', label: 'Home', Icon: HomeIcon },
  { to: '/new', label: 'New', Icon: NewIcon },
  { to: '/replay', label: 'Replay', Icon: ReplayIcon },
];

const LIBRARY_ICONS: Record<Exclude<LibrarySection, 'playlists'>, NavItem['Icon']> = {
  recent: RecentlyAddedIcon,
  artists: ArtistsIcon,
  albums: AlbumsIcon,
  songs: SongsIcon,
  'made-for-you': MadeForYouIcon,
};

const LIBRARY: NavItem[] = [
  ...(Object.keys(LIBRARY_ICONS) as (keyof typeof LIBRARY_ICONS)[]).map((section) => ({
    to: `/library/${section}`,
    label: LIBRARY_SECTIONS[section].title,
    Icon: LIBRARY_ICONS[section],
  })),
  { to: '/downloads', label: 'Downloads', Icon: DownloadsNavIcon },
];

const DOWNLOADS_ONLY: NavItem[] = [{ to: '/downloads', label: 'Downloads', Icon: DownloadsNavIcon }];

// A sidebar row; NavLink sets aria-current on the page's own row.
const item =
  'group flex h-9 items-center gap-2.5 mb-0.5 px-2.5 py-1 rounded-[11px] type-body-reduced text-primary transition-[background-color] duration-150 hover:bg-quinary aria-[current=page]:bg-[color-mix(in_srgb,var(--systemPrimary)_10%,transparent)]';
// Apple's glyphs, drawn at 24px (their 24-unit box), which the user preferred to Apple's own 28px.
const icon =
  'inline-grid size-6 flex-none place-items-center transition-colors duration-200 [color:var(--artist-icon,var(--systemPrimary))] group-aria-[current=page]:[color:var(--artist-icon,var(--keyColor))]';
const navLabel = 'min-w-0 truncate';
// "Library", "Playlists" (report §1: 12px/15px 600, secondary, padding 4px 8px).
const sectionHeader = 'mt-4 px-2 py-1 type-callout-emphasized text-secondary';
const list = 'flex flex-col';

function SectionNavLink({
  to,
  end,
  className,
  onNavigate,
  children,
}: {
  to: string;
  end?: boolean;
  className: string;
  onNavigate: () => void;
  children: React.ReactNode;
}) {
  const location = useLocation();
  const target = to === '/search' && location.pathname !== '/search' ? getLastSearchHref() : to;
  const targetPath = target.split(/[?#]/)[0] ?? target;
  const sameHref = `${location.pathname}${location.search}` === target;

  return (
    <PrefetchNavLink
      to={target}
      end={end}
      state={{ restoreScroll: true }}
      className={className}
      draggable={false}
      onClick={(e: MouseEvent<HTMLAnchorElement>) => {
        if (sameHref) {
          e.preventDefault();
          scrollPageToTop();
          if (targetPath === '/search') {
            document.querySelector<HTMLInputElement>('main input[type="search"]')?.focus();
          }
        }
        onNavigate();
      }}
    >
      {children}
    </PrefetchNavLink>
  );
}

function NavList({ items, onNavigate }: { items: NavItem[]; onNavigate: () => void }) {
  return (
    <ul className={list}>
      {items.map(({ to, label, Icon }) => (
        <li key={to}>
          <SectionNavLink to={to} className={item} onNavigate={onNavigate}>
            <Icon size={24} className={icon} />
            <span className={navLabel}>{label}</span>
          </SectionNavLink>
        </li>
      ))}
    </ul>
  );
}

/** A playlist's cover when it has one, otherwise the music-note glyph. */
function PlaylistCover({ thumbnail }: { thumbnail: string | null }) {
  if (!thumbnail) {
    return (
      <span className={icon}>
        <ListMusic size={17} strokeWidth={1.8} />
      </span>
    );
  }
  return (
    <span className="block size-6 flex-none overflow-hidden rounded-[6px]" aria-hidden="true">
      <Artwork src={thumbnail} displayWidth={24} radius="6px" className="h-full" />
    </span>
  );
}

const hideButton =
  'pointer-events-none absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded-[7px] text-secondary opacity-0 transition-[opacity,background-color,color] duration-150 group-hover/playlist:pointer-events-auto group-hover/playlist:opacity-100 hover:bg-quaternary hover:text-primary focus-visible:pointer-events-auto focus-visible:bg-quaternary focus-visible:text-primary focus-visible:opacity-100';

function hidePlaylistWithUndo(source: PlaylistSource, id: string, title: string): void {
  const key = playlistVisibilityKey(source, id);
  useHiddenPlaylists.getState().hide(key);
  toast(`Hidden “${title}”`, {
    label: 'Undo',
    run: () => useHiddenPlaylists.getState().show(key),
  });
}

function PlaylistNavRow({
  to,
  title,
  thumbnail,
  isCurrent,
  playing,
  onNavigate,
  onHide,
  dragProps,
  dragging,
  dropPosition,
}: {
  to: string;
  title: string;
  thumbnail: string | null;
  isCurrent: boolean;
  playing: boolean;
  onNavigate: () => void;
  onHide: () => void;
  dragProps: LiHTMLAttributes<HTMLLIElement>;
  dragging: boolean;
  dropPosition: PlaylistDropPosition | null;
}) {
  return (
    <li className="relative" {...dragProps}>
      {dropPosition && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute inset-x-2 z-20 h-0.5 rounded-full bg-key ${
            dropPosition === 'before' ? '-top-px' : '-bottom-px'
          }`}
        />
      )}
      <div className={`group/playlist relative transition-opacity duration-150 ${dragging ? 'opacity-40' : ''}`}>
        <SectionNavLink to={to} className={item} onNavigate={onNavigate}>
          <PlaylistCover thumbnail={thumbnail} />
          <span className={navLabel}>{title}</span>
          <span className="ms-auto flex flex-none items-center gap-0.5">
            {isCurrent && (
              <PlayingIndicator
                playing={playing}
                plate={false}
                className="shrink-0 [color:var(--artist-icon,var(--keyColor))]"
              />
            )}
            <span
              className="grid size-6 place-items-center text-tertiary opacity-0 transition-opacity duration-150 group-hover/playlist:opacity-100"
              title="Drag to reorder"
              aria-hidden="true"
            >
              <GripVertical size={15} strokeWidth={1.8} />
            </span>
            <span className="size-6 flex-none" aria-hidden="true" />
          </span>
        </SectionNavLink>
        <button
          type="button"
          className={hideButton}
          aria-label={`Hide ${title}`}
          title="Hide playlist"
          onClick={onHide}
        >
          <EyeOff size={15} strokeWidth={1.9} />
        </button>
      </div>
    </li>
  );
}

/** Library and Playlists (report §1), once YouTube requests are made as the user. */
function LibraryNav({ onNavigate }: { onNavigate: () => void }) {
  const playlists = useLibraryPlaylists();
  const hidden = useHiddenPlaylists((s) => s.hidden);
  const savedOrder = usePlaylistOrder((s) => s.order);
  const setPlaylistOrder = usePlaylistOrder((s) => s.setOrder);
  const activeSource = usePlayer((s) => (s.nowPlaying ? (s.queue[s.index]?.source ?? null) : null));
  const playing = usePlayer((s) => s.status === 'playing' || s.status === 'buffering');
  const orderedPlaylists = applyPlaylistOrder(playlists.data ?? [], savedOrder.youtube);
  const visiblePlaylists = orderedPlaylists.filter((playlist) => !isPlaylistHidden(hidden, 'youtube', playlist.id));
  const drag = usePlaylistDrag((draggedId, targetId, position) => {
    const next = movePlaylist(orderedPlaylists, draggedId, targetId, position);
    setPlaylistOrder('youtube', next.map((playlist) => playlist.id));
  });
  return (
    <>
      <h2 className={sectionHeader}>Library</h2>
      <NavList items={LIBRARY} onNavigate={onNavigate} />
      <h2 className={sectionHeader}>Playlists</h2>
      <ul className={list}>
        <li>
          <SectionNavLink to="/library/playlists" className={item} onNavigate={onNavigate}>
            <AllPlaylistsIcon size={24} className={icon} />
            <span className={navLabel}>{LIBRARY_SECTIONS.playlists.title}</span>
          </SectionNavLink>
        </li>
        {visiblePlaylists.map((playlist) => (
          <PlaylistNavRow
            key={playlist.id}
            to={hrefFor(playlist) ?? '/library/playlists'}
            title={playlist.title}
            thumbnail={playlist.thumbnail}
            isCurrent={isQueueSourceCurrent(activeSource, 'playlist', playlist.id)}
            playing={playing}
            onNavigate={onNavigate}
            onHide={() => hidePlaylistWithUndo('youtube', playlist.id, playlist.title)}
            dragProps={drag.dragProps(playlist.id)}
            dragging={drag.draggingId === playlist.id}
            dropPosition={drag.dropTarget?.id === playlist.id ? drag.dropTarget.position : null}
          />
        ))}
      </ul>
    </>
  );
}

/** Spotify's playlists, once the extension can read them as the user (prompt §7.1). */
function SpotifyNav({ onNavigate }: { onNavigate: () => void }) {
  const playlists = useSpotifyPlaylists();
  const hidden = useHiddenPlaylists((s) => s.hidden);
  const savedOrder = usePlaylistOrder((s) => s.order);
  const setPlaylistOrder = usePlaylistOrder((s) => s.setOrder);
  const activeSource = usePlayer((s) => (s.nowPlaying ? (s.queue[s.index]?.source ?? null) : null));
  const playing = usePlayer((s) => s.status === 'playing' || s.status === 'buffering');
  const orderedPlaylists = applyPlaylistOrder(playlists.data ?? [], savedOrder.spotify);
  const visiblePlaylists = orderedPlaylists.filter((playlist) => !isPlaylistHidden(hidden, 'spotify', playlist.id));
  const drag = usePlaylistDrag((draggedId, targetId, position) => {
    const next = movePlaylist(orderedPlaylists, draggedId, targetId, position);
    setPlaylistOrder('spotify', next.map((playlist) => playlist.id));
  });
  return (
    <>
      <h2 className={sectionHeader}>Spotify</h2>
      <ul className={list}>
        <li>
          <SectionNavLink to="/spotify" end className={item} onNavigate={onNavigate}>
            <AllPlaylistsIcon size={24} className={icon} />
            <span className={navLabel}>All Spotify Playlists</span>
          </SectionNavLink>
        </li>
        {visiblePlaylists.map((playlist) => (
          <PlaylistNavRow
            key={playlist.id}
            to={`/spotify/playlist/${encodeURIComponent(playlist.id)}`}
            title={playlist.name}
            thumbnail={playlist.imageUrl}
            isCurrent={isQueueSourceCurrent(activeSource, 'spotify-playlist', playlist.id)}
            playing={playing}
            onNavigate={onNavigate}
            onHide={() => hidePlaylistWithUndo('spotify', playlist.id, playlist.name)}
            dragProps={drag.dragProps(playlist.id)}
            dragging={drag.draggingId === playlist.id}
            dropPosition={drag.dropTarget?.id === playlist.id ? drag.dropTarget.position : null}
          />
        ))}
      </ul>
    </>
  );
}

/**
 * macOS draws its own window buttons (the traffic lights) at the top-left of
 * the window, at desktop/src/main.ts's trafficLightPosition; the sidebar
 * keeps that strip clear, and draggable, so the logo sits below them.
 */
const MAC_TRAFFIC_LIGHTS = desktop?.platform === 'darwin';

/** The left glass sidebar (report §1). */
export function Sidebar() {
  const location = useLocation();
  const navigate = useNavigate();
  const drawerOpen = useUi((s) => s.drawerOpen);
  const setDrawerOpen = useUi((s) => s.setDrawerOpen);
  const sidebarWidth = useUi((s) => s.sidebarWidth);
  const setSidebarWidth = useUi((s) => s.setSidebarWidth);
  const resetSidebarWidth = useUi((s) => s.resetSidebarWidth);
  const viewportWidth = useViewportWidth();
  const resizable = viewportWidth >= SIDEBAR_RESIZE_MIN_VIEWPORT;
  const effectiveSidebarWidth = clampSidebarWidth(sidebarWidth, viewportWidth);
  const update = useExtensionUpdate();
  const softwareUpdate = useSoftwareUpdate();
  const signedIn = useSignedIn();
  const spotifySignedIn = useSpotifySignedIn();
  const close = () => setDrawerOpen(false);
  const inSettings = isSettingsPath(location.pathname);

  return (
    <>
      {/* Below 484px the sidebar is a drawer opened from the top bar's menu button. */}
      <nav
        className="glass-pill absolute inset-y-0 left-0 z-(--z-web-chrome) flex w-(--web-navigation-width) flex-col overflow-hidden rounded-none shadow-none! [contain:layout_style] after:shadow-[inset_-1px_0_0_var(--glassMaterialInnerStroke)]! max-sm:w-[min(280px,100vw)] max-sm:-translate-x-full max-sm:transition-transform max-sm:duration-(--duration-panel) max-sm:ease-panel max-sm:will-change-transform max-sm:data-[open=true]:translate-none"
        data-open={drawerOpen}
        aria-label="Main"
      >
        {MAC_TRAFFIC_LIGHTS && (
          <div className="relative z-1 h-10 flex-none" style={{ WebkitAppRegion: 'drag' } as CSSProperties} aria-hidden="true" />
        )}
        <div className={`relative z-1 flex items-center px-4.5 ${MAC_TRAFFIC_LIGHTS ? 'h-12' : 'mt-1 h-15'}`}>
          <PrefetchLink
            to="/home"
            state={{ restoreScroll: true }}
            className="inline-flex items-center gap-2 rounded-[6px]"
            aria-label="BitChord, Home"
            onClick={(e) => {
              if (location.pathname === '/home') {
                e.preventDefault();
                scrollPageToTop();
              }
              close();
            }}
          >
            {/* White on dark, as Apple's own wordmark; tints to the artist's colour on artist pages while leaving the text primary. */}
            <LogoMark size={22} className="transition-colors duration-200 [color:var(--artist-icon,var(--systemPrimary))]" />
            <span className="type-[700_19px/24px] tracking-[-0.01em]">BitChord</span>
          </PrefetchLink>
        </div>
        <div className="relative z-1 min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-1 [mask-image:linear-gradient(180deg,transparent_0%,#000_10px,#000_calc(100%-12px),transparent_100%)] [scrollbar-width:none]">
          <NavList items={PRIMARY} onNavigate={close} />
          {signedIn ? (
            <LibraryNav onNavigate={close} />
          ) : (
            <>
              <h2 className={sectionHeader}>Library</h2>
              <NavList items={DOWNLOADS_ONLY} onNavigate={close} />
            </>
          )}
          {spotifySignedIn && <SpotifyNav onNavigate={close} />}
        </div>
        <div className="relative z-1 flex flex-col gap-2 px-3 pt-2.5 pb-4">
          {!config.desktop && (
            <SectionNavLink to="/extension" className={item} onNavigate={close}>
              {/* Chrome's own toolbar glyph for extensions (Material "extension"). */}
              <span className={icon}>
                <MdOutlineExtension size={18} />
              </span>
              <span className={navLabel}>BitChord Extension</span>
              {update.state === 'available' && (
                <span className="ml-auto rounded-[10px] bg-key px-[7px] py-0.5 type-subhead-emphasized text-white" title={`Version ${update.latest.version} is available`}>
                  Update
                </span>
              )}
            </SectionNavLink>
          )}
          {config.desktop && softwareUpdate?.available && (
            <button type="button" className={`${item} w-full text-left`} onClick={openUpdateDialog}>
              <span className={icon}>
                <CircleArrowDown size={18} />
              </span>
              <span className={navLabel}>
                {softwareUpdate.download.state === 'ready'
                  ? 'Install Update'
                  : softwareUpdate.download.state === 'downloading'
                    ? 'Downloading Update…'
                    : 'Software Update'}
              </span>
              <span className="ml-auto rounded-[10px] bg-key px-[7px] py-0.5 type-subhead-emphasized text-white" title={`BitChord ${softwareUpdate.available.version} is available`}>
                {softwareUpdate.available.version}
              </span>
            </button>
          )}
          {!config.desktop && <AccountButton />}
          <div className="flex items-center justify-between gap-2">
            {config.desktop ? (
              <div className="min-w-0 flex-1">
                <AccountButton />
              </div>
            ) : (
              <a className="inline-flex items-center gap-1 ps-1 type-callout text-primary hover:underline" href={config.androidAppUrl} target="_blank" rel="noreferrer">
                <span>Get the Android app</span>
                <ArrowUpRight size={14} strokeWidth={2} className="transition-colors duration-200 [color:var(--artist-icon,currentColor)]" />
              </a>
            )}
            <PrefetchNavLink
              to="/settings"
              className="grid size-7 flex-none place-items-center rounded-nav text-secondary hover:bg-quinary hover:text-primary aria-[current=page]:bg-quinary aria-[current=page]:text-primary"
              aria-label={inSettings ? 'Close Settings' : 'Settings'}
              title={inSettings ? 'Back to previous page' : 'Settings'}
              onClick={(e) => {
                if (inSettings) {
                  e.preventDefault();
                  navigate(getLastNonSettingsHref(), { state: { restoreScroll: true } });
                }
                close();
              }}
            >
              <Settings size={17} strokeWidth={1.9} className="transition-colors duration-200 [color:var(--artist-icon,currentColor)]" />
            </PrefetchNavLink>
          </div>
        </div>
        {resizable && (
          <ResizeHandle
            label="Resize sidebar"
            edge="right"
            value={effectiveSidebarWidth}
            min={SIDEBAR_WIDTH_MIN}
            max={maxSidebarWidth(viewportWidth)}
            onChange={setSidebarWidth}
            onReset={resetSidebarWidth}
            className="absolute inset-y-0 right-0 z-30 hidden w-2.5 cursor-col-resize md:block"
          />
        )}
      </nav>
      {drawerOpen && <div className="absolute inset-0 z-[calc(var(--z-web-chrome)-1)] hidden bg-scrim max-sm:block" onClick={close} aria-hidden="true" />}
    </>
  );
}
