import { useState } from 'react';
import { useSchedule } from '../context/ScheduleContext';
import type { PreferenceType } from '../types';
import PreferenceFormPanel from './PreferenceFormPanel';
import {
  MAX_RANK,
  deriveLegacyPreferenceFields,
  hasRankedPreferences,
  rankedFormGuidance,
} from '../utils/rankedPreferences';
import { generateTimeSlots } from '../utils/timeUtils';

export default function PreferencesPanel() {
  const { suppliers, buyers, updateSupplier, eventConfig } = useSchedule();
  const [selectedSupplier, setSelectedSupplier] = useState<string | null>(
    suppliers.length > 0 ? suppliers[0].id : null
  );

  const currentSupplier = suppliers.find(s => s.id === selectedSupplier);

  // The required-minimum selection count (8 for this event), derived exactly as
  // PreferenceFormPanel derives it so the two can never disagree. Break slots
  // cannot hold meetings, so they are excluded from the slot count.
  const meetingSlotCount = eventConfig
    ? generateTimeSlots(eventConfig).filter(s => !s.isBreak).length
    : 0;
  const minSelections = rankedFormGuidance(
    suppliers.length,
    buyers.length,
    meetingSlotCount,
  ).minSelections;

  /** Selections a supplier made on their form (ranked + willing). */
  const selectionCount = (s: (typeof suppliers)[number]) => s.rankedPreferences?.length ?? 0;

  // Ranked mode once any supplier has ranked data, OR once the ranked
  // strategy is selected -- the latter so a supplier who phones their
  // rankings in can have them entered by hand instead of being stuck
  // generating/filling/re-importing a form just to bootstrap the editor.
  // "Meet everyone" and "Select All" are hidden here on purpose: in a
  // capacity-capped event they express no priority at all, so the scheduler
  // would be left to pick arbitrarily -- which is the exact problem ranking
  // exists to solve.
  //
  // Known limitation: this flag is global, not per-supplier. In a mixed
  // event (some suppliers on ranked forms, some on classic), once ranked
  // mode is on, classic suppliers' preference controls are not reachable
  // here. Acceptable for this event, where all 18 suppliers are ranked --
  // but it should not surprise a future reader.
  const rankedMode =
    suppliers.some(hasRankedPreferences) || eventConfig?.schedulingStrategy === 'ranked';

  const handlePreferenceChange = (preference: PreferenceType) => {
    if (!selectedSupplier) return;
    updateSupplier(selectedSupplier, { preference, preferenceList: [] });
  };

  const toggleBuyerInList = (buyerId: string) => {
    if (!currentSupplier) return;
    const newList = currentSupplier.preferenceList.includes(buyerId)
      ? currentSupplier.preferenceList.filter(id => id !== buyerId)
      : [...currentSupplier.preferenceList, buyerId];
    updateSupplier(selectedSupplier!, { preferenceList: newList });
  };

  const selectAllBuyers = () => {
    if (!selectedSupplier) return;
    updateSupplier(selectedSupplier, { preferenceList: buyers.map(b => b.id) });
  };

  const clearAllBuyers = () => {
    if (!selectedSupplier) return;
    updateSupplier(selectedSupplier, { preferenceList: [] });
  };

  /**
   * A buyer is in exactly one of three states. Modelling them as one value
   * rather than a rank plus a willing flag is what makes every transition a
   * single change and every combination valid -- the previous pair of controls
   * could not express "demote a ranked buyer to willing" at all.
   */
  type BuyerState = 'none' | 'willing' | number;

  const setBuyerState = (buyerId: string, state: BuyerState) => {
    if (!currentSupplier) return;

    const others = (currentSupplier.rankedPreferences ?? []).filter(p => p.buyerId !== buyerId);
    const next =
      state === 'none'
        ? others
        : [...others, state === 'willing' ? { buyerId } : { buyerId, rank: state }];

    const sorted = next
      .slice()
      .sort((a, b) => (a.rank ?? MAX_RANK + 1) - (b.rank ?? MAX_RANK + 1));

    // The legacy fields must be written with the ranked list every time: they
    // are what canSupplierMeetBuyer reads, so drift between them silently
    // breaks hard exclude.
    updateSupplier(currentSupplier.id, {
      rankedPreferences: sorted,
      ...deriveLegacyPreferenceFields(sorted),
    });
  };

  if (suppliers.length === 0) {
    return (
      <div className="bg-yellow-50 dark:bg-yellow-900/30 border border-yellow-200 dark:border-yellow-800 rounded-md p-4">
        <p className="text-yellow-800 dark:text-yellow-300">
          Please add suppliers in the "Participants" tab first.
        </p>
      </div>
    );
  }

  if (buyers.length === 0) {
    return (
      <div className="bg-yellow-50 dark:bg-yellow-900/30 border border-yellow-200 dark:border-yellow-800 rounded-md p-4">
        <p className="text-yellow-800 dark:text-yellow-300">
          Please add buyers in the "Participants" tab first.
        </p>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      <div className="bg-white dark:bg-gray-800 rounded-lg shadow dark:shadow-gray-900/50 p-4">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-4">Suppliers</h2>
        <div className="space-y-1 max-h-96 overflow-y-auto">
          {suppliers.map(supplier => (
            <button
              key={supplier.id}
              onClick={() => setSelectedSupplier(supplier.id)}
              className={`w-full text-left px-3 py-2 rounded-md text-sm ${
                selectedSupplier === supplier.id
                  ? 'bg-blue-100 dark:bg-blue-900/50 text-blue-800 dark:text-blue-300'
                  : 'text-gray-900 dark:text-gray-100 hover:bg-gray-100 dark:hover:bg-gray-700'
              }`}
            >
              <div className="font-medium">{supplier.companyName}</div>
              <div className="text-xs text-gray-500 dark:text-gray-400">
                {/* Gap-fill branch comes FIRST so a flagged supplier who also
                    returned a form shows its true state instead of hiding
                    behind the ranked branch. */}
                {rankedMode && supplier.allowGapFill === true ? (
                  <span className="text-amber-600 dark:text-amber-400">
                    Gap-fill
                    {hasRankedPreferences(supplier)
                      ? ` + ${selectionCount(supplier)} selected`
                      : ' (no form)'}
                  </span>
                ) : rankedMode && hasRankedPreferences(supplier) ? (
                  <>
                    {supplier.rankedPreferences!.filter(p => p.rank != null).length} ranked
                    {' · '}
                    {supplier.rankedPreferences!.filter(p => p.rank == null).length} willing
                    {/* Persistent under-minimum marker. The import preview also
                        reports this, but discards it on Apply -- this is the only
                        place it stays visible after the fact. */}
                    {selectionCount(supplier) < minSelections && (
                      <span className="ml-1.5 text-amber-600 dark:text-amber-400 font-medium">
                        · {selectionCount(supplier)}/{minSelections} min
                      </span>
                    )}
                    {/* Survives Apply, so a form that needed interpreting stays
                        visible. The warnings ride along in the tooltip -- a bare
                        count would only send the operator back to re-importing. */}
                    {!!supplier.importRecoveredCount && (
                      <span
                        className="ml-1.5 text-amber-600 dark:text-amber-400 font-medium"
                        title={
                          supplier.importWarnings?.length
                            ? supplier.importWarnings.join('\n')
                            : undefined
                        }
                      >
                        · {supplier.importRecoveredCount} recovered
                      </span>
                    )}
                  </>
                ) : rankedMode ? (
                  <span className="text-red-600 dark:text-red-400 font-medium">
                    No form returned
                  </span>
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
            </button>
          ))}
        </div>
      </div>

      <div className="lg:col-span-2 bg-white dark:bg-gray-800 rounded-lg shadow dark:shadow-gray-900/50 p-4">
        {currentSupplier ? (
          <>
            <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-4">
              Preferences for {currentSupplier.companyName}
            </h2>

            {!rankedMode && (
              <div className="mb-6">
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                  Meeting Preference
                </label>
                <div className="space-y-2">
                  <label className="flex items-center gap-2 cursor-pointer text-gray-900 dark:text-gray-100">
                    <input
                      type="radio"
                      name="preference"
                      checked={currentSupplier.preference === 'all'}
                      onChange={() => handlePreferenceChange('all')}
                      className="text-blue-500"
                    />
                    <span>Meet everyone</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer text-gray-900 dark:text-gray-100">
                    <input
                      type="radio"
                      name="preference"
                      checked={currentSupplier.preference === 'include'}
                      onChange={() => handlePreferenceChange('include')}
                      className="text-blue-500"
                    />
                    <span>Meet only selected buyers</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer text-gray-900 dark:text-gray-100">
                    <input
                      type="radio"
                      name="preference"
                      checked={currentSupplier.preference === 'exclude'}
                      onChange={() => handlePreferenceChange('exclude')}
                      className="text-blue-500"
                    />
                    <span>Meet everyone except selected buyers</span>
                  </label>
                </div>
              </div>
            )}

            {/* Admin gap-fill switch. Rendered above the rank editor because
                for a non-returner it is the only control that applies. */}
            {rankedMode && (
              <div className="mb-4 rounded-md border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 p-3">
                <label className="flex items-start gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={currentSupplier.allowGapFill === true}
                    onChange={e => {
                      const next = e.target.checked; // boolean, never undefined
                      if (
                        next &&
                        hasRankedPreferences(currentSupplier) &&
                        !window.confirm(
                          `${currentSupplier.companyName} returned a form. Gap-fill will also ` +
                            `schedule buyers they left blank, overriding the hard exclude. Continue?`,
                        )
                      ) {
                        return;
                      }
                      updateSupplier(currentSupplier.id, { allowGapFill: next });
                    }}
                    className="mt-0.5 rounded"
                  />
                  <span className="text-sm text-amber-900 dark:text-amber-200">
                    <span className="font-medium">No form returned &mdash; fill gaps with any buyer</span>
                    <span className="block mt-0.5 text-xs text-amber-800 dark:text-amber-300">
                      For suppliers who never returned a ranked form. They are scheduled only
                      from capacity left over after every requested meeting is placed, so this
                      can never cost another supplier a meeting. Uncapped: they may end up with
                      a fuller schedule than a supplier who named only {minSelections} buyers.
                    </span>
                  </span>
                </label>
              </div>
            )}

            {rankedMode && (
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                  Set each buyer to a rank (1&ndash;{MAX_RANK}), &quot;Also willing&quot;, or
                  &quot;Not scheduled&quot;. A buyer left as Not scheduled is never scheduled.
                </label>
                <div className="border border-gray-200 dark:border-gray-700 rounded-md max-h-80 overflow-y-auto divide-y divide-gray-200 dark:divide-gray-700">
                  {buyers.map(buyer => {
                    const pref = currentSupplier.rankedPreferences?.find(p => p.buyerId === buyer.id);
                    const value = !pref ? '' : pref.rank == null ? 'willing' : String(pref.rank);
                    // Colour by state so a column of buyers scans at a glance.
                    const tone = !pref
                      ? 'text-gray-400 dark:text-gray-500'
                      : pref.rank == null
                        ? 'text-amber-700 dark:text-amber-300'
                        : 'text-blue-700 dark:text-blue-300 font-medium';
                    return (
                      <div key={buyer.id} className="flex items-center gap-3 px-3 py-2">
                        <select
                          value={value}
                          onChange={e => {
                            const v = e.target.value;
                            setBuyerState(
                              buyer.id,
                              v === '' ? 'none' : v === 'willing' ? 'willing' : Number(v),
                            );
                          }}
                          className={`w-36 px-2 py-1 text-sm border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-700 ${tone}`}
                        >
                          <option value="">Not scheduled</option>
                          <option value="willing">Also willing</option>
                          {Array.from({ length: MAX_RANK }, (_, i) => i + 1).map(r => (
                            <option key={r} value={r}>{r}</option>
                          ))}
                        </select>
                        <span className="text-sm text-gray-900 dark:text-gray-100 truncate">{buyer.name}</span>
                        <span className="text-xs text-gray-500 dark:text-gray-400 truncate">
                          ({buyer.organization})
                        </span>
                      </div>
                    );
                  })}
                </div>
                <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
                  {currentSupplier.rankedPreferences?.filter(p => p.rank != null).length ?? 0} ranked
                  {' · '}
                  {currentSupplier.rankedPreferences?.filter(p => p.rank == null).length ?? 0} willing
                  {' · '}
                  {buyers.length - (currentSupplier.rankedPreferences?.length ?? 0)} not scheduled
                </p>
              </div>
            )}

            {!rankedMode && currentSupplier.preference !== 'all' && (
              <div>
                <div className="flex justify-between items-center mb-2">
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                    {currentSupplier.preference === 'include'
                      ? 'Select buyers to meet:'
                      : 'Select buyers to exclude:'}
                  </label>
                  <div className="space-x-2">
                    <button
                      onClick={selectAllBuyers}
                      className="text-sm text-blue-500 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300"
                    >
                      Select All
                    </button>
                    <button
                      onClick={clearAllBuyers}
                      className="text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300"
                    >
                      Clear
                    </button>
                  </div>
                </div>

                <div className="border border-gray-200 dark:border-gray-700 rounded-md max-h-64 overflow-y-auto">
                  {buyers.map(buyer => (
                    <label
                      key={buyer.id}
                      className="flex items-center gap-2 px-3 py-2 hover:bg-gray-50 dark:hover:bg-gray-700 cursor-pointer border-b border-gray-200 dark:border-gray-700 last:border-b-0"
                    >
                      <input
                        type="checkbox"
                        checked={currentSupplier.preferenceList.includes(buyer.id)}
                        onChange={() => toggleBuyerInList(buyer.id)}
                        className="text-blue-500 rounded"
                      />
                      <span className="text-sm text-gray-900 dark:text-gray-100">{buyer.name}</span>
                      <span className="text-xs text-gray-500 dark:text-gray-400">({buyer.organization})</span>
                    </label>
                  ))}
                </div>

                <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
                  {currentSupplier.preferenceList.length} buyer(s) selected
                </p>
              </div>
            )}
          </>
        ) : (
          <p className="text-gray-500 dark:text-gray-400">Select a supplier to configure preferences</p>
        )}
      </div>

      {/* Preference Forms section */}
      <div className="mt-6 pt-6 border-t border-gray-200 dark:border-gray-700">
        <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-4">Preference Forms</h3>
        <PreferenceFormPanel />
      </div>
    </div>
  );
}
