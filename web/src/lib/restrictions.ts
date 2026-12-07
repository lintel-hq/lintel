import type { DamageReport, Schemas } from '../api/types';
export type SpaceTarget = Schemas['RestrictSpace']['space'];
/** Mirror only the known ancestry and verification prerequisites; the server owns all guards. */
export function eligibleReports(reports: DamageReport[], unitCode: string, roomCode: string, space: SpaceTarget) {
  return reports.filter(r => r.verifiedBy !== null && r.unitCode === unitCode && (r.roomCode === null || r.roomCode === roomCode) && (space.kind === 'room' || r.spaceCode === null || r.spaceCode === space.spaceCode));
}
export function restrictionPayload(space: SpaceTarget, reportCode: string, reason: string, reports: DamageReport[]): Schemas['RestrictSpace'] | null {
  return reason.trim() && reports.some(r => r.reportCode === reportCode) ? {space, reportCode, reason: reason.trim()} : null;
}
