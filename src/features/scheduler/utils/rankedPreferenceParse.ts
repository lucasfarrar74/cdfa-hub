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

const isMarked = (val: unknown): boolean => {
  const v = String(val ?? '').trim().toUpperCase();
  return v === 'X' || v === 'YES' || v === 'Y' || v === '1' || v === 'TRUE' || v === '✓';
};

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

    const rawRank = String(row[2] ?? '').trim();
    const willingMarked = isMarked(row[3]);

    let rank: number | undefined;
    if (rawRank !== '') {
      const n = Number(rawRank);
      if (!Number.isFinite(n)) {
        warnings.push(`${buyerName}: rank "${rawRank}" is not a number — ignored.`);
      } else if (!Number.isInteger(n) || n < 1 || n > MAX_RANK) {
        warnings.push(`${buyerName}: rank ${rawRank} is outside 1-${MAX_RANK} — ignored.`);
      } else {
        const clash = seenRanks.get(n);
        if (clash) {
          warnings.push(
            `Duplicate rank ${n}: "${clash}" and "${buyerName}". Both kept; order between them is arbitrary.`,
          );
        } else {
          seenRanks.set(n, buyerName);
        }
        rank = n;
      }
    }

    if (rank !== undefined && willingMarked) {
      warnings.push(
        `${buyerName}: marked both a rank and "also willing" — treated as ranked ${rank}.`,
      );
    }

    // Unmarked rows are a hard exclude: omitted entirely.
    if (rank === undefined && !willingMarked) continue;

    if (!buyer) {
      warnings.push(`"${buyerName}" could not be matched to a buyer — this selection is ignored.`);
      continue;
    }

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
    warnings,
  };
}

export function rankedPreferencesToSupplierUpdate(parsed: ParsedRankedPreferences): {
  rankedPreferences: BuyerPreference[];
  preference: PreferenceType;
  preferenceList: string[];
} {
  const rankedPreferences: BuyerPreference[] = parsed.preferences
    .slice()
    .sort((a, b) => (a.rank ?? MAX_RANK + 1) - (b.rank ?? MAX_RANK + 1))
    .map(p => (p.rank === undefined ? { buyerId: p.buyerId } : { buyerId: p.buyerId, rank: p.rank }));

  return {
    rankedPreferences,
    ...deriveLegacyPreferenceFields(rankedPreferences),
  };
}
