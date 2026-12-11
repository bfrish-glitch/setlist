import { useEffect, useMemo, useRef, useState } from 'react';
import type { Playlist, Track } from '../types';
import { usePlaylists } from '../store/playlists';
import { useGroup } from '../group/group';
import { player, usePlayer } from '../player/engine';
import { playable } from '../sources';
import { fmt } from './common';
import { CommentsSheet, SocialBar } from './Social';
import { MissedSheet } from './Missed';
import { SetupCard } from './SetupCard';
import { SwapSheet } from './SwapSheet';
import { favorites } from '../social/favorites';
import { castVote, names, tally } from '../social/social';
import { AddToPlaylist } from './AddToPlaylist';
import { hasFullShow, playFullShow } from '../player/fullShow';

type Tab = 'a' | 'rewind' | 'b' | 'favs';

/** Ticket-stub colors, cycled down the list: cream, faded rose, mustard, sage. */
const STUBS = [
  { bg: '#E8D9BE', ink: '#A8543A', dash: '#CDB995' },
  { bg: '#E6C7C8', ink: '#8A3A4A', dash: '#CBA3A8' },
  { bg: '#E8D49A', ink: '#7A5A16', dash: '#CDB46F' },
  { bg: '#CCD5BC', ink: '#4A5E3A', dash: '#A9B89A' },
];
const STRIPE = ['#D9824A', '#C77A8A', '#D8B65C', '#A9B89A', '#E8D9BE'];

/** "2026-11-20 · Madison Square Garden" → { date: "11/20", place: "Madison Square Garden" } */
function splitSubtitle(t: Track) {
  const parts = (t.subtitle ?? '').split(' · ');
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(parts[0] ?? '');
  if (!m) return { date: '', place: t.subtitle ?? '' };
  return { date: `${+m[2]}/${+m[3]}`, place: parts.slice(1).join(' · ') };
}

const duration = (t: Track) => (t.endSec && t.startSec != null ? t.endSec - t.startSec : t.durationSec);

