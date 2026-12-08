import { describe, it, expect } from 'vitest';
import { selectMeetingPairs } from './selectMeetingPairs';
import { makeSupplier, makeBuyer } from './__testHelpers';
import type { Supplier, BuyerPreference } from '../types';

/** A supplier who returned a form. */
function responder(id: string, prefs: BuyerPreference[]): Supplier {
  return makeSupplier({ id, companyName: id, rankedPreferences: prefs });
}
/** A supplier flagged by the admin as "no form returned - fill gaps". */
function flagged(id: string, prefs?: BuyerPreference[]): Supplier {
  return makeSupplier({
    id,
    companyName: id,
    allowGapFill: true,
    ...(prefs ? { rankedPreferences: prefs } : {}),
  });
}
/** A supplier who returned nothing and was NOT flagged. */
function silent(id: string): Supplier {
  return makeSupplier({ id, companyName: id });
}
const ranked = (...ids: string[]): BuyerPreference[] =>
  ids.map((buyerId, i) => ({ buyerId, rank: i + 1 }));
const buyersUpTo = (n: number) => Array.from({ length: n }, (_, i) => makeBuyer(`b${i + 1}`));
const keySet = (pairs: Array<{ supplierId: string; buyerId: string }>) =>
  pairs.map(p => `${p.supplierId}|${p.buyerId}`).sort();

