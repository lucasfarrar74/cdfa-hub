import { describe, it, expect } from 'vitest';
import { generateRankedSchedule } from './generateRankedSchedule';
import { generateSchedule } from './scheduler';
import { findAllDoubleBookings } from './conflictDetection';
import { makeSupplier, makeBuyer } from './__testHelpers';
import type { EventConfig, Supplier, BuyerPreference } from '../types';

const config = (overrides: Partial<EventConfig> = {}): EventConfig => ({
  id: 'e1',
  name: 'Dec 10 Event',
  startDate: '2026-12-10',
  endDate: '2026-12-10',
  startTime: '10:00',
  endTime: '13:00',
  defaultMeetingDuration: 15,
  breaks: [],
  schedulingStrategy: 'ranked',
  ...overrides,
});

const ranked = (...ids: string[]): BuyerPreference[] =>
  ids.map((buyerId, i) => ({ buyerId, rank: i + 1 }));

function sup(id: string, prefs: BuyerPreference[]): Supplier {
  return makeSupplier({ id, companyName: id, rankedPreferences: prefs, meetingDuration: 15 });
}

const buyers = Array.from({ length: 15 }, (_, i) => makeBuyer(`b${i + 1}`));
const suppliers = Array.from({ length: 18 }, (_, i) =>
  sup(`s${i + 1}`, [
    ...ranked('b1', 'b2', 'b3', 'b4', 'b5'),
    ...['b6', 'b7', 'b8', 'b9', 'b10'].map(buyerId => ({ buyerId })),
  ]),
);

describe('generateRankedSchedule', () => {
  it('produces 12 meeting slots for a 10:00-13:00 15-minute event', () => {
    const result = generateRankedSchedule(config(), suppliers, buyers);
    expect(result.timeSlots.filter(s => !s.isBreak)).toHaveLength(12);
  });

  it('produces a schedule with no double-bookings', () => {
    const result = generateRankedSchedule(config(), suppliers, buyers);
    expect(result.meetings.length).toBeGreaterThan(0);
    expect(findAllDoubleBookings(result.meetings)).toEqual([]);
  });

  it('never exceeds the 180-meeting capacity ceiling', () => {
    const result = generateRankedSchedule(config(), suppliers, buyers);
    expect(result.meetings.length).toBeLessThanOrEqual(180);
  });

  it('schedules nothing a supplier did not mark', () => {
    const result = generateRankedSchedule(
      config(),
      [sup('s1', ranked('b1', 'b2'))],
      buyers,
    );
    expect(result.meetings.every(m => ['b1', 'b2'].includes(m.buyerId))).toBe(true);
  });

  it('reports below-floor suppliers in diagnostics', () => {
    const result = generateRankedSchedule(config(), [sup('s1', ranked('b1'))], buyers);
    expect(result.diagnostics.perSupplier[0].belowFloor).toBe(true);
  });

  it('respects a custom fairness floor', () => {
    const result = generateRankedSchedule(
      config({ fairnessFloor: 1 }),
      [sup('s1', ranked('b1'))],
      buyers,
    );
    expect(result.diagnostics.perSupplier[0].belowFloor).toBe(false);
  });

  it('honors a fairness floor of zero as a genuine zero, not a falsy fallback', () => {
    // fairnessFloor: 1 (above) can't distinguish `floor ?? DEFAULT` from a
    // buggy `floor || DEFAULT`, since 1 is truthy either way. 0 is the case
    // that matters: an organizer who deliberately wants no guaranteed floor
    // must not get the default of 6 forced back in, which would pad
    // meetings onto a supplier who explicitly asked to rank purely by
    // preference.
    const result = generateRankedSchedule(
      config({ fairnessFloor: 0 }),
      [sup('s1', ranked('b1'))],
      buyers,
    );
    expect(result.diagnostics.perSupplier[0].belowFloor).toBe(false);
    expect(result.diagnostics.perSupplier[0].selectedCount).toBe(1);
  });

  it('excludes break slots from the meeting capacity', () => {
    const withBreak = config({
      breaks: [{ id: 'br1', name: 'Break', startTime: '11:30', endTime: '11:45' }],
    });
    const result = generateRankedSchedule(withBreak, suppliers, buyers);
    // Guard against a refactor that returns meetingSlots instead of the full
    // timeSlots array: assert the break slot is actually present first, so
    // this test can't pass vacuously on an empty breakSlotIds set. Verified
    // real counts for this config: 6 slots 10:00-11:30, 1 break 11:30-11:45,
    // 5 slots 11:45-13:00 = 11 meeting + 1 break = 12 total.
    expect(result.timeSlots).toHaveLength(12);
    expect(result.timeSlots.filter(s => s.isBreak)).toHaveLength(1);
    const usedSlotIds = new Set(result.meetings.map(m => m.timeSlotId));
    const breakSlotIds = new Set(result.timeSlots.filter(s => s.isBreak).map(s => s.id));
    for (const id of usedSlotIds) expect(breakSlotIds.has(id)).toBe(false);
  });

  it('is reachable through generateSchedule when the strategy is "ranked"', () => {
    const result = generateSchedule(config(), suppliers, buyers);
    expect(result.meetings.length).toBeGreaterThan(0);
    expect(findAllDoubleBookings(result.meetings)).toEqual([]);
  });

  it('leaves the other strategies alone', () => {
    const plain = [makeSupplier({ id: 's1', preference: 'all', meetingDuration: 15 })];
    const before = generateSchedule(
      config({ schedulingStrategy: 'efficient', optimizationEnabled: false }),
      plain,
      [makeBuyer('b1')],
    );
    expect(before.meetings).toHaveLength(1);
  });

  // The test above runs with optimizationEnabled: false, which takes the
  // legacy unoptimized path and never enters generateOptimizedSchedule — the
  // branch the brief specifically worries about, since its gap-compaction
  // phase historically caused double-booking bugs. These cases leave
  // optimizationEnabled unset (its real-world default) so the ranked branch
  // is proven not to divert or break that optimizer path for the other
  // three strategies.
  (['efficient', 'spaced', 'equitable'] as const).forEach(strategy => {
    it(`produces a non-double-booked schedule for "${strategy}" at default optimization`, () => {
      const suppliers3 = Array.from({ length: 3 }, (_, i) =>
        makeSupplier({ id: `s${i + 1}`, companyName: `s${i + 1}`, preference: 'all', meetingDuration: 15 }),
      );
      const buyers3 = Array.from({ length: 3 }, (_, i) => makeBuyer(`b${i + 1}`));

      const result = generateSchedule(config({ schedulingStrategy: strategy }), suppliers3, buyers3);

      expect(result.meetings.length).toBeGreaterThan(0);
      expect(findAllDoubleBookings(result.meetings)).toEqual([]);
      expect(result.timeSlots.length).toBeGreaterThan(0);
    });
  });
});

