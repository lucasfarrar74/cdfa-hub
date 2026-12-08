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

  it('keeps a rank beyond the top 5 as also willing', () => {
    const parsed = parseRankedPreferenceWorkbook(filled({ b1: { rank: 7 } }), buyers, 8);
    expect(parsed!.preferences).toEqual([
      { buyerId: 'b1', buyerName: 'Buyer b1', rank: undefined, willing: true },
    ]);
    expect(parsed!.warnings.join(' ')).toContain('also willing');
    expect(parsed!.recoveredCount).toBe(1);
  });

  it('keeps a non-numeric rank cell as also willing and says so', () => {
    const wb = filled({});
    const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets['Preferences'], {
      header: 1,
    }) as string[][];
    const headerIdx = rows.findIndex(r => r && r[0] === 'Buyer Name');
    rows[headerIdx + 1][2] = 'maybe';
    const rebuilt = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(rebuilt, XLSX.utils.aoa_to_sheet(rows), 'Preferences');

    const parsed = parseRankedPreferenceWorkbook(rebuilt, buyers, 8);
    expect(parsed!.preferences).toHaveLength(1);
    expect(parsed!.preferences[0]).toMatchObject({ buyerId: 'b1', willing: true });
    expect(parsed!.warnings.join(' ')).toContain('also willing');
    expect(parsed!.recoveredCount).toBe(1);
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

/**
 * Write raw strings into the rank / willing cells, so tests can exercise what a
 * human actually types rather than only well-formed values.
 */
function rawCells(
  marks: Record<string, { rank?: string; willing?: string }>,
  buyerList = buyers,
): XLSX.WorkBook {
  const wb = generateRankedPreferenceWorkbook(supplier, buyerList, null, guidance);
  const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets['Preferences'], {
    header: 1,
  }) as string[][];
  const headerIdx = rows.findIndex(r => r && r[0] === 'Buyer Name');
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const buyerId = rows[i]?.[4];
    const mark = buyerId ? marks[buyerId] : undefined;
    if (!mark) continue;
    if (mark.rank !== undefined) rows[i][2] = mark.rank;
    if (mark.willing !== undefined) rows[i][3] = mark.willing;
  }
  const rebuilt = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(rebuilt, XLSX.utils.aoa_to_sheet(rows), 'Preferences');
  return rebuilt;
}

const parseRaw = (
  marks: Record<string, { rank?: string; willing?: string }>,
  buyerList = buyers,
) => parseRankedPreferenceWorkbook(rawCells(marks, buyerList), buyerList, 8)!;

const entry = (p: ReturnType<typeof parseRaw>, buyerId: string) =>
  p.preferences.find(x => x.buyerId === buyerId);

describe('parseRankedPreferenceWorkbook - error recovery', () => {
  it('keeps all 15 buyers when a supplier ranks 1-8 and marks X for the rest', () => {
    const fifteen = Array.from({ length: 15 }, (_, i) => makeBuyer(`b${i + 1}`));
    const marks: Record<string, { rank?: string; willing?: string }> = {};
    for (let i = 0; i < 15; i++) {
      if (i < 8) marks[`b${i + 1}`] = { rank: String(i + 1) };
      else marks[`b${i + 1}`] = { willing: 'X' };
    }
    const parsed = parseRaw(marks, fifteen);
    expect(parsed.preferences).toHaveLength(15);
    expect(
      parsed.preferences.filter(p => p.rank !== undefined).map(p => p.rank),
    ).toEqual([1, 2, 3, 4, 5]);
    expect(parsed.preferences.filter(p => p.willing)).toHaveLength(10);
    expect(parsed.recoveredCount).toBe(3);
  });

  it('reads an ordinal as its number', () => {
    expect(entry(parseRaw({ b1: { rank: '1st' } }), 'b1')).toMatchObject({ rank: 1 });
  });

  it('reads a hash-prefixed number as its number', () => {
    expect(entry(parseRaw({ b1: { rank: '#3' } }), 'b1')).toMatchObject({ rank: 3 });
  });

  it('takes the first integer when a cell holds several', () => {
    expect(entry(parseRaw({ b1: { rank: '1 or 2' } }), 'b1')).toMatchObject({ rank: 1 });
  });

  it('keeps a non-numeric rank cell as also willing', () => {
    expect(entry(parseRaw({ b1: { rank: 'top' } }), 'b1')).toMatchObject({ willing: true });
  });

  it('keeps a decimal rank as also willing', () => {
    expect(entry(parseRaw({ b1: { rank: '1.5' } }), 'b1')).toMatchObject({ willing: true });
  });

  it('keeps a huge rank as also willing without throwing', () => {
    expect(entry(parseRaw({ b1: { rank: '999' } }), 'b1')).toMatchObject({ willing: true });
  });

  it('keeps a negative rank as also willing', () => {
    expect(entry(parseRaw({ b1: { rank: '-3' } }), 'b1')).toMatchObject({ willing: true });
  });

  it('treats 0 in the rank column as out of range, so also willing', () => {
    expect(entry(parseRaw({ b1: { rank: '0' } }), 'b1')).toMatchObject({ willing: true });
  });

  it('treats an explicit no in the rank column as not scheduled', () => {
    const parsed = parseRaw({ b1: { rank: 'no' }, b2: { rank: '-' } });
    expect(entry(parsed, 'b1')).toBeUndefined();
    expect(entry(parsed, 'b2')).toBeUndefined();
    expect(parsed.preferences).toHaveLength(0);
  });

  it('treats 0 in the willing column as not a mark', () => {
    expect(entry(parseRaw({ b1: { willing: '0' } }), 'b1')).toBeUndefined();
  });

  it('counts any non-empty willing cell as a mark', () => {
    expect(entry(parseRaw({ b1: { willing: '3' } }), 'b1')).toMatchObject({ willing: true });
    expect(entry(parseRaw({ b1: { willing: 'yes please' } }), 'b1')).toMatchObject({ willing: true });
  });

  it('reports recoveredCount 0 for a clean form', () => {
    const parsed = parseRaw({
      b1: { rank: '1' }, b2: { rank: '2' }, b3: { willing: 'X' },
    });
    expect(parsed.preferences).toHaveLength(3);
    expect(parsed.recoveredCount).toBe(0);
  });
});

