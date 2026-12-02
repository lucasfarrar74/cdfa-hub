# Ranked-preference scheduling — design

**Date:** 2026-12-02
**Target event:** Thursday 2026-12-10, 10:00–13:00
**Status:** approved for planning

---

## 1. Problem

The 2026-12-10 event is **oversubscribed and cannot be made to fit.**

| Quantity | Value |
| --- | --- |
| Window | 10:00–13:00 (180 min) |
| Slot length | 15 min (fixed — shorter is not acceptable) |
| Slots | **12** |
| Suppliers | 18 (fixed) |
| Buyers | 15 (fixed) |
| Concurrent meetings per slot | **15** (buyer-limited) |
| Total meeting capacity | **180** |
| Full matrix (every supplier × every buyer) | 270 |
| Coverage ceiling | **67 %** |

Buyers are the bottleneck, not suppliers and not the 12-meeting
per-supplier cap (which is never reached). Consequences:

- Each supplier will meet **8–10** of the 15 buyers.
- ~100–120 of the 270 possible pairings will not happen.
- **Three suppliers are necessarily idle in every slot.** The event is
  zero-sum: every meeting granted to one supplier is denied to another.
  There is no spare capacity to absorb anything.

With one break slot the ceiling falls to 165 (≈9.2 per supplier); with
two, to 150 (≈8.3).

Because capacity is fixed, the only real decision is **which 40 % of
meetings get cut, and on what basis.** The current preference model
cannot express that basis: `Supplier.preference` is
`'all' | 'include' | 'exclude'` with a flat, unordered `preferenceList`
(`src/features/scheduler/types/index.ts:23-24`). It has no way to say
"buyer A matters more to me than buyer B."

## 2. Scope and non-goals

**In scope:** a new, opt-in scheduling mode driven by supplier rankings;
a new preference form that collects them; a report that quantifies the
cost of a break.

**Explicit non-goals:**

- **Not replacing the default.** `efficient`, `spaced` and `equitable`
  keep their current code, tests and behaviour. Untouched.
- Not changing the existing preference form. A separate generator is
  added alongside it.
- Not buyer-side rankings. Suppliers rank; buyers do not.
- Not gap minimisation. See §6.4.

## 3. Decisions taken

| Decision | Choice | Rationale |
| --- | --- | --- |
| Optimisation goal | **Floor, then value** | Guarantee a minimum per supplier, then spend remaining capacity on the highest-ranked requests. |
| Who ranks | **Suppliers rank buyers** | Buyer-side ranking was considered and declined. |
| Form depth | **Top 5 ranked + "also willing" checkboxes** | Low burden; yields exactly the two tiers the algorithm needs. |
| Unselected buyers | **Hard exclude — never scheduled** | Stated intent is absolute. |
| Break | **Deferred** until preferences are in, decided from data | See §6.3. |
| Delivery | **New fourth strategy**, default untouched | |
| "Select all" | **Suppressed in ranked mode only** | See §7.3. |

### 3.1 Known tension, accepted

**Hard exclude makes the fairness floor best-effort, not a guarantee.**
A supplier who ranks 5 buyers and marks nothing else can receive at most
5 meetings — the floor phase has nothing legal to draw from.

This is accepted. It is mitigated in the form and the import, not the
algorithm:

- The form states in bold that unmarked buyers will **never** be
  scheduled, and asks for 5 ranked **plus at least 3 "also willing"**
  (8 minimum) as a stated requirement.
- Import flags every supplier below 8 selections as "cannot reach the
  floor," with their count, so they can be chased **before** the event
  rather than discovered the night before.

## 4. Critical path

The binding constraint is **form turnaround, not build time**: 18
suppliers returning forms in five days across a weekend.

| When | What |
| --- | --- |
| Wed 12-02 | Ship form change. **Distribute to all 18 suppliers.** |
| Thu 12-03 – Sun 12-06 | Build scheduler. Forms return. |
| **Mon 12-07 EOD** | **Hard deadline for returned forms.** Chase Friday. |
| Tue 12-08 | Import. Run feasibility report. **Decide the break.** |
| Tue–Wed 12-09 | Generate, review, hand-adjust, exports, sign-in sheets. |
| Thu 12-10 | Event. |

