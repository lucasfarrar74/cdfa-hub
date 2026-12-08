import { useSchedule } from '../context/ScheduleContext';
import { selectMeetingPairs } from '../utils/selectMeetingPairs';
import { DEFAULT_FAIRNESS_FLOOR } from '../utils/rankedPreferences';
import { generateTimeSlots } from '../utils/timeUtils';

/**
 * Pre-generate warnings for the ranked strategy, split by population.
 *
 * The three groups need three different remedies, so they must not be lumped
 * together: a responder who is short needs more selections collected; an
 * unscheduled supplier needs a form or the gap-fill flag; a thin gap-fill
 * supplier needs nothing, because the event is simply at capacity.
 */
export default function BelowFloorBanner() {
  const { suppliers, buyers, eventConfig } = useSchedule();

  if (!eventConfig || eventConfig.schedulingStrategy !== 'ranked') return null;
  if (suppliers.length === 0) return null;

  const meetingSlots = generateTimeSlots(eventConfig).filter(s => !s.isBreak).length;
  const floor = eventConfig.fairnessFloor ?? DEFAULT_FAIRNESS_FLOOR;

  const { diagnostics } = selectMeetingPairs({
    suppliers,
    buyers,
    slotCount: meetingSlots,
    floor,
  });

  const unscheduled = diagnostics.perSupplier.filter(d => d.population === 'unscheduled');
  const sparse = diagnostics.perSupplier.filter(
    d => d.belowFloor && d.population === 'responder',
  );
  const thinFill = diagnostics.perSupplier.filter(
    d => d.belowFloor && d.population === 'gap-fill',
  );

  if (unscheduled.length + sparse.length + thinFill.length === 0) return null;

  const nameOf = (id: string) => suppliers.find(s => s.id === id)?.companyName ?? id;

  return (
    <div className="mb-4 space-y-3">
      {/* Most urgent: these suppliers are scheduled for nothing at all. */}
      {unscheduled.length > 0 && (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4">
          <h3 className="text-sm font-semibold text-red-900 dark:text-red-200">
            {unscheduled.length} supplier{unscheduled.length === 1 ? '' : 's'} will get zero
            meetings
          </h3>
          <p className="mt-1 text-xs text-red-800 dark:text-red-300">
            No preference form on record, and not flagged for gap-fill. Either import their form,
            or tick &quot;No form returned &mdash; fill gaps&quot; for each in the Preferences tab
            so they can use leftover capacity.
          </p>
          <ul className="mt-2 space-y-0.5 text-xs text-red-800 dark:text-red-300">
            {unscheduled.map(d => (
              <li key={d.supplierId}>
                <span className="font-medium">{nameOf(d.supplierId)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Responders who asked for too little. The remedy really is more selections. */}
      {sparse.length > 0 && (
        <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg p-4">
          <h3 className="text-sm font-semibold text-amber-900 dark:text-amber-200">
            {sparse.length} supplier{sparse.length === 1 ? '' : 's'} below the fairness floor of{' '}
            {floor}
          </h3>
          <p className="mt-1 text-xs text-amber-800 dark:text-amber-300">
            These suppliers marked too few buyers to fill a schedule. Unmarked buyers are never
            scheduled, so this can only be fixed by collecting more selections from them.
          </p>
          <ul className="mt-2 space-y-0.5 text-xs text-amber-800 dark:text-amber-300">
            {sparse.map(d => (
              <li key={d.supplierId}>
                <span className="font-medium">{nameOf(d.supplierId)}</span>: {d.selectedCount}{' '}
                meeting{d.selectedCount === 1 ? '' : 's'} from {d.eligibleCount} buyer
                {d.eligibleCount === 1 ? '' : 's'} selected
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Flagged, but the event simply ran out of buyer capacity. Nothing to do. */}
      {thinFill.length > 0 && (
        <div className="bg-gray-50 dark:bg-gray-800/50 border border-gray-200 dark:border-gray-700 rounded-lg p-4">
          <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-200">
            {thinFill.length} gap-fill supplier{thinFill.length === 1 ? '' : 's'} below the floor
          </h3>
          <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">
            Flagged for gap-fill, but there was not enough leftover buyer capacity to reach the
            floor. The event is at capacity &mdash; this is not a missing-selections problem and
            there is nothing to collect.
          </p>
          <ul className="mt-2 space-y-0.5 text-xs text-gray-600 dark:text-gray-400">
            {thinFill.map(d => (
              <li key={d.supplierId}>
                <span className="font-medium">{nameOf(d.supplierId)}</span>: {d.selectedCount}{' '}
                meeting{d.selectedCount === 1 ? '' : 's'}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
