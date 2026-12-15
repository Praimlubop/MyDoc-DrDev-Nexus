/** Запросы кабинета врача. Права проверяет шлюз; приложение передаёт только филиал и номера из своих же ответов. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AppNotification, Appointment, CareGapRow, CareStep, CareSuggestResponse, Clinic, ClinicMetric, DoctorMemoryEntry, ISODate, PatientProfile, Protocol, ProtocolSection, ProtocolTemplate, SaveProtocolRequest, Service, ServiceSearchResult, SkippedFragment, DemoCaseRequest, NexusTrace } from '../../../contracts/api';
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
  steps: (protocolId: string) => ['doctor', 'steps', protocolId] as const,
  skipped: (protocolId: string) => ['doctor', 'skipped', protocolId] as const,
  services: (branchId: number) => ['doctor', 'services', branchId] as const,
  gaps: (branchId: number) => ['doctor', 'gaps', branchId] as const,
  metrics: (branchId: number) => ['doctor', 'metrics', branchId] as const,
  memory: (branchId: number) => ['doctor', 'memory', branchId] as const,
  search: (branchId: number, q: string, stepId: string | null) => ['doctor', 'search', branchId, q, stepId] as const,
  notifications: (branchId: number) => ['doctor', 'notifications', branchId] as const,
  nexus: (protocolId: string) => ['doctor', 'nexus', protocolId] as const,
};

/** Решение врача по одному шагу. Поля правок передаём, только если врач их изменил. */
export interface StepDecision {
  id: string;
  status: 'confirmed' | 'dismissed';
  title?: string;
  dueFrom?: ISODate | null;
  dueTo?: ISODate | null;
  serviceId?: number | null;
  /** null — врач явно снял условие: шаг станет обязательным. */
  condition?: string | null;
  /** Кто решает, что условие наступило: everyday — пациент сам, clinical — врач. */
  conditionKind?: 'everyday' | 'clinical';
  /** Ответ на сообщение пациента: условие пока не наступило. */
  conditionReport?: 'declined';
  /** Врач подтвердил услугу, несмотря на предупреждение о несовместимости. */
  acknowledgeIncompatible?: boolean;
}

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
    queryFn: () => api.get<{ date: string; count: number }[]>(`/doctor/schedule/days?branchId=${branchId}&from=${from}`),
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

/** Шаги протокола с решениями врача. */
export function useProtocolSteps(protocolId: string) {
  return useQuery({
    queryKey: dk.steps(protocolId),
    queryFn: () => api.get<CareStep[]>(`/doctor/protocols/${encodeURIComponent(protocolId)}/care-steps`),
  });
}

/** Что разбор прочитал, но не сделал шагом, и почему. Загружается, когда врач раскрывает список. */
export function useSkippedFragments(protocolId: string, enabled: boolean) {
  return useQuery({
    queryKey: dk.skipped(protocolId),
    queryFn: () => api.get<SkippedFragment[]>(`/doctor/protocols/${encodeURIComponent(protocolId)}/care-steps/skipped`),
    enabled,
    staleTime: Infinity,
  });
}

/** Разобрать рекомендации протокола: шлюз предлагает шаги, решает врач. Трасса агентов Nexus — отдельно от шагов. */
export function useSuggestSteps(protocolId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => (await api.post<CareStep[]>(`/doctor/protocols/${encodeURIComponent(protocolId)}/care-steps/suggest`, {})) as CareSuggestResponse,
    onSuccess: ({ nexusTrace, ...res }) => {
      qc.setQueryData(dk.steps(protocolId), res);
      qc.setQueryData(dk.nexus(protocolId), nexusTrace ?? null);
    },
  });
}

/**
 * Трасса агентов Nexus последнего разбора этого протокола (только в памяти приложения, только врачу).
 * Шлюз её не хранит: после перезапуска приложения трассы нет, шаги остаются.
 */
export function useNexusTrace(protocolId: string) {
  return useQuery<NexusTrace | null>({
    queryKey: dk.nexus(protocolId),
    queryFn: () => null,
    enabled: false,
    staleTime: Infinity,
    gcTime: 30 * 60_000,
  });
}

