import * as XLSX from 'xlsx';
import type { Buyer, BuyerPreference, PreferenceType, AvailabilityRestriction } from '../types';
import { findBestBuyerMatch } from './matchBuyer';
import { MAX_RANK, deriveLegacyPreferenceFields } from './rankedPreferences';
import { RANKED_HEADER_RANK } from './rankedPreferenceExcel';

export interface ParsedRankedPreferences {
  supplierId: string;
  supplierName: string;
  preferences: Array<{
    buyerId: string;
    buyerName: string;
    rank?: number;
    willing: boolean;
  }>;
  availabilityRestrictions: AvailabilityRestriction[];
  /** Count of buyers selected at all (ranked + willing). */
  selectionCount: number;
  /** True when selectionCount is below the event's required minimum. */
  belowMinimum: boolean;
  /**
   * Selections that survived only because the parser interpreted an imperfect
   * cell -- a rank past the top MAX_RANK, an ordinal like "1st", unreadable
   * text. 0 means the form needed no interpreting.
   */
  recoveredCount: number;
  warnings: string[];
}

function headerRowIndex(rows: string[][]): number {
  return rows.findIndex(r => r && r[0] === 'Buyer Name' && r[2] === RANKED_HEADER_RANK);
}

function sheetRows(wb: XLSX.WorkBook): string[][] | null {
  const sheet = wb.Sheets['Preferences'];
  if (!sheet) return null;
  return XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1 }) as string[][];
}

/** True when this workbook is a ranked form rather than a classic one. */
export function isRankedPreferenceWorkbook(wb: XLSX.WorkBook): boolean {
  const rows = sheetRows(wb);
  return !!rows && headerRowIndex(rows) >= 0;
}

/**
 * Text a supplier writes to mean "no". Any other content is read as interest.
 *
 * The whole point of this module is that an expression of interest must never
 * be silently discarded: a dropped selection becomes a hard exclude, and the
 * supplier loses a meeting they asked for without anyone noticing. So the
 * recognition is deliberately wide, and the failure mode is an unwanted
 * meeting the operator can see and cancel.
 */
const NEGATIONS = new Set(['-', '–', '—', 'no', 'n', 'none', 'n/a', 'na', 'false', 'nil']);

/**
 * The willing column is checkbox-like, so "0" there means no. In the rank
 * column "0" is a number that happens to be out of range, which is far more
 * likely a numbering slip than a refusal -- so it stays a selection.
 */
const WILLING_NEGATIONS = new Set([...NEGATIONS, '0']);

/**
 * A refusal written in words rather than a bare token: "no thanks", "nope",
 * "not interested". Without this, widening recognition crosses from
 * "interpret an imperfect entry" into "override an explicit refusal" — and in
 * the willing column it would do so with no warning at all.
 *
 * The no-digit guard is essential: "No. 1" is a legitimate way to write rank 1,
 * and turning a supplier's top choice into a hard exclude would be worse than
 * the bug this module exists to fix.
 */
const REFUSAL_IN_WORDS = /^(no|not|never|nope|none|decline|skip|exclude)\b/i;
const isRefusalInWords = (text: string): boolean =>
  !/\d/.test(text) && REFUSAL_IN_WORDS.test(text);

/** The marks the form actually asks for. Anything else we had to interpret. */
const CANONICAL_MARKS = new Set(['x', '✓', '✔', 'yes', 'y', '1', 'true']);

/**
 * Read the willing column. A mark that is not one the form asked for still
 * counts, but it carries a note so the operator can see it was interpreted —
 * silent recovery here is how a refused buyer would reach the schedule unseen.
 */
function parseWillingCell(raw: unknown): { marked: boolean; note?: string } {
  const text = String(raw ?? '').trim();
  if (text === '') return { marked: false };
  if (WILLING_NEGATIONS.has(text.toLowerCase()) || isRefusalInWords(text)) {
    return { marked: false };
  }
  if (CANONICAL_MARKS.has(text.toLowerCase())) return { marked: true };
  return { marked: true, note: `read "${text}" in the "also willing" column as a mark` };
}

interface RankCell {
  /** A usable rank in 1..MAX_RANK, if one could be read. */
  rank?: number;
  /**
   * The cell expressed interest, whether or not a usable rank came out of it.
   * This is what promotes a row to "also willing" instead of discarding it.
   */
  hadContent: boolean;
  /** Set when the cell needed interpreting, which also makes it count as recovered. */
  note?: string;
}

/** Read whatever a human put in the rank column. */
function parseRankCell(raw: unknown): RankCell {
  const text = String(raw ?? '').trim();
  if (text === '' || NEGATIONS.has(text.toLowerCase()) || isRefusalInWords(text)) {
    return { hadContent: false };
  }

  // A genuine decimal is ambiguous ("1.5" could mean 1, 2, or between them), and
  // reading it as 1 would invent a top preference. But "1.0" is unambiguously 1,
  // and demoting that to willing would drop a top choice to a tenth of its value.
  const asNumber = Number(text);
  if (Number.isFinite(asNumber) && !Number.isInteger(asNumber)) {
    return { hadContent: true, note: `rank "${text}" is not a whole number` };
  }

  const match = text.match(/-?\d+/);
  if (!match) return { hadContent: true, note: `rank "${text}" could not be read as a number` };

  const n = Number(match[0]);
  if (n < 1 || n > MAX_RANK) {
    // "ranked -3, beyond the top 5" reads as a broken importer and costs the
    // operator their trust in the rest of the list.
    return {
      hadContent: true,
      note:
        n > MAX_RANK
          ? `ranked ${n}, beyond the top ${MAX_RANK}`
          : `rank ${n} is not in 1-${MAX_RANK}`,
    };
  }
  // In range. Note it only if the cell held more than the bare number.
  return text === String(n)
    ? { rank: n, hadContent: true }
    : { rank: n, hadContent: true, note: `read "${text}" as rank ${n}` };
}

