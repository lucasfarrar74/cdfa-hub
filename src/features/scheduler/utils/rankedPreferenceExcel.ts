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

  const willingCount = Math.max(0, guidance.minSelections - guidance.rankDepth);
  const rankInstruction =
    willingCount > 0
      ? `Rank your top ${guidance.rankDepth} AND mark at least ${willingCount} more as ` +
        `"also willing" (${guidance.minSelections} minimum) or we cannot fill your schedule.`
      : `Rank your top ${guidance.rankDepth} (${guidance.minSelections} minimum) or we cannot ` +
        `fill your schedule.`;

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
    [rankInstruction],
    [
      `If you number past ${guidance.rankDepth}, that is fine — the extra ones are read as ` +
        `"also willing" and still get scheduled.`,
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
