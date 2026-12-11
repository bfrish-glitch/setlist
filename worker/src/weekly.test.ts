import { describe, expect, it } from 'vitest';
import {
  BACKUPS,
  DEFAULT_CONFIG,
  DEFAULT_PROMPT,
  DEFAULT_PROMPT_V1,
  PROMPT_VERSION,
  enforce,
  isListenLink,
  nextRunAt,
  upgradeConfig,
  type Dropped,
  type WeeklyConfig,
  type WeeklyPick,
} from './weekly';

// Monday Dec 7 2026, noon UTC.
const NOW = Date.UTC(2026, 11, 7, 12);
const cfg = (over: Partial<WeeklyConfig> = {}): WeeklyConfig => ({
  ...DEFAULT_CONFIG,
  picks: 3,
  maxPerBand: 2,
  bandLimits: {},
  newArtists: 0,
  ...over,
});
const pick = (over: Partial<WeeklyPick> = {}): WeeklyPick => ({
  kind: 'show',
  artist: 'Phish',
  date: '2026-12-01',
  venue: null,
  highlight: 'Tweezer',
  why: '',
  links: ['https://relisten.net/phish/2026/12/01'],
  ...over,
});

describe('isListenLink', () => {
  it.each([
    'https://relisten.net/phish/2026/12/01',
    'https://archive.org/details/x',
    'https://www.youtube.com/watch?v=x',
    'https://youtu.be/x',
    'https://band.bandcamp.com/album/x',
    'https://play.nugs.net/release/1',
    'https://nugsnetenterprisesinc.pxf.io/abc',
  ])('%s counts', (u) => expect(isListenLink(u)).toBe(true));

  it.each(['https://www.jambase.com/review', 'https://relix.com/x', 'not a url', 'https://notarchive.org.evil.com/x'])(
    '%s does not',
    (u) => expect(isListenLink(u)).toBe(false),
  );
});

