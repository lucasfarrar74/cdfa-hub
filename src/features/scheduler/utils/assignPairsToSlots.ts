import type { Meeting, TimeSlot } from '../types';
import type { SelectedPair } from './selectMeetingPairs';
import { generateId } from './timeUtils';

export interface AssignPairsInput {
  selected: SelectedPair[];
  /** MEETING slots only — break slots must be filtered out by the caller. */
  meetingSlots: TimeSlot[];
}

export interface AssignPairsResult {
  meetings: Meeting[];
  /** Always empty in correct operation. Non-empty is a bug signal, not normal. */
  unplaced: SelectedPair[];
}

/**
 * Find a perfect matching over the support of a square multiplicity matrix,
 * using Kuhn's augmenting-path algorithm. Returns row -> column, or null.
 */
function perfectMatching(mult: number[][], n: number): number[] | null {
  const matchRow = new Array<number>(n).fill(-1);
  const matchCol = new Array<number>(n).fill(-1);

  const augment = (u: number, seen: boolean[]): boolean => {
    for (let v = 0; v < n; v++) {
      if (mult[u][v] <= 0 || seen[v]) continue;
      seen[v] = true;
      if (matchCol[v] === -1 || augment(matchCol[v], seen)) {
        matchRow[u] = v;
        matchCol[v] = u;
        return true;
      }
    }
    return false;
  };

  for (let u = 0; u < n; u++) {
    if (!augment(u, new Array<boolean>(n).fill(false))) return null;
  }
  return matchRow;
}

/**
 * Lay a selected meeting set out across time slots so that no supplier and no
 * buyer holds two meetings in the same slot.
 *
 * DO NOT "simplify" this into "fill each slot with the largest possible batch
 * of simultaneous meetings." That is wrong, and it fails silently. A *maximum*
 * batch can skip the very participant who is busiest, leaving their full degree
 * in the remainder and forcing an extra slot. Verified counterexample:
 *
 *   s1-b1, s2-b1, s1-b2, s2-b3   (max degree 2, and 2 slots do suffice)
 *
 * The maximum batch {s1-b2, s2-b3} omits b1 entirely, leaving s1-b1 and s2-b1,
 * which both need b1 and so need two further slots. Total 3 instead of 2.
 *
 * Instead this uses the constructive proof of Koenig's edge-colouring theorem:
 * pad the bipartite graph to be Delta-regular, then repeatedly extract perfect
 * matchings. A regular bipartite graph always has one, so this cannot fail, and
 * it uses exactly Delta slots.
 */
export function assignPairsToSlots({
  selected,
  meetingSlots,
}: AssignPairsInput): AssignPairsResult {
  if (selected.length === 0) return { meetings: [], unplaced: [] };

  const supplierIds = [...new Set(selected.map(p => p.supplierId))];
  const buyerIds = [...new Set(selected.map(p => p.buyerId))];

  const supplierDegree = new Map<string, number>();
  const buyerDegree = new Map<string, number>();
  for (const p of selected) {
    supplierDegree.set(p.supplierId, (supplierDegree.get(p.supplierId) ?? 0) + 1);
    buyerDegree.set(p.buyerId, (buyerDegree.get(p.buyerId) ?? 0) + 1);
  }

  const delta = Math.max(...supplierDegree.values(), ...buyerDegree.values());
  if (delta > meetingSlots.length) {
    throw new Error(
      `assignPairsToSlots: a participant needs ${delta} meetings, which exceeds ` +
        `${meetingSlots.length} meeting slots. Stage 1 must cap at the slot count.`,
    );
  }

  const n = Math.max(supplierIds.length, buyerIds.length);
  const rowOf = new Map(supplierIds.map((id, i) => [id, i]));
  const colOf = new Map(buyerIds.map((id, i) => [id, i]));

  // mult[u][v] counts edges; realPair[u][v] holds the one real pair, if any.
  const mult: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const realPair: (SelectedPair | null)[][] = Array.from({ length: n }, () =>
    new Array<SelectedPair | null>(n).fill(null),
  );
  for (const p of selected) {
    const u = rowOf.get(p.supplierId)!;
    const v = colOf.get(p.buyerId)!;
    mult[u][v] += 1;
    realPair[u][v] = p;
  }

  // Pad with dummy edges until every row and column sums to exactly delta.
  const rowSum = (u: number) => mult[u].reduce((a, b) => a + b, 0);
  const colSums = new Array<number>(n).fill(0);
  for (let v = 0; v < n; v++) {
    for (let u = 0; u < n; u++) colSums[v] += mult[u][v];
  }
  for (let u = 0; u < n; u++) {
    let deficit = delta - rowSum(u);
    for (let v = 0; v < n && deficit > 0; v++) {
      const room = Math.min(deficit, delta - colSums[v]);
      if (room <= 0) continue;
      mult[u][v] += room;
      colSums[v] += room;
      deficit -= room;
    }
    if (deficit > 0) {
      throw new Error('assignPairsToSlots: failed to pad the graph to regular');
    }
  }

  const meetings: Meeting[] = [];
  for (let round = 0; round < delta; round++) {
    const match = perfectMatching(mult, n);
    if (!match) {
      throw new Error(`assignPairsToSlots: no perfect matching at round ${round}`);
    }
    const slot = meetingSlots[round];
    for (let u = 0; u < n; u++) {
      const v = match[u];
      if (v < 0 || mult[u][v] <= 0) continue;
      mult[u][v] -= 1;

      // Consume the real edge first, so no real pair is ever starved by a dummy.
      const pair = realPair[u][v];
      if (pair) {
        realPair[u][v] = null;
        meetings.push({
          id: generateId(),
          supplierId: pair.supplierId,
          buyerId: pair.buyerId,
          timeSlotId: slot.id,
          status: 'scheduled',
          // Provenance, so the grid and the admin exports can tell a requested
          // meeting from a gap-fill one. Always defined: SelectedPair.tier is required.
          matchTier: pair.tier,
        });
      }
    }
  }

  const placed = new Set(meetings.map(m => `${m.supplierId}|${m.buyerId}`));
  const unplaced = selected.filter(p => !placed.has(`${p.supplierId}|${p.buyerId}`));

  // Postcondition: `unplaced` is keyed by (supplierId, buyerId), so a
  // duplicate pair in `selected` (e.g. from a future manual-override path or
  // a JSON re-import that was never deduped) would inflate `mult` but only
  // ever store one real pair per cell, silently dropping the duplicate's
  // Meeting while `unplaced` still reads as empty. Catch every class of
  // silent loss here, including ones not yet imagined, rather than trust
  // `unplaced` alone.
  if (meetings.length !== selected.length) {
    throw new Error(
      `assignPairsToSlots: placed ${meetings.length} of ${selected.length} pairs (duplicate pairs in input?)`,
    );
  }

  return { meetings, unplaced };
}
