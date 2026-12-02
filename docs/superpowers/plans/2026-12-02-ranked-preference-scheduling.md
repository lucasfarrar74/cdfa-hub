# Ranked-Preference Scheduling Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an opt-in `ranked` scheduling mode driven by supplier rank-order preferences, so an oversubscribed event cuts the *right* 40% of meetings instead of an arbitrary 40%.

**Architecture:** Two independent pure stages. Stage 1 selects which meetings happen (floor first, then by rank value), capping every supplier *and* buyer at the slot count. Stage 2 lays the selection out in time via constructive König edge-colouring, which cannot fail given that cap — so double-booking becomes impossible by construction rather than detected and repaired. A new Excel form collects the rankings. The three existing strategies are not touched.

**Tech Stack:** React 19, TypeScript 5.9 (strict, `verbatimModuleSyntax`), Vite 7, Tailwind 4, Vitest, `xlsx` (SheetJS CE), `jszip`.

**Spec:** [`docs/superpowers/specs/2026-12-02-ranked-preference-scheduling-design.md`](../specs/2026-12-02-ranked-preference-scheduling-design.md)

## Global Constraints

- **Target event: Thursday 2026-12-10, 10:00–13:00. 18 suppliers, 15 buyers — all fixed.** 15-minute slots = 12 meeting slots. Capacity 180 against 270 possible pairings.
- **Tasks 1–4 must ship today (2026-12-02)** so forms reach 18 suppliers. Hard deadline for returned forms: **Mon 2026-12-07 EOD**.
- **Do not modify** `efficient`, `spaced` or `equitable` behaviour. Their output must stay byte-identical.
- **Do not remove** the three existing integrity defences (write-time guards in `ScheduleContext.tsx`, remote-snapshot check in `useFirebaseSync.ts`, `ScheduleIntegrityBanner.tsx`). They remain as backstop.
- **Do not modify** `generatePreferenceWorkbook` or `parsePreferenceWorkbook` behaviour — ranked forms get separate functions.
- TypeScript strict mode: `noUnusedLocals`, `noUnusedParameters`. Type-only imports **must** use `import type`.
- Scoring is fixed: rank *r* → `6 - r` (rank 1 = 5.0 … rank 5 = 1.0); willing = 0.5; unmarked = **ineligible, never scheduled**.
- Default fairness floor = **6**. Max rank = **5**.
- Every task ends with `npx vitest run` green and `npm run build` clean.
- Deploy: `git push origin master` auto-deploys to Vercel. A change is not done until pushed.

---

### Task 1: Types and scoring foundation

