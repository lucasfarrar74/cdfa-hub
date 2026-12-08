import type { Supplier, Buyer, MatchTier } from '../types';
import { MAX_RANK, WILLING_VALUE, preferenceValue } from './rankedPreferences';

export interface SelectedPair {
  supplierId: string;
  buyerId: string;
  value: number;
  tier: MatchTier;
}

/**
 * Which of three populations a supplier belongs to. Consumers MUST group by
 * this before rendering advice: the remedy for a 'responder' who is short
 * (collect more selections) is not the remedy for 'unscheduled' (collect a
 * form, or flag them for gap-fill).
 */
export type SupplierPopulation = 'responder' | 'gap-fill' | 'unscheduled';

export interface SupplierDiagnostic {
  supplierId: string;
  selectedCount: number;
  eligibleCount: number;
  belowFloor: boolean;
  /** How many of selectedCount came from Phase C. 0 unless population is 'gap-fill'. */
  fillCount: number;
  /**
   * 'responder'   -- has at least one eligible preference pair, not flagged.
   * 'gap-fill'    -- allowGapFill === true (whether or not they also returned a form).
   * 'unscheduled' -- no eligible pair and not flagged: GETS ZERO MEETINGS.
   */
  population: SupplierPopulation;
}

export interface SelectionDiagnostics {
  totalSelected: number;
  perSupplier: SupplierDiagnostic[];
  /** Per rank 1..MAX_RANK: how many such requests existed and how many were met. */
  rankHonored: Record<number, { honored: number; requested: number }>;
  /** Count of tier === 'fill' pairs in `selected`. */
  totalFill: number;
  /** Population sizes, so no consumer has to divide by suppliers.length again. */
  populationCounts: Record<SupplierPopulation, number>;
}

export interface SelectMeetingPairsInput {
  suppliers: Supplier[];
  buyers: Buyer[];
  /** Number of MEETING slots (breaks excluded). Caps both suppliers and buyers. */
  slotCount: number;
  /** Minimum meetings per supplier to aim for before spending on rank value. */
  floor: number;
  /**
   * How many slots each supplier can actually attend, when they have an
   * availability window. A supplier available for 8 of 16 slots must not be
   * given 9 meetings: the extra could never be placed inside their window, so
   * it would surface as an unplaced pair instead of going to someone who could
   * use it. Suppliers absent from the map are capped at `slotCount` as before.
   */
  allowedSlotsBySupplier?: Map<string, number>;
}

export interface SelectMeetingPairsResult {
  selected: SelectedPair[];
  diagnostics: SelectionDiagnostics;
}

interface Candidate {
  supplierId: string;
  buyerId: string;
  value: number;
  tier: MatchTier;
  rank?: number;
}

/**
 * Gap-fill pairs carry 0 as a formality. Nothing reads `value` for provenance --
 * use `tier === 'fill'`. In particular this is deliberately NOT appended to the
 * `tiers` array in Phase B: preferenceValue(6) is also 0, so an unvalidated
 * rank-6 import (see the rankHonored guard) would be indistinguishable from it.
 */
const FILL_VALUE = 0;

/** Precedence matters: 'gap-fill' wins over 'responder'. A flagged responder's
 *  count is inflated by fill, so grouping them with responders would corrupt
 *  the responder statistics. Callers needing to tell a flagged responder from a
 *  flagged non-returner use `eligibleCount > 0`. */
