import type { Track } from '../types';
import { canPlay } from '../sources';
import { loadShowTracks, resolvePick } from '../resolve/resolve';
import { normTitle } from '../resolve/text';
import { player } from './engine';

/** Where the song sits in the show: exact title, then a looser match, else the top. */
function startAt(tracks: Track[], t: Track) {
  const n = normTitle(t.title);
  let i = tracks.findIndex((x) => normTitle(x.title) === n);
  if (i < 0) i = tracks.findIndex((x) => normTitle(x.title).startsWith(n) || n.startsWith(normTitle(x.title)));
  return Math.max(0, i);
}

const isoDate = (t: Track) => /^(\d{4}-\d{2}-\d{2})/.exec(t.subtitle ?? '')?.[1];

/** Every show a song could come from, best first (YouTube clips last, since they're rarely the whole show). */
export function fullShowRefs(t: Track) {
  const refs = (t.shows ?? []).filter((r) => canPlay(r.source));
  return [...refs.filter((r) => r.source !== 'youtube'), ...refs.filter((r) => r.source === 'youtube')];
}

/** Is there any way to get the whole show? A dated live song can always be looked up fresh. */
export const hasFullShow = (t: Track) => fullShowRefs(t).some((r) => r.source !== 'youtube') || !!isoDate(t);

/**
 * Play the whole show a song came from, starting at that song. Tries each
 * service that has it, then looks the show up fresh by band + date.
 */
export async function playFullShow(t: Track): Promise<string | null> {
  // Must run before the first await: iOS only lets audio start inside the tap.
  player.prime();
  for (const ref of fullShowRefs(t).filter((r) => r.source !== 'youtube')) {
    try {
      const tracks = await loadShowTracks(ref);
      if (tracks.length > 1) {
        player.playQueue(tracks, startAt(tracks, t));
        return null;
      }
    } catch {
      /* try the next one */
    }
  }
  const date = isoDate(t);
  if (date) {
    try {
      const p = await resolvePick({ text: `${t.artist} ${date}` });
      const tracks = p.status === 'ok' ? p.tracks.filter((x) => canPlay(x.source)) : [];
      if (tracks.length > 1) {
        player.playQueue(tracks, startAt(tracks, t));
        return null;
      }
    } catch {
      /* fall through */
    }
  }
  return 'Couldn’t find a full recording of that show on any of your services.';
}
