import { Eye, EyeOff } from 'lucide-react';
import { useSearchParams } from 'react-router';
import { PageHeader } from '@/components/PageHeader';
import { SquareLockup } from '@/components/music/Lockups';
import { EmptyState, LoadError, NeedsExtension, stateStyles } from '@/components/music/States';
import type { MusicItem } from '@/data/music/types';
import { useSpotifyPlaylists } from '@/data/spotify/queries';
import { useExtension } from '@/extension/useExtension';
import { openSpotifySignIn, useRefreshSpotifyAuth, useSetSpotifyConnected, useSpotifyAuth } from '@/extension/useSpotifyAuth';
import {
  isPlaylistHidden,
  playlistVisibilityKey,
  useHiddenPlaylists,
} from '@/state/hiddenPlaylists';
import { toast } from '@/state/toast';
import { PlainSkeleton } from '@/skeletons/PageSkeletons';
import { seeAllGrid } from './pageStyles';

/**
 * The signed-in Spotify account's playlists (SpotifyLibraryScreen): this page
 * is only the way in; a playlist opens as an ordinary playlist page whose
 * songs are matched to YouTube Music.
 */
export default function SpotifyPage() {
  const extension = useExtension();
  const auth = useSpotifyAuth();
  const playlists = useSpotifyPlaylists();
  const connect = useSetSpotifyConnected();
  const retry = useRefreshSpotifyAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const hidden = useHiddenPlaylists((s) => s.hidden);
  const hidePlaylist = useHiddenPlaylists((s) => s.hide);
  const showPlaylist = useHiddenPlaylists((s) => s.show);
  const showHidden = searchParams.get('hidden') === '1';

  if (extension.state === 'missing') return <NeedsExtension what="your Spotify playlists" />;
  if (auth.state === 'checking') return <PlainSkeleton />;
  if (auth.state === 'unavailable') {
    return (
      <>
        <PageHeader title="Spotify" />
        <EmptyState title="Update the extension" detail="This version of the BitChord extension doesn’t include Spotify yet." />
      </>
    );
  }
  const state = auth.auth;
  if (!state.signedIn) {
    const [title, detail, action] = !state.browserSignedIn
      ? ['Sign in to Spotify', 'BitChord uses the Spotify account this browser is signed in to, through the extension.', 'Sign In']
      : !state.connected
        ? ['Spotify is disconnected', 'You’re signed in to Spotify in this browser. Connect to see your playlists here.', 'Connect']
        : ['Couldn’t read your Spotify account', state.problem ?? 'Spotify didn’t answer.', 'Try Again'];
    return (
      <>
        <PageHeader title="Spotify" />
        <div className={stateStyles.state}>
          <p className={stateStyles.title}>{title}</p>
          <p className={stateStyles.detail}>{detail}</p>
          <button
            className={stateStyles.button}
            disabled={connect.isPending || retry.isPending}
            onClick={() =>
              !state.browserSignedIn ? openSpotifySignIn() : !state.connected ? connect.mutate(true) : retry.mutate()
            }
          >
            {action}
          </button>
        </div>
      </>
    );
  }
  if (playlists.isError && !playlists.data) return <LoadError error={playlists.error} onRetry={() => void playlists.refetch()} />;
  if (!playlists.data) return <PlainSkeleton />;

  const items: MusicItem[] = playlists.data.map((p) => ({
    kind: 'spotify-playlist',
    id: p.id,
    title: p.name,
    subtitle: p.owner ?? 'Spotify',
    artists: [],
    album: null,
    thumbnail: p.imageUrl,
    wide: false,
    durationSec: null,
    explicit: false,
  }));
  const hiddenCount = items.filter((item) => isPlaylistHidden(hidden, 'spotify', item.id)).length;
  const visibleItems = showHidden
    ? items
    : items.filter((item) => !isPlaylistHidden(hidden, 'spotify', item.id));
  const toggleHidden = () => {
    const next = new URLSearchParams(searchParams);
    if (showHidden) next.delete('hidden');
    else next.set('hidden', '1');
    setSearchParams(next, { replace: true });
  };
  const hideWithUndo = (item: MusicItem) => {
    const key = playlistVisibilityKey('spotify', item.id);
    hidePlaylist(key);
    toast(`Hidden “${item.title}”`, { label: 'Undo', run: () => showPlaylist(key) });
  };
  const restore = (item: MusicItem) => {
    showPlaylist(playlistVisibilityKey('spotify', item.id));
    toast(`Restored “${item.title}”`);
  };
  return (
    <>
      <PageHeader
        title="Spotify"
        actions={
          hiddenCount > 0 || showHidden ? (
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
          ) : undefined
        }
      />
      {!visibleItems.length && (
        <EmptyState
          title={hiddenCount > 0 && !showHidden ? 'All playlists are hidden' : 'No playlists yet'}
          detail={hiddenCount > 0 && !showHidden ? 'Use Show hidden to bring them back.' : undefined}
        />
      )}
      <ul className={seeAllGrid}>
        {visibleItems.map((item) => {
          const hiddenItem = isPlaylistHidden(hidden, 'spotify', item.id);
          return (
            <li
              key={item.id}
              className={hiddenItem ? 'opacity-45 transition-opacity duration-150 hover:opacity-100 focus-within:opacity-100' : undefined}
            >
              <SquareLockup
                item={item}
                action={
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
                }
              />
            </li>
          );
        })}
      </ul>
    </>
  );
}