export function ThisWeek({ onGoServices, onOpenQueue }: { onGoServices: () => void; onOpenQueue: () => void }) {
  const all = usePlaylists();
  const g = useGroup();
  const { queue, index, playing } = usePlayer();
  const weeks = useMemo(() => all.filter((p) => p.kind === 'weekly').sort((a, b) => b.createdAt - a.createdAt), [all]);
  const sideBs = useMemo(
    () => all.filter((p) => p.kind === 'discovery').sort((a, b) => b.createdAt - a.createdAt),
    [all],
  );
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [commentsFor, setCommentsFor] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [swapKey, setSwapKey] = useState<string | null>(null);
  const [favMode, setFavMode] = useState<'all' | 'mine'>('all');
  const [favOpen, setFavOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [tabPick, setTabPick] = useState<Tab | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>();
  const toast = (m: string, ms = 3000) => {
    setToastMsg(m);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastMsg(null), ms);
  };
  const fullShow = (t: Track) => {
    toast('Loading the full show…', 20000);
    void playFullShow(t).then((err) => {
      if (err) return toast(err, 4000);
      setToastMsg(null);
      onOpenQueue();
    });
  };
  const week: Playlist | undefined = weeks.find((w) => w.id === pickedId) ?? weeks[0];
  const nowKey = queue[index]?.key;

  if (!week) {
    return (
      <>
        <WeekHeader title="This Week" sub="The week’s best live jams, picked for you" />
        <SetupCard onGoServices={onGoServices} />
        <div className="empty-week">
          {g ? (
            <>
              <b>The first week is on its way.</b>
              <span>Setlist researches the week’s standout shows every Monday morning and posts them here.</span>
              {g.me.role === 'owner' && (
                <button className="link inline" onClick={onGoServices}>
                  Run it now from Weekly picks →
                </button>
              )}
            </>
          ) : (
            <>
              <b>Join your friends group to get the weekly picks.</b>
              <span>Type the group code from your invite under Friends.</span>
              <button className="link inline" onClick={onGoServices}>
                Go to Friends →
              </button>
            </>
          )}
        </div>
      </>
    );
  }

  const isLatest = week.id === weeks[0]?.id;
  // Side B (new bands) shows with the latest week only.
  const sideB = isLatest ? sideBs[0] : undefined;
  const favs = favorites(all, g?.me.id, favMode);
  const favTracks = favs.slice(0, favOpen ? 50 : 10).map((f) => f.track);
  const commentTrack = [...week.tracks, ...(sideB?.tracks ?? []), ...favTracks].find((t) => t.key === commentsFor);
  const total = week.tracks.reduce((n, t) => n + (duration(t) ?? 0), 0);
  // This Week in History gets its own section; Side A is the week's jams.
  const isHistory = (t: Track) => !!t.history || /^This Week in History ·/.test(t.note ?? '');
  const sideA = week.tracks.filter((t) => !isHistory(t));
  const history = week.tracks.filter(isHistory);
  // Jam of the week: one vote each per ticket (a segue run is one jam), open until next week drops.
  const ballotOpen = isLatest && !!g;
  const ballot = sideA.length && week.tracks.some((t) => t.social) ? ballotOf(sideA) : [];
  const vote = (t: Track) =>
    void castVote(t, ballot).catch((e: unknown) => toast(e instanceof Error ? e.message : 'Couldn’t save your vote'));

  // Tabs: one list at a time, each badged with what you haven't played yet.
  const heard = (t: Track) => !!g && (t.social?.listened ?? []).includes(g.me.id);
  const unheard = (tracks: Track[]) => groupRuns(tracks).filter((tk) => !tk.tracks.some(heard)).length;
  const newA = unheard(sideA);
  const newB = sideB ? unheard(sideB.tracks) : 0;
  const newRewind = history.length > 0 && !history.some(heard);
  const newFavs = favs.filter((f) => !heard(f.track)).length;
  const tabs: { id: Tab; label: string; badge?: string }[] = [
    { id: 'a', label: 'Side A', badge: newA ? String(newA) : undefined },
    ...(history.length
      ? [
          {
            id: 'rewind' as const,
            label: 'Rewind',
            badge: newRewind ? 'New' : undefined,
          },
        ]
      : []),
    ...(sideB
      ? [
          {
            id: 'b' as const,
            label: 'Side B',
            badge: newB ? String(newB) : undefined,
          },
        ]
      : []),
    ...(g
      ? [
          {
            id: 'favs' as const,
            label: 'Favorites',
            badge: newFavs ? String(newFavs) : undefined,
          },
        ]
      : []),
  ];
  // Open on whatever dropped most recently that you haven't heard (Side B lands Thursdays, after Monday's Side A).
  const drops = [
    { id: 'a' as Tab, at: week.createdAt, fresh: newA > 0 },
    ...(sideB ? [{ id: 'b' as Tab, at: sideB.createdAt, fresh: newB > 0 }] : []),
  ].sort((x, y) => y.at - x.at);
  const defaultTab = (drops.find((d) => d.fresh) ?? drops[0]).id;
  const tab: Tab = tabPick && tabs.some((t) => t.id === tabPick) ? tabPick : defaultTab;

  return (
    <>
      <WeekHeader
        title={isLatest ? 'This Week' : week.name.replace(/^Week of /, '')}
        sub={`${week.name} · ${week.tracks.length} song${week.tracks.length === 1 ? '' : 's'}${total ? ` · ${fmt(total)}` : ''}`}
      />
      <SetupCard onGoServices={onGoServices} />
      <div className="week-tabs" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            className={tab === t.id ? 'on' : ''}
            onClick={() => setTabPick(t.id)}
          >
            {t.label}
            {t.badge ? <span className="tab-badge">{t.badge}</span> : null}
          </button>
        ))}
      </div>

      {tab === 'a' && (
        <>
          <button className="play-side" disabled={!sideA.length} onClick={() => player.playQueue(sideA, 0)}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M7 4.5v15l13-7.5z" />
            </svg>
            Play side A
          </button>

          {ballot.length > 1 && (
            <JamOfWeek
              ballot={ballot}
              sideA={sideA}
              open={ballotOpen}
              members={g?.members.length ?? 0}
              onPlay={(t) => player.playQueue(sideA, sideA.indexOf(t))}
            />
          )}

          <StubList
            ballot={ballot.length > 1 ? { open: ballotOpen, onVote: vote, tracks: ballot } : undefined}
            onToast={toast}
            onFullShow={fullShow}
            tracks={sideA}
            nowKey={nowKey}
            playing={playing}
            onComments={setCommentsFor}
            onSwap={g?.me.role === 'owner' ? setSwapKey : undefined}
          />
          {swapKey && week.tracks.find((t) => t.key === swapKey) && (
            <SwapSheet
              week={week}
              track={week.tracks.find((t) => t.key === swapKey)!}
              onClose={() => setSwapKey(null)}
              toast={toast}
            />
          )}
          {g?.me.role === 'owner' && (
            <button className="link missed-btn" onClick={() => setMissing(true)}>
              ＋ It missed one
            </button>
          )}
          {missing && <MissedSheet week={week} onClose={() => setMissing(false)} />}
        </>
      )}

      {tab === 'rewind' && history.length > 0 && (
        <div className="history-sec">
          <div className="side-b-head">
            <div className="side-b-label history-label">Rewind</div>
            <h2 className="side-b-title history-title">This Week in History</h2>
            <div className="week-sub">
              {history[0].artist} · {historyWhen(history[0].subtitle)}
            </div>
          </div>
          <button className="play-side history-play" onClick={() => player.playQueue(history, 0)}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M7 4.5v15l13-7.5z" />
            </svg>
            Play the {(history[0].subtitle ?? '').slice(0, 4) || 'classic'} jam
          </button>
          <StubList
            onToast={toast}
            onFullShow={fullShow}
            tracks={history.map((t) => ({
              ...t,
              note: t.note?.replace(/^This Week in History · \d{4}: /, ''),
            }))}
            nowKey={nowKey}
            playing={playing}
            onComments={setCommentsFor}
            offset={5}
          />
        </div>
      )}

      {tab === 'b' && sideB && (
        <>
          <div className="side-b-head">
            <div className="side-b-label">Side B</div>
            <h2 className="side-b-title">New to Your Radar</h2>
            <div className="week-sub">
              {sideB.tracks.length} songs from {new Set(sideB.tracks.map((t) => t.artist)).size} new band
              {new Set(sideB.tracks.map((t) => t.artist)).size === 1 ? '' : 's'}
            </div>
          </div>
          <button className="play-side alt" onClick={() => player.playQueue(sideB.tracks, 0)}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M7 4.5v15l13-7.5z" />
            </svg>
            Play side B
          </button>
          <StubList
            onToast={toast}
            onFullShow={fullShow}
            tracks={sideB.tracks}
            nowKey={nowKey}
            playing={playing}
            onComments={setCommentsFor}
            offset={2}
          />
        </>
      )}

      {tab === 'favs' && g && (
        <div className="favs">
          <div className="side-b-head">
            <div className="side-b-label">All-time</div>
            <h2 className="side-b-title">Group Favorites</h2>
            <div className="week-sub">
              {favs.length} song{favs.length === 1 ? '' : 's'} {favMode === 'mine' ? 'you fired' : 'the group fired'},
              most fires first
            </div>
          </div>
          <div className="fav-controls">
            <span className="seg">
              <button className={favMode === 'all' ? 'on r1' : ''} onClick={() => setFavMode('all')}>
                Everyone
              </button>
              <button className={favMode === 'mine' ? 'on r1' : ''} onClick={() => setFavMode('mine')}>
                Just mine
              </button>
            </span>
            {favTracks.length > 0 && (
              <button
                className="play-side alt fav-play"
                onClick={() =>
                  player.playQueue(
                    favs.slice(0, 50).map((f) => f.track),
                    0,
                  )
                }
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M7 4.5v15l13-7.5z" />
                </svg>
                Play all
              </button>
            )}
          </div>
          {favTracks.length ? (
            <StubList
              onToast={toast}
              onFullShow={fullShow}
              tracks={favTracks}
              nowKey={nowKey}
              playing={playing}
              onComments={setCommentsFor}
              offset={4}
            />
          ) : (
            <div className="empty">Nothing yet. Tap the fire on a song you love and it lands here.</div>
          )}
          {favs.length > 10 && (
            <button className="link small-link fav-more" onClick={() => setFavOpen((v) => !v)}>
              {favOpen ? 'Show top 10' : `Show all ${Math.min(favs.length, 50)}`}
            </button>
          )}
        </div>
      )}

      {toastMsg && <div className="toast">{toastMsg}</div>}
      {commentsFor && commentTrack && <CommentsSheet track={commentTrack} onClose={() => setCommentsFor(null)} />}

      {weeks.length > 1 && (
        <div className="past">
          <h2>Past weeks</h2>
          <div className="list">
            {weeks
              .filter((w) => w.id !== week.id)
              .map((w) => (
                <button
                  key={w.id}
                  className="row nav"
                  onClick={() => {
                    setPickedId(w.id);
                    setTabPick(null);
                    window.scrollTo({ top: 0 });
                  }}
                >
                  <span className="track-text">
                    <span className="title">{w.id === weeks[0].id ? `This week · ${w.name}` : w.name}</span>
                    <span className="sub">
                      {winnerLine(w, w.id === weeks[0].id)}
                      {w.tracks.length} song{w.tracks.length === 1 ? '' : 's'} ·{' '}
                      {w.tracks
                        .map((t) => t.artist)
                        .filter((a, i, arr) => arr.indexOf(a) === i)
                        .slice(0, 3)
                        .join(', ')}
                    </span>
                  </span>
                </button>
              ))}
          </div>
        </div>
      )}
    </>
  );
}

