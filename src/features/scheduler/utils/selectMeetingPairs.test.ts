import { describe, it, expect } from 'vitest';
import { selectMeetingPairs } from './selectMeetingPairs';
import { makeSupplier, makeBuyer } from './__testHelpers';
import type { Supplier, BuyerPreference } from '../types';

function sup(id: string, prefs: BuyerPreference[]): Supplier {
  return makeSupplier({ id, companyName: id, rankedPreferences: prefs });
}
const ranked = (...ids: string[]): BuyerPreference[] =>
  ids.map((buyerId, i) => ({ buyerId, rank: i + 1 }));
const willing = (...ids: string[]): BuyerPreference[] => ids.map(buyerId => ({ buyerId }));

describe('selectMeetingPairs', () => {
  it('never selects a buyer the supplier did not mark (hard exclude)', () => {
    const buyers = ['b1', 'b2', 'b3'].map(id => makeBuyer(id));
    const { selected } = selectMeetingPairs({
      suppliers: [sup('s1', ranked('b1'))],
      buyers,
      slotCount: 12,
      floor: 6,
    });
    expect(selected.map(p => p.buyerId)).toEqual(['b1']);
  });

  it('ignores preferences naming a buyer that does not exist', () => {
    const { selected } = selectMeetingPairs({
      suppliers: [sup('s1', ranked('ghost', 'b1'))],
      buyers: [makeBuyer('b1')],
      slotCount: 12,
      floor: 6,
    });
    expect(selected.map(p => p.buyerId)).toEqual(['b1']);
  });

  it('caps every supplier at the slot count', () => {
    const buyers = ['b1', 'b2', 'b3', 'b4'].map(id => makeBuyer(id));
    const { selected } = selectMeetingPairs({
      suppliers: [sup('s1', willing('b1', 'b2', 'b3', 'b4'))],
      buyers,
      slotCount: 2,
      floor: 6,
    });
    expect(selected).toHaveLength(2);
  });

  it('caps every buyer at the slot count', () => {
    const suppliers = ['s1', 's2', 's3'].map(id => sup(id, ranked('b1')));
    const { selected } = selectMeetingPairs({
      suppliers,
      buyers: [makeBuyer('b1')],
      slotCount: 2,
      floor: 6,
    });
    expect(selected).toHaveLength(2);
    expect(selected.every(p => p.buyerId === 'b1')).toBe(true);
  });

  it('caps a supplier at slotCount via Phase B, past the fairness floor', () => {
    // floor (2) is BELOW slotCount (4) here, deliberately the opposite of a
    // "slotCount below floor" arrangement: whenever slotCount < floor,
    // effectiveFloor = Math.min(floor, slotCount) collapses to slotCount by
    // construction, so a regression that dropped the slotCount check from
    // canTake entirely would still land on the same selectedCount and the
    // test would prove nothing. With floor < slotCount instead, Phase A
    // stops the supplier at 2 (the floor), and Phase B must then carry it
    // from 2 up to 4 and no further, even though it has 6 eligible,
    // uncontested buyers available. If the supplierLoad < slotCount check
    // in canTake were removed, Phase B would keep going and the supplier
    // would end up with all 6.
    const buyers = Array.from({ length: 6 }, (_, i) => makeBuyer(`b${i + 1}`));
    const { selected, diagnostics } = selectMeetingPairs({
      suppliers: [sup('s1', willing(...buyers.map(b => b.id)))],
      buyers,
      slotCount: 4,
      floor: 2,
    });
    expect(selected).toHaveLength(4);
    expect(diagnostics.perSupplier[0].selectedCount).toBe(4);
    expect(diagnostics.perSupplier[0].belowFloor).toBe(false);
  });

  it('prefers rank 1 over rank 5 when a buyer is contested', () => {
    const { selected } = selectMeetingPairs({
      suppliers: [sup('s1', ranked('b1')), sup('s2', [{ buyerId: 'b1', rank: 5 }])],
      buyers: [makeBuyer('b1')],
      slotCount: 1,
      floor: 0,
    });
    expect(selected).toHaveLength(1);
    expect(selected[0].supplierId).toBe('s1');
  });

  it('prefers any ranked pair over any willing pair', () => {
    const { selected } = selectMeetingPairs({
      suppliers: [sup('s1', willing('b1')), sup('s2', [{ buyerId: 'b1', rank: 5 }])],
      buyers: [makeBuyer('b1')],
      slotCount: 1,
      floor: 0,
    });
    expect(selected[0].supplierId).toBe('s2');
  });

  it('does not starve a sparse supplier: most-constrained goes first', () => {
    // s2 can only ever meet b1. s1 has alternatives. The floor pass must not
    // let s1 take b1's only slot.
    const { selected } = selectMeetingPairs({
      suppliers: [sup('s1', ranked('b1', 'b2')), sup('s2', ranked('b1'))],
      buyers: [makeBuyer('b1'), makeBuyer('b2')],
      slotCount: 1,
      floor: 1,
    });
    expect(selected).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ supplierId: 's2', buyerId: 'b1' }),
        expect.objectContaining({ supplierId: 's1', buyerId: 'b2' }),
      ]),
    );
  });

  it('reaches the floor for everyone when capacity allows', () => {
    const buyers = ['b1', 'b2', 'b3'].map(id => makeBuyer(id));
    const suppliers = ['s1', 's2', 's3'].map(id => sup(id, ranked('b1', 'b2', 'b3')));
    const { diagnostics } = selectMeetingPairs({ suppliers, buyers, slotCount: 3, floor: 3 });
    expect(diagnostics.perSupplier.every(d => d.selectedCount === 3)).toBe(true);
    expect(diagnostics.perSupplier.some(d => d.belowFloor)).toBe(false);
    expect(diagnostics.totalSelected).toBe(9);
  });

  it('reports below-floor suppliers when hard exclude leaves too few options', () => {
    const buyers = ['b1', 'b2', 'b3'].map(id => makeBuyer(id));
    const { diagnostics } = selectMeetingPairs({
      suppliers: [sup('s1', ranked('b1'))],
      buyers,
      slotCount: 12,
      floor: 6,
    });
    const d = diagnostics.perSupplier[0];
    expect(d.selectedCount).toBe(1);
    expect(d.eligibleCount).toBe(1);
    expect(d.belowFloor).toBe(true);
  });

  it('counts honoured vs requested per rank tier', () => {
    const { diagnostics } = selectMeetingPairs({
      suppliers: [sup('s1', ranked('b1')), sup('s2', ranked('b1'))],
      buyers: [makeBuyer('b1')],
      slotCount: 1,
      floor: 0,
    });
    expect(diagnostics.rankHonored[1]).toEqual({ honored: 1, requested: 2 });
  });

  it('is deterministic across repeated runs', () => {
    const buyers = ['b1', 'b2', 'b3', 'b4'].map(id => makeBuyer(id));
    const suppliers = ['s1', 's2', 's3'].map(id => sup(id, ranked('b1', 'b2', 'b3', 'b4')));
    const input = { suppliers, buyers, slotCount: 4, floor: 2 };
    const a = selectMeetingPairs(input).selected;
    const b = selectMeetingPairs(input).selected;
    expect(a).toEqual(b);
  });

  it('is deterministic regardless of array/list ordering (same logical input)', () => {
    // Calling the function twice on the identical input object (above) only
    // catches Math.random / Date.now style nondeterminism. It sails right
    // through dependence on Map/object iteration order or an unstable sort
    // comparator, because those are deterministic for a given argument
    // order too. This test keeps the buyerId -> rank mapping identical per
    // supplier but reorders the suppliers array, the buyers array, and each
    // supplier's rankedPreferences list, and checks the result is the same
    // SET of pairs (order of discovery may legitimately differ).
    const buyerIds = ['b1', 'b2', 'b3', 'b4'];
    const supplierIds = ['s1', 's2', 's3'];
    const prefsFor = () => ranked(...buyerIds);

    const baseline = selectMeetingPairs({
      suppliers: supplierIds.map(id => sup(id, prefsFor())),
      buyers: buyerIds.map(id => makeBuyer(id)),
      slotCount: 4,
      floor: 2,
    }).selected;

    const reorderedBuyerIds = [...buyerIds].reverse();
    const reorderedSupplierIds = [supplierIds[2], supplierIds[0], supplierIds[1]];

    const reordered = selectMeetingPairs({
      suppliers: reorderedSupplierIds.map(id => sup(id, [...prefsFor()].reverse())),
      buyers: reorderedBuyerIds.map(id => makeBuyer(id)),
      slotCount: 4,
      floor: 2,
    }).selected;

    const toKeySet = (pairs: { supplierId: string; buyerId: string }[]) =>
      pairs.map(p => `${p.supplierId}|${p.buyerId}`).sort();
    expect(toKeySet(reordered)).toEqual(toKeySet(baseline));
  });

  it('never selects the same pair twice, even if the form repeats a buyer', () => {
    const { selected } = selectMeetingPairs({
      suppliers: [sup('s1', [{ buyerId: 'b1', rank: 1 }, { buyerId: 'b1', rank: 2 }])],
      buyers: [makeBuyer('b1')],
      slotCount: 12,
      floor: 6,
    });
    expect(selected).toHaveLength(1);
  });

  it('models the real event: 18 suppliers, 15 buyers, 12 slots', () => {
    const buyers = Array.from({ length: 15 }, (_, i) => makeBuyer(`b${i + 1}`));
    const suppliers = Array.from({ length: 18 }, (_, i) =>
      sup(`s${i + 1}`, [
        ...ranked(...buyers.slice(0, 5).map(b => b.id)),
        ...willing(...buyers.slice(5, 13).map(b => b.id)),
      ]),
    );
    const { selected, diagnostics } = selectMeetingPairs({
      suppliers,
      buyers,
      slotCount: 12,
      floor: 6,
    });

    // True ceiling: only b1-b13 ever appear in any supplier's preferences
    // (slice(0,5) ranked + slice(5,13) willing = b1..b13); b14 and b15 are on
    // nobody's form, so the cap is min(18 suppliers, 13 eligible buyers) x 12
    // slots = 156, not the naive 18x15 or 12x15 pairing counts. Verified
    // empirically at exactly 156 for this fixture; the lower bound guards
    // against a regression (e.g. Phase B silently selecting nothing) that
    // would leave the selection stuck at the floor alone (18 x 6 = 108).
    expect(selected.length).toBeLessThanOrEqual(156);
    expect(selected.length).toBeGreaterThanOrEqual(150);
    // Every supplier should clear the floor given 13 eligible buyers each,
    // and none may exceed the slot count.
    const perSupplier = new Map<string, number>();
    for (const p of selected) perSupplier.set(p.supplierId, (perSupplier.get(p.supplierId) ?? 0) + 1);
    expect(diagnostics.perSupplier.every(d => d.selectedCount >= 6)).toBe(true);
    expect([...perSupplier.values()].every(n => n <= 12)).toBe(true);
    // No buyer may be over the slot count.
    const perBuyer = new Map<string, number>();
    for (const p of selected) perBuyer.set(p.buyerId, (perBuyer.get(p.buyerId) ?? 0) + 1);
    expect([...perBuyer.values()].every(n => n <= 12)).toBe(true);
  });

  it('does not throw on an out-of-range rank from unvalidated imported data', () => {
    // The Excel import path validates ranks, but a project restored via
    // importProjectFromJSON on the Backup page is only type-asserted, not
    // validated -- so rank: 0 or rank: 7 (outside 1..MAX_RANK) can reach here.
    // rankHonored is pre-populated only for 1..MAX_RANK, so indexing it with
    // an out-of-range rank must not throw.
    expect(() =>
      selectMeetingPairs({
        suppliers: [
          sup('s1', [
            { buyerId: 'b1', rank: 0 },
            { buyerId: 'b2', rank: 7 },
          ]),
        ],
        buyers: [makeBuyer('b1'), makeBuyer('b2')],
        slotCount: 12,
        floor: 6,
      }),
    ).not.toThrow();
  });
});
