import type { Supplier, Buyer } from '../types';
import { MAX_RANK, WILLING_VALUE, preferenceValue } from './rankedPreferences';

export interface SelectedPair {
  supplierId: string;
  buyerId: string;
  value: number;
  tier: 'ranked' | 'willing';
}

export interface SupplierDiagnostic {
  supplierId: string;
  selectedCount: number;
  eligibleCount: number;
  belowFloor: boolean;
}

export interface SelectionDiagnostics {
  totalSelected: number;
  perSupplier: SupplierDiagnostic[];
  /** Per rank 1..MAX_RANK: how many such requests existed and how many were met. */
  rankHonored: Record<number, { honored: number; requested: number }>;
}

export interface SelectMeetingPairsInput {
  suppliers: Supplier[];
  buyers: Buyer[];
  /** Number of MEETING slots (breaks excluded). Caps both suppliers and buyers. */
  slotCount: number;
  /** Minimum meetings per supplier to aim for before spending on rank value. */
  floor: number;
}

export interface SelectMeetingPairsResult {
  selected: SelectedPair[];
  diagnostics: SelectionDiagnostics;
}

interface Candidate {
  supplierId: string;
  buyerId: string;
  value: number;
  tier: 'ranked' | 'willing';
  rank?: number;
}

const pairKey = (supplierId: string, buyerId: string) => `${supplierId}|${buyerId}`;

/**
 * Choose which (supplier, buyer) meetings happen.
 *
 * Phase A fills the fairness floor, taking the most-constrained suppliers
 * first so a sparse form is not starved by suppliers with many options.
 * Phase B spends the remaining capacity strictly by preference value.
 *
 * Both suppliers and buyers are capped at `slotCount`. That cap is what makes
 * Stage 2 (assignPairsToSlots) unable to fail — see Koenig's theorem.
 */
export function selectMeetingPairs({
  suppliers,
  buyers,
  slotCount,
  floor,
}: SelectMeetingPairsInput): SelectMeetingPairsResult {
  const buyerIds = new Set(buyers.map(b => b.id));
  const effectiveFloor = Math.min(floor, slotCount);

  // --- Eligible candidates. Anything not on the form is never eligible. ---
  const bySupplier = new Map<string, Candidate[]>();
  for (const s of suppliers) {
    const list: Candidate[] = [];
    const seen = new Set<string>();
    for (const p of s.rankedPreferences ?? []) {
      if (!buyerIds.has(p.buyerId) || seen.has(p.buyerId)) continue;
      seen.add(p.buyerId);
      list.push({
        supplierId: s.id,
        buyerId: p.buyerId,
        value: preferenceValue(p.rank),
        tier: p.rank == null ? 'willing' : 'ranked',
        rank: p.rank,
      });
    }
    bySupplier.set(s.id, list);
  }

  const supplierLoad = new Map<string, number>(suppliers.map(s => [s.id, 0]));
  const buyerLoad = new Map<string, number>(buyers.map(b => [b.id, 0]));
  const taken = new Set<string>();
  const selected: SelectedPair[] = [];

  const canTake = (c: Candidate): boolean =>
    !taken.has(pairKey(c.supplierId, c.buyerId)) &&
    (supplierLoad.get(c.supplierId) ?? 0) < slotCount &&
    (buyerLoad.get(c.buyerId) ?? 0) < slotCount;

  const take = (c: Candidate): void => {
    taken.add(pairKey(c.supplierId, c.buyerId));
    supplierLoad.set(c.supplierId, (supplierLoad.get(c.supplierId) ?? 0) + 1);
    buyerLoad.set(c.buyerId, (buyerLoad.get(c.buyerId) ?? 0) + 1);
    selected.push({
      supplierId: c.supplierId,
      buyerId: c.buyerId,
      value: c.value,
      tier: c.tier,
    });
  };

  // --- Phase A: the fairness floor, most-constrained supplier first. ---
  const order = [...suppliers].sort((a, b) => {
    const diff = (bySupplier.get(a.id)?.length ?? 0) - (bySupplier.get(b.id)?.length ?? 0);
    return diff !== 0 ? diff : a.id.localeCompare(b.id);
  });

  for (let pass = 0; pass < effectiveFloor; pass++) {
    for (const s of order) {
      if ((supplierLoad.get(s.id) ?? 0) >= effectiveFloor) continue;
      const options = (bySupplier.get(s.id) ?? []).filter(canTake);
      if (options.length === 0) continue;
      options.sort(
        (x, y) =>
          y.value - x.value ||
          (buyerLoad.get(x.buyerId) ?? 0) - (buyerLoad.get(y.buyerId) ?? 0) ||
          x.buyerId.localeCompare(y.buyerId),
      );
      take(options[0]);
    }
  }

  // --- Phase B: spend what's left, highest value first. ---
  // Derived from preferenceValue (rank 1 highest value down to MAX_RANK),
  // not hardcoded, so a future change to the scoring formula can't silently
  // empty every tier pool here.
  const tiers = [
    ...Array.from({ length: MAX_RANK }, (_, i) => preferenceValue(i + 1)),
    WILLING_VALUE,
  ];
  const allCandidates = suppliers.flatMap(s => bySupplier.get(s.id) ?? []);

  for (const tierValue of tiers) {
    const tierPool = allCandidates.filter(c => c.value === tierValue);
    for (;;) {
      const available = tierPool.filter(canTake);
      if (available.length === 0) break;
      available.sort(
        (x, y) =>
          (supplierLoad.get(x.supplierId) ?? 0) - (supplierLoad.get(y.supplierId) ?? 0) ||
          (buyerLoad.get(x.buyerId) ?? 0) - (buyerLoad.get(y.buyerId) ?? 0) ||
          x.supplierId.localeCompare(y.supplierId) ||
          x.buyerId.localeCompare(y.buyerId),
      );
      take(available[0]);
    }
  }

  // --- Diagnostics ---
  const perSupplier: SupplierDiagnostic[] = suppliers.map(s => {
    const count = supplierLoad.get(s.id) ?? 0;
    return {
      supplierId: s.id,
      selectedCount: count,
      eligibleCount: bySupplier.get(s.id)?.length ?? 0,
      belowFloor: count < effectiveFloor,
    };
  });

  const rankHonored: Record<number, { honored: number; requested: number }> = {};
  for (let r = 1; r <= MAX_RANK; r++) rankHonored[r] = { honored: 0, requested: 0 };
  for (const c of allCandidates) {
    // Guard against out-of-range ranks (e.g. rank: 0 or rank: 7) that can
    // reach here from a restored/imported project whose data was never
    // validated against MAX_RANK. Without this guard, rankHonored[c.rank]
    // is undefined and the next line throws during schedule generation.
    if (c.rank == null || !rankHonored[c.rank]) continue;
    rankHonored[c.rank].requested += 1;
    if (taken.has(pairKey(c.supplierId, c.buyerId))) rankHonored[c.rank].honored += 1;
  }

  return {
    selected,
    diagnostics: { totalSelected: selected.length, perSupplier, rankHonored },
  };
}
