import { api, group } from '../group/group';
import { playlists } from '../store/playlists';
import { player } from '../player/engine';
import type { Track } from '../types';

/** 🔥s, comments and "who's listened" on songs in shared playlists. */

type Social = NonNullable<Track['social']>;

export interface Comment {
  id: string;
  memberId: string;
  name: string;
  text: string;
  at: number;
}

export const EMPTY_SOCIAL: Social = { fire: [], listened: [], vote: [], comments: 0 };

export async function toggleFire(t: Track) {
  const me = group.get()?.me.id;
  if (!me) return;
  // Flip it on screen right away; the server's answer replaces it.
  const cur = t.social ?? EMPTY_SOCIAL;
  const fire = cur.fire.includes(me) ? cur.fire.filter((x) => x !== me) : [...cur.fire, me];
  playlists.setSocial(t.key, { ...cur, fire });
  try {
    playlists.setSocial(t.key, await api<Social>(`/items/${t.key}/fire`, {}));
  } catch {
    playlists.setSocial(t.key, cur);
  }
}

/**
 * Jam of the week: your one vote on this week's Side A. Voting for another jam
 * moves it; voting for your pick again takes it back. `ballot` is every jam on
 * the ballot, so the vote can move off your old pick on screen right away.
 */
export async function castVote(t: Track, ballot: Track[]) {
  const me = group.get()?.me.id;
  if (!me) return;
  const before = ballot.map((x) => [x.key, x.social ?? EMPTY_SOCIAL] as const);
  const had = (t.social?.vote ?? []).includes(me);
  for (const [key, s] of before) {
    const vote = (s.vote ?? []).filter((x) => x !== me);
    if (key === t.key && !had) vote.push(me);
    playlists.setSocial(key, { ...s, vote });
  }
  try {
    const r = await api<{ social: Record<string, Social> }>(`/items/${t.key}/vote`, {});
    for (const [key, s] of Object.entries(r.social)) playlists.setSocial(key, s);
  } catch (e) {
    for (const [key, s] of before) playlists.setSocial(key, s);
    throw e;
  }
}

/** Ballot results: the jam(s) with the most votes (none before anyone votes) and how many people voted. */
export function tally(ballot: Track[]) {
  const count = (t: Track) => t.social?.vote?.length ?? 0;
  const top = Math.max(0, ...ballot.map(count));
  const voters = new Set(ballot.flatMap((t) => t.social?.vote ?? []));
  return { top, leaders: top ? ballot.filter((t) => count(t) === top) : [], voters: voters.size };
}

export async function loadComments(key: string) {
  const r = await api<{ comments: Comment[]; social: Social }>(`/items/${key}/comments`);
  playlists.setSocial(key, r.social);
  return r.comments;
}

export async function addComment(key: string, text: string) {
  const r = await api<{ comments: Comment[]; social: Social }>(`/items/${key}/comments`, { text });
  playlists.setSocial(key, r.social);
  return r.comments;
}

export async function deleteComment(key: string, id: string) {
  const r = await api<{ comments: Comment[]; social: Social }>(`/comments/${id}/delete`, {});
  playlists.setSocial(key, r.social);
  return r.comments;
}

/** Member id → display name, for "Sam and Jess 🔥'd this". */
export function names(ids: string[]) {
  const all = group.get()?.members ?? [];
  const me = group.get()?.me.id;
  return ids.map((id) => (id === me ? 'you' : (all.find((m) => m.id === id)?.name ?? 'someone')));
}

/**
 * Mark a shared song as listened once someone has played 45 seconds of it
 * (or it ended). Runs for the whole app; reports each song once per session.
 */
const reported = new Set<string>();
export function startListenTracking() {
  let lastKey: string | null = null;
  return player.subscribe(() => {
    const s = player.get();
    const t = s.queue[s.index];
    if (!t) return;
    if (t.key !== lastKey) lastKey = t.key;
    const enough = s.positionSec >= 45 || (s.durationSec > 0 && s.durationSec < 60 && s.positionSec >= s.durationSec - 2);
    if (!enough || reported.has(t.key) || !group.signedIn() || !playlists.isSharedTrack(t.key)) return;
    reported.add(t.key);
    const me = group.get()!.me.id;
    if (t.social?.listened.includes(me)) return;
    void api<Social>(`/items/${t.key}/listened`, {}).then(
      (social) => playlists.setSocial(t.key, social),
      () => reported.delete(t.key),
    );
  });
}
