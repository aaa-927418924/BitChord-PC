import { BarChart3, ChevronLeft, ChevronRight, Copy, Play, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router';
import { Artwork } from '@/components/music/Artwork';
import type { Track } from '@/data/music/types';
import { sizedArtwork } from '@/lib/artwork';
import { useArtworkColor } from '@/lib/artworkColor';
import {
  formatDay,
  formatListening,
  formatMinutes,
  formatPeakHour,
  peakHourIndex,
  REPLAY_PERIODS,
  summarizeListening,
  type ReplayPeriod,
  type ReplayRanked,
  type ReplaySummary,
} from '@/lib/replay';
import { combinedListeningData } from '@/state/replaySync';
import { removeTrackFromReplay, useListeningRevision } from '@/state/listeningStats';
import { usePlayer } from '@/state/player';
import { copyText, toast } from '@/state/toast';

type StoryPage = 'intro' | 'minutes' | 'artists' | 'songs' | 'albums' | 'habits' | 'summary';

const STORY_PAGES: StoryPage[] = ['intro', 'minutes', 'artists', 'songs', 'albums', 'habits', 'summary'];

const glass = 'rounded-[20px] bg-white/[0.065] ring-1 ring-white/10 backdrop-blur-xl';

function memberSince(since: string | null): string | null {
  if (!since) return null;
  const [year, month] = since.split('-');
  if (!year || !month) return since;
  return `${month}/${year.slice(-2)}`;
}

function replayCards(summary: ReplaySummary) {
  const topSong = summary.songs[0];
  const cards: { label: string; value: string; detail: string; art: string | null; page: StoryPage }[] = [
    {
      label: 'Minutes listened',
      value: formatMinutes(summary.minutes),
      detail: `${summary.totalPlays} plays · ${summary.label}`,
      art: topSong?.art ?? null,
      page: 'minutes',
    },
  ];
  const artist = summary.artists[0];
  if (artist) {
    cards.push({
      label: 'Top artist',
      value: artist.name,
      detail: `${formatListening(artist.ms)} · ${artist.plays} plays`,
      art: artist.art ?? topSong?.art ?? null,
      page: 'artists',
    });
  }
  if (topSong) {
    cards.push({
      label: 'Top song',
      value: topSong.title,
      detail: `${topSong.artist} · ${topSong.plays} plays`,
      art: topSong.art,
      page: 'songs',
    });
  }
  const album = summary.albums[0];
  if (album) {
    cards.push({
      label: 'Top album',
      value: album.name,
      detail: `${formatListening(album.ms)} · ${album.plays} plays`,
      art: album.art ?? topSong?.art ?? null,
      page: 'albums',
    });
  }
  return cards;
}

function CreditCard({
  card,
  since,
  onClick,
}: {
  card: { label: string; value: string; detail: string; art: string | null; page: StoryPage };
  since: string | null;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group relative aspect-[1.586/1] w-[284px] flex-none overflow-hidden rounded-[18px] text-left text-white shadow-[0_12px_36px_rgb(0_0_0/0.35)] ring-1 ring-white/15 transition-transform duration-200 hover:scale-[1.02] focus-visible:ring-2 focus-visible:ring-white/60 max-sm:w-[250px]"
    >
      {card.art ? (
        <img
          src={sizedArtwork(card.art, 544)}
          alt=""
          referrerPolicy="no-referrer"
          draggable={false}
          className="absolute inset-0 size-full object-cover opacity-45 transition-transform duration-500 group-hover:scale-105"
        />
      ) : (
        <div className="absolute inset-0 bg-[linear-gradient(135deg,#41365f,#1d1a2a_60%,#30222e)]" />
      )}
      <div className="absolute inset-0 bg-[linear-gradient(180deg,rgb(0_0_0/0.18),rgb(0_0_0/0.58)_68%,rgb(0_0_0/0.82))]" />
      <div className="relative flex size-full flex-col justify-between p-4">
        <div className="flex items-center justify-between gap-3 type-[600_10px/13px] uppercase tracking-[0.12em] text-white/75">
          <span>BitChord</span>
          <span className="truncate">{card.label}</span>
        </div>
        <div className="min-w-0">
          <div className="line-clamp-2 font-mono text-[25px] leading-[1.08] font-bold tracking-[-0.02em] max-sm:text-[22px]">
            {card.value}
          </div>
          <div className="mt-1.5 truncate type-caption-1 text-white/75">{card.detail}</div>
        </div>
        <div className="flex items-center justify-between type-[600_10px/13px] uppercase tracking-[0.08em] text-white/70">
          <span>You</span>
          {since && <span>{since}</span>}
        </div>
      </div>
    </button>
  );
}

function ChartCard({
  title,
  children,
  className = '',
}: {
  title: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`${glass} min-w-0 p-4 sm:p-5 ${className}`}>
      <h2 className="mb-3 type-title-2-emphasized text-white">{title}</h2>
      {children}
    </section>
  );
}

