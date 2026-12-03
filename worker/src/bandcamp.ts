/**
 * Bandcamp: every album/track page embeds its player data (data-tralbum),
 * including a free 128k MP3 stream per track, the same one Bandcamp's own
 * player uses. Those stream links expire, so the app asks again at play time.
 */

export class BcError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export interface BcTrack {
  num: number;
  title: string;
  durationSec?: number;
  stream: string | null; // null when the band turned streaming off for it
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

const unescape = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

export function bandcampUrl(raw: string) {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new BcError(400, 'That isn’t a link');
  }
  if (u.protocol !== 'https:' || !/^[a-z0-9-]+\.bandcamp\.com$/i.test(u.hostname) || !/^\/(album|track)\//.test(u.pathname))
    throw new BcError(400, 'Only bandcamp.com album or track links');
  return `https://${u.hostname.toLowerCase()}${u.pathname}`;
}

export async function bandcampRelease(raw: string): Promise<BcRelease> {
  const url = bandcampUrl(raw);
  let res: Response;
  try {
    res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15' } });
  } catch {
    throw new BcError(502, 'Couldn’t reach Bandcamp');
  }
  if (res.status === 404) throw new BcError(404, 'That Bandcamp page doesn’t exist');
  if (!res.ok) throw new BcError(502, `Bandcamp error ${res.status}`);
  const html = await res.text();
  const attr = /data-tralbum="([^"]+)"/.exec(html)?.[1];
  if (!attr) throw new BcError(502, 'Couldn’t read that Bandcamp page');
  const d = JSON.parse(unescape(attr)) as Record<string, any>;
  const origin = new URL(url).origin;
  const artId = d.art_id ?? d.current?.art_id;
  const date = d.album_release_date ?? d.current?.release_date;
  return {
    url,
    artist: String(d.artist ?? ''),
    title: String(d.current?.title ?? ''),
    date: date ? new Date(date).toISOString().slice(0, 10) : undefined,
    artwork: artId ? `https://f4.bcbits.com/img/a${artId}_10.jpg` : undefined,
    tracks: (Array.isArray(d.trackinfo) ? d.trackinfo : []).map((t: any, i: number) => ({
      num: Number(t.track_num) || i + 1,
      title: String(t.title ?? 'Untitled'),
      durationSec: typeof t.duration === 'number' && t.duration > 0 ? Math.round(t.duration) : undefined,
      stream: t.file?.['mp3-128'] ?? null,
      page: t.title_link ? origin + t.title_link : url,
    })),
  };
}
