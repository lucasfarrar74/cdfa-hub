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

    // Capacity ceiling is 12 x 15 = 180; selection must not exceed it.
    expect(selected.length).toBeLessThanOrEqual(180);
    // Every supplier should clear the floor given 13 eligible buyers each.
    expect(diagnostics.perSupplier.every(d => d.selectedCount >= 6)).toBe(true);
    // No buyer may be over the slot count.
    const perBuyer = new Map<string, number>();
    for (const p of selected) perBuyer.set(p.buyerId, (perBuyer.get(p.buyerId) ?? 0) + 1);
    expect([...perBuyer.values()].every(n => n <= 12)).toBe(true);
  });
});
