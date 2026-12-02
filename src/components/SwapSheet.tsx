import { useEffect, useState } from 'react';
import type { Playlist, Track } from '../types';
import { loadShowTracks } from '../resolve/resolve';
import { isNonSong, normTitle } from '../resolve/text';
import { playlists } from '../store/playlists';
import { ensureFreeSource } from '../sources/ytsearch';
import { canPlay } from '../sources';
import { fmt } from './common';

/** Owner tool: swap a weekly song for a different one from the same show. */
export function SwapSheet({ week, track, onClose, toast }: { week: Playlist; track: Track; onClose: () => void; toast: (m: string) => void }) {
  const [songs, setSongs] = useState<Track[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      // Free sources first, so the new pick plays for everyone.
      const refs = [...(track.shows ?? [])].filter((r) => r.source !== 'youtube').sort((a, b) => Number(b.source !== 'nugs') - Number(a.source !== 'nugs'));
      for (const ref of refs) {
        if (!canPlay(ref.source) && ref.source === 'nugs') continue;
        try {
          const t = await loadShowTracks(ref);
          if (t.length) {
            if (live) setSongs(t);
            return;
          }
        } catch {
          /* try the next source */
        }
      }
      if (live) setError('Couldn’t load this show’s setlist.');
    })();
    return () => {
      live = false;
    };
  }, [track]);

  const current = normTitle(track.title);
  const pick = async (t: Track, i: number) => {
    setBusy(i);
    try {
      const next = await ensureFreeSource({ ...t, note: track.note, shows: t.shows?.length ? t.shows : track.shows });
      await playlists.replaceTrack(week.id, track.key, next);
      toast(`Swapped in ${t.title}`);
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Couldn’t swap it');
      setBusy(null);
    }
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet swap-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-title">
          Swap song
          <div className="sub wrap">
            {track.artist}
            {track.subtitle ? ` · ${track.subtitle}` : ''}. Fires and comments on the current song are cleared.
          </div>
        </div>
        {error && <div className="empty error">{error}</div>}
        {!songs && !error && <div className="empty">Loading the setlist…</div>}
        <div className="swap-list">
          {songs
            ?.map((t, i) => ({ t, i }))
            .filter(({ t }) => !isNonSong(t.title))
            .map(({ t, i }) => {
              const isCurrent = normTitle(t.title) === current;
              return (
                <button key={i} className={`swap-row ${isCurrent ? 'current' : ''}`} disabled={isCurrent || busy !== null} onClick={() => void pick(t, i)}>
                  <span className="title">{t.title}</span>
                  <span className="sub">{isCurrent ? 'now' : busy === i ? 'swapping…' : t.durationSec ? fmt(t.durationSec) : ''}</span>
                </button>
              );
            })}
        </div>
      </div>
    </div>
  );
}
