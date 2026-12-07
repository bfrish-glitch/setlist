import { describe, expect, it } from 'vitest';
import type { SourceId, Track } from '../types';
import { choosePicks, hasFreeSource, segmentRange } from './select';

const track = (source: SourceId, alts: SourceId[] = []): Track => ({
  key: Math.random().toString(36),
  source,
  sourceId: 'x',
  title: 'Song',
  artist: 'Band',
  alts: alts.map((s) => ({ source: s, sourceId: 'y' })),
});

describe('hasFreeSource', () => {
  it('is true for free services', () => {
    for (const s of ['relisten', 'archive', 'youtube', 'bandcamp'] as const) expect(hasFreeSource(track(s))).toBe(true);
  });

  it('is false for subscription-only tracks', () => {
    expect(hasFreeSource(track('nugs'))).toBe(false);
    expect(hasFreeSource(track('spotify', ['livephish']))).toBe(false);
  });

  it('counts a free alternate', () => {
    expect(hasFreeSource(track('nugs', ['archive']))).toBe(true);
  });
});

describe('segmentRange', () => {
  const show = ['Tweezer', 'Fuego', 'Sand', 'Set Break', 'Tweezer', 'Fuego', 'Ghost', 'Slave to the Traffic Light'].map(
    (title) => ({ title }),
  );

  it('needs at least two songs', () => {
    expect(segmentRange(show, null)).toBeNull();
    expect(segmentRange(show, ['Tweezer'])).toBeNull();
  });

  it('finds a contiguous run', () => {
    expect(segmentRange(show, ['Ghost', 'Slave to the Traffic Light'])).toEqual([6, 7]);
  });

  it('pulls an earlier repeated song forward to the copy next to the run', () => {
    // "Tweezer > Ghost" means the second-set Tweezer, not the opener.
    expect(segmentRange(show, ['Tweezer', 'Fuego', 'Ghost'])).toEqual([4, 6]);
  });

  it('matches loosely formatted titles', () => {
    expect(segmentRange(show, ['ghost ->', 'Slave (1)'])).toEqual([6, 7]);
  });

  it('rejects a run spread across the whole show', () => {
    expect(segmentRange(show, ['Sand', 'Slave to the Traffic Light'])).toBeNull();
  });

  it('returns null when fewer than two songs are found', () => {
    expect(segmentRange(show, ['Harry Hood', 'Ghost'])).toBeNull();
  });
});

describe('choosePicks', () => {
  const free = [track('relisten')];
  const paid = [track('nugs')];
  const none: Track[] = [];

  it('keeps every free main pick in order', () => {
    expect(choosePicks([{}, {}, {}], [free, free, free])).toEqual([0, 1, 2]);
  });

  it('swaps a main pick with no free recording for a free backup', () => {
    const picks = [{}, {}, { backup: true }, { backup: true }];
    expect(choosePicks(picks, [free, paid, free, free])).toEqual([0, 2]);
  });

  it('fills with paid main picks when backups run out, never paid backups', () => {
    const picks = [{}, {}, {}, { backup: true }];
    expect(choosePicks(picks, [free, paid, paid, paid])).toEqual([0, 1, 2]);
    expect(choosePicks([{}, {}, { backup: true }], [free, none, paid])).toEqual([0]);
  });

  it('skips picks that built no tracks', () => {
    expect(choosePicks([{}, {}, { backup: true }], [none, free, none])).toEqual([1]);
  });

  it('needs every track of a pick to be free to count it free', () => {
    const mixed = [track('relisten'), track('nugs')];
    expect(choosePicks([{}, { backup: true }], [mixed, free])).toEqual([1]);
  });

  it('uses the full list as the target when every pick is a backup', () => {
    expect(choosePicks([{ backup: true }, { backup: true }], [free, free])).toEqual([0, 1]);
  });
});
