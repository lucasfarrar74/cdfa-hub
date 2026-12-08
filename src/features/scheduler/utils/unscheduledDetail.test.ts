import { describe, it, expect } from 'vitest';
import { describeUnscheduledPairs } from './unscheduledDetail';
import { makeSupplier, makeBuyer, makeSlot, makeMeeting } from './__testHelpers';
import type { Meeting } from '../types';

/** 09:00, 09:15, 09:30, 09:45 — four 15-minute slots. */
const slots = ['t1', 't2', 't3', 't4'].map((id, i) =>
  makeSlot(id, '2026-12-10', 9, i * 15, 15),
);

describe('describeUnscheduledPairs', () => {
  it('returns nothing when every requested meeting was placed', () => {
    expect(
      describeUnscheduledPairs({
        unscheduledPairs: [],
        suppliers: [makeSupplier({ id: 's1' })],
        buyers: [makeBuyer('b1')],
        meetings: [],
        meetingSlots: slots,
      }),
    ).toEqual([]);
  });

  it('names the supplier and the buyer', () => {
    const out = describeUnscheduledPairs({
      unscheduledPairs: [{ supplierId: 's1', buyerId: 'b1' }],
      suppliers: [makeSupplier({ id: 's1', companyName: 'Primex' })],
      buyers: [makeBuyer('b1', { name: 'Yoomin Kim' })],
      meetings: [],
      meetingSlots: slots,
    });
    expect(out).toHaveLength(1);
    expect(out[0].supplierName).toBe('Primex');
    expect(out[0].buyerName).toBe('Yoomin Kim');
  });

  it('labels how the supplier asked for the buyer', () => {
    const suppliers = [
      makeSupplier({
        id: 's1',
        companyName: 'RPAC',
        rankedPreferences: [{ buyerId: 'b1', rank: 3 }, { buyerId: 'b2' }],
      }),
    ];
    const out = describeUnscheduledPairs({
      unscheduledPairs: [
        { supplierId: 's1', buyerId: 'b1' },
        { supplierId: 's1', buyerId: 'b2' },
      ],
      suppliers,
      buyers: [makeBuyer('b1'), makeBuyer('b2')],
      meetings: [],
      meetingSlots: slots,
    });
    expect(out.find(d => d.buyerId === 'b1')!.preferenceLabel).toBe('Rank 3');
    expect(out.find(d => d.buyerId === 'b2')!.preferenceLabel).toBe('Also willing');
  });

  it('leaves the label blank for a supplier with no ranked form', () => {
    const out = describeUnscheduledPairs({
      unscheduledPairs: [{ supplierId: 's1', buyerId: 'b1' }],
      suppliers: [makeSupplier({ id: 's1' })],
      buyers: [makeBuyer('b1')],
      meetings: [],
      meetingSlots: slots,
    });
    expect(out[0].preferenceLabel).toBe('');
  });

  it('marks a gap-fill supplier as such rather than leaving it blank', () => {
    // These rows are NOT missed requests -- the supplier returned no form and
    // was flagged to have its gaps filled with anyone. A blank cell reads as a
    // request we failed to honour, which would send the admin chasing nothing.
    const out = describeUnscheduledPairs({
      unscheduledPairs: [{ supplierId: 's1', buyerId: 'b1' }],
      suppliers: [makeSupplier({ id: 's1', allowGapFill: true })],
      buyers: [makeBuyer('b1')],
      meetings: [],
      meetingSlots: slots,
    });
    expect(out[0].preferenceLabel).toBe('Gap fill');
    expect(out[0].rank).toBeUndefined();
  });

  it('prefers the real preference over the gap-fill label when both apply', () => {
    // A flagged supplier that also returned a form: rank 2 is a real request
    // and must not be flattened into "Gap fill".
    const out = describeUnscheduledPairs({
      unscheduledPairs: [{ supplierId: 's1', buyerId: 'b1' }],
      suppliers: [
        makeSupplier({
          id: 's1',
          allowGapFill: true,
          rankedPreferences: [{ buyerId: 'b1', rank: 2 }],
        }),
      ],
      buyers: [makeBuyer('b1')],
      meetings: [],
      meetingSlots: slots,
    });
    expect(out[0].preferenceLabel).toBe('Rank 2');
  });

  it('flags a pair the supplier never asked for', () => {
    // Reachable: a pair can land in unscheduledPairs from a later supplier or
    // buyer being added, or from the grid's "move to unscheduled" action, not
    // only from the ranked selector. Showing it as blank would read as "they
    // wanted this and we failed", which is the opposite of the truth.
    const out = describeUnscheduledPairs({
      unscheduledPairs: [{ supplierId: 's1', buyerId: 'b9' }],
      suppliers: [makeSupplier({ id: 's1', rankedPreferences: [{ buyerId: 'b1', rank: 1 }] })],
      buyers: [makeBuyer('b9')],
      meetings: [],
      meetingSlots: slots,
    });
    expect(out[0].preferenceLabel).toBe('Not on their form');
  });

  it('sorts ranked requests before "also willing", by rank', () => {
    const suppliers = [
      makeSupplier({
        id: 's1',
        companyName: 'RPAC',
        rankedPreferences: [
          { buyerId: 'b1', rank: 5 },
          { buyerId: 'b2' },
          { buyerId: 'b3', rank: 1 },
        ],
      }),
    ];
    const out = describeUnscheduledPairs({
      unscheduledPairs: [
        { supplierId: 's1', buyerId: 'b2' },
        { supplierId: 's1', buyerId: 'b1' },
        { supplierId: 's1', buyerId: 'b3' },
      ],
      suppliers,
      buyers: ['b1', 'b2', 'b3'].map(id => makeBuyer(id)),
      meetings: [],
      meetingSlots: slots,
    });
    expect(out.map(d => d.buyerId)).toEqual(['b3', 'b1', 'b2']);
  });

  it('groups a supplier\'s rows together', () => {
    const out = describeUnscheduledPairs({
      unscheduledPairs: [
        { supplierId: 's2', buyerId: 'b1' },
        { supplierId: 's1', buyerId: 'b1' },
        { supplierId: 's2', buyerId: 'b2' },
      ],
      suppliers: [
        makeSupplier({ id: 's1', companyName: 'First' }),
        makeSupplier({ id: 's2', companyName: 'Second' }),
      ],
      buyers: [makeBuyer('b1'), makeBuyer('b2')],
      meetings: [],
      meetingSlots: slots,
    });
    expect(out.map(d => d.supplierId)).toEqual(['s1', 's2', 's2']);
  });

  it('puts the suppliers who lost a numbered choice first', () => {
    // A supplier who lost their rank 2 is the row worth chasing; a supplier who
    // lost an "also willing" is barely news. Ordering by roster position buries
    // the first kind underneath the second.
    const suppliers = [
      makeSupplier({ id: 'willing-only', companyName: 'Willing Only',
        rankedPreferences: [{ buyerId: 'b1' }] }),
      makeSupplier({ id: 'lost-r4', companyName: 'Lost Rank 4',
        rankedPreferences: [{ buyerId: 'b2', rank: 4 }] }),
      makeSupplier({ id: 'lost-r2', companyName: 'Lost Rank 2',
        rankedPreferences: [{ buyerId: 'b3', rank: 2 }] }),
    ];
    const out = describeUnscheduledPairs({
      unscheduledPairs: [
        { supplierId: 'willing-only', buyerId: 'b1' },
        { supplierId: 'lost-r4', buyerId: 'b2' },
        { supplierId: 'lost-r2', buyerId: 'b3' },
      ],
      suppliers,
      buyers: ['b1', 'b2', 'b3'].map(id => makeBuyer(id)),
      meetings: [],
      meetingSlots: slots,
    });
    expect(out.map(d => d.supplierId)).toEqual(['lost-r2', 'lost-r4', 'willing-only']);
  });

  it('keeps a supplier\'s rows together even when ordering by severity', () => {
    // 's-mixed' lost a rank 1 AND an "also willing". Its willing row must stay
    // with it rather than dropping to the bottom with the other willing rows.
    const suppliers = [
      makeSupplier({ id: 's-willing', companyName: 'Willing Only',
        rankedPreferences: [{ buyerId: 'b1' }] }),
      makeSupplier({ id: 's-mixed', companyName: 'Mixed',
        rankedPreferences: [{ buyerId: 'b2', rank: 1 }, { buyerId: 'b3' }] }),
    ];
    const out = describeUnscheduledPairs({
      unscheduledPairs: [
        { supplierId: 's-willing', buyerId: 'b1' },
        { supplierId: 's-mixed', buyerId: 'b3' },
        { supplierId: 's-mixed', buyerId: 'b2' },
      ],
      suppliers,
      buyers: ['b1', 'b2', 'b3'].map(id => makeBuyer(id)),
      meetings: [],
      meetingSlots: slots,
    });
    expect(out.map(d => `${d.supplierId}:${d.buyerId}`)).toEqual([
      's-mixed:b2', 's-mixed:b3', 's-willing:b1',
    ]);
  });

  it('says the supplier is fully booked when it has a meeting in every slot it can attend', () => {
    // Window 09:00-09:30 is two slots, and both already hold a meeting.
    const suppliers = [makeSupplier({ id: 's1', availableFrom: '09:00', availableTo: '09:30' })];
    const meetings: Meeting[] = [
      makeMeeting('m1', 's1', 'bx', 't1'),
      makeMeeting('m2', 's1', 'by', 't2'),
    ];
    const out = describeUnscheduledPairs({
      unscheduledPairs: [{ supplierId: 's1', buyerId: 'b1' }],
      suppliers,
      buyers: [makeBuyer('b1')],
      meetings,
      meetingSlots: slots,
    });
    expect(out[0].reason).toBe('supplier-fully-booked');
  });

  it('says the buyer is unavailable when it is busy in every slot the supplier still has free', () => {
    // Supplier is free at t3 and t4; the buyer is booked in both by others.
    const suppliers = [makeSupplier({ id: 's1' })];
    const meetings: Meeting[] = [
      makeMeeting('m1', 's1', 'bx', 't1'),
      makeMeeting('m2', 's1', 'by', 't2'),
      makeMeeting('m3', 'other1', 'b1', 't3'),
      makeMeeting('m4', 'other2', 'b1', 't4'),
    ];
    const out = describeUnscheduledPairs({
      unscheduledPairs: [{ supplierId: 's1', buyerId: 'b1' }],
      suppliers,
      buyers: [makeBuyer('b1')],
      meetings,
      meetingSlots: slots,
    });
    expect(out[0].reason).toBe('buyer-unavailable');
  });

  it('ignores cancelled meetings when working out what is free', () => {
    // Every slot holds a meeting for the supplier, but two are cancelled, so
    // the supplier is NOT fully booked and the buyer is what blocks it.
    const suppliers = [makeSupplier({ id: 's1' })];
    const meetings: Meeting[] = [
      makeMeeting('m1', 's1', 'bx', 't1'),
      makeMeeting('m2', 's1', 'by', 't2'),
      makeMeeting('m3', 's1', 'bz', 't3', 'cancelled'),
      makeMeeting('m4', 's1', 'bw', 't4', 'cancelled'),
      makeMeeting('m5', 'other1', 'b1', 't3'),
      makeMeeting('m6', 'other2', 'b1', 't4'),
    ];
    const out = describeUnscheduledPairs({
      unscheduledPairs: [{ supplierId: 's1', buyerId: 'b1' }],
      suppliers,
      buyers: [makeBuyer('b1')],
      meetings,
      meetingSlots: slots,
    });
    expect(out[0].reason).toBe('buyer-unavailable');
  });

  it('reports a free slot that neither side is using as unexplained', () => {
    // t4 is free for both, so neither stock explanation fits. Saying
    // "fully booked" here would be a lie the admin could not act on.
    const out = describeUnscheduledPairs({
      unscheduledPairs: [{ supplierId: 's1', buyerId: 'b1' }],
      suppliers: [makeSupplier({ id: 's1' })],
      buyers: [makeBuyer('b1')],
      meetings: [
        makeMeeting('m1', 's1', 'bx', 't1'),
        makeMeeting('m2', 's1', 'by', 't2'),
        makeMeeting('m3', 's1', 'bz', 't3'),
      ],
      meetingSlots: slots,
    });
    expect(out[0].reason).toBe('unknown');
  });

  it('survives an id that is no longer in the roster', () => {
    const out = describeUnscheduledPairs({
      unscheduledPairs: [{ supplierId: 'gone', buyerId: 'also-gone' }],
      suppliers: [],
      buyers: [],
      meetings: [],
      meetingSlots: slots,
    });
    expect(out).toHaveLength(1);
    expect(out[0].supplierName).toBe('Unknown supplier');
    expect(out[0].buyerName).toBe('Unknown buyer');
  });

  it('excludes break slots from the supplier window it reasons over', () => {
    // Only t1 is a meeting slot, and the supplier already has it, so it is
    // fully booked even though three other (break) slots exist.
    const breaks = [slots[0], { ...slots[1], isBreak: true }, { ...slots[2], isBreak: true }];
    const out = describeUnscheduledPairs({
      unscheduledPairs: [{ supplierId: 's1', buyerId: 'b1' }],
      suppliers: [makeSupplier({ id: 's1' })],
      buyers: [makeBuyer('b1')],
      meetings: [makeMeeting('m1', 's1', 'bx', 't1')],
      meetingSlots: breaks.filter(s => !s.isBreak),
    });
    expect(out[0].reason).toBe('supplier-fully-booked');
  });
});
