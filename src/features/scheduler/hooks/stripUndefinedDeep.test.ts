import { describe, it, expect } from 'vitest';
import { stripUndefinedDeep } from './useFirebaseSync';

describe('stripUndefinedDeep', () => {
  it('drops keys whose value is undefined', () => {
    const out = stripUndefinedDeep({ a: 1, b: undefined, c: 'x' });
    expect(Object.prototype.hasOwnProperty.call(out, 'b')).toBe(false);
    expect(out).toEqual({ a: 1, c: 'x' });
  });

  it('preserves falsy values that Firestore accepts', () => {
    const out = stripUndefinedDeep({ f: false, z: 0, e: '', n: null });
    expect(out).toEqual({ f: false, z: 0, e: '', n: null });
    expect(Object.prototype.hasOwnProperty.call(out, 'n')).toBe(true);
  });

  it('recurses into arrays of objects — the roster-import case', () => {
    // ParticipantsPanel writes `selectedDays: undefined` for every supplier
    // without specific days, which fails the whole Firestore write.
    const suppliers = [
      { id: 's1', selectedDays: undefined, availableFrom: undefined },
      { id: 's2', selectedDays: ['2026-12-10'] },
    ];
    const out = stripUndefinedDeep(suppliers);
    expect(Object.prototype.hasOwnProperty.call(out[0], 'selectedDays')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(out[0], 'availableFrom')).toBe(false);
    expect(out[1].selectedDays).toEqual(['2026-12-10']);
  });

  it('recurses into nested objects', () => {
    const out = stripUndefinedDeep({ a: { b: { c: undefined, d: 2 } } });
    expect(out).toEqual({ a: { b: { d: 2 } } });
  });

  it('preserves Date instances rather than walking into them', () => {
    const d = new Date('2026-12-10T10:00:00.000Z');
    const out = stripUndefinedDeep({ when: d });
    expect(out.when).toBeInstanceOf(Date);
    expect(out.when.getTime()).toBe(d.getTime());
  });

  it('leaves primitives and empty collections alone', () => {
    expect(stripUndefinedDeep(5)).toBe(5);
    expect(stripUndefinedDeep('s')).toBe('s');
    expect(stripUndefinedDeep(null)).toBe(null);
    expect(stripUndefinedDeep([])).toEqual([]);
    expect(stripUndefinedDeep({})).toEqual({});
  });
});