describe('enforce', () => {
  it('keeps good picks in order', () => {
    const out = enforce([pick({ artist: 'Phish' }), pick({ artist: 'Goose' })], cfg(), NOW);
    expect(out.map((p) => p.artist)).toEqual(['Phish', 'Goose']);
    expect(out.every((p) => !p.backup)).toBe(true);
  });

  it('drops shows outside the window and says why', () => {
    const dropped: Dropped[] = [];
    const out = enforce(
      [pick({ date: '2026-10-01' }), pick({ date: '2026-12-25' })],
      cfg({ windowDays: 14 }),
      NOW,
      dropped,
    );
    expect(out).toEqual([]);
    expect(dropped.map((d) => d.reason)).toEqual(['outside the 14-day window', 'outside the 14-day window']);
  });

  it('drops picks with only review links unless a tape is known', () => {
    const reviewOnly = pick({ links: ['https://www.jambase.com/review'] });
    const dropped: Dropped[] = [];
    expect(enforce([reviewOnly], cfg(), NOW, dropped)).toEqual([]);
    expect(dropped[0].reason).toMatch(/no recording link/);
    expect(enforce([reviewOnly], cfg(), NOW, [], [], [{ artist: 'Phish', date: '2026-12-01' }])).toHaveLength(1);
  });

  it('caps picks per band, honoring per-band limits and name variants', () => {
    const gizz = (d: string) =>
      pick({ artist: d === '2026-12-01' ? 'King Gizzard' : 'King Gizzard & The Lizard Wizard', date: d });
    const out = enforce([gizz('2026-12-01'), gizz('2026-12-02'), gizz('2026-12-03')], cfg({ picks: 5 }), NOW);
    expect(out).toHaveLength(2);
    const goose = enforce(
      [pick({ artist: 'Goose' }), pick({ artist: 'Goose', date: '2026-12-02' })],
      cfg({ bandLimits: { Goose: 1 } }),
      NOW,
    );
    expect(goose).toHaveLength(1);
  });

  it('marks picks past the target as backups, up to the backup limit', () => {
    const bands = ['A1111', 'B2222', 'C3333', 'D4444', 'E5555', 'F6666', 'G7777', 'H8888', 'I9999'];
    const dropped: Dropped[] = [];
    const out = enforce(
      bands.map((artist) => pick({ artist })),
      cfg({ picks: 3 }),
      NOW,
      dropped,
    );
    expect(out.filter((p) => !p.backup)).toHaveLength(3);
    expect(out.filter((p) => p.backup)).toHaveLength(BACKUPS);
    expect(dropped).toHaveLength(bands.length - 3 - BACKUPS);
  });

  it('drops a jam already featured, but keeps a different jam from the same show', () => {
    const already = [{ artist: 'Phish', date: '2026-12-01', songs: ['Tweezer'] }];
    expect(enforce([pick({ highlight: 'Tweezer (1)' })], cfg(), NOW, [], already)).toEqual([]);
    expect(enforce([pick({ highlight: 'Ghost' })], cfg(), NOW, [], already)).toHaveLength(1);
    // No named jam would just replay the same show's longest song.
    expect(enforce([pick({ highlight: null })], cfg(), NOW, [], already)).toEqual([]);
  });

  it('keeps one history pick from this week in an earlier year and puts it after the mains', () => {
    const hist = pick({ kind: 'history', artist: 'Grateful Dead', date: '1977-12-05' });
    const out = enforce(
      [hist, pick({ kind: 'history', artist: 'Phish', date: '1997-12-06' }), pick({ artist: 'Goose' })],
      cfg({ picks: 1 }),
      NOW,
    );
    expect(out.map((p) => p.artist)).toEqual(['Goose', 'Grateful Dead']);
  });

  it('accepts history picks across New Year and rejects other weeks', () => {
    const jan = Date.UTC(2027, 0, 2, 12);
    expect(enforce([pick({ kind: 'history', date: '1995-12-30' })], cfg(), jan)).toHaveLength(1);
    expect(enforce([pick({ kind: 'history', date: '1995-06-30' })], cfg(), NOW)).toEqual([]);
    expect(enforce([pick({ kind: 'history', date: '2026-12-06' })], cfg(), NOW)).toEqual([]);
  });

  it('limits new artists and lets them through without a recording', () => {
    const na = (artist: string) => pick({ kind: 'new_artist', artist, date: null, links: [] });
    expect(enforce([na('Newband'), na('Otherband')], cfg({ newArtists: 1 }), NOW)).toHaveLength(1);
    expect(enforce([na('Newband')], cfg({ newArtists: 0 }), NOW)).toEqual([]);
  });
});

describe('nextRunAt', () => {
  it('lands on the configured New York day and hour', () => {
    const at = nextRunAt({ day: 1, hour: 8 }, NOW); // noon UTC is 7am in New York, so 8am today
    expect(new Date(at).toISOString()).toBe('2026-12-07T13:00:00.000Z');
  });

  it('rolls to next week once the time has passed', () => {
    const at = nextRunAt({ day: 1, hour: 8 }, Date.UTC(2026, 11, 7, 14));
    expect(new Date(at).toISOString()).toBe('2026-12-14T13:00:00.000Z');
  });

  it('follows daylight saving time', () => {
    const at = nextRunAt({ day: 1, hour: 8 }, Date.UTC(2026, 6, 1));
    expect(new Date(at).toISOString()).toBe('2026-07-06T12:00:00.000Z');
  });
});

describe('upgradeConfig', () => {
  it('replaces an old default prompt and drops v1 fields', () => {
    const out = upgradeConfig({
      prompt: DEFAULT_PROMPT_V1,
      promptVersion: 1,
      newArtists: 3,
      bands: ['Phish'],
      showsPerBand: 2,
    });
    expect(out.prompt).toBe(DEFAULT_PROMPT);
    expect(out.promptVersion).toBe(PROMPT_VERSION);
    expect(out.newArtists).toBe(0);
    expect(out).not.toHaveProperty('bands');
    expect(out).not.toHaveProperty('showsPerBand');
  });

  it('keeps a prompt the owner wrote', () => {
    expect(upgradeConfig({ prompt: 'my own prompt', promptVersion: 5 }).prompt).toBe('my own prompt');
  });

  it('fills missing fields from the defaults', () => {
    expect(upgradeConfig({})).toEqual(DEFAULT_CONFIG);
  });
});
