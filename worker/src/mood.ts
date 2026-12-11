/**
 * Mood mixes: someone types a brief ("spacey 20-min Dead covers") and gets a
 * one-off playlist. Same Claude + web research as the weekly picks, but any
 * era, no "already featured" list, and never part of Side A / Side B history.
 */
import {
  bandKey,
  callClaude,
  extractJson,
  isListenLink,
  parsePicks,
  type CurateResult,
  type Dropped,
  type WeeklyPick,
} from './weekly';
import type { Taste } from './taste';

export interface MoodConfig {
  /** Members (not just the owner) can start one. */
  members: boolean;
  /** Runs each person can start per New York day. The owner is exempt. */
  perDay: number;
  /** Runs the whole group can start per calendar month, owner included. 0 = no cap. */
  perMonth: number;
  /** Jams per mix. */
  picks: number;
  model: string;
}

export const DEFAULT_MOOD: MoodConfig = {
  members: true,
  perDay: 2,
  perMonth: 20,
  picks: 8,
  model: 'claude-sonnet-5-5',
};

export const MOOD_MAX_CHARS = 200;

/** Searches are the main cost after tokens; a mood leans on what Claude already knows. */
export const MOOD_BUDGET = { searches: 5, fetches: 5 };

export function cleanMood(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u001f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MOOD_MAX_CHARS);
}

export const MOOD_PROMPT = `Today is {{today}}. Build a one-off playlist of live jams for a small group of friends who love jam bands and bluegrass (their regular bands: {{scene}}). One of them asked for:

"{{mood}}"

That request is the whole brief. It may name bands, songs, eras, lengths, moods, venues or anything else; honor every part of it you can. "20-min" means jams of about 20 minutes or longer. "Covers" means songs the band didn't write. "Spacey" means ambient, exploratory, type II. Any year is fine unless the request says otherwise. If the request isn't about music at all, read it as a mood and pick jams that fit that mood.

Pick {{picks}} jams. Mix shows and years unless the request narrows them, and never take two jams from the same show. Prefer versions with a real reputation: jam charts (phish.net, elgoose.net, kglw.net), Headyversion rankings, fan consensus, famous shows. A deep cut that fits the brief perfectly beats a famous version that doesn't.

Every pick needs a recording people can play right now: archive.org, Relisten, phish.in, tapes.kglw.net, nugs.net/LivePhish, a YouTube video of that performance, or Bandcamp. Put that link first. Leave out anything you can't find a recording for.

BUDGET: at most ${MOOD_BUDGET.searches} web searches and ${MOOD_BUDGET.fetches} page fetches. Start from what you already know about celebrated versions; use the web to confirm dates and find recordings, not to browse.

For each pick: the exact song title as it appears on setlists (highlight), the segue run in setlist order when the praise is for a run (segment, with highlight as its centerpiece), the show date and venue, and one or two sentences on why it fits the request.

{{taste}}`;

const MOOD_RULES = `

When you're done, reply with ONLY a JSON object inside <picks></picks> tags, no other text, in exactly this shape:
<picks>{"title":"Deep Space Covers","picks":[{"kind":"show","artist":"Grateful Dead","date":"1972-08-27","venue":"Old Renaissance Faire Grounds, Veneta, OR","highlight":"Dark Star","segment":null,"why":"One or two sentences on why it fits the request.","caveats":null,"links":["https://archive.org/details/...","https://review-or-jam-chart-link"]}]}</picks>
Rules: title is a 2 to 5 word name for this playlist (no quotes, no dates); date is YYYY-MM-DD or null; highlight is the exact song title as it appears on setlists; segment is the segue run in setlist order, otherwise null; put the most directly playable link first.`;

/** The group's 🔥 history as a light nudge: what this group tends to love. */
export function moodTasteText(t: Taste): string {
  const bands = t.bands.filter((b) => b.rate >= 0.2).map((b) => b.artist);
  if (!t.jams.length && !bands.length) return '';
  const lines = ['GROUP TASTE (tiebreaker only; the request always wins): from their 🔥 reactions on earlier picks.'];
  if (t.jams.length)
    lines.push(
      `Jams they fired most: ${t.jams.map((j) => `${j.artist}${j.date ? ` ${j.date}` : ''} ${j.song}`).join('; ')}.`,
    );
  if (bands.length) lines.push(`Bands that land with them: ${bands.join(', ')}.`);
  return lines.join('\n');
}

const nyToday = (at = Date.now()) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(new Date(at));

export function buildMoodPrompt(mood: string, picks: number, scene: string[], taste = '', at = Date.now()) {
  return (
    MOOD_PROMPT.replaceAll('{{today}}', nyToday(at))
      .replaceAll('{{scene}}', scene.slice(0, 12).join(', '))
      .replaceAll('{{picks}}', String(picks))
      .replaceAll('{{taste}}', taste)
      // The brief goes in last, so nothing in it can be read as a placeholder.
      .replaceAll('{{mood}}', mood.replaceAll('"', '”'))
      .trimEnd() + MOOD_RULES
  );
}

/** Hard rules in code: a playable link, one jam per show, no repeats, the pick count. */
export function enforceMood(picks: WeeklyPick[], max: number, dropped: Dropped[] = []): WeeklyPick[] {
  const out: WeeklyPick[] = [];
  const shows = new Set<string>();
  for (const p of picks) {
    const drop = (reason: string) => dropped.push({ artist: p.artist, date: p.date, highlight: p.highlight, reason });
    if (!p.links.some(isListenLink)) {
      drop('no recording link (review sites and jam charts don’t count)');
      continue;
    }
    const show = `${bandKey(p.artist)}|${p.date ?? p.highlight ?? ''}`;
    if (shows.has(show)) {
      drop('one jam per show');
      continue;
    }
    if (out.length >= max) {
      drop(`over the ${max}-jam limit`);
      continue;
    }
    shows.add(show);
    out.push({ ...p, kind: 'show', backup: false });
  }
  return out;
}

export function cleanTitle(raw: unknown, mood: string): string {
  const t = String(raw ?? '')
    .replace(/["“”<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
  return t || mood.slice(0, 40);
}

export async function moodMix(
  apiKey: string,
  cfg: MoodConfig,
  mood: string,
  scene: string[],
  baseUrl = 'https://api.anthropic.com',
  taste = '',
): Promise<CurateResult & { title: string }> {
  const { text, tool, ...total } = await callClaude(
    apiKey,
    cfg.model,
    buildMoodPrompt(mood, cfg.picks, scene, taste),
    baseUrl,
    MOOD_BUDGET,
  );
  const parsed = extractJson(text) as { title?: unknown; picks?: unknown[] };
  const dropped: Dropped[] = [];
  const picks = enforceMood(parsePicks(parsed.picks), cfg.picks, dropped);
  return { picks, dropped, raw: text.slice(0, 20000), tool, title: cleanTitle(parsed.title, mood), ...total };
}
