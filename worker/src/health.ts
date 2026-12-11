/**
 * Daily health probe for the unofficial sources. nugs and LivePhish have no
 * public API; the relay mimics their apps, so they can break without warning.
 * Once a day the Group alarm walks the same path a listener does (sign in,
 * find a show, ask for a stream, fetch its first bytes) and reports which
 * step broke.
 *
 * Playback needs an account, so the probe signs in with its own credentials
 * (Cloudflare secrets), never anyone's browser tokens: refreshing those here
 * would rotate them and sign that person out. Without credentials it still
 * checks the parts that need no sign-in.
 */

import {
  artistShows,
  login as nugsLogin,
  me as nugsMe,
  refresh as nugsRefresh,
  search as nugsSearch,
  show as nugsShow,
  stream as nugsStream,
} from './index';
import { lpLogin, lpRefresh, lpShow, lpStream, lpYear } from './livephish';

export type Service = 'nugs' | 'livephish';

export interface ProbeCreds {
  email?: string;
  password?: string;
}

/** Tokens the probe keeps between runs so it doesn't sign in from scratch every day. */
export interface ProbeTokens {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  login_at: number;
}

export interface ProbeResult {
  service: Service;
  ok: boolean;
  /** true when playback wasn't checked because no credentials are set. */
  partial?: boolean;
  /** The step that failed, in plain words. */
  step?: string;
  error?: string;
  detail?: string;
  at: number;
  ms: number;
}

/** Sign in fresh at least this often, so a broken login page shows up even while refresh still works. */
const RELOGIN_MS = 7 * 864e5;

