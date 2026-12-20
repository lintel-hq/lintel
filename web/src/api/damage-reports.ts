import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type ApiProblem } from './client';
import { withCsrfRetry } from './csrf';
import { allPages, LIMIT } from './queries';
import type { DamageReport, MutationResult, Schemas } from './types';

export function useReportContext(enabled = true) {
  return useQuery({ queryKey: ['report-context'], queryFn: () => api.get('/v1/report-context', 'ReportContext'), enabled, retry: false });
}
export function useDamageReports() {
  return useQuery({ queryKey: ['damage-reports', 'list'], queryFn: () => allPages<DamageReport>(page => api.get('/v1/damage-reports', 'DamageReportPage', { page, limit: LIMIT })) });
}
export function useFileDamageReport() {
  const client = useQueryClient();
  return useMutation<MutationResult, ApiProblem, { body: Schemas['CreateDamageReport']; key: string }>({
    mutationFn: ({ body, key }) => withCsrfRetry(() => api.post('/v1/damage-reports', 'MutationResult', body, key)),
    onSuccess: async () => { await Promise.all([client.invalidateQueries({ queryKey: ['damage-reports'] }), client.invalidateQueries({ queryKey: ['dashboard'] })]); },
  });
}

export function useDamageReport(code: string) {
  return useQuery({ queryKey: ['damage-reports', 'detail', code], queryFn: () => api.get(`/v1/damage-reports/${encodeURIComponent(code)}`, 'DamageReport'), enabled: !!code });
}
export function useRepairs(code: string) {
  return useQuery({ queryKey: ['damage-reports', 'repairs', code], queryFn: () => allPages<Schemas['Repair']>(page => api.get(`/v1/damage-reports/${encodeURIComponent(code)}/repairs`, 'RepairPage', {page, limit: LIMIT})), enabled: !!code });
}
export type StaffWrite = { kind: 'verify'; body: Schemas['VerifyDamage'] } | { kind: 'transition'; body: Schemas['TransitionDamage'] } | { kind: 'repairs'; body: Schemas['CreateRepair'] };
export function useStaffDamageWrite(code: string) {
  const client = useQueryClient();
  const refresh = () => Promise.all([client.invalidateQueries({queryKey:['damage-reports']}), client.invalidateQueries({queryKey:['dashboard']})]);
  return useMutation<MutationResult, ApiProblem, { write: StaffWrite; key: string }>({
    mutationFn: ({write,key}) => withCsrfRetry(() => api.post(`/v1/damage-reports/${encodeURIComponent(code)}/${write.kind}`, 'MutationResult', write.body, key)),
    onSuccess: async () => { await refresh(); },
    onError: async error => { if ([404,409,422].includes(error.status)) await refresh(); },
  });
}

export function useUploadEvidence() {
  return useMutation<MutationResult, ApiProblem, { body: Schemas['EvidenceUpload']; key: string }>({
    mutationFn: ({ body, key }) => withCsrfRetry(() => api.post('/v1/evidence', 'MutationResult', body, key)),
  });
}

export function useEvidence(evidenceRef: string) {
  return useQuery<Schemas['EvidenceObject'], ApiProblem>({
    queryKey: ['evidence', evidenceRef],
    queryFn: () => api.get(`/v1/evidence/${encodeURIComponent(evidenceRef)}`, 'EvidenceObject'),
    enabled: !!evidenceRef,
    retry: false,
    staleTime: Infinity,
  });
}
