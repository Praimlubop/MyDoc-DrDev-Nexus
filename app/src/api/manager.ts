/** Кабинет руководителя: только агрегаты клиники. Клинику и права определяет шлюз по сессии, приложение передаёт лишь филиал и период. */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { ClinicIntelPeriod, ClinicIntelligence } from '../../../contracts/api';
import { api } from './client';

/** Ключ начинается с 'me': при смене пользователя или роли такие запросы удаляются (см. app/_layout.tsx), данные руководителя не переходят к другому входу. */
export const managerKeys = {
  intel: (branchId: number | null, period: ClinicIntelPeriod) => ['me', 'manager', 'intel', branchId ?? 'all', period] as const,
};

export function useClinicIntelligence(branchId: number | null, period: ClinicIntelPeriod) {
  return useQuery({
    queryKey: managerKeys.intel(branchId, period),
    queryFn: () => api.get<ClinicIntelligence>(`/manager/clinic-intelligence?period=${period}${branchId === null ? '' : `&branchId=${branchId}`}`),
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });
}
