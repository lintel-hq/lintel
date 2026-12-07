import { describe, expect, it } from 'vitest';
import { filingPayload } from '../src/lib/damage-reports';
import type { Schemas } from '../src/api/types';
const context: Schemas['ReportContext'] = { tenancyCode: 'TEN-1', propertyCode: 'PROP-1', unitCode: 'U-1', roomCode: 'R-1', spaceCode: 'B-1', assetCodes: ['ASSET-1'], categoryCodes: ['CAT-1'] };
describe('TC-FR-010-WEB-01 tenant filing payload', () => {
  it('uses only the authorized context and trims the description', () => {
    expect(filingPayload(context, 'REP-1', 'CAT-1', 'ASSET-1', ' Broken door ', [])).toEqual({reportCode:'REP-1', unitCode:'U-1', roomCode:'R-1', spaceCode:'B-1', tenancyCode:'TEN-1', assetCode:'ASSET-1', issueCategoryCode:'CAT-1', description:'Broken door', attachmentRefs:[]});
  });
  it('rejects blank description, invalid code and unlisted selections', () => {
    expect(filingPayload(context, 'REP-1', 'CAT-1', '', ' ', [])).toBeNull();
    expect(filingPayload(context, 'bad code', 'CAT-1', '', 'Damage', [])).toBeNull();
    expect(filingPayload(context, 'REP-1', 'CAT-2', '', 'Damage', [])).toBeNull();
    expect(filingPayload(context, 'REP-1', 'CAT-1', 'ASSET-2', 'Damage', [])).toBeNull();
  });
});
