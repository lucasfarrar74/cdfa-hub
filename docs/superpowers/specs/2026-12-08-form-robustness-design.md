# Preference-form robustness — short design

**Date:** 2026-12-08 · **Event:** 2026-12-10 (2 days out)

## Intent and why

A supplier ranked buyers 1–8 instead of 1–5 and marked X for the rest. Reproduced:

```
He marked all 15 buyers: ranks 1-8 on b1-b8, X on b9-b15.
KEPT:         b1=1 b2=2 b3=3 b4=4 b5=5 b9=X b10=X … b15=X
THROWN AWAY:  b6, b7, b8
```

The three discarded buyers were his **6th, 7th and 8th choices** — ranked *above* the seven
X-marked buyers that were kept. He still had 12 selections so `belowMinimum` never fired; the
only signal was three amber lines saying "ignored".

This is one instance of a systemic flaw: several kinds of imperfect entry are **silently
converted into a hard exclude**, and the loss always runs against the supplier.

| Supplier writes | Today |
| --- | --- |
| rank 6, 7, 8 | dropped — buyer never scheduled |
| `1st`, `#1`, `one`, `top` | dropped |
| `0` | dropped |
| `1.5` | dropped (not an integer) |
| `3` in the *willing* column | dropped (only `1` counts as a mark there) |

## Goals / non-goals / anti-goals

- **Goal:** no expression of interest is ever discarded. Only a genuinely blank row is a hard exclude.
- **Goal:** the operator can see when something was auto-corrected.
- **Non-goal:** preserving order beyond rank 5. Decided: ranks past 5 become "also willing".
- **Non-goal:** form-side prevention for this event (see constraints).
- **Anti-goal:** guessing a supplier's intent in a way that *adds* a meeting they didn't ask for.
  Recovery only ever promotes blank→willing for cells that already contain something.

## Constraints

- **Forms are already distributed.** `RANKED_HEADER_RANK` (`RANK (1-5)`) is the string the
  importer uses to detect a ranked form, so it must not change or forms in circulation stop
  being recognised. The fix is therefore **parser-side only**.
- `xlsx` 0.18.5 is the community edition and cannot write data validation, so dropdown
  constraints in the file are not available regardless.
- Hard exclude must remain real for a truly blank row — that is an explicit earlier decision.

## Approaches considered

1. **Demote unusable rank cells to "willing"** (chosen). Any content in either column means
   "will meet". Ranks 1–5 keep their meaning; anything else in the rank column still counts as
   interest. Small, contained, no scoring change.
2. **Accept arbitrary rank depth with full ordering** (rank 6 beats 7 beats X). Honours intent
   most precisely, but needs a new scoring curve and a change to Phase B's tier loop. Rejected
   as too much change two days out; the user chose option 1.
3. **Reject the form and ask the supplier to redo it.** No code, but unusable — there is no time,
   and it punishes the supplier for a form that invited the mistake.

## The change

`src/features/scheduler/utils/rankedPreferenceParse.ts` only.

**New rule:** a row is a selection if *either* column holds content that is not an explicit
negation. Only a blank row (or an explicit negation in both) is a hard exclude.

- `parseRankCell(raw)` → `{ rank?, hadContent, note? }`. Trim; if empty, no content. If the text
  is an explicit negation, treat as no content. Otherwise extract the first integer: if it lands
  in 1..`MAX_RANK`, that is the rank (with a note when the raw text was not exactly the number,
  e.g. `1st`); if it is out of range or there is no integer at all, there is no rank but
  `hadContent` is true — so the row becomes **willing**, not excluded.
- `isMarked` widens: any non-empty willing cell counts as a mark unless it is an explicit
  negation (`-`, `no`, `n`, `none`, `n/a`, `na`, `0`, `false`, `nil`). Widening is the safe
  direction: the failure mode becomes an unwanted meeting the operator can see and cancel,
  rather than a silent exclusion nobody notices.
- Warnings are reworded from "ignored" to say what actually happened, e.g.
  `ranked 6, beyond the top 5 — kept as "also willing"`.
- `ParsedRankedPreferences` gains `recoveredCount`: selections kept only because of a recovery.
  Surfaced in the import preview so the operator knows a form needed interpreting.

Unchanged: duplicate ranks (both kept, deterministic tie-break, already warned — no data loss);
unmatched buyer names (still dropped, because we genuinely do not know who was meant).

**Form wording** gains a line stating that extra ranks are fine and will be read as "also
willing". Helps the next event only; harmless now.

## Verification

Unit tests for each row in the table above, plus the exact reported case asserting all 15 buyers
survive with b6/b7/b8 as willing. Re-import the real form in the browser and confirm the
preview reports the recovery. Full suite + build + lint.
