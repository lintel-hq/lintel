import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api, type ApiProblem } from './client';
import { withCsrfRetry } from './csrf';
import type { MutationResult, Schemas } from './types';
export function refreshRestrictions(client: QueryClient) {
  return Promise.all(['unit','units','occupancy','property','properties','dashboard','damage-reports'].map(key => client.invalidateQueries({queryKey:[key]})));
}
export function useSpaceCare(kind: 'restrict' | 'clear') {
  const client = useQueryClient();
  return useMutation<MutationResult,ApiProblem,{body: Schemas['RestrictSpace'];key:string}>({
    mutationFn: ({body,key}) => withCsrfRetry(() => api.post(kind === 'restrict' ? '/v1/care/restrictions' : '/v1/care/clearances','MutationResult',body,key)),
    onSuccess: async () => { await refreshRestrictions(client); },
    onError: async error => { if ([404,409,422].includes(error.status)) await refreshRestrictions(client); },
  });
}
