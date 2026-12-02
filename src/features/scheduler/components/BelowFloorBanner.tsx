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
