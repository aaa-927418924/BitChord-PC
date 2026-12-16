import { Eye, EyeOff } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Navigate, useParams, useSearchParams } from 'react-router';
import { PageHeader } from '@/components/PageHeader';
import { CircleLockup, SquareLockup, VideoLockup } from '@/components/music/Lockups';
import { EmptyState, LoadError, LoadMoreError, NeedsExtension } from '@/components/music/States';
import { TrackList } from '@/components/music/TrackList';
import { isLibrarySection, LIBRARY_SECTIONS } from '@/data/music/library';
import { useLibrary, useSignedIn, useYouTubeReady } from '@/data/music/queries';
import type { MusicItem } from '@/data/music/types';
import { useYtAuth } from '@/extension/useYtAuth';
import {
  isPlaylistHidden,
  playlistVisibilityKey,
  useHiddenPlaylists,
} from '@/state/hiddenPlaylists';
import { toast } from '@/state/toast';
import { PlainSkeleton } from '@/skeletons/PageSkeletons';
import { seeAllGrid, seeAllTracks } from './pageStyles';

/** Asks for the next page when [target] scrolls into view. */
function useLoadMore(onVisible: (() => void) | null) {
  const target = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = target.current;
    if (!node || !onVisible) return;
    const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && onVisible(), {
      rootMargin: '600px 0px',
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [onVisible]);
  return target;
}

