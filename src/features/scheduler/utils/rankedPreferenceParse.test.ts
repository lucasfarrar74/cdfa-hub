import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import {
  isRankedPreferenceWorkbook,
  parseRankedPreferenceWorkbook,
  rankedPreferencesToSupplierUpdate,
} from './rankedPreferenceParse';
import { generateRankedPreferenceWorkbook } from './rankedPreferenceExcel';
import { generatePreferenceWorkbook } from './preferenceExcel';
import { rankedFormGuidance } from './rankedPreferences';
import { makeSupplier, makeBuyer } from './__testHelpers';

const buyers = ['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8', 'b9'].map(id => makeBuyer(id));
const guidance = rankedFormGuidance(18, 15, 12);
const supplier = makeSupplier({ id: 'sup-1', companyName: 'Acme Corp' });

/** Build a ranked workbook, then write marks into it as a supplier would. */
function filled(marks: Record<string, { rank?: number; willing?: boolean }>): XLSX.WorkBook {
  const wb = generateRankedPreferenceWorkbook(supplier, buyers, null, guidance);
  const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets['Preferences'], {
    header: 1,
  }) as string[][];
  const headerIdx = rows.findIndex(r => r && r[0] === 'Buyer Name');

  for (let i = headerIdx + 1; i < rows.length; i++) {
    const buyerId = rows[i]?.[4];
    const mark = buyerId ? marks[buyerId] : undefined;
    if (!mark) continue;
    if (mark.rank !== undefined) rows[i][2] = String(mark.rank);
    if (mark.willing) rows[i][3] = 'X';
  }

  const rebuilt = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(rebuilt, XLSX.utils.aoa_to_sheet(rows), 'Preferences');
  return rebuilt;
}

describe('isRankedPreferenceWorkbook', () => {
  it('detects a ranked form', () => {
    expect(
      isRankedPreferenceWorkbook(
        generateRankedPreferenceWorkbook(supplier, buyers, null, guidance),
      ),
    ).toBe(true);
  });

  it('rejects a classic form, so imports cannot be confused', () => {
    expect(isRankedPreferenceWorkbook(generatePreferenceWorkbook(supplier, buyers, null))).toBe(
      false,
    );
  });
});

describe('parseRankedPreferenceWorkbook', () => {
  it('reads ranks and willing marks, ignoring blanks entirely', () => {
    const parsed = parseRankedPreferenceWorkbook(
      filled({ b1: { rank: 1 }, b2: { rank: 2 }, b5: { willing: true } }),
      buyers,
      8,
    );
    expect(parsed).not.toBeNull();
    expect(parsed!.supplierId).toBe('sup-1');
    expect(parsed!.preferences).toEqual([
      { buyerId: 'b1', buyerName: 'Buyer b1', rank: 1, willing: false },
      { buyerId: 'b2', buyerName: 'Buyer b2', rank: 2, willing: false },
      { buyerId: 'b5', buyerName: 'Buyer b5', rank: undefined, willing: true },
    ]);
  });

  it('warns on duplicate ranks', () => {
    const parsed = parseRankedPreferenceWorkbook(
      filled({ b1: { rank: 2 }, b2: { rank: 2 } }),
      buyers,
      8,
    );
    expect(parsed!.warnings.join(' ')).toContain('Duplicate rank 2');
  });

  it('warns on a rank outside 1..5 and drops it', () => {
    const parsed = parseRankedPreferenceWorkbook(filled({ b1: { rank: 7 } }), buyers, 8);
    expect(parsed!.warnings.join(' ')).toContain('outside 1-5');
    expect(parsed!.preferences).toHaveLength(0);
  });

  it('warns when a cell holds non-numeric text instead of a rank', () => {
    const wb = filled({});
    const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets['Preferences'], {
      header: 1,
    }) as string[][];
    const headerIdx = rows.findIndex(r => r && r[0] === 'Buyer Name');
    rows[headerIdx + 1][2] = 'maybe';
    const rebuilt = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(rebuilt, XLSX.utils.aoa_to_sheet(rows), 'Preferences');

    const parsed = parseRankedPreferenceWorkbook(rebuilt, buyers, 8);
    expect(parsed!.warnings.join(' ')).toContain('not a number');
  });

  it('treats a row marked both rank and willing as ranked, and warns', () => {
    const parsed = parseRankedPreferenceWorkbook(
      filled({ b1: { rank: 1, willing: true } }),
      buyers,
      8,
    );
    expect(parsed!.preferences[0]).toEqual({
      buyerId: 'b1',
      buyerName: 'Buyer b1',
      rank: 1,
      willing: false,
    });
    expect(parsed!.warnings.join(' ')).toContain('both a rank and "also willing"');
  });

  it('flags a supplier who cannot reach the floor, naming the count', () => {
    const parsed = parseRankedPreferenceWorkbook(
      filled({ b1: { rank: 1 }, b2: { rank: 2 } }),
      buyers,
      8,
    );
    expect(parsed!.belowMinimum).toBe(true);
    expect(parsed!.selectionCount).toBe(2);
    expect(parsed!.warnings.join(' ')).toContain('Only 2 of 8');
  });

  it('does not flag a supplier who met the minimum', () => {
    const parsed = parseRankedPreferenceWorkbook(
      filled({
        b1: { rank: 1 }, b2: { rank: 2 }, b3: { rank: 3 }, b4: { rank: 4 },
        b5: { rank: 5 }, b6: { willing: true }, b7: { willing: true }, b8: { willing: true },
      }),
      buyers,
      8,
    );
    expect(parsed!.belowMinimum).toBe(false);
    expect(parsed!.selectionCount).toBe(8);
  });

  it('returns null for a sheet with no ranked header', () => {
    expect(
      parseRankedPreferenceWorkbook(
        generatePreferenceWorkbook(supplier, buyers, null),
        buyers,
        8,
      ),
    ).toBeNull();
  });
});

describe('rankedPreferencesToSupplierUpdate', () => {
  it('derives include semantics plus the ranked list', () => {
    const parsed = parseRankedPreferenceWorkbook(
      filled({ b1: { rank: 1 }, b4: { willing: true } }),
      buyers,
      8,
    );
    const update = rankedPreferencesToSupplierUpdate(parsed!);
    expect(update.rankedPreferences).toEqual([
      { buyerId: 'b1', rank: 1 },
      { buyerId: 'b4' },
    ]);
    expect(update.preference).toBe('include');
    expect(update.preferenceList).toEqual(['b1', 'b4']);
  });
});
