import { normTitle, titleScore } from '../resolve/text';
import type { Track } from '../types';

/** Sources anyone can play without a subscription. */
const FREE = new Set(['bandcamp', 'relisten', 'archive', 'youtube']);
export const hasFreeSource = (t: Pick<Track, 'source' | 'alts'>) => FREE.has(t.source) || (t.alts ?? []).some((a) => FREE.has(a.source));

/** Where a praised segue run sits in the show's tracks, or null if it can't be pinned down. */
export function segmentRange(tracks: { title: string }[], segment: string[] | null | undefined): [number, number] | null {
  if (!segment || segment.length < 2) return null;
  const norm = tracks.map((t) => normTitle(t.title));
  const hits: number[] = [];
  let from = 0;
  // Walk the run in order so a show with two "Tweezer"s picks the right one.
  for (const title of segment) {
    const want = normTitle(title);
    let best = -1;
    let score = 0.6;
    for (let i = from; i < norm.length; i++) {
      const sc = titleScore(norm[i], want);
      if (sc > score) {
        score = sc;
        best = i;
        if (sc === 1) break;
      }
    }
    if (best >= 0) {
      hits.push(best);
      from = best + 1;
    }
  }
  if (hits.length < 2) return null;
  // Pull earlier songs forward to the copy closest to the next one ("Tweezer > Fuego" is the 2nd Tweezer).
  for (let k = hits.length - 2; k >= 0; k--) {
    const want = norm[hits[k]];
    for (let i = hits[k + 1] - 1; i > hits[k]; i--) {
      if (titleScore(norm[i], want) === 1) {
        hits[k] = i;
        break;
      }
    }
  }
  const lo = Math.min(...hits);
  const hi = Math.max(...hits);
  // A real segue run is contiguous; allow a split track or two, never a whole set.
  return hi - lo <= segment.length + 1 ? [lo, hi] : null;
}

/**
 * Which picks make the playlist. Main picks everyone can play come first; a main
 * pick with no free recording (no tape up yet) gives its slot to the next backup
 * that has one. If the list is still short, main picks that only play on
 * nugs/Spotify fill in; backups never do. Returns pick indexes in ranked order.
 */
export function choosePicks(picks: { backup?: boolean }[], built: Track[][]): number[] {
  const target = picks.filter((p) => !p.backup).length || picks.length;
  const free = (i: number) => built[i].length > 0 && built[i].every(hasFreeSource);
  const any = (i: number) => built[i].length > 0;
  const idx = picks.map((_, i) => i);
  const out: number[] = [];
  const add = (ok: (i: number) => boolean, pool: number[]) => {
    for (const i of pool) if (out.length < target && !out.includes(i) && ok(i)) out.push(i);
  };
  const mains = idx.filter((i) => !picks[i].backup);
  const backups = idx.filter((i) => picks[i].backup);
  add(free, mains);
  // A backup exists to give everyone something playable, so only free ones fill in.
  add(free, backups);
  add(any, mains);
  return out.sort((a, b) => a - b);
}

