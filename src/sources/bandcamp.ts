import { SERVER } from '../config';
import { newKey, type Track } from '../types';
import { sharedAudio } from './audio';
import type { PlaybackEvents, SourceAdapter } from './types';

/** Bandcamp's free 128k streams, read from the band's page by our server. No account needed. */

export interface BcTrack {
  num: number;
  title: string;
  durationSec?: number;
  stream: string | null;
  page: string;
}
export interface BcRelease {
  url: string;
  artist: string;
  title: string;
  date?: string;
  artwork?: string;
  tracks: BcTrack[];
}

export async function fetchBandcamp(url: string): Promise<BcRelease> {
  const r = await fetch(`${SERVER}/resolve/bandcamp?url=${encodeURIComponent(url)}`);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Couldn’t load that Bandcamp page');
  return j as BcRelease;
}

/** Streamable tracks only; a band can switch streaming off per track. */
export function bandcampTracks(rel: BcRelease): Track[] {
  return rel.tracks
    .filter((t) => t.stream)
    .map((t) => ({
      key: newKey(),
      source: 'bandcamp' as const,
      sourceId: `${rel.url}#${t.num}`,
      title: t.title,
      artist: rel.artist,
      subtitle: [rel.date, rel.title].filter(Boolean).join(' · '),
      durationSec: t.durationSec,
      artworkUrl: rel.artwork,
    }));
}

class BandcampAdapter implements SourceAdapter {
  id = 'bandcamp' as const;
  name = 'Bandcamp';
  color = '#1da0c3';

  status() {
    return SERVER ? ('ready' as const) : ('coming-soon' as const);
  }
  statusNote() {
    return 'Free streams from bands’ Bandcamp pages. No account needed.';
  }

  async play(track: Track, ev: PlaybackEvents) {
    // Stream links expire, so fetch a fresh one each time.
    const [url, num] = track.sourceId.split('#');
    const rel = await fetchBandcamp(url);
    const t = rel.tracks.find((x) => String(x.num) === num) ?? rel.tracks.find((x) => x.title === track.title);
    if (!t?.stream) throw new Error('The band turned off streaming for this song on Bandcamp');
    await sharedAudio.play(t.stream, track.durationSec ?? t.durationSec, ev, 'Bandcamp stream failed to load');
  }
  pause() {
    sharedAudio.pause();
  }
  resume() {
    sharedAudio.resume();
  }
  seek(sec: number) {
    sharedAudio.seek(sec);
  }
  stop() {
    sharedAudio.stop();
  }
}

export const bandcamp = new BandcampAdapter();
