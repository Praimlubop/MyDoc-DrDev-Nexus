import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Appointment, CareSchedulePlan, CareStep } from '../../../../contracts/api';
import { api } from '../../api/client';
import { waitForResponse } from '../booking/recovery';
import { partialPollDelay } from '../care/scheduleView';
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


/** Ответ Nexus Smart Schedule; partial/progress — необязательные поля (часть шагов ещё досчитывается). */
export type ScheduleResponse = CareSchedulePlan & { partial?: boolean; progress?: { done: number; total: number } };

/**
 * Предложение времени для всех шагов. Ключ начинается с 'plan': вход другого пользователя и «вернулись на экран»
 * сбрасывают его так же, как маршрут. Смена филиала или времени дня — другой ключ, устаревший ответ не показывается.
 * Пока ответ частичный — повторяем запрос раз в несколько секунд, не больше MAX_PARTIAL_POLLS раз.
 */
export function useCareSchedule(branchId: number, prefer: 'morning' | 'afternoon' | 'evening' | undefined) {
  return useQuery({
    queryKey: ['plan', 'schedule', branchId, prefer ?? 'any'], retry: false, gcTime: 120_000, staleTime: 0,
    queryFn: () => waitForResponse(api.get<ScheduleResponse>(
      '/patient/care-schedule?branchId=' + branchId + (prefer ? '&prefer=' + prefer : '')), 30_000),
    refetchInterval: query => partialPollDelay(query.state.data?.data.partial, query.state.dataUpdateCount),
  });
}