**Fallback if the build slips:** the form change is independently
useful. Ranked data in the model plus manual adjustment in the existing
UI gets through Thursday with no new scheduling algorithm.

## 5. Data model

```ts
// New
export interface BuyerPreference {
  buyerId: string;
  rank?: number;   // 1..5, lower = higher priority. Absent => "willing" tier.
}

// Supplier gains one optional field
rankedPreferences?: BuyerPreference[];   // ranked + willing; omission = hard exclude

// SchedulingStrategy gains one member
export type SchedulingStrategy =
  'efficient' | 'spaced' | 'equitable' | 'ranked';

// Project gains
preferenceMode?: 'classic' | 'ranked';   // default 'classic'

// EventConfig gains
fairnessFloor?: number;   // default 6
```

### 5.1 Backwards compatibility by derivation

When `rankedPreferences` is written, the legacy fields are derived:

- `preference = 'include'`
- `preferenceList = rankedPreferences.map(p => p.buyerId)`

This is deliberate. Hard-exclude semantics then fall out of the
`include` logic that **already exists and is already tested** in
`scheduler.ts`, `schedulerAsync.ts`, `conflictDetection.ts` and
`resolveScheduleStacks.ts`. No existing consumer changes, and every
current project keeps working untouched.

### 5.2 Scoring

| Tier | Value |
| --- | --- |
| rank 1 | 5.0 |
| rank 2 | 4.0 |
| rank 3 | 3.0 |
| rank 4 | 2.0 |
| rank 5 | 1.0 |
| willing (no rank) | 0.5 |
| unmarked | **ineligible** |

Rank *r* scores `6 - r`. The 0.5 gap keeps any ranked pair strictly
preferred to any willing pair.

## 6. Algorithm

Two independent stages. The split rests on **König's edge-colouring
theorem**: a bipartite graph of maximum degree Δ decomposes into exactly
Δ matchings. So if no supplier and no buyer is assigned more than
`slotCount` meetings, that set **can always** be laid out in
`slotCount` slots with nobody double-booked.

Stage 1 enforces that cap; Stage 2 therefore cannot fail. Double-booking
becomes **arithmetically impossible rather than detected and repaired.**

The three existing integrity defences (write-time guards,
remote-snapshot check, on-open banner) stay exactly as they are, as
backstop.

### 6.1 Stage 1 — select the meeting set

```
selectMeetingPairs({ suppliers, buyers, slotCount, floor })
  -> { selected: SelectedPair[], diagnostics: SelectionDiagnostics }
```

Pure function. `SelectedPair = { supplierId, buyerId, value, tier }`.

`slotCount` is the number of **meeting** slots — break slots excluded.
For this event: 12 with no break, 11 with one. Since `slotCount <= 12`
in every scenario here, the stated per-supplier maximum of 12 meetings
is satisfied automatically and needs no separate cap. Should a future
event want a per-supplier maximum *below* `slotCount`, it would be an
additional `min()` in the Phase A and Phase B capacity checks.

1. **Build eligible pairs.** For each supplier, one pair per entry in
   `rankedPreferences` whose `buyerId` resolves to a real buyer. Score
   per §5.2. Nothing else is ever eligible.
2. **Phase A — floor.** Repeat `floor` times: iterate suppliers ordered
   by *eligible-pair count ascending* (most-constrained first, so sparse
   forms are not starved by suppliers with many options). For each
   supplier below both `floor` and `slotCount`, take its highest-value
   unselected eligible pair whose buyer is below `slotCount`. Tie-break:
   value desc, then buyer load asc, then buyer id.
3. **Phase B — value.** Walk value tiers 5.0 → 0.5. Within each tier,
   repeatedly take the pair whose supplier has the fewest selected
   meetings, provided both supplier and buyer are below `slotCount`.
   Tie-break: buyer load asc, then supplier id, then buyer id.

All tie-breaks are by stable id so output is deterministic and testable.

**Invariants Stage 1 must guarantee:**

