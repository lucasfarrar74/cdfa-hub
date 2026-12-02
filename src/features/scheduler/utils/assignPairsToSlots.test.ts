import { describe, it, expect } from 'vitest';
import { assignPairsToSlots } from './assignPairsToSlots';
import type { SelectedPair } from './selectMeetingPairs';
import { findAllDoubleBookings } from './conflictDetection';
import { makeSlot } from './__testHelpers';

const pair = (supplierId: string, buyerId: string): SelectedPair => ({
  supplierId,
  buyerId,
  value: 5,
  tier: 'ranked',
});

const slots = (n: number) =>
  Array.from({ length: n }, (_, i) => makeSlot(`t${i + 1}`, '2026-12-10', 10, i * 15, 15));

describe('assignPairsToSlots', () => {
  it('returns nothing for an empty selection', () => {
    expect(assignPairsToSlots({ selected: [], meetingSlots: slots(12) })).toEqual({
      meetings: [],
      unplaced: [],
    });
  });

  it('places every selected pair', () => {
    const selected = [pair('s1', 'b1'), pair('s1', 'b2'), pair('s2', 'b1')];
    const { meetings, unplaced } = assignPairsToSlots({ selected, meetingSlots: slots(12) });
    expect(meetings).toHaveLength(3);
    expect(unplaced).toEqual([]);
  });

  it('produces no double-bookings', () => {
    const selected = [pair('s1', 'b1'), pair('s1', 'b2'), pair('s2', 'b1'), pair('s2', 'b2')];
    const { meetings } = assignPairsToSlots({ selected, meetingSlots: slots(12) });
    expect(findAllDoubleBookings(meetings)).toEqual([]);
  });

  it('solves the counterexample that defeats greedy maximum matching in delta slots', () => {
    // s1-b1, s2-b1, s1-b2, s2-b3. Max degree is 2, and 2 slots suffice -- but a
    // *maximum* batch {s1-b2, s2-b3} omits b1 entirely and forces a 3rd slot.
    const selected = [pair('s1', 'b1'), pair('s2', 'b1'), pair('s1', 'b2'), pair('s2', 'b3')];
    const { meetings, unplaced } = assignPairsToSlots({ selected, meetingSlots: slots(2) });
    expect(unplaced).toEqual([]);
    expect(meetings).toHaveLength(4);
    expect(findAllDoubleBookings(meetings)).toEqual([]);
    expect(new Set(meetings.map(m => m.timeSlotId)).size).toBeLessThanOrEqual(2);
  });

  it('uses no more slots than the maximum degree requires', () => {
    // b1 is wanted by 3 suppliers -> exactly 3 slots needed.
    const selected = [pair('s1', 'b1'), pair('s2', 'b1'), pair('s3', 'b1')];
    const { meetings } = assignPairsToSlots({ selected, meetingSlots: slots(12) });
    expect(new Set(meetings.map(m => m.timeSlotId)).size).toBe(3);
  });

  it('throws rather than silently dropping meetings when slots are too few', () => {
    const selected = [pair('s1', 'b1'), pair('s2', 'b1'), pair('s3', 'b1')];
    expect(() => assignPairsToSlots({ selected, meetingSlots: slots(2) })).toThrow(
      /exceeds 2 meeting slots/,
    );
  });

  it('marks every meeting as scheduled with a unique id', () => {
    const selected = [pair('s1', 'b1'), pair('s1', 'b2')];
    const { meetings } = assignPairsToSlots({ selected, meetingSlots: slots(12) });
    expect(meetings.every(m => m.status === 'scheduled')).toBe(true);
    expect(new Set(meetings.map(m => m.id)).size).toBe(2);
  });

  it('handles the real event shape: 18 suppliers, 15 buyers, 12 slots', () => {
    // Mirrors Stage 1's contract (selectMeetingPairs caps every supplier and
    // buyer at slotCount) instead of hand-building an uncapped selection --
    // an uncapped version of this fixture puts some buyers at degree 13,
    // which is pigeonhole-impossible to place in 12 slots regardless of
    // algorithm.
    const selected: SelectedPair[] = [];
    const sLoad = new Map<string, number>();
    const bLoad = new Map<string, number>();
    for (let s = 1; s <= 18; s++) {
      for (let b = 1; b <= 10; b++) {
        const sid = `s${s}`;
        const bid = `b${((s + b) % 15) + 1}`;
        if ((sLoad.get(sid) ?? 0) >= 12 || (bLoad.get(bid) ?? 0) >= 12) continue;
        sLoad.set(sid, (sLoad.get(sid) ?? 0) + 1);
        bLoad.set(bid, (bLoad.get(bid) ?? 0) + 1);
        selected.push(pair(sid, bid));
      }
    }

    // Stage 1 guarantees this; assert it so the fixture cannot silently become
    // infeasible again (a degree above 12 is pigeonhole-impossible in 12 slots).
    expect(Math.max(...sLoad.values(), ...bLoad.values())).toBeLessThanOrEqual(12);
    // Guard against a near-empty fixture silently making this test meaningless.
    expect(selected.length).toBe(172);

    const { meetings, unplaced } = assignPairsToSlots({ selected, meetingSlots: slots(12) });
    expect(unplaced).toEqual([]);
    expect(meetings).toHaveLength(selected.length);
    expect(findAllDoubleBookings(meetings)).toEqual([]);
  });

  it('property check: 50 random selections place fully with no double-bookings', () => {
    let seed = 20261210;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };

    for (let trial = 0; trial < 50; trial++) {
      const nS = 2 + Math.floor(rnd() * 8);
      const nB = 2 + Math.floor(rnd() * 8);
      const slotCount = 12;

      const sLoad = new Map<string, number>();
      const bLoad = new Map<string, number>();
      const selected: SelectedPair[] = [];
      for (let s = 1; s <= nS; s++) {
        for (let b = 1; b <= nB; b++) {
          if (rnd() > 0.5) continue;
          const sid = `s${s}`;
          const bid = `b${b}`;
          if ((sLoad.get(sid) ?? 0) >= slotCount || (bLoad.get(bid) ?? 0) >= slotCount) continue;
          sLoad.set(sid, (sLoad.get(sid) ?? 0) + 1);
          bLoad.set(bid, (bLoad.get(bid) ?? 0) + 1);
          selected.push(pair(sid, bid));
        }
      }
      if (selected.length === 0) continue;

      const { meetings, unplaced } = assignPairsToSlots({
        selected,
        meetingSlots: slots(slotCount),
      });
      expect(unplaced, `trial ${trial} left pairs unplaced`).toEqual([]);
      expect(meetings, `trial ${trial} lost meetings`).toHaveLength(selected.length);
      expect(findAllDoubleBookings(meetings), `trial ${trial} double-booked`).toEqual([]);
    }
  });
});
