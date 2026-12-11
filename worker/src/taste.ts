/**
 * Group taste: what the group 🔥'd, turned into a short block for the
 * weekly prompts. Fires can't boost this week's candidates directly (nobody
 * has heard them yet), so they tell Claude what this group likes instead.
 * Recent reactions count most: each one halves in weight every HALF_LIFE_DAYS.
 */

export const HALF_LIFE_DAYS = 42;
/** Reactions older than this (weight under ~5%) are ignored. */
const MAX_AGE_DAYS = 180;
/** About two listens in the last month. */
const MIN_LISTENS = 1.5;

export interface ReactionRow {
  itemId: string;
  memberId: string;
  kind: string; // 'fire' | 'listened' | 'vote' (jam of the week)
  createdAt: number;
  /** The playlist's kind: 'weekly' (Side A), 'discovery' (Side B) or 'normal'. */
  playlistKind: string;
  /** The item's stored track JSON. */
  track: string;
}

export interface TasteJam {
  artist: string;
  date: string | null;
  song: string;
  people: number;
  weight: number;
  /** Jam-of-the-week votes it got. */
  votes: number;
}

export interface TasteBand {
  artist: string;
  fires: number;
  listens: number;
  rate: number;
}

export interface Taste {
  jams: TasteJam[];
  bands: TasteBand[];
  /** Side B artists whose songs got fires, and ones heard a few times with none. */
  loved: string[];
  cold: string[];
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/\(.*?\)/g, '')
    .replace(/&/g, 'and')
    .replace(/\bthe\b/g, '')
    .replace(/[^a-z0-9]+/g, '');

const round1 = (n: number) => Math.round(n * 10) / 10;

interface Parsed {
  artist: string;
  title: string;
  date: string | null;
}

function parseTrack(json: string): Parsed | null {
  try {
    const t = JSON.parse(json) as { artist?: unknown; title?: unknown; subtitle?: unknown };
    const artist = typeof t.artist === 'string' ? t.artist.trim() : '';
    const title = typeof t.title === 'string' ? t.title.trim() : '';
    if (!artist || !title) return null;
    const m = typeof t.subtitle === 'string' ? /^(\d{4}-\d{2}-\d{2})/.exec(t.subtitle) : null;
    return { artist, title, date: m ? m[1] : null };
  } catch {
    return null;
  }
}

/**
 * `skip(date)` drops jams from given show dates (a test run replaying a frozen
 * week must not see fires on that week's own answers).
 */
