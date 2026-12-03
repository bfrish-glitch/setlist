import { PlayIcon } from './Icons';
import { useMemo, useState, type ReactNode } from 'react';
import type { Track } from '../types';
import { livephish, livephishApi, lpToTrack, type LpListing } from '../sources/livephish';
import { useSourcesVersion } from '../sources/changes';
import { player, usePlayer } from '../player/engine';
import { findDate } from '../resolve/text';
import { ErrorBox, Header, Loading, TrackRow } from './common';
import { useAsync } from './useAsync';

const THIS_YEAR = new Date().getFullYear();
// Phish's active years (1983 on, skipping the 2005–2008 break).
const YEARS = Array.from({ length: THIS_YEAR - 1982 }, (_, i) => THIS_YEAR - i).filter((y) => y < 2005 || y > 2008);

/** Browse LivePhish by year, filter by date or venue, open a show. */
export function LivePhishBrowse(props: { onAdd: (t: Track[]) => void; switcher: ReactNode; onLogin: () => void }) {
  useSourcesVersion();
  const [year, setYear] = useState(THIS_YEAR);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<LpListing | null>(null);

  // Typing a full date jumps to that year.
  const typedDate = findDate(q)?.date;
  const effYear = typedDate ? Number(typedDate.slice(0, 4)) : year;
  const { data, error, loading } = useAsync(() => livephishApi.year(effYear), [effYear]);
  const shows = useMemo(() => {
    const all = data ?? [];
    if (typedDate) return all.filter((s) => s.date === typedDate);
    const needle = q.trim().toLowerCase();
    return needle ? all.filter((s) => `${s.date} ${s.venue} ${s.artist}`.toLowerCase().includes(needle)) : all;
  }, [data, q, typedDate]);

  if (open) return <Show listing={open} onBack={() => setOpen(null)} onAdd={props.onAdd} />;

  const status = livephish.status();
  return (
    <>
      <Header title="LivePhish" />
      {props.switcher}
      {status === 'needs-login' && (
        <div className="empty lp-signin">
          <span>Browsing is open to everyone. Sign in with your LivePhish subscription to play.</span>
          <button className="primary small" onClick={props.onLogin}>
            Sign in
          </button>
        </div>
      )}
      <input
        className="search"
        placeholder="Filter by venue or city, or type a date"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        enterKeyHint="search"
      />
      <div className="year-chips">
        {YEARS.map((y) => (
          <button key={y} className={y === effYear ? 'chip on' : 'chip'} onClick={() => (setYear(y), typedDate && setQ(''))}>
            {y}
          </button>
        ))}
      </div>
      {loading && <Loading what="shows" />}
      {error != null && <ErrorBox error={error} />}
      {!loading && data && shows.length === 0 && <div className="empty">No LivePhish shows match.</div>}
      <div className="list">
        {shows.map((s) => (
          <button key={s.id} className="row nav" onClick={() => setOpen(s)}>
            <span className="track-text">
              <span className="title">
                {s.date}
                {s.artist && !/^phish$/i.test(s.artist) ? ` · ${s.artist}` : ''}
              </span>
              <span className="sub">{s.venue}</span>
            </span>
          </button>
        ))}
      </div>
    </>
  );
}

function Show({ listing, onBack, onAdd }: { listing: LpListing; onBack: () => void; onAdd: (t: Track[]) => void }) {
  const { data, error, loading } = useAsync(() => livephishApi.show(listing.id), [listing.id]);
  const { queue, index } = usePlayer();
  const nowId = queue[index]?.source === 'livephish' ? queue[index].sourceId : null;

  const sets = useMemo(() => {
    if (!data) return [];
    const bySet = new Map<number, Track[]>();
    for (const s of data.songs) {
      const list = bySet.get(s.set) ?? [];
      list.push({ ...lpToTrack(s, data), shows: [{ source: 'livephish', id: data.id }] });
      bySet.set(s.set, list);
    }
    return [...bySet.entries()].sort((a, b) => a[0] - b[0]);
  }, [data]);
  const all = sets.flatMap(([, t]) => t);
  const canPlay = livephish.status() === 'ready';

  return (
    <>
      <Header title={listing.date} onBack={onBack} />
      <div className="show-head">
        <div className="title">{data?.artist ?? listing.artist}</div>
        <div className="sub">{data?.venue || listing.venue}</div>
        <div className="btns">
          <button className="primary" disabled={!all.length || !canPlay} onClick={() => player.playQueue(all, 0)}>
            <PlayIcon size={14} /> Play show
          </button>
          <button disabled={!all.length} onClick={() => onAdd(all)}>
            + Add all to playlist
          </button>
        </div>
      </div>
      {loading && <Loading what="setlist" />}
      {error != null && <ErrorBox error={error} />}
      {sets.map(([setNum, tracks]) => (
        <div key={setNum}>
          {sets.length > 1 && <div className="set-name">{setNum >= 3 && setNum === sets[sets.length - 1][0] ? 'Encore' : `Set ${setNum}`}</div>}
          <div className="list">
            {tracks.map((t) => (
              <TrackRow
                key={t.key}
                track={t}
                active={nowId === t.sourceId}
                onPlay={() => canPlay && player.playQueue(all, all.indexOf(t))}
                actions={
                  <>
                    <button className="icon" title="Add to queue" disabled={!canPlay} onClick={() => player.enqueue([t])}>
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
      ))}
    </>
  );
}