/** A library section (prompt §5.3): Recently Played, Artists, Albums, Songs, Made for You, All Playlists. */
export default function LibraryPage() {
  const section = useParams().section ?? '';
  const [searchParams, setSearchParams] = useSearchParams();
  const { missing } = useYouTubeReady();
  const auth = useYtAuth();
  const signedIn = useSignedIn();
  const library = useLibrary(isLibrarySection(section) ? section : 'playlists');
  const hidden = useHiddenPlaylists((s) => s.hidden);
  const hidePlaylist = useHiddenPlaylists((s) => s.hide);
  const showPlaylist = useHiddenPlaylists((s) => s.show);
  const loadMore = useLoadMore(
    library.hasNextPage && !library.isFetchingNextPage && !library.isFetchNextPageError
      ? () => void library.fetchNextPage()
      : null,
  );

  if (!isLibrarySection(section)) return <Navigate to="/home" replace />;
  const title = LIBRARY_SECTIONS[section].title;
  const isPlaylists = section === 'playlists';
  const showHidden = isPlaylists && searchParams.get('hidden') === '1';
  if (missing) return <NeedsExtension what="your library" />;
  if (auth.state === 'ready' && !signedIn) {
    return (
      <>
        <PageHeader title={title} />
        <EmptyState
          title="Sign in to see your library"
          detail="BitChord uses the YouTube Music account this browser is signed in to. Sign in on music.youtube.com, then come back."
        />
      </>
    );
  }
  if (library.isError && !library.data) return <LoadError error={library.error} onRetry={() => void library.refetch()} />;
  if (!library.data) return <PlainSkeleton />;

  const grid = library.data.pages.flatMap((page) => page.data.grid);
  const tracks = library.data.pages.flatMap((page) => page.data.tracks);
  const hiddenCount = isPlaylists
    ? grid.filter((item) => item.kind === 'playlist' && isPlaylistHidden(hidden, 'youtube', item.id)).length
    : 0;
  const visibleGrid = showHidden
    ? grid
    : isPlaylists
      ? grid.filter((item) => item.kind !== 'playlist' || !isPlaylistHidden(hidden, 'youtube', item.id))
      : grid;

  const toggleHidden = () => {
    const next = new URLSearchParams(searchParams);
    if (showHidden) next.delete('hidden');
    else next.set('hidden', '1');
    setSearchParams(next, { replace: true });
  };
  const hideWithUndo = (item: MusicItem) => {
    const key = playlistVisibilityKey('youtube', item.id);
    hidePlaylist(key);
    toast(`Hidden “${item.title}”`, { label: 'Undo', run: () => showPlaylist(key) });
  };
  const restore = (item: MusicItem) => {
    showPlaylist(playlistVisibilityKey('youtube', item.id));
    toast(`Restored “${item.title}”`);
  };
  const hiddenToggle =
    isPlaylists && (hiddenCount > 0 || showHidden) ? (
      <button
        type="button"
        className="inline-flex h-8 items-center gap-1.5 rounded-pill bg-quaternary px-3 type-callout-emphasized text-secondary transition-colors duration-150 hover:bg-quinary hover:text-primary"
        aria-pressed={showHidden}
        onClick={toggleHidden}
      >
        {showHidden ? <Eye size={15} strokeWidth={2} /> : <EyeOff size={15} strokeWidth={2} />}
        {showHidden ? 'Showing hidden' : 'Show hidden'}
        <span className="rounded-[8px] bg-quaternary px-1.5 py-0.5 type-subhead-emphasized tabular-nums">
          {hiddenCount}
        </span>
      </button>
    ) : undefined;

  return (
    <>
      <PageHeader title={title} actions={hiddenToggle} />
      {!visibleGrid.length && !tracks.length && (
        <EmptyState
          title={isPlaylists && hiddenCount > 0 && !showHidden ? 'All playlists are hidden' : 'Nothing here yet'}
          detail={isPlaylists && hiddenCount > 0 && !showHidden ? 'Use Show hidden to bring them back.' : undefined}
        />
      )}
      {visibleGrid.length > 0 && (
        <ul className={seeAllGrid} data-wide={visibleGrid.every((i) => i.wide) || undefined}>
          {visibleGrid.map((item, i) => {
            const hiddenItem = isPlaylists && item.kind === 'playlist' && isPlaylistHidden(hidden, 'youtube', item.id);
            const visibilityAction =
              isPlaylists && item.kind === 'playlist' ? (
                <button
                  type="button"
                  className={`grid size-7 place-items-center rounded-full bg-thin-material text-white transition-[opacity,background-color] duration-150 [backdrop-filter:saturate(180%)_blur(16px)] hover:bg-key-bg focus-visible:opacity-100 focus-visible:[backdrop-filter:saturate(180%)_blur(16px)] ${
                    hiddenItem
                      ? 'opacity-100'
                      : 'pointer-events-none opacity-0 group-hover/art:pointer-events-auto group-hover/art:opacity-100 group-hover/art:[backdrop-filter:saturate(180%)_blur(16px)]'
                  }`}
                  aria-label={hiddenItem ? `Show ${item.title}` : `Hide ${item.title}`}
                  title={hiddenItem ? 'Show playlist' : 'Hide playlist'}
                  onClick={() => (hiddenItem ? restore(item) : hideWithUndo(item))}
                >
                  {hiddenItem ? <Eye size={15} strokeWidth={1.9} /> : <EyeOff size={15} strokeWidth={1.9} />}
                </button>
              ) : undefined;
            return (
              <li
                key={`${item.id}-${i}`}
                className={hiddenItem ? 'opacity-45 transition-opacity duration-150 hover:opacity-100 focus-within:opacity-100' : undefined}
              >
                {item.kind === 'artist' ? (
                  <CircleLockup item={item} />
                ) : item.wide ? (
                  <VideoLockup item={item} />
                ) : (
                  <SquareLockup item={item} action={visibilityAction} />
                )}
              </li>
            );
          })}
        </ul>
      )}
      {tracks.length > 0 && (
        <div className={seeAllTracks}>
          <TrackList
            tracks={tracks}
            variant="playlist"
            source={{ title, type: 'library', id: section }}
            onNearEnd={
              library.hasNextPage && !library.isFetchingNextPage && !library.isFetchNextPageError
                ? () => void library.fetchNextPage()
                : undefined
            }
          />
        </div>
      )}
      {grid.length > 0 && <div ref={loadMore} aria-hidden="true" />}
      {library.isFetchNextPageError && <LoadMoreError onRetry={() => void library.fetchNextPage()} />}
    </>
  );
}
