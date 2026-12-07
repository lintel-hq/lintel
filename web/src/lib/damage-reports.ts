import { parsePesos } from './format';
import type { Schemas } from '../api/types';
import { PUBLIC_CODE } from './care';

/** FR-010: only the tenant's server-provided stay and available choices. */
export function filingPayload(context: Schemas['ReportContext'], reportCode: string, category: string, asset: string, description: string, attachmentRefs: string[]): Schemas['CreateDamageReport'] | null {
  if (!PUBLIC_CODE.test(reportCode) || !context.categoryCodes.includes(category) || (asset && !context.assetCodes.includes(asset)) || !description.trim()) return null;
  if (attachmentRefs.some(ref => !/^EV-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref))) return null;
  return { reportCode, unitCode: context.unitCode, roomCode: context.roomCode, spaceCode: context.spaceCode, tenancyCode: context.tenancyCode, assetCode: asset || null, issueCategoryCode: category, description: description.trim(), attachmentRefs };
}

/** FR-010: the server still checks every transition against the locked report. */
export function transitionsFor(status: Schemas['DamageReport']['status'], completed: boolean): Schemas['TransitionDamage']['status'][] {
  switch (status) {
    case 'VERIFIED': return ['FOR_REPAIR', 'CLOSED'];
    case 'FOR_REPAIR': return completed ? ['REPAIRED', 'CLOSED'] : ['CLOSED'];
    case 'REPAIRED': return ['CLOSED'];
    default: return [];
  }
}

export function repairPayload(action: string, amount: string, completed: boolean, date: string): Schemas['CreateRepair'] | null {
  const cents = parsePesos(amount);
  if (!action.trim() || cents === null || cents > 999999999999 || (completed && !Number.isFinite(Date.parse(date)))) return null;
  return { action: action.trim(), costCentavos: cents, currency: 'PHP', repairedAt: completed ? date : null };
}