describe('generateRankedSchedule - availability windows', () => {
  const almondConfig = (): EventConfig => ({
    id: 'e1',
    name: 'Almond Board B2B',
    startDate: '2026-12-10',
    endDate: '2026-12-10',
    startTime: '09:00',
    endTime: '13:00',
    defaultMeetingDuration: 15,
    breaks: [],
    schedulingStrategy: 'ranked',
    fairnessFloor: 6,
  });

  it('honours availability on the real event shape', () => {
    // 09:00-13:00 is 16 slots. Everyone starts at 10:00 except one supplier
    // with a hard 11:00 stop, so 09:00-09:45 belongs to that supplier alone.
    const buyers = Array.from({ length: 15 }, (_, i) => makeBuyer(`b${i + 1}`));
    const ranks = ranked('b1', 'b2', 'b3', 'b4', 'b5');
    const willingTail = ['b6', 'b7', 'b8'].map(buyerId => ({ buyerId }));

    const late = Array.from({ length: 18 }, (_, i) =>
      makeSupplier({
        id: `late${i + 1}`, companyName: `late${i + 1}`, meetingDuration: 15,
        rankedPreferences: [...ranks, ...willingTail],
        availableFrom: '10:00', availableTo: '13:01',
      }),
    );
    const primex = makeSupplier({
      id: 'primex', companyName: 'Primex', meetingDuration: 15,
      rankedPreferences: [...ranks, ...willingTail],
      availableFrom: '09:00', availableTo: '11:00',
    });

    const result = generateRankedSchedule(almondConfig(), [...late, primex], buyers);
    const slotById = new Map(result.timeSlots.map(s => [s.id, s]));
    const hhmm = (id: string) => {
      const d = slotById.get(id)!.startTime as Date;
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    };

    expect(result.timeSlots).toHaveLength(16);
    expect(findAllDoubleBookings(result.meetings)).toEqual([]);

    // 100 is the ceiling, not an arbitrary number. Only b1..b8 appear on any
    // form, so the 12 shared slots hold 8 x 12 = 96 meetings, and the four
    // 09:00-09:45 slots can only ever hold Primex. Primex takes 8 in total,
    // four of them from the shared region, leaving 92 there: 92 + 8 = 100.
    expect(result.meetings).toHaveLength(100);

    // No supplier is ever scheduled outside its stated window.
    for (const m of result.meetings) {
      const t = hhmm(m.timeSlotId);
      if (m.supplierId === 'primex') {
        expect(t >= '09:00' && t < '11:00', `primex @ ${t}`).toBe(true);
      } else {
        expect(t >= '10:00', `${m.supplierId} @ ${t}`).toBe(true);
      }
    }

    // The early slots can only hold the one supplier available then.
    const early = result.meetings.filter(m => hhmm(m.timeSlotId) < '10:00');
    expect(early.every(m => m.supplierId === 'primex')).toBe(true);

    // Primex needs all 8 of its slots and must not be starved of them.
    expect(result.meetings.filter(m => m.supplierId === 'primex')).toHaveLength(8);
  });

  it('still uses the guaranteed placer when nobody sets a window', () => {
    const buyers = Array.from({ length: 6 }, (_, i) => makeBuyer(`b${i + 1}`));
    const suppliers = Array.from({ length: 4 }, (_, i) =>
      makeSupplier({
        id: `s${i + 1}`, companyName: `s${i + 1}`, meetingDuration: 15,
        rankedPreferences: ranked('b1', 'b2', 'b3'),
      }),
    );
    const result = generateRankedSchedule(almondConfig(), suppliers, buyers);
    expect(result.unscheduledPairs).toEqual([]);
    expect(findAllDoubleBookings(result.meetings)).toEqual([]);
    expect(result.meetings).toHaveLength(12);
  });
});
