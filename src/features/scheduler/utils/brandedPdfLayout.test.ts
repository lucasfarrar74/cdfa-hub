import { describe, it, expect } from 'vitest';
import {
  widthClearOf,
  overlapsVertically,
  fitBrandedTitle,
  pagesNeedingContinuedNote,
  needsDuplexPad,
  brandedTitleBlock,
  BRANDED_SUBTITLE_PT,
  type Box,
} from './brandedPdfLayout';

/** The real geometry of the branded page, so the numbers mean something. */
const PAGE_W = 210;
const CONTENT_X = 69.5; // photo column 63.5 + 6mm gutter
const CONTENT_W = PAGE_W - CONTENT_X - 10; // 130.5
const LOGO_W = 38;
const LOGO: Box = { x: PAGE_W - LOGO_W - 8, y: 6, w: LOGO_W, h: LOGO_W * (152 / 211) };

/**
 * Stand-in for jsPDF's splitTextToSize, calibrated against the real output:
 * "Almond Board B2B Session December 2026" wraps to two lines at 24pt in the
 * full 130.5mm content width, which puts the script face at ~5.4mm per
 * character. Width scales linearly with point size.
 */
const MM_PER_CHAR_AT_24PT = 5.4;
const wrapAt = (width: number) => (text: string, size: number): string[] => {
  const mmPerChar = MM_PER_CHAR_AT_24PT * (size / 24);
  const lines: string[] = [];
  let current = '';
  for (const word of text.split(' ')) {
    const candidate = current ? `${current} ${word}` : word;
    if (current && candidate.length * mmPerChar > width) {
      lines.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines;
};

describe('fake wrapper calibration', () => {
  it('reproduces the real two-line title at full width', () => {
  // If this drifts, the sizing tests below stop describing reality.
  expect(wrapAt(CONTENT_W)('Almond Board B2B Session December 2026', 24)).toEqual([
    'Almond Board B2B Session',
    'December 2026',
  ]);
  });
});

describe('widthClearOf', () => {
  it('stops the content short of the logo, with a gutter', () => {
    // Logo starts at x=164. Text starts at 69.5. With a 4mm gutter the text
    // may run to 160, so 90.5mm of width.
    expect(widthClearOf(CONTENT_X, LOGO, 4)).toBeCloseTo(90.5, 5);
  });

  it('is narrower than the full content width — the whole point', () => {
    expect(widthClearOf(CONTENT_X, LOGO, 4)).toBeLessThan(CONTENT_W);
  });

  it('defaults to a 4mm gutter', () => {
    expect(widthClearOf(CONTENT_X, LOGO)).toBe(widthClearOf(CONTENT_X, LOGO, 4));
  });

  it('returns zero rather than a negative when the box is left of the text', () => {
    // A negative width makes splitTextToSize put every word on its own line,
    // which looks like a layout explosion rather than a configuration error.
    expect(widthClearOf(200, LOGO, 4)).toBe(0);
  });

  it('honours a wider gutter', () => {
    expect(widthClearOf(CONTENT_X, LOGO, 10)).toBeCloseTo(84.5, 5);
  });
});

describe('overlapsVertically', () => {
  // Logo band is y 6 .. 33.37.
  it('says a 24pt title baseline at y=18 is inside the logo band', () => {
    expect(overlapsVertically(18, 24, LOGO)).toBe(true);
  });

  it('says a line well below the logo is clear', () => {
    expect(overlapsVertically(60, 13, LOGO)).toBe(false);
  });

  it('counts a line whose ascenders reach into the band', () => {
    // Baseline 36 is below the logo bottom (33.37), but 24pt of ascent is
    // 8.5mm, so the glyph tops land at 27.5 — inside the logo.
    expect(overlapsVertically(36, 24, LOGO)).toBe(true);
  });

  it('clears once the whole glyph is below the logo', () => {
    expect(overlapsVertically(42.5, 24, LOGO)).toBe(false);
  });
});

describe('fitBrandedTitle', () => {

  it('keeps the largest size when the title already fits', () => {
    const fit = fitBrandedTitle({
      text: 'Spring Expo',
      candidateSizes: [24, 21, 18, 16],
      maxLines: 2,
      wrap: wrapAt(90.5),
    });
    expect(fit.fontSize).toBe(24);
    expect(fit.lines).toEqual(['Spring Expo']);
  });

  it('shrinks a long name until it fits the line budget', () => {
    const fit = fitBrandedTitle({
      text: 'Almond Board B2B Session December 2026',
      candidateSizes: [24, 21, 18, 16],
      maxLines: 2,
      wrap: wrapAt(90.5),
    });
    expect(fit.fontSize).toBeLessThan(24);
    expect(fit.lines.length).toBeLessThanOrEqual(2);
  });

  it('falls back to the smallest size and keeps every line when nothing fits', () => {
    // Losing half the event name is worse than a third line: the recipient
    // uses it to tell one printout from another.
    const text = 'An Extraordinarily Long Agricultural Trade Event Name That Will Not Fit';
    const fit = fitBrandedTitle({
      text,
      candidateSizes: [24, 21, 18, 16],
      maxLines: 1,
      wrap: wrapAt(30),
    });
    expect(fit.fontSize).toBe(16);
    expect(fit.lines.length).toBeGreaterThan(1);
    expect(fit.lines.join(' ')).toBe(text);
  });

  it('tries the sizes largest-first even if handed them out of order', () => {
    const fit = fitBrandedTitle({
      text: 'Spring Expo',
      candidateSizes: [16, 24, 18, 21],
      maxLines: 2,
      wrap: wrapAt(90.5),
    });
    expect(fit.fontSize).toBe(24);
  });

  it('refuses an empty size list rather than guessing one', () => {
    expect(() =>
      fitBrandedTitle({
        text: 'x',
        candidateSizes: [],
        maxLines: 2,
        wrap: wrapAt(90.5),
      }),
    ).toThrow(/candidateSizes/);
  });
});

describe('brandedTitleBlock', () => {
  // The supplier and buyer branded exports both draw this block, with the
  // same page geometry. It lives here as one function because it was two
  // copies, and only one of them got fixed.
  const block = (eventName: string, startY = 18) =>
    brandedTitleBlock({
      eventName,
      pageW: PAGE_W,
      contentX: CONTENT_X,
      startY,
      wrap: (text, size, maxWidth) => wrapAt(maxWidth)(text, size),
    });

  it('puts the logo box in the template top-right corner', () => {
    expect(block('Spring Expo').logoBox).toEqual(LOGO);
  });

  it('wraps the title clear of the logo, not to the full content width', () => {
    // This is the whole defect: the buyer export wrapped at CONTENT_W, which
    // runs the event name straight through the logo.
    const b = block('Spring Expo');
    expect(b.titleW).toBeCloseTo(90.5, 5);
    expect(b.titleW).toBeLessThan(CONTENT_W);
  });

  it('shrinks the real event name rather than running to a third line', () => {
    const b = block('Almond Board B2B Session December 2026');
    expect(b.fontSize).toBeLessThan(24);
    expect(b.lines.length).toBeLessThanOrEqual(2);
  });

  it('pushes the next block below the logo when a short title ends in its band', () => {
    // "Spring Expo" is one line at 24pt, so the block ends at y=34.08 — just
    // below the logo's bottom edge at 33.36, but a 13pt line there still has
    // its ascenders inside the logo.
    const b = block('Spring Expo');
    expect(b.pushedBelowLogo).toBe(true);
    expect(b.nextY).toBeCloseTo(LOGO.y + LOGO.h + 5, 5);
  });

  it('leaves the next block where it falls once the title clears the logo', () => {
    const b = block('Almond Board B2B Session December 2026');
    expect(b.pushedBelowLogo).toBe(false);
    expect(b.nextY).toBeCloseTo(18 + b.lines.length * (b.fontSize * 0.42) + 6, 5);
  });

  it('never starts the next block inside the logo band, whatever the name', () => {
    // The invariant both exports depend on. A name that happens to end just
    // under the logo is the case the buyer export got wrong.
    const names = [
      'Spring Expo',
      'Almond Board B2B Session December 2026',
      'WUSATA',
      'Walnut and Almond Buyers Mission',
      'An Extraordinarily Long Agricultural Trade Event Name That Will Not Fit',
      'Supercalifragilisticexpialidociousagriculturaltradeshowname',
    ];
    for (const name of names) {
      const b = block(name);
      expect(
        overlapsVertically(b.nextY, BRANDED_SUBTITLE_PT, b.logoBox),
        `"${name}" starts the next block at y=${b.nextY}, inside the logo`,
      ).toBe(false);
    }
  });

  it('honours a different start height', () => {
    expect(block('Spring Expo', 40).nextY).toBeCloseTo(40 + 24 * 0.42 + 6, 5);
  });
});

describe('pagesNeedingContinuedNote', () => {
  it('puts no note on a supplier whose schedule fits one page', () => {
    // The bug: every single-page supplier promised a next page, and the only
    // thing that followed was the blank sheet added for duplex printing.
    expect(pagesNeedingContinuedNote(1, 1)).toEqual([]);
  });

  it('notes the first page when a second page follows', () => {
    expect(pagesNeedingContinuedNote(1, 2)).toEqual([1]);
  });

  it('notes every page but the last', () => {
    expect(pagesNeedingContinuedNote(1, 3)).toEqual([1, 2]);
  });

  it('works for a supplier starting partway through the document', () => {
    expect(pagesNeedingContinuedNote(5, 7)).toEqual([5, 6]);
  });

  it('returns nothing if the range is inverted rather than inventing pages', () => {
    expect(pagesNeedingContinuedNote(4, 2)).toEqual([]);
  });
});

describe('needsDuplexPad', () => {
  it('pads an odd page count so the next supplier starts on a fresh sheet', () => {
    expect(needsDuplexPad(1)).toBe(true);
    expect(needsDuplexPad(3)).toBe(true);
  });

  it('leaves an even count alone', () => {
    expect(needsDuplexPad(2)).toBe(false);
    expect(needsDuplexPad(4)).toBe(false);
  });

  it('does not pad an empty run', () => {
    expect(needsDuplexPad(0)).toBe(false);
  });
});