- Never selects a pair absent from `rankedPreferences` (hard exclude).
- `supplierCount[s] <= slotCount` for every supplier.
- `buyerCount[b] <= slotCount` for every buyer.
- No duplicate pair.

`SelectionDiagnostics` carries per-supplier count, eligible count and
below-floor flag; plus honoured-vs-requested counts per rank tier.

### 6.2 Stage 2 — assign to slots

```
assignPairsToSlots({ selected, meetingSlots })
  -> { meetings: Meeting[], unplaced: SelectedPair[] }
```

**The intuitive algorithm is wrong and must not be used.** "Fill each
slot with the largest possible batch of simultaneous meetings" can
require **3 slots where 2 suffice**, because a maximum batch may skip
the very participant who is busiest, leaving their full degree in the
remainder. Verified counterexample:

> Suppliers `s1, s2`; buyers `b1, b2, b3`. Pairs `s1-b1, s2-b1, s1-b2,
> s2-b3`. Max degree Δ = 2, and 2 slots do suffice
> (`s1-b1, s2-b3` / `s2-b1, s1-b2`). But `{s1-b2, s2-b3}` is a
> *maximum* batch that omits `b1` entirely, leaving `s1-b1` and
> `s2-b1` — both needing `b1`, hence two further slots. Total 3.

Use the constructive König decomposition instead:

`meetingSlots` excludes break slots, and `meetingSlots.length` must
equal the `slotCount` Stage 1 was run with. A mismatch is a programming
error and should throw rather than silently drop meetings.

1. Let `Δ` = the largest number of selected meetings held by any single
   supplier or buyer. (`Δ <= slotCount`, guaranteed by Stage 1.)
2. Pad both sides to `N = max(#suppliers, #buyers)` with dummy
   vertices. Here: 3 dummy buyers, giving 18 × 18.
3. Add dummy edges until every vertex has degree exactly `Δ`: while some
   supplier and some buyer are both below `Δ`, add an edge between them.
   Always possible, since the two sides have equal total degree.
   Represent as an integer multiplicity matrix with a parallel boolean
   `real[u][v]`.
