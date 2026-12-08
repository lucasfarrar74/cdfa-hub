import { describe, it, expect } from 'vitest';
import { assignPairsWithinWindows } from './assignPairsWithinWindows';
import type { SelectedPair } from './selectMeetingPairs';
import { findAllDoubleBookings } from './conflictDetection';
import { isSlotInSupplierWindow } from './scheduler';
import { makeSlot, makeSupplier } from './__testHelpers';
import type { Supplier } from '../types';

const pair = (supplierId: string, buyerId: string): SelectedPair => ({
  supplierId, buyerId, value: 5, tier: 'ranked',
});

/** Slots every 15 minutes from `startHour`, as the real event has them. */
const slotsFrom = (startHour: number, n: number) =>
  Array.from({ length: n }, (_, i) =>
    makeSlot(`t${i + 1}`, '2026-12-10', startHour + Math.floor((i * 15) / 60), (i * 15) % 60, 15));

const sup = (id: string, from?: string, to?: string): Supplier =>
  makeSupplier({
    id, companyName: id, meetingDuration: 15,
    ...(from ? { availableFrom: from } : {}),
    ...(to ? { availableTo: to } : {}),
  });

const slotTime = (slots: ReturnType<typeof slotsFrom>, id: string) => {
  const s = slots.find(x => x.id === id)!;
  return `${String(s.startTime.getHours()).padStart(2, '0')}:${String(s.startTime.getMinutes()).padStart(2, '0')}`;
};

