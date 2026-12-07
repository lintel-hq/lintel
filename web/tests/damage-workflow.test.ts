import { describe, expect, it } from 'vitest';
import { transitionsFor, repairPayload } from '../src/lib/damage-reports';
describe('TC-FR-010-WEB-02 damage transitions', () => {
  it('matches the canonical transition graph and completed repair guard', () => {
    expect(transitionsFor('REPORTED', false)).toEqual([]);
    expect(transitionsFor('VERIFIED', false)).toEqual(['FOR_REPAIR', 'CLOSED']);
    expect(transitionsFor('FOR_REPAIR', false)).toEqual(['CLOSED']);
    expect(transitionsFor('FOR_REPAIR', true)).toEqual(['REPAIRED', 'CLOSED']);
    expect(transitionsFor('REPAIRED', true)).toEqual(['CLOSED']);
    expect(transitionsFor('CLOSED', true)).toEqual([]);
  });
});
describe('TC-FR-015-WEB-01 repair cost', () => {
  it('uses exact centavos and rejects invalid or blank inputs', () => {
    expect(repairPayload(' Fixed door ', '1250.05', true, '2026-12-07T12:00:00Z')).toEqual({action:'Fixed door',costCentavos:125005,currency:'PHP',repairedAt:'2026-12-07T12:00:00Z'});
    expect(repairPayload('Fix', '0', false, '')?.repairedAt).toBeNull();
    expect(repairPayload(' ', '1', false, '')).toBeNull();
    expect(repairPayload('Fix', '-1', false, '')).toBeNull();
    expect(repairPayload('Fix', '1.001', false, '')).toBeNull();
  });
});