export function buildTaste(
  rows: ReactionRow[],
  now = Date.now(),
  skip: (date: string | null) => boolean = () => false,
): Taste {
  const weightOf = (at: number) => {
    const age = Math.max(0, now - at) / 864e5;
    return age > MAX_AGE_DAYS ? 0 : Math.pow(0.5, age / HALF_LIFE_DAYS);
  };

  // One entry per (item, member): a fire implies they heard it.
  interface Heard {
    fired: number; // weight of the fire (or vote), 0 if none
    heard: number; // weight of the listen (or of the fire)
    voted: number; // weight of a jam-of-the-week vote, 0 if none
  }
  const items = new Map<string, { parsed: Parsed; side: 'a' | 'b'; members: Map<string, Heard> }>();
  for (const r of rows) {
    if (r.createdAt > now) continue;
    const w = weightOf(r.createdAt);
    if (!w) continue;
    let it = items.get(r.itemId);
    if (!it) {
      const parsed = parseTrack(r.track);
      if (!parsed || skip(parsed.date)) continue;
      it = { parsed, side: r.playlistKind === 'discovery' ? 'b' : 'a', members: new Map() };
      items.set(r.itemId, it);
    }
    const h = it.members.get(r.memberId) ?? { fired: 0, heard: 0, voted: 0 };
    // A vote is a fire and then some: it was their one pick of the week.
    if (r.kind === 'fire' || r.kind === 'vote') h.fired = Math.max(h.fired, w);
    if (r.kind === 'vote') h.voted = Math.max(h.voted, w);
    h.heard = Math.max(h.heard, w);
    it.members.set(r.memberId, h);
  }

  // Merge copies of the same jam across playlists (artist + show date + song).
  const jams = new Map<string, TasteJam & { who: Set<string> }>();
  const bands = new Map<string, TasteBand>();
  const sideB = new Map<string, TasteBand>();
  for (const it of items.values()) {
    const { artist, title, date } = it.parsed;
    let fires = 0;
    let listens = 0;
    let votes = 0;
    let voters = 0;
    const firedBy: string[] = [];
    for (const [m, h] of it.members) {
      fires += h.fired;
      listens += h.heard;
      votes += h.voted;
      if (h.voted) voters++;
      if (h.fired) firedBy.push(m);
    }
    const bandMap = it.side === 'b' ? sideB : bands;
    const bk = norm(artist);
    const b = bandMap.get(bk) ?? { artist, fires: 0, listens: 0, rate: 0 };
    b.fires += fires;
    b.listens += listens;
    bandMap.set(bk, b);
    if (it.side === 'a' && firedBy.length) {
      const jk = `${bk}|${date ?? ''}|${norm(title)}`;
      const j = jams.get(jk) ?? { artist, date, song: title, people: 0, weight: 0, votes: 0, who: new Set<string>() };
      for (const m of firedBy) j.who.add(m);
      // Votes count double for ranking jams (not for band fire rates, which stay fires per listen).
      j.weight += fires + votes;
      j.votes += voters;
      j.people = j.who.size;
      jams.set(jk, j);
    }
  }
  for (const b of [...bands.values(), ...sideB.values()]) b.rate = b.listens ? b.fires / b.listens : 0;

  return {
    jams: [...jams.values()]
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 10)
      .map(({ who: _who, ...j }) => ({ ...j, weight: round1(j.weight) })),
    // Bands need a couple of recent listens (weighted) before their rate means anything.
    bands: [...bands.values()]
      .filter((b) => b.listens >= MIN_LISTENS)
      .sort((a, b) => b.rate - a.rate || b.fires - a.fires)
      .slice(0, 14)
      .map((b) => ({ ...b, fires: round1(b.fires), listens: round1(b.listens), rate: round1(b.rate) })),
    loved: [...sideB.values()]
      .filter((b) => b.fires >= 0.5)
      .sort((a, b) => b.fires - a.fires)
      .slice(0, 8)
      .map((b) => b.artist),
    cold: [...sideB.values()]
      .filter((b) => b.fires < 0.1 && b.listens >= MIN_LISTENS)
      .slice(0, 8)
      .map((b) => b.artist),
  };
}

const label = (b: TasteBand) => (b.rate >= 0.5 ? 'hot' : b.rate >= 0.2 ? 'warm' : b.fires < 0.1 ? 'cold' : 'cool');

/** The Side A block. Empty when the group hasn't fired anything recently. */
export function tasteText(t: Taste): string {
  if (!t.jams.length && !t.bands.length) return '';
  const lines = [
    `GROUP TASTE, from the group's 🔥 reactions and jam-of-the-week votes on earlier picks (recent weeks count most). Use it only to break ties between shows of similar strength and to choose which jam to highlight from a show. It never overrides the scoring, the window, the listen rule or the band limits, and never pick a weak show just because the band is popular here.`,
  ];
  if (t.jams.length) {
    lines.push('Jams the group fired most (notice what they share: length, type of jam, era, song):');
    for (const j of t.jams)
      lines.push(
        `- ${j.artist}${j.date ? ` ${j.date}` : ''}: ${j.song} (${j.people} ${j.people === 1 ? 'person' : 'people'}${
          j.votes ? `, ${j.votes} jam-of-the-week vote${j.votes === 1 ? '' : 's'}` : ''
        })`,
      );
  }
  if (t.bands.length) {
    lines.push('Bands by fire rate (fires per listen, weighted):');
    for (const b of t.bands) lines.push(`- ${b.artist}: ${label(b)} (${b.fires} fires / ${b.listens} listens)`);
  }
  return lines.join('\n');
}

/** The Side B block: which past discoveries landed. */
export function discoveryTasteText(t: Taste): string {
  if (!t.loved.length && !t.cold.length) return '';
  const lines = ['GROUP TASTE, from 🔥 reactions on earlier Side B picks (never recommend these artists again):'];
  if (t.loved.length) lines.push(`- Landed (got fires): ${t.loved.join(', ')}. Lean toward artists in this vein.`);
  if (t.cold.length) lines.push(`- Heard but no fires: ${t.cold.join(', ')}. Lean away from this vein.`);
  return lines.join('\n');
}
