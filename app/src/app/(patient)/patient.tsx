import { Hero, Icon, TabBar } from '../../ui/Identity';
import { Plan } from '../../features/care/Plan';
import { Records, type Section } from '../../features/patient/Records';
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

export default function Patient() {
  const session = useSession(s => s.session);
  const ready = useSession(s => s.ready);
  const focused = useIsFocused();
  const { branchId } = useLocalSearchParams<{ branchId?: string }>();
  const [tab, setTab] = useState<string>(branchId ? 'Записи' : 'Главная');
  const [section, setSection] = useState<Section | 'plan'>('protocols');
  const [protocol, setProtocol] = useState<string>();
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
  const book = () => router.push({ pathname: '/clinic/[branchId]', params: { branchId: owner.branchId } });
  return <View style={{ flex: 1 }}>
    <Stack.Screen options={{ title: tab }} />
    <ScrollView key={tab + key(owner)} contentContainerStyle={{ padding: space.lg, gap: space.lg }}>
      {!!clinic && <Text style={{ ...font.small, borderLeftWidth: 4, borderLeftColor: clinic.accentColor, paddingLeft: space.sm }}>{clinic.tenantName}</Text>}
      {records.length === 1 ? <Text style={font.h2}>{name(owner)}</Text> :
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.sm }}>
          {records.map(r => <ChoiceChip key={key(r)} label={name(r)} selected={r === owner} onPress={() => { setProtocol(undefined); setSelected(key(r)); }} />)}
        </ScrollView>}
      {focused && <>
        {tab === 'Главная' && <Hero>
          <Text style={{ ...font.title, color: colors.surface }}>Новый приём</Text>
          <Pressable accessibilityRole="button" onPress={book} style={({ pressed }) => ({
            backgroundColor: colors.mint, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
            minHeight: 52, padding: space.md, gap: space.sm, borderRadius: 14, opacity: pressed ? 0.75 : 1,
          })}>
            <Icon name="Записи" color={colors.ink} />
            <Text style={{ ...font.body, flexShrink: 1, fontWeight: '700' }}>Выбрать врача и время</Text>
          </Pressable>
        </Hero>}
        {tab !== 'Медкарта' && <Visits owner={owner} home={tab === 'Главная'} />}
        {tab === 'Медкарта' && <Records active={section} select={setSection} owner={owner} protocol={protocol} clear={() => setProtocol(undefined)} />}
        {tab === 'Главная' && <Plan owner={owner} openProtocol={id => { setProtocol(id); setSection('protocols'); setTab('Медкарта'); }} />}
        {tab === 'Записи' && <Button label="Записаться на приём" onPress={book} />}
      </>}
    </ScrollView>
    <BottomBar><TabBar active={tab} select={t => { setProtocol(undefined); if (t === 'Профиль') router.push('/profile'); else setTab(t); }} /></BottomBar>
  </View>;
}
