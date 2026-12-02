import type { Playlist, Track } from '../types';
import { normArtist, normTitle } from '../resolve/text';

/** The same jam can sit in several playlists; treat artist + show date + song as one. */
const jamKey = (t: Track) => `${normArtist(t.artist)}|${(t.subtitle ?? '').slice(0, 10)}|${normTitle(t.title)}`;

export interface Favorite {
  track: Track; // the copy with the most fires (its key is what the fire button toggles)
  fires: string[]; // member ids, merged across every copy
  lastAt: number;
}

/**
 * Every song anyone fired, across all shared playlists, most-fired first.
 * "mine" keeps only songs this member fired.
 */
export function favorites(all: Playlist[], meId: string | undefined, mode: 'all' | 'mine'): Favorite[] {
  const byJam = new Map<string, Favorite>();
  for (const p of all) {
    for (const t of p.tracks) {
      const fire = t.social?.fire ?? [];
      if (!fire.length) continue;
      const k = jamKey(t);
      const f = byJam.get(k);
      if (!f) {
        byJam.set(k, { track: t, fires: [...fire], lastAt: p.updatedAt ?? p.createdAt });
        continue;
      }
      for (const id of fire) if (!f.fires.includes(id)) f.fires.push(id);
      if (fire.length > (f.track.social?.fire?.length ?? 0)) f.track = t;
      f.lastAt = Math.max(f.lastAt, p.updatedAt ?? p.createdAt);
    }
  }
  return [...byJam.values()]
    .filter((f) => mode === 'all' || (meId && f.fires.includes(meId)))
    .sort((a, b) => b.fires.length - a.fires.length || b.lastAt - a.lastAt);
}
