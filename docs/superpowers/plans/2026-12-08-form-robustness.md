# Preference-Form Robustness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop the importer discarding a supplier's expressed interest, and make "also willing" settable by hand.

**Architecture:** One rule in the parser — any content in either column that is not an explicit negation means "will meet"; only a blank row is a hard exclude. One control in the editor — a three-state select per buyer, replacing a rank select plus a disabled checkbox.

**Tech Stack:** React 19, TypeScript 5.9 strict (`verbatimModuleSyntax`, `erasableSyntaxOnly`, `noUnusedLocals`), Vitest, `xlsx` 0.18.5 (community edition).

**Spec:** [`docs/superpowers/specs/2026-12-08-form-robustness-design.md`](../specs/2026-12-08-form-robustness-design.md)

## Global Constraints

- **Event is 2026-12-10, two days out.** Forms are already with suppliers.
- **`RANKED_HEADER_RANK` (`RANK (1-5)`) must not change.** It is the string the importer uses to detect a ranked form; changing it orphans every form in circulation.
- **A blank row stays a hard exclude.** Recovery only ever promotes *content* to willing; it never invents interest from an empty cell.
- **Widening is the safe direction.** An unwanted meeting the operator can see and cancel beats a silent exclusion nobody notices.
- Every write of `rankedPreferences` must spread `deriveLegacyPreferenceFields(sorted)` alongside it. Those legacy fields are what enforce hard exclude downstream.
- 234 tests pass today. `npx vitest run` green, `npm run build` clean, `npm run lint` 0 errors (9 pre-existing `react-hooks/exhaustive-deps` warnings expected).
- Commit with `git add <specific files>`; never `git add .`.

## Review Focus

Five inputs the spec implies but does not pin. Each has a test in the task that owns the code.

1. **An explicit "no" in the rank column with the willing column blank** must be NOT scheduled. Promoting it to willing would schedule a buyer the supplier refused. (Task 1)
2. **`0` means different things per column.** In the willing column it is a negation; in the rank column it is an out-of-range number, so the row is willing. Both pinned. (Task 1)
3. **Text holding more than one number, e.g. `1 or 2`.** Decision: the first integer wins. Pinned so it is deliberate rather than incidental. (Task 1)
4. **A huge or negative rank (`999`, `-3`).** Must become willing without throwing. (Task 1)
5. **`recoveredCount` must not count a clean row.** A form needing no interpretation must report 0, or the operator learns to ignore the signal. (Task 1)

---

### Task 1: Parser recovers every expression of interest

**Files:**
- Modify: `src/features/scheduler/utils/rankedPreferenceParse.ts`
- Test: `src/features/scheduler/utils/rankedPreferenceParse.test.ts`

**Interfaces:**
- Consumes: `MAX_RANK`, `deriveLegacyPreferenceFields` from `./rankedPreferences`; `findBestBuyerMatch` from `./matchBuyer`.
- Produces: `ParsedRankedPreferences` gains `recoveredCount: number`. `parseRankedPreferenceWorkbook(wb, buyers, minSelections)` signature unchanged.

- [ ] **Step 1: Invert the two tests that encode the bug**

`rankedPreferenceParse.test.ts:79` — rename `'warns on a rank outside 1..5 and drops it'` to `'keeps a rank beyond the top 5 as also willing'`, and replace its assertions:

```ts
const parsed = parseRankedPreferenceWorkbook(filled({ b1: { rank: 7 } }), buyers, 8);
expect(parsed!.preferences).toEqual([
  { buyerId: 'b1', buyerName: 'Buyer b1', rank: undefined, willing: true },
]);
expect(parsed!.warnings.join(' ')).toContain('also willing');
expect(parsed!.recoveredCount).toBe(1);
```

`rankedPreferenceParse.test.ts:85` — in `'warns when a cell holds non-numeric text instead of a rank'`, the `'maybe'` row must now survive as willing. Replace the single warning assertion with:

```ts
expect(parsed!.preferences).toHaveLength(1);
expect(parsed!.preferences[0]).toMatchObject({ buyerId: 'b1', willing: true });
expect(parsed!.recoveredCount).toBe(1);
```

- [ ] **Step 2: Add the failing tests for the new rule**

Append a `describe('parseRankedPreferenceWorkbook - error recovery')` block. One test per case, each asserting the resulting `preferences` entry (or its absence) and `recoveredCount`:

