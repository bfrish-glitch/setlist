import type { SourceId, Track } from '../types';
import type { SourceAdapter } from './types';
import { relisten } from './relisten';
import { spotify } from './spotify';
import { nugs } from './nugs';
import { apple } from './placeholders';
import { youtube } from './youtube';
import { archive } from './archive';
import { livephish } from './livephish';
import { bandcamp } from './bandcamp';

export const sources: Record<SourceId, SourceAdapter> = {
  relisten,
  apple,
  spotify,
  nugs,
  youtube,
  archive,
  livephish,
  bandcamp,
};

export const sourceOrder: SourceId[] = ['relisten', 'nugs', 'livephish', 'youtube', 'bandcamp', 'archive', 'spotify', 'apple'];

export const canPlay = (id: SourceId) => sources[id].status() === 'ready';

/**
 * The version of `track` this listener can actually play: the primary source
 * if they have it, otherwise the first alternate they do. Null if none.
 */
export function resolve(track: Track): Track | null {
  // Signed in to LivePhish? Its official soundboard beats any tape.
  const lp = track.source === 'livephish' ? null : track.alts?.find((a) => a.source === 'livephish');
  if (lp && canPlay('livephish'))
    return { ...track, source: lp.source, sourceId: lp.sourceId, streamUrl: lp.streamUrl, startSec: lp.startSec, endSec: lp.endSec, durationSec: lp.durationSec ?? track.durationSec };
  if (canPlay(track.source)) return track;
  for (const alt of track.alts ?? []) {
    if (canPlay(alt.source))
      return {
        ...track,
        source: alt.source,
        sourceId: alt.sourceId,
        streamUrl: alt.streamUrl,
        startSec: alt.startSec,
        endSec: alt.endSec,
        durationSec: alt.durationSec ?? track.durationSec,
      };
  }
  return null;
}

export const playable = (track: Track) => resolve(track) !== null;