const populationOf = (supplier: Supplier, eligibleCount: number): SupplierPopulation =>
  supplier.allowGapFill === true ? 'gap-fill' : eligibleCount > 0 ? 'responder' : 'unscheduled';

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
  allowedSlotsBySupplier,
}: SelectMeetingPairsInput): SelectMeetingPairsResult {
  const buyerIds = new Set(buyers.map(b => b.id));
  const effectiveFloor = Math.min(floor, slotCount);

  /** A supplier can hold at most as many meetings as it has attendable slots. */
  const capFor = (supplierId: string): number =>
    Math.min(slotCount, allowedSlotsBySupplier?.get(supplierId) ?? slotCount);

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
    (supplierLoad.get(c.supplierId) ?? 0) < capFor(c.supplierId) &&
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
  // Tightest availability window first, then fewest eligible buyers. A
  // supplier who can attend 8 slots and wants 8 meetings has no slack at all,
  // and must be served before one who wants 8 but can attend 12 -- otherwise
  // the flexible suppliers consume the contested slots and the constrained one
  // is left with meetings it physically cannot attend. Where nobody has a
  // window every cap is slotCount, this key ties, and the order is unchanged.
  const order = [...suppliers].sort((a, b) => {
    const capDiff = capFor(a.id) - capFor(b.id);
    if (capDiff !== 0) return capDiff;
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
          // Same reasoning as Phase A's order: the supplier with the least room
          // to manoeuvre is topped up first, because buyer capacity runs out
          // and whoever is served last simply does not get the meeting.
          capFor(x.supplierId) - capFor(y.supplierId) ||
          (supplierLoad.get(x.supplierId) ?? 0) - (supplierLoad.get(y.supplierId) ?? 0) ||
          (buyerLoad.get(x.buyerId) ?? 0) - (buyerLoad.get(y.buyerId) ?? 0) ||
          x.supplierId.localeCompare(y.supplierId) ||
          x.buyerId.localeCompare(y.buyerId),
      );
      take(available[0]);
    }
  }

  // --- Phase C: gap-fill for admin-flagged suppliers. ---
  // Strictly additive, and it must stay that way. Phases A and B each loop
  // until no candidate satisfies canTake, and canTake is monotonically
  // non-increasing (`taken` and both load maps only ever grow), so an
  // exhausted tier can never become available again. By the time this runs NO
  // preference candidate can legally be taken, so Phase C cannot cost a ranked
  // or willing meeting -- it only consumes capacity no preference pair could use.
  //
  // `canTake`/`take` are reused deliberately: they already guarantee
  // no-duplicate-pairs and both slotCount caps, which are exactly the two
  // preconditions that keep assignPairsToSlots from throwing.
  const fillSuppliers = suppliers.filter(s => s.allowGapFill === true);
  if (fillSuppliers.length > 0) {
    // Built from the suppliers/buyers ARRAYS, never from a Set/Map of ids, so
    // the result stays independent of key-iteration order.
    const fillCandidates: Candidate[] = fillSuppliers.flatMap(s =>
      buyers.map(b => ({
        supplierId: s.id,
        buyerId: b.id,
        value: FILL_VALUE,
        tier: 'fill' as const,
      })),
    );

    for (;;) {
      const available = fillCandidates.filter(canTake);
      if (available.length === 0) break;

      // Most-constrained supplier first, mirroring Phase A. A flagged supplier
      // whose remaining options are nearly exhausted (its own pairs already
      // taken, or the buyers it could still use are full) must be served
      // before one with many options, or its last option is eaten and the
      // meeting is lost outright. Recomputed each pass because the option
      // counts shrink as buyers fill. Where every flagged supplier has the
      // same number of options -- the pure non-returner case -- this key ties
      // and the comparator degenerates to least-loaded-first.
      const optionCount = new Map<string, number>();
      for (const c of available) {
        optionCount.set(c.supplierId, (optionCount.get(c.supplierId) ?? 0) + 1);
      }

      available.sort(
        (x, y) =>
          (optionCount.get(x.supplierId) ?? 0) - (optionCount.get(y.supplierId) ?? 0) ||
          (supplierLoad.get(x.supplierId) ?? 0) - (supplierLoad.get(y.supplierId) ?? 0) ||
          (buyerLoad.get(x.buyerId) ?? 0) - (buyerLoad.get(y.buyerId) ?? 0) ||
          x.supplierId.localeCompare(y.supplierId) ||
          x.buyerId.localeCompare(y.buyerId),
      );
      take(available[0]);
    }
  }

  // --- Diagnostics ---
  const fillBySupplier = new Map<string, number>();
  for (const p of selected) {
    if (p.tier === 'fill') {
      fillBySupplier.set(p.supplierId, (fillBySupplier.get(p.supplierId) ?? 0) + 1);
    }
  }

  // Initialised explicitly: accumulating into an empty Record leaves an absent
  // population as `undefined`, which renders as "undefined of 18".
  const populationCounts: Record<SupplierPopulation, number> = {
    responder: 0,
    'gap-fill': 0,
    unscheduled: 0,
  };

  const perSupplier: SupplierDiagnostic[] = suppliers.map(s => {
    const count = supplierLoad.get(s.id) ?? 0;
    const eligibleCount = bySupplier.get(s.id)?.length ?? 0;
    const population = populationOf(s, eligibleCount);
    populationCounts[population] += 1;
    return {
      supplierId: s.id,
      selectedCount: count,
      eligibleCount,
      belowFloor: count < effectiveFloor,
      fillCount: fillBySupplier.get(s.id) ?? 0,
      population,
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
    diagnostics: {
      totalSelected: selected.length,
      perSupplier,
      rankHonored,
      totalFill: selected.filter(p => p.tier === 'fill').length,
      populationCounts,
    },
  };
}