```ts
// The reported case, end to end.
it('keeps all 15 buyers when a supplier ranks 1-8 and marks X for the rest', () => {
  // ranks 1..8 on b1..b8, 'X' in the willing column on b9..b15
  expect(parsed!.preferences).toHaveLength(15);
  expect(parsed!.preferences.filter(p => p.rank !== undefined).map(p => p.rank)).toEqual([1, 2, 3, 4, 5]);
  expect(parsed!.preferences.filter(p => p.willing)).toHaveLength(10);
  expect(parsed!.recoveredCount).toBe(3);
});

it('reads an ordinal as its number', () => {        // '1st'  -> rank 1
it('reads a hash-prefixed number as its number', () => {  // '#3' -> rank 3
it('takes the first integer when a cell holds several', () => {  // '1 or 2' -> rank 1
it('keeps a non-numeric rank cell as also willing', () => {      // 'top'
it('keeps a decimal rank as also willing', () => {               // '1.5'
it('keeps a huge rank as also willing without throwing', () => { // '999'
it('keeps a negative rank as also willing', () => {              // '-3'
it('treats 0 in the rank column as out of range, so also willing', () => {
it('treats an explicit no in the rank column as not scheduled', () => {
  // rank cell 'no', willing blank -> buyer absent from preferences
});
it('treats 0 in the willing column as not a mark', () => {
it('counts any non-empty willing cell as a mark', () => {        // '3' in willing column
it('reports recoveredCount 0 for a clean form', () => {
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `npx vitest run src/features/scheduler/utils/rankedPreferenceParse.test.ts`
Expected: the inverted tests and the new block fail; `recoveredCount` is undefined.

- [ ] **Step 4: Implement the recovery in `rankedPreferenceParse.ts`**

Add two module-level negation sets and one helper, then rewrite the rank/willing branch of the row loop to use them.

```ts
/** Text a supplier writes to mean "no". Checked case-insensitively after trimming. */
const NEGATIONS = new Set(['-', '–', '—', 'no', 'n', 'none', 'n/a', 'na', 'false', 'nil']);
/** The willing column is checkbox-like, so 0 means no there. In the rank column 0 is a number. */
const WILLING_NEGATIONS = new Set([...NEGATIONS, '0']);

/**
 * Read a rank cell. `hadContent` is true when the cell expressed interest even
 * though no usable rank came out of it — that is what promotes the row to
 * willing instead of discarding it.
 */
function parseRankCell(raw: unknown): { rank?: number; hadContent: boolean; note?: string };
```

`parseRankCell`: trim; empty or in `NEGATIONS` → `{ hadContent: false }`. Otherwise `hadContent: true`; match the first integer with `/-?\d+/`; no match → note that it could not be read; in `1..MAX_RANK` → that rank, with a note when the raw text was not exactly the number; outside the range → no rank, note that it was beyond the top `MAX_RANK`.

`isMarked` becomes: trimmed, non-empty, and not in `WILLING_NEGATIONS`.

Row loop: a row is a selection when `rank !== undefined || hadContent || willingMarked`. Keep the existing duplicate-rank warning, the both-marked warning, and the unmatched-buyer drop unchanged. Increment `recoveredCount` once per row that became a selection only because of a note (i.e. `hadContent` was true but `rank` undefined, or the raw text was not exactly its number). Warnings must say what happened — `beyond the top 5 — kept as "also willing"` — never "ignored".

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npx vitest run src/features/scheduler/utils/rankedPreferenceParse.test.ts` — all pass.
Run: `npx vitest run` — 234 existing still green.
Run: `npx tsc -b` and `npm run lint` — clean, 0 errors.

- [ ] **Step 6: Tell future suppliers that extra ranks are fine**

`src/features/scheduler/utils/rankedPreferenceExcel.ts` — add one line to the instruction block
stating that numbering past the top `MAX_RANK` is acceptable and will be read as "also willing".
This only helps the next event, since forms are already distributed, but it costs nothing now.

**Do not touch `RANKED_HEADER_RANK`** — it is the form-detection string. `rankedPreferenceExcel.test.ts`
asserts the instruction block still contains the expected range and minimum (`8-10`, `8 minimum`);
both must keep passing.

- [ ] **Step 7: Commit**