/** Side A’s tickets, by their first song: that's the one a vote lands on. */
function ballotOf(sideA: Track[]) {
  return groupRuns(sideA).map((tk) => tk.tracks[0]);
}

/** Every song on a ticket, from its first one, so "Dark Star > St. Stephen" reads whole. */
function ticketTitle(first: Track, sideA: Track[]) {
  const tk = groupRuns(sideA).find((x) => x.tracks[0].key === first.key);
  return tk && tk.tracks.length > 1 ? tk.tracks.map((x) => x.title).join(' > ') : first.title;
}

/** "🏆 Dark Star · " for a past week whose vote is settled, nothing otherwise. */
function winnerLine(w: Playlist, open: boolean) {
  if (open) return null;
  const sideA = w.tracks.filter((t) => !t.history && !/^This Week in History ·/.test(t.note ?? ''));
  const { leaders } = tally(ballotOf(sideA));
  if (!leaders.length) return null;
  return `🏆 ${leaders.map((t) => ticketTitle(t, sideA)).join(' / ')} · `;
}

/**
 * The pinned card above Side A: while voting is open it shows who's leading
 * (or how to vote); once the next week is out it shows the winner.
 */
function JamOfWeek(props: {
  ballot: Track[];
  sideA: Track[];
  open: boolean;
  members: number;
  onPlay: (t: Track) => void;
}) {
  const { ballot, sideA, open, members, onPlay } = props;
  const { top, leaders, voters } = tally(ballot);
  if (!open && !leaders.length) return null;
  const turnout = `${voters}${members ? ` of ${members}` : ''} voted`;
  if (!leaders.length)
    return (
      <div className="jotw empty">
        <span className="jotw-label">Jam of the week</span>
        <span className="jotw-hint">
          Tap the ballot under your favorite jam. One vote each; it closes when next week drops.
        </span>
      </div>
    );
  const label = open
    ? leaders.length > 1
      ? 'Jam of the week · tied'
      : 'Jam of the week · leading'
    : 'Jam of the week';
  const first = leaders[0];
  return (
    <button
      className={`jotw ${open ? '' : 'won'}`}
      onClick={() => onPlay(first)}
      aria-label={`Play ${ticketTitle(first, sideA)}`}
    >
      <span className="jotw-trophy" aria-hidden="true">
        {open ? '🗳️' : '🏆'}
      </span>
      <span className="jotw-main">
        <span className="jotw-label">{label}</span>
        <span className="jotw-title">{leaders.map((t) => ticketTitle(t, sideA)).join(' / ')}</span>
        <span className="jotw-sub">
          {leaders.length > 1 ? [...new Set(leaders.map((t) => t.artist))].join(' / ') : first.artist} · {top} vote
          {top === 1 ? '' : 's'} · {turnout}
        </span>
        {leaders.length === 1 && (
          <span className="jotw-who">Picked by {names(first.social?.vote ?? []).join(', ')}</span>
        )}
      </span>
    </button>
  );
}

