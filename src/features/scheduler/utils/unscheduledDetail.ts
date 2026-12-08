import type { Buyer, Meeting, Supplier, TimeSlot, UnscheduledPair } from '../types';
import { isSlotInSupplierWindow } from './scheduler';

/**
 * Why one requested meeting did not make it onto the grid.
 *
 * Deliberately only reports what can be shown from the schedule itself. A
 * confident-sounding reason the admin cannot verify is worse than 'unknown',
 * because the fix for each of these is different: a fully-booked supplier needs
 * more of its own time, a blocked buyer needs that buyer's day opened up, and
 * 'unknown' means go and look.
 */
export type UnscheduledReason =
  /** The supplier already has a meeting in every slot inside its window. */
  | 'supplier-fully-booked'
  /** The buyer is committed elsewhere in every slot the supplier has left. */
  | 'buyer-unavailable'
  /** A slot exists that both sides are free for. Shouldn't happen; say so. */
  | 'unknown';

export interface UnscheduledDetail {
  supplierId: string;
  supplierName: string;
  buyerId: string;
  buyerName: string;
  /** 'Rank 3', 'Also willing', or '' when the supplier returned no form. */
  preferenceLabel: string;
  /** Present only for a numbered choice. Used for sorting. */
  rank?: number;
  reason: UnscheduledReason;
}

export interface DescribeUnscheduledInput {
  unscheduledPairs: UnscheduledPair[];
  suppliers: Supplier[];
  buyers: Buyer[];
  meetings: Meeting[];
  /** MEETING slots only — the caller filters out breaks. */
  meetingSlots: TimeSlot[];
}

const REASON_TEXT: Record<UnscheduledReason, string> = {
  'supplier-fully-booked': 'Supplier has no free time left in their window',
  'buyer-unavailable': 'Buyer is booked in every slot this supplier is free for',
  unknown: 'No obvious cause — a free slot exists for both sides',
};

/** One-line explanation for a reason code, for display. */
export function unscheduledReasonText(reason: UnscheduledReason): string {
  return REASON_TEXT[reason];
}

/**
 * Turn the bare supplier/buyer id pairs the scheduler could not place into rows
 * an admin can act on: who wanted whom, how badly they wanted them, and what
 * stood in the way.
 *
 * Rows come out grouped by supplier in roster order, and within a supplier by
 * what they asked for — numbered choices first, lowest number first, then "also
 * willing". That ordering is the point: the first rows are the ones worth
 * chasing.
 */
export function describeUnscheduledPairs({
  unscheduledPairs,
  suppliers,
  buyers,
  meetings,
  meetingSlots,
}: DescribeUnscheduledInput): UnscheduledDetail[] {
  if (unscheduledPairs.length === 0) return [];

  const supplierById = new Map(suppliers.map(s => [s.id, s]));
  const buyerById = new Map(buyers.map(b => [b.id, b]));
  const supplierRank = new Map(suppliers.map((s, i) => [s.id, i]));

  // A cancelled meeting is not occupying anybody, so it must not count as busy
  // here — otherwise cancelling a meeting to make room would make the
  // explanation get worse rather than better.
  const live = meetings.filter(m => m.status !== 'cancelled');
  const supplierBusy = new Set(live.map(m => `${m.supplierId}|${m.timeSlotId}`));
  const buyerBusy = new Set(live.map(m => `${m.buyerId}|${m.timeSlotId}`));

  const windowCache = new Map<string, TimeSlot[]>();
  const windowFor = (supplier: Supplier | undefined): TimeSlot[] => {
    if (!supplier) return meetingSlots;
    const hit = windowCache.get(supplier.id);
    if (hit) return hit;
    const slots = meetingSlots.filter(slot => isSlotInSupplierWindow(slot, supplier));
    windowCache.set(supplier.id, slots);
    return slots;
  };

  const rows = unscheduledPairs.map((pair): UnscheduledDetail => {
    const supplier = supplierById.get(pair.supplierId);
    const buyer = buyerById.get(pair.buyerId);

    const preference = supplier?.rankedPreferences?.find(r => r.buyerId === pair.buyerId);
    const hasForm = (supplier?.rankedPreferences?.length ?? 0) > 0;

    const window = windowFor(supplier);
    const supplierFree = window.filter(
      slot => !supplierBusy.has(`${pair.supplierId}|${slot.id}`),
    );
    const bothFree = supplierFree.filter(
      slot => !buyerBusy.has(`${pair.buyerId}|${slot.id}`),
    );

    // Order matters. If the supplier has no time at all, that is the whole
    // story and naming the buyer would send the admin after the wrong thing.
    const reason: UnscheduledReason =
      supplierFree.length === 0
        ? 'supplier-fully-booked'
        : bothFree.length === 0
          ? 'buyer-unavailable'
          : 'unknown';

    return {
      supplierId: pair.supplierId,
      supplierName: supplier?.companyName ?? 'Unknown supplier',
      buyerId: pair.buyerId,
      buyerName: buyer?.name ?? 'Unknown buyer',
      // A real preference always wins: a flagged supplier that also returned a
      // form made genuine requests, and flattening those into 'Gap fill' would
      // hide the one row worth chasing.
      preferenceLabel: preference
        ? preference.rank != null
          ? `Rank ${preference.rank}`
          : 'Also willing'
        : hasForm
          ? 'Not on their form'
          : supplier?.allowGapFill === true
            ? 'Gap fill'
            : '',
      ...(preference?.rank != null ? { rank: preference.rank } : {}),
      reason,
    };
  });

  // Order by what is worth chasing, not by roster position. A supplier who
  // lost a numbered choice is a problem; one who lost an "also willing" is
  // barely news, and sorting by roster buries the first kind under the second.
  //
  // Severity is per SUPPLIER, not per row, so a supplier's rows stay together:
  // its worst miss decides where the whole block sits. Roster position is only
  // the tie-break, which keeps the order stable for equally-affected suppliers.
  const WILLING = Number.MAX_SAFE_INTEGER;
  const UNKNOWN_SUPPLIER = suppliers.length;
  const worstRankFor = new Map<string, number>();
  for (const row of rows) {
    const current = worstRankFor.get(row.supplierId) ?? WILLING;
    worstRankFor.set(row.supplierId, Math.min(current, row.rank ?? WILLING));
  }

  return rows.sort(
    (a, b) =>
      (worstRankFor.get(a.supplierId) ?? WILLING) -
        (worstRankFor.get(b.supplierId) ?? WILLING) ||
      (supplierRank.get(a.supplierId) ?? UNKNOWN_SUPPLIER) -
        (supplierRank.get(b.supplierId) ?? UNKNOWN_SUPPLIER) ||
      a.supplierName.localeCompare(b.supplierName) ||
      (a.rank ?? WILLING) - (b.rank ?? WILLING) ||
      a.buyerName.localeCompare(b.buyerName),
  );
}
