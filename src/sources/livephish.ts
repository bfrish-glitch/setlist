import { NUGS_RELAY } from '../config';
import { newKey, type Track } from '../types';
import { sharedAudio } from './audio';
import { notifySourcesChanged } from './changes';
import type { PlaybackEvents, SourceAdapter } from './types';

/**
 * LivePhish (its own accounts, on the nugs platform) through our Cloudflare
 * relay. Tokens stay in this browser. The catalog is open, so show lookups
 * work for everyone; only playback needs a signed-in subscriber.
 */

const KEY = 'setlist.livephish.session.v1';

interface Session {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  email?: string;
}

const read = (): Session | null => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? 'null');
  } catch {
    return null;
  }
};
const write = (s: Session | null) => {
  try {
    if (s) localStorage.setItem(KEY, JSON.stringify(s));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable */
  }
  notifySourcesChanged();
};

class LpError extends Error {
  constructor(message: string, public code?: string, public status?: number) {
    super(message);
  }
}

async function relay<T>(path: string, init: RequestInit = {}, token?: string): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`${NUGS_RELAY}${path}`, {
      ...init,
      headers: {
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
  } catch {
    throw new LpError('Can’t reach the Setlist server');
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new LpError(j.error || `LivePhish error ${r.status}`, j.code, r.status);
  return j as T;
}

interface TokenOut {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

let refreshing: Promise<string> | null = null;
async function token(): Promise<string> {
  const s = read();
  if (!s) throw new LpError('Not signed in to LivePhish');
  if (Date.now() < s.expires_at) return s.access_token;
  refreshing ??= relay<TokenOut>('/livephish/refresh', { method: 'POST', body: JSON.stringify({ refresh_token: s.refresh_token }) })
    .then((t) => {
      write({ ...read()!, access_token: t.access_token, refresh_token: t.refresh_token || s.refresh_token, expires_at: Date.now() + (t.expires_in - 60) * 1000 });
      return t.access_token;
    })
    .catch((e) => {
      if (e instanceof LpError && e.code === 'signed_out') write(null);
      throw e;
    })
    .finally(() => (refreshing = null));
  return refreshing;
}

async function authed<T>(path: string): Promise<T> {
  try {
    return await relay<T>(path, {}, await token());
  } catch (e) {
    if (e instanceof LpError && e.code === 'expired') {
      const s = read();
      if (s) write({ ...s, expires_at: 0 });
      return relay<T>(path, {}, await token());
    }
    throw e;
  }
}

/* ---- catalog (no sign-in) ---- */

export interface LpSong {
  trackId: string;
  title: string;
  durationSec?: number;
  set: number;
  position: number;
}
export interface LpListing {
  id: string;
  artist: string;
  date: string;
  venue: string;
}
export interface LpShow {
  id: string;
  artist: string;
  date: string;
  venue: string;
  title: string;
  artwork?: string;
  songs: LpSong[];
}

export const livephishApi = {
  find: (date: string, artist = '') =>
    relay<{ show: LpShow }>(`/livephish/find?date=${date}&artist=${encodeURIComponent(artist)}`).then((r) => r.show),
  show: (id: string) => relay<LpShow>(`/livephish/show?id=${encodeURIComponent(id)}`),
  year: (year: number) => relay<{ shows: LpListing[] }>(`/livephish/year?year=${year}`).then((r) => r.shows),
};

/** Bands LivePhish carries: Phish and its members' projects. */
export const onLivePhish = (artist: string) =>
  /^(phish|trey anastasio|tab\b|mike gordon|page mcconnell|jon fishman|vida blue|surrender to the air)/i.test(artist.trim());

export function lpToTrack(song: LpSong, show: LpShow): Track {
  return {
    key: newKey(),
    source: 'livephish',
    sourceId: song.trackId,
    title: song.title,
    artist: show.artist,
    subtitle: [show.date, show.venue].filter(Boolean).join(' · '),
    durationSec: song.durationSec,
    artworkUrl: show.artwork,
  };
}

/** iPhone/Mac Safari plays ALAC; everyone else gets AAC. */
const wantLossless = () => {
  const ua = navigator.userAgent;
  return /Safari/.test(ua) && !/Chrome|Chromium|Android|Firefox/.test(ua);
};

class LivePhishAdapter implements SourceAdapter {
  id = 'livephish' as const;
  name = 'LivePhish';
  color = '#d94e3f';
  lastFormat: string | null = null;

  status() {
    if (!NUGS_RELAY) return 'coming-soon' as const;
    return read() ? ('ready' as const) : ('needs-login' as const);
  }

  statusNote() {
    const s = read();
    if (!s) return 'Official Phish soundboards, usually up a day after the show. Needs a LivePhish subscription.';
    return `Signed in${s.email ? ` as ${s.email}` : ''}. Phish picks play from LivePhish${this.lastFormat ? ` (last: ${this.lastFormat})` : ''}. Unofficial: may break if LivePhish changes things.`;
  }

  /** Email + password go to LivePhish through our server once and are never stored. */
  async login(email: string, password: string) {
    const t = await relay<TokenOut>('/livephish/login', { method: 'POST', body: JSON.stringify({ email, password }) });
    write({ access_token: t.access_token, refresh_token: t.refresh_token, expires_at: Date.now() + (t.expires_in - 60) * 1000, email });
  }

  async disconnect() {
    this.stop();
    write(null);
  }

  async play(track: Track, ev: PlaybackEvents) {
    const tryFormat = async (format: string) => {
      const r = await authed<{ url: string; format: string }>(`/livephish/stream?trackId=${encodeURIComponent(track.sourceId)}&format=${format}`);
      await sharedAudio.play(r.url, track.durationSec, ev, 'LivePhish stream failed to load');
      // Update the "last: ALAC/AAC" note only after it's playing, so the UI doesn't churn mid-start.
      this.lastFormat = r.format;
      notifySourcesChanged();
    };
    if (wantLossless()) {
      try {
        return await tryFormat('lossless');
      } catch {
        /* fall back to AAC */
      }
    }
    await tryFormat('lossy');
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

export const livephish = new LivePhishAdapter();
