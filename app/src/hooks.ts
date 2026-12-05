import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from './api';
import type { BoardJob, Settings, User } from './types';
import type { Stage } from '../../shared/constants';
import { useToast } from './components/ui';

export function useUsers() {
  return useQuery({ queryKey: ['users'], queryFn: () => api.get<User[]>('/api/users'), staleTime: 60_000 });
}

export function useAssignable() {
  return useQuery({
    queryKey: ['assignable-users'],
    queryFn: () => api.get<{ id: number; name: string; role: string }[]>('/api/assignable-users'),
    staleTime: 60_000,
  });
}

export function useStormTags() {
  return useQuery({ queryKey: ['storm-tags'], queryFn: () => api.get<string[]>('/api/storm-tags') });
}

export function useSettings() {
  return useQuery({ queryKey: ['settings'], queryFn: () => api.get<Settings>('/api/settings') });
}

/** Moves a job and updates every list that shows it. Optimistic on the board. */
export function useMoveStage() {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: ({ jobId, stage }: { jobId: number; stage: Stage }) => api.post(`/api/jobs/${jobId}/stage`, { stage }),
    onMutate: async ({ jobId, stage }) => {
      await qc.cancelQueries({ queryKey: ['jobs'] });
      const snapshots = qc.getQueriesData<BoardJob[]>({ queryKey: ['jobs'] });
      const now = new Date().toISOString();
      for (const [key, data] of snapshots) {
        if (data) qc.setQueryData(key, data.map((j) => (j.id === jobId && j.stage !== stage ? { ...j, stage, stageEnteredAt: now } : j)));
      }
      return { snapshots };
    },
    onError: (err, _v, ctx) => {
      ctx?.snapshots.forEach(([key, data]) => qc.setQueryData(key, data));
      toast(errorText(err), 'error');
    },
    onSettled: (_d, _e, { jobId }) => {
      void qc.invalidateQueries({ queryKey: ['jobs'] });
      void qc.invalidateQueries({ queryKey: ['job', jobId] });
      void qc.invalidateQueries({ queryKey: ['contacts'] });
      void qc.invalidateQueries({ queryKey: ['contact'] });
      void qc.invalidateQueries({ queryKey: ['revenue'] });
    },
  });
}