interface Ctx {
  step: string;
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

async function run(
  service: Service,
  body: (ctx: Ctx) => Promise<{ detail: string; partial?: boolean }>,
): Promise<ProbeResult> {
  const t0 = Date.now();
  const ctx: Ctx = { step: 'start' };
  try {
    const { detail, partial } = await body(ctx);
    return { service, ok: true, partial, detail, at: t0, ms: Date.now() - t0 };
  } catch (e) {
    return { service, ok: false, step: ctx.step, error: msg(e), at: t0, ms: Date.now() - t0 };
  }
}

/** Fetch the first KB of a stream URL: proves the signed link plays, not just that it was issued. */
async function firstBytes(url: string) {
  const r = await fetch(url, { headers: { Range: 'bytes=0-1023' } });
  const type = r.headers.get('Content-Type') ?? '';
  await r.body?.cancel();
  if (r.status !== 200 && r.status !== 206) throw new Error(`Stream URL returned ${r.status}`);
  if (/text\/html|application\/json/i.test(type)) throw new Error(`Stream URL returned ${type}, not audio`);
}

async function tokens(
  saved: ProbeTokens | null,
  login: () => Promise<{ access_token: string; refresh_token: string; expires_in: number }>,
  refresh: (rt: string) => Promise<{ access_token: string; refresh_token: string; expires_in: number }>,
  ctx: Ctx,
): Promise<ProbeTokens> {
  const fresh = (
    t: { access_token: string; refresh_token: string; expires_in: number },
    loginAt: number,
  ): ProbeTokens => ({
    access_token: t.access_token,
    refresh_token: t.refresh_token || saved?.refresh_token || '',
    expires_at: Date.now() + t.expires_in * 1000,
    login_at: loginAt,
  });
  if (saved?.refresh_token && Date.now() - saved.login_at < RELOGIN_MS) {
    ctx.step = 'refreshing the sign-in';
    try {
      return fresh(await refresh(saved.refresh_token), saved.login_at);
    } catch {
      /* fall through to a full sign-in */
    }
  }
  ctx.step = 'signing in';
  return fresh(await login(), Date.now());
}

export async function probeNugs(
  creds: ProbeCreds,
  saved: ProbeTokens | null,
): Promise<{ result: ProbeResult; tokens: ProbeTokens | null }> {
  let out: ProbeTokens | null = saved;
  const result = await run('nugs', async (ctx) => {
    if (!creds.email || !creds.password) {
      // nugs' catalog needs a token too, so without an account the most we can check is that sign-in answers.
      ctx.step = 'reaching the nugs sign-in server';
      const r = await fetch('https://id.nugs.net/.well-known/openid-configuration');
      if (!r.ok) throw new Error(`id.nugs.net returned ${r.status}`);
      await r.body?.cancel();
      return { detail: 'Sign-in server up. Playback not checked: no NUGS_EMAIL / NUGS_PASSWORD set.', partial: true };
    }
    const c = creds as Required<ProbeCreds>;
    out = await tokens(
      saved,
      () => nugsLogin(c),
      (rt) => nugsRefresh({ refresh_token: rt }),
      ctx,
    );
    const tok = out.access_token;

    ctx.step = 'reading the account';
    const acct = await nugsMe(tok);
    if (!acct.sub) throw new Error('Signed in, but nugs shows no subscription on the probe account');

    ctx.step = 'searching the catalog';
    const found = await nugsSearch(tok, 'Billy Strings');
    let showId = found.shows[0]?.id;
    if (!showId && found.artists[0]) showId = (await artistShows(tok, found.artists[0].id, 1)).shows[0]?.id;
    if (!showId) throw new Error('Search came back empty');

    ctx.step = 'loading a show';
    const s = await nugsShow(tok, showId);
    const track = s.songs[0];
    if (!track) throw new Error(`Show ${showId} has no tracks`);

    ctx.step = 'asking for a stream';
    const st = await nugsStream(
      tok,
      new URLSearchParams({ trackID: track.trackId, nn_userID: acct.userId, prefer: 'aac', ...acct.sub }),
    );

    ctx.step = 'playing the stream';
    await firstBytes(st.url);
    return { detail: `${s.artist} ${s.date}, "${track.title}" played (${st.format})` };
  });
  return { result, tokens: out };
}

export async function probeLivePhish(
  creds: ProbeCreds,
  saved: ProbeTokens | null,
): Promise<{ result: ProbeResult; tokens: ProbeTokens | null }> {
  let out: ProbeTokens | null = saved;
  const result = await run('livephish', async (ctx) => {
    ctx.step = 'reading the catalog';
    // Last year's list is complete and stable; this year's can be empty in January.
    const year = String(new Date().getUTCFullYear() - 1);
    const { shows } = await lpYear(year);
    if (!shows.length) throw new Error(`Catalog lists no shows for ${year}`);

    ctx.step = 'loading a show';
    const s = await lpShow(shows[0].id);
    const track = s.songs[0];
    if (!track) throw new Error(`Show ${shows[0].id} has no tracks`);

    if (!creds.email || !creds.password) {
      return {
        detail: `Catalog OK (${s.date}). Playback not checked: no LIVEPHISH_EMAIL / LIVEPHISH_PASSWORD set.`,
        partial: true,
      };
    }
    const c = creds as Required<ProbeCreds>;
    out = await tokens(
      saved,
      () => lpLogin(c),
      (rt) => lpRefresh({ refresh_token: rt }),
      ctx,
    );

    ctx.step = 'asking for a stream';
    const st = await lpStream(out.access_token, track.trackId, 'lossy');

    ctx.step = 'playing the stream';
    await firstBytes(st.url);
    return { detail: `${s.artist} ${s.date}, "${track.title}" played (${st.format})` };
  });
  return { result, tokens: out };
}

const NAME: Record<Service, string> = { nugs: 'nugs', livephish: 'LivePhish' };

/** Push text for a change in a service's health, or null when nothing changed worth a ping. */
export function healthMessage(prev: ProbeResult | null, cur: ProbeResult): { title: string; body: string } | null {
  if (!cur.ok && (!prev || prev.ok)) {
    return { title: `${NAME[cur.service]} playback is broken`, body: `Failed while ${cur.step}: ${cur.error}` };
  }
  if (cur.ok && prev && !prev.ok) {
    return { title: `${NAME[cur.service]} is working again`, body: cur.detail ?? 'The daily check passed.' };
  }
  return null;
}
