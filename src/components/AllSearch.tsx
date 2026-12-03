import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { SourceId, Track } from '../types';
import { relistenApi, type RelistenArtist } from '../sources/relisten';
import { nugs, nugsApi, type NugsArtist, type NugsShow } from '../sources/nugs';
import { spotify, spotifyApi, spotifyToTrack, type SpotifyAlbum, type SpotifyArtist } from '../sources/spotify';
import { onLivePhish } from '../sources/livephish';
import { sources } from '../sources';
import { resolvePick, type Pick } from '../resolve/resolve';
import { findDate } from '../resolve/text';
import { player } from '../player/engine';
import { Header, TrackRow } from './common';
import { PlayIcon } from './Icons';

export type Jump =
  | { to: 'relisten'; artist: RelistenArtist }
  | { to: 'nugs'; artist?: NugsArtist; show?: NugsShow }
  | { to: 'spotify'; artist?: SpotifyArtist; album?: SpotifyAlbum }
  | { to: 'livephish'; query?: string }
  | { to: 'login'; service: 'nugs' | 'livephish' };

interface Results {
  relisten: RelistenArtist[];
  nugs: { artists: NugsArtist[]; shows: NugsShow[] } | 'signed-out' | 'error' | null;
  spotify: { artists: SpotifyArtist[]; albums: SpotifyAlbum[]; tracks: Track[] } | 'signed-out' | 'error' | null;
}

/** One box for every service: a band, a song, or a show like "Phish 11/29/97". */
export function AllSearch(props: { onAdd: (t: Track[], name?: string) => void; switcher: ReactNode; onJump: (j: Jump) => void }) {
  const [q, setQ] = useState('');
  const [show, setShow] = useState<Pick | null>(null);
  const [res, setRes] = useState<Results | null>(null);
  const [busy, setBusy] = useState(false);
  const artists = useRef<RelistenArtist[] | null>(null);
  const seq = useRef(0);

  const needle = q.trim();
  const date = findDate(needle)?.date;
  // "Phish 11/29/97": a show. Needs a band name next to the date.
  const isShow = !!date && needle.replace(/[\d/.\-,]+/g, '').trim().length >= 2;

  useEffect(() => {
    const n = ++seq.current;
    setShow(null);
    setRes(null);
    if (needle.length < 2) return void setBusy(false);
    setBusy(true);
    const t = setTimeout(async () => {
      if (isShow) {
        const p = await resolvePick({ text: needle }).catch((e) => ({ status: 'error', error: String(e?.message ?? e) }) as Pick);
        if (n === seq.current) (setShow(p), setBusy(false));
        return;
      }
      artists.current ??= await relistenApi.artists().catch(() => []);
      const low = needle.toLowerCase();
      const relisten = (artists.current ?? [])
        .filter((a) => a.name.toLowerCase().includes(low))
        .sort((a, b) => Number(b.name.toLowerCase().startsWith(low)) - Number(a.name.toLowerCase().startsWith(low)) || b.featured - a.featured)
        .slice(0, 5);
      const base: Results = { relisten, nugs: null, spotify: null };
      if (n === seq.current) setRes(base);
      const [ng, sp] = await Promise.all([
        nugs.status() !== 'ready'
          ? ('signed-out' as const)
          : nugsApi.search(needle).then(
              (r) => ({ artists: r.artists.slice(0, 4), shows: r.shows.slice(0, 5) }),
              () => 'error' as const,
            ),
        spotify.status() !== 'ready'
          ? ('signed-out' as const)
          : spotifyApi.search(needle).then(
              (r) => ({ artists: r.artists.slice(0, 3), albums: r.albums.slice(0, 4), tracks: r.tracks.slice(0, 5).map(spotifyToTrack) }),
              () => 'error' as const,
            ),
      ]);
      if (n === seq.current) (setRes({ relisten, nugs: ng, spotify: sp }), setBusy(false));
    }, 450);
    return () => clearTimeout(t);
  }, [needle, isShow]);

  return (
    <>
      <Header title="Search" />
      {props.switcher}
      <input
        className="search"
        placeholder="A band, a song, or a show like Phish 11/29/97"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        enterKeyHint="search"
        autoCorrect="off"
      />
      {needle.length < 2 && (
        <div className="empty all-hint">
          Searches Relisten, nugs, LivePhish and Spotify at once.
          <br />
          Type a band and a date to jump straight to a show on every service that has it.
        </div>
      )}
      {busy && !show && !res && <div className="empty">Searching…</div>}
      {show && <ShowResult pick={show} onAdd={props.onAdd} />}
      {res && <Sections res={res} q={needle} busy={busy} onJump={props.onJump} onAdd={props.onAdd} />}
    </>
  );
}

function SourceHead({ id, children }: { id: SourceId; children?: ReactNode }) {
  return (
    <div className="all-head">
      <span className="badge" style={{ background: sources[id].color }}>
        {sources[id].name}
      </span>
      {children}
    </div>
  );
}