export function parseRankedPreferenceWorkbook(
  wb: XLSX.WorkBook,
  buyers: Buyer[],
  minSelections: number,
): ParsedRankedPreferences | null {
  const rows = sheetRows(wb);
  if (!rows) return null;

  const headerIdx = headerRowIndex(rows);
  if (headerIdx < 0) return null;

  let supplierId = '';
  let supplierName = '';
  for (const row of rows) {
    if (row && row[0] === 'Supplier:') supplierName = String(row[1] || '');
  }
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i] && rows[i][0] === '__SUPPLIER_ID__') {
      supplierId = String(rows[i][1] || '');
      break;
    }
  }

  const warnings: string[] = [];
  const preferences: ParsedRankedPreferences['preferences'] = [];
  const seenRanks = new Map<number, string>();
  let recoveredCount = 0;

  for (let i = headerIdx + 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.length === 0) continue;
    if (row[0] === '__SUPPLIER_ID__') break;

    const buyerName = row[0] != null ? String(row[0]).trim() : '';
    if (!buyerName) continue;
    const buyerOrg = row[1] != null ? String(row[1]).trim() : '';

    // Resolve the buyer: embedded id first, fuzzy name match second.
    const embeddedId = row[4] != null ? String(row[4]).trim() : '';
    let buyer: Buyer | undefined;
    if (embeddedId && embeddedId !== '__BUYER_ID__') {
      buyer = buyers.find(b => b.id === embeddedId);
    }
    if (!buyer) {
      const match = findBestBuyerMatch(buyers, buyerName, buyerOrg || undefined);
      buyer = match ? buyers.find(b => b.id === match.id) : undefined;
    }

    const cell = parseRankCell(row[2]);
    const willingCell = parseWillingCell(row[3]);
    const willingMarked = willingCell.marked;
    const rank = cell.rank;

    if (willingCell.note) {
      warnings.push(`${buyerName}: ${willingCell.note}.`);
    }

    if (cell.note) {
      // Say what happened, never "ignored": the whole failure this guards
      // against is an operator reading "ignored" as harmless when it meant
      // "this buyer can now never be scheduled".
      warnings.push(
        rank === undefined
          ? `${buyerName}: ${cell.note} — kept as "also willing".`
          : `${buyerName}: ${cell.note}.`,
      );
    }

    if (rank !== undefined) {
      const clash = seenRanks.get(rank);
      if (clash) {
        warnings.push(
          `Duplicate rank ${rank}: "${clash}" and "${buyerName}". Both kept; order between them is arbitrary.`,
        );
      } else {
        seenRanks.set(rank, buyerName);
      }
    }

    if (rank !== undefined && willingMarked) {
      warnings.push(
        `${buyerName}: marked both a rank and "also willing" — treated as ranked ${rank}.`,
      );
    }

    // Only a row with nothing in either column is a hard exclude. Content that
    // yielded no usable rank still means "will meet".
    if (rank === undefined && !cell.hadContent && !willingMarked) continue;

    if (!buyer) {
      warnings.push(`"${buyerName}" could not be matched to a buyer — this selection is ignored.`);
      continue;
    }

    // Recovered = this selection exists, or holds the rank it does, only
    // because the cell was interpreted rather than read literally.
    if (cell.note || willingCell.note) recoveredCount += 1;

    preferences.push({
      buyerId: buyer.id,
      buyerName,
      rank,
      willing: rank === undefined,
    });
  }

  const selectionCount = preferences.length;
  const belowMinimum = selectionCount < minSelections;
  if (belowMinimum) {
    warnings.push(
      `Only ${selectionCount} of ${minSelections} required selections — ` +
        `this supplier cannot reach the fairness floor and will get a thin schedule.`,
    );
  }

  return {
    supplierId,
    supplierName,
    preferences,
    availabilityRestrictions: [],
    selectionCount,
    belowMinimum,
    recoveredCount,
    warnings,
  };
}

export function rankedPreferencesToSupplierUpdate(parsed: ParsedRankedPreferences): {
  rankedPreferences: BuyerPreference[];
  preference: PreferenceType;
  preferenceList: string[];
  importRecoveredCount: number;
  importWarnings: string[];
} {
  const rankedPreferences: BuyerPreference[] = parsed.preferences
    .slice()
    .sort((a, b) => (a.rank ?? MAX_RANK + 1) - (b.rank ?? MAX_RANK + 1))
    .map(p => (p.rank === undefined ? { buyerId: p.buyerId } : { buyerId: p.buyerId, rank: p.rank }));

  return {
    rankedPreferences,
    ...deriveLegacyPreferenceFields(rankedPreferences),
    // Always present, never undefined: this both records the new import and
    // clears whatever a previous import left behind.
    importRecoveredCount: parsed.recoveredCount,
    importWarnings: parsed.warnings,
  };
}
