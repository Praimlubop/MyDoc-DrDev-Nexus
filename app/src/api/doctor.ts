/** Запросы кабинета врача. Права проверяет шлюз; приложение передаёт только филиал и номера из своих же ответов. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Appointment, Clinic, PatientProfile, Protocol, ProtocolSection, ProtocolTemplate, SaveProtocolRequest } from '../../../contracts/api';
import { api } from './client';

export type VisitState = NonNullable<Appointment['visitState']>;

export const dk = {
  branches: ['doctor', 'branches'] as const,
  schedule: (branchId: number, date: string) => ['doctor', 'schedule', branchId, date] as const,
  days: (branchId: number, from: string) => ['doctor', 'days', branchId, from] as const,
  patient: (branchId: number, patientId: number) => ['doctor', 'patient', branchId, patientId] as const,
  history: (branchId: number, patientId: number) => ['doctor', 'history', branchId, patientId] as const,
  templates: (branchId: number) => ['doctor', 'templates', branchId] as const,
  visitProtocol: (appointmentId: number) => ['doctor', 'visitProtocol', appointmentId] as const,
};

export function useDoctorBranches() {
  return useQuery({ queryKey: dk.branches, queryFn: () => api.get<Clinic[]>('/doctor/branches'), staleTime: 10 * 60_000 });
}

export function useSchedule(branchId: number | null, date: string) {
  return useQuery({
    queryKey: dk.schedule(branchId ?? 0, date),
    queryFn: () => api.get<Appointment[]>(`/doctor/schedule?branchId=${branchId}&date=${date}`),
    enabled: !!branchId,
    staleTime: 30_000,
  });
}

/** Дни с неотменёнными приёмами врача начиная с from. */
export function useScheduleDays(branchId: number | null, from: string) {
  return useQuery({
    queryKey: dk.days(branchId ?? 0, from),
    queryFn: () => api.get<Array<{ date: string; count: number }>>(`/doctor/schedule/days?branchId=${branchId}&from=${from}`),
    enabled: !!branchId,
    staleTime: 60_000,
  });
}

export function useDoctorPatient(branchId: number, patientId: number) {
  return useQuery({
    queryKey: dk.patient(branchId, patientId),
    queryFn: () => api.get<PatientProfile>(`/doctor/patients/${patientId}?branchId=${branchId}`),
    staleTime: 5 * 60_000,
  });
}

export function usePatientHistory(branchId: number, patientId: number) {
  return useQuery({
    queryKey: dk.history(branchId, patientId),
    queryFn: () => api.get<{ appointments: Appointment[]; protocols: Protocol[] }>(`/doctor/patients/${patientId}/history?branchId=${branchId}`),
    staleTime: 60_000,
  });
}

export function useTemplates(branchId: number) {
  return useQuery({
    queryKey: dk.templates(branchId),
    queryFn: () => api.get<ProtocolTemplate[]>(`/doctor/templates?branchId=${branchId}`),
    staleTime: 10 * 60_000,
  });
}

export function useVisitProtocol(appointmentId: number) {
  return useQuery({
    queryKey: dk.visitProtocol(appointmentId),
    queryFn: () => api.get<Protocol | null>(`/doctor/appointments/${appointmentId}/protocol`),
  });
}

export function useSetVisitState(branchId: number, date: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, state }: { id: number; state: VisitState }) => api.post<Appointment>(`/doctor/appointments/${id}/state`, { state }),
    onSuccess: (res) => {
      qc.setQueryData(dk.schedule(branchId, date), (old: { data: Appointment[] } | undefined) =>
        old ? { ...old, data: old.data.map((a) => (a.id === res.data.id ? { ...a, visitState: res.data.visitState } : a)) } : old,
      );
    },
  });
}

export function useSaveProtocol(appointmentId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: SaveProtocolRequest) => api.post<Protocol>('/doctor/protocols', req),
    onSuccess: (res) => {
      qc.setQueryData(dk.visitProtocol(appointmentId), res);
      void qc.invalidateQueries({ queryKey: ['doctor', 'history'] });
      void qc.invalidateQueries({ queryKey: ['doctor', 'schedule'] });
    },
  });
}

/** Значения формы → разделы шаблона. */
export function toSections(template: ProtocolTemplate, values: Record<string, string>): ProtocolSection[] {
  return template.sections.map((s) => ({ ...s, fields: s.fields.map((f) => ({ ...f, value: values[f.key] ?? '' })) }));
}
