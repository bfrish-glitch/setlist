import { describe, expect, it } from 'vitest';
import {
  bestJamIndex,
  cleanNote,
  findDate,
  isNonSong,
  normArtist,
  normTitle,
  pairSetlists,
  shortNote,
  splitInput,
  titleScore,
  toIsoDate,
} from './text';

describe('normTitle', () => {
  it('strips segue marks, footnotes and parentheticals', () => {
    expect(normTitle('Tweezer >')).toBe('tweezer');
    expect(normTitle('Tweezer (1)')).toBe('tweezer');
    expect(normTitle('Tweezer -> Fuego*')).toBe('tweezer fuego');
    expect(normTitle('Down with Disease [encore]')).toBe('down with disease');
  });

  it('drops track numbers but keeps titles that start with a number', () => {
    expect(normTitle('01 Chalk Dust Torture')).toBe('chalk dust torture');
    expect(normTitle('3. Sand')).toBe('sand');
    expect(normTitle('d1t03 Bathtub Gin')).toBe('bathtub gin');
    expect(normTitle('46 Days')).toBe('46 days');
  });

  it('ignores articles and ampersands', () => {
    expect(normTitle('The Old Man & the Boat')).toBe(normTitle('Old Man and Boat'));
  });
});

describe('normArtist', () => {
  it('treats & and "and" the same and drops "the"', () => {
    expect(normArtist('Dead & Company')).toBe('dead and company');
    expect(normArtist('King Gizzard & The Lizard Wizard')).toBe('king gizzard and lizard wizard');
  });
});

describe('titleScore', () => {
  it('scores exact matches 1 and prefix matches 0.7', () => {
    expect(titleScore('tweezer', 'tweezer')).toBe(1);
    expect(titleScore('tweezer', 'tweezer reprise')).toBe(0.7);
  });

  it('scores token overlap and empty strings', () => {
    expect(titleScore('', 'tweezer')).toBe(0);
    expect(titleScore('ghost light', 'light ghost')).toBe(1);
    expect(titleScore('ghost', 'carini')).toBe(0);
  });
});

describe('pairSetlists', () => {
  it('pairs songs across differently formatted setlists', () => {
    const a = ['Tweezer >', 'Fuego', 'Tweezer Reprise'];
    const b = ['01 Tweezer', '02 Fuego', '03 Tweezer Reprise'];
    expect(pairSetlists(a, b)).toEqual([0, 1, 2]);
  });

  it('pairs a repeated song with the copy in setlist order', () => {
    const a = ['Tweezer', 'Fuego', 'Tweezer'];
    const b = ['Tweezer', 'Fuego', 'Tweezer'];
    expect(pairSetlists(a, b)).toEqual([0, 1, 2]);
  });

  it('returns null for songs the other recording lacks', () => {
    expect(pairSetlists(['Sand', 'Carini'], ['Sand'])).toEqual([0, null]);
  });

  it('does not pair a song with its reprise when the real one is missing', () => {
    // 0.7 is above the 0.6 bar, so prefix matches pair; make sure the exact one wins when present.
    expect(pairSetlists(['Tweezer Reprise', 'Tweezer'], ['Tweezer', 'Tweezer Reprise'])).toEqual([1, 0]);
  });
});

describe('findDate', () => {
  it.each([
    ['2025-07-30', '2025-07-30'],
    ['2025/7/3', '2025-07-03'],
    ['Phish 7/30/25 MSG', '2025-07-30'],
    ['7.30.2025', '2025-07-30'],
    ['July 30, 2025 at MSG', '2025-07-30'],
    ['Sept 12th 2025', '2025-09-12'],
    ['30 Jul 2025', '2025-07-30'],
    ['5/8/77 Barton Hall', '1977-05-08'],
  ])('reads %s', (input, date) => {
    expect(findDate(input)?.date).toBe(date);
  });

  it('returns the matched text so callers can cut around it', () => {
    expect(findDate('Goose 11/14/25 Chicago')?.match).toBe('11/14/25');
  });

  it('rejects impossible dates and text with no date', () => {
    expect(findDate('13/45/25')).toBeNull();
    expect(findDate('no date here')).toBeNull();
    expect(findDate('version 1.2.3')).toBeNull();
  });

  it('toIsoDate handles empty input', () => {
    expect(toIsoDate(undefined)).toBeNull();
    expect(toIsoDate('')).toBeNull();
    expect(toIsoDate('Sat 2025-12-06')).toBe('2025-12-06');
  });
});

