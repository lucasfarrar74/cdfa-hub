/**
 * Measures the branded PDF's event title with the REAL script font, and
 * asserts it never reaches the WUSATA logo.
 *
 * The layout maths is unit-tested in brandedPdfLayout.test.ts with a stand-in
 * wrapper. This file is the one that would have caught the original bug: the
 * title was wrapped to the full content width and ran straight through the
 * logo, and no amount of testing the maths in isolation would show that,
 * because the maths was never asked for a narrower width.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { jsPDF } from 'jspdf';
import {
  widthClearOf,
  fitBrandedTitle,
  brandedTitleBlock,
  overlapsVertically,
  BRANDED_SUBTITLE_PT,
  type Box,
} from './brandedPdfLayout';

const here = dirname(fileURLToPath(import.meta.url));
const fontPath = resolve(here, '../assets/fonts/AboveTheBeyond.ttf');

// The branded page, exactly as ExportPanel lays it out.
const PAGE_W = 210;
const PHOTO_COL_W = 63.5;
const CONTENT_X = PHOTO_COL_W + 6;
const CONTENT_W = PAGE_W - CONTENT_X - 10;
const LOGO: Box = { x: PAGE_W - 38 - 8, y: 6, w: 38, h: 38 * (152 / 211) };
const TITLE_SIZES = [24, 21, 18, 16];
const TITLE_MAX_LINES = 2;
const FONT_TITLE = 'AboveTheBeyond';

/** The name on the report that exposed the overlap. */
const REAL_EVENT_NAME = 'Almond Board B2B Session December 2026';

let doc: jsPDF;

const widestLine = (lines: string[], size: number): number => {
  doc.setFont(FONT_TITLE, 'normal');
  doc.setFontSize(size);
  return Math.max(...lines.map(l => doc.getTextWidth(l)));
};

const layOutTitle = (name: string, maxWidth: number) => {
  doc.setFont(FONT_TITLE, 'normal');
  const fit = fitBrandedTitle({
    text: name,
    candidateSizes: TITLE_SIZES,
    maxLines: TITLE_MAX_LINES,
    wrap: (text, size) => {
      doc.setFontSize(size);
      return doc.splitTextToSize(text, maxWidth) as string[];
    },
  });
  return { ...fit, rightEdge: CONTENT_X + widestLine(fit.lines, fit.fontSize) };
};

beforeAll(() => {
  doc = new jsPDF('portrait');
  doc.addFileToVFS('AboveTheBeyond.ttf', readFileSync(fontPath).toString('base64'));
  doc.addFont('AboveTheBeyond.ttf', FONT_TITLE, 'normal');
});

describe('branded PDF title, measured with the real font', () => {
  it('reproduces the overlap the old full-width wrap produced', () => {
    // Guards the premise: if this ever stops overlapping, the fix below is
    // no longer testing anything and this file should be re-derived.
    doc.setFont(FONT_TITLE, 'normal');
    doc.setFontSize(24);
    const oldLines = doc.splitTextToSize(REAL_EVENT_NAME, CONTENT_W) as string[];
    const oldRight = CONTENT_X + widestLine(oldLines, 24);
    expect(oldRight).toBeGreaterThan(LOGO.x);
  });

  it('keeps the real event name clear of the logo', () => {
    const { rightEdge, fontSize, lines } = layOutTitle(REAL_EVENT_NAME, widthClearOf(CONTENT_X, LOGO));
    expect(rightEdge).toBeLessThan(LOGO.x);
    expect(lines.length).toBeLessThanOrEqual(TITLE_MAX_LINES);
    expect(TITLE_SIZES).toContain(fontSize);
  });

  it.each([
    'Spring Expo',
    'Almond Board B2B Session December 2026',
    'WUSATA Pacific Rim Buyer Mission and Trade Showcase 2027',
    'A',
    'Supercalifragilisticexpialidociousagriculturaltradeshow',
  ])('keeps %j clear of the logo', name => {
    // Includes an unbreakable word longer than the column: splitTextToSize
    // cannot wrap it, so this is where a width-only fix would still overlap.
    const { rightEdge } = layOutTitle(name, widthClearOf(CONTENT_X, LOGO));
    expect(rightEdge).toBeLessThan(LOGO.x);
  });

  it('uses the full title size when the name is short enough', () => {
    expect(layOutTitle('Spring Expo', widthClearOf(CONTENT_X, LOGO)).fontSize).toBe(24);
  });

  it('steps the size down rather than running the real name to three lines', () => {
    const { fontSize, lines } = layOutTitle(REAL_EVENT_NAME, widthClearOf(CONTENT_X, LOGO));
    expect(fontSize).toBeLessThan(24);
    expect(lines.length).toBeLessThanOrEqual(2);
  });
});

/**
 * The same measurements through brandedTitleBlock — the single function both
 * the supplier and the buyer branded exports call. The tests above measure
 * the pieces; these measure what the exports actually get, including the
 * logo geometry, which is the part the buyer export had wrong.
 */
describe('brandedTitleBlock with the real font', () => {
  const block = (eventName: string) => {
    doc.setFont(FONT_TITLE, 'normal');
    const b = brandedTitleBlock({
      eventName,
      pageW: PAGE_W,
      contentX: CONTENT_X,
      startY: 18,
      wrap: (text, size, maxWidth) => {
        doc.setFontSize(size);
        return doc.splitTextToSize(text, maxWidth) as string[];
      },
    });
    return { ...b, rightEdge: CONTENT_X + widestLine(b.lines, b.fontSize) };
  };

  it('derives the same logo box the template uses', () => {
    expect(block('Spring Expo').logoBox).toEqual(LOGO);
  });

  it('keeps the real event name out of the logo and off a third line', () => {
    const b = block(REAL_EVENT_NAME);
    expect(b.rightEdge).toBeLessThan(LOGO.x);
    expect(b.lines.length).toBeLessThanOrEqual(TITLE_MAX_LINES);
    expect(b.fontSize).toBeLessThan(24);
  });

  it.each([
    'Spring Expo',
    'Almond Board B2B Session December 2026',
    'WUSATA Pacific Rim Buyer Mission and Trade Showcase 2027',
    'A',
    'Supercalifragilisticexpialidociousagriculturaltradeshow',
  ])('keeps %j clear of the logo and starts the next block below it', name => {
    const b = block(name);
    expect(b.rightEdge).toBeLessThan(LOGO.x);
    // The buyer page draws the month, the buyer name and the organisation
    // after the title, all at the full content width that reaches under the
    // logo. None of them may start inside the logo's band.
    expect(overlapsVertically(b.nextY, BRANDED_SUBTITLE_PT, b.logoBox)).toBe(false);
  });
});