function Sections({ res, q, busy, onJump, onAdd }: { res: Results; q: string; busy: boolean; onJump: (j: Jump) => void; onAdd: (t: Track[]) => void }) {
  const lp = onLivePhish(q);
  const nothing =
    !busy &&
    !res.relisten.length &&
    !lp &&
    (typeof res.nugs !== 'object' || !res.nugs || (!res.nugs.artists.length && !res.nugs.shows.length)) &&
    (typeof res.spotify !== 'object' || !res.spotify || (!res.spotify.artists.length && !res.spotify.tracks.length && !res.spotify.albums.length));
  return (
    <div className="all-results">
      {nothing && <div className="empty">Nothing matched “{q}”.</div>}
      {res.relisten.length > 0 && (
        <section>
          <SourceHead id="relisten" />
          <div className="list">
            {res.relisten.map((a) => (
              <button key={a.uuid} className="row nav" onClick={() => onJump({ to: 'relisten', artist: a })}>
                <span className="title">{a.name}</span>
                {a.show_count != null && <span className="meta">{a.show_count.toLocaleString()} shows</span>}
              </button>
            ))}
          </div>
        </section>
      )}
      {lp && (
        <section>
          <SourceHead id="livephish" />
          <div className="list">
            <button className="row nav" onClick={() => onJump({ to: 'livephish' })}>
              <span className="title">Browse Phish shows by year</span>
              <span className="meta">official soundboards</span>
            </button>
          </div>
        </section>
      )}
      <section>
        <SourceHead id="nugs">{res.nugs === null && busy ? <span className="sub">searching…</span> : null}</SourceHead>
        {res.nugs === 'signed-out' ? (
          <button className="link small-link all-signin" onClick={() => onJump({ to: 'login', service: 'nugs' })}>
            Sign in to include nugs
          </button>
        ) : res.nugs === 'error' ? (
          <div className="sub all-signin">nugs search didn’t answer.</div>
        ) : res.nugs ? (
          <div className="list">
            {res.nugs.artists.map((a) => (
              <button key={a.id} className="row nav" onClick={() => onJump({ to: 'nugs', artist: a })}>
                <span className="title">{a.name}</span>
              </button>
            ))}
            {res.nugs.shows.map((s) => (
              <button key={s.id} className="row nav" onClick={() => onJump({ to: 'nugs', show: s })}>
                <span className="track-text">
                  <span className="title">
                    {s.artist} · {s.date}
                  </span>
                  <span className="sub">{s.venue}</span>
                </span>
              </button>
            ))}
            {!res.nugs.artists.length && !res.nugs.shows.length && <div className="sub all-signin">No nugs matches.</div>}
          </div>
        ) : null}
      </section>
      <section>
        <SourceHead id="spotify">{res.spotify === null && busy ? <span className="sub">searching…</span> : null}</SourceHead>
        {res.spotify === 'signed-out' ? (
          <div className="sub all-signin">Connect Spotify under Friends to include it.</div>
        ) : res.spotify === 'error' ? (
          <div className="sub all-signin">Spotify search didn’t answer.</div>
        ) : res.spotify ? (
          <div className="list">
            {res.spotify.artists.map((a) => (
              <button key={a.id} className="row nav" onClick={() => onJump({ to: 'spotify', artist: a })}>
                <span className="title">{a.name}</span>
                <span className="meta">artist</span>
              </button>
            ))}
            {res.spotify.albums.map((a) => (
              <button key={a.id} className="row nav" onClick={() => onJump({ to: 'spotify', album: a })}>
                <span className="track-text">
                  <span className="title">{a.name}</span>
                  <span className="sub">
                    {a.artists.map((x) => x.name).join(', ')} · {a.release_date.slice(0, 4)}
                  </span>
                </span>
              </button>
            ))}
            {res.spotify.tracks.map((t, i) => (
              <TrackRow
                key={t.key}
                track={t}
                onPlay={() => player.playQueue((res.spotify as { tracks: Track[] }).tracks, i)}
                actions={
                  <button className="icon" title="Add to playlist" onClick={() => onAdd([t])}>
                    +
                  </button>
                }
              />
            ))}
          </div>
        ) : null}
      </section>
    </div>
  );
}

/** A dated show found across services: play it, or add songs. */
function ShowResult({ pick, onAdd }: { pick: Pick; onAdd: (t: Track[], name?: string) => void }) {
  const tracks = useMemo(() => (pick.status === 'ok' ? pick.tracks : []), [pick]);
  if (pick.status !== 'ok' || !tracks.length)
    return <div className="empty">{pick.error ?? 'Couldn’t find that show.'} Try the band’s full name.</div>;
  return (
    <div className="all-show">
      <div className="show-head">
        <div className="title">
          {pick.artist} · {pick.date}
        </div>
        {pick.venue && <div className="sub">{pick.venue}</div>}
        <div className="all-found">
          {pick.foundOn.map((s) => (
            <span key={s} className="badge" style={{ background: sources[s].color }}>
              {sources[s].name}
            </span>
          ))}
        </div>
        <div className="btns">
          <button className="primary" onClick={() => player.playQueue(tracks, 0)}>
            <PlayIcon size={14} /> Play show
          </button>
          <button onClick={() => onAdd(tracks, `${pick.artist} ${pick.date}`)}>+ Add all to playlist</button>
        </div>
      </div>
      <div className="list">
        {tracks.map((t, i) => (
          <TrackRow
            key={t.key}
            track={t}
            onPlay={() => player.playQueue(tracks, i)}
            actions={
              <>
                <button className="icon" title="Add to queue" onClick={() => player.enqueue([t])}>
                  ⤓
                </button>
                <button className="icon" title="Add to playlist" onClick={() => onAdd([t])}>
                  +
                </button>
              </>
            }
          />
        ))}
      </div>
    </div>
  );
}
