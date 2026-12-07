import { describe, expect, it } from 'vitest';
import { evidenceFileError, evidencePayload } from '../src/lib/evidence';

describe('TC-FR-010-WEB evidence upload validation', () => {
  it('rejects unsupported media, empty files and oversized JSON payloads', () => {
    expect(evidenceFileError({type:'application/pdf',size:10}, 'PROP-1')).toBeTruthy();
    expect(evidenceFileError({type:'image/png',size:0}, 'PROP-1')).toBeTruthy();
    expect(evidenceFileError({type:'image/png',size:196608}, 'PROP-1')).toBeTruthy();
    expect(evidenceFileError({type:'image/webp',size:1000}, 'PROP-1')).toBeUndefined();
  });
  it('encodes bytes using the scoped property and JSON contract', async () => {
    const file = new File([new Uint8Array([1,2,3])], 'sample.png', {type:'image/png'});
    expect(await evidencePayload(file, 'PROP-1')).toEqual({propertyCode:'PROP-1',mediaType:'image/png',contentBase64:'AQID'});
  });
});
