import type { Supplier, BuyerPreference, PreferenceType } from '../types';

/** Highest rank number a supplier may assign (1 = best, MAX_RANK = worst ranked). */
export const MAX_RANK = 5;

/** Score for a selected-but-unranked ("also willing") buyer. */
export const WILLING_VALUE = 0.5;

/** Minimum meetings per supplier the ranked strategy aims for. */
export const DEFAULT_FAIRNESS_FLOOR = 6;

/**
 * Score a preference. Rank r scores 6 - r, so rank 1 = 5 and rank 5 = 1.
 * An unranked ("also willing") preference scores WILLING_VALUE, which is
 * strictly below every ranked value.
 */
export function preferenceValue(rank?: number): number {
  if (rank == null) return WILLING_VALUE;
  return MAX_RANK + 1 - rank;
}

/**
 * Project ranked preferences onto the legacy preference fields.
 *
 * Always 'include', which is deliberate: hard-exclude semantics then fall out
 * of the already-tested `include` branch of canSupplierMeetBuyer() and friends,
 * so no existing consumer needs to change.
 */
export function deriveLegacyPreferenceFields(prefs: BuyerPreference[]): {
  preference: PreferenceType;
  preferenceList: string[];
} {
  return {
    preference: 'include',
    preferenceList: prefs.map(p => p.buyerId),
  };
}

export function hasRankedPreferences(supplier: Supplier): boolean {
  return !!supplier.rankedPreferences && supplier.rankedPreferences.length > 0;
}

/**
 * Event-specific guidance text numbers for the ranked form. Computed rather
 * than hardcoded so the form stays accurate for any event shape.
 */
export interface RankedFormGuidance {
  expectedMin: number;
  expectedMax: number;
  minSelections: number;
  /** How many buyers the form actually asks to be ranked: min(MAX_RANK, buyerCount). */
  rankDepth: number;
}

export function rankedFormGuidance(
  supplierCount: number,
  buyerCount: number,
  slotCount: number,
): RankedFormGuidance {
  const rankDepth = Math.min(MAX_RANK, buyerCount);
  const capacity = slotCount * Math.min(supplierCount, buyerCount);
  const rawPerSupplier = supplierCount > 0 ? capacity / supplierCount : 0;
  // A supplier cannot meet more buyers than exist, so clamp before deriving
  // the expected range — otherwise expectedMin can exceed expectedMax.
  const perSupplier = Math.min(rawPerSupplier, buyerCount);
  const expectedMax = Math.min(buyerCount, Math.ceil(perSupplier));
  const expectedMin = Math.min(expectedMax, Math.max(1, Math.floor(perSupplier * 0.85)));
  return {
    expectedMin,
    expectedMax,
    minSelections: Math.min(buyerCount, rankDepth + 3),
    rankDepth,
  };
}