/** "Nov 29, 1997 · 29 years ago · The Centrum" from a "1997-11-29 · The Centrum" subtitle. */
function historyWhen(subtitle?: string) {
  const [d, ...rest] = (subtitle ?? '').split(' · ');
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d ?? '');
  if (!m) return subtitle ?? '';
  const when = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const ago = new Date().getFullYear() - +m[1];
  return [when, `${ago} year${ago === 1 ? '' : 's'} ago`, ...rest.slice(0, 1)].join(' · ');
}

function WeekHeader({ title, sub }: { title: string; sub: string }) {
  return (
    <div className="week-head">
      <div className="stripe" aria-hidden="true">
        {STRIPE.map((c) => (
          <i key={c} style={{ background: c }} />
        ))}
      </div>
      <h1 className="week-title">{title}</h1>
      <div className="week-sub">{sub}</div>
    </div>
  );
}

function StubList(props: {
  tracks: Track[];
  nowKey?: string;
  playing: boolean;
  onComments: (key: string) => void;
  /** Owner only: swap this song for another from the same show. */
  onSwap?: (key: string) => void;
  /** Shift the stub colors so Side B doesn't start on the same color as Side A. */
  offset?: number;
  onToast: (msg: string) => void;
  onFullShow: (t: Track) => void;
  /** Side A only: the jam-of-the-week ballot (first song of each ticket). */
  ballot?: { open: boolean; onVote: (t: Track) => void; tracks: Track[] };
}) {
  const { tracks, nowKey, playing, onComments, onSwap, onToast, onFullShow, ballot } = props;
  const leaders = ballot ? tally(ballot.tracks).leaders : [];
  const offset = props.offset ?? 0;
  const tickets = groupRuns(tracks);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [adding, setAdding] = useState<Track[] | null>(null);
  const [hint] = useState(() => {
    try {
      if (localStorage.getItem('setlist.swipeHint')) return false;
      localStorage.setItem('setlist.swipeHint', '1');
      return true;
    } catch {
      return false;
    }
  });
  return (
    <div className="stubs">
      {tickets.map((g, n) => {
        const t = g.tracks[0];
        const start = tracks.indexOf(t);
        const c = STUBS[(n + offset) % STUBS.length];
        const { date, place } = splitSubtitle(t);
        const ok = playable(t);
        const on = g.tracks.some((x) => x.key === nowKey);
        const nowTitle = on && g.tracks.length > 1 ? g.tracks.find((x) => x.key === nowKey)?.title : null;
        const d = g.tracks.reduce((sum, x) => sum + (duration(x) ?? 0), 0);
        const title = g.tracks.length > 1 ? g.tracks.map((x) => x.title).join(' > ') : t.title;
        return (
          <div key={t.key}>
            <Swipe
              open={openKey === t.key}
              onOpen={(o) => setOpenKey(o ? t.key : null)}
              peek={hint && n === 0}
              actions={[
                ...(hasFullShow(t)
                  ? [
                      {
                        label: 'Full show',
                        icon: '≣',
                        tone: 'a',
                        run: () => onFullShow(t),
                      },
                    ]
                  : []),
                {
                  label: 'Add to playlist',
                  icon: '＋',
                  tone: 'b',
                  run: () => setAdding(g.tracks),
                },
                ...(onSwap && g.tracks.length === 1 && t.shows?.some((r) => r.source !== 'youtube')
                  ? [
                      {
                        label: 'Swap',
                        icon: '⇄',
                        tone: 'c',
                        run: () => onSwap(t.key),
                      },
                    ]
                  : []),
              ]}
            >
              <button
                className={`stub-card ${ok ? '' : 'dim'} ${on ? 'on' : ''}`}
                style={{ background: c.bg }}
                onClick={() => ok && player.playQueue(tracks, start)}
                aria-label={`Play ${title} by ${t.artist}`}
              >
                <span className="stub-num" style={{ color: c.ink }}>
                  {on && playing ? '♪' : n + 1}
                </span>
                <span className="stub-main" style={{ borderRightColor: c.dash }}>
                  {leaders.some((l) => l.key === t.key) && (
                    <span className="stub-tag jotw-tag" style={{ color: c.ink, borderColor: c.ink }}>
                      {ballot?.open
                        ? leaders.length > 1
                          ? 'Tied for jam of the week'
                          : 'Leading the vote'
                        : '🏆 Jam of the week'}
                    </span>
                  )}
                  {t.backup && (
                    <span
                      className="stub-tag"
                      style={{ color: c.ink, borderColor: c.dash }}
                      title="A top pick had no recording anyone could play, so this backup took its spot"
                    >
                      Backup pick
                    </span>
                  )}
                  <span className="stub-title">{title}</span>
                  <span className="stub-sub">
                    {t.artist}
                    {place ? ` · ${place}` : ''}
                    {nowTitle ? ` · now: ${nowTitle}` : ''}
                  </span>
                  {t.note && (
                    <span className="stub-note" style={{ color: c.ink }}>
                      {t.note.length > 120 ? `${t.note.slice(0, 117)}…` : t.note}
                    </span>
                  )}
                </span>
                <span className="stub-side">
                  <span className="stub-date">{date || 'NEW'}</span>
                  {d ? <span className="stub-dur">{fmt(d)}</span> : null}
                </span>
              </button>
            </Swipe>
            <div className="stub-actions">
              <SocialBar
                track={t}
                onComments={() => onComments(t.key)}
                ballot={ballot ? { open: ballot.open, onVote: () => ballot.onVote(t) } : undefined}
              />
            </div>
          </div>
        );
      })}
      {adding && (
        <AddToPlaylist
          tracks={adding}
          onClose={(m) => {
            setAdding(null);
            if (m) onToast(m);
          }}
        />
      )}
    </div>
  );
}