describe('selectMeetingPairs - gap-fill (Phase C)', () => {
  it('leaves an unflagged non-returner with zero meetings', () => {
    // Locks in the default: gap-fill is never inferred from absent form data.
    const { selected, diagnostics } = selectMeetingPairs({
      suppliers: [silent('s1')],
      buyers: buyersUpTo(5),
      slotCount: 12,
      floor: 6,
    });
    expect(selected).toHaveLength(0);
    expect(diagnostics.perSupplier[0].population).toBe('unscheduled');
  });

  it('fills a flagged non-returner up to the slot count', () => {
    const { selected } = selectMeetingPairs({
      suppliers: [flagged('s1')],
      buyers: buyersUpTo(15),
      slotCount: 12,
      floor: 6,
    });
    expect(selected).toHaveLength(12);
    expect(selected.every(p => p.tier === 'fill')).toBe(true);
  });

  it('never lets a flagged supplier exceed the slot count', () => {
    const { selected } = selectMeetingPairs({
      suppliers: [flagged('s1')],
      buyers: buyersUpTo(20),
      slotCount: 3,
      floor: 6,
    });
    expect(selected).toHaveLength(3);
  });

  it('never lets a buyer exceed the slot count via gap-fill', () => {
    const { selected } = selectMeetingPairs({
      suppliers: [flagged('s1'), flagged('s2'), flagged('s3')],
      buyers: [makeBuyer('b1')],
      slotCount: 2,
      floor: 6,
    });
    expect(selected).toHaveLength(2);
    expect(selected.every(p => p.buyerId === 'b1')).toBe(true);
  });

  it('never produces a duplicate pair when a flagged supplier also ranked a buyer', () => {
    // assignPairsToSlots throws on a duplicate pair, so this is load-bearing.
    const { selected } = selectMeetingPairs({
      suppliers: [flagged('s1', ranked('b1'))],
      buyers: buyersUpTo(3),
      slotCount: 12,
      floor: 6,
    });
    expect(keySet(selected)).toEqual(['s1|b1', 's1|b2', 's1|b3']);
    expect(selected.filter(p => p.supplierId === 's1' && p.buyerId === 'b1')).toHaveLength(1);
  });

  it('never displaces a preference meeting', () => {
    // One slot, one buyer. The responder asked for b1; the flagged supplier
    // did not ask for anything. The responder must win.
    const { selected } = selectMeetingPairs({
      suppliers: [responder('s1', ranked('b1')), flagged('s2')],
      buyers: [makeBuyer('b1')],
      slotCount: 1,
      floor: 0,
    });
    expect(selected).toHaveLength(1);
    expect(selected[0]).toMatchObject({ supplierId: 's1', buyerId: 'b1', tier: 'ranked' });
  });

  it('tags pairs with the tier they came from', () => {
    const { selected } = selectMeetingPairs({
      suppliers: [responder('s1', [{ buyerId: 'b1', rank: 1 }, { buyerId: 'b2' }]), flagged('s2')],
      buyers: buyersUpTo(2),
      slotCount: 12,
      floor: 6,
    });
    const tierOf = (sid: string, bid: string) =>
      selected.find(p => p.supplierId === sid && p.buyerId === bid)?.tier;
    expect(tierOf('s1', 'b1')).toBe('ranked');
    expect(tierOf('s1', 'b2')).toBe('willing');
    expect(tierOf('s2', 'b1')).toBe('fill');
  });

  it('tops up a flagged supplier who also returned a form, keeping every ranked pair', () => {
    const { selected, diagnostics } = selectMeetingPairs({
      suppliers: [flagged('s1', ranked('b1', 'b2'))],
      buyers: buyersUpTo(5),
      slotCount: 12,
      floor: 6,
    });
    expect(selected.filter(p => p.tier === 'ranked')).toHaveLength(2);
    expect(selected).toHaveLength(5);
    expect(diagnostics.perSupplier[0].fillCount).toBe(3);
    expect(diagnostics.perSupplier[0].population).toBe('gap-fill');
  });

  it('serves the most-constrained flagged supplier first when options are scarce', () => {
    // Found by exhaustive random search: the one configuration shape in ~3600
    // where dropping the optionCount primary sort key loses a meeting (11
    // instead of 12). Serving a flexible flagged supplier before a constrained
    // one lets it consume the constrained one's last remaining buyer.
    //
    // This test is load-bearing: comment out the optionCount line in Phase C
    // and it goes red. Keep it.
    const { selected } = selectMeetingPairs({
      suppliers: [
        flagged('s1'),
        responder('s2', [{ buyerId: 'b3', rank: 2 }]),
        flagged('s3', [{ buyerId: 'b3' }]),
        flagged('s4', [{ buyerId: 'b2' }, { buyerId: 'b4', rank: 4 }]),
        flagged('s5', [{ buyerId: 'b1' }, { buyerId: 'b4' }]),
      ],
      buyers: buyersUpTo(4),
      slotCount: 3,
      floor: 0,
    });
    expect(selected).toHaveLength(12);
    // Sanity: the cap still holds on both sides.
    const perBuyer = new Map<string, number>();
    for (const p of selected) perBuyer.set(p.buyerId, (perBuyer.get(p.buyerId) ?? 0) + 1);
    expect([...perBuyer.values()].every(n => n <= 3)).toBe(true);
  });

  it('is deterministic regardless of input ordering, with flagged suppliers present', () => {
    const a = selectMeetingPairs({
      suppliers: [responder('s1', ranked('b1', 'b2')), flagged('s2'), silent('s3')],
      buyers: [makeBuyer('b1'), makeBuyer('b2'), makeBuyer('b3')],
      slotCount: 3,
      floor: 2,
    });
    const b = selectMeetingPairs({
      suppliers: [flagged('s2'), silent('s3'), responder('s1', ranked('b2', 'b1'))],
      buyers: [makeBuyer('b3'), makeBuyer('b1'), makeBuyer('b2')],
      slotCount: 3,
      floor: 2,
    });
    expect(keySet(a.selected)).toEqual(keySet(b.selected));
  });

  it('reports all three populations and reconciles the counts', () => {
    const suppliers = [
      responder('r1', ranked('b1', 'b2')),
      responder('r2', ranked('b1')),
      flagged('f1'),
      silent('u1'),
      silent('u2'),
    ];
    const { diagnostics } = selectMeetingPairs({
      suppliers,
      buyers: buyersUpTo(4),
      slotCount: 12,
      floor: 6,
    });
    expect(diagnostics.populationCounts).toEqual({
      responder: 2,
      'gap-fill': 1,
      unscheduled: 2,
    });
    const sum = Object.values(diagnostics.populationCounts).reduce((a, c) => a + c, 0);
    expect(sum).toBe(suppliers.length);
    const byId = (id: string) => diagnostics.perSupplier.find(d => d.supplierId === id)!;
    expect(byId('u1').selectedCount).toBe(0);
    expect(byId('f1').fillCount).toBe(4);
    expect(byId('r1').fillCount).toBe(0);
    expect(diagnostics.totalFill).toBe(4);
  });

  it('reports zero, not undefined, for an absent population', () => {
    const { diagnostics } = selectMeetingPairs({
      suppliers: [responder('r1', ranked('b1'))],
      buyers: buyersUpTo(1),
      slotCount: 12,
      floor: 6,
    });
    expect(diagnostics.populationCounts['gap-fill']).toBe(0);
    expect(diagnostics.populationCounts.unscheduled).toBe(0);
  });

  it('models the real event with three flagged non-returners', () => {
    const buyers = buyersUpTo(15);
    const responders = Array.from({ length: 15 }, (_, i) =>
      responder(`r${i + 1}`, [
        ...ranked('b1', 'b2', 'b3', 'b4', 'b5'),
        ...['b6', 'b7', 'b8'].map(buyerId => ({ buyerId })),
      ]),
    );
    const suppliers = [...responders, flagged('f1'), flagged('f2'), flagged('f3')];
    const { selected, diagnostics } = selectMeetingPairs({
      suppliers,
      buyers,
      slotCount: 12,
      floor: 6,
    });

    // The 15 responders are eligible only for b1..b8, and their demand
    // (15 x 8 = 120) exceeds those buyers' capacity (8 x 12 = 96), so b1..b8
    // end up fully saturated. A supplier can meet any given buyer only once,
    // so each flagged supplier's ceiling is the number of buyers with capacity
    // left -- b9..b15, i.e. 7 -- NOT the 12-slot cap. Gap-fill is bounded by
    // available BUYERS, not by available slots.
    for (const id of ['f1', 'f2', 'f3']) {
      expect(diagnostics.perSupplier.find(d => d.supplierId === id)!.selectedCount).toBe(7);
    }
    expect(diagnostics.totalFill).toBe(21);
    // Responders kept every meeting they could have had.
    expect(selected.filter(p => p.tier !== 'fill')).toHaveLength(96);
    // No participant over the cap -- the precondition assignPairsToSlots needs.
    const perBuyer = new Map<string, number>();
    const perSupplier = new Map<string, number>();
    for (const p of selected) {
      perBuyer.set(p.buyerId, (perBuyer.get(p.buyerId) ?? 0) + 1);
      perSupplier.set(p.supplierId, (perSupplier.get(p.supplierId) ?? 0) + 1);
    }
    expect([...perBuyer.values()].every(n => n <= 12)).toBe(true);
    expect([...perSupplier.values()].every(n => n <= 12)).toBe(true);
    // No duplicate pairs.
    expect(new Set(keySet(selected)).size).toBe(selected.length);
  });
});

