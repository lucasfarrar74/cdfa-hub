import type { Supplier, Buyer, EventConfig } from '../types';
import type { ScheduleResult } from './scheduler';
import type { SelectionDiagnostics } from './selectMeetingPairs';
import { selectMeetingPairs } from './selectMeetingPairs';
import { assignPairsToSlots } from './assignPairsToSlots';
import { assignPairsWithinWindows } from './assignPairsWithinWindows';
import { isSlotInSupplierWindow } from './scheduler';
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
 *
 * Supplier availability windows (`availableFrom`/`availableTo`) ARE honoured:
 * Stage 1 caps each supplier at the number of slots they can attend, and
 * placement then uses the window-aware placer. Where no supplier has a window
 * set, the Koenig placer runs instead and keeps its guarantee that everything
 * fits in the minimum number of slots.
 *
 * STILL A LIMITATION: `selectedDays` is not honoured. For a multi-day event
 * `meetingSlots` spans every day and placement fills the earliest legal slot
 * first, so a multi-day ranked event front-loads onto day 1. Single-day events
 * are unaffected. See EventConfigPanel's warning.
 */
export function generateRankedSchedule(
  config: EventConfig,
  suppliers: Supplier[],
  buyers: Buyer[],
): RankedScheduleResult {
  const timeSlots = generateTimeSlots(config);
  const meetingSlots = timeSlots.filter(s => !s.isBreak);

  // How many slots each supplier can actually attend. For a supplier with no
  // window this is every slot, so the map is only consulted where it matters.
  const attendableSlots = new Map<string, number>(
    suppliers.map(s => [
      s.id,
      meetingSlots.filter(slot => isSlotInSupplierWindow(slot, s)).length,
    ]),
  );
  const anyWindows = suppliers.some(s => s.availableFrom || s.availableTo);

  const { selected, diagnostics } = selectMeetingPairs({
    suppliers,
    buyers,
    slotCount: meetingSlots.length,
    floor: config.fairnessFloor ?? DEFAULT_FAIRNESS_FLOOR,
    ...(anyWindows ? { allowedSlotsBySupplier: attendableSlots } : {}),
  });

  // Only reach for the window-aware placer when a window exists. Otherwise the
  // Koenig placer runs and keeps its stronger guarantee: everything placed, in
  // the minimum number of slots. Trading that away when nothing needs it would
  // be a regression for every event that sets no availability.
  const { meetings, unplaced } = anyWindows
    ? assignPairsWithinWindows({ selected, meetingSlots, suppliers })
    : assignPairsToSlots({ selected, meetingSlots });

  return {
    meetings,
    timeSlots,
    unscheduledPairs: unplaced.map(p => ({ supplierId: p.supplierId, buyerId: p.buyerId })),
    diagnostics,
  };
}
