import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../types';

/*
 * The resolver talks to Relisten, nugs, LivePhish, archive.org, Bandcamp and
 * YouTube. These tests swap every service for a small in-memory catalog so
 * they check the resolver's own logic: which service it asks, how it merges
 * recordings, and which song it highlights.
 */

type FakeSong = { title: string; duration?: number };
const t = (title: string, duration?: number): FakeSong => ({ title, duration });

const RELISTEN: Record<string, { venue: string; songs: FakeSong[] }> = {
  'phish/2025-07-30': {
    venue: 'Madison Square Garden',
    songs: [t('Sand', 600), t('Tweezer >', 1800), t('Fuego', 700), t('Tweezer Reprise', 300)],
  },
  'billy-strings/2025-09-12': {
    venue: 'Red Rocks',
    songs: [t('Dust in a Baggie', 200), t('Away From the Mire', 1500)],
  },
};
const NUGS: Record<string, { id: string; songs: FakeSong[] }> = {
  'Phish/2025-07-30': { id: '9001', songs: [t('01 Sand'), t('02 Tweezer'), t('03 Fuego'), t('04 Tweezer Reprise')] },
};
const fake = {
  nugsStatus: 'needs-login' as 'ready' | 'needs-login',
  serverArchive: [] as string[],
};

vi.mock('../config', () => ({ SERVER: 'https://server.test' }));

vi.mock('../sources/relisten', () => ({
  relistenApi: {
    artists: async () => [
      { uuid: '1', name: 'Phish', slug: 'phish', sort_name: 'Phish', featured: 1 },
      { uuid: '2', name: 'Billy Strings', slug: 'billy-strings', sort_name: 'Billy Strings', featured: 1 },
      { uuid: '3', name: 'Billy', slug: 'billy', sort_name: 'Billy', featured: 0 },
    ],
    show: async (slug: string, date: string) => {
      const s = RELISTEN[`${slug}/${date}`];
      if (!s) throw new Error('404');
      return { venue: { name: s.venue }, sources: [{ sets: [{ tracks: s.songs }] }] };
    },
  },
  bestSource: (sources: unknown[]) => sources[0],
  venueLine: (v?: { name: string }) => v?.name,
  toTrack: (song: FakeSong, artist: { name: string; slug: string }): Track => ({
    key: 'k',
    source: 'relisten',
    sourceId: `${artist.slug}:${song.title}`,
    title: song.title,
    artist: artist.name,
    durationSec: song.duration,
  }),
}));

vi.mock('../sources/nugs', () => ({
  nugs: { status: () => fake.nugsStatus },
  nugsApi: {
    find: async (artist: string, date: string) => {
      const s = NUGS[`${artist}/${date}`];
      if (!s) throw new Error('nugs doesn’t have that show');
      return { show: { id: s.id } };
    },
    show: async (id: string) => {
      const [key, s] = Object.entries(NUGS).find(([, v]) => v.id === id)!;
      return { artist: key.split('/')[0], date: key.split('/')[1], venue: 'MSG', title: '', songs: s.songs };
    },
  },
  nugsToTrack: (song: FakeSong): Track => ({
    key: 'k',
    source: 'nugs',
    sourceId: `nugs:${song.title}`,
    title: song.title,
    artist: 'Phish',
  }),
}));

vi.mock('../sources/livephish', () => ({
  onLivePhish: () => false,
  livephishApi: {
    find: async () => Promise.reject(new Error('no')),
    show: async () => Promise.reject(new Error('no')),
  },
  lpToTrack: () => ({}),
}));

vi.mock('../sources/archive', () => ({
  fetchArchiveItem: async (id: string) => ({ id, venue: 'The Caverns', title: id, artist: '', date: '' }),
  archiveTracks: (item: { id: string }): Track[] => [
    { key: 'k', source: 'archive', sourceId: `${item.id}/01.mp3`, title: 'Arcadia', artist: 'Goose' },
    { key: 'k', source: 'archive', sourceId: `${item.id}/02.mp3`, title: 'Tumble', artist: 'Goose' },
  ],
}));

vi.mock('../sources/bandcamp', () => ({ fetchBandcamp: vi.fn(), bandcampTracks: () => [] }));

vi.mock('../sources/youtube', () => ({
  parseYouTube: (link: string) => {
    const m = /[?&]v=([\w-]+)/.exec(link);
    return m ? { id: m[1] } : null;
  },
  youtubeTrack: async (id: string): Promise<Track> => ({
    key: 'k',
    source: 'youtube',
    sourceId: id,
    title: 'Billy Strings - Away From the Mire 9/12/25 Red Rocks',
    artist: 'Billy Strings',
  }),
}));

const { guessHighlight, resolvePick } = await import('./resolve');

beforeEach(() => {
  fake.nugsStatus = 'needs-login';
  fake.serverArchive = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      url.includes('/resolve/archive-search')
        ? new Response(JSON.stringify({ identifiers: fake.serverArchive }))
        : new Response('not found', { status: 404 }),
    ),
  );
});
afterEach(() => vi.unstubAllGlobals());

