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
 *
 * KNOWN LIMITATION: unlike the other three strategies, this does not honour
 * `availableFrom`, `availableTo`, or `selectedDays` on a supplier — it packs
 * into `meetingSlots` by array index with no per-supplier window filtering.
 * For a multi-day event, `meetingSlots` spans all days and Stage 2 fills day 1
 * first, so a multi-day ranked event will cram meetings onto day 1 before
 * touching later days, ignoring `selectedDays` entirely. Currently suitable
 * for single-day events only. See EventConfigPanel's availability warning.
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