**Files:**
- Modify: `src/features/scheduler/types/index.ts` (add to `Supplier`, `SchedulingStrategy`, `EventConfig`, `Project`)
- Create: `src/features/scheduler/utils/rankedPreferences.ts`
- Test: `src/features/scheduler/utils/rankedPreferences.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `BuyerPreference` type; `Supplier.rankedPreferences?: BuyerPreference[]`; `SchedulingStrategy` member `'ranked'`; `EventConfig.fairnessFloor?: number`; `MAX_RANK`, `WILLING_VALUE`, `DEFAULT_FAIRNESS_FLOOR`, `RankedFormGuidance`, `preferenceValue(rank?: number): number`, `deriveLegacyPreferenceFields(prefs: BuyerPreference[])`, `hasRankedPreferences(s: Supplier): boolean`, `rankedFormGuidance(supplierCount, buyerCount, slotCount): RankedFormGuidance`.

**Deviation from spec §5:** the spec adds `Project.preferenceMode?: 'classic' | 'ranked'` to gate the ranked UI. This plan omits it and derives ranked mode from `suppliers.some(hasRankedPreferences)` instead (Task 10). Reason: a stored mode flag is a switch the operator can forget to flip, which would silently show classic controls for ranked data four days before the event. Derivation cannot fall out of sync. Nothing else in the spec depends on the field.

- [ ] **Step 1: Write the failing test**

Create `src/features/scheduler/utils/rankedPreferences.test.ts`:

```ts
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
    });
  });

  it('never asks for more selections than there are buyers', () => {
    expect(rankedFormGuidance(3, 4, 6).minSelections).toBeLessThanOrEqual(4);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/features/scheduler/utils/rankedPreferences.test.ts`
Expected: FAIL — cannot resolve `./rankedPreferences`.

- [ ] **Step 3: Add the type changes**

In `src/features/scheduler/types/index.ts`, add after the `Buyer` interface (around line 39):

```ts
/** One buyer a supplier selected on a ranked preference form. */
export interface BuyerPreference {
  buyerId: string;
  /** 1..MAX_RANK, lower = higher priority. Absent means the "also willing" tier. */
  rank?: number;
}
```

In `Supplier` (after `availableTo`, around line 28), add:

```ts
  /**
   * Ranked + "also willing" buyer selections from a ranked preference form.
   * A buyer absent from this list is a HARD EXCLUDE and is never scheduled.
   * When set, `preference`/`preferenceList` are derived via
   * deriveLegacyPreferenceFields() so existing consumers keep working.
   */
  rankedPreferences?: BuyerPreference[];
```

Change `SchedulingStrategy` (line 43) to:

```ts
export type SchedulingStrategy = 'efficient' | 'spaced' | 'equitable' | 'ranked';
```

In `EventConfig` (after `candidateCount`, around line 98), add:

```ts
  /** Minimum meetings per supplier the 'ranked' strategy aims for. Default 6. */
  fairnessFloor?: number;
```

- [ ] **Step 4: Write the implementation**

Create `src/features/scheduler/utils/rankedPreferences.ts`:

```ts
import type { Supplier, BuyerPreference, PreferenceType } from '../types';

/** Highest rank number a supplier may assign (1 = best, MAX_RANK = worst ranked). */
export const MAX_RANK = 5;

/** Score for a selected-but-unranked ("also willing") buyer. */
export const WILLING_VALUE = 0.5;

/** Minimum meetings per supplier the ranked strategy aims for. */
export const DEFAULT_FAIRNESS_FLOOR = 6;

/**
 * Score a preference. Rank r scores 6 - r, so rank 1 = 5 and rank 5 = 1.
 * An unranked ("also willing") preference scores WILLING_VALUE, which is
 * strictly below every ranked value.
 */
export function preferenceValue(rank?: number): number {
  if (rank == null) return WILLING_VALUE;
  return MAX_RANK + 1 - rank;
}

/**
 * Project ranked preferences onto the legacy preference fields.
 *
 * Always 'include', which is deliberate: hard-exclude semantics then fall out
 * of the already-tested `include` branch of canSupplierMeetBuyer() and friends,
 * so no existing consumer needs to change.
 */
export function deriveLegacyPreferenceFields(prefs: BuyerPreference[]): {
  preference: PreferenceType;
  preferenceList: string[];
} {
  return {
    preference: 'include',
    preferenceList: prefs.map(p => p.buyerId),
  };
}

export function hasRankedPreferences(supplier: Supplier): boolean {
  return !!supplier.rankedPreferences && supplier.rankedPreferences.length > 0;
}

/**
 * Event-specific guidance text numbers for the ranked form. Computed rather
 * than hardcoded so the form stays accurate for any event shape.
 */
export interface RankedFormGuidance {
  expectedMin: number;
  expectedMax: number;
  minSelections: number;
}

export function rankedFormGuidance(
  supplierCount: number,
  buyerCount: number,
  slotCount: number,
): RankedFormGuidance {
  const capacity = slotCount * Math.min(supplierCount, buyerCount);
  const perSupplier = supplierCount > 0 ? capacity / supplierCount : 0;
  return {
    expectedMin: Math.max(1, Math.floor(perSupplier * 0.85)),
    expectedMax: Math.min(buyerCount, Math.ceil(perSupplier)),
    minSelections: Math.min(buyerCount, MAX_RANK + 3),
  };
}
```

- [ ] **Step 5: Run the tests and the build**

Run: `npx vitest run src/features/scheduler/utils/rankedPreferences.test.ts`
Expected: PASS (11 tests).

Run: `npx vitest run`
Expected: all pre-existing tests still pass (106+ before this change).

Run: `npm run build`
Expected: clean.

- [ ] **Step 6: Commit**

```bash
git add src/features/scheduler/types/index.ts src/features/scheduler/utils/rankedPreferences.ts src/features/scheduler/utils/rankedPreferences.test.ts
git commit -m "Add ranked-preference types and scoring"
```

---

### Task 2: Ranked preference form generator

**Files:**
- Modify: `src/features/scheduler/utils/preferenceExcel.ts` (export `buildTimeSlotRows` and extract `appendAvailabilitySheet`)
- Create: `src/features/scheduler/utils/rankedPreferenceExcel.ts`
- Test: `src/features/scheduler/utils/rankedPreferenceExcel.test.ts`

**Interfaces:**
- Consumes: `MAX_RANK`, `rankedFormGuidance` (Task 1).
- Produces: `RANKED_FORM_VERSION`, `RANKED_HEADER_RANK`, `generateRankedPreferenceWorkbook(supplier, buyers, eventConfig, guidance): XLSX.WorkBook`, `generateAllRankedFormsZip(suppliers, buyers, eventConfig, guidance): Promise<Blob>`.

- [ ] **Step 1: Write the failing test**

Create `src/features/scheduler/utils/rankedPreferenceExcel.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import {
  generateRankedPreferenceWorkbook,
  RANKED_HEADER_RANK,
  RANKED_FORM_VERSION,
} from './rankedPreferenceExcel';
import { rankedFormGuidance } from './rankedPreferences';
import { makeSupplier, makeBuyer } from './__testHelpers';

const buyers = [makeBuyer('b1'), makeBuyer('b2'), makeBuyer('b3')];
const guidance = rankedFormGuidance(18, 15, 12);

function rowsOf(wb: XLSX.WorkBook): string[][] {
  return XLSX.utils.sheet_to_json<string[]>(wb.Sheets['Preferences'], {
    header: 1,
  }) as string[][];
}

describe('generateRankedPreferenceWorkbook', () => {
  it('emits a Preferences sheet with the RANK header used for form detection', () => {
    const rows = rowsOf(generateRankedPreferenceWorkbook(makeSupplier(), buyers, null, guidance));
    const header = rows.find(r => r && r[0] === 'Buyer Name');
    expect(header).toBeDefined();
    expect(header![2]).toBe(RANKED_HEADER_RANK);
    expect(header![3]).toBe('ALSO WILLING (X)');
  });

  it('offers no "meet all" or "select all" affordance', () => {
    const text = rowsOf(generateRankedPreferenceWorkbook(makeSupplier(), buyers, null, guidance))
      .flat()
      .join(' ')
      .toLowerCase();
    expect(text).not.toContain('meet all');
    expect(text).not.toContain('select all');
    expect(text).not.toContain('no preference');
  });

  it('warns that blank buyers are never scheduled', () => {
    const text = rowsOf(generateRankedPreferenceWorkbook(makeSupplier(), buyers, null, guidance))
      .flat()
      .join(' ');
    expect(text).toContain('NEVER be scheduled');
  });

  it('states the computed expectation and minimum selections', () => {
    const text = rowsOf(generateRankedPreferenceWorkbook(makeSupplier(), buyers, null, guidance))
      .flat()
      .join(' ');
    expect(text).toContain('8-10');
    expect(text).toContain('8 minimum');
  });

  it('lists one row per buyer with the buyer id embedded for round-tripping', () => {
    const rows = rowsOf(generateRankedPreferenceWorkbook(makeSupplier(), buyers, null, guidance));
    const headerIdx = rows.findIndex(r => r && r[0] === 'Buyer Name');
    expect(rows[headerIdx + 1][4]).toBe('b1');
    expect(rows[headerIdx + 2][4]).toBe('b2');
    expect(rows[headerIdx + 3][4]).toBe('b3');
  });

  it('stamps the supplier id and ranked form version', () => {
    const rows = rowsOf(
      generateRankedPreferenceWorkbook(makeSupplier({ id: 'sup-9' }), buyers, null, guidance),
    );
    const meta = rows.find(r => r && r[0] === '__SUPPLIER_ID__');
    expect(meta).toBeDefined();
    expect(meta![1]).toBe('sup-9');
    expect(meta![3]).toBe(RANKED_FORM_VERSION);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/features/scheduler/utils/rankedPreferenceExcel.test.ts`
Expected: FAIL — cannot resolve `./rankedPreferenceExcel`.

- [ ] **Step 3: Make the availability sheet reusable**

In `src/features/scheduler/utils/preferenceExcel.ts`, change the `buildTimeSlotRows` declaration (line 21) from `function` to `export function`. Then **append** this new exported helper at the end of the file (it duplicates no logic — move the body out of `generatePreferenceWorkbook` lines 104-136 and call it from there):

```ts
/**
 * Append the shared "Availability" sheet to a workbook. Used by both the
 * classic and ranked preference forms — the availability half is identical.
 */
export function appendAvailabilitySheet(
  wb: XLSX.WorkBook,
  supplier: Supplier,
  eventConfig: EventConfig | null,
): void {
  if (!eventConfig) return;

  const availData: string[][] = [
    ['AVAILABILITY / SCHEDULE RESTRICTIONS'],
    [],
    ['Supplier:', supplier.companyName],
    [],
    ['Instructions: Mark any time slots where you are NOT available with an "X" in the "Unavailable" column.'],
    ['You may also add notes (e.g., "arriving late", "must leave by 3pm").'],
    [],
    ['Date', 'Time Slot', 'Unavailable (X)', 'Notes'],
  ];

  for (const row of buildTimeSlotRows(eventConfig)) {
    availData.push([row[0], row[1], '', '']);
  }

  availData.push([]);
  availData.push(['Additional Notes:']);
  availData.push(['']);

  const availSheet = XLSX.utils.aoa_to_sheet(availData);
  availSheet['!cols'] = [{ wch: 20 }, { wch: 22 }, { wch: 16 }, { wch: 40 }];
  availSheet['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 3 } }];

  XLSX.utils.book_append_sheet(wb, availSheet, 'Availability');
}
```

Then replace lines 104-136 of `generatePreferenceWorkbook` (the whole `if (eventConfig) { ... }` availability block) with:

```ts
  appendAvailabilitySheet(wb, supplier, eventConfig);
```

- [ ] **Step 4: Write the ranked generator**

Create `src/features/scheduler/utils/rankedPreferenceExcel.ts`:

```ts
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import type { Supplier, Buyer, EventConfig } from '../types';
import { appendAvailabilitySheet } from './preferenceExcel';
import { MAX_RANK } from './rankedPreferences';
import type { RankedFormGuidance } from './rankedPreferences';

/** Header cell that identifies a ranked form on import. */
export const RANKED_HEADER_RANK = `RANK (1-${MAX_RANK})`;

/** Form version stamp written into the metadata row. */
export const RANKED_FORM_VERSION = '2-ranked';

export function generateRankedPreferenceWorkbook(
  supplier: Supplier,
  buyers: Buyer[],
  eventConfig: EventConfig | null,
  guidance: RankedFormGuidance,
): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();

  const prefData: (string | number)[][] = [
    ['MEETING PREFERENCE FORM — RANKED'],
    [],
    ['Supplier:', supplier.companyName],
    ['Contact:', supplier.primaryContact.name],
    ['Email:', supplier.primaryContact.email || ''],
    [],
    ['IMPORTANT — PLEASE READ'],
    ['Only buyers you rank or mark "also willing" can be scheduled.'],
    ['Any buyer you leave blank will NEVER be scheduled.'],
    [
      `There is not enough time for every meeting: you will receive roughly ` +
        `${guidance.expectedMin}-${guidance.expectedMax} of ${buyers.length}.`,
    ],
    [
      `Rank your top ${MAX_RANK} AND mark at least ` +
        `${guidance.minSelections - MAX_RANK} more as "also willing" ` +
        `(${guidance.minSelections} minimum) or we cannot fill your schedule.`,
    ],
    [],
    ['Buyer Name', 'Organization', RANKED_HEADER_RANK, 'ALSO WILLING (X)', '__BUYER_ID__'],
  ];

  for (const buyer of buyers) {
    prefData.push([buyer.name, buyer.organization, '', '', buyer.id]);
  }

  prefData.push([]);
  prefData.push(['__SUPPLIER_ID__', supplier.id, '__FORM_VERSION__', RANKED_FORM_VERSION]);

  const prefSheet = XLSX.utils.aoa_to_sheet(prefData);
  prefSheet['!cols'] = [
    { wch: 30 }, // Buyer Name
    { wch: 30 }, // Organization
    { wch: 14 }, // RANK
    { wch: 20 }, // ALSO WILLING
    { wch: 0, hidden: true }, // Buyer ID
  ];
  prefSheet['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 3 } }];

  XLSX.utils.book_append_sheet(wb, prefSheet, 'Preferences');
  appendAvailabilitySheet(wb, supplier, eventConfig);

  return wb;
}

export async function generateAllRankedFormsZip(
  suppliers: Supplier[],
  buyers: Buyer[],
  eventConfig: EventConfig | null,
  guidance: RankedFormGuidance,
): Promise<Blob> {
  const zip = new JSZip();

  for (const supplier of suppliers) {
    const wb = generateRankedPreferenceWorkbook(supplier, buyers, eventConfig, guidance);
    const data = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
    const safeName = supplier.companyName.replace(/[^a-zA-Z0-9 _-]/g, '').trim();
    zip.file(`${safeName} - Ranked Preferences.xlsx`, data);
  }

  return zip.generateAsync({ type: 'blob' });
}
```

- [ ] **Step 5: Run the tests and the build**

Run: `npx vitest run src/features/scheduler/utils/rankedPreferenceExcel.test.ts`
Expected: PASS (6 tests).

Run: `npx vitest run`
Expected: all pass. **Pay attention to any existing `preferenceExcel` test** — the availability extraction in Step 3 must not change behaviour.

Run: `npm run build` — clean. Run `npm run lint` — 0 errors.

- [ ] **Step 6: Commit**

```bash
git add src/features/scheduler/utils/preferenceExcel.ts src/features/scheduler/utils/rankedPreferenceExcel.ts src/features/scheduler/utils/rankedPreferenceExcel.test.ts
git commit -m "Add ranked preference form generator"
```

---

### Task 3: Ranked form parser with validation warnings

**Files:**
- Create: `src/features/scheduler/utils/rankedPreferenceParse.ts`
- Test: `src/features/scheduler/utils/rankedPreferenceParse.test.ts`

**Interfaces:**
- Consumes: `RANKED_HEADER_RANK` (Task 2), `MAX_RANK`, `deriveLegacyPreferenceFields` (Task 1), `findBestBuyerMatch` from `./matchBuyer`.
- Produces: `ParsedRankedPreferences`, `isRankedPreferenceWorkbook(wb): boolean`, `parseRankedPreferenceWorkbook(wb, buyers, minSelections): ParsedRankedPreferences | null`, `rankedPreferencesToSupplierUpdate(parsed)`.

- [ ] **Step 1: Write the failing test**

Create `src/features/scheduler/utils/rankedPreferenceParse.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import {
  isRankedPreferenceWorkbook,
  parseRankedPreferenceWorkbook,
  rankedPreferencesToSupplierUpdate,
} from './rankedPreferenceParse';
import { generateRankedPreferenceWorkbook } from './rankedPreferenceExcel';
import { generatePreferenceWorkbook } from './preferenceExcel';
import { rankedFormGuidance } from './rankedPreferences';
import { makeSupplier, makeBuyer } from './__testHelpers';

const buyers = ['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8', 'b9'].map(id => makeBuyer(id));
const guidance = rankedFormGuidance(18, 15, 12);
const supplier = makeSupplier({ id: 'sup-1', companyName: 'Acme Corp' });

/** Build a ranked workbook, then write marks into it as a supplier would. */
function filled(marks: Record<string, { rank?: number; willing?: boolean }>): XLSX.WorkBook {
  const wb = generateRankedPreferenceWorkbook(supplier, buyers, null, guidance);
  const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets['Preferences'], {
    header: 1,
  }) as string[][];
  const headerIdx = rows.findIndex(r => r && r[0] === 'Buyer Name');

  for (let i = headerIdx + 1; i < rows.length; i++) {
    const buyerId = rows[i]?.[4];
    const mark = buyerId ? marks[buyerId] : undefined;
    if (!mark) continue;
    if (mark.rank !== undefined) rows[i][2] = String(mark.rank);
    if (mark.willing) rows[i][3] = 'X';
  }

  const rebuilt = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(rebuilt, XLSX.utils.aoa_to_sheet(rows), 'Preferences');
  return rebuilt;
}

describe('isRankedPreferenceWorkbook', () => {
  it('detects a ranked form', () => {
    expect(
      isRankedPreferenceWorkbook(
        generateRankedPreferenceWorkbook(supplier, buyers, null, guidance),
      ),
    ).toBe(true);
  });

  it('rejects a classic form, so imports cannot be confused', () => {
    expect(isRankedPreferenceWorkbook(generatePreferenceWorkbook(supplier, buyers, null))).toBe(
      false,
    );
  });
});

describe('parseRankedPreferenceWorkbook', () => {
  it('reads ranks and willing marks, ignoring blanks entirely', () => {
    const parsed = parseRankedPreferenceWorkbook(
      filled({ b1: { rank: 1 }, b2: { rank: 2 }, b5: { willing: true } }),
      buyers,
      8,
    );
    expect(parsed).not.toBeNull();
    expect(parsed!.supplierId).toBe('sup-1');
    expect(parsed!.preferences).toEqual([
      { buyerId: 'b1', buyerName: 'Buyer b1', rank: 1, willing: false },
      { buyerId: 'b2', buyerName: 'Buyer b2', rank: 2, willing: false },
      { buyerId: 'b5', buyerName: 'Buyer b5', rank: undefined, willing: true },
    ]);
  });

  it('warns on duplicate ranks', () => {
    const parsed = parseRankedPreferenceWorkbook(
      filled({ b1: { rank: 2 }, b2: { rank: 2 } }),
      buyers,
      8,
    );
    expect(parsed!.warnings.join(' ')).toContain('Duplicate rank 2');
  });

  it('warns on a rank outside 1..5 and drops it', () => {
    const parsed = parseRankedPreferenceWorkbook(filled({ b1: { rank: 7 } }), buyers, 8);
    expect(parsed!.warnings.join(' ')).toContain('outside 1-5');
    expect(parsed!.preferences).toHaveLength(0);
  });

  it('warns when a cell holds non-numeric text instead of a rank', () => {
    const wb = filled({});
    const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets['Preferences'], {
      header: 1,
    }) as string[][];
    const headerIdx = rows.findIndex(r => r && r[0] === 'Buyer Name');
    rows[headerIdx + 1][2] = 'maybe';
    const rebuilt = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(rebuilt, XLSX.utils.aoa_to_sheet(rows), 'Preferences');

    const parsed = parseRankedPreferenceWorkbook(rebuilt, buyers, 8);
    expect(parsed!.warnings.join(' ')).toContain('not a number');
  });

  it('treats a row marked both rank and willing as ranked, and warns', () => {
    const parsed = parseRankedPreferenceWorkbook(
      filled({ b1: { rank: 1, willing: true } }),
      buyers,
      8,
    );
    expect(parsed!.preferences[0]).toEqual({
      buyerId: 'b1',
      buyerName: 'Buyer b1',
      rank: 1,
      willing: false,
    });
    expect(parsed!.warnings.join(' ')).toContain('both a rank and "also willing"');
  });

  it('flags a supplier who cannot reach the floor, naming the count', () => {
    const parsed = parseRankedPreferenceWorkbook(
      filled({ b1: { rank: 1 }, b2: { rank: 2 } }),
      buyers,
      8,
    );
    expect(parsed!.belowMinimum).toBe(true);
    expect(parsed!.selectionCount).toBe(2);
    expect(parsed!.warnings.join(' ')).toContain('Only 2 of 8');
  });

  it('does not flag a supplier who met the minimum', () => {
    const parsed = parseRankedPreferenceWorkbook(
      filled({
        b1: { rank: 1 }, b2: { rank: 2 }, b3: { rank: 3 }, b4: { rank: 4 },
        b5: { rank: 5 }, b6: { willing: true }, b7: { willing: true }, b8: { willing: true },
      }),
      buyers,
      8,
    );
    expect(parsed!.belowMinimum).toBe(false);
    expect(parsed!.selectionCount).toBe(8);
  });

  it('returns null for a sheet with no ranked header', () => {
    expect(
      parseRankedPreferenceWorkbook(
        generatePreferenceWorkbook(supplier, buyers, null),
        buyers,
        8,
      ),
    ).toBeNull();
  });
});

describe('rankedPreferencesToSupplierUpdate', () => {
  it('derives include semantics plus the ranked list', () => {
    const parsed = parseRankedPreferenceWorkbook(
      filled({ b1: { rank: 1 }, b4: { willing: true } }),
      buyers,
      8,
    );
    const update = rankedPreferencesToSupplierUpdate(parsed!);
    expect(update.rankedPreferences).toEqual([
      { buyerId: 'b1', rank: 1 },
      { buyerId: 'b4' },
    ]);
    expect(update.preference).toBe('include');
    expect(update.preferenceList).toEqual(['b1', 'b4']);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/features/scheduler/utils/rankedPreferenceParse.test.ts`
Expected: FAIL — cannot resolve `./rankedPreferenceParse`.

- [ ] **Step 3: Write the implementation**

Create `src/features/scheduler/utils/rankedPreferenceParse.ts`:

```ts
import * as XLSX from 'xlsx';
import type { Buyer, BuyerPreference, PreferenceType, AvailabilityRestriction } from '../types';
import { findBestBuyerMatch } from './matchBuyer';
import { MAX_RANK, deriveLegacyPreferenceFields } from './rankedPreferences';
import { RANKED_HEADER_RANK } from './rankedPreferenceExcel';

export interface ParsedRankedPreferences {
  supplierId: string;
  supplierName: string;
  preferences: Array<{
    buyerId: string;
    buyerName: string;
    rank?: number;
    willing: boolean;
  }>;
  availabilityRestrictions: AvailabilityRestriction[];
  /** Count of buyers selected at all (ranked + willing). */
  selectionCount: number;
  /** True when selectionCount is below the event's required minimum. */
  belowMinimum: boolean;
  warnings: string[];
}

function headerRowIndex(rows: string[][]): number {
  return rows.findIndex(r => r && r[0] === 'Buyer Name' && r[2] === RANKED_HEADER_RANK);
}

function sheetRows(wb: XLSX.WorkBook): string[][] | null {
  const sheet = wb.Sheets['Preferences'];
  if (!sheet) return null;
  return XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1 }) as string[][];
}

/** True when this workbook is a ranked form rather than a classic one. */
export function isRankedPreferenceWorkbook(wb: XLSX.WorkBook): boolean {
  const rows = sheetRows(wb);
  return !!rows && headerRowIndex(rows) >= 0;
}

const isMarked = (val: unknown): boolean => {
  const v = String(val ?? '').trim().toUpperCase();
  return v === 'X' || v === 'YES' || v === 'Y' || v === '1' || v === 'TRUE' || v === '✓';
};

export function parseRankedPreferenceWorkbook(
  wb: XLSX.WorkBook,
  buyers: Buyer[],
  minSelections: number,
): ParsedRankedPreferences | null {
  const rows = sheetRows(wb);
  if (!rows) return null;

  const headerIdx = headerRowIndex(rows);
  if (headerIdx < 0) return null;

  let supplierId = '';
  let supplierName = '';
  for (const row of rows) {
    if (row && row[0] === 'Supplier:') supplierName = String(row[1] || '');
  }
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i] && rows[i][0] === '__SUPPLIER_ID__') {
      supplierId = String(rows[i][1] || '');
      break;
    }
  }

  const warnings: string[] = [];
  const preferences: ParsedRankedPreferences['preferences'] = [];
  const seenRanks = new Map<number, string>();

  for (let i = headerIdx + 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.length === 0) continue;
    if (row[0] === '__SUPPLIER_ID__') break;

    const buyerName = row[0] != null ? String(row[0]).trim() : '';
    if (!buyerName) continue;
    const buyerOrg = row[1] != null ? String(row[1]).trim() : '';

    // Resolve the buyer: embedded id first, fuzzy name match second.
    const embeddedId = row[4] != null ? String(row[4]).trim() : '';
    let buyer: Buyer | undefined;
    if (embeddedId && embeddedId !== '__BUYER_ID__') {
      buyer = buyers.find(b => b.id === embeddedId);
    }
    if (!buyer) {
      const match = findBestBuyerMatch(buyers, buyerName, buyerOrg || undefined);
      buyer = match ? buyers.find(b => b.id === match.id) : undefined;
    }

    const rawRank = String(row[2] ?? '').trim();
    const willingMarked = isMarked(row[3]);

    let rank: number | undefined;
    if (rawRank !== '') {
      const n = Number(rawRank);
      if (!Number.isFinite(n)) {
        warnings.push(`${buyerName}: rank "${rawRank}" is not a number — ignored.`);
      } else if (!Number.isInteger(n) || n < 1 || n > MAX_RANK) {
        warnings.push(`${buyerName}: rank ${rawRank} is outside 1-${MAX_RANK} — ignored.`);
      } else {
        const clash = seenRanks.get(n);
        if (clash) {
          warnings.push(
            `Duplicate rank ${n}: "${clash}" and "${buyerName}". Both kept; order between them is arbitrary.`,
          );
        } else {
          seenRanks.set(n, buyerName);
        }
        rank = n;
      }
    }

    if (rank !== undefined && willingMarked) {
      warnings.push(
        `${buyerName}: marked both a rank and "also willing" — treated as ranked ${rank}.`,
      );
    }

    // Unmarked rows are a hard exclude: omitted entirely.
    if (rank === undefined && !willingMarked) continue;

    if (!buyer) {
      warnings.push(`"${buyerName}" could not be matched to a buyer — this selection is ignored.`);
      continue;
    }

    preferences.push({
      buyerId: buyer.id,
      buyerName,
      rank,
      willing: rank === undefined,
    });
  }

  const selectionCount = preferences.length;
  const belowMinimum = selectionCount < minSelections;
  if (belowMinimum) {
    warnings.push(
      `Only ${selectionCount} of ${minSelections} required selections — ` +
        `this supplier cannot reach the fairness floor and will get a thin schedule.`,
    );
  }

  return {
    supplierId,
    supplierName,
    preferences,
    availabilityRestrictions: [],
    selectionCount,
    belowMinimum,
    warnings,
  };
}

export function rankedPreferencesToSupplierUpdate(parsed: ParsedRankedPreferences): {
  rankedPreferences: BuyerPreference[];
  preference: PreferenceType;
  preferenceList: string[];
} {
  const rankedPreferences: BuyerPreference[] = parsed.preferences
    .slice()
    .sort((a, b) => (a.rank ?? MAX_RANK + 1) - (b.rank ?? MAX_RANK + 1))
    .map(p => (p.rank === undefined ? { buyerId: p.buyerId } : { buyerId: p.buyerId, rank: p.rank }));

  return {
    rankedPreferences,
    ...deriveLegacyPreferenceFields(rankedPreferences),
  };
}
```

- [ ] **Step 4: Run the tests and the build**

Run: `npx vitest run src/features/scheduler/utils/rankedPreferenceParse.test.ts`
Expected: PASS (11 tests).

Run: `npx vitest run` — all pass. `npm run build` — clean. `npm run lint` — 0 errors.

- [ ] **Step 5: Commit**

```bash
git add src/features/scheduler/utils/rankedPreferenceParse.ts src/features/scheduler/utils/rankedPreferenceParse.test.ts
git commit -m "Add ranked preference form parser with import validation"
```

---

### Task 4: Wire the ranked form into the UI and ship it

This is the task that unblocks distribution. It is UI-only; the repo has no component tests, so verification is manual and must actually be performed.

**Files:**
- Modify: `src/features/scheduler/components/PreferenceFormPanel.tsx`

**Interfaces:**
- Consumes: `generateRankedPreferenceWorkbook`, `generateAllRankedFormsZip` (Task 2); `isRankedPreferenceWorkbook`, `parseRankedPreferenceWorkbook`, `rankedPreferencesToSupplierUpdate`, `ParsedRankedPreferences` (Task 3); `rankedFormGuidance` (Task 1); `generateTimeSlots` from `../utils/timeUtils`.
- Produces: no new exports.

- [ ] **Step 1: Add the ranked format option**

In `PreferenceFormPanel.tsx`, widen the format state (line 23):

```ts
const [format, setFormat] = useState<'word' | 'excel' | 'ranked'>('word');
```

Add these imports:

```ts
import {
  generateRankedPreferenceWorkbook,
  generateAllRankedFormsZip,
} from '../utils/rankedPreferenceExcel';
import {
  isRankedPreferenceWorkbook,
  parseRankedPreferenceWorkbook,
  rankedPreferencesToSupplierUpdate,
  type ParsedRankedPreferences,
} from '../utils/rankedPreferenceParse';
import { rankedFormGuidance } from '../utils/rankedPreferences';
import { generateTimeSlots } from '../utils/timeUtils';
```

Add the guidance computation inside the component, after the `useSchedule()` call. Break slots are excluded, because `slotCount` means *meeting* slots:

```ts
// Meeting slots only — break slots cannot hold meetings.
const meetingSlotCount = eventConfig
  ? generateTimeSlots(eventConfig).filter(s => !s.isBreak).length
  : 0;
const guidance = rankedFormGuidance(suppliers.length, buyers.length, meetingSlotCount);
```

- [ ] **Step 2: Route the download handlers**

In `handleDownloadSingle`, add a branch before the existing `if (format === 'word')`:

```ts
    if (format === 'ranked') {
      const wb = generateRankedPreferenceWorkbook(supplier, buyers, eventConfig, guidance);
      const safeName = supplier.companyName.replace(/[^a-zA-Z0-9 _-]/g, '').trim();
      downloadWorkbook(wb, `${safeName} - Ranked Preferences.xlsx`);
      return;
    }
```

In `handleDownloadAll`, inside the `try`, add before the existing `if (format === 'word')`:

```ts
      if (format === 'ranked') {
        const blob = await generateAllRankedFormsZip(suppliers, buyers, eventConfig, guidance);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `Ranked Preference Forms - ${eventConfig?.name || 'Event'}.zip`;
        a.click();
        URL.revokeObjectURL(url);
        return;
      }
```

- [ ] **Step 3: Add the format button and capacity notice**

In the format selector (after the Excel button, around line 258), add:

```tsx
                    <button
                      onClick={() => setFormat('ranked')}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                        format === 'ranked'
                          ? 'bg-white dark:bg-gray-600 text-gray-900 dark:text-gray-100 shadow-sm'
                          : 'text-gray-500 dark:text-gray-400'
                      }`}
                    >
                      Ranked (.xlsx)
                    </button>
```

And after the existing format hint spans (around line 265):

```tsx
                  {format === 'ranked' && (
                    <span className="text-xs text-gray-400 dark:text-gray-500">
                      Rank top 5 + &quot;also willing&quot; — for oversubscribed events
                    </span>
                  )}
```

Then, immediately after the closing `</div>` of the format selector row, add the capacity notice so the operator sees the arithmetic before distributing:

```tsx
                {format === 'ranked' && meetingSlotCount > 0 && (
                  <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-3 text-xs text-blue-800 dark:text-blue-200">
                    <span className="font-semibold">
                      Capacity: {meetingSlotCount} slots × {Math.min(suppliers.length, buyers.length)} concurrent
                      = {meetingSlotCount * Math.min(suppliers.length, buyers.length)} meetings
                    </span>{' '}
                    against {suppliers.length * buyers.length} possible pairings. Each supplier will
                    get roughly {guidance.expectedMin}–{guidance.expectedMax} of {buyers.length} buyers.
                    The form asks for {guidance.minSelections} selections minimum.
                  </div>
                )}
```

- [ ] **Step 4: Handle ranked files on import**

Widen the parsed-files state so ranked results travel alongside classic ones:

```ts
const [parsedRanked, setParsedRanked] = useState<ParsedRankedPreferences[]>([]);
```

In `handleFilesSelected`, inside the `else` branch that reads Excel (around line 122), replace the body with:

```ts
          const buffer = await file.arrayBuffer();
          const wb = XLSX.read(buffer);
          if (isRankedPreferenceWorkbook(wb)) {
            const ranked = parseRankedPreferenceWorkbook(wb, buyers, guidance.minSelections);
            if (ranked) rankedParsed.push(ranked);
          } else {
            const result = parsePreferenceWorkbook(wb, buyers);
            if (result) parsed.push(result);
          }
```

Declare `const rankedParsed: ParsedRankedPreferences[] = [];` next to `const parsed` at the top of the function, and after the loop add `setParsedRanked(rankedParsed);`.

Extend the results mapping so ranked files appear in the preview table:

```ts
    const rankedResults = rankedParsed.map(p => ({
      supplierName: p.supplierName,
      matched: !!suppliers.find(
        s => s.id === p.supplierId || s.companyName.toLowerCase() === p.supplierName.toLowerCase(),
      ),
      meetCount: p.selectionCount,
      excludeCount: 0,
      noPrefCount: 0,
      unmatchedBuyers: 0,
      belowMinimum: p.belowMinimum,
      warnings: p.warnings,
    }));
```

Add `belowMinimum?: boolean; warnings?: string[];` to the `importResults` state type, set `setImportResults([...results, ...rankedResults])`, and in `handleApplyImport` add a second loop:

```ts
    for (const parsed of parsedRanked) {
      const supplier = suppliers.find(s => s.id === parsed.supplierId)
        || suppliers.find(s => s.companyName.toLowerCase() === parsed.supplierName.toLowerCase());
      if (!supplier) continue;

      const update = rankedPreferencesToSupplierUpdate(parsed);
      updateSupplier(supplier.id, {
        rankedPreferences: update.rankedPreferences,
        preference: update.preference,
        preferenceList: update.preferenceList,
      });
    }
    setParsedRanked([]);
```

- [ ] **Step 5: Surface warnings and below-minimum suppliers**

After the existing unmatched-buyers warning block (around line 389), add:

```tsx
              {importResults.some(r => r.belowMinimum) && (
                <div className="px-4 py-2 bg-red-50 dark:bg-red-900/20 text-xs text-red-700 dark:text-red-300">
                  <span className="font-semibold">Cannot reach the fairness floor:</span>{' '}
                  {importResults.filter(r => r.belowMinimum).map(r => r.supplierName).join(', ')}.
                  These suppliers selected too few buyers. Contact them before the event — unmarked
                  buyers are never scheduled.
                </div>
              )}

              {importResults.some(r => r.warnings && r.warnings.length > 0) && (
                <div className="px-4 py-2 bg-amber-50 dark:bg-amber-900/20 text-xs text-amber-700 dark:text-amber-300 space-y-1">
                  {importResults.flatMap(r => (r.warnings ?? []).map(w => `${r.supplierName}: ${w}`))
                    .map((w, i) => <div key={i}>{w}</div>)}
                </div>
              )}
```

- [ ] **Step 6: Verify the build, then verify by hand**

Run: `npm run build` — clean. `npm run lint` — 0 errors. `npx vitest run` — all pass.

Then run `npm run dev` and verify in the browser. **Actually do this** — it is the form going to 18 real suppliers:

1. Create an event: 2026-12-10, 10:00–13:00, 15-minute duration, no breaks.
2. Add 18 suppliers and 15 buyers (any names).
3. Preferences tab → Preference Forms → Generate → **Ranked (.xlsx)**.
4. Confirm the capacity notice reads **12 slots × 15 concurrent = 180 meetings** against **270 possible pairings**, roughly **8–10 of 15**, **8 selections minimum**.
5. Download one form. Open it. Confirm: `RANK (1-5)` and `ALSO WILLING (X)` columns; the "NEVER be scheduled" warning; no "meet all" / "no preference" option; 15 buyer rows; an Availability sheet.
6. Fill in ranks 1–5 and three X marks. Save.
7. Import Responses → upload it → confirm the preview shows 8 selections and no below-minimum warning.
8. Remove all but two marks, re-import, and confirm the **red** "Cannot reach the fairness floor" warning names that supplier.
9. Enter a duplicate rank and a rank of 9; confirm both produce amber warnings.
10. Download a **classic** Excel form and import it; confirm it still parses as before.
11. Click Apply and confirm the supplier's preferences updated.

- [ ] **Step 7: Commit, push, and confirm the deploy**

```bash
git add src/features/scheduler/components/PreferenceFormPanel.tsx
git commit -m "Add ranked preference form generation and import to the UI"
git push origin master
```

Then confirm the deploy reached production before telling the user the form is ready:

```bash
gh api repos/lucasfarrar74/cdfa-hub/deployments/$(gh api repos/lucasfarrar74/cdfa-hub/deployments --jq '.[0].id')/statuses --jq '.[0].state'
```

Expected: `success`. **Report to the user that forms can now be distributed.** This is the deadline-critical checkpoint.

---

### Task 5: Stage 1 — select the meeting set

**Files:**
- Create: `src/features/scheduler/utils/selectMeetingPairs.ts`
- Test: `src/features/scheduler/utils/selectMeetingPairs.test.ts`

**Interfaces:**
- Consumes: `preferenceValue`, `WILLING_VALUE`, `MAX_RANK` (Task 1).
- Produces: `SelectedPair { supplierId, buyerId, value, tier }`, `SupplierDiagnostic`, `SelectionDiagnostics`, `selectMeetingPairs({ suppliers, buyers, slotCount, floor }): { selected: SelectedPair[]; diagnostics: SelectionDiagnostics }`.

- [ ] **Step 1: Write the failing test**

Create `src/features/scheduler/utils/selectMeetingPairs.test.ts`:

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/features/scheduler/utils/selectMeetingPairs.test.ts`
Expected: FAIL — cannot resolve `./selectMeetingPairs`.

- [ ] **Step 3: Write the implementation**

Create `src/features/scheduler/utils/selectMeetingPairs.ts`:

```ts
import type { Supplier, Buyer } from '../types';
import { MAX_RANK, WILLING_VALUE, preferenceValue } from './rankedPreferences';

export interface SelectedPair {
  supplierId: string;
  buyerId: string;
  value: number;
  tier: 'ranked' | 'willing';
}

export interface SupplierDiagnostic {
  supplierId: string;
  selectedCount: number;
  eligibleCount: number;
  belowFloor: boolean;
}

export interface SelectionDiagnostics {
  totalSelected: number;
  perSupplier: SupplierDiagnostic[];
  /** Per rank 1..MAX_RANK: how many such requests existed and how many were met. */
  rankHonored: Record<number, { honored: number; requested: number }>;
}

export interface SelectMeetingPairsInput {
  suppliers: Supplier[];
  buyers: Buyer[];
  /** Number of MEETING slots (breaks excluded). Caps both suppliers and buyers. */
  slotCount: number;
  /** Minimum meetings per supplier to aim for before spending on rank value. */
  floor: number;
}

export interface SelectMeetingPairsResult {
  selected: SelectedPair[];
  diagnostics: SelectionDiagnostics;
}

interface Candidate {
  supplierId: string;
  buyerId: string;
  value: number;
  tier: 'ranked' | 'willing';
  rank?: number;
}

const pairKey = (supplierId: string, buyerId: string) => `${supplierId}|${buyerId}`;

/**
 * Choose which (supplier, buyer) meetings happen.
 *
 * Phase A fills the fairness floor, taking the most-constrained suppliers
 * first so a sparse form is not starved by suppliers with many options.
 * Phase B spends the remaining capacity strictly by preference value.
 *
 * Both suppliers and buyers are capped at `slotCount`. That cap is what makes
 * Stage 2 (assignPairsToSlots) unable to fail — see Koenig's theorem.
 */
export function selectMeetingPairs({
  suppliers,
  buyers,
  slotCount,
  floor,
}: SelectMeetingPairsInput): SelectMeetingPairsResult {
  const buyerIds = new Set(buyers.map(b => b.id));
  const effectiveFloor = Math.min(floor, slotCount);

  // --- Eligible candidates. Anything not on the form is never eligible. ---
  const bySupplier = new Map<string, Candidate[]>();
  for (const s of suppliers) {
    const list: Candidate[] = [];
    const seen = new Set<string>();
    for (const p of s.rankedPreferences ?? []) {
      if (!buyerIds.has(p.buyerId) || seen.has(p.buyerId)) continue;
      seen.add(p.buyerId);
      list.push({
        supplierId: s.id,
        buyerId: p.buyerId,
        value: preferenceValue(p.rank),
        tier: p.rank == null ? 'willing' : 'ranked',
        rank: p.rank,
      });
    }
    bySupplier.set(s.id, list);
  }

  const supplierLoad = new Map<string, number>(suppliers.map(s => [s.id, 0]));
  const buyerLoad = new Map<string, number>(buyers.map(b => [b.id, 0]));
  const taken = new Set<string>();
  const selected: SelectedPair[] = [];

  const canTake = (c: Candidate): boolean =>
    !taken.has(pairKey(c.supplierId, c.buyerId)) &&
    (supplierLoad.get(c.supplierId) ?? 0) < slotCount &&
    (buyerLoad.get(c.buyerId) ?? 0) < slotCount;

  const take = (c: Candidate): void => {
    taken.add(pairKey(c.supplierId, c.buyerId));
    supplierLoad.set(c.supplierId, (supplierLoad.get(c.supplierId) ?? 0) + 1);
    buyerLoad.set(c.buyerId, (buyerLoad.get(c.buyerId) ?? 0) + 1);
    selected.push({
      supplierId: c.supplierId,
      buyerId: c.buyerId,
      value: c.value,
      tier: c.tier,
    });
  };

  // --- Phase A: the fairness floor, most-constrained supplier first. ---
  const order = [...suppliers].sort((a, b) => {
    const diff = (bySupplier.get(a.id)?.length ?? 0) - (bySupplier.get(b.id)?.length ?? 0);
    return diff !== 0 ? diff : a.id.localeCompare(b.id);
  });

  for (let pass = 0; pass < effectiveFloor; pass++) {
    for (const s of order) {
      if ((supplierLoad.get(s.id) ?? 0) >= effectiveFloor) continue;
      const options = (bySupplier.get(s.id) ?? []).filter(canTake);
      if (options.length === 0) continue;
      options.sort(
        (x, y) =>
          y.value - x.value ||
          (buyerLoad.get(x.buyerId) ?? 0) - (buyerLoad.get(y.buyerId) ?? 0) ||
          x.buyerId.localeCompare(y.buyerId),
      );
      take(options[0]);
    }
  }

  // --- Phase B: spend what's left, highest value first. ---
  const tiers = [
    ...Array.from({ length: MAX_RANK }, (_, i) => MAX_RANK - i), // 5,4,3,2,1
    WILLING_VALUE,
  ];
  const allCandidates = suppliers.flatMap(s => bySupplier.get(s.id) ?? []);

  for (const tierValue of tiers) {
    const tierPool = allCandidates.filter(c => c.value === tierValue);
    for (;;) {
      const available = tierPool.filter(canTake);
      if (available.length === 0) break;
      available.sort(
        (x, y) =>
          (supplierLoad.get(x.supplierId) ?? 0) - (supplierLoad.get(y.supplierId) ?? 0) ||
          (buyerLoad.get(x.buyerId) ?? 0) - (buyerLoad.get(y.buyerId) ?? 0) ||
          x.supplierId.localeCompare(y.supplierId) ||
          x.buyerId.localeCompare(y.buyerId),
      );
      take(available[0]);
    }
  }

  // --- Diagnostics ---
  const perSupplier: SupplierDiagnostic[] = suppliers.map(s => {
    const count = supplierLoad.get(s.id) ?? 0;
    return {
      supplierId: s.id,
      selectedCount: count,
      eligibleCount: bySupplier.get(s.id)?.length ?? 0,
      belowFloor: count < effectiveFloor,
    };
  });

  const rankHonored: Record<number, { honored: number; requested: number }> = {};
  for (let r = 1; r <= MAX_RANK; r++) rankHonored[r] = { honored: 0, requested: 0 };
  for (const c of allCandidates) {
    if (c.rank == null) continue;
    rankHonored[c.rank].requested += 1;
    if (taken.has(pairKey(c.supplierId, c.buyerId))) rankHonored[c.rank].honored += 1;
  }

  return {
    selected,
    diagnostics: { totalSelected: selected.length, perSupplier, rankHonored },
  };
}
```

- [ ] **Step 4: Run the tests and the build**

Run: `npx vitest run src/features/scheduler/utils/selectMeetingPairs.test.ts`
Expected: PASS (13 tests).

Run: `npx vitest run` — all pass. `npm run build` — clean. `npm run lint` — 0 errors.

- [ ] **Step 5: Commit**

```bash
git add src/features/scheduler/utils/selectMeetingPairs.ts src/features/scheduler/utils/selectMeetingPairs.test.ts
git commit -m "Add ranked-scheduling stage 1: meeting selection"
```

---

### Task 6: Stage 2 — assign the selection to time slots

The intuitive algorithm is wrong. Read the warning comment in the implementation before changing anything here.

**Files:**
- Create: `src/features/scheduler/utils/assignPairsToSlots.ts`
- Test: `src/features/scheduler/utils/assignPairsToSlots.test.ts`

**Interfaces:**
- Consumes: `SelectedPair` (Task 5), `generateId` from `./timeUtils`, `findAllDoubleBookings` from `./conflictDetection`.
- Produces: `AssignPairsResult { meetings: Meeting[]; unplaced: SelectedPair[] }`, `assignPairsToSlots({ selected, meetingSlots }): AssignPairsResult`.

- [ ] **Step 1: Write the failing test**

Create `src/features/scheduler/utils/assignPairsToSlots.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { assignPairsToSlots } from './assignPairsToSlots';
import type { SelectedPair } from './selectMeetingPairs';
import { findAllDoubleBookings } from './conflictDetection';
import { makeSlot } from './__testHelpers';

const pair = (supplierId: string, buyerId: string): SelectedPair => ({
  supplierId,
  buyerId,
  value: 5,
  tier: 'ranked',
});

const slots = (n: number) =>
  Array.from({ length: n }, (_, i) => makeSlot(`t${i + 1}`, '2026-12-10', 10, i * 15, 15));

describe('assignPairsToSlots', () => {
  it('returns nothing for an empty selection', () => {
    expect(assignPairsToSlots({ selected: [], meetingSlots: slots(12) })).toEqual({
      meetings: [],
      unplaced: [],
    });
  });

  it('places every selected pair', () => {
    const selected = [pair('s1', 'b1'), pair('s1', 'b2'), pair('s2', 'b1')];
    const { meetings, unplaced } = assignPairsToSlots({ selected, meetingSlots: slots(12) });
    expect(meetings).toHaveLength(3);
    expect(unplaced).toEqual([]);
  });

  it('produces no double-bookings', () => {
    const selected = [pair('s1', 'b1'), pair('s1', 'b2'), pair('s2', 'b1'), pair('s2', 'b2')];
    const { meetings } = assignPairsToSlots({ selected, meetingSlots: slots(12) });
    expect(findAllDoubleBookings(meetings)).toEqual([]);
  });

  it('solves the counterexample that defeats greedy maximum matching in delta slots', () => {
    // s1-b1, s2-b1, s1-b2, s2-b3. Max degree is 2, and 2 slots suffice -- but a
    // *maximum* batch {s1-b2, s2-b3} omits b1 entirely and forces a 3rd slot.
    const selected = [pair('s1', 'b1'), pair('s2', 'b1'), pair('s1', 'b2'), pair('s2', 'b3')];
    const { meetings, unplaced } = assignPairsToSlots({ selected, meetingSlots: slots(2) });
    expect(unplaced).toEqual([]);
    expect(meetings).toHaveLength(4);
    expect(findAllDoubleBookings(meetings)).toEqual([]);
    expect(new Set(meetings.map(m => m.timeSlotId)).size).toBeLessThanOrEqual(2);
  });

  it('uses no more slots than the maximum degree requires', () => {
    // b1 is wanted by 3 suppliers -> exactly 3 slots needed.
    const selected = [pair('s1', 'b1'), pair('s2', 'b1'), pair('s3', 'b1')];
    const { meetings } = assignPairsToSlots({ selected, meetingSlots: slots(12) });
    expect(new Set(meetings.map(m => m.timeSlotId)).size).toBe(3);
  });

  it('throws rather than silently dropping meetings when slots are too few', () => {
    const selected = [pair('s1', 'b1'), pair('s2', 'b1'), pair('s3', 'b1')];
    expect(() => assignPairsToSlots({ selected, meetingSlots: slots(2) })).toThrow(
      /exceeds 2 meeting slots/,
    );
  });

  it('marks every meeting as scheduled with a unique id', () => {
    const selected = [pair('s1', 'b1'), pair('s1', 'b2')];
    const { meetings } = assignPairsToSlots({ selected, meetingSlots: slots(12) });
    expect(meetings.every(m => m.status === 'scheduled')).toBe(true);
    expect(new Set(meetings.map(m => m.id)).size).toBe(2);
  });

  it('handles the real event shape: 18 suppliers, 15 buyers, 12 slots', () => {
    const selected: SelectedPair[] = [];
    for (let s = 1; s <= 18; s++) {
      for (let b = 1; b <= 10; b++) selected.push(pair(`s${s}`, `b${((s + b) % 15) + 1}`));
    }
    const { meetings, unplaced } = assignPairsToSlots({ selected, meetingSlots: slots(12) });
    expect(unplaced).toEqual([]);
    expect(meetings).toHaveLength(selected.length);
    expect(findAllDoubleBookings(meetings)).toEqual([]);
  });

  it('property check: 50 random selections place fully with no double-bookings', () => {
    let seed = 20261210;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };

    for (let trial = 0; trial < 50; trial++) {
      const nS = 2 + Math.floor(rnd() * 8);
      const nB = 2 + Math.floor(rnd() * 8);
      const slotCount = 12;

      const sLoad = new Map<string, number>();
      const bLoad = new Map<string, number>();
      const selected: SelectedPair[] = [];
      for (let s = 1; s <= nS; s++) {
        for (let b = 1; b <= nB; b++) {
          if (rnd() > 0.5) continue;
          const sid = `s${s}`;
          const bid = `b${b}`;
          if ((sLoad.get(sid) ?? 0) >= slotCount || (bLoad.get(bid) ?? 0) >= slotCount) continue;
          sLoad.set(sid, (sLoad.get(sid) ?? 0) + 1);
          bLoad.set(bid, (bLoad.get(bid) ?? 0) + 1);
          selected.push(pair(sid, bid));
        }
      }
      if (selected.length === 0) continue;

      const { meetings, unplaced } = assignPairsToSlots({
        selected,
        meetingSlots: slots(slotCount),
      });
      expect(unplaced, `trial ${trial} left pairs unplaced`).toEqual([]);
      expect(meetings, `trial ${trial} lost meetings`).toHaveLength(selected.length);
      expect(findAllDoubleBookings(meetings), `trial ${trial} double-booked`).toEqual([]);
    }
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/features/scheduler/utils/assignPairsToSlots.test.ts`
Expected: FAIL — cannot resolve `./assignPairsToSlots`.

(`findAllDoubleBookings(meetings: Meeting[]): DoubleBooking[]` is confirmed to exist in `conflictDetection.ts:15`, so `toEqual([])` is the right assertion. Do not modify that file.)

- [ ] **Step 3: Write the implementation**

Create `src/features/scheduler/utils/assignPairsToSlots.ts`:

```ts
import type { Meeting, TimeSlot } from '../types';
import type { SelectedPair } from './selectMeetingPairs';
import { generateId } from './timeUtils';

export interface AssignPairsInput {
  selected: SelectedPair[];
  /** MEETING slots only — break slots must be filtered out by the caller. */
  meetingSlots: TimeSlot[];
}

export interface AssignPairsResult {
  meetings: Meeting[];
  /** Always empty in correct operation. Non-empty is a bug signal, not normal. */
  unplaced: SelectedPair[];
}

/**
 * Find a perfect matching over the support of a square multiplicity matrix,
 * using Kuhn's augmenting-path algorithm. Returns row -> column, or null.
 */
function perfectMatching(mult: number[][], n: number): number[] | null {
  const matchRow = new Array<number>(n).fill(-1);
  const matchCol = new Array<number>(n).fill(-1);

  const augment = (u: number, seen: boolean[]): boolean => {
    for (let v = 0; v < n; v++) {
      if (mult[u][v] <= 0 || seen[v]) continue;
      seen[v] = true;
      if (matchCol[v] === -1 || augment(matchCol[v], seen)) {
        matchRow[u] = v;
        matchCol[v] = u;
        return true;
      }
    }
    return false;
  };

  for (let u = 0; u < n; u++) {
    if (!augment(u, new Array<boolean>(n).fill(false))) return null;
  }
  return matchRow;
}

/**
 * Lay a selected meeting set out across time slots so that no supplier and no
 * buyer holds two meetings in the same slot.
 *
 * DO NOT "simplify" this into "fill each slot with the largest possible batch
 * of simultaneous meetings." That is wrong, and it fails silently. A *maximum*
 * batch can skip the very participant who is busiest, leaving their full degree
 * in the remainder and forcing an extra slot. Verified counterexample:
 *
 *   s1-b1, s2-b1, s1-b2, s2-b3   (max degree 2, and 2 slots do suffice)
 *
 * The maximum batch {s1-b2, s2-b3} omits b1 entirely, leaving s1-b1 and s2-b1,
 * which both need b1 and so need two further slots. Total 3 instead of 2.
 *
 * Instead this uses the constructive proof of Koenig's edge-colouring theorem:
 * pad the bipartite graph to be Delta-regular, then repeatedly extract perfect
 * matchings. A regular bipartite graph always has one, so this cannot fail, and
 * it uses exactly Delta slots.
 */
export function assignPairsToSlots({
  selected,
  meetingSlots,
}: AssignPairsInput): AssignPairsResult {
  if (selected.length === 0) return { meetings: [], unplaced: [] };

  const supplierIds = [...new Set(selected.map(p => p.supplierId))];
  const buyerIds = [...new Set(selected.map(p => p.buyerId))];

  const supplierDegree = new Map<string, number>();
  const buyerDegree = new Map<string, number>();
  for (const p of selected) {
    supplierDegree.set(p.supplierId, (supplierDegree.get(p.supplierId) ?? 0) + 1);
    buyerDegree.set(p.buyerId, (buyerDegree.get(p.buyerId) ?? 0) + 1);
  }

  const delta = Math.max(...supplierDegree.values(), ...buyerDegree.values());
  if (delta > meetingSlots.length) {
    throw new Error(
      `assignPairsToSlots: a participant needs ${delta} meetings, which exceeds ` +
        `${meetingSlots.length} meeting slots. Stage 1 must cap at the slot count.`,
    );
  }

  const n = Math.max(supplierIds.length, buyerIds.length);
  const rowOf = new Map(supplierIds.map((id, i) => [id, i]));
  const colOf = new Map(buyerIds.map((id, i) => [id, i]));

  // mult[u][v] counts edges; realPair[u][v] holds the one real pair, if any.
  const mult: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const realPair: (SelectedPair | null)[][] = Array.from({ length: n }, () =>
    new Array<SelectedPair | null>(n).fill(null),
  );
  for (const p of selected) {
    const u = rowOf.get(p.supplierId)!;
    const v = colOf.get(p.buyerId)!;
    mult[u][v] += 1;
    realPair[u][v] = p;
  }

  // Pad with dummy edges until every row and column sums to exactly delta.
  const rowSum = (u: number) => mult[u].reduce((a, b) => a + b, 0);
  const colSums = new Array<number>(n).fill(0);
  for (let v = 0; v < n; v++) {
    for (let u = 0; u < n; u++) colSums[v] += mult[u][v];
  }
  for (let u = 0; u < n; u++) {
    let deficit = delta - rowSum(u);
    for (let v = 0; v < n && deficit > 0; v++) {
      const room = Math.min(deficit, delta - colSums[v]);
      if (room <= 0) continue;
      mult[u][v] += room;
      colSums[v] += room;
      deficit -= room;
    }
    if (deficit > 0) {
      throw new Error('assignPairsToSlots: failed to pad the graph to regular');
    }
  }

  const meetings: Meeting[] = [];
  for (let round = 0; round < delta; round++) {
    const match = perfectMatching(mult, n);
    if (!match) {
      throw new Error(`assignPairsToSlots: no perfect matching at round ${round}`);
    }
    const slot = meetingSlots[round];
    for (let u = 0; u < n; u++) {
      const v = match[u];
      if (v < 0 || mult[u][v] <= 0) continue;
      mult[u][v] -= 1;

      // Consume the real edge first, so no real pair is ever starved by a dummy.
      const pair = realPair[u][v];
      if (pair) {
        realPair[u][v] = null;
        meetings.push({
          id: generateId(),
          supplierId: pair.supplierId,
          buyerId: pair.buyerId,
          timeSlotId: slot.id,
          status: 'scheduled',
        });
      }
    }
  }

  const placed = new Set(meetings.map(m => `${m.supplierId}|${m.buyerId}`));
  const unplaced = selected.filter(p => !placed.has(`${p.supplierId}|${p.buyerId}`));

  return { meetings, unplaced };
}
```

- [ ] **Step 4: Run the tests and the build**

Run: `npx vitest run src/features/scheduler/utils/assignPairsToSlots.test.ts`
Expected: PASS (9 tests, including the 50-trial property check).

Run: `npx vitest run` — all pass. `npm run build` — clean. `npm run lint` — 0 errors.

- [ ] **Step 5: Commit**

```bash
git add src/features/scheduler/utils/assignPairsToSlots.ts src/features/scheduler/utils/assignPairsToSlots.test.ts
git commit -m "Add ranked-scheduling stage 2: Koenig slot assignment"
```

---

### Task 7: Wire the `ranked` strategy into generateSchedule

**Files:**
- Create: `src/features/scheduler/utils/generateRankedSchedule.ts`
- Modify: `src/features/scheduler/utils/scheduler.ts:624-654` (`generateSchedule`)
- Test: `src/features/scheduler/utils/generateRankedSchedule.test.ts`

**Interfaces:**
- Consumes: `selectMeetingPairs` (Task 5), `assignPairsToSlots` (Task 6), `DEFAULT_FAIRNESS_FLOOR` (Task 1), `generateTimeSlots` from `./timeUtils`, `ScheduleResult` from `./scheduler`.
- Produces: `generateRankedSchedule(config, suppliers, buyers): ScheduleResult & { diagnostics: SelectionDiagnostics }`.

- [ ] **Step 1: Write the failing test**

Create `src/features/scheduler/utils/generateRankedSchedule.test.ts`:

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/features/scheduler/utils/generateRankedSchedule.test.ts`
Expected: FAIL — cannot resolve `./generateRankedSchedule`.

(The `Break` fixture above matches the real type at `types/index.ts:78` — `{ id, name, startTime, endTime, date? }` — so no cast is needed.)

- [ ] **Step 3: Write the implementation**

Create `src/features/scheduler/utils/generateRankedSchedule.ts`:

```ts
import type { Supplier, Buyer, EventConfig } from '../types';
import type { ScheduleResult } from './scheduler';
import type { SelectionDiagnostics } from './selectMeetingPairs';
import { selectMeetingPairs } from './selectMeetingPairs';
import { assignPairsToSlots } from './assignPairsToSlots';
import { DEFAULT_FAIRNESS_FLOOR } from './rankedPreferences';
import { generateTimeSlots } from './timeUtils';

export interface RankedScheduleResult extends ScheduleResult {
  diagnostics: SelectionDiagnostics;
}

/**
 * Generate a schedule from supplier rank-order preferences.
 *
 * Stage 1 picks the meeting set, capping suppliers and buyers at the meeting
 * slot count; Stage 2 lays it out, which cannot fail given that cap. Unlike the
 * other strategies this is deterministic, so it bypasses the candidate-
 * evaluation optimizer entirely — there is nothing to sample.
 */
export function generateRankedSchedule(
  config: EventConfig,
  suppliers: Supplier[],
  buyers: Buyer[],
): RankedScheduleResult {
  const timeSlots = generateTimeSlots(config);
  const meetingSlots = timeSlots.filter(s => !s.isBreak);

  const { selected, diagnostics } = selectMeetingPairs({
    suppliers,
    buyers,
    slotCount: meetingSlots.length,
    floor: config.fairnessFloor ?? DEFAULT_FAIRNESS_FLOOR,
  });

  const { meetings, unplaced } = assignPairsToSlots({ selected, meetingSlots });

  return {
    meetings,
    timeSlots,
    unscheduledPairs: unplaced.map(p => ({ supplierId: p.supplierId, buyerId: p.buyerId })),
    diagnostics,
  };
}
```

- [ ] **Step 4: Route `generateSchedule` to it**

In `src/features/scheduler/utils/scheduler.ts`, add the import at the top (after line 4):

```ts
import { generateRankedSchedule } from './generateRankedSchedule';
```

Then insert this as the **first** statement in `generateSchedule` (before the `if (config.optimizationEnabled !== false)` block at line 631) — the ranked strategy is deterministic, so the optimizer must not wrap it:

```ts
  // Ranked is deterministic: no candidate sampling, and its own slot assignment.
  if (config.schedulingStrategy === 'ranked') {
    return generateRankedSchedule(config, suppliers, buyers);
  }
```

- [ ] **Step 5: Run the tests and the build**

Run: `npx vitest run src/features/scheduler/utils/generateRankedSchedule.test.ts`
Expected: PASS (9 tests).

Run: `npx vitest run`
Expected: all pass — **in particular every pre-existing scheduler test**, confirming the three other strategies are unchanged.

Run: `npm run build` — clean. `npm run lint` — 0 errors.

- [ ] **Step 6: Commit**

```bash
git add src/features/scheduler/utils/generateRankedSchedule.ts src/features/scheduler/utils/generateRankedSchedule.test.ts src/features/scheduler/utils/scheduler.ts
git commit -m "Wire the ranked strategy into generateSchedule"
```

---

### Task 8: Break-feasibility (capacity) report

**Files:**
- Create: `src/features/scheduler/utils/capacityReport.ts`
- Test: `src/features/scheduler/utils/capacityReport.test.ts`

**Interfaces:**
- Consumes: `selectMeetingPairs` (Task 5).
- Produces: `CapacityScenario`, `CapacityReport`, `buildCapacityReport({ suppliers, buyers, slotCounts, floor }): CapacityReport`.

- [ ] **Step 1: Write the failing test**

Create `src/features/scheduler/utils/capacityReport.test.ts`:

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/features/scheduler/utils/capacityReport.test.ts`
Expected: FAIL — cannot resolve `./capacityReport`.

- [ ] **Step 3: Write the implementation**

Create `src/features/scheduler/utils/capacityReport.ts`:

```ts
import type { Supplier, Buyer } from '../types';
import { selectMeetingPairs } from './selectMeetingPairs';

export interface CapacityScenario {
  slotCount: number;
  /** slotCount x min(#suppliers, #buyers) — the hard ceiling for this shape. */
  theoreticalCeiling: number;
  totalMeetings: number;
  minPerSupplier: number;
  meanPerSupplier: number;
  maxPerSupplier: number;
  suppliersBelowFloor: number;
  rank1Honored: number;
  rank1Requested: number;
  rank2Honored: number;
  rank2Requested: number;
}

export interface CapacityReport {
  floor: number;
  scenarios: CapacityScenario[];
}

export interface BuildCapacityReportInput {
  suppliers: Supplier[];
  buyers: Buyer[];
  /** Slot counts to compare, e.g. [12, 11] for "no break" vs "one break". */
  slotCounts: number[];
  floor: number;
}

/**
 * Compare what the schedule looks like at different slot counts, so the cost
 * of adding a break is a number to read rather than a guess.
 */
export function buildCapacityReport({
  suppliers,
  buyers,
  slotCounts,
  floor,
}: BuildCapacityReportInput): CapacityReport {
  const scenarios = slotCounts.map((slotCount): CapacityScenario => {
    const { selected, diagnostics } = selectMeetingPairs({
      suppliers,
      buyers,
      slotCount,
      floor,
    });

    const counts = diagnostics.perSupplier.map(d => d.selectedCount);
    const total = selected.length;

    return {
      slotCount,
      theoreticalCeiling: slotCount * Math.min(suppliers.length, buyers.length),
      totalMeetings: total,
      minPerSupplier: counts.length > 0 ? Math.min(...counts) : 0,
      meanPerSupplier: counts.length > 0 ? total / counts.length : 0,
      maxPerSupplier: counts.length > 0 ? Math.max(...counts) : 0,
      suppliersBelowFloor: diagnostics.perSupplier.filter(d => d.belowFloor).length,
      rank1Honored: diagnostics.rankHonored[1]?.honored ?? 0,
      rank1Requested: diagnostics.rankHonored[1]?.requested ?? 0,
      rank2Honored: diagnostics.rankHonored[2]?.honored ?? 0,
      rank2Requested: diagnostics.rankHonored[2]?.requested ?? 0,
    };
  });

  return { floor, scenarios };
}
```

- [ ] **Step 4: Run the tests and the build**

Run: `npx vitest run src/features/scheduler/utils/capacityReport.test.ts`
Expected: PASS (8 tests).

Run: `npx vitest run` — all pass. `npm run build` — clean. `npm run lint` — 0 errors.

- [ ] **Step 5: Commit**

```bash
git add src/features/scheduler/utils/capacityReport.ts src/features/scheduler/utils/capacityReport.test.ts
git commit -m "Add break-feasibility capacity report"
```

---

### Task 9: Capacity report panel

**Files:**
- Create: `src/features/scheduler/components/CapacityReportPanel.tsx`
- Modify: `src/features/scheduler/components/EventConfigPanel.tsx` (render the panel; add the `fairnessFloor` input and the `ranked` strategy option)

**Interfaces:**
- Consumes: `buildCapacityReport` (Task 8), `DEFAULT_FAIRNESS_FLOOR`, `hasRankedPreferences` (Task 1), `generateTimeSlots` from `../utils/timeUtils`, `useSchedule` from `../context/ScheduleContext`.
- Produces: default-exported `CapacityReportPanel`.

- [ ] **Step 1: Create the panel**

Create `src/features/scheduler/components/CapacityReportPanel.tsx`:

```tsx
import { useSchedule } from '../context/ScheduleContext';
import { buildCapacityReport } from '../utils/capacityReport';
import { DEFAULT_FAIRNESS_FLOOR, hasRankedPreferences } from '../utils/rankedPreferences';
import { generateTimeSlots } from '../utils/timeUtils';

export default function CapacityReportPanel() {
  const { suppliers, buyers, eventConfig } = useSchedule();

  if (!eventConfig) return null;

  const withRanks = suppliers.filter(hasRankedPreferences);
  if (withRanks.length === 0) {
    return (
      <div className="bg-gray-50 dark:bg-gray-800/50 border border-gray-200 dark:border-gray-700 rounded-lg p-4 text-sm text-gray-600 dark:text-gray-400">
        Import ranked preference forms to see the capacity report and the cost of a break.
      </div>
    );
  }

  const allSlots = generateTimeSlots(eventConfig);
  const meetingSlots = allSlots.filter(s => !s.isBreak).length;
  const floor = eventConfig.fairnessFloor ?? DEFAULT_FAIRNESS_FLOOR;

  // Compare the current shape against one slot given up to a break.
  const slotCounts = meetingSlots > 1 ? [meetingSlots, meetingSlots - 1] : [meetingSlots];
  const report = buildCapacityReport({ suppliers, buyers, slotCounts, floor });
  const [current, withBreak] = report.scenarios;

  const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

  return (
    <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
      <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700">
        <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
          Capacity &amp; break feasibility
        </h3>
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
          {withRanks.length} of {suppliers.length} suppliers have returned ranked forms.
          Fairness floor: {floor} meetings.
        </p>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 dark:bg-gray-700/50">
            <tr>
              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 dark:text-gray-400">
                Measure
              </th>
              {report.scenarios.map(s => (
                <th
                  key={s.slotCount}
                  className="px-4 py-2 text-right text-xs font-medium text-gray-500 dark:text-gray-400"
                >
                  {s.slotCount} slots
                  {withBreak && s.slotCount === withBreak.slotCount ? ' (1 break)' : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
            {[
              ['Capacity ceiling', (s: typeof current) => String(s.theoreticalCeiling)],
              ['Meetings scheduled', (s: typeof current) => String(s.totalMeetings)],
              ['Per supplier (min)', (s: typeof current) => String(s.minPerSupplier)],
              ['Per supplier (avg)', (s: typeof current) => fmt(s.meanPerSupplier)],
              ['Per supplier (max)', (s: typeof current) => String(s.maxPerSupplier)],
              ['Suppliers below floor', (s: typeof current) => String(s.suppliersBelowFloor)],
              [
                'Rank 1 honoured',
                (s: typeof current) => `${s.rank1Honored} / ${s.rank1Requested}`,
              ],
              [
                'Rank 2 honoured',
                (s: typeof current) => `${s.rank2Honored} / ${s.rank2Requested}`,
              ],
            ].map(([label, get]) => (
              <tr key={label as string}>
                <td className="px-4 py-2 text-gray-700 dark:text-gray-300">{label as string}</td>
                {report.scenarios.map(s => (
                  <td
                    key={s.slotCount}
                    className="px-4 py-2 text-right text-gray-900 dark:text-gray-100 tabular-nums"
                  >
                    {(get as (x: typeof current) => string)(s)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {withBreak && (
        <div className="px-4 py-3 bg-blue-50 dark:bg-blue-900/20 text-xs text-blue-800 dark:text-blue-200 border-t border-blue-200 dark:border-blue-800">
          <span className="font-semibold">Cost of a break:</span>{' '}
          {current.totalMeetings - withBreak.totalMeetings} meetings
          {withBreak.suppliersBelowFloor > current.suppliersBelowFloor && (
            <>
              {' '}and {withBreak.suppliersBelowFloor - current.suppliersBelowFloor} more
              supplier(s) dropping below the floor
            </>
          )}
          .
        </div>
      )}
    </div>
  );
}
```

- [ ] **Step 2: Add the ranked strategy option and fairness-floor input**

`EventConfigPanel.tsx` holds each field in **local state** and writes them all into one object in its save handler — there is no `updateEventConfig`. Follow that existing pattern exactly.

**(a)** Add the imports at the top:

```ts
import { DEFAULT_FAIRNESS_FLOOR, hasRankedPreferences } from '../utils/rankedPreferences';
import CapacityReportPanel from './CapacityReportPanel';
```

The panel needs the supplier list to decide whether `ranked` is selectable. Add `suppliers` to the existing `useSchedule()` destructure in this file.

**(b)** Add local state next to `optimizationEnabled` (after line 22):

```ts
const [fairnessFloor, setFairnessFloor] = useState(
  eventConfig?.fairnessFloor ?? DEFAULT_FAIRNESS_FLOOR
);
const rankedAvailable = suppliers.some(hasRankedPreferences);
```

**(c)** Add to the `useEffect` sync block (after line 35):

```ts
      setFairnessFloor(eventConfig.fairnessFloor ?? DEFAULT_FAIRNESS_FLOOR);
```

**(d)** Add to the config object in the save handler (after `optimizationEnabled,` at line 91):

```ts
      fairnessFloor,
```

**(e)** Add the fourth option to the `<select>` (after line 189):

```tsx
              <option value="ranked" disabled={!rankedAvailable}>
                Ranked Preferences{rankedAvailable ? '' : ' — import ranked forms first'}
              </option>
```

**(f)** Extend the strategy description chain (the ternary at lines 192-195) with a `ranked` arm:

```tsx
                : schedulingStrategy === 'ranked'
                ? 'Uses supplier rank-order forms. Fills a minimum per supplier first, then spends remaining capacity on top-ranked requests. For events where there is not enough time for every meeting.'
```

**(g)** Immediately after the closing `</p>` of that description, add the fairness-floor input:

```tsx
            {schedulingStrategy === 'ranked' && (
              <div className="mt-3">
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  Fairness floor (minimum meetings per supplier)
                </label>
                <input
                  type="number"
                  min={0}
                  max={24}
                  value={fairnessFloor}
                  onChange={e => setFairnessFloor(Number(e.target.value))}
                  className="w-24 border border-gray-300 dark:border-gray-600 rounded-md px-3 py-2 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                />
                <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                  Filled first, before remaining capacity is spent on top-ranked requests.
                  Best effort only: a supplier who marked too few buyers cannot reach it.
                </p>
              </div>
            )}
```

**(h)** Render `<CapacityReportPanel />` after the strategy block's closing `</div>`.

Remember the save handler must be used for `fairnessFloor` to persist — verify by saving, navigating away, and returning.

- [ ] **Step 3: Verify the build and check by hand**

Run: `npm run build` — clean. `npm run lint` — 0 errors. `npx vitest run` — all pass.

Then `npm run dev` and verify:
1. With no ranked forms imported, the panel shows the "Import ranked preference forms…" message and the `ranked` strategy option is disabled with its reason.
2. Import ranked forms for several suppliers. The panel populates.
3. Confirm the 12-slot column shows a **180** ceiling for 18 suppliers / 15 buyers, and the 11-slot column **165**.
4. Confirm the "Cost of a break" line appears with a non-negative meeting count.
5. Change the fairness floor to 9 and confirm "Suppliers below floor" rises.

- [ ] **Step 4: Commit**

```bash
git add src/features/scheduler/components/CapacityReportPanel.tsx src/features/scheduler/components/EventConfigPanel.tsx
git commit -m "Add capacity report panel and ranked strategy controls"
```

---

### Task 10: Ranked mode in the preferences UI

**Files:**
- Modify: `src/features/scheduler/components/PreferencesPanel.tsx`

**Interfaces:**
- Consumes: `hasRankedPreferences`, `MAX_RANK`, `deriveLegacyPreferenceFields` (Task 1); `useSchedule`.
- Produces: no new exports.

- [ ] **Step 1: Derive ranked mode and suppress the two "everyone" affordances**

At the top of `PreferencesPanel.tsx`, add:

```ts
import { MAX_RANK, deriveLegacyPreferenceFields, hasRankedPreferences } from '../utils/rankedPreferences';
```

Inside the component, after `currentSupplier` is computed (line 12), add:

```ts
// Ranked mode once any supplier has ranked data. "Meet everyone" and
// "Select All" are hidden here on purpose: in a capacity-capped event they
// express no priority at all, so the scheduler would be left to pick
// arbitrarily -- which is the exact problem ranking exists to solve.
const rankedMode = suppliers.some(hasRankedPreferences);
```

Wrap the "Meet everyone" radio (lines 97-106) so it renders only in classic mode:

```tsx
{!rankedMode && (
  <label className="flex items-center gap-2 cursor-pointer text-gray-900 dark:text-gray-100">
    {/* ...existing Meet everyone radio, unchanged... */}
  </label>
)}
```

Wrap the **"Select All"** button (lines 139-144) the same way:

```tsx
{!rankedMode && (
  <button
    onClick={selectAllBuyers}
    className="text-sm text-blue-500 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300"
  >
    Select All
  </button>
)}
```

- [ ] **Step 2: Show rank badges in the supplier list**

Replace the supplier-summary block (lines 73-79) with:

```tsx
              <div className="text-xs text-gray-500 dark:text-gray-400">
                {rankedMode && hasRankedPreferences(supplier) ? (
                  <>
                    {supplier.rankedPreferences!.filter(p => p.rank != null).length} ranked
                    {' · '}
                    {supplier.rankedPreferences!.filter(p => p.rank == null).length} willing
                  </>
                ) : (
                  <>
                    {supplier.preference === 'all' && 'Meeting everyone'}
                    {supplier.preference === 'include' &&
                      `Include list (${supplier.preferenceList.length})`}
                    {supplier.preference === 'exclude' &&
                      `Exclude list (${supplier.preferenceList.length})`}
                  </>
                )}
              </div>
```

- [ ] **Step 3: Add a rank editor for the selected supplier**

Add this handler inside the component:

```ts
const setBuyerRank = (buyerId: string, rank: number | undefined, willing: boolean) => {
  if (!currentSupplier) return;

  const others = (currentSupplier.rankedPreferences ?? []).filter(p => p.buyerId !== buyerId);
  const next = willing || rank !== undefined
    ? [...others, rank === undefined ? { buyerId } : { buyerId, rank }]
    : others;

  const sorted = next
    .slice()
    .sort((a, b) => (a.rank ?? MAX_RANK + 1) - (b.rank ?? MAX_RANK + 1));

  updateSupplier(currentSupplier.id, {
    rankedPreferences: sorted,
    ...deriveLegacyPreferenceFields(sorted),
  });
};
```

Then render a ranked editor in place of the include/exclude checkbox list when `rankedMode` is true. Put it immediately before the existing `{currentSupplier.preference !== 'all' && (` block and gate that block on `{!rankedMode && currentSupplier.preference !== 'all' && (`:

```tsx
{rankedMode && (
  <div>
    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
      Rank buyers 1&ndash;{MAX_RANK}, or mark &quot;willing&quot;. Unmarked buyers are never
      scheduled.
    </label>
    <div className="border border-gray-200 dark:border-gray-700 rounded-md max-h-80 overflow-y-auto divide-y divide-gray-200 dark:divide-gray-700">
      {buyers.map(buyer => {
        const pref = currentSupplier.rankedPreferences?.find(p => p.buyerId === buyer.id);
        return (
          <div key={buyer.id} className="flex items-center gap-3 px-3 py-2">
            <select
              value={pref?.rank ?? ''}
              onChange={e =>
                setBuyerRank(
                  buyer.id,
                  e.target.value === '' ? undefined : Number(e.target.value),
                  e.target.value === '' ? !!pref : false,
                )
              }
              className="w-16 px-2 py-1 text-sm border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
            >
              <option value="">&mdash;</option>
              {Array.from({ length: MAX_RANK }, (_, i) => i + 1).map(r => (
                <option key={r} value={r}>{r}</option>
              ))}
            </select>
            <label className="flex items-center gap-1.5 text-xs text-gray-600 dark:text-gray-400">
              <input
                type="checkbox"
                checked={!!pref && pref.rank == null}
                disabled={!!pref?.rank}
                onChange={e => setBuyerRank(buyer.id, undefined, e.target.checked)}
                className="rounded"
              />
              willing
            </label>
            <span className="text-sm text-gray-900 dark:text-gray-100 truncate">{buyer.name}</span>
            <span className="text-xs text-gray-500 dark:text-gray-400 truncate">
              ({buyer.organization})
            </span>
          </div>
        );
      })}
    </div>
    <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
      {currentSupplier.rankedPreferences?.length ?? 0} buyer(s) selected
    </p>
  </div>
)}
```

- [ ] **Step 4: Verify the build and check by hand**

Run: `npm run build` — clean. `npm run lint` — 0 errors. `npx vitest run` — all pass.

Then `npm run dev` and verify:
1. **Before** importing any ranked form: "Meet everyone" and "Select All" are both still present. Classic mode is unharmed.
2. Import a ranked form. Both affordances disappear.
3. The supplier list shows "N ranked · M willing".
4. Set a rank via the dropdown; confirm it persists on reselecting the supplier.
5. Check "willing" on an unranked buyer; confirm it persists and that the checkbox is disabled once a rank is assigned.
6. Clear a rank back to "—"; confirm the buyer drops out of the selection.

- [ ] **Step 5: Commit**

```bash
git add src/features/scheduler/components/PreferencesPanel.tsx
git commit -m "Add ranked mode to the preferences panel"
```

---

### Task 11: Below-floor banner above the schedule

**Files:**
- Create: `src/features/scheduler/components/BelowFloorBanner.tsx`
- Modify: `src/features/scheduler/components/SchedulePanel.tsx` (render the banner)

**Interfaces:**
- Consumes: `selectMeetingPairs` (Task 5), `DEFAULT_FAIRNESS_FLOOR`, `hasRankedPreferences` (Task 1), `generateTimeSlots`, `useSchedule`.
- Produces: default-exported `BelowFloorBanner`.

- [ ] **Step 1: Create the banner**

Follow the existing `ScheduleIntegrityBanner.tsx` for placement and styling conventions. Create `src/features/scheduler/components/BelowFloorBanner.tsx`:

```tsx
import { useSchedule } from '../context/ScheduleContext';
import { selectMeetingPairs } from '../utils/selectMeetingPairs';
import { DEFAULT_FAIRNESS_FLOOR, hasRankedPreferences } from '../utils/rankedPreferences';
import { generateTimeSlots } from '../utils/timeUtils';

export default function BelowFloorBanner() {
  const { suppliers, buyers, eventConfig } = useSchedule();

  if (!eventConfig || eventConfig.schedulingStrategy !== 'ranked') return null;
  if (!suppliers.some(hasRankedPreferences)) return null;

  const meetingSlots = generateTimeSlots(eventConfig).filter(s => !s.isBreak).length;
  const floor = eventConfig.fairnessFloor ?? DEFAULT_FAIRNESS_FLOOR;

  const { diagnostics } = selectMeetingPairs({
    suppliers,
    buyers,
    slotCount: meetingSlots,
    floor,
  });

  const below = diagnostics.perSupplier.filter(d => d.belowFloor);
  if (below.length === 0) return null;

  const nameOf = (id: string) => suppliers.find(s => s.id === id)?.companyName ?? id;

  return (
    <div className="mb-4 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg p-4">
      <h3 className="text-sm font-semibold text-amber-900 dark:text-amber-200">
        {below.length} supplier{below.length === 1 ? '' : 's'} below the fairness floor of {floor}
      </h3>
      <p className="mt-1 text-xs text-amber-800 dark:text-amber-300">
        These suppliers marked too few buyers to fill a schedule. Unmarked buyers are never
        scheduled, so this can only be fixed by collecting more selections from them.
      </p>
      <ul className="mt-2 space-y-0.5 text-xs text-amber-800 dark:text-amber-300">
        {below.map(d => (
          <li key={d.supplierId}>
            <span className="font-medium">{nameOf(d.supplierId)}</span>: {d.selectedCount} meeting
            {d.selectedCount === 1 ? '' : 's'} from {d.eligibleCount} buyer
            {d.eligibleCount === 1 ? '' : 's'} selected
          </li>
        ))}
      </ul>
    </div>
  );
}
```

- [ ] **Step 2: Render it above the schedule**

In `src/features/scheduler/components/SchedulePanel.tsx`, find where `ScheduleIntegrityBanner` is rendered and add `<BelowFloorBanner />` immediately after it, importing it at the top:

```tsx
import BelowFloorBanner from './BelowFloorBanner';
```

- [ ] **Step 3: Verify the build and check by hand**

Run: `npm run build` — clean. `npm run lint` — 0 errors. `npx vitest run` — all pass.

Then `npm run dev` and verify:
1. With the `ranked` strategy and all suppliers above the floor, no banner appears.
2. Edit one supplier down to 2 selections. The banner appears, names that supplier, and shows 2 meetings from 2 buyers selected.
3. Switch the strategy to `equitable`. The banner disappears — it is ranked-mode only.

- [ ] **Step 4: Commit and push the whole feature**

```bash
git add src/features/scheduler/components/BelowFloorBanner.tsx src/features/scheduler/components/SchedulePanel.tsx
git commit -m "Add below-floor banner for ranked schedules"
git push origin master
```

Then confirm the deploy:

```bash
gh api repos/lucasfarrar74/cdfa-hub/deployments/$(gh api repos/lucasfarrar74/cdfa-hub/deployments --jq '.[0].id')/statuses --jq '.[0].state'
```

Expected: `success`.

- [ ] **Step 5: End-to-end check against the real event shape**

In the deployed app, not just dev:

1. Event 2026-12-10, 10:00–13:00, 15 min, no breaks. 18 suppliers, 15 buyers.
2. Generate ranked forms, fill several in, import them.
3. Read the capacity report; decide on the break.
4. Set strategy to `ranked`, generate.
5. Confirm: no double-bookings visible in the grid; no supplier or buyer appears twice in any row/column; meeting counts match the capacity report's "Meetings scheduled".
6. Confirm the existing `ScheduleIntegrityBanner` does **not** fire — Stage 2 should make stacks impossible.
7. Export to Excel and confirm the schedule renders.

---

## Notes for the executor

- **Stop and report after Task 4.** It is the deadline-critical checkpoint: forms must reach 18 suppliers on 2026-12-02. Do not roll past it silently.
- `findAllDoubleBookings` and `generateId` are existing exports. If either signature differs from what the tests assume, adapt the test — do **not** modify `conflictDetection.ts` or `timeUtils.ts`.
- `EventConfigPanel.tsx` (Task 9) and `PreferenceFormPanel.tsx` (Task 4) were read while planning, so their snippets match the real code. `SchedulePanel.tsx` (Task 11) was **not** — it is ~1600 lines, so locate the `ScheduleIntegrityBanner` render site and match what is already there.
- `fairnessFloor` lives in local state in `EventConfigPanel` and only persists via that panel's save handler. Changing the input alone does nothing until the config is saved.
- If any task reveals that the spec is wrong rather than the plan, stop and say so rather than improvising a different design.
