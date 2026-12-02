import { describe, it, expect } from 'vitest';
import {
  MAX_RANK,
  WILLING_VALUE,
  preferenceValue,
  deriveLegacyPreferenceFields,
  hasRankedPreferences,
  rankedFormGuidance,
} from './rankedPreferences';
import { makeSupplier } from './__testHelpers';

describe('preferenceValue', () => {
  it('scores rank r as 6 - r', () => {
    expect(preferenceValue(1)).toBe(5);
    expect(preferenceValue(2)).toBe(4);
    expect(preferenceValue(3)).toBe(3);
    expect(preferenceValue(4)).toBe(2);
    expect(preferenceValue(5)).toBe(1);
  });

  it('scores an unranked (willing) preference at 0.5', () => {
    expect(preferenceValue(undefined)).toBe(WILLING_VALUE);
    expect(WILLING_VALUE).toBe(0.5);
  });

  it('keeps every ranked pair strictly above every willing pair', () => {
    expect(preferenceValue(MAX_RANK)).toBeGreaterThan(preferenceValue(undefined));
  });
});

describe('deriveLegacyPreferenceFields', () => {
  it('maps ranked preferences onto include semantics so hard-exclude is free', () => {
    const result = deriveLegacyPreferenceFields([
      { buyerId: 'b1', rank: 1 },
      { buyerId: 'b2' },
    ]);
    expect(result).toEqual({ preference: 'include', preferenceList: ['b1', 'b2'] });
  });

  it('produces an empty include list when nothing was selected', () => {
    expect(deriveLegacyPreferenceFields([])).toEqual({
      preference: 'include',
      preferenceList: [],
    });
  });
});

describe('hasRankedPreferences', () => {
  it('is false when absent or empty', () => {
    expect(hasRankedPreferences(makeSupplier())).toBe(false);
    expect(hasRankedPreferences(makeSupplier({ rankedPreferences: [] }))).toBe(false);
  });

  it('is true when at least one preference exists', () => {
    expect(
      hasRankedPreferences(makeSupplier({ rankedPreferences: [{ buyerId: 'b1', rank: 1 }] })),
    ).toBe(true);
  });
});

describe('rankedFormGuidance', () => {
  it('describes the Dec 10 event accurately: 18 suppliers, 15 buyers, 12 slots', () => {
    expect(rankedFormGuidance(18, 15, 12)).toEqual({
      expectedMin: 8,
      expectedMax: 10,
      minSelections: 8,
      rankDepth: 5,
    });
  });

  it('never asks for more selections than there are buyers', () => {
    expect(rankedFormGuidance(3, 4, 6).minSelections).toBeLessThanOrEqual(4);
  });

  it('never inverts the expected range, even when raw per-supplier capacity exceeds buyerCount', () => {
    const guidance = rankedFormGuidance(3, 4, 6);
    expect(guidance.expectedMin).toBeLessThanOrEqual(guidance.expectedMax);
    expect(guidance).toEqual({
      expectedMin: 3,
      expectedMax: 4,
      minSelections: 4,
      rankDepth: 4,
    });
  });

  it('caps rankDepth at buyerCount when there are fewer buyers than MAX_RANK', () => {
    const guidance = rankedFormGuidance(5, 3, 4);
    expect(guidance.rankDepth).toBe(3);
  });
});
