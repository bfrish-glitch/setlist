/**
 * LivePhish relay. LivePhish runs on the nugs platform but has its own accounts
 * (id.livephish.com), an open catalog, and a playback API that returns plain
 * signed m4a URLs (no DRM). Sign-in is the web player's browser-style login:
 * we walk the login form with a cookie jar, then trade the code for tokens
 * (PKCE). The password passes through once and is never stored.
 */

const AUTHORITY = 'https://id.livephish.com';
const CATALOG = 'https://catalog.livephish.com/api/v1';
const PLAYBACK = 'https://playback.livephish.com/api/v1';
const CLIENT_ID = 'xHM339sCz41V';
const REDIRECT = 'https://plus.livephish.com/signin-oidc.html';
const SCOPE = 'openid profile email offline_access nugsnet:api nugsnet:legacyapi';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';

export class LpError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

/** fetch, but a network failure becomes a plain message instead of a runtime error. */
async function net(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch {
    throw new LpError(502, 'Couldn’t reach LivePhish right now. Try again in a minute.');
  }
}

const b64url = (buf: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(buf as ArrayBuffer)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/** A tiny cookie jar for the login walk. */
class Jar {
  private c = new Map<string, string>();
  take(res: Response) {
    const list = (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
    for (const line of list) {
      const [pair] = line.split(';');
      const i = pair.indexOf('=');
      if (i > 0) this.c.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
  }
  header() {
    return [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

async function step(jar: Jar, url: string, init: RequestInit = {}) {
  const res = await net(url.startsWith('/') ? AUTHORITY + url : url, {
    ...init,
    redirect: 'manual',
    headers: { 'User-Agent': UA, Cookie: jar.header(), ...(init.headers as Record<string, string>) },
  });
  jar.take(res);
  const loc = res.headers.get('Location') ?? '';
  return { status: res.status, loc: loc.startsWith('/') ? AUTHORITY + loc : loc, body: await res.text() };
}

export interface LpTokens {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

async function tokenCall(form: Record<string, string>): Promise<LpTokens> {
  const res = await net(`${AUTHORITY}/connect/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA },
    body: new URLSearchParams({ client_id: CLIENT_ID, ...form }),
  });
  const j = (await res.json().catch(() => ({}))) as Partial<LpTokens> & { error?: string; error_description?: string };
  if (!res.ok || !j.access_token) {
    const bad = j.error === 'invalid_grant';
    throw new LpError(bad ? 401 : 502, bad ? 'LivePhish sign-in expired. Sign in again.' : `LivePhish sign-in failed (${j.error ?? res.status})`, bad ? 'signed_out' : undefined);
  }
  return { access_token: j.access_token, refresh_token: j.refresh_token ?? form.refresh_token ?? '', expires_in: j.expires_in ?? 600 };
}

export async function lpLogin(body: { email?: string; password?: string }): Promise<LpTokens> {
  const email = String(body.email ?? '').trim();
  const password = String(body.password ?? '');
  if (!email || !password) throw new LpError(400, 'Email and password, please');

  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const jar = new Jar();
  const auth = `${AUTHORITY}/connect/authorize?${new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT,
    response_type: 'code',
    scope: SCOPE,
    state: b64url(crypto.getRandomValues(new Uint8Array(18))),
    nonce: b64url(crypto.getRandomValues(new Uint8Array(18))),
    code_challenge: challenge,
    code_challenge_method: 'S256',
  })}`;

  // Walk to the login form.
  let r = await step(jar, auth);
  let loginUrl = '';
  for (let i = 0; i < 6 && !loginUrl; i++) {
    if (r.loc.includes('/account/login')) {
      loginUrl = r.loc;
      r = await step(jar, r.loc);
    } else if (r.loc) r = await step(jar, r.loc);
    else break;
  }
  if (!loginUrl || !r.body.includes('Input.Email')) throw new LpError(502, 'Couldn’t reach the LivePhish sign-in page. They may have changed it.');
  const csrf = /name="__RequestVerificationToken"[^>]*value="([^"]+)"/.exec(r.body)?.[1];
  if (!csrf) throw new LpError(502, 'LivePhish sign-in page looks different than expected.');

  const form = new URLSearchParams();
  form.append('Input.Email', email);
  form.append('Input.Password', password);
  form.append('Input.RememberLogin', 'true');
  form.append('__RequestVerificationToken', csrf);
  form.append('Input.RememberLogin', 'false');
  r = await step(jar, loginUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form });
  if (/validation-summary-errors/.test(r.body) || (r.status === 200 && r.body.includes('Input.Password')))
    throw new LpError(401, 'LivePhish didn’t accept that email and password.', 'bad_login');

  // Follow redirects back to the web player's callback, which carries the code.
  let loc = r.loc;
  for (let i = 0; i < 8 && loc && !(loc.includes('signin-oidc') && loc.includes('code=')); i++) loc = (await step(jar, loc)).loc;
  const code = loc.includes('code=') ? new URL(loc).searchParams.get('code') : null;
  if (!code) throw new LpError(502, 'LivePhish sign-in didn’t finish. Try again in a minute.');

  return tokenCall({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier });
}

export const lpRefresh = (body: { refresh_token?: string }) => {
  if (!body.refresh_token) throw new LpError(400, 'Missing refresh token');
  return tokenCall({ grant_type: 'refresh_token', refresh_token: body.refresh_token });
};

/* ---- catalog (no sign-in needed) ---- */

async function catalog<T>(path: string): Promise<T> {
  const res = await net(`${CATALOG}${path}`, { headers: { Accept: 'application/json', 'User-Agent': UA } });
  if (!res.ok) throw new LpError(502, `LivePhish catalog error ${res.status}`);
  return res.json() as Promise<T>;
}

interface Release {
  id: string;
  type: string;
  title: string;
  performanceDate: string;
  venue?: { name?: string; city?: string; state?: string; title?: string };
  artist?: { name?: string };
  image?: { url?: string };
}

/** One year of releases. The catalog caps pages at 100, so walk the offsets. */
async function releasesForYear(year: string): Promise<(Release & Record<string, any>)[]> {
  const out: (Release & Record<string, any>)[] = [];
  for (let offset = 0; offset < 600; offset += 100) {
    const page = await catalog<{ items?: (Release & Record<string, any>)[]; total?: number }>(
      `/releases?years=${year}&limit=100&offset=${offset}`,
    );
    const items = page.items ?? [];
    out.push(...items);
    if (items.length < 100 || (page.total != null && out.length >= page.total)) break;
  }
  return out;
}

const norm = (s: string) => s.toLowerCase().replace(/&/g, 'and').replace(/\bthe\b/g, '').replace(/[^a-z0-9]/g, '');

export interface LpSong {
  trackId: string;
  title: string;
  durationSec?: number;
  set: number;
  position: number;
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

export async function lpShow(id: string): Promise<LpShow> {
  const j = await catalog<{ Response?: Record<string, any> }>(`/shows/${encodeURIComponent(id)}`);
  const r = j.Response;
  if (!r) throw new LpError(404, 'LivePhish doesn’t have that show');
  const date = String(r.performanceDate ?? '').slice(0, 10) || toIso(String(r.performanceDateFormatted ?? ''));
  return {
    id,
    artist: String(r.artistName ?? 'Phish'),
    date,
    venue: [r.venueName, [r.venueCity, r.venueState].filter(Boolean).join(', ')].filter(Boolean).join(', '),
    title: String(r.containerInfo ?? r.venueName ?? ''),
    artwork: r.img?.url ?? r.coverImage ?? undefined,
    songs: (Array.isArray(r.tracks) ? r.tracks : [])
      .filter((t: any) => t && t.trackID && !t.trackExclude)
      .map((t: any, i: number) => ({
        trackId: String(t.trackID),
        title: String(t.songTitle ?? 'Untitled'),
        durationSec: typeof t.totalRunningTime === 'number' ? t.totalRunningTime : undefined,
        set: Number(t.setNum) || 1,
        position: Number(t.trackNum) || i + 1,
      })),
  };
}

const toIso = (s: string) => {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : '';
};

export interface LpListing {
  id: string;
  artist: string;
  date: string;
  venue: string;
}

const venueOf = (x: Release & Record<string, any>) => {
  const v = x.venue ?? {};
  const place = [v.city ?? x.venueCity, v.state ?? x.venueState].filter(Boolean).join(', ');
  return [v.name ?? x.venueName ?? x.title, place].filter(Boolean).join(', ');
};

/** Every show LivePhish has from one year, newest first. */
export async function lpYear(year: string): Promise<{ shows: LpListing[] }> {
  if (!/^\d{4}$/.test(year)) throw new LpError(400, 'Year as YYYY');
  const shows = (await releasesForYear(year))
    .filter((x) => x.type === 'show' && x.performanceDate)
    .map((x) => ({ id: String(x.id), artist: x.artist?.name ?? 'Phish', date: x.performanceDate.slice(0, 10), venue: venueOf(x) }))
    .sort((a, b) => b.date.localeCompare(a.date));
  return { shows };
}

/** A show by date (and artist when given). LivePhish carries Phish and its members' bands. */
export async function lpFind(date: string, artist = ''): Promise<{ show: LpShow }> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new LpError(400, 'Date as YYYY-MM-DD');
  const year = date.slice(0, 4);
  const same = (await releasesForYear(year)).filter((x) => x.type === 'show' && x.performanceDate?.slice(0, 10) === date);
  const want = norm(artist);
  const hit = want ? same.find((x) => norm(x.artist?.name ?? '').startsWith(want) || want.startsWith(norm(x.artist?.name ?? 'x'))) : same[0];
  if (!hit) throw new LpError(404, 'LivePhish doesn’t have that show', 'not_found');
  return { show: await lpShow(hit.id) };
}

/* ---- playback (signed in) ---- */

export async function lpStream(token: string, trackId: string, format: string) {
  const fmt = ['lossy', 'lossless', 'losslessHD'].includes(format) ? format : 'lossy';
  const res = await net(`${PLAYBACK}/tracks/${encodeURIComponent(trackId)}/url?${new URLSearchParams({ formats: fmt })}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': UA },
  });
  if (res.status === 401) throw new LpError(401, 'LivePhish token expired', 'expired');
  const j = (await res.json().catch(() => ({}))) as { url?: string };
  if (!res.ok || !j.url) throw new LpError(res.status === 403 ? 403 : 502, res.status === 403 ? 'LivePhish says this account can’t stream that. Is the subscription active?' : 'LivePhish didn’t return a stream');
  return { url: j.url, format: fmt === 'lossy' ? 'AAC' : fmt === 'lossless' ? 'ALAC' : 'FLAC' };
}
