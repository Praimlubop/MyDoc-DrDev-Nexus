import { Plan } from '../../features/care/Plan';
import { Records } from '../../features/patient/Records';
import { Redirect, router, Stack, useIsFocused, useLocalSearchParams } from 'expo-router';

import { useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useMe } from '../../api/auth';
import { useClinics } from '../../api/public';
import { useSession } from '../../auth/session';
import { Visits } from '../../features/patient/Visits';
import { BottomBar, Button, ChoiceChip } from '../../ui/Controls';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { colors, font, space } from '../../ui/theme';

const tabs = ['Главная', 'Записи', 'Медкарта', 'Профиль'] as const;
export default function Patient() {
  const session = useSession(s => s.session);
  const ready = useSession(s => s.ready);
  const focused = useIsFocused();
  const { branchId } = useLocalSearchParams<{ branchId?: string }>();
  const [tab, setTab] = useState<string>(branchId ? 'Записи' : 'Главная');
  const [selected, setSelected] = useState('');
  const me = useMe();
  const clinics = useClinics();
  if (!ready) return <Loading />;
  if (!session) return <Redirect href="/login" />;
  if (session.activeRole !== 'patient') return <Redirect href="/profile" />;
  if (me.isError) return <ErrorState error={me.error} onRetry={() => me.refetch()} />;
  if (!me.data) return <Loading />;
  const records = me.data.data.patient?.records ?? [];
  const key = (item: typeof records[number]) => [item.tenantId, item.branchId, item.patientId].join(':');
  const owner = records.find(r => key(r) === selected) ?? records.find(r => r.branchId === Number(branchId)) ?? records[0];
  if (!owner) return <Empty text="Нет привязанных карточек. Выберите филиал на главном экране." />;
  const name = (r: typeof owner) => clinics.data?.data.find(c => c.tenantId === r.tenantId && c.branchId === r.branchId)?.name ?? 'Филиал ' + r.branchId;
  const clinic = clinics.data?.data.find(c => c.tenantId === owner.tenantId && c.branchId === owner.branchId);
  return <View style={{ flex: 1 }}>
    <Stack.Screen options={{ title: tab }} />
    <ScrollView key={tab + key(owner)} contentContainerStyle={{ padding: space.lg, gap: space.lg }}>
      {!!clinic && <Text style={{ ...font.small, borderLeftWidth: 4, borderLeftColor: clinic.accentColor, paddingLeft: space.sm }}>{clinic.tenantName}</Text>}
      {records.length === 1 ? <Text style={font.h2}>{name(owner)}</Text> :
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.sm }}>
          {records.map(r => <ChoiceChip key={key(r)} label={name(r)} selected={r === owner} onPress={() => setSelected(key(r))} />)}
        </ScrollView>}
      {focused && <>
        {tab !== 'Медкарта' && <Visits owner={owner} home={tab === 'Главная'} />}
        {tab === 'Медкарта' && <Records owner={owner} />}
        {tab === 'Главная' && <Plan owner={owner} />}
        <Button label="Записаться на приём" onPress={() => router.push({ pathname: '/clinic/[branchId]', params: { branchId: owner.branchId } })} />
      </>}
    </ScrollView>
    <BottomBar><View style={{ flexDirection: 'row' }}>{tabs.map(t => <Pressable key={t} accessibilityRole="tab" accessibilityState={{ selected: t === tab }}
      style={{ flex: 1, minHeight: 48, justifyContent: 'center', alignItems: 'center' }}
      onPress={() => t === 'Профиль' ? router.push('/profile') : setTab(t)}>
      <Text style={{ ...font.small, fontWeight: '600', color: tab === t ? colors.primary : colors.textMuted }}>{t}</Text>
    </Pressable>)}</View></BottomBar>
  </View>;
}