type SwipeAction = {
  label: string;
  icon: string;
  tone: string;
  run: () => void;
};
const ACTION_W = 76;

/** A ticket you can slide left to show actions behind it, like swiping an email. */
function Swipe(props: {
  open: boolean;
  onOpen: (open: boolean) => void;
  actions: SwipeAction[];
  peek?: boolean;
  children: React.ReactNode;
}) {
  const { open, onOpen, actions, peek } = props;
  const width = actions.length * ACTION_W;
  const [dx, setDx] = useState<number | null>(null);
  const [peeking, setPeeking] = useState(false);
  const drag = useRef<{
    x: number;
    y: number;
    base: number;
    horiz: boolean | null;
    moved: boolean;
  } | null>(null);
  const swallow = useRef(false);

  // First visit: nudge the top ticket so people learn it slides.
  useEffect(() => {
    if (!peek) return;
    const a = setTimeout(() => setPeeking(true), 700);
    const b = setTimeout(() => setPeeking(false), 1500);
    return () => (clearTimeout(a), clearTimeout(b));
  }, [peek]);

  const x = dx ?? (open ? -width : peeking ? -Math.min(width, 64) : 0);
  return (
    <div className="swipe">
      <div className="swipe-tray" style={{ width }} aria-hidden={!open}>
        {actions.map((a) => (
          <button
            key={a.label}
            className={`swipe-act tone-${a.tone}`}
            style={{ width: ACTION_W }}
            tabIndex={open ? 0 : -1}
            onClick={() => {
              onOpen(false);
              a.run();
            }}
          >
            <span className="swipe-icon">{a.icon}</span>
            {a.label}
          </button>
        ))}
      </div>
      <div
        className={`swipe-front ${dx == null ? 'settle' : ''}`}
        style={{ transform: `translateX(${x}px)` }}
        onPointerDown={(e) => {
          drag.current = {
            x: e.clientX,
            y: e.clientY,
            base: open ? -width : 0,
            horiz: null,
            moved: false,
          };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const mx = e.clientX - d.x;
          const my = e.clientY - d.y;
          if (d.horiz == null) {
            if (Math.abs(mx) < 8 && Math.abs(my) < 8) return;
            d.horiz = Math.abs(mx) > Math.abs(my);
            if (d.horiz) (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          }
          if (!d.horiz) return;
          d.moved = true;
          setDx(Math.max(-width - 24, Math.min(0, d.base + mx)));
        }}
        onPointerUp={() => {
          const d = drag.current;
          drag.current = null;
          if (!d?.moved || dx == null) return setDx(null);
          swallow.current = true;
          onOpen(dx < -width / 2);
          setDx(null);
        }}
        onPointerCancel={() => {
          drag.current = null;
          setDx(null);
        }}
        onClickCapture={(e) => {
          // A drag isn't a tap, and a tap on an open ticket just closes it.
          if (swallow.current) {
            swallow.current = false;
            e.stopPropagation();
            e.preventDefault();
          } else if (open) {
            e.stopPropagation();
            e.preventDefault();
            onOpen(false);
          }
        }}
      >
        {props.children}
      </div>
    </div>
  );
}

/**
 * One ticket per jam: songs from the same segue run (same `run`, or the older
 * "Continues the … run." note right after its start) collapse into one.
 */
function groupRuns(tracks: Track[]) {
  const out: { tracks: Track[] }[] = [];
  for (const t of tracks) {
    const prev = out[out.length - 1];
    const last = prev?.tracks[prev.tracks.length - 1];
    const joins =
      !!last &&
      last.artist === t.artist &&
      ((!!t.run && t.run === last.run) || (!t.run && /^Continues the .+ run\.$/.test(t.note ?? '')));
    if (joins) prev.tracks.push(t);
    else out.push({ tracks: [t] });
  }
  return out;
}
