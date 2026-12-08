import type { Supplier, Buyer } from '../types';
import { selectMeetingPairs } from './selectMeetingPairs';

export interface CapacityScenario {
  slotCount: number;
  /** slotCount x min(#suppliers, #buyers) — the hard ceiling for this shape. */
  theoreticalCeiling: number;
  totalMeetings: number;
  minPerSupplier: number;
  meanPerSupplier: number;
  maxPerSupplier: number;
  suppliersBelowFloor: number;
  rank1Honored: number;
  rank1Requested: number;
  rank2Honored: number;
  rank2Requested: number;

  // --- Gap-fill additions. Add-only: every field above is unchanged, so the
  // existing assertions on this shape keep passing. ---
  /** Phase C (gap-fill) meetings in this scenario. */
  fillMeetings: number;
  /** Suppliers with at least one eligible preference pair and no gap-fill flag. */
  responderCount: number;
  /** Suppliers flagged allowGapFill. */
  gapFillCount: number;
  /** No eligible pair and no flag: these suppliers get ZERO meetings. */
  unscheduledSupplierCount: number;
  /** Mean over responders + gap-fill only, excluding the structurally unschedulable. */
  meanPerSchedulableSupplier: number;
  /** Unused (buyer, slot) cells across the event. */
  buyerIdleSlots: number;
}

export interface CapacityReport {
  floor: number;
  scenarios: CapacityScenario[];
}

export interface BuildCapacityReportInput {
  suppliers: Supplier[];
  buyers: Buyer[];
  /** Slot counts to compare, e.g. [12, 11] for "no break" vs "one break". */
  slotCounts: number[];
  floor: number;
}

/**
 * Compare what the schedule looks like at different slot counts, so the cost
 * of adding a break is a number to read rather than a guess.
 */
export function buildCapacityReport({
  suppliers,
  buyers,
  slotCounts,
  floor,
}: BuildCapacityReportInput): CapacityReport {
  const scenarios = slotCounts.map((slotCount): CapacityScenario => {
    const { selected, diagnostics } = selectMeetingPairs({
      suppliers,
      buyers,
      slotCount,
      floor,
    });

    const counts = diagnostics.perSupplier.map(d => d.selectedCount);
    const total = selected.length;
    // Excludes 'unscheduled' suppliers, who can never receive a meeting and
    // would otherwise drag the per-supplier mean down for no actionable reason.
    const schedulable =
      diagnostics.populationCounts.responder + diagnostics.populationCounts['gap-fill'];

    return {
      slotCount,
      theoreticalCeiling: slotCount * Math.min(suppliers.length, buyers.length),
      totalMeetings: total,
      minPerSupplier: counts.length > 0 ? Math.min(...counts) : 0,
      meanPerSupplier: counts.length > 0 ? total / counts.length : 0,
      maxPerSupplier: counts.length > 0 ? Math.max(...counts) : 0,
      suppliersBelowFloor: diagnostics.perSupplier.filter(d => d.belowFloor).length,
      rank1Honored: diagnostics.rankHonored[1]?.honored ?? 0,
      rank1Requested: diagnostics.rankHonored[1]?.requested ?? 0,
      rank2Honored: diagnostics.rankHonored[2]?.honored ?? 0,
      rank2Requested: diagnostics.rankHonored[2]?.requested ?? 0,

      fillMeetings: diagnostics.totalFill,
      responderCount: diagnostics.populationCounts.responder,
      gapFillCount: diagnostics.populationCounts['gap-fill'],
      unscheduledSupplierCount: diagnostics.populationCounts.unscheduled,
      meanPerSchedulableSupplier: schedulable > 0 ? total / schedulable : 0,
      buyerIdleSlots: slotCount * buyers.length - total,
    };
  });

  return { floor, scenarios };
}
