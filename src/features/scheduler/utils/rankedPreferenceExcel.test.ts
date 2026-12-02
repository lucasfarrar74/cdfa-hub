import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import {
  generateRankedPreferenceWorkbook,
  RANKED_HEADER_RANK,
  RANKED_FORM_VERSION,
} from './rankedPreferenceExcel';
import { rankedFormGuidance } from './rankedPreferences';
import { makeSupplier, makeBuyer } from './__testHelpers';

const buyers = [makeBuyer('b1'), makeBuyer('b2'), makeBuyer('b3')];
const guidance = rankedFormGuidance(18, 15, 12);

function rowsOf(wb: XLSX.WorkBook): string[][] {
  return XLSX.utils.sheet_to_json<string[]>(wb.Sheets['Preferences'], {
    header: 1,
  }) as string[][];
}

describe('generateRankedPreferenceWorkbook', () => {
  it('emits a Preferences sheet with the RANK header used for form detection', () => {
    const rows = rowsOf(generateRankedPreferenceWorkbook(makeSupplier(), buyers, null, guidance));
    const header = rows.find(r => r && r[0] === 'Buyer Name');
    expect(header).toBeDefined();
    expect(header![2]).toBe(RANKED_HEADER_RANK);
    expect(header![3]).toBe('ALSO WILLING (X)');
  });

  it('offers no "meet all" or "select all" affordance', () => {
    const text = rowsOf(generateRankedPreferenceWorkbook(makeSupplier(), buyers, null, guidance))
      .flat()
      .join(' ')
      .toLowerCase();
    expect(text).not.toContain('meet all');
    expect(text).not.toContain('select all');
    expect(text).not.toContain('no preference');
  });

  it('warns that blank buyers are never scheduled', () => {
    const text = rowsOf(generateRankedPreferenceWorkbook(makeSupplier(), buyers, null, guidance))
      .flat()
      .join(' ');
    expect(text).toContain('NEVER be scheduled');
  });

  it('states the computed expectation and minimum selections', () => {
    const text = rowsOf(generateRankedPreferenceWorkbook(makeSupplier(), buyers, null, guidance))
      .flat()
      .join(' ');
    expect(text).toContain('8-10');
    expect(text).toContain('8 minimum');
  });

  it('lists one row per buyer with the buyer id embedded for round-tripping', () => {
    const rows = rowsOf(generateRankedPreferenceWorkbook(makeSupplier(), buyers, null, guidance));
    const headerIdx = rows.findIndex(r => r && r[0] === 'Buyer Name');
    expect(rows[headerIdx + 1][4]).toBe('b1');
    expect(rows[headerIdx + 2][4]).toBe('b2');
    expect(rows[headerIdx + 3][4]).toBe('b3');
  });

  it('stamps the supplier id and ranked form version', () => {
    const rows = rowsOf(
      generateRankedPreferenceWorkbook(makeSupplier({ id: 'sup-9' }), buyers, null, guidance),
    );
    const meta = rows.find(r => r && r[0] === '__SUPPLIER_ID__');
    expect(meta).toBeDefined();
    expect(meta![1]).toBe('sup-9');
    expect(meta![3]).toBe(RANKED_FORM_VERSION);
  });
});

describe('generateRankedPreferenceWorkbook with fewer buyers than MAX_RANK', () => {
  // Guidance computed from the SAME 3-buyer event (not borrowed from the
  // 18/15/12 Dec 10 event) — this is what the earlier tests missed.
  const smallBuyers = [makeBuyer('c1'), makeBuyer('c2'), makeBuyer('c3')];
  const smallGuidance = rankedFormGuidance(5, 3, 4);

  it('never renders a negative "also willing" count and never claims "top 5"', () => {
    const text = rowsOf(
      generateRankedPreferenceWorkbook(makeSupplier(), smallBuyers, null, smallGuidance),
    )
      .flat()
      .join(' ');
    expect(text).not.toMatch(/\s-\d+/);
    expect(text).not.toContain('top 5');
    expect(text).toContain(`top ${smallGuidance.rankDepth}`);
  });
});
