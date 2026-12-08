import { useSchedule } from '../context/ScheduleContext';
import { buildCapacityReport } from '../utils/capacityReport';
import { DEFAULT_FAIRNESS_FLOOR, hasRankedPreferences } from '../utils/rankedPreferences';
import { generateTimeSlots } from '../utils/timeUtils';

export default function CapacityReportPanel() {
  const { suppliers, buyers, eventConfig } = useSchedule();

  if (!eventConfig) return null;

  // Flagged non-returners have no ranked data but DO produce meetings, so the
  // panel must render for them as well.
  const withRanks = suppliers.filter(hasRankedPreferences);
  const anyFlagged = suppliers.some(s => s.allowGapFill === true);
  if (withRanks.length === 0 && !anyFlagged) {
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
        {/* Counts come from the scenario, not a separate recomputation, so this
            line can never disagree with the table beneath it. */}
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
          {current.responderCount} of {suppliers.length} returned ranked forms
          {' · '}
          {current.gapFillCount} flagged for gap-fill
          {current.unscheduledSupplierCount > 0 && (
            <span className="text-red-600 dark:text-red-400 font-medium">
              {' · '}
              {current.unscheduledSupplierCount} will get no meetings
            </span>
          )}
          . Fairness floor: {floor} meetings.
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
              ['Gap-fill meetings', (s: typeof current) => String(s.fillMeetings)],
              ['Buyer idle slots', (s: typeof current) => String(s.buyerIdleSlots)],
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
