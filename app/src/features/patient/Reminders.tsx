import { useQuery } from '@tanstack/react-query';
import { Text } from 'react-native';
import type { Appointment, CareStep } from '../../../../contracts/api';
import { api } from '../../api/client';
import { Card, ChoiceChip } from '../../ui/Controls';
import { SourceBadge } from '../../ui/SourceBadge';
import { ErrorState, Loading } from '../../ui/States';
import { useTheme } from '../../ui/theme';
import { waitForResponse } from '../booking/recovery';
import { belongs, canMove, conditional, patientSteps, type RecordKey } from './rules';

// Сводка по актуальным записям и шагам, без локального архива и push.
export function Reminders({ owner, upcoming, openPlan }: {
  owner: RecordKey; upcoming: () => void; openPlan: () => void;
}) {
  const { font } = useTheme();
  const visits = useQuery({
    queryKey: ['visits', owner, 'upcoming'], gcTime: 0, retry: false,
    queryFn: () => waitForResponse(api.get<Appointment[]>('/patient/appointments?scope=upcoming&branchId=' + owner.branchId)),
  });
  const plan = useQuery({
    queryKey: ['plan', owner], gcTime: 0, retry: false,
    queryFn: () => waitForResponse(api.get<CareStep[]>('/patient/care-steps?branchId=' + owner.branchId)),
  });
  const count = visits.data?.data.filter(v => belongs(v,owner) && canMove(v,visits.dataUpdatedAt)).length ?? 0;
  // Условные шаги не напоминаем: они нужны, только если условие выполнится.
  const pending = patientSteps(plan.data?.data ?? [],owner).filter(s =>
    (s.status === 'confirmed' && s.appointmentId == null && !conditional(s)) || s.status === 'overdue');
  return <Card>
    <SourceBadge source="local" />
    <Text style={font.h2}>Напоминания филиала</Text>
    <Text style={font.small}>Сводка обновляется при открытии. История сообщений клиники пока недоступна.</Text>
    {visits.isPending || plan.isPending ? <Loading /> : null}
    {visits.isError ? <ErrorState error={visits.error} onRetry={() => visits.refetch()} /> :
      count > 0 && <ChoiceChip selected={false} label={'Предстоящие визиты · ' + count} onPress={upcoming} />}
    {plan.isError ? <ErrorState error={plan.error} onRetry={() => plan.refetch()} /> :
      pending.length > 0 && <ChoiceChip selected={false} label={'Шаги без записи · ' + pending.length} onPress={openPlan} />}
    {visits.isSuccess && plan.isSuccess && !count && !pending.length && <Text style={font.body}>Новых напоминаний нет.</Text>}
  </Card>;
}
