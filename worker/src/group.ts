import { DurableObject } from 'cloudflare:workers';
import {
  DEFAULT_CONFIG,
  DEFAULT_PROMPT,
  DEFAULT_DISCOVERY,
  curate,
  discover,
  nextRunAt,
  upgradeConfig,
  type DiscoveryConfig,
  type WeeklyConfig,
} from './weekly';
import { buildTaste, discoveryTasteText, tasteText, type ReactionRow } from './taste';
import { candidatesText, gatherCandidates, normName, tapesUnavailable, type Candidates } from './candidates';
import { healthMessage, probeLivePhish, probeNugs, type ProbeResult, type ProbeTokens } from './health';
import { generateVapid, sendPush, type VapidKeys } from './push';
import { DEFAULT_MOOD, cleanMood, moodMix, moodTasteText, type MoodConfig } from './mood';

/** Codes people type: no 0/O or 1/I mixups, case and dashes don't matter. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const randomCode = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
const normCode = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, '');
/** BARRY7K2Q -> BARRY-7K2Q (the last 4 characters are the random part). */
const prettyCode = (c: string) => (c.length > 4 ? `${c.slice(0, -4)}-${c.slice(-4)}` : c);
const JOIN_WORDS = ['JAM', 'TAPE', 'SET', 'GROOVE', 'ENCORE', 'SEGUE'];
const newJoinCode = () =>
  `${JOIN_WORDS[crypto.getRandomValues(new Uint8Array(1))[0] % JOIN_WORDS.length]}-${String(1000 + (crypto.getRandomValues(new Uint16Array(1))[0] % 9000))}`;

type RunKind = 'weekly' | 'discovery' | 'test' | 'mood';

export interface GroupEnv {
  ANTHROPIC_API_KEY?: string;
  /** Only for local testing against a fake Claude. */
  ANTHROPIC_BASE_URL?: string;
  /** Owner recovery key: the owner sets it in the Cloudflare dashboard if every device is signed out. */
  RECOVERY_KEY?: string;
  /** A nugs / LivePhish account for the daily health probe. Without them it skips the playback check. */
  NUGS_EMAIL?: string;
  NUGS_PASSWORD?: string;
  LIVEPHISH_EMAIL?: string;
  LIVEPHISH_PASSWORD?: string;
}

/** The daily nugs / LivePhish check runs at 14:00 UTC (morning in the US). */
const HEALTH_HOUR_UTC = 14;
const nextHealthAt = (from = Date.now()) => {
  const d = new Date(from);
  d.setUTCHours(HEALTH_HOUR_UTC, 0, 0, 0);
  if (d.getTime() <= from) d.setUTCDate(d.getUTCDate() + 1);
  return d.getTime();
};

/**
 * The friends group: members, invite link and shared playlists.
 *
 * One Durable Object instance holds everything in its own SQLite database.
 * Every request runs one at a time inside it, so two friends adding songs at
 * the same moment can't overwrite each other.
 */

interface Member {
  id: string;
  name: string;
  role: 'owner' | 'member';
}

interface TrackIn {
  key?: string;
  [k: string]: unknown;
}