```bash
git add src/features/scheduler/utils/rankedPreferenceParse.ts src/features/scheduler/utils/rankedPreferenceParse.test.ts src/features/scheduler/utils/rankedPreferenceExcel.ts
git commit -m "Recover imperfect preference-form entries instead of discarding them"
```

---

### Task 2: Import preview reports what needed interpreting

**Files:**
- Modify: `src/features/scheduler/components/PreferenceFormPanel.tsx`

**Interfaces:**
- Consumes: `ParsedRankedPreferences.recoveredCount` (Task 1).
- Produces: nothing other tasks use.

- [ ] **Step 1: Carry the count into the preview row**

Add `recovered?: number` to the `importResults` state type (the object literal at ~line 43) and set it from `p.recoveredCount` in the `rankedResults` map (~line 200). Classic rows leave it unset.

- [ ] **Step 2: Show it**

In the ranked row's cell group, show the recovered count when it is above 0, styled like the existing amber warning text, reading e.g. `3 recovered`. The existing per-supplier warnings block already lists the detail; this is the at-a-glance signal that a form needed interpreting.

- [ ] **Step 3: Verify**

Run: `npx tsc -b`, `npm run lint`, `npx vitest run` — all clean. No component tests exist in this repo; the browser check is in Task 3's verification.

- [ ] **Step 4: Commit**

```bash
git add src/features/scheduler/components/PreferenceFormPanel.tsx
git commit -m "Surface recovered-selection count in the import preview"
```

---

### Task 3: One three-state control per buyer

**Files:**
- Modify: `src/features/scheduler/components/PreferencesPanel.tsx`

**Interfaces:**
- Consumes: `MAX_RANK`, `deriveLegacyPreferenceFields` from `../utils/rankedPreferences`.
- Produces: nothing other tasks use. `setBuyerRank` is removed; it has no callers outside this file (verified).

- [ ] **Step 1: Replace the handler**

Remove `setBuyerRank(buyerId, rank, willing)`. Add:

```ts
type BuyerState = 'none' | 'willing' | number;
const setBuyerState = (buyerId: string, state: BuyerState) => { /* ... */ };
```

`'none'` removes the buyer's entry; `'willing'` stores `{ buyerId }`; a number stores `{ buyerId, rank: state }`. Sort as now — by `rank ?? MAX_RANK + 1` — and write `rankedPreferences` together with `...deriveLegacyPreferenceFields(sorted)` in a single `updateSupplier` call.

- [ ] **Step 2: Replace the two controls with one select**

Per buyer row, one `<select>` whose value derives from the existing pref: no entry → `''`, entry without a rank → `'willing'`, entry with a rank → `String(rank)`. Options in this order: `Not scheduled` (value `''`), `Also willing` (value `'willing'`), then `1`..`MAX_RANK`. `onChange` maps `''`→`'none'`, `'willing'`→`'willing'`, otherwise `Number(value)`.

Wide enough for "Not scheduled" — the current `w-16` is not. Colour the select by state so a column of 15 scans at a glance: ranked blue, willing amber, not-scheduled muted.

- [ ] **Step 3: Reword the two labels**

The helper text above the list currently reads "Rank buyers 1–5, or mark willing. Unmarked buyers are never scheduled." Reword for a single control, keeping the warning that a not-scheduled buyer is never scheduled.

The summary line below becomes `5 ranked · 7 willing · 3 not scheduled`, counting from `buyers` and `currentSupplier.rankedPreferences`.

- [ ] **Step 4: Verify in the browser**

Run `npx tsc -b`, `npm run lint`, `npx vitest run` — all clean. Then `npm run dev` and, with a ranked project:

1. Cycle one buyer `Not scheduled → Also willing → 1 → Also willing → Not scheduled`, confirming each is a single change and the persisted `rankedPreferences` matches at every step.
2. Confirm the ranked→willing transition keeps the buyer — the bug this task fixes.
3. Confirm `preference` and `preferenceList` stay in step with `rankedPreferences` after each change.
4. Confirm the summary counts are right.
5. Import the reported form shape (ranks 1–8, X for the rest) and confirm all 15 buyers appear, b6–b8 as `Also willing`, and the preview showed `3 recovered`.

- [ ] **Step 5: Commit, push, confirm the deploy**

```bash
git add src/features/scheduler/components/PreferencesPanel.tsx
git commit -m "Replace rank select and willing checkbox with one three-state control"
git push origin master
```

Then confirm the Vercel deployment serves the new commit before telling the user it is live.