describe('parseRankedPreferenceWorkbook - refusals and silent marks', () => {
  it('honours a refusal written in words in the willing column', () => {
    // Pre-fix this counted as a mark with NO warning, so a supplier was
    // scheduled with a buyer they had refused and nothing flagged it.
    for (const text of ['no thanks', 'nope', 'NOT this one', 'none at all', 'decline']) {
      const parsed = parseRaw({ b1: { willing: text } });
      expect(entry(parsed, 'b1'), `willing="${text}"`).toBeUndefined();
    }
  });

  it('honours a refusal written in words in the rank column', () => {
    for (const text of ['no thanks', 'nope', 'not interested']) {
      const parsed = parseRaw({ b1: { rank: text } });
      expect(entry(parsed, 'b1'), `rank="${text}"`).toBeUndefined();
    }
  });

  it('still reads "No. 1" as rank 1 rather than a refusal', () => {
    // The refusal rule must not swallow a legitimate way of writing a rank;
    // turning a top choice into a hard exclude is worse than the original bug.
    expect(entry(parseRaw({ b1: { rank: 'No. 1' } }), 'b1')).toMatchObject({ rank: 1 });
  });

  it('warns and counts when a willing cell needed interpreting', () => {
    const parsed = parseRaw({ b1: { willing: 'ok if there is time' } });
    expect(entry(parsed, 'b1')).toMatchObject({ willing: true });
    expect(parsed.warnings.join(' ')).toContain('also willing');
    expect(parsed.recoveredCount).toBe(1);
  });

  it('does not warn for the marks the form asks for', () => {
    for (const text of ['X', 'x', 'Yes', 'y', '1', 'TRUE', '✓']) {
      const parsed = parseRaw({ b1: { willing: text } });
      expect(entry(parsed, 'b1'), `willing="${text}"`).toMatchObject({ willing: true });
      expect(parsed.recoveredCount, `willing="${text}"`).toBe(0);
    }
  });

  it('reads a trailing-zero decimal as its whole number', () => {
    // "1.0" is unambiguously rank 1. Demoting it to willing would drop a top
    // choice to 0.5 value, which in an oversubscribed event may not schedule.
    expect(entry(parseRaw({ b1: { rank: '1.0' } }), 'b1')).toMatchObject({ rank: 1 });
    // A genuine decimal still stays willing — no invented top preference.
    expect(entry(parseRaw({ b1: { rank: '1.5' } }), 'b1')).toMatchObject({ willing: true });
  });

  it('does not claim 0 or a negative rank is "beyond the top 5"', () => {
    // Nonsense wording makes an operator distrust the whole import.
    for (const text of ['0', '-3']) {
      const w = parseRaw({ b1: { rank: text } }).warnings.join(' ');
      expect(w, `rank="${text}"`).not.toContain('beyond the top');
      expect(w, `rank="${text}"`).toContain('not in 1-5');
    }
  });
});

describe('rankedPreferencesToSupplierUpdate - persisted import record', () => {
  it('carries the recovery count and warnings onto the supplier update', () => {
    // The preview is cleared on Apply, so without this the operator has exactly
    // one chance to read the warnings before they are gone for good.
    const parsed = parseRaw({ b1: { rank: '7' }, b2: { rank: '1' } });
    const update = rankedPreferencesToSupplierUpdate(parsed);
    expect(update.importRecoveredCount).toBe(1);
    expect(update.importWarnings.join(' ')).toContain('also willing');
  });

  it('always writes both fields, so a re-import clears a previous one', () => {
    // A corrected form must not leave yesterday's warnings behind, and the
    // values must never be undefined — Firestore rejects undefined fields.
    // Eight clean selections, so the below-minimum warning does not fire either
    // -- importWarnings holds every warning from the import, not only recoveries.
    const clean = rankedPreferencesToSupplierUpdate(
      parseRaw({
        b1: { rank: '1' }, b2: { rank: '2' }, b3: { rank: '3' },
        b4: { rank: '4' }, b5: { rank: '5' }, b6: { willing: 'X' },
        b7: { willing: 'X' }, b8: { willing: 'X' },
      }),
    );
    expect(clean.importRecoveredCount).toBe(0);
    expect(clean.importWarnings).toEqual([]);
    expect(Object.prototype.hasOwnProperty.call(clean, 'importWarnings')).toBe(true);
  });
});
