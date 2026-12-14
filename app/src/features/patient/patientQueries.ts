import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Appointment, CareStep } from '../../../../contracts/api';
import { api } from '../../api/client';
import { waitForResponse } from '../booking/recovery';
import type { RecordKey } from './rules';

export function usePatientPlan(owner: RecordKey) {
  return useQuery({
    queryKey: ['plan', owner], retry: false, gcTime: 0, refetchOnWindowFocus: true,
    queryFn: () => waitForResponse(api.get<CareStep[]>('/patient/care-steps?branchId=' + owner.branchId)),
  });
}

/** Пациент сообщает врачу, что медицинское условие шага наступило. Решение и запись — после ответа врача. */
export function useReportCondition(owner: RecordKey) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (stepId: string) => api.post<CareStep>(`/patient/care-steps/${encodeURIComponent(stepId)}/condition-report`, {}),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['plan', owner] }),
  });
}

export function usePatientVisits(owner: RecordKey, scope: 'upcoming' | 'past') {
  return useQuery({
    queryKey: ['visits', owner, scope], gcTime: 0, retry: false,
    queryFn: () => waitForResponse(api.get<Appointment[]>('/patient/appointments?scope=' + scope + '&branchId=' + owner.branchId)),
  });
}

