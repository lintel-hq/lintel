import { describe, expect, it } from 'vitest';
import { eligibleReports, restrictionPayload } from '../src/lib/restrictions';
import type { DamageReport } from '../src/api/types';
const room = {kind:'room',roomCode:'ROOM-A'} as const;
const bed = {kind:'bed',spaceCode:'BED-A'} as const;
const report = (over: Partial<DamageReport> = {}) => ({reportCode:'DR-A',unitCode:'UNIT-A',roomCode:'ROOM-A',spaceCode:'BED-A',verifiedBy:'staff', ...over}) as DamageReport;
describe('TC-FR-019/022/023-WEB-01 restriction and clearance inputs',()=>{
  it('only offers verified reports matching target ancestry',()=>{
    const reports=[report(),report({reportCode:'DR-B',unitCode:'UNIT-B'}),report({reportCode:'DR-C',verifiedBy:null}),report({reportCode:'DR-D',spaceCode:'BED-B'}),report({reportCode:'DR-E',roomCode:null,spaceCode:null})];
    expect(eligibleReports(reports,'UNIT-A','ROOM-A',bed).map(r=>r.reportCode)).toEqual(['DR-A','DR-E']);
    expect(eligibleReports(reports,'UNIT-A','ROOM-A',room).map(r=>r.reportCode)).toEqual(['DR-A','DR-D','DR-E']);
  });
  it('requires an eligible report and nonblank reason, preserving the target kind',()=>{
    expect(restrictionPayload(bed,'DR-A',' unsafe ',[report()])).toEqual({space:bed,reportCode:'DR-A',reason:'unsafe'});
    expect(restrictionPayload(room,'DR-A','  ',[report()])).toBeNull();
    expect(restrictionPayload(room,'DR-B','unsafe',[report()])).toBeNull();
  });
});
