import type { Schemas } from '../api/types';

// FR-010: the existing JSON body limit is 256 KiB, including Base64 overhead.
export const MAX_EVIDENCE_JSON_BYTES = 262144;
export const EVIDENCE_MEDIA_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export function evidenceMediaType(type: string): type is Schemas['EvidenceUpload']['mediaType'] {
  return EVIDENCE_MEDIA_TYPES.some(value => value === type);
}
export function evidenceFileError(file: Pick<File, 'type' | 'size'>, propertyCode: string): string | undefined {
  if (!evidenceMediaType(file.type)) return 'Choose a JPEG, PNG or WebP image.';
  if (file.size === 0) return 'Choose a non-empty image.';
  const overhead = new TextEncoder().encode(JSON.stringify({propertyCode, mediaType: file.type, contentBase64: ''})).length;
  if (overhead + 4 * Math.ceil(file.size / 3) > MAX_EVIDENCE_JSON_BYTES) return 'This image is too large. Resize it to less than 192 KiB and try again.';
}
export async function evidencePayload(file: File, propertyCode: string): Promise<Schemas['EvidenceUpload']> {
  const error = evidenceFileError(file, propertyCode);
  if (error || !evidenceMediaType(file.type)) throw new Error(error ?? 'Unsupported image.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return { propertyCode, mediaType: file.type, contentBase64: btoa(binary) };
}

const EVIDENCE_EXTENSIONS: Record<Schemas['EvidenceObject']['mediaType'], string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

export function evidenceToBlob(evidence: Pick<Schemas['EvidenceObject'], 'mediaType' | 'contentBase64'>): Blob {
  const binary = atob(evidence.contentBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: evidence.mediaType });
}

export function evidenceFilename(evidenceRef: string, mediaType: Schemas['EvidenceObject']['mediaType']): string {
  return `${evidenceRef}.${EVIDENCE_EXTENSIONS[mediaType]}`;
}
