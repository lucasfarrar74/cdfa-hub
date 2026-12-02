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

  it('excludes break slots from the meeting capacity', () => {
    const withBreak = config({
      breaks: [{ id: 'br1', name: 'Break', startTime: '11:30', endTime: '11:45' }],
    });
    const result = generateRankedSchedule(withBreak, suppliers, buyers);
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
});