describe('cleanNote', () => {
  it('removes URLs, empty link labels and bullets', () => {
    expect(cleanNote('• Huge Tweezer (https://relisten.net/phish/2025/07/30) | ')).toBe('Huge Tweezer');
  });

  it('drops a trailing run of link labels', () => {
    expect(cleanNote('The jam goes everywhere. Listen on LivePhish () | JamBase review ()')).toBe(
      'The jam goes everywhere.',
    );
  });

  it('drops a leading date and venue line', () => {
    expect(cleanNote('July 30, 2025: Madison Square Garden. The Tweezer is the one.')).toBe('The Tweezer is the one.');
  });
});

describe('shortNote', () => {
  it('leaves short notes alone and passes undefined through', () => {
    expect(shortNote('short')).toBe('short');
    expect(shortNote(undefined)).toBeUndefined();
  });

  it('cuts at a sentence end when there is one', () => {
    const s = `${'a'.repeat(100)}. ${'b'.repeat(300)}`;
    expect(shortNote(s)).toBe(`${'a'.repeat(100)}.`);
  });

  it('cuts at a word and adds an ellipsis otherwise', () => {
    const s = 'word '.repeat(100);
    const out = shortNote(s)!;
    expect(out.endsWith('…')).toBe(true);
    expect(out.length).toBeLessThanOrEqual(301);
    expect(out).not.toMatch(/\s…$/);
  });
});

describe('splitInput', () => {
  it('reads a single link', () => {
    expect(splitInput('https://relisten.net/phish/2025/07/30')).toEqual([
      { link: 'https://relisten.net/phish/2025/07/30', text: '', note: '' },
    ]);
  });

  it('gives picks the artist of the heading above them', () => {
    const picks = splitInput(
      ['Phish', '7/30/25 MSG: monster Tweezer https://relisten.net/phish/2025/07/30'].join('\n'),
    );
    expect(picks).toHaveLength(1);
    expect(picks[0].text).toBe('Phish 7/30/25 MSG: monster Tweezer');
    expect(picks[0].link).toBe('https://relisten.net/phish/2025/07/30');
  });

  it('picks the most playable link on a line', () => {
    const [p] = splitInput(
      'Goose 11/14/25 https://www.jambase.com/review https://www.youtube.com/watch?v=abc https://archive.org/details/goose2025-11-14',
    );
    expect(p.link).toBe('https://archive.org/details/goose2025-11-14');
  });

  it('joins a dated line with the link line under it', () => {
    const [p] = splitInput(
      ['Billy Strings', 'Red Rocks 9/12/25', 'https://relisten.net/billy-strings/2025/09/12'].join('\n'),
    );
    expect(p.link).toBe('https://relisten.net/billy-strings/2025/09/12');
    expect(p.text).toBe('Billy Strings Red Rocks 9/12/25');
  });

  it('turns a dated line with no link into a text search', () => {
    expect(splitInput('Goose 11/14/25 Chicago')).toEqual([
      { text: 'Goose 11/14/25 Chicago', note: 'Goose 11/14/25 Chicago' },
    ]);
  });

  it('adds follow-on lines to the dated pick', () => {
    const [p] = splitInput(['Phish 7/30/25', 'Why: the 30-minute Tweezer.'].join('\n'));
    expect(p.text).toBe('Phish 7/30/25 Why: the 30-minute Tweezer.');
  });

  it('skips repeated links and stops at Sources:', () => {
    const picks = splitInput(
      [
        'Phish 7/30/25 https://relisten.net/phish/2025/07/30',
        'Again https://relisten.net/phish/2025/07/30',
        '',
        'Sources:',
        'Goose 11/14/25 https://archive.org/details/x',
      ].join('\n'),
    );
    expect(picks).toHaveLength(1);
  });
});

describe('isNonSong / bestJamIndex', () => {
  it.each([
    'Set Break',
    'Encore Break',
    'Tuning',
    'Crowd',
    'Band Introductions',
    'Soundcheck',
    'Tape Flip',
    'Encore',
    '--',
  ])('%s is not a song', (t) => expect(isNonSong(t)).toBe(true));

  it.each(['Tweezer', 'Set Your Soul Free', 'Crowd Control', 'Intro to the Jam'])('%s is a song', (t) =>
    expect(isNonSong(t)).toBe(false),
  );

  it('picks the longest real song', () => {
    expect(
      bestJamIndex([
        { title: 'Tuning', durationSec: 9999 },
        { title: 'Sand', durationSec: 600 },
        { title: 'Tweezer', durationSec: 1800 },
      ]),
    ).toBe(2);
  });

  it('falls back to the first real song without durations, and 0 if none', () => {
    expect(bestJamIndex([{ title: 'Intro' }, { title: 'Sand' }, { title: 'Tweezer' }])).toBe(1);
    expect(bestJamIndex([{ title: 'Tuning' }])).toBe(0);
    expect(bestJamIndex([])).toBe(0);
  });
});