function RankedRow({
  rank,
  title,
  subtitle,
  art,
  ms,
  plays,
  circular = false,
  onClick,
  onRemove,
}: {
  rank: number;
  title: string;
  subtitle?: string | null;
  art: string | null;
  ms: number;
  plays?: number;
  circular?: boolean;
  onClick?: () => void;
  /** When set, a remove button appears on hover/focus (used by Top songs). */
  onRemove?: () => void;
}) {
  const inner = (
    <>
      <span className="w-6 flex-none text-right font-mono text-[12px] tabular-nums text-white/45">{rank}</span>
      <span className="size-11 flex-none overflow-hidden rounded-[7px]">
        <Artwork src={art} displayWidth={44} radius={circular ? '50%' : '7px'} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate type-body-emphasized text-white">{title}</span>
        <span className="block truncate type-callout text-white/55">
          {subtitle}
          {subtitle && plays != null ? ' · ' : ''}
          {plays != null ? `${plays} ${plays === 1 ? 'play' : 'plays'}` : ''}
        </span>
      </span>
      <span className="flex-none font-mono text-[11px] tabular-nums text-white/55">{formatListening(ms)}</span>
    </>
  );
  return (
    <div className="group flex w-full items-center gap-1 rounded-[12px] px-2 py-1.5 transition-colors duration-150 hover:bg-white/[0.07] focus-within:bg-white/[0.07]">
      {onClick ? (
        <button type="button" className="flex min-w-0 flex-1 items-center gap-3 text-left" onClick={onClick}>
          {inner}
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-3">{inner}</div>
      )}
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${title} from Replay`}
          title="Remove from Replay"
          className="grid size-7 flex-none place-items-center rounded-full text-white/50 opacity-0 transition-[opacity,background-color,color] duration-150 hover:bg-white/10 hover:text-white focus-visible:opacity-100 group-hover:opacity-100"
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
        >
          <Trash2 size={14} />
        </button>
      )}
    </div>
  );
}

function ListeningPattern({ summary }: { summary: ReplaySummary }) {
  const peak = peakHourIndex(summary.hourOfDay);
  const max = Math.max(...summary.hourOfDay, 1);
  return (
    <section className={`${glass} p-5 sm:p-6`}>
      <h2 className="type-title-2-emphasized text-white">Your listening pattern</h2>
      <div className="mt-4 grid grid-cols-3 gap-3">
        {[
          ['Songs', summary.distinctSongs],
          ['Artists', summary.distinctArtists],
          ['Albums', summary.distinctAlbums],
        ].map(([label, value]) => (
          <div key={label} className="rounded-[14px] bg-white/[0.07] px-3 py-3.5 text-center ring-1 ring-white/10">
            <div className="type-title-1-emphasized text-white">{formatMinutes(Number(value))}</div>
            <div className="mt-0.5 type-subhead-emphasized uppercase tracking-[0.08em] text-white/50">{label}</div>
          </div>
        ))}
      </div>
      <div className="mt-5 flex h-20 items-end gap-[3px]" aria-hidden="true">
        {summary.hourOfDay.map((ms, hour) => (
          <div key={hour} className="flex h-full min-w-0 flex-1 items-end">
            <span
              className={`w-full rounded-t-[3px] ${hour === peak ? 'bg-key' : 'bg-white/25'}`}
              style={{ height: `${Math.max(3, Math.round((ms / max) * 100))}%` }}
            />
          </div>
        ))}
      </div>
      <div className="mt-1.5 flex justify-between type-[500_10px/13px] text-white/40">
        <span>12 AM</span>
        <span>6 AM</span>
        <span>12 PM</span>
        <span>6 PM</span>
        <span>11 PM</span>
      </div>
      <div className="mt-4 flex flex-col gap-1.5">
        {peak != null && (
          <p className="type-callout text-white/60">You listen most around {formatPeakHour(peak)}.</p>
        )}
        {summary.busiestDay && summary.busiestDayMs > 0 && (
          <p className="type-callout text-white/60">
            Your biggest day was {formatDay(summary.busiestDay)} with {formatListening(summary.busiestDayMs)} of listening.
          </p>
        )}
      </div>
    </section>
  );
}

function StoryOverlay({
  summary,
  start,
  onClose,
}: {
  summary: ReplaySummary;
  start: StoryPage;
  onClose: () => void;
}) {
  const topSong = summary.songs[0] ?? null;
  const topArtist = summary.artists[0] ?? null;
  const topAlbum = summary.albums[0] ?? null;
  const pages = useMemo(
    () => STORY_PAGES.filter((page) => page !== 'albums' || summary.albums.length > 0),
    [summary.albums.length],
  );
  const [index, setIndex] = useState(() => Math.max(0, pages.indexOf(start)));
  const page = pages[Math.min(index, pages.length - 1)] ?? 'intro';
  const tint = useArtworkColor(topSong?.art ?? null);
  const glow = tint?.accent ?? tint?.background ?? '#7a5cff';

  const step = (delta: number) => setIndex((i) => Math.max(0, Math.min(pages.length - 1, i + delta)));

  useEffect(() => {
    if (index >= pages.length - 1) return;
    const timer = setTimeout(() => setIndex((i) => Math.min(pages.length - 1, i + 1)), 4200);
    return () => clearTimeout(timer);
  }, [index, pages.length]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      else if (event.key === 'ArrowRight' || event.key === ' ') {
        event.preventDefault();
        setIndex((i) => Math.min(pages.length - 1, i + 1));
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setIndex((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, pages.length]);

  const headline = (() => {
    switch (page) {
      case 'intro':
        return <>This is your <b>Replay</b> — the music you actually played.</>;
      case 'minutes':
        return <>You listened to <b>{formatMinutes(summary.minutes)} minutes</b> of music.</>;
      case 'songs':
        return <>You played <b>{summary.totalPlays} songs</b>, one was your anthem.</>;
      case 'artists':
        return <>There was one <b>artist</b> you never got tired of.</>;
      case 'albums':
        return <>One <b>album</b> you kept coming back to.</>;
      case 'habits':
        return <>You got through <b>{summary.distinctSongs} songs</b> by <b>{summary.distinctArtists} artists</b>.</>;
      case 'summary':
        return <>That was <b>{summary.label}</b>.</>;
    }
  })();

  const body = (() => {
    switch (page) {
      case 'intro':
      case 'summary':
        return topSong ? (
          <div className="flex flex-col items-center gap-3 text-center">
            <div className="w-40 overflow-hidden rounded-[14px] shadow-2xl">
              <Artwork src={topSong.art} displayWidth={160} radius="14px" />
            </div>
            {page === 'summary' && (
              <div className="type-callout text-white/70">
                {formatMinutes(summary.minutes)} minutes · {summary.totalPlays} plays
              </div>
            )}
          </div>
        ) : null;
      case 'minutes':
        return (
          <div className="text-center font-mono text-[clamp(64px,11vh,116px)] leading-none font-bold text-white">
            {formatMinutes(summary.minutes)}
          </div>
        );
      case 'songs':
        return topSong ? (
          <div className="flex flex-col items-center gap-3 text-center">
            <div className="w-40 overflow-hidden rounded-[14px] shadow-2xl">
              <Artwork src={topSong.art} displayWidth={160} radius="14px" />
            </div>
            <div>
              <div className="type-title-1-emphasized text-white">{topSong.title}</div>
              <div className="type-body text-white/70">{topSong.artist}</div>
            </div>
          </div>
        ) : null;
      case 'artists':
        return topArtist ? (
          <div className="flex flex-col items-center gap-4 text-center">
            <div className="size-32 overflow-hidden rounded-full shadow-2xl">
              <Artwork src={topArtist.art} displayWidth={128} radius="50%" />
            </div>
            <div>
              <div className="text-[clamp(28px,5vh,42px)] leading-tight font-bold text-white">{topArtist.name}</div>
              <div className="type-callout text-white/65">{formatListening(topArtist.ms)} listened</div>
            </div>
          </div>
        ) : null;
      case 'albums':
        return topAlbum ? (
          <div className="flex flex-col items-center gap-3 text-center">
            <div className="w-40 overflow-hidden rounded-[14px] shadow-2xl">
              <Artwork src={topAlbum.art} displayWidth={160} radius="14px" />
            </div>
            <div>
              <div className="type-title-1-emphasized text-white">{topAlbum.name}</div>
              <div className="type-body text-white/70">{topAlbum.sub}</div>
            </div>
          </div>
        ) : null;
      case 'habits': {
        const peak = peakHourIndex(summary.hourOfDay);
        return (
          <div className="flex flex-col gap-2 text-center">
            <div className="type-title-1-emphasized text-white">{summary.distinctSongs} songs</div>
            <div className="type-title-2-emphasized text-white">{summary.distinctArtists} artists</div>
            {summary.distinctAlbums > 0 && (
              <div className="type-title-2-emphasized text-white">{summary.distinctAlbums} albums</div>
            )}
            {peak != null && (
              <div className="mt-2 type-title-3 text-white/75">Loudest around {formatPeakHour(peak)}</div>
            )}
          </div>
        );
      }
    }
  })();

  return createPortal(
    <div
      className="fixed inset-0 z-[calc(var(--z-modal)+1)] grid place-items-center bg-black/92 px-4 py-4 backdrop-blur-xl"
      role="dialog"
      aria-modal="true"
      aria-label="Replay stories"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="relative flex h-[min(88vh,780px)] aspect-[9/16] max-w-full flex-col overflow-hidden rounded-[22px] text-white shadow-[0_30px_90px_rgb(0_0_0/0.65)] ring-1 ring-white/15">
        {topSong?.art && (
          <img
            src={sizedArtwork(topSong.art, 544)}
            alt=""
            referrerPolicy="no-referrer"
            className="absolute inset-0 size-full scale-110 object-cover opacity-55 blur-2xl"
            aria-hidden="true"
          />
        )}
        <div
          className="absolute inset-0"
          style={{ background: `linear-gradient(165deg, color-mix(in srgb, ${glow} 55%, #0d0b16) 0%, rgb(12 10 18 / 0.86) 58%, rgb(8 8 12 / 0.95) 100%)` }}
        />
        <div className="relative flex flex-1 flex-col p-5">
          <div className="flex items-center gap-1.5 pt-1" aria-hidden="true">
            {pages.map((item, i) => (
              <span key={item} className="h-[3px] flex-1 overflow-hidden rounded-full bg-white/25">
                <span
                  key={`${index}-${i}`}
                  className={`block h-full origin-left rounded-full bg-white ${
                    i < index ? 'w-full' : i === index ? 'animate-[replay-story-progress_4.2s_linear_forwards]' : 'w-0'
                  }`}
                />
              </span>
            ))}
          </div>
          <button
            type="button"
            className="absolute top-7 right-4 z-10 grid size-8 place-items-center rounded-full bg-black/35 text-white/90 backdrop-blur-md hover:bg-black/55"
            aria-label="Close Replay stories"
            onClick={onClose}
          >
            <X size={17} />
          </button>
          <div className="mt-8 type-[600_10px/13px] uppercase tracking-[0.18em] text-white/60">BitChord Replay</div>
          <div className="mt-2 max-w-[92%] type-[700_24px/30px] text-white">{headline}</div>
          <div className="flex min-h-0 flex-1 items-center justify-center py-4">{body}</div>
          <button
            type="button"
            className="flex w-full items-center justify-center gap-2 rounded-pill bg-white/15 py-3 type-body-emphasized text-white backdrop-blur-md transition-colors hover:bg-white/25"
            onClick={() => {
              const text = `BitChord Replay (${summary.label}): ${formatMinutes(summary.minutes)} minutes, ${summary.totalPlays} plays. Top song: ${topSong?.title ?? '—'}. Top artist: ${topArtist?.name ?? '—'}.`;
              void copyText(text, 'Replay summary copied');
            }}
          >
            <Copy size={15} />
            Copy summary
          </button>
        </div>
        <button
          type="button"
          aria-label="Previous story"
          className={`absolute inset-y-0 left-0 z-[5] flex w-1/4 items-center justify-start pl-2 text-white/0 transition-colors hover:text-white/70 ${index <= 0 ? 'pointer-events-none' : ''}`}
          onClick={() => step(-1)}
        >
          <ChevronLeft size={22} />
        </button>
        <button
          type="button"
          aria-label="Next story"
          className={`absolute inset-y-0 right-0 z-[5] flex w-1/4 items-center justify-end pr-2 text-white/0 transition-colors hover:text-white/70 ${index >= pages.length - 1 ? 'pointer-events-none' : ''}`}
          onClick={() => step(1)}
        >
          <ChevronRight size={22} />
        </button>
      </div>
    </div>,
    document.body,
  );
}

/** Replay: listening stats from this device and synced BitChord peers, cards, charts and stories. */
export default function ReplayPage() {
  const navigate = useNavigate();
  const revision = useListeningRevision((s) => s.revision);
  const [period, setPeriod] = useState<ReplayPeriod>('thisYear');
  const [story, setStory] = useState<StoryPage | null>(null);
  const summary = useMemo(() => summarizeListening(combinedListeningData(), period), [period, revision]);
  const topSong = summary.songs[0] ?? null;
  const since = memberSince(summary.since);
  const cards = replayCards(summary);

  const playSong = (index: number) => {
    const tracks: Track[] = summary.songs.map((song) => ({
      videoId: song.id,
      title: song.title,
      artists: song.artist ? [{ name: song.artist, id: song.artistId }] : [],
      album: song.album ? { name: song.album, id: song.albumId } : null,
      durationSec: null,
      explicit: false,
      thumbnail: song.art,
      index: null,
      plays: null,
    }));
    usePlayer.getState().playTracks(tracks, Math.max(0, Math.min(index, tracks.length - 1)), { title: 'Replay', type: 'other' });
  };

  const openRanked = (row: ReplayRanked, kind: 'artist' | 'album') => {
    if (kind === 'artist' && row.browseId?.startsWith('UC')) {
      navigate(`/artist/${encodeURIComponent(row.browseId)}`);
      return;
    }
    if (kind === 'album' && (row.browseId?.startsWith('MPREb') || row.browseId?.startsWith('OLAK'))) {
      navigate(`/album/${encodeURIComponent(row.browseId)}`);
      return;
    }
    navigate(`/search?q=${encodeURIComponent(kind === 'artist' ? row.name : `${row.name} ${row.sub ?? ''}`.trim())}`);
  };

  const copySummary = () => {
    const text = [
      `My BitChord Replay (${summary.label})`,
      `${formatMinutes(summary.minutes)} minutes · ${summary.totalPlays} plays`,
      topSong ? `Top song: ${topSong.title} — ${topSong.artist}` : null,
      summary.artists[0] ? `Top artist: ${summary.artists[0].name}` : null,
      summary.albums[0] ? `Top album: ${summary.albums[0].name}` : null,
    ]
      .filter(Boolean)
      .join('\n');
    void copyText(text, 'Replay summary copied');
  };

  return (
    <div className="relative min-h-full pb-16 text-white">
      <div className="mx-auto max-w-[1120px] px-(--body-gutter) pt-8">
        <header className="flex flex-wrap items-end gap-x-6 gap-y-4">
          <div className="min-w-0 flex-1">
            <h1 className="type-header-emphasized tracking-[-0.02em] text-white">Replay</h1>
            <p className="mt-1 type-title-3 text-white/60">{summary.label}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-0.5 rounded-[13px] bg-white/10 p-1 ring-1 ring-white/10" role="group" aria-label="Replay period">
              {REPLAY_PERIODS.map((item) => {
                const active = period === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setPeriod(item.value)}
                    className={`rounded-[10px] px-3 py-1.5 type-callout-emphasized transition-colors duration-150 ${
                      active ? 'bg-white text-black shadow-sm' : 'text-white/70 hover:text-white'
                    }`}
                  >
                    {item.chip}
                  </button>
                );
              })}
            </div>
          </div>
        </header>

        {summary.songs.length === 0 ? (
          <section className={`${glass} mt-8 flex flex-col items-center gap-3 px-6 py-16 text-center`}>
            <div className="grid size-16 place-items-center rounded-full bg-white/10">
              <BarChart3 size={28} className="text-white/80" />
            </div>
            <h2 className="type-title-1-emphasized text-white">Your Replay is growing</h2>
            <p className="max-w-[420px] type-body-tall text-white/60">
              {period === 'thisWeek'
                ? 'Nothing from this week yet. Play a few songs and it will fill in.'
                : period === 'thisMonth'
                  ? 'There isn’t much from this month yet. Play a few songs and it will fill in.'
                  : 'Play a few songs and this page will fill in with minutes, top tracks and artists — counted on this device and connected BitChord devices.'}
            </p>
          </section>
        ) : (
          <>
            <div className="mt-6 flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                className="inline-flex h-10 items-center gap-2 rounded-pill bg-white px-5 type-body-emphasized text-black transition-transform duration-150 hover:scale-[1.02] focus-visible:ring-2 focus-visible:ring-white/60"
                onClick={() => setStory('intro')}
              >
                <Play size={16} fill="currentColor" />
                Play your Replay
              </button>
              <button
                type="button"
                className="inline-flex h-10 items-center gap-2 rounded-pill bg-white/10 px-4 type-body-emphasized text-white ring-1 ring-white/12 transition-colors duration-150 hover:bg-white/15"
                onClick={copySummary}
              >
                <Copy size={15} />
                Copy summary
              </button>
            </div>

            <div className="-mx-(--body-gutter) mt-5 flex gap-3 overflow-x-auto px-(--body-gutter) pb-3">
              {cards.map((card) => (
                <CreditCard key={card.label} card={card} since={since} onClick={() => setStory(card.page)} />
              ))}
            </div>

            <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
              <ChartCard title="Top songs">
                <div className="flex flex-col gap-0.5">
                  {summary.songs.map((song, index) => (
                    <RankedRow
                      key={song.id}
                      rank={index + 1}
                      title={song.title}
                      subtitle={song.artist}
                      art={song.art}
                      ms={song.ms}
                      plays={song.plays}
                      onClick={() => playSong(index)}
                      onRemove={() => {
                        removeTrackFromReplay(song.id);
                        toast(`Removed “${song.title}” from Replay`);
                      }}
                    />
                  ))}
                </div>
              </ChartCard>

              <div className="flex min-w-0 flex-col gap-5">
                <ChartCard title="Top artists">
                  <div className="flex flex-col gap-0.5">
                    {summary.artists.map((artist, index) => (
                      <RankedRow
                        key={artist.id}
                        rank={index + 1}
                        title={artist.name}
                        subtitle={artist.sub !== artist.name ? artist.sub : null}
                        art={artist.art}
                        ms={artist.ms}
                        plays={artist.plays}
                        circular
                        onClick={() => openRanked(artist, 'artist')}
                      />
                    ))}
                  </div>
                </ChartCard>

                {summary.albums.length > 0 && (
                  <ChartCard title="Top albums">
                    <div className="flex flex-col gap-0.5">
                      {summary.albums.slice(0, 5).map((album, index) => (
                        <RankedRow
                          key={album.id}
                          rank={index + 1}
                          title={album.name}
                          subtitle={album.sub}
                          art={album.art}
                          ms={album.ms}
                          plays={album.plays}
                          onClick={() => openRanked(album, 'album')}
                        />
                      ))}
                    </div>
                  </ChartCard>
                )}
              </div>
            </div>

            <div className="mt-5">
              <ListeningPattern summary={summary} />
            </div>
          </>
        )}
      </div>

      {story && summary.songs.length > 0 && (
        <StoryOverlay summary={summary} start={story} onClose={() => setStory(null)} />
      )}
    </div>
  );
}
