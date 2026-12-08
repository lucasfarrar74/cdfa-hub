/**
 * Layout maths for the WUSATA-branded supplier schedule PDF.
 *
 * Kept out of ExportPanel so it can be tested without a jsPDF document: the
 * one thing that needs jsPDF — measuring how a string wraps at a given font
 * size — is injected.
 */

/** A rectangle on the page, in millimetres, that text must not enter. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * How wide text starting at `textX` may be before it reaches `box`.
 *
 * The branded page puts the WUSATA logo in the top-right corner and the event
 * title immediately to its left, both inside the same horizontal band. Wrapping
 * the title to the full content width runs it straight through the logo, which
 * is what this prevents.
 *
 * Returns 0 rather than a negative width when the box starts at or before the
 * text does — callers treat 0 as "no room here", which is honest, where a
 * negative would make splitTextToSize wrap every word onto its own line.
 */
export function widthClearOf(textX: number, box: Box, gutter = 4): number {
  return Math.max(0, box.x - gutter - textX);
}

/**
 * True when a line of text with this baseline and size would sit inside the
 * box's vertical band. Baselines are measured from the top of the page and
 * text grows upward from the baseline, hence the subtraction.
 *
 * `fontSizePt` is in points, as jsPDF reports it; 1pt = 0.3528mm.
 */
export function overlapsVertically(baselineY: number, fontSizePt: number, box: Box): boolean {
  const ascentMm = fontSizePt * 0.3528;
  const top = baselineY - ascentMm;
  return top < box.y + box.h && baselineY > box.y;
}

/**
 * Which of a supplier's pages should carry "Continued on Next Page...".
 *
 * Every page that has another CONTENT page after it, which means: not the
 * last one, and none at all when the schedule fits on a single page. The
 * blank sheet appended for duplex printing is not a continuation — promising
 * one and delivering a blank sheet is exactly how this used to read, on the
 * majority of suppliers.
 *
 * Both bounds are 1-based jsPDF page numbers and `lastContentPage` is
 * inclusive.
 */
export function pagesNeedingContinuedNote(
  firstPage: number,
  lastContentPage: number,
): number[] {
  const pages: number[] = [];
  for (let p = firstPage; p < lastContentPage; p++) pages.push(p);
  return pages;
}

/**
 * Whether to append a blank sheet so the next supplier starts on the front of
 * a new sheet when the deck is printed double-sided.
 */
export function needsDuplexPad(contentPageCount: number): boolean {
  return contentPageCount > 0 && contentPageCount % 2 !== 0;
}

export interface TitleFit {
  fontSize: number;
  lines: string[];
}

export interface FitTitleInput {
  text: string;
  /** Candidate point sizes, largest first. */
  candidateSizes: number[];
  maxLines: number;
  /**
   * Wrap `text` at `size` into the available width. Inject jsPDF's
   * splitTextToSize; the width is the caller's to close over, which keeps the
   * one thing that needs a live document out of this module.
   */
  wrap: (text: string, size: number) => string[];
}

/**
 * Pick the largest font size at which the title wraps into `maxLines` or fewer.
 *
 * Narrowing the title to clear the logo would otherwise turn a two-line event
 * name into three or four, pushing the whole schedule down the page. Shrinking
 * the type is the trade the WUSATA template wants: the title is the one element
 * whose size is decorative rather than functional.
 *
 * When nothing fits, the SMALLEST size wins and the extra lines are kept. An
 * event name is the thing the recipient uses to identify the page, so running
 * long beats truncating — and the caller lays out from the real line count, so
 * a long title pushes content down rather than colliding with it.
 */
export function fitBrandedTitle({
  text,
  candidateSizes,
  maxLines,
  wrap,
}: FitTitleInput): TitleFit {
  if (candidateSizes.length === 0) {
    throw new Error('fitBrandedTitle: candidateSizes must not be empty');
  }
  // Largest first, whatever order the caller passed them in.
  const sizes = [...candidateSizes].sort((a, b) => b - a);

  let last: TitleFit = { fontSize: sizes[sizes.length - 1], lines: [text] };
  for (const fontSize of sizes) {
    const lines = wrap(text, fontSize);
    last = { fontSize, lines };
    if (lines.length <= maxLines) return last;
  }
  return last;
}