describe('assignPairsWithinWindows', () => {
  it('places nothing for an empty selection', () => {
    expect(assignPairsWithinWindows({ selected: [], meetingSlots: slotsFrom(9, 4), suppliers: [] }))
      .toEqual({ meetings: [], unplaced: [] });
  });

  it('never places a meeting outside its supplier window', () => {
    const meetingSlots = slotsFrom(9, 16);           // 09:00 .. 12:45
    const suppliers = [sup('late', '10:00', '13:00'), sup('early', '09:00', '11:00')];
    const selected = [
      ...['b1','b2','b3','b4','b5'].map(b => pair('late', b)),
      ...['b1','b2','b3'].map(b => pair('early', b)),
    ];
    const { meetings, unplaced } = assignPairsWithinWindows({ selected, meetingSlots, suppliers });
    expect(unplaced).toEqual([]);
    for (const m of meetings) {
      const s = suppliers.find(x => x.id === m.supplierId)!;
      const slot = meetingSlots.find(x => x.id === m.timeSlotId)!;
      expect(isSlotInSupplierWindow(slot, s), `${m.supplierId} @ ${slotTime(meetingSlots, m.timeSlotId)}`).toBe(true);
    }
  });

  it('produces no double-bookings', () => {
    const meetingSlots = slotsFrom(9, 16);
    const suppliers = ['s1','s2','s3'].map(id => sup(id, '10:00', '13:00'));
    const selected = suppliers.flatMap(s => ['b1','b2','b3'].map(b => pair(s.id, b)));
    const { meetings } = assignPairsWithinWindows({ selected, meetingSlots, suppliers });
    expect(findAllDoubleBookings(meetings)).toEqual([]);
  });

  it('protects a supplier with a hard stop by serving it first — the Primex case', () => {
    // Primex: 09:00-11:00 is 8 slots and it needs all 8. Everyone else starts
    // at 10:00, so slots 09:00-09:45 belong to Primex alone. If the others are
    // served first they can eat 10:00-10:45 and strand Primex.
    const meetingSlots = slotsFrom(9, 16);
    const others = ['a','b','c','d','e','f'].map(id => sup(id, '10:00', '13:01'));
    const primex = sup('primex', '09:00', '11:00');
    const buyers = ['b1','b2','b3','b4','b5','b6','b7','b8'];
    const selected = [
      ...buyers.map(b => pair('primex', b)),
      ...others.flatMap(s => buyers.map(b => pair(s.id, b))),
    ];
    const { meetings, unplaced } = assignPairsWithinWindows({
      selected, meetingSlots, suppliers: [...others, primex],
    });
    const primexMeetings = meetings.filter(m => m.supplierId === 'primex');
    expect(primexMeetings).toHaveLength(8);
    expect(unplaced.filter(p => p.supplierId === 'primex')).toEqual([]);
    // Every Primex meeting must start before 11:00.
    for (const m of primexMeetings) {
      expect(slotTime(meetingSlots, m.timeSlotId) < '11:00').toBe(true);
    }
  });

  it('reports what it cannot place instead of dropping or throwing', () => {
    // Two slots in the window, three buyers wanted: one cannot fit.
    const meetingSlots = slotsFrom(9, 8);            // 09:00 .. 10:45
    const suppliers = [sup('tight', '09:00', '09:30')];  // only 09:00, 09:15
    const selected = ['b1','b2','b3'].map(b => pair('tight', b));
    const { meetings, unplaced } = assignPairsWithinWindows({ selected, meetingSlots, suppliers });
    expect(meetings).toHaveLength(2);
    expect(unplaced).toHaveLength(1);
  });

  it('treats a supplier with no window as available in every slot', () => {
    const meetingSlots = slotsFrom(9, 4);
    const suppliers = [sup('anytime')];
    const selected = ['b1','b2','b3','b4'].map(b => pair('anytime', b));
    const { meetings, unplaced } = assignPairsWithinWindows({ selected, meetingSlots, suppliers });
    expect(meetings).toHaveLength(4);
    expect(unplaced).toEqual([]);
  });

  it('is deterministic regardless of input ordering', () => {
    const meetingSlots = slotsFrom(9, 16);
    const suppliers = [sup('x', '10:00', '13:00'), sup('y', '09:00', '11:00')];
    const sel = [pair('x','b1'), pair('x','b2'), pair('y','b1'), pair('y','b2')];
    const key = (ms: { supplierId: string; buyerId: string; timeSlotId: string }[]) =>
      ms.map(m => `${m.supplierId}|${m.buyerId}|${m.timeSlotId}`).sort().join(',');
    const a = assignPairsWithinWindows({ selected: sel, meetingSlots, suppliers });
    const b = assignPairsWithinWindows({
      selected: [...sel].reverse(), meetingSlots, suppliers: [...suppliers].reverse(),
    });
    expect(key(a.meetings)).toBe(key(b.meetings));
  });

  it('stamps provenance and status like the unconstrained placer', () => {
    const meetingSlots = slotsFrom(9, 4);
    const suppliers = [sup('s1')];
    const { meetings } = assignPairsWithinWindows({
      selected: [{ supplierId: 's1', buyerId: 'b1', value: 0, tier: 'fill' }],
      meetingSlots, suppliers,
    });
    expect(meetings[0]).toMatchObject({ status: 'scheduled', matchTier: 'fill' });
    expect(meetings[0].id).toBeTruthy();
  });
});