const songs = (...titles: string[]) => titles.map((title) => ({ title }) as Track);

describe('guessHighlight', () => {
  it('returns -1 when no song is mentioned', () => {
    expect(guessHighlight(songs('Sand', 'Tweezer'), 'what a night')).toBe(-1);
  });

  it('prefers the first song mentioned', () => {
    expect(guessHighlight(songs('Sand', 'Tweezer', 'Fuego'), 'Fuego into Tweezer was wild')).toBe(2);
  });

  it('lets a cue word beat position', () => {
    const tracks = songs('Billy of the Strings', 'Thunder', 'Ruby');
    expect(guessHighlight(tracks, "…'Billy of the Strings,' and 'Thunder' is the jam highlight")).toBe(1);
    expect(guessHighlight(songs('Sand', 'Tweezer'), 'Sand opened, then a 26-minute Tweezer')).toBe(1);
  });

  it('ignores very short titles that would match anything', () => {
    expect(guessHighlight(songs('Yo', 'Sand'), 'yo that Sand')).toBe(1);
  });
});

describe('resolvePick', () => {
  it('opens a Relisten link and highlights the song in the URL', async () => {
    const p = await resolvePick({ link: 'https://relisten.net/phish/2025/07/30/tweezer', text: '' });
    expect(p.status).toBe('ok');
    expect(p.artist).toBe('Phish');
    expect(p.date).toBe('2025-07-30');
    expect(p.venue).toBe('Madison Square Garden');
    expect(p.foundOn).toEqual(['relisten']);
    expect(p.tracks.map((x) => x.title)).toEqual(['Sand', 'Tweezer >', 'Fuego', 'Tweezer Reprise']);
    expect(p.focus).toBe(1);
    expect(p.tracks[0].shows?.[0]).toEqual({ source: 'relisten', id: 'phish/2025-07-30' });
  });

  it('attaches nugs as an alternate on matching songs when signed in', async () => {
    fake.nugsStatus = 'ready';
    const p = await resolvePick({ link: 'https://relisten.net/phish/2025/07/30', text: '' });
    expect(p.foundOn).toEqual(['relisten', 'nugs']);
    expect(p.tracks.map((x) => x.alts?.[0]?.sourceId)).toEqual([
      'nugs:01 Sand',
      'nugs:02 Tweezer',
      'nugs:03 Fuego',
      'nugs:04 Tweezer Reprise',
    ]);
    expect(p.tracks[1].shows).toEqual([
      { source: 'relisten', id: 'phish/2025-07-30' },
      { source: 'nugs', id: '9001' },
    ]);
  });

  it('finds a show from text and highlights the cued song', async () => {
    const p = await resolvePick({ text: 'Phish 7/30/25 MSG: the Tweezer Reprise is fine but Fuego is the highlight' });
    expect(p.status).toBe('ok');
    expect(p.artist).toBe('Phish');
    expect(p.tracks[p.focus!].title).toBe('Fuego');
  });

  it('picks the first artist named, preferring the longer name', async () => {
    const p = await resolvePick({ text: 'Billy Strings 9/12/25 Red Rocks with guest Phish members' });
    expect(p.artist).toBe('Billy Strings');
  });

  it('falls back to an archive.org tape when Relisten lacks the show', async () => {
    fake.serverArchive = ['goose2025-11-14'];
    const p = await resolvePick({ text: 'Goose 11/14/25 The Caverns' });
    expect(p.status).toBe('ok');
    expect(p.foundOn).toEqual(['archive']);
    expect(p.venue).toBe('The Caverns');
    expect(p.tracks).toHaveLength(2);
  });

  it('reads a nugs link through its text when not signed in', async () => {
    const p = await resolvePick({
      link: 'https://www.nugs.net/live-download-of-phish/9001.html',
      text: 'Phish 7/30/25',
    });
    expect(p.status).toBe('ok');
    expect(p.input).toContain('nugs.net');
    expect(p.foundOn).toEqual(['relisten']);
  });

  it('plays the audio version of a dated YouTube upload, keeping the video as a backup', async () => {
    const p = await resolvePick({ link: 'https://www.youtube.com/watch?v=abc123', text: '' });
    expect(p.single).toBe(true);
    expect(p.date).toBe('2025-09-12');
    expect(p.foundOn).toEqual(['youtube', 'relisten']);
    expect(p.tracks).toHaveLength(1);
    expect(p.tracks[0].source).toBe('relisten');
    expect(p.tracks[0].title).toBe('Away From the Mire');
    expect(p.tracks[0].alts?.map((a) => a.source)).toEqual(['youtube']);
  });

  it('returns an error pick instead of throwing', async () => {
    const noDate = await resolvePick({ text: 'Phish at MSG', note: 'great show' });
    expect(noDate.status).toBe('error');
    expect(noDate.error).toBe('No show date found in that text');
    expect(noDate.note).toBe('great show');

    const missing = await resolvePick({ text: 'Phish 1/1/99' });
    expect(missing.status).toBe('error');
    expect(missing.error).toMatch(/Couldn’t find Phish on 1999-01-01/);
  });
});
