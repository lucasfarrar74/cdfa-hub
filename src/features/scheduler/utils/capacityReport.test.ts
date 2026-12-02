import { describe, it, expect } from 'vitest';
import { buildCapacityReport } from './capacityReport';
import { makeSupplier, makeBuyer } from './__testHelpers';
import type { Supplier, BuyerPreference } from '../types';

const buyers = Array.from({ length: 15 }, (_, i) => makeBuyer(`b${i + 1}`));
const prefs: BuyerPreference[] = [
  ...['b1', 'b2', 'b3', 'b4', 'b5'].map((buyerId, i) => ({ buyerId, rank: i + 1 })),
  ...['b6', 'b7', 'b8', 'b9', 'b10', 'b11'].map(buyerId => ({ buyerId })),
];
const suppliers: Supplier[] = Array.from({ length: 18 }, (_, i) =>
  makeSupplier({ id: `s${i + 1}`, companyName: `s${i + 1}`, rankedPreferences: prefs }),
);

describe('buildCapacityReport', () => {
  it('reports one scenario per requested slot count, in order', () => {
    const report = buildCapacityReport({ suppliers, buyers, slotCounts: [12, 11], floor: 6 });
    expect(report.scenarios.map(s => s.slotCount)).toEqual([12, 11]);
  });

  it('computes the theoretical ceiling as slots x min(suppliers, buyers)', () => {
    const report = buildCapacityReport({ suppliers, buyers, slotCounts: [12, 11], floor: 6 });
    expect(report.scenarios[0].theoreticalCeiling).toBe(180);
    expect(report.scenarios[1].theoreticalCeiling).toBe(165);
  });

  it('never reports more meetings than the ceiling', () => {
    const report = buildCapacityReport({ suppliers, buyers, slotCounts: [12, 11], floor: 6 });
    for (const s of report.scenarios) {
      expect(s.totalMeetings).toBeLessThanOrEqual(s.theoreticalCeiling);
    }
  });

  it('shows the cost of a break: fewer slots never yields more meetings', () => {
    const report = buildCapacityReport({ suppliers, buyers, slotCounts: [12, 11], floor: 6 });
    expect(report.scenarios[1].totalMeetings).toBeLessThanOrEqual(
      report.scenarios[0].totalMeetings,
    );
  });

  it('reports per-supplier spread and below-floor count', () => {
    const report = buildCapacityReport({ suppliers, buyers, slotCounts: [12], floor: 6 });
    const s = report.scenarios[0];
    expect(s.minPerSupplier).toBeLessThanOrEqual(s.meanPerSupplier);
    expect(s.meanPerSupplier).toBeLessThanOrEqual(s.maxPerSupplier);
    expect(s.suppliersBelowFloor).toBe(0);
  });

  it('counts below-floor suppliers when forms were too sparse', () => {
    const thin = [
      makeSupplier({ id: 's1', rankedPreferences: [{ buyerId: 'b1', rank: 1 }] }),
    ];
    const report = buildCapacityReport({ suppliers: thin, buyers, slotCounts: [12], floor: 6 });
    expect(report.scenarios[0].suppliersBelowFloor).toBe(1);
  });

  it('reports rank-1 and rank-2 honoured against requested', () => {
    const report = buildCapacityReport({ suppliers, buyers, slotCounts: [12], floor: 6 });
    const s = report.scenarios[0];
    expect(s.rank1Requested).toBe(18);
    expect(s.rank1Honored).toBeLessThanOrEqual(s.rank1Requested);
    expect(s.rank2Requested).toBe(18);
  });

  it('handles an empty roster without dividing by zero', () => {
    const report = buildCapacityReport({ suppliers: [], buyers: [], slotCounts: [12], floor: 6 });
    expect(report.scenarios[0].totalMeetings).toBe(0);
    expect(report.scenarios[0].meanPerSupplier).toBe(0);
  });
});
