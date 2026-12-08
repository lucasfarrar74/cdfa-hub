import type { Meeting, Supplier, TimeSlot } from '../types';
import type { SelectedPair } from './selectMeetingPairs';
import { generateId } from './timeUtils';
import { isSlotInSupplierWindow } from './scheduler';

export interface AssignWithinWindowsInput {
  selected: SelectedPair[];
  /** MEETING slots only — break slots must be filtered out by the caller. */
  meetingSlots: TimeSlot[];
  suppliers: Supplier[];
}

export interface AssignWithinWindowsResult {
  meetings: Meeting[];
  /** Pairs that had no legal slot left. Reported, never dropped silently. */
  unplaced: SelectedPair[];
}

/**
 * Lay a selected meeting set out across slots while respecting each supplier's
 * availability window.
 *
 * Why this exists alongside assignPairsToSlots: that one uses Koenig's theorem
 * and is guaranteed to place everything in the minimum number of slots, but it
 * assumes every participant can use every slot. With per-supplier windows the
 * problem becomes list edge colouring, which has no comparable guarantee — so
 * this placer trades completeness for correctness and is honest about the
 * difference: it reports `unplaced` rather than pretending.
 *
 * What it does NOT trade away is safety. A pair is only ever placed in a slot
 * where the supplier and the buyer are both free and the slot is inside the
 * supplier's window, so double-booking and out-of-window meetings are
 * impossible by construction, not by repair. Both are asserted before return.
 *
 * Ordering: most-constrained pair first — fewest legal slots remaining, then
 * fewest for that supplier overall. This is what protects a supplier with a
 * hard stop. A supplier available 09:00-11:00 who needs all 8 of those slots
 * must be served before suppliers who could use any of 12; serve the flexible
 * ones first and the constrained one is stranded with meetings it cannot
 * attend. Recomputed each round because legal sets shrink as slots fill.
 */
export function assignPairsWithinWindows({
  selected,
  meetingSlots,
  suppliers,
}: AssignWithinWindowsInput): AssignWithinWindowsResult {
  if (selected.length === 0) return { meetings: [], unplaced: [] };

  const supplierById = new Map(suppliers.map(s => [s.id, s]));

  // Legal slots per supplier, in chronological order as given. Built from the
  // arrays rather than any map iteration so the result is order-independent.
  const windowOf = new Map<string, TimeSlot[]>();
  for (const s of suppliers) {
    windowOf.set(s.id, meetingSlots.filter(slot => isSlotInSupplierWindow(slot, s)));
  }

  const supplierBusy = new Set<string>(); // `${supplierId}|${slotId}`
  const buyerBusy = new Set<string>(); // `${buyerId}|${slotId}`
  const slotLoad = new Map<string, number>(meetingSlots.map(sl => [sl.id, 0]));
  const meetings: Meeting[] = [];

  const legalSlotsFor = (p: SelectedPair): TimeSlot[] => {
    const s = supplierById.get(p.supplierId);
    // An unknown supplier gets every slot rather than none: dropping the pair
    // would be the silent loss this module exists to avoid.
    const windowSlots = s ? windowOf.get(s.id) ?? meetingSlots : meetingSlots;
    return windowSlots.filter(
      slot =>
        !supplierBusy.has(`${p.supplierId}|${slot.id}`) &&
        !buyerBusy.has(`${p.buyerId}|${slot.id}`),
    );
  };

  const remaining = [...selected];
  const unplaced: SelectedPair[] = [];

  while (remaining.length > 0) {
    // Score every remaining pair, then take the most constrained.
    let bestIndex = -1;
    let bestSlots: TimeSlot[] = [];
    let bestKey: [number, number, number, string, string] | null = null;

    for (let i = 0; i < remaining.length; i++) {
      const p = remaining[i];
      const legal = legalSlotsFor(p);
      const windowSize = (windowOf.get(p.supplierId) ?? meetingSlots).length;
      const key: [number, number, number, string, string] = [
        legal.length === 0 ? -1 : legal.length, // zero-option pairs handled first
        windowSize,
        // Higher preference value first. Feasibility still comes first -- a
        // pair with one legal slot left must go before anything, or it is lost
        // -- but once two pairs are equally constrained, the supplier's rank 1
        // should outrank somebody's "also willing". Without this key placement
        // was rank-blind, and when the contested buyers saturated it dropped
        // three suppliers' top choices as readily as a filler.
        -p.value,
        p.supplierId,
        p.buyerId,
      ];
      let better = bestKey === null;
      if (bestKey !== null) {
        for (let k = 0; k < key.length; k++) {
          if (key[k] === bestKey[k]) continue;
          better = key[k] < bestKey[k];
          break;
        }
      }
      if (better) {
        bestKey = key;
        bestIndex = i;
        bestSlots = legal;
      }
    }

    const chosen = remaining.splice(bestIndex, 1)[0];

    if (bestSlots.length === 0) {
      // Genuinely infeasible, not a greedy artefact. A displacement repair
      // (move the meeting blocking this buyer, then take its slot) was tried
      // against the real roster and recovered ZERO pairs: once a popular buyer
      // is booked in every slot it can use, no reordering helps. The repair was
      // removed rather than kept as dead complexity in safety-critical code.
      unplaced.push(chosen);
      continue;
    }

    // Least-loaded legal slot, earliest as the tie-break.
    //
    // Taking the earliest legal slot instead looks tidier but front-loads the
    // day: on the real roster it filled the first slots to 15 and starved the
    // last ones, leaving pairs with no slot where both participants were free.
    // Spreading the load is what lets the final pairs fit. The earliest
    // tie-break still matters -- when a constrained supplier is served first
    // every slot is empty, and it should take the slots only it can use.
    let slot = bestSlots[0];
    for (const candidate of bestSlots) {
      if ((slotLoad.get(candidate.id) ?? 0) < (slotLoad.get(slot.id) ?? 0)) slot = candidate;
    }
    supplierBusy.add(`${chosen.supplierId}|${slot.id}`);
    buyerBusy.add(`${chosen.buyerId}|${slot.id}`);
    slotLoad.set(slot.id, (slotLoad.get(slot.id) ?? 0) + 1);
    meetings.push({
      id: generateId(),
      supplierId: chosen.supplierId,
      buyerId: chosen.buyerId,
      timeSlotId: slot.id,
      status: 'scheduled',
      matchTier: chosen.tier,
    });
  }

  // Assert the two properties this module promises. A violation is a bug, and
  // a bug here puts two buyers at one table or a supplier at a meeting they
  // told us they cannot attend — both worth failing loudly for.
  const seenSupplier = new Set<string>();
  const seenBuyer = new Set<string>();
  for (const m of meetings) {
    const sKey = `${m.supplierId}|${m.timeSlotId}`;
    const bKey = `${m.buyerId}|${m.timeSlotId}`;
    if (seenSupplier.has(sKey) || seenBuyer.has(bKey)) {
      throw new Error(`assignPairsWithinWindows: double-booking at slot ${m.timeSlotId}`);
    }
    seenSupplier.add(sKey);
    seenBuyer.add(bKey);

    const s = supplierById.get(m.supplierId);
    const slot = meetingSlots.find(x => x.id === m.timeSlotId);
    if (s && slot && !isSlotInSupplierWindow(slot, s)) {
      throw new Error(
        `assignPairsWithinWindows: ${m.supplierId} placed outside its availability window`,
      );
    }
  }

  return { meetings, unplaced };
}
