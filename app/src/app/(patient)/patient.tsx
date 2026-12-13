import { CareCategories, EditorialTitle, SearchEntry } from '../../ui/CareEditorial';
import { Icon, TabBar } from '../../ui/Identity';
import { Plan } from '../../features/care/Plan';
import { Records, type Section } from '../../features/patient/Records';
import { Redirect, router, Stack, useIsFocused, useLocalSearchParams } from 'expo-router';

import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { DemoBadge } from '../../ui/SourceBadge';
import { Reveal } from '../../ui/PatientMotion';
import { useMe } from '../../api/auth';
import { useClinics } from '../../api/public';
import { useSession } from '../../auth/session';
import { Visits } from '../../features/patient/Visits';
import { BottomBar, Button, ChoiceChip } from '../../ui/Controls';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { space, useTheme } from '../../ui/theme';

export default function Patient() {
  const { colors, font } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const compact = width / fontScale < 360;
  const session = useSession(s => s.session);
  const ready = useSession(s => s.ready);
  const focused = useIsFocused();
  const { branchId } = useLocalSearchParams<{ branchId?: string }>();
  const [tab, setTab] = useState<string>(branchId ? 'Записи' : 'Главная');
  const [section, setSection] = useState<Section>('protocols');
  const [protocol, setProtocol] = useState<string>();
  const [history, setHistory] = useState(false);
  const [selected, setSelected] = useState('');
  const me = useMe();
  const clinics = useClinics();
  const cache = useQueryClient();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const wasFocused = useRef(focused);
  // Вернулись на экран (из профиля, каталога): обновляем план, но не размонтируем экран и не перезапрашиваем записи —
  // пока список записей обновляется, кнопки переноса скрыты, и начатый перенос потерялся бы. Перенос шлюз проверит сам.
  useEffect(() => {
    if (focused && !wasFocused.current) void cache.invalidateQueries({ queryKey: ['plan'] });
    wasFocused.current = focused;
  }, [focused, cache]);
  useEffect(() => { scroll.current?.scrollTo({ y: 0, animated: false }); }, [tab]);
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
  // Несколько карточек одного человека в одном филиале различаем номером, иначе чипы одинаковые.
  const label = (r: typeof owner) => {
    const same = records.filter(x => x.tenantId === r.tenantId && x.branchId === r.branchId);
    return same.length > 1 ? name(r) + ' · карта ' + (same.indexOf(r) + 1) : name(r);
  };
  const clinic = clinics.data?.data.find(c => c.tenantId === owner.tenantId && c.branchId === owner.branchId);
  const book = () => router.push({ pathname: '/clinic/[branchId]', params: { branchId: owner.branchId } });
  const home = tab === 'Главная';
  const archive = (k: Section, id?: string) => { setProtocol(id); setSection(k); setTab('Медкарта'); };
  const visits = (past = false) => { setHistory(past); setTab('Записи'); };
  const select = (t: string) => {
    if (t === 'Профиль') return router.push('/profile');
    if (t === 'Медкарта') return archive('protocols');
    if (t === 'Записи') return visits();
    setProtocol(undefined);
    setTab(t);
  };
  const branches = records.map(r => <ChoiceChip key={key(r)} label={label(r)} selected={r === owner} onPress={() => { setProtocol(undefined); setSelected(key(r)); }} />);
  const nameLabel = me.data.data.patient?.fullName.trim();
  const title = tab === 'Маршрут' ? 'Мой маршрут' : home ? 'MyDoc Care' : tab;
  return <View style={{ flex: 1 }}>
    <Stack.Screen options={{ title, headerRight: home && !compact ? () =>
      <Pressable accessibilityRole="button" onPress={() => archive('notifications')}
        style={{ minHeight:44, justifyContent:'center', paddingHorizontal:space.sm }}>
        <Text style={{ ...font.small, color:colors.primary, fontWeight:'600' }}>Уведомления</Text>
      </Pressable> : undefined }} />
    <ScrollView ref={scroll} key={key(owner) + (protocol ?? "")} contentContainerStyle={{ padding: space.lg, gap: space.md }}>
      {home && compact && <ChoiceChip label="Уведомления" selected={false} onPress={() => archive('notifications')} />}
      {home && <EditorialTitle>Здравствуйте{nameLabel ? ', ' + nameLabel : ''}</EditorialTitle>}
      <View style={{flexDirection:'row',alignItems:'center',gap:space.sm,flexWrap:'wrap'}}>
        {!!clinic && <Text style={{ ...font.small, borderLeftWidth: 4, borderLeftColor: clinic.accentColor, paddingLeft: space.sm }}>{clinic.tenantName}</Text>}
        {me.data.data.auth?.demo && <DemoBadge />}
      </View>
      {records.length === 1 ? <Text style={font.h2}>{name(owner)}</Text> :
        compact ? <View style={{ gap: space.sm }}>{branches}</View> : <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.sm }}>
          {branches}
        </ScrollView>}
      {home && <SearchEntry onPress={() => router.push({ pathname: '/search', params: { branchId: owner.branchId } })} />}
      <Reveal>
        {(home || tab === 'Маршрут') && <Plan owner={owner} openVisits={() => visits()}
          openPlan={home ? () => select('Маршрут') : undefined} openProtocol={id => archive('protocols',id)} />}
        {home && <>
          <Button label="Новая запись из каталога" onPress={book} />
          <Visits address={clinic?.address} openProtocol={id => archive('protocols',id)} owner={owner} home />
          <Text style={font.h2}>Найти помощь</Text>
          <CareCategories onChoose={index => index === 2 ? router.push('/') : router.push({ pathname: '/search', params: { branchId: owner.branchId, mode: index === 0 ? 'doctors' : 'services' } })} />
          <ChoiceChip label="Календарь здоровья" selected={false} onPress={() => visits()} />
        </>}
        {/* Вкладка «Записи» не размонтируется при переходе на другие вкладки: начатый перенос записи сохраняется. */}
        <View style={tab === 'Записи' ? { gap: space.md } : { display: 'none' }}>
          <Button label="Записаться на приём" onPress={book} />
          <Visits address={clinic?.address} openProtocol={id => archive('protocols',id)} key={String(history)} initialPast={history} owner={owner} home={false} />
        </View>
        {home && <Pressable accessibilityRole="button" onPress={() => archive('documents')}
          style={({pressed}) => ({ backgroundColor:pressed ? colors.tint : colors.surface, borderRadius:18,
            padding:space.lg, gap:space.md, flexDirection:'row', alignItems:'center' })}>
          <Icon name="Медкарта" /><Text style={{...font.body, flex:1}}>Результаты и документы</Text><Icon name="Далее" />
        </Pressable>}
        {tab === 'Медкарта' && <Records openPlan={() => select('Маршрут')} upcoming={() => visits()} openVisits={() => visits(true)} active={section} select={k => archive(k)}
          owner={owner} protocol={protocol} clear={() => setProtocol(undefined)} />}
      </Reveal>
    </ScrollView>
    <BottomBar><TabBar active={tab} select={select} /></BottomBar>
  </View>;
}
