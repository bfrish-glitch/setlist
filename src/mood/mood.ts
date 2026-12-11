import { api, group } from '../group/group';
import { playlists } from '../store/playlists';
import type { Track } from '../types';
import { ensureFreeSource } from '../sources/ytsearch';
import { resolveWeeklyPick, songsFor, weeklyApi, type WeeklyRun } from '../weekly/weekly';

/**
 * Mood mixes, app side. The server researches the brief; the phone of the
 * person who asked turns the picks into a playlist with its own resolver.
 */

export interface MoodConfig {
  members: boolean;
  perDay: number;
  perMonth: number;
  picks: number;
  model: string;
}

export interface MoodRun extends Omit<WeeklyRun, 'status'> {
  mood: string;
  title: string | null;
  by: string;
  mine: boolean;
  status: WeeklyRun['status'] | 'queued';
}

export interface MoodInfo {
  config: MoodConfig;
  usage: { mine: number; month: number; queued: number };
  /** Why you can't start one right now, or null. */
  blocked: string | null;
  isOwner: boolean;
  runs: MoodRun[];
}

export const moodApi = {
  info: () => api<MoodInfo>('/mood'),
  run: (mood: string) => api<MoodInfo>('/mood/run', { mood }),
  save: (cfg: Partial<MoodConfig>) => api<MoodInfo>('/mood/config', cfg),
};

export const MOOD_IDEAS = [
  'spacey 20-min Dead covers',
  'sunny Sunday morning bluegrass',
  'Phish jams that go full ambient',
  'Gizz at its heaviest',
  'late-night funk, no ballads',
];

let busy = false;

/** Build one finished mix into a playlist on this phone. Returns the playlist id, or null. */
async function buildOne(run: MoodRun): Promise<string | null> {
  const resolved = await Promise.all(run.picks.map((p) => resolveWeeklyPick(p).catch(() => null)));
  const built = await Promise.all(
    run.picks.map((p, i) => {
      const r = resolved[i];
      return r && r.status === 'ok'
        ? Promise.all(songsFor(r, p).map((t) => ensureFreeSource(t)))
        : Promise.resolve([] as Track[]);
    }),
  );
  const tracks = built.flat();
  const missed = run.picks.flatMap((p, i) =>
    built[i].length ? [] : [`${p.artist}${p.date ? ` ${p.date}` : ''}${p.highlight ? ` (${p.highlight})` : ''}`],
  );
  if (!tracks.length) {
    // Mark it done anyway, so it doesn't retry on every app open.
    await weeklyApi.publish(run.id, '', missed);
    return null;
  }
  const payload = tracks.map(({ key: _k, addedBy: _a, social: _s, ...t }) => t);
  const p = await api<{ id: string }>('/playlists', {
    name: `${run.title ?? run.mood.slice(0, 40)} · mood mix`,
    note: `“${run.mood}”`,
    tracks: payload,
    kind: 'mood',
  });
  await weeklyApi.publish(run.id, p.id, missed);
  await playlists.refresh();
  return p.id;
}

/**
 * Turn any of my finished mixes into playlists. Called on app open and while
 * the mood box is waiting. Returns a toast message, or null.
 */
export async function buildMyMoods(info?: MoodInfo, onProgress?: (msg: string) => void): Promise<string | null> {
  if (busy || !group.signedIn()) return null;
  busy = true;
  try {
    const runs = (info ?? (await moodApi.info())).runs.filter((r) => r.mine && r.status === 'ready');
    const msgs: string[] = [];
    for (const run of runs) {
      onProgress?.(`Building ${run.title ?? 'your mood mix'}…`);
      const id = await buildOne(run).catch(() => null);
      msgs.push(id ? `${run.title ?? 'Your mood mix'} is in Playlists` : `Couldn’t find recordings for “${run.mood}”`);
    }
    return msgs.length ? msgs.join(' · ') : null;
  } catch {
    return null;
  } finally {
    busy = false;
  }
}
