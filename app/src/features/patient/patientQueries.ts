import { useQuery } from '@tanstack/react-query';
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

export function usePatientVisits(owner: RecordKey, scope: 'upcoming' | 'past') {
  return useQuery({
    queryKey: ['visits', owner, scope], gcTime: 0, retry: false,
    queryFn: () => waitForResponse(api.get<Appointment[]>('/patient/appointments?scope=' + scope + '&branchId=' + owner.branchId)),
  });
}