const now = () => Date.now();
const rid = (bytes = 12) =>
  [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
async function sha256(s: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const cleanName = (raw: unknown, max = 40) => {
  const s = String(raw ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
  if (!s) throw new ApiError(400, 'Name required');
  return s;
};

export class Group extends DurableObject<GroupEnv> {
  private sql = this.ctx.storage.sql;

  constructor(ctx: DurableObjectState, env: GroupEnv) {
    super(ctx, env);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS members (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS playlists (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, created_by TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'normal', week TEXT, note TEXT,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS items (
        id TEXT PRIMARY KEY, playlist_id TEXT NOT NULL, position INTEGER NOT NULL,
        track TEXT NOT NULL, added_by TEXT NOT NULL, added_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS items_by_playlist ON items(playlist_id, position);
      CREATE TABLE IF NOT EXISTS reactions (
        item_id TEXT NOT NULL, member_id TEXT NOT NULL, kind TEXT NOT NULL, created_at INTEGER NOT NULL,
        PRIMARY KEY (item_id, member_id, kind)
      );
      CREATE TABLE IF NOT EXISTS comments (
        id TEXT PRIMARY KEY, item_id TEXT NOT NULL, member_id TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS comments_by_item ON comments(item_id, created_at);
      CREATE TABLE IF NOT EXISTS tokens (
        token_hash TEXT PRIMARY KEY, member_id TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS device_codes (
        code TEXT PRIMARY KEY, member_id TEXT NOT NULL, expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY, trigger TEXT NOT NULL, status TEXT NOT NULL,
        started_at INTEGER NOT NULL, finished_at INTEGER, picks TEXT, raw TEXT, error TEXT,
        searches INTEGER, input_tokens INTEGER, output_tokens INTEGER,
        claimed_by TEXT, claimed_at INTEGER, playlist_id TEXT, missed TEXT
      );
      CREATE TABLE IF NOT EXISTS push_subs (
        endpoint TEXT PRIMARY KEY, member_id TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ref_shows (
        id TEXT PRIMARY KEY, artist TEXT NOT NULL, date TEXT NOT NULL, venue TEXT, rating INTEGER, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS feedback (
        id TEXT PRIMARY KEY, member_id TEXT NOT NULL, text TEXT NOT NULL, context TEXT,
        created_at INTEGER NOT NULL, read_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS examples (
        id TEXT PRIMARY KEY, artist TEXT NOT NULL, date TEXT, venue TEXT, song TEXT,
        why TEXT, link TEXT, added_by TEXT NOT NULL, created_at INTEGER NOT NULL
      );
    `);
  }

  private migrated = false;
  /** Columns added after the first release. */
  private migrate() {
    if (this.migrated) return;
    this.migrated = true;
    const cols = this.sql.exec<{ name: string }>('PRAGMA table_info(runs)').toArray().map((c) => c.name);
    if (!cols.includes('dropped')) this.sql.exec('ALTER TABLE runs ADD COLUMN dropped TEXT');
    if (!cols.includes('kind')) this.sql.exec("ALTER TABLE runs ADD COLUMN kind TEXT NOT NULL DEFAULT 'weekly'");
    if (!cols.includes('candidates')) this.sql.exec('ALTER TABLE runs ADD COLUMN candidates TEXT');
    if (!cols.includes('considered')) this.sql.exec('ALTER TABLE runs ADD COLUMN considered TEXT');
    if (!cols.includes('label')) this.sql.exec('ALTER TABLE runs ADD COLUMN label TEXT');
    if (!cols.includes('taste')) this.sql.exec('ALTER TABLE runs ADD COLUMN taste TEXT');
    if (!cols.includes('title')) this.sql.exec('ALTER TABLE runs ADD COLUMN title TEXT');
    // Side B playlists were once saved as 'normal'; relabel them from their runs.
    this.sql.exec(
      "UPDATE playlists SET kind = 'discovery' WHERE kind = 'normal' AND id IN (SELECT playlist_id FROM runs WHERE kind = 'discovery' AND playlist_id IS NOT NULL)",
    );
    const mcols = this.sql.exec<{ name: string }>('PRAGMA table_info(members)').toArray().map((c) => c.name);
    if (!mcols.includes('signin_code')) this.sql.exec('ALTER TABLE members ADD COLUMN signin_code TEXT');
  }

  async fetch(req: Request): Promise<Response> {
    this.migrate();
    await this.ensureHealthSchedule();
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api/, '');
    try {
      const body = req.method === 'POST' ? await req.json<Record<string, unknown>>().catch(() => ({})) : {};
      const data = await this.route(req.method, path, body as Record<string, unknown>, req);
      return Response.json(data);
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 500;
      return Response.json({ error: e instanceof Error ? e.message : 'Server error' }, { status });
    }
  }

  private async route(method: string, path: string, body: Record<string, unknown>, req: Request) {
    // ---- open endpoints ----
    if (method === 'GET' && path === '/status') return { initialized: this.memberCount() > 0 };
    if (method === 'POST' && path === '/group/create') return this.createGroup(body);
    if (method === 'POST' && path === '/join') return this.join(body);
    if (method === 'POST' && path === '/device/redeem') return this.redeemDevice(String(body.code ?? ''));
    if (method === 'POST' && path === '/code') return this.useCode(body);
    if (method === 'POST' && path === '/recover') {
      // Owner locked out of every device: they set RECOVERY_KEY in Cloudflare themselves, then type it here.
      const key = this.env.RECOVERY_KEY;
      if (!key || key.length < 12 || String(body.key ?? '').trim() !== key)
        throw new ApiError(403, 'That recovery key didn’t match the one set in Cloudflare.');
      const owner = this.sql
        .exec<{ id: string; name: string; role: Member['role'] }>("SELECT id, name, role FROM members WHERE role = 'owner' ORDER BY rowid LIMIT 1")
        .toArray()[0];
      if (!owner) throw new ApiError(404, 'This group has no owner yet');
      const token = rid(24);
      this.sql.exec('INSERT INTO tokens (token_hash, member_id, created_at) VALUES (?, ?, ?)', await sha256(token), owner.id, now());
      return { token, ...this.meInfo(owner) };
    }

    // ---- everything else needs a member token ----
    const me = await this.auth(req);
    if (method === 'GET' && path === '/me') return this.meInfo(me);
    if (method === 'POST' && path === '/me/rename') {
      this.sql.exec('UPDATE members SET name = ? WHERE id = ?', cleanName(body.name), me.id);
      return this.meInfo({ ...me, name: cleanName(body.name) });
    }
    if (method === 'POST' && path === '/device/link') return this.deviceLink(me);
    if (method === 'POST' && path === '/invite/rotate') {
      if (me.role !== 'owner') throw new ApiError(403, 'Only the group owner can reset the invite link');
      this.setMeta('invite', rid(10));
      this.setMeta('join_code', newJoinCode());
      return this.meInfo(me);
    }
    if (method === 'POST' && path === '/members/remove') {
      if (me.role !== 'owner') throw new ApiError(403, 'Only the group owner can remove people');
      if (body.id === me.id) throw new ApiError(400, 'You can’t remove yourself');
      this.sql.exec('DELETE FROM members WHERE id = ?', String(body.id));
      this.sql.exec('DELETE FROM tokens WHERE member_id = ?', String(body.id));
      return this.meInfo(me);
    }

    if (path === '/health' || path === '/health/run') {
      if (me.role !== 'owner') throw new ApiError(403, 'Only the group owner can see source health');
      if (method === 'POST' && path === '/health/run') {
        this.setMeta('health_next', String(now()));
        await this.schedule();
      }
      return this.healthInfo();
    }
    if (method === 'GET' && path === '/weekly') return this.weeklyInfo(me);
    if (method === 'POST' && path === '/weekly/config') {
      if (me.role !== 'owner') throw new ApiError(403, 'Only the group owner can change the weekly picks');
      return this.saveConfig(body, me);
    }
    if (method === 'POST' && path === '/weekly/run') {
      if (me.role !== 'owner') throw new ApiError(403, 'Only the group owner can run the weekly picks');
      if (body.kind === 'test' && !this.refMeta()) throw new ApiError(400, 'Make a reference week first');
      return this.requestRun(me, body.kind === 'discovery' ? 'discovery' : body.kind === 'test' ? 'test' : 'weekly');
    }
    if (path.startsWith('/ref')) {
      if (me.role !== 'owner') throw new ApiError(403, 'Only the group owner can use the reference week');
      if (method === 'GET' && path === '/ref') return this.refInfo();
      if (method === 'POST' && path === '/ref/create') return this.createRef();
      if (method === 'POST' && path === '/ref/rate') {
        const r = body.rating === null ? null : Number(body.rating);
        if (r !== null && ![0, 1, 2].includes(r)) throw new ApiError(400, 'Rating is 0, 1 or 2');
        this.sql.exec('UPDATE ref_shows SET rating = ? WHERE id = ?', r, String(body.id));
        return { ok: true };
      }
      if (method === 'POST' && path === '/ref/add') {
        const artist = typeof body.artist === 'string' ? body.artist.trim().slice(0, 100) : '';
        const date = typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : '';
        if (!artist || !date) throw new ApiError(400, 'Need a band and a date (YYYY-MM-DD)');
        this.addRefShow(artist, date, typeof body.venue === 'string' ? body.venue.slice(0, 120) : null, 2);
        return this.refInfo();
      }
      if (method === 'POST' && path === '/ref/delete') {
        this.sql.exec('DELETE FROM ref_shows WHERE id = ?', String(body.id));
        return this.refInfo();
      }
      throw new ApiError(404, 'Not found');
    }
    if (method === 'POST' && path === '/weekly/missed') {
      if (me.role !== 'owner') throw new ApiError(403, 'Only the group owner can teach the weekly picks');
      return this.addExample(me, body);
    }
    if (method === 'POST' && path === '/weekly/examples/delete') {
      if (me.role !== 'owner') throw new ApiError(403, 'Only the group owner can change the weekly picks');
      this.sql.exec('DELETE FROM examples WHERE id = ?', String(body.id));
      return { ok: true, examples: this.examples() };
    }
    if (method === 'GET' && path === '/push/key') return { publicKey: (await this.vapid()).publicKey, subscribed: this.mySubs(me).length };
    if (method === 'POST' && path === '/push/subscribe') return this.subscribe(me, body);
    if (method === 'POST' && path === '/push/unsubscribe') {
      this.sql.exec('DELETE FROM push_subs WHERE endpoint = ? AND member_id = ?', String(body.endpoint ?? ''), me.id);
      return { ok: true };
    }
    if (method === 'POST' && path === '/push/test') {
      const sent = await this.notify({ title: 'Setlist notifications are on', body: 'You’ll get a ping when a new week goes up.', tag: 'test' }, { only: me.id });
      return { ok: true, sent };
    }
    if (method === 'POST' && path === '/feedback') {
      const text = String(body.text ?? '').trim().slice(0, 4000);
      if (!text) throw new ApiError(400, 'Type something first');
      const context = String(body.context ?? '').slice(0, 500);
      this.sql.exec('INSERT INTO feedback (id, member_id, text, context, created_at) VALUES (?, ?, ?, ?, ?)', rid(12), me.id, text, context, now());
      const owner = this.sql.exec<{ id: string }>("SELECT id FROM members WHERE role = 'owner' LIMIT 1").toArray()[0];
      if (owner && owner.id !== me.id) {
        await this.notify(
          { title: `Feedback from ${me.name}`, body: text.length > 140 ? `${text.slice(0, 137)}…` : text, tag: 'feedback', url: '/setlist/#feedback' },
          { only: owner.id },
        ).catch(() => 0);
      }
      return { ok: true };
    }
    if (path.startsWith('/feedback/')) {
      if (me.role !== 'owner') throw new ApiError(403, 'Only the group owner can read feedback');
      if (method === 'GET' && path === '/feedback/list') {
        const rows = this.sql
          .exec<{ id: string; member_id: string; text: string; context: string | null; created_at: number; read_at: number | null; name: string | null }>(
            'SELECT f.*, m.name AS name FROM feedback f LEFT JOIN members m ON m.id = f.member_id ORDER BY f.created_at DESC LIMIT 200',
          )
          .toArray();
        return {
          items: rows.map((r) => ({ id: r.id, from: r.name ?? 'Someone who left', text: r.text, context: r.context, at: r.created_at, read: !!r.read_at })),
        };
      }
      if (method === 'POST' && path === '/feedback/read') {
        this.sql.exec('UPDATE feedback SET read_at = ? WHERE read_at IS NULL', now());
        return { ok: true };
      }
      if (method === 'POST' && path === '/feedback/delete') {
        this.sql.exec('DELETE FROM feedback WHERE id = ?', String(body.id ?? ''));
        return { ok: true };
      }
    }
    if (method === 'GET' && path === '/mood') return this.moodInfo(me);
    if (method === 'POST' && path === '/mood/run') return this.requestMood(me, body);
    if (method === 'POST' && path === '/mood/config') {
      if (me.role !== 'owner') throw new ApiError(403, 'Only the group owner can change mood mix limits');
      return this.saveMoodConfig(me, body);
    }
    if (method === 'GET' && path === '/weekly/pending') return this.pendingRun(me);
    if (method === 'POST' && path === '/weekly/claim') return this.claimRun(me, String(body.id));
    if (method === 'POST' && path === '/weekly/publish') return this.publishRun(me, body);

    // ---- reactions, comments, listens on a playlist song ----
    const item = /^\/items\/([\w-]+)\/(fire|listened|comments|vote)$/.exec(path);
    if (item) {
      const [, itemId, what] = item;
      this.mustHaveItem(itemId);
      if (what === 'fire' && method === 'POST') {
        const had = this.sql.exec("SELECT 1 FROM reactions WHERE item_id = ? AND member_id = ? AND kind = 'fire'", itemId, me.id).toArray().length;
        if (had) this.sql.exec("DELETE FROM reactions WHERE item_id = ? AND member_id = ? AND kind = 'fire'", itemId, me.id);
        else this.sql.exec("INSERT INTO reactions (item_id, member_id, kind, created_at) VALUES (?, ?, 'fire', ?)", itemId, me.id, now());
        return this.social(itemId);
      }
      if (what === 'listened' && method === 'POST') {
        this.sql.exec(
          "INSERT OR IGNORE INTO reactions (item_id, member_id, kind, created_at) VALUES (?, ?, 'listened', ?)",
          itemId,
          me.id,
          now(),
        );
        return this.social(itemId);
      }
      if (what === 'vote' && method === 'POST') return this.vote(me, itemId);
      if (what === 'comments' && method === 'GET') return this.commentsFor(itemId);
      if (what === 'comments' && method === 'POST') {
        const text = String(body.text ?? '').trim().replace(/\s+\n/g, '\n').slice(0, 500);
        if (!text) throw new ApiError(400, 'Say something first');
        this.sql.exec('INSERT INTO comments (id, item_id, member_id, text, created_at) VALUES (?, ?, ?, ?, ?)', rid(8), itemId, me.id, text, now());
        return this.commentsFor(itemId);
      }
    }
    const delComment = /^\/comments\/([\w-]+)\/delete$/.exec(path);
    if (delComment && method === 'POST') {
      const c = this.sql.exec<{ item_id: string; member_id: string }>('SELECT item_id, member_id FROM comments WHERE id = ?', delComment[1]).toArray()[0];
      if (!c) throw new ApiError(404, 'Comment already deleted');
      if (c.member_id !== me.id && me.role !== 'owner') throw new ApiError(403, 'You can only delete your own comments');
      this.sql.exec('DELETE FROM comments WHERE id = ?', delComment[1]);
      return this.commentsFor(c.item_id);
    }

    if (method === 'GET' && path === '/playlists') return this.allPlaylists();
    if (method === 'POST' && path === '/playlists') return this.createPlaylist(me, body);

    const m = /^\/playlists\/([\w-]+)(?:\/(\w+))?$/.exec(path);
    if (m && method === 'POST') {
      const [, id, action] = m;
      this.mustExist(id);
      switch (action) {
        case 'rename':
          this.sql.exec('UPDATE playlists SET name = ? WHERE id = ?', cleanName(body.name, 80), id);
          break;
        case 'delete': {
          const p = this.sql.exec<{ created_by: string }>('SELECT created_by FROM playlists WHERE id = ?', id).one();
          if (me.role !== 'owner' && p.created_by !== me.id)
            throw new ApiError(403, 'Only whoever made this playlist can delete it');
          for (const it of this.sql.exec<{ id: string }>('SELECT id FROM items WHERE playlist_id = ?', id).toArray()) {
            this.sql.exec('DELETE FROM reactions WHERE item_id = ?', it.id);
            this.sql.exec('DELETE FROM comments WHERE item_id = ?', it.id);
          }
          this.sql.exec('DELETE FROM items WHERE playlist_id = ?', id);
          this.sql.exec('DELETE FROM playlists WHERE id = ?', id);
          return { deleted: id };
        }
        case 'add':
          this.addItems(id, me, (body.tracks as TrackIn[]) ?? []);
          break;
        case 'remove':
          this.sql.exec('DELETE FROM items WHERE playlist_id = ? AND id = ?', id, String(body.key));
          this.sql.exec('DELETE FROM reactions WHERE item_id = ?', String(body.key));
          this.sql.exec('DELETE FROM comments WHERE item_id = ?', String(body.key));
          this.renumber(id);
          break;
        case 'move':
          this.move(id, Number(body.from), Number(body.to));
          break;
        case 'replace': {
          // Swap one song for another in place (e.g. a different jam from the same show).
          const key = String(body.key ?? '');
          const t = body.track as TrackIn;
          const p = this.sql.exec<{ created_by: string }>('SELECT created_by FROM playlists WHERE id = ?', id).one();
          if (me.role !== 'owner' && p.created_by !== me.id) throw new ApiError(403, 'Only the owner can swap songs here');
          if (!t || typeof t !== 'object' || !t.title) throw new ApiError(400, 'Bad track');
          const json = JSON.stringify({ ...t, key, addedBy: undefined, social: undefined, addedAt: undefined });
          if (json.length > 8000) throw new ApiError(400, 'Track too big');
          this.sql.exec('UPDATE items SET track = ? WHERE playlist_id = ? AND id = ?', json, id, key);
          // Fires and comments were about the old song.
          this.sql.exec('DELETE FROM reactions WHERE item_id = ?', key);
          this.sql.exec('DELETE FROM comments WHERE item_id = ?', key);
          break;
        }
        default:
          throw new ApiError(404, 'Unknown action');
      }
      this.touch(id);
      return this.playlist(id);
    }
    throw new ApiError(404, 'Not found');
  }

  /* ---- members ------------------------------------------------------ */

  /** This group's VAPID signing key, made on first use. */
  private async vapid(): Promise<VapidKeys> {
    const saved = this.getMeta('vapid');
    if (saved) return JSON.parse(saved) as VapidKeys;
    const keys = await generateVapid();
    this.setMeta('vapid', JSON.stringify(keys));
    return keys;
  }

  private mySubs(me: Member) {
    return this.sql.exec<{ endpoint: string }>('SELECT endpoint FROM push_subs WHERE member_id = ?', me.id).toArray();
  }

  private subscribe(me: Member, body: Record<string, unknown>) {
    const endpoint = String(body.endpoint ?? '');
    const keys = (body.keys ?? {}) as { p256dh?: unknown; auth?: unknown };
    if (!/^(https:\/\/|http:\/\/127\.0\.0\.1:)/.test(endpoint) || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string')
      throw new ApiError(400, 'That subscription looks wrong');
    this.sql.exec(
      'INSERT INTO push_subs (endpoint, member_id, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET member_id = excluded.member_id, p256dh = excluded.p256dh, auth = excluded.auth',
      endpoint.slice(0, 1000),
      me.id,
      keys.p256dh.slice(0, 200),
      keys.auth.slice(0, 100),
      now(),
    );
    return { ok: true };
  }

  /** Push to every subscribed device (or one member's), dropping dead subscriptions. */
  private async notify(msg: { title: string; body: string; tag?: string; url?: string }, opts: { only?: string; except?: string } = {}) {
    const subs = this.sql
      .exec<{ endpoint: string; member_id: string; p256dh: string; auth: string }>('SELECT * FROM push_subs ORDER BY created_at DESC LIMIT 45')
      .toArray()
      .filter((x) => (!opts.only || x.member_id === opts.only) && x.member_id !== opts.except);
    if (!subs.length) return 0;
    const keys = await this.vapid();
    const results = await Promise.all(subs.map((x) => sendPush(x, { url: '/setlist/', ...msg }, keys)));
    results.forEach((r, i) => r === 'gone' && this.sql.exec('DELETE FROM push_subs WHERE endpoint = ?', subs[i].endpoint));
    return results.filter((r) => r === 'ok').length;
  }

  /** "This Week is up" text for a finished run. */
  private runMessage(kind: RunKind, all: { artist: string; backup?: boolean }[]) {
    const picks = all.filter((p) => !p.backup);
    const bands = [...new Set(picks.map((p) => p.artist))];
    const list = bands.slice(0, 3).join(', ') + (bands.length > 3 ? ' & more' : '');
    return kind === 'discovery'
      ? { title: 'Side B: New to Your Radar', body: `${bands.length} new band${bands.length === 1 ? '' : 's'} to check out: ${list}`, tag: 'side-b' }
      : { title: 'This Week is up', body: `${picks.length} jam${picks.length === 1 ? '' : 's'}: ${list}`, tag: 'side-a' };
  }

  private ownerId() {
    return this.sql.exec<{ id: string }>("SELECT id FROM members WHERE role = 'owner' ORDER BY rowid LIMIT 1").toArray()[0]?.id ?? null;
  }

  private memberCount() {
    return this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM members').one().n;
  }
  private getMeta(key: string) {
    return this.sql.exec<{ value: string }>('SELECT value FROM meta WHERE key = ?', key).toArray()[0]?.value ?? null;
  }
  private setMeta(key: string, value: string) {
    this.sql.exec('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
  }

  private async addMember(name: string, role: Member['role']) {
    const token = rid(24);
    const id = rid(8);
    this.sql.exec(
      'INSERT INTO members (id, name, token_hash, role, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?)',
      id,
      name,
      await sha256(token),
      role,
      now(),
      now(),
    );
    return { token, member: { id, name, role } as Member };
  }

  /** First person in creates the group and becomes its owner. Closed after that. */
  private async createGroup(body: Record<string, unknown>) {
    if (this.memberCount() > 0) throw new ApiError(409, 'This group already exists. Ask for the invite link.');
    const name = cleanName(body.name);
    this.setMeta('invite', rid(10));
    const out = await this.addMember(name, 'owner');
    return { ...out, ...this.meInfo(out.member) };
  }

  private async join(body: Record<string, unknown>) {
    const invite = this.getMeta('invite');
    const given = String(body.invite ?? '');
    // Old long invite links keep working; the short group code is what people type.
    if (!(invite && given === invite) && normCode(given) !== normCode(this.joinCode()))
      throw new ApiError(403, 'That group code isn’t right. Check it with whoever invited you.');
    const out = await this.addMember(cleanName(body.name), 'member');
    return { ...out, ...this.meInfo(out.member) };
  }

  private async auth(req: Request): Promise<Member> {
    const token = req.headers.get('X-Setlist-Token');
    if (!token) throw new ApiError(401, 'Not signed in to the group');
    const hash = await sha256(token);
    const row = this.sql
      .exec<{ id: string; name: string; role: Member['role'] }>(
        `SELECT id, name, role FROM members WHERE token_hash = ?1
         OR id = (SELECT member_id FROM tokens WHERE token_hash = ?1)`,
        hash,
      )
      .toArray()[0];
    if (!row) throw new ApiError(401, 'Your group sign-in was removed or expired');
    this.sql.exec('UPDATE members SET last_seen = ? WHERE id = ?', now(), row.id);
    return row;
  }

  /* ---- codes you can type: the group code, and each member's own sign-in code ---- */

  /** The short group code friends type to join (JAM-4821). */
  private joinCode() {
    let c = this.getMeta('join_code');
    if (!c) {
      c = newJoinCode();
      this.setMeta('join_code', c);
    }
    return c;
  }

  /** Your permanent sign-in code (BARRY-7K2Q): type it on any device to be you again. */
  private signinCode(id: string, name: string) {
    const row = this.sql.exec<{ signin_code: string | null }>('SELECT signin_code FROM members WHERE id = ?', id).toArray()[0];
    if (row?.signin_code) return row.signin_code;
    const prefix = name.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 6) || 'FAN';
    for (;;) {
      const code = `${prefix}-${randomCode(4)}`;
      const taken = this.sql.exec('SELECT 1 FROM members WHERE signin_code = ?', normCode(code)).toArray().length;
      if (taken) continue;
      this.sql.exec('UPDATE members SET signin_code = ? WHERE id = ?', normCode(code), id);
      return normCode(code);
    }
  }

  /**
   * One box for any code: your sign-in code signs you in; the group code joins
   * (asking for a name first). Old links pasted in still work too.
   */
  private async useCode(body: Record<string, unknown>) {
    const raw = String(body.code ?? '').trim();
    const device = /device=([\w-]+)/.exec(raw)?.[1];
    if (device) return { kind: 'signed-in', ...(await this.redeemDevice(device)) };
    const join = /join=([\w-]+)/.exec(raw)?.[1];
    const code = normCode(join ?? raw);
    if (!code) throw new ApiError(400, 'Type your code');
    const member = this.sql
      .exec<{ id: string; name: string; role: Member['role'] }>('SELECT id, name, role FROM members WHERE signin_code = ?', code)
      .toArray()[0];
    if (member) {
      const token = rid(24);
      this.sql.exec('INSERT INTO tokens (token_hash, member_id, created_at) VALUES (?, ?, ?)', await sha256(token), member.id, now());
      return { kind: 'signed-in', token, ...this.meInfo(member) };
    }
    const invite = this.getMeta('invite');
    const isJoin = code === normCode(this.joinCode()) || (!!invite && (join ?? raw) === invite);
    if (!isJoin) throw new ApiError(404, 'That code didn’t match. Check it with whoever invited you.');
    if (!String(body.name ?? '').trim()) return { kind: 'need-name' };
    return { kind: 'signed-in', ...(await this.join({ invite: join ?? raw, name: body.name })) };
  }

  private meInfo(me: Member) {
    const members = this.sql
      .exec<{ id: string; name: string; role: string; last_seen: number }>(
        'SELECT id, name, role, last_seen FROM members ORDER BY created_at',
      )
      .toArray()
      .map((r) => ({ id: r.id, name: r.name, role: r.role, lastSeen: r.last_seen }));
    return {
      me: { ...me, signinCode: prettyCode(this.signinCode(me.id, me.name)) },
      members,
      invite: this.getMeta('invite'),
      joinCode: prettyCode(normCode(this.joinCode())),
      ...(me.role === 'owner'
        ? { unreadFeedback: this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM feedback WHERE read_at IS NULL').one().n }
        : {}),
    };
  }

  /* ---- social: fires, listens, comments ------------------------------ */

  private mustHaveItem(id: string) {
    if (!this.sql.exec('SELECT 1 FROM items WHERE id = ?', id).toArray().length) throw new ApiError(404, 'That song was removed');
  }

  /** Who fired / listened to a song (member ids) and how many comments it has. */
  private social(itemId: string) {
    const rows = this.sql.exec<{ member_id: string; kind: string }>('SELECT member_id, kind FROM reactions WHERE item_id = ?', itemId).toArray();
    const comments = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM comments WHERE item_id = ?', itemId).one().n;
    return {
      fire: rows.filter((r) => r.kind === 'fire').map((r) => r.member_id),
      listened: rows.filter((r) => r.kind === 'listened').map((r) => r.member_id),
      vote: rows.filter((r) => r.kind === 'vote').map((r) => r.member_id),
      comments,
    };
  }

  /**
   * Jam of the week: one vote each, on a Side A jam in the newest weekly
   * playlist. Voting again moves your vote; voting for your pick takes it back.
   * The poll closes when the next week publishes. Answers with every song's
   * social in that playlist, since a moved vote changes two of them.
   */
  private vote(me: Member, itemId: string) {
    const it = this.sql.exec<{ playlist_id: string; track: string }>('SELECT playlist_id, track FROM items WHERE id = ?', itemId).one();
    const latest = this.sql.exec<{ id: string }>("SELECT id FROM playlists WHERE kind = 'weekly' ORDER BY created_at DESC LIMIT 1").toArray()[0];
    if (latest?.id !== it.playlist_id) throw new ApiError(409, 'Voting closed when the next week dropped');
    if (isHistoryTrack(it.track)) throw new ApiError(400, 'Only Side A jams are on the ballot');
    const had = this.sql.exec("SELECT 1 FROM reactions WHERE item_id = ? AND member_id = ? AND kind = 'vote'", itemId, me.id).toArray().length;
    this.sql.exec(
      "DELETE FROM reactions WHERE kind = 'vote' AND member_id = ? AND item_id IN (SELECT id FROM items WHERE playlist_id = ?)",
      me.id,
      it.playlist_id,
    );
    if (!had) this.sql.exec("INSERT INTO reactions (item_id, member_id, kind, created_at) VALUES (?, ?, 'vote', ?)", itemId, me.id, now());
    const ids = this.sql.exec<{ id: string }>('SELECT id FROM items WHERE playlist_id = ?', it.playlist_id).toArray();
    return { social: Object.fromEntries(ids.map((r) => [r.id, this.social(r.id)])) };
  }

  private commentsFor(itemId: string) {
    const names = this.memberNames();
    const list = this.sql
      .exec<{ id: string; member_id: string; text: string; created_at: number }>(
        'SELECT id, member_id, text, created_at FROM comments WHERE item_id = ? ORDER BY created_at',
        itemId,
      )
      .toArray()
      .map((c) => ({ id: c.id, memberId: c.member_id, name: names.get(c.member_id) ?? 'someone', text: c.text, at: c.created_at }));
    return { comments: list, social: this.social(itemId) };
  }

  /* ---- your other devices ------------------------------------------- */

  /** A one-time code (good for 15 minutes) that signs another device in as you. */
  private deviceLink(me: Member) {
    this.sql.exec('DELETE FROM device_codes WHERE expires_at < ?', now());
    const code = rid(12);
    this.sql.exec('INSERT INTO device_codes (code, member_id, expires_at) VALUES (?, ?, ?)', code, me.id, now() + 15 * 60000);
    return { code, expiresAt: now() + 15 * 60000 };
  }

  private async redeemDevice(code: string) {
    const row = this.sql
      .exec<{ member_id: string; expires_at: number }>('SELECT member_id, expires_at FROM device_codes WHERE code = ?', code)
      .toArray()[0];
    this.sql.exec('DELETE FROM device_codes WHERE code = ?', code); // one use only
    if (!row || row.expires_at < now()) throw new ApiError(403, 'That device link expired or was already used. Make a new one.');
    const member = this.sql
      .exec<{ id: string; name: string; role: Member['role'] }>('SELECT id, name, role FROM members WHERE id = ?', row.member_id)
      .toArray()[0];
    if (!member) throw new ApiError(403, 'That member was removed from the group');
    const token = rid(24);
    this.sql.exec('INSERT INTO tokens (token_hash, member_id, created_at) VALUES (?, ?, ?)', await sha256(token), member.id, now());
    return { token, ...this.meInfo(member) };
  }

  /* ---- playlists ---------------------------------------------------- */

  private memberNames() {
    const map = new Map<string, string>();
    for (const r of this.sql.exec<{ id: string; name: string }>('SELECT id, name FROM members')) map.set(r.id, r.name);
    return map;
  }

  private mustExist(id: string) {
    if (!this.sql.exec('SELECT 1 FROM playlists WHERE id = ?', id).toArray().length)
      throw new ApiError(404, 'That playlist was deleted');
  }

  private touch(id: string) {
    this.sql.exec('UPDATE playlists SET updated_at = ? WHERE id = ?', now(), id);
  }

  private addItems(id: string, me: Member, tracks: TrackIn[]) {
    if (!Array.isArray(tracks) || tracks.length > 500) throw new ApiError(400, 'Bad track list');
    let pos =
      this.sql.exec<{ p: number | null }>('SELECT MAX(position) AS p FROM items WHERE playlist_id = ?', id).one().p ?? -1;
    for (const t of tracks) {
      if (!t || typeof t !== 'object' || !t.title) continue;
      const key = rid(8);
      const json = JSON.stringify({ ...t, key, addedBy: undefined, social: undefined, addedAt: undefined });
      if (json.length > 8000) continue;
      this.sql.exec(
        'INSERT INTO items (id, playlist_id, position, track, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?)',
        key,
        id,
        ++pos,
        json,
        me.id,
        now(),
      );
    }
  }

  private renumber(id: string) {
    const rows = this.sql.exec<{ id: string }>('SELECT id FROM items WHERE playlist_id = ? ORDER BY position', id).toArray();
    rows.forEach((r, i) => this.sql.exec('UPDATE items SET position = ? WHERE id = ?', i, r.id));
  }

  private move(id: string, from: number, to: number) {
    const rows = this.sql.exec<{ id: string }>('SELECT id FROM items WHERE playlist_id = ? ORDER BY position', id).toArray();
    if (!(from >= 0 && from < rows.length && to >= 0 && to < rows.length)) return;
    const [r] = rows.splice(from, 1);
    rows.splice(to, 0, r);
    rows.forEach((row, i) => this.sql.exec('UPDATE items SET position = ? WHERE id = ?', i, row.id));
  }

  private createPlaylist(me: Member, body: Record<string, unknown>) {
    const id = rid(8);
    this.sql.exec(
      'INSERT INTO playlists (id, name, created_by, kind, week, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      cleanName(body.name ?? 'Untitled', 80),
      me.id,
      body.kind === 'weekly' || body.kind === 'discovery' || body.kind === 'mood' ? body.kind : 'normal',
      typeof body.week === 'string' ? body.week.slice(0, 10) : null,
      typeof body.note === 'string' ? body.note.slice(0, 500) : null,
      Number(body.createdAt) || now(),
      now(),
    );
    if (Array.isArray(body.tracks)) this.addItems(id, me, body.tracks as TrackIn[]);
    return this.playlist(id);
  }

  private playlist(id: string, names = this.memberNames()) {
    const p = this.sql
      .exec<{ id: string; name: string; created_by: string; kind: string; week: string | null; note: string | null; created_at: number; updated_at: number }>(
        'SELECT * FROM playlists WHERE id = ?',
        id,
      )
      .one();
    const tracks = this.sql
      .exec<{ id: string; track: string; added_by: string; added_at: number }>(
        'SELECT id, track, added_by, added_at FROM items WHERE playlist_id = ? ORDER BY position',
        id,
      )
      .toArray()
      .map((r) => ({
        ...JSON.parse(r.track),
        key: r.id,
        addedBy: names.get(r.added_by) ?? 'someone',
        addedAt: r.added_at,
        social: this.social(r.id),
      }));
    return {
      id: p.id,
      name: p.name,
      kind: p.kind,
      week: p.week,
      note: p.note,
      createdBy: names.get(p.created_by) ?? 'someone',
      createdById: p.created_by,
      createdAt: p.created_at,
      updatedAt: p.updated_at,
      tracks,
    };
  }

  private allPlaylists() {
    const names = this.memberNames();
    return this.sql
      .exec<{ id: string }>('SELECT id FROM playlists ORDER BY updated_at DESC')
      .toArray()
      .map((r) => this.playlist(r.id, names));
  }

  /* ---- weekly picks: Side A (jams, Mondays) + Side B (new bands, Thursdays) ---- */

  private config(): WeeklyConfig {
    const raw = this.getMeta('weekly_config');
    if (!raw) return DEFAULT_CONFIG;
    try {
      return upgradeConfig(JSON.parse(raw));
    } catch {
      return DEFAULT_CONFIG;
    }
  }

  private discoveryConfig(): DiscoveryConfig {
    const raw = this.getMeta('discovery_config');
    if (!raw) return DEFAULT_DISCOVERY;
    try {
      return { ...DEFAULT_DISCOVERY, ...JSON.parse(raw) };
    } catch {
      return DEFAULT_DISCOVERY;
    }
  }

  private cfgFor(kind: RunKind) {
    return kind === 'discovery' ? this.discoveryConfig() : this.config();
  }

  // ---- reference week: a frozen week you rate once, for scoring prompt changes ----

  private refMeta(): { today: number; createdAt: number; fromRun: string; candidates: string; taped?: { artist: string; date: string }[] } | null {
    const m = this.getMeta('ref');
    return m ? JSON.parse(m) : null;
  }

  private addRefShow(artist: string, date: string, venue: string | null, rating: number | null = null) {
    const key = normName(artist);
    const dup = this.sql
      .exec<{ id: string; artist: string; rating: number | null }>('SELECT id, artist, rating FROM ref_shows WHERE date = ?', date)
      .toArray()
      .find((r) => normName(r.artist) === key);
    if (dup) {
      if (rating != null && dup.rating == null) this.sql.exec('UPDATE ref_shows SET rating = ? WHERE id = ?', rating, dup.id);
      return;
    }
    this.sql.exec('INSERT INTO ref_shows (id, artist, date, venue, rating, created_at) VALUES (?, ?, ?, ?, ?, ?)', rid(8), artist, date, venue, rating, now());
  }

  private refInfo() {
    const ref = this.refMeta();
    const shows = this.sql
      .exec<Record<string, any>>('SELECT * FROM ref_shows ORDER BY date DESC, artist')
      .toArray()
      .map((r) => ({ id: r.id, artist: r.artist, date: r.date, venue: r.venue, rating: r.rating ?? null }));
    const tests = this.sql
      .exec<Record<string, any>>("SELECT * FROM runs WHERE kind = 'test' ORDER BY started_at DESC LIMIT 10")
      .toArray()
      .map((r) => ({ ...this.runRow(r), label: r.label ?? null }));
    return { ref: ref ? { today: ref.today, createdAt: ref.createdAt } : null, shows, tests, running: !!this.runningRun() };
  }

  /** Freeze the latest run's candidate list and every show the runs considered. */
  private createRef() {
    const run = this.sql
      .exec<Record<string, any>>("SELECT * FROM runs WHERE kind = 'weekly' AND candidates IS NOT NULL ORDER BY started_at DESC LIMIT 1")
      .toArray()[0];
    if (!run) throw new ApiError(400, 'Run Side A once first, so there’s a candidate list to freeze');
    const cands = JSON.parse(run.candidates) as Candidates;
    const today = Number(run.started_at);
    const end = new Date(today).toISOString().slice(0, 10);
    const windowStart = new Date(today - (this.config().windowDays + 1) * 864e5).toISOString().slice(0, 10);
    const inWindow = (d: string | null | undefined): d is string => !!d && d >= windowStart && d <= end;
    this.sql.exec('DELETE FROM ref_shows');
    this.setMeta(
      'ref',
      JSON.stringify({ today, createdAt: now(), fromRun: run.id, candidates: candidatesText(cands), taped: cands.shows.map((x) => ({ artist: x.artist, date: x.date })) }),
    );
    const runs = this.sql
      .exec<Record<string, any>>("SELECT picks, considered FROM runs WHERE kind = 'weekly' AND started_at > ? ORDER BY started_at DESC LIMIT 20", today - 2 * 864e5)
      .toArray();
    // Shows you added by hand were musts by definition.
    for (const e of this.examples()) if (inWindow(e.date)) this.addRefShow(e.artist, e.date, e.venue, 2);
    for (const r of runs) {
      for (const p of (r.picks ? JSON.parse(r.picks) : []) as { artist: string; date: string | null; venue?: string | null }[])
        if (inWindow(p.date)) this.addRefShow(p.artist, p.date, p.venue ?? null);
      for (const c of (r.considered ? JSON.parse(r.considered) : []) as { artist: string; date: string | null }[])
        if (inWindow(c.date) && !c.artist.includes('/')) this.addRefShow(c.artist, c.date, null);
    }
    for (const sh of cands.shows) if (inWindow(sh.date)) this.addRefShow(sh.artist, sh.date, sh.venue || null);
    return this.refInfo();
  }

  private nextFor(kind: RunKind, from = Date.now()) {
    if (kind === 'test') return null;
    const c = this.cfgFor(kind);
    return c.enabled ? nextRunAt(c, from) : null;
  }

  private requested(): RunKind[] {
    return (this.getMeta('run_requested') ?? '').split(',').filter((k): k is RunKind => k === 'weekly' || k === 'discovery' || k === 'test');
  }

  /** One alarm drives both schedules and any "Run now": set it to whichever comes first. */
  private async schedule() {
    if (this.runningRun()) return; // the alarm handler reschedules when it finishes
    const times = [
      this.requested().length ? Date.now() + 500 : null,
      this.getMeta('notify_pending') || this.getMeta('owner_alert_pending') || this.getMeta('mood_notify_pending') ? Date.now() + 1000 : null,
      this.queuedMood() ? Date.now() + 500 : null,
      this.nextFor('weekly'),
      this.nextFor('discovery'),
      this.getMeta('health_next') ? Math.max(Number(this.getMeta('health_next')), Date.now() + 1000) : null,
    ].filter(
      (t): t is number => t != null,
    );
    if (!times.length) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const want = Math.min(...times);
    const have = await this.ctx.storage.getAlarm();
    if (have == null || Math.abs(have - want) > 60000) await this.ctx.storage.setAlarm(want);
  }

  private runningRun() {
    return this.sql
      .exec<{ id: string; started_at: number }>("SELECT id, started_at FROM runs WHERE status = 'running' ORDER BY started_at DESC LIMIT 1")
      .toArray()
      .find((r) => now() - r.started_at < 20 * 60000); // a run stuck >20 min counts as dead
  }

  private runRow(r: Record<string, any>, full = false) {
    return {
      id: r.id,
      kind: (r.kind ?? 'weekly') as RunKind,
      trigger: r.trigger,
      status: r.status,
      startedAt: r.started_at,
      finishedAt: r.finished_at,
      picks: r.picks ? JSON.parse(r.picks) : [],
      error: r.error,
      searches: r.searches,
      inputTokens: r.input_tokens,
      outputTokens: r.output_tokens,
      playlistId: r.playlist_id,
      missed: r.missed ? JSON.parse(r.missed) : [],
      dropped: r.dropped ? JSON.parse(r.dropped) : [],
      considered: r.considered ? JSON.parse(r.considered) : [],
      ...(full ? { raw: r.raw, candidates: r.candidates ? JSON.parse(r.candidates) : null, taste: r.taste ?? null } : {}),
    };
  }

  private async weeklyInfo(me: Member) {
    await this.schedule();
    const cfg = this.config();
    const disc = this.discoveryConfig();
    const owner = me.role === 'owner';
    const runs = this.sql
      .exec<Record<string, any>>("SELECT * FROM runs WHERE kind IN ('weekly', 'discovery') ORDER BY started_at DESC LIMIT 10")
      .toArray()
      .map((r) => this.runRow(r, owner));
    return {
      config: owner ? cfg : { ...cfg, prompt: undefined },
      discovery: owner ? disc : { ...disc, prompt: undefined },
      nextRun: this.nextFor('weekly'),
      nextDiscovery: this.nextFor('discovery'),
      hasKey: !!this.env.ANTHROPIC_API_KEY,
      runs,
      ...(owner ? { examples: this.examples() } : {}),
    };
  }

  /** Every 🔥, listen and jam-of-the-week vote on a shared playlist song, for the group-taste block. */
  private reactionRows(): ReactionRow[] {
    return this.sql
      .exec<{ item_id: string; member_id: string; kind: string; created_at: number; pkind: string; track: string }>(
        `SELECT r.item_id, r.member_id, r.kind, r.created_at, p.kind AS pkind, i.track
           FROM reactions r JOIN items i ON i.id = r.item_id JOIN playlists p ON p.id = i.playlist_id
          WHERE r.kind IN ('fire', 'listened', 'vote')`,
      )
      .toArray()
      .map((r) => ({ itemId: r.item_id, memberId: r.member_id, kind: r.kind, createdAt: r.created_at, playlistKind: r.pkind, track: r.track }));
  }

  /** Shows the owner said a run missed. They calibrate future prompts. */
  private examples() {
    return this.sql
      .exec<Record<string, any>>('SELECT * FROM examples ORDER BY created_at DESC LIMIT 40')
      .toArray()
      .map((r) => ({ id: r.id, artist: r.artist, date: r.date, venue: r.venue, song: r.song, why: r.why, link: r.link, createdAt: r.created_at }));
  }

  private addExample(me: Member, body: Record<string, unknown>) {
    const str = (v: unknown, n: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
    const artist = str(body.artist, 100);
    if (!artist) throw new ApiError(400, 'Which band?');
    const date = str(body.date, 10);
    this.sql.exec(
      'INSERT INTO examples (id, artist, date, venue, song, why, link, added_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      rid(8),
      artist,
      date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
      str(body.venue, 120),
      str(body.song, 120),
      str(body.why, 400),
      str(body.link, 400),
      me.id,
      now(),
    );
    return { ok: true, examples: this.examples() };
  }

  private async saveConfig(body: Record<string, unknown>, me: Member) {
    const num = (v: unknown, lo: number, hi: number, d: number) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d;
    };
    const prompt = (cur: string) => (typeof body.prompt === 'string' && body.prompt.trim() ? body.prompt.slice(0, 8000) : cur);
    const model = (cur: string) => (typeof body.model === 'string' && /^claude-[\w.-]+$/.test(body.model) ? body.model : cur);

    if (body.kind === 'discovery') {
      const cur = this.discoveryConfig();
      const next: DiscoveryConfig = {
        ...cur,
        enabled: body.enabled === undefined ? cur.enabled : !!body.enabled,
        day: num(body.day ?? cur.day, 0, 6, cur.day),
        hour: num(body.hour ?? cur.hour, 0, 23, cur.hour),
        bands: num(body.bands ?? cur.bands, 1, 3, cur.bands),
        songsPerBand: num(body.songsPerBand ?? cur.songsPerBand, 1, 5, cur.songsPerBand),
        autoPublish: body.autoPublish === undefined ? cur.autoPublish : !!body.autoPublish,
        prompt: body.resetPrompt ? DEFAULT_DISCOVERY.prompt : prompt(cur.prompt),
        model: model(cur.model),
      };
      this.setMeta('discovery_config', JSON.stringify(next));
    } else {
      const cur = this.config();
      const list = (v: unknown, d: string[]) =>
        Array.isArray(v) ? (v as unknown[]).map((b) => String(b).trim()).filter(Boolean).slice(0, 30) : d;
      const limits = (v: unknown, d: Record<string, number>) => {
        if (!v || typeof v !== 'object') return d;
        const out: Record<string, number> = {};
        for (const [k, n] of Object.entries(v as Record<string, unknown>).slice(0, 20)) {
          const name = String(k).trim().slice(0, 60);
          if (name) out[name] = num(n, 0, 5, 1);
        }
        return out;
      };
      const next: WeeklyConfig = {
        ...cur,
        enabled: body.enabled === undefined ? cur.enabled : !!body.enabled,
        day: num(body.day ?? cur.day, 0, 6, cur.day),
        hour: num(body.hour ?? cur.hour, 0, 23, cur.hour),
        watchlist: list(body.watchlist, cur.watchlist),
        picks: num(body.picks ?? cur.picks, 3, 15, cur.picks),
        maxPerBand: num(body.maxPerBand ?? cur.maxPerBand, 1, 3, cur.maxPerBand),
        bandLimits: limits(body.bandLimits, cur.bandLimits),
        windowDays: num(body.windowDays ?? cur.windowDays, 3, 60, cur.windowDays),
        newArtists: num(body.newArtists ?? cur.newArtists, 0, 3, cur.newArtists),
        autoPublish: body.autoPublish === undefined ? cur.autoPublish : !!body.autoPublish,
        prompt: body.resetPrompt ? DEFAULT_CONFIG.prompt : prompt(cur.prompt),
        model: model(cur.model),
      };
      this.setMeta('weekly_config', JSON.stringify(next));
    }
    await this.ctx.storage.deleteAlarm();
    await this.schedule();
    return this.weeklyInfo(me);
  }

  private async requestRun(me: Member, kind: RunKind) {
    if (!this.env.ANTHROPIC_API_KEY) throw new ApiError(400, 'No Anthropic API key on the server yet');
    if (this.runningRun()) throw new ApiError(409, 'A run is already going. Give it a few minutes.');
    const req = new Set(this.requested());
    req.add(kind);
    this.setMeta('run_requested', [...req].join(','));
    await this.ctx.storage.setAlarm(Date.now() + 500);
    return this.weeklyInfo(me);
  }

  /** The alarm: runs whatever is due (scheduled or "Run now"), then sets the next alarm. */
  async alarm() {
    this.migrate();
    const pending = this.getMeta('notify_pending');
    const alert = this.getMeta('owner_alert_pending');
    const moodNote = this.getMeta('mood_notify_pending');
    if (pending || alert || moodNote) {
      this.sql.exec("DELETE FROM meta WHERE key IN ('notify_pending', 'owner_alert_pending', 'mood_notify_pending')");
      if (pending) await this.notify(JSON.parse(pending)).catch(() => 0);
      const owner = alert ? this.ownerId() : null;
      if (alert && owner) await this.notify(JSON.parse(alert), { only: owner }).catch(() => 0);
      if (moodNote) {
        const { only, ...msg } = JSON.parse(moodNote) as { only: string; title: string; body: string; tag: string };
        await this.notify(msg, { only }).catch(() => 0);
      }
      await this.schedule();
      return;
    }
    const manual = this.requested();
    this.sql.exec("DELETE FROM meta WHERE key = 'run_requested'");
    const due = new Set<RunKind>(manual);
    // A scheduled time that came due in the last 10 minutes.
    for (const k of ['weekly', 'discovery'] as RunKind[]) {
      const t = this.nextFor(k, Date.now() - 10 * 60000);
      if (t != null && t <= Date.now() + 60000) due.add(k);
    }
    // One job per alarm (each alarm has its own outbound-request budget): weekly runs first,
    // then a queued mood mix, then the daily health probe. Whatever waits stays due for the next alarm.
    const canRun = !!this.env.ANTHROPIC_API_KEY && !this.runningRun();
    const mood = canRun && !due.size ? this.queuedMood() : null;
    if (canRun && due.size) {
      for (const k of due) await this.runOne(k, manual.includes(k) ? 'manual' : 'weekly');
    } else if (mood) {
      await this.runMood(mood.id);
    } else if (Number(this.getMeta('health_next') ?? Infinity) <= Date.now() + 60000) {
      await this.runHealth();
    }
    await this.schedule();
  }

  /* ---- nugs / LivePhish health probe ---------------------------------- */

  private healthScheduled = false;
  /** Start the daily probe on a group that predates it (the alarm may not be set at all). */
  private async ensureHealthSchedule() {
    if (this.healthScheduled) return;
    this.healthScheduled = true;
    if (this.getMeta('health_next')) return;
    this.setMeta('health_next', String(nextHealthAt()));
    await this.schedule();
  }

  private healthResults(): Partial<Record<'nugs' | 'livephish', ProbeResult>> {
    return JSON.parse(this.getMeta('health_results') ?? '{}');
  }

  private healthInfo() {
    return { results: this.healthResults(), next: Number(this.getMeta('health_next') ?? 0) || null };
  }

  private async runHealth() {
    // Set the next day first, so a crash mid-probe can't loop the alarm.
    this.setMeta('health_next', String(nextHealthAt()));
    const prev = this.healthResults();
    const toks: Record<string, ProbeTokens | null> = JSON.parse(this.getMeta('health_tokens') ?? '{}');
    const nugsCreds = { email: this.env.NUGS_EMAIL, password: this.env.NUGS_PASSWORD };
    const lpCreds = { email: this.env.LIVEPHISH_EMAIL, password: this.env.LIVEPHISH_PASSWORD };
    let nugs = await probeNugs(nugsCreds, toks.nugs ?? null);
    let lp = await probeLivePhish(lpCreds, toks.livephish ?? null);
    // One retry after a pause, so a network blip doesn't page anyone. Both tries fit the alarm's request budget.
    if (!nugs.result.ok || !lp.result.ok) {
      await new Promise((r) => setTimeout(r, 30000));
      if (!nugs.result.ok) nugs = await probeNugs(nugsCreds, nugs.tokens);
      if (!lp.result.ok) lp = await probeLivePhish(lpCreds, lp.tokens);
    }
    this.setMeta('health_tokens', JSON.stringify({ nugs: nugs.tokens, livephish: lp.tokens }));
    this.setMeta('health_results', JSON.stringify({ nugs: nugs.result, livephish: lp.result }));
    const owner = this.ownerId();
    if (!owner) return;
    for (const r of [nugs.result, lp.result]) {
      const m = healthMessage(prev[r.service] ?? null, r);
      if (m) await this.notify({ ...m, tag: `health-${r.service}` }, { only: owner }).catch(() => 0);
    }
  }

  private async runOne(kind: RunKind, trigger: string) {
    const id = rid(8);
    this.sql.exec("INSERT INTO runs (id, kind, trigger, status, started_at) VALUES (?, ?, ?, 'running', ?)", id, kind, trigger, now());
    try {
      const past = this.sql
        // Only earlier weeks count as "already featured". Re-runs this week (and unpublished runs) don't.
        .exec<{ picks: string }>(
          "SELECT picks FROM runs WHERE picks IS NOT NULL AND kind = ? AND status = 'published' AND started_at < ? ORDER BY started_at DESC LIMIT 6",
          kind,
          now() - 4 * 864e5,
        )
        .toArray()
        .flatMap((r) => JSON.parse(r.picks) as { artist: string; date: string | null; highlight?: string | null; segment?: string[] | null; backup?: boolean }[]);
      const base = this.env.ANTHROPIC_BASE_URL || undefined;
      let cands: Candidates | null = null;
      if (kind === 'weekly') {
        // Step 1: gather every candidate show with plain code, so Claude judges instead of hunting.
        const cfg = this.config();
        cands = await gatherCandidates(cfg.watchlist, cfg.windowDays).catch(() => null);
        if (cands) this.sql.exec('UPDATE runs SET candidates = ? WHERE id = ?', JSON.stringify(cands), id);
      }
      if (kind === 'test') {
        // Replay the frozen reference week with today's prompt. Never published, never notifies.
        const ref = this.refMeta();
        if (!ref) throw new Error('No reference week');
        const cfg = this.config();
        const end = new Date(ref.today).toISOString().slice(0, 10);
        const start = new Date(ref.today - (cfg.windowDays + 1) * 864e5).toISOString().slice(0, 10);
        // Hand-added shows from that same week would hand it the answers.
        const examples = this.examples().filter((e) => !e.date || e.date < start || e.date > end).slice(0, 12);
        const custom = cfg.prompt !== DEFAULT_PROMPT;
        this.sql.exec('UPDATE runs SET label = ? WHERE id = ?', custom ? `custom prompt (v${cfg.promptVersion})` : `prompt v${cfg.promptVersion}`, id);
        // The frozen candidate text is all we kept; its SHOWS list still tells the model which shows have tapes.
        let taped = ref.taped;
        if (!taped) {
          // References frozen before tapes were stored: read them from the run it was frozen from.
          const row = this.sql.exec<{ candidates: string | null }>('SELECT candidates FROM runs WHERE id = ?', ref.fromRun).toArray()[0];
          taped = row?.candidates ? (JSON.parse(row.candidates) as Candidates).shows.map((x) => ({ artist: x.artist, date: x.date })) : [];
        }
        // Today's taste, minus fires on that week's own shows (those would be the answers).
        const taste = tasteText(buildTaste(this.reactionRows(), Date.now(), (d) => !!d && d >= start && d <= end));
        if (taste) this.sql.exec('UPDATE runs SET taste = ? WHERE id = ?', taste, id);
        const t = await curate(this.env.ANTHROPIC_API_KEY!, cfg, [], base, ref.candidates, examples, ref.today, taped, taste);
        this.sql.exec(
          "UPDATE runs SET status = 'ready', finished_at = ?, picks = ?, dropped = ?, considered = ?, raw = ?, searches = ?, input_tokens = ?, output_tokens = ? WHERE id = ?",
          now(),
          JSON.stringify(t.picks),
          JSON.stringify(t.dropped),
          JSON.stringify(t.considered ?? []),
          t.raw,
          t.searches,
          t.inputTokens,
          t.outputTokens,
          id,
        );
        return;
      }
      const groupTaste = buildTaste(this.reactionRows());
      const taste = kind === 'discovery' ? discoveryTasteText(groupTaste) : tasteText(groupTaste);
      if (taste) this.sql.exec('UPDATE runs SET taste = ? WHERE id = ?', taste, id);
      const res =
        kind === 'discovery'
          ? await discover(this.env.ANTHROPIC_API_KEY!, this.discoveryConfig(), this.config().watchlist, [...new Set(past.map((p) => p.artist))], base, taste)
          : await curate(
              this.env.ANTHROPIC_API_KEY!,
              this.config(),
              [
                // Jams featured in earlier weeks (a different jam from the same show is fine).
                ...past
                  .filter((p) => p.date && !p.backup)
                  .map((p) => ({ artist: p.artist, date: p.date, songs: p.segment?.length ? p.segment : p.highlight ? [p.highlight] : [] })),
                // Missed shows added in earlier weeks are already in a playlist too.
                ...this.examples()
                  .filter((e) => e.date && e.createdAt < now() - 4 * 864e5)
                  .map((e) => ({ artist: e.artist, date: e.date, songs: e.song ? [e.song] : [] })),
              ],
              base,
              cands ? candidatesText(cands) : '',
              this.examples().slice(0, 12),
              Date.now(),
              cands?.shows.map((x) => ({ artist: x.artist, date: x.date })) ?? [],
              taste,
            );
      if (res.considered) this.sql.exec('UPDATE runs SET considered = ? WHERE id = ?', JSON.stringify(res.considered), id);
      this.sql.exec(
        "UPDATE runs SET status = 'ready', finished_at = ?, picks = ?, dropped = ?, raw = ?, searches = ?, input_tokens = ?, output_tokens = ? WHERE id = ?",
        now(),
        JSON.stringify(res.picks),
        JSON.stringify(res.dropped),
        res.raw,
        res.searches,
        res.inputTokens,
        res.outputTokens,
        id,
      );
      // Scheduled runs that publish themselves ping everyone now; tapping the
      // notification opens the app, which builds the playlist. Manual test runs stay quiet.
      // Sent from a fresh alarm: this invocation already spent most of its outbound-request budget.
      if (trigger === 'weekly' && this.cfgFor(kind).autoPublish && res.picks.length) {
        this.setMeta('notify_pending', JSON.stringify(this.runMessage(kind, res.picks)));
        await this.ctx.storage.setAlarm(Date.now() + 2000);
      }
      // A scheduled Side A run that came back under half its target: tell the owner why, so a
      // broken source doesn't pass for a quiet week.
      if (trigger === 'weekly' && kind === 'weekly') {
        const thin = thinRunAlert(res.picks, this.config().picks, cands);
        if (thin) {
          this.setMeta('owner_alert_pending', JSON.stringify(thin));
          await this.ctx.storage.setAlarm(Date.now() + 2000);
        }
      }
    } catch (e) {
      this.sql.exec(
        "UPDATE runs SET status = 'error', finished_at = ?, error = ? WHERE id = ?",
        now(),
        e instanceof Error ? e.message.slice(0, 500) : 'Run failed',
        id,
      );
    }
  }

  /* ---- mood mixes: anyone types a brief, gets a one-off playlist ---- */

  private moodConfig(): MoodConfig {
    const raw = this.getMeta('mood_config');
    try {
      return raw ? { ...DEFAULT_MOOD, ...JSON.parse(raw) } : DEFAULT_MOOD;
    } catch {
      return DEFAULT_MOOD;
    }
  }

  private queuedMood() {
    return this.sql.exec<{ id: string }>("SELECT id FROM runs WHERE kind = 'mood' AND status = 'queued' ORDER BY started_at LIMIT 1").toArray()[0];
  }

  /** Mood runs used: this person today and the whole group this month (New York time). */
  private moodUsage(me: Member, at = now()) {
    const ny = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
    const today = ny.format(new Date(at));
    // Every mix counts, failed ones too (most failures still cost a Claude call). Bucketed in New York time.
    const rows = this.sql
      .exec<{ started_at: number; claimed_by: string | null; status: string }>(
        "SELECT started_at, claimed_by, status FROM runs WHERE kind = 'mood' AND started_at > ?",
        at - 32 * 864e5,
      )
      .toArray();
    const mine = rows.filter((r) => r.claimed_by === me.id && ny.format(new Date(r.started_at)) === today).length;
    const month = rows.filter((r) => ny.format(new Date(r.started_at)).slice(0, 7) === today.slice(0, 7)).length;
    // A run stuck for 20+ minutes is dead, like runningRun().
    const queued = rows.filter((r) => (r.status === 'queued' || r.status === 'running') && at - r.started_at < 20 * 60000).length;
    return { mine, month, queued };
  }

  /** Why this person can't start a mix right now, or null. */
  private moodBlock(me: Member, cfg = this.moodConfig()) {
    if (!this.env.ANTHROPIC_API_KEY) return 'No Anthropic API key on the server yet';
    const owner = me.role === 'owner';
    if (!owner && !cfg.members) return 'Mood mixes are owner-only right now';
    const u = this.moodUsage(me);
    if (cfg.perMonth > 0 && u.month >= cfg.perMonth) return `The group used all ${cfg.perMonth} mood mixes this month`;
    if (!owner && u.mine >= cfg.perDay) return `That’s your ${cfg.perDay} for today. More tomorrow.`;
    if (u.queued >= 3) return 'A few mixes are already cooking. Try again in a few minutes.';
    return null;
  }

  private moodInfo(me: Member) {
    const cfg = this.moodConfig();
    const names = this.memberNames();
    const runs = this.sql
      .exec<Record<string, any>>("SELECT * FROM runs WHERE kind = 'mood' ORDER BY started_at DESC LIMIT 12")
      .toArray()
      .map((r) => ({
        ...this.runRow(r, me.role === 'owner'),
        mood: r.label ?? '',
        title: r.title ?? null,
        by: names.get(r.claimed_by) ?? 'someone',
        mine: r.claimed_by === me.id,
      }));
    return { config: cfg, usage: this.moodUsage(me), blocked: this.moodBlock(me, cfg), isOwner: me.role === 'owner', runs };
  }

  private async requestMood(me: Member, body: Record<string, unknown>) {
    const mood = cleanMood(body.mood);
    if (mood.length < 3) throw new ApiError(400, 'Tell it what you’re in the mood for');
    const blocked = this.moodBlock(me);
    if (blocked) throw new ApiError(429, blocked);
    // The requester's own phone builds the playlist, so the run is claimed by them from the start.
    this.sql.exec(
      "INSERT INTO runs (id, kind, trigger, status, started_at, label, claimed_by, claimed_at) VALUES (?, 'mood', 'mood', 'queued', ?, ?, ?, ?)",
      rid(8),
      now(),
      mood,
      me.id,
      now(),
    );
    await this.schedule();
    return this.moodInfo(me);
  }

  private saveMoodConfig(me: Member, body: Record<string, unknown>) {
    const cur = this.moodConfig();
    const num = (v: unknown, lo: number, hi: number, d: number) => {
      const n = Number(v);
      return v === undefined || !Number.isFinite(n) ? d : Math.min(hi, Math.max(lo, Math.round(n)));
    };
    const next: MoodConfig = {
      ...cur,
      members: body.members === undefined ? cur.members : !!body.members,
      perDay: num(body.perDay, 0, 10, cur.perDay),
      perMonth: num(body.perMonth, 0, 200, cur.perMonth),
      picks: num(body.picks, 3, 12, cur.picks),
      model: typeof body.model === 'string' && /^claude-[\w.-]+$/.test(body.model) ? body.model : cur.model,
    };
    this.setMeta('mood_config', JSON.stringify(next));
    return this.moodInfo(me);
  }

  private async runMood(id: string) {
    const r = this.sql.exec<Record<string, any>>("SELECT * FROM runs WHERE id = ? AND status = 'queued'", id).toArray()[0];
    if (!r) return;
    this.sql.exec("UPDATE runs SET status = 'running' WHERE id = ?", id);
    try {
      const taste = moodTasteText(buildTaste(this.reactionRows()));
      if (taste) this.sql.exec('UPDATE runs SET taste = ? WHERE id = ?', taste, id);
      const res = await moodMix(this.env.ANTHROPIC_API_KEY!, this.moodConfig(), r.label, this.config().watchlist, this.env.ANTHROPIC_BASE_URL || undefined, taste);
      this.sql.exec(
        "UPDATE runs SET status = 'ready', finished_at = ?, picks = ?, dropped = ?, raw = ?, title = ?, searches = ?, input_tokens = ?, output_tokens = ? WHERE id = ?",
        now(),
        JSON.stringify(res.picks),
        JSON.stringify(res.dropped),
        res.raw,
        res.title,
        res.searches,
        res.inputTokens,
        res.outputTokens,
        id,
      );
      // Ping the person who asked; their phone builds the playlist when they open the app.
      if (r.claimed_by && res.picks.length) {
        this.setMeta(
          'mood_notify_pending',
          JSON.stringify({ only: r.claimed_by, title: `${res.title} is ready`, body: `${res.picks.length} jams for “${r.label}”. Open Setlist to play it.`, tag: `mood-${id}` }),
        );
        await this.ctx.storage.setAlarm(Date.now() + 2000);
      }
    } catch (e) {
      this.sql.exec(
        "UPDATE runs SET status = 'error', finished_at = ?, error = ? WHERE id = ?",
        now(),
        e instanceof Error ? e.message.slice(0, 500) : 'Run failed',
        id,
      );
    }
  }

  /** Finished runs that haven't become playlists yet: the newest per side. */
  private pendingRun(me: Member) {
    const runs = (['weekly', 'discovery'] as RunKind[])
      .map((k) => this.sql.exec<Record<string, any>>("SELECT * FROM runs WHERE status = 'ready' AND kind = ? ORDER BY started_at DESC LIMIT 1", k).toArray()[0])
      .filter(Boolean)
      .map((r) => ({ ...this.runRow(r), autoPublish: this.cfgFor((r.kind ?? 'weekly') as RunKind).autoPublish }));
    const first = runs[0];
    return {
      runs,
      // older clients read these two
      run: first ?? null,
      autoPublish: first?.autoPublish,
      isOwner: me.role === 'owner',
    };
  }

  /** One phone at a time turns a run into the playlist. A claim expires after 10 minutes. */
  private claimRun(me: Member, id: string) {
    const r = this.sql.exec<Record<string, any>>("SELECT * FROM runs WHERE id = ? AND status = 'ready'", id).toArray()[0];
    if (!r) return { ok: false };
    if (!this.cfgFor((r.kind ?? 'weekly') as RunKind).autoPublish && me.role !== 'owner') return { ok: false };
    if (r.claimed_by && r.claimed_by !== me.id && now() - Number(r.claimed_at) < 10 * 60000) return { ok: false };
    this.sql.exec('UPDATE runs SET claimed_by = ?, claimed_at = ? WHERE id = ?', me.id, now(), id);
    return { ok: true };
  }

  private async publishRun(me: Member, body: Record<string, unknown>) {
    const id = String(body.id);
    const r = this.sql.exec<Record<string, any>>("SELECT * FROM runs WHERE id = ? AND status = 'ready'", id).toArray()[0];
    if (!r) throw new ApiError(404, 'That run was already published');
    if (r.claimed_by && r.claimed_by !== me.id && me.role !== 'owner') throw new ApiError(409, 'Someone else is publishing this week');
    this.sql.exec(
      "UPDATE runs SET status = 'published', playlist_id = ?, missed = ? WHERE id = ?",
      String(body.playlistId ?? ''),
      JSON.stringify(Array.isArray(body.missed) ? body.missed.slice(0, 20) : []),
      id,
    );
    // A scheduled run the owner reviewed by hand: tell everyone else once it's out.
    const kind = (r.kind ?? 'weekly') as RunKind;
    if (r.trigger === 'weekly' && !this.cfgFor(kind).autoPublish)
      await this.notify(this.runMessage(kind, r.picks ? JSON.parse(r.picks) : []), { except: me.id }).catch(() => 0);
    return { ok: true };
  }
}

/** The This Week in History pick rides in the weekly playlist but isn't on the ballot. */
export function isHistoryTrack(json: string) {
  try {
    const t = JSON.parse(json) as { history?: unknown; note?: unknown };
    return !!t.history || (typeof t.note === 'string' && /^This Week in History ·/.test(t.note));
  } catch {
    return false;
  }
}

/** Owner push for a Side A run under half its target, naming any candidate source that failed. */
export function thinRunAlert(picks: { kind: string; backup?: boolean }[], target: number, cands: Candidates | null) {
  const mains = picks.filter((p) => !p.backup && p.kind !== 'history').length;
  if (mains >= Math.ceil(target / 2)) return null;
  const failed = cands ? cands.sources.filter((s) => !s.ok).map((s) => s.name) : ['the whole candidate list'];
  const why = tapesUnavailable(cands ?? { articles: [], shows: [], sources: [] })
    ? 'The tape list (Relisten) failed, so it couldn’t confirm recordings.'
    : failed.length
      ? `Sources down: ${failed.join(', ')}.`
      : 'All sources answered, so it may just be a quiet week.';
  return {
    title: 'Side A came back thin',
    body: `${mains} of ${target} picks. ${why} Check the run in Friends › Side A.`,
    tag: 'side-a-thin',
    url: '/setlist/',
  };
}