/** Демонстрационный приём Nexus: синтетический подписанный протокол для демо-входа врача (каждый раз новый). */
export function useDemoCase() {
  return useMutation({
    mutationFn: (body: DemoCaseRequest) => api.post<Protocol>('/doctor/demo-case', body),
  });
}

/** Шаг, который врач добавляет сам. */
export function useAddStep(protocolId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (b: { title: string; kind: CareStep['kind']; serviceId?: number | null; dueTo?: ISODate | null }) =>
      api.post<CareStep>(`/doctor/protocols/${encodeURIComponent(protocolId)}/care-steps`, b),
    onSuccess: () => void qc.invalidateQueries({ queryKey: dk.steps(protocolId) }),
  });
}

export function useConfirmSteps(protocolId: string, branchId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (steps: StepDecision[]) => api.post<CareStep[]>('/doctor/care-steps/confirm', { steps }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: dk.steps(protocolId) });
      void qc.invalidateQueries({ queryKey: dk.gaps(branchId) });
      void qc.invalidateQueries({ queryKey: dk.metrics(branchId) });
      void qc.invalidateQueries({ queryKey: dk.memory(branchId) });
    },
  });
}

/** Прайс онлайн-записи филиала — для выбора другой услуги в шаге. */
export function useBranchServices(branchId: number, enabled: boolean) {
  return useQuery({
    queryKey: dk.services(branchId),
    queryFn: () => api.get<{ services: Service[] }>(`/clinics/${branchId}/services`),
    enabled,
    staleTime: 10 * 60_000,
  });
}

/** Уведомления врачу (local): запись по шагу, просрочка без записи, неподписанный черновик. */
export function useDoctorNotifications(branchId: number | null) {
  return useQuery({
    queryKey: dk.notifications(branchId ?? 0),
    queryFn: () => api.get<AppNotification[]>(`/doctor/notifications?branchId=${branchId}`),
    enabled: !!branchId,
    staleTime: 60_000,
  });
}

export function useCareGaps(branchId: number | null) {
  return useQuery({
    queryKey: dk.gaps(branchId ?? 0),
    queryFn: () => api.get<CareGapRow[]>(`/doctor/care-gaps?branchId=${branchId}`),
    enabled: !!branchId,
    staleTime: 60_000,
  });
}

export function useClinicMetrics(branchId: number | null) {
  return useQuery({
    queryKey: dk.metrics(branchId ?? 0),
    queryFn: () => api.get<ClinicMetric[]>(`/clinic/metrics?branchId=${branchId}`),
    enabled: !!branchId,
    staleTime: 60_000,
  });
}

/** Значения формы → разделы шаблона. */
export function toSections(template: ProtocolTemplate, values: Record<string, string>): ProtocolSection[] {
  return template.sections.map((s) => ({ ...s, fields: s.fields.map((f) => ({ ...f, value: values[f.key] ?? '' })) }));
}

/** Поиск услуги в окне «Другая услуга»: по смыслу (на тестовом стенде) или по словам. */
export function useServiceSearch(branchId: number, q: string, stepId: string | null, enabled: boolean) {
  const query = q.trim();
  return useQuery({
    queryKey: dk.search(branchId, query, stepId),
    queryFn: () =>
      api.get<ServiceSearchResult>(`/doctor/services/search?branchId=${branchId}&q=${encodeURIComponent(query)}${stepId ? `&stepId=${encodeURIComponent(stepId)}` : ''}`),
    enabled: enabled && query.length >= 2,
    staleTime: 5 * 60_000,
    placeholderData: (prev) => prev,
  });
}

/** «Память выбора услуг»: что шлюз помнит из ваших решений в этом филиале. */
export function useDoctorMemory(branchId: number | null) {
  return useQuery({
    queryKey: dk.memory(branchId ?? 0),
    queryFn: () => api.get<DoctorMemoryEntry[]>(`/doctor/memory?branchId=${branchId}`),
    enabled: !!branchId,
    staleTime: 60_000,
  });
}

export function useForgetMemory(branchId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (key: string) => api.post<{ forgotten: boolean }>('/doctor/memory/forget', { branchId, key }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: dk.memory(branchId) }),
  });
}