describe('assignPairsWithinWindows - rank priority under scarcity', () => {
  it('keeps a ranked pair over a willing one when only one can fit', () => {
    // One slot, one buyer, two suppliers wanting it: the supplier who ranked
    // the buyer first must win over the one who only marked them willing.
    const meetingSlots = slotsFrom(10, 1);
    const suppliers = [sup('wants'), sup('shrugs')];
    const selected: SelectedPair[] = [
      { supplierId: 'shrugs', buyerId: 'b1', value: 0.5, tier: 'willing' },
      { supplierId: 'wants', buyerId: 'b1', value: 5, tier: 'ranked' },
    ];
    const { meetings, unplaced } = assignPairsWithinWindows({ selected, meetingSlots, suppliers });
    expect(meetings).toHaveLength(1);
    expect(meetings[0].supplierId).toBe('wants');
    expect(unplaced[0].supplierId).toBe('shrugs');
  });

  it('prefers a higher rank over a lower one when only one can fit', () => {
    const meetingSlots = slotsFrom(10, 1);
    const suppliers = [sup('first'), sup('fifth')];
    const selected: SelectedPair[] = [
      { supplierId: 'fifth', buyerId: 'b1', value: 1, tier: 'ranked' }, // rank 5
      { supplierId: 'first', buyerId: 'b1', value: 5, tier: 'ranked' }, // rank 1
    ];
    const { meetings } = assignPairsWithinWindows({ selected, meetingSlots, suppliers });
    expect(meetings[0].supplierId).toBe('first');
  });

  it('still puts feasibility before value — a tight window outranks a high rank', () => {
    // The constrained supplier has one legal slot; the flexible one has two and
    // a higher-value pair. Serving the flexible one first would strand the
    // constrained one, so feasibility must stay the primary key.
    const meetingSlots = slotsFrom(10, 2);                 // 10:00, 10:15
    const tight = sup('tight', '10:00', '10:15');          // only 10:00
    const loose = sup('loose', '10:00', '10:30');          // both
    const selected: SelectedPair[] = [
      { supplierId: 'loose', buyerId: 'b1', value: 5, tier: 'ranked' },
      { supplierId: 'tight', buyerId: 'b1', value: 0.5, tier: 'willing' },
    ];
    const { meetings, unplaced } = assignPairsWithinWindows({ selected, meetingSlots, suppliers: [tight, loose] });
    expect(unplaced).toEqual([]);
    expect(meetings).toHaveLength(2);
    expect(meetings.find(m => m.supplierId === 'tight')!.timeSlotId)
      .toBe(meetingSlots[0].id);
  });

  it('does not let a constrained "also willing" pair squeeze out a ranked one', () => {
    // The pathology this guards against, seen on the real roster: a low-value
    // pair whose buyer is nearly booked out jumps the queue on the feasibility
    // key, takes the one slot three ranked pairs were sharing, and a ranked
    // pair is lost. Feasibility-first maximises the COUNT, which is right, but
    // when the count is the same either way the ranked pair must win.
    //
    // Shape: supplier `a` can use all three slots and has four pairs, so one
    // must drop. Buyer `y` is held in t2 and t3 by two single-slot suppliers,
    // leaving (a,y) only t1 -- which makes it look like the most constrained
    // pair even though it is the least valuable.
    const meetingSlots = slotsFrom(10, 3);                  // 10:00, 10:15, 10:30
    const a = sup('a', '10:00', '10:45');                   // all three
    const holdT2 = sup('hold-t2', '10:15', '10:30');        // only t2
    const holdT3 = sup('hold-t3', '10:30', '10:45');        // only t3
    const selected: SelectedPair[] = [
      { supplierId: 'a', buyerId: 'x', value: 5, tier: 'ranked' },   // rank 1
      { supplierId: 'a', buyerId: 'w', value: 4, tier: 'ranked' },   // rank 2
      { supplierId: 'a', buyerId: 'z', value: 1, tier: 'ranked' },   // rank 5
      { supplierId: 'a', buyerId: 'y', value: 0.5, tier: 'willing' },
      { supplierId: 'hold-t2', buyerId: 'y', value: 5, tier: 'ranked' },
      { supplierId: 'hold-t3', buyerId: 'y', value: 5, tier: 'ranked' },
    ];
    const { meetings } = assignPairsWithinWindows({
      selected, meetingSlots, suppliers: [a, holdT2, holdT3],
    });

    const aGot = meetings.filter(m => m.supplierId === 'a').map(m => m.buyerId).sort();
    // Three meetings either way -- the count is not what is at stake.
    expect(aGot).toHaveLength(3);
    // ...but they must be the three ranked ones, not two ranked and the filler.
    expect(aGot).toEqual(['w', 'x', 'z']);
  });
});