describe('selectMeetingPairs - per-supplier slot caps', () => {
  it('caps a supplier at the number of slots it can actually attend', () => {
    // A supplier available for only 4 of 12 slots must not be given 12
    // meetings; the extra ones could never be placed inside their window.
    const { diagnostics } = selectMeetingPairs({
      suppliers: [responder('tight', ranked('b1', 'b2', 'b3', 'b4', 'b5'))],
      buyers: buyersUpTo(10),
      slotCount: 12,
      floor: 6,
      allowedSlotsBySupplier: new Map([['tight', 4]]),
    });
    expect(diagnostics.perSupplier[0].selectedCount).toBe(4);
  });

  it('leaves suppliers absent from the map capped at slotCount', () => {
    const { diagnostics } = selectMeetingPairs({
      suppliers: [
        responder('tight', ranked('b1', 'b2', 'b3', 'b4', 'b5')),
        responder('free', ranked('b1', 'b2', 'b3', 'b4', 'b5')),
      ],
      buyers: buyersUpTo(10),
      slotCount: 12,
      floor: 0,
      allowedSlotsBySupplier: new Map([['tight', 2]]),
    });
    const by = (id: string) => diagnostics.perSupplier.find(d => d.supplierId === id)!;
    expect(by('tight').selectedCount).toBe(2);
    expect(by('free').selectedCount).toBe(5);
  });

  it('behaves exactly as before when no map is given', () => {
    const input = {
      suppliers: [responder('s1', ranked('b1', 'b2', 'b3'))],
      buyers: buyersUpTo(5),
      slotCount: 12,
      floor: 6,
    };
    const withoutMap = selectMeetingPairs(input);
    const withEmptyMap = selectMeetingPairs({ ...input, allowedSlotsBySupplier: new Map() });
    expect(keySet(withEmptyMap.selected)).toEqual(keySet(withoutMap.selected));
  });
});
