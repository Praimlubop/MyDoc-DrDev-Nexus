/** Запросы гостевого режима: клиники, услуги, врачи, окна. Вход не нужен. */
import { useQuery } from '@tanstack/react-query';
import type { Clinic, DaySlots, Doctor, Service, ServiceCategory } from '../../../contracts/api';
import { api } from './client';

export const qk = {
  clinics: ['clinics'] as const,
  services: (branchId: number) => ['services', branchId] as const,
  doctors: (branchId: number, serviceIds: number[]) => ['doctors', branchId, serviceIds.join(',')] as const,
  slots: (branchId: number, serviceIds: number[], doctorId: number, date?: string) =>
    ['slots', branchId, serviceIds.join(','), doctorId, date ?? ''] as const,
};

export function useClinics() {
  return useQuery({ queryKey: qk.clinics, queryFn: () => api.get<Clinic[]>('/clinics'), staleTime: 10 * 60_000 });
}

export function useServices(branchId: number) {
  return useQuery({
    queryKey: qk.services(branchId),
    queryFn: () => api.get<{ categories: ServiceCategory[]; services: Service[] }>(`/clinics/${branchId}/services`),
    staleTime: 60_000,
  });
}

export function useDoctors(branchId: number, serviceIds: number[], allowBranchCatalog = false) {
  return useQuery({
    queryKey: qk.doctors(branchId, serviceIds),
    queryFn: () => api.get<Doctor[]>(`/clinics/${branchId}/doctors?serviceIds=${serviceIds.join(',')}`),
    enabled: allowBranchCatalog || serviceIds.length > 0,
    staleTime: 60_000,
  });
}

export function useSlots(branchId: number, serviceIds: number[], doctorId: number | null, date?: string) {
  return useQuery({
    queryKey: qk.slots(branchId, serviceIds, doctorId ?? 0, date),
    queryFn: () =>
      api.get<DaySlots>(
        `/clinics/${branchId}/slots?serviceIds=${serviceIds.join(',')}&doctorId=${doctorId}${date ? `&date=${date}` : ''}`,
      ),
    enabled: serviceIds.length > 0 && !!doctorId,
    staleTime: 20_000,
  });
}