4. Repeat `Δ` times: find a perfect matching over the support of the
   matrix (Kuhn's augmenting-path algorithm is ample at this size).
   Equal row and column sums guarantee one exists. Emit a `Meeting` for
   each matched pair carrying a real edge — **preferring real edges over
   dummies** — and decrement.
5. Slots beyond `Δ` stay empty.

Because every vertex is matched exactly `Δ` times and real edges are
consumed first, **every selected pair is placed.** `unplaced` is
therefore always empty in correct operation; a non-empty `unplaced` is a
bug signal, surfaced rather than swallowed.

Cost at this scale: 12 rounds × Kuhn's over 18 × 18 — negligible.

### 6.3 Stage 3 — break-feasibility report

Read-only. Runs Stage 1 twice, at `slotCount` 12 and 11, and presents
both side by side:

- total meetings scheduled
- meetings per supplier: min / mean / max
- count of suppliers below the fairness floor
- share of rank-1 and rank-2 requests honoured

The break decision becomes reading two columns. Expected shape:
**12 slots → 180 ceiling** vs **11 slots → 165**.

### 6.4 Gap minimisation — deliberately omitted

With 18 suppliers over 15 buyers, a supplier receiving 9–10 meetings in
12 slots has at most 2–3 idle slots regardless of layout, so gap
optimisation buys very little here. The existing compaction pass is also
historically the source of the double-booking regression fixed in PR #1.
Omitted on purpose; revisit only if real output looks ragged.

## 7. Preference form

### 7.1 Generator

A **separate** `generateRankedPreferenceWorkbook`, not an edit to
`generatePreferenceWorkbook`. Zero risk to past or future classic
events. The availability sheet is shared; only the preference sheet
differs.

Preference sheet layout:

```
MEETING PREFERENCE FORM — RANKED

Supplier:  <company>
Contact:   <name>
Email:     <email>

IMPORTANT — PLEASE READ
Only buyers you rank or mark "also willing" can be scheduled.
Any buyer you leave blank will NEVER be scheduled.
There is not enough time for every meeting: you will receive roughly
8-10 of 15. Rank your top 5 AND mark at least 3 more as "also willing"
(8 minimum) or we cannot fill your schedule.

BUYER | ORGANIZATION | RANK (1-5) | ALSO WILLING (X)
```

### 7.2 Parser

`ParsedRankedPreferences`:

```ts
{
  supplierId: string;
  supplierName: string;
  preferences: Array<{
    buyerId: string;
    buyerName: string;
    rank?: number;
    willing: boolean;
  }>;
  availabilityRestrictions: AvailabilityRestriction[];
  warnings: string[];
}
```

**Form type is auto-detected** by the presence of the `RANK (1-5)`
header, so the operator cannot mis-import by choosing the wrong button.
Buyer-name resolution reuses the existing `findBestBuyerMatch`.

Suppliers will fill this in imperfectly. These are surfaced as warnings,
never silently guessed:

- duplicate rank values
- rank outside 1–5
- non-numeric, non-empty rank cell
- both rank and "willing" marked (treated as ranked, warned)
- fewer than 8 total selections → **"cannot reach floor"**, with count
- unmatched buyer name

### 7.3 Removing "select all"

Two affordances express "everyone, equally," which in a capacity-capped
event gives the scheduler no guidance and forces arbitrary choices. Both
are suppressed **when `preferenceMode === 'ranked'`** and left fully
intact in classic mode:

- the **"Select All"** button, `PreferencesPanel.tsx:140-143`
- the **"Meeting everyone"** radio (`preference: 'all'`),
  `PreferencesPanel.tsx:101-102`

The ranked form offers no equivalent. Note that marking *all* buyers
"also willing" remains permitted and is in fact desirable — the top 5
ranking still supplies the discrimination the scheduler needs.

## 8. UI

| Surface | Change |
| --- | --- |
| `PreferencesPanel` | In ranked mode: rank inputs per buyer, willing checkbox, no "Select All", no "Meeting everyone". Classic mode unchanged. |
| Strategy selector | Add `ranked`. Disabled with a stated reason when `preferenceMode !== 'ranked'` or no ranked data exists. |
| `CapacityReportPanel` (new) | The §6.3 two-scenario comparison. |
| Below-floor banner | Lists suppliers under the floor. Follows the preference-violations banner pattern already shipped. |
| Event Setup | `fairnessFloor` input, default 6. |

## 9. Testing

All four computational pieces are pure functions in
`src/features/scheduler/utils/`, matching the existing `utils/` +
Vitest pattern. Required tests:

**Stage 1**
- never selects an unmarked buyer (the hard-exclude guarantee)
- respects `slotCount` caps on both suppliers and buyers
- reaches the floor when the eligible pool allows
- reports below-floor suppliers when it does not
- most-constrained-first ordering: a sparse supplier is not starved
- deterministic across runs

**Stage 2**
- output contains **zero** double-bookings, asserted with the existing
  `findAllDoubleBookings`
- **every** selected pair is placed; `unplaced` is empty
- succeeds on the §6.2 counterexample within Δ slots
- never exceeds the available slot count

**Property test** — 50 randomly generated configurations: no
double-bookings, no ineligible pairs, no unplaced pairs.

**Form round-trip** — generate → mark → parse returns the marks;
each malformed-input case produces its warning.

**Regression** — the existing three strategies produce byte-identical
output to before the change.

## 10. Implementation sequence

1. **Form** — types, generator, parser, validation, tests. **Ship
   first, today**, ahead of everything else.
2. Stage 1 + tests.
3. Stage 2 + tests.
4. Feasibility report + panel.
5. Strategy wiring and UI gating.
6. Below-floor banner.

## 11. Open risks

| Risk | Mitigation |
| --- | --- |
| Forms return late or sparse | Distribute today; chase Friday; import flags below-floor suppliers by name |
| Hard exclude leaves suppliers thin | Form states the consequence in bold; 8-selection minimum |
| Build slips past Dec 10 | Form change alone + manual UI adjustment is a working fallback |
| Capacity simply too small | Immovable — 15 buyers is fixed. Documented so expectations are set before the event, not during it. |
