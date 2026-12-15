import { CareCategories, EditorialTitle, SearchEntry } from '../../ui/CareEditorial';
import { Icon } from '../../ui/Identity';
import { Plan } from '../../features/care/Plan';
import { Records, type Section } from '../../features/patient/Records';
import { Redirect, router, Stack, useIsFocused, useLocalSearchParams } from 'expo-router';

import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { BackHandler, Platform, Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { DOCK_SPACE, LiquidDock } from '../../ui/LiquidDock';
import { tabs } from '../../ui/Identity';
import { TestCardBadge } from '../../ui/SourceBadge';
import { useHealth } from '../../api/auth';
import { Reveal } from '../../ui/PatientMotion';
import { useMe } from '../../api/auth';
import { useClinics } from '../../api/public';
import { useSession } from '../../auth/session';
import { Visits } from '../../features/patient/Visits';
import { FavoriteDoctors, PatientLife, PatientNav, PatientRow, PatientSettings, type LifeView } from '../../features/patient/PatientLife';
import { upcomingAppointments } from '../../features/patient/lifeRules';
import { usePatientVisits } from '../../features/patient/patientQueries';
import type { RecordKey } from '../../features/patient/rules';
import { PatientPreferencesProvider, usePatientPreferences } from '../../features/patient/PatientPreferences';
import { BottomBar, Button, ChoiceChip, QuietButton } from '../../ui/Controls';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { radius, space, ThemeContext, useTheme } from '../../ui/theme';

export default function Patient() {
  return <PatientPreferencesProvider><PatientScale /></PatientPreferencesProvider>;
}

function PatientScale() {
  const theme = useTheme();
  const { simple } = usePatientPreferences();
  const { large, title, h2, body, small } = theme.font;
  const accessible = { ...theme, font: {
    large: { ...large, fontSize: 38 }, title: { ...title, fontSize: 31 },
    h2: { ...h2, fontSize: 23 }, body: { ...body, fontSize: 20, lineHeight: 28 }, small: { ...small, fontSize: 17, lineHeight: 24 },
  } };
  return <ThemeContext.Provider value={simple ? accessible : theme}><PatientScreen /></ThemeContext.Provider>;
}

/** Одна главная залитая кнопка: если есть ближайший приём, главная — «Подготовиться», а запись второстепенная. */
function HomeBook({ owner, label, onPress }: { owner: RecordKey; label: string; onPress: () => void }) {
  const visits = usePatientVisits(owner, 'upcoming');
  const hasVisit = upcomingAppointments(visits.data?.data ?? [], owner, Math.max(Date.now(), visits.dataUpdatedAt)).length > 0;
  return hasVisit ? <QuietButton label={label} onPress={onPress} /> : <Button label={label} onPress={onPress} />;
}

function PatientScreen() {
  const { colors, font, elevation } = useTheme();
  const { t, simple } = usePatientPreferences();
  const { width, fontScale } = useWindowDimensions();
  const compact = width / fontScale < 360;
  const session = useSession(s => s.session);
  const ready = useSession(s => s.ready);
  const focused = useIsFocused();
  const { branchId } = useLocalSearchParams<{ branchId?: string }>();
  const [tab, setTab] = useState<string>(branchId ? 'Записи' : 'Главная');
  const [section, setSection] = useState<Section>('protocols');
  const [protocol, setProtocol] = useState<string>();
  const [life, setLife] = useState<LifeView>('home');
  const [history, setHistory] = useState(false);
  const [selected, setSelected] = useState('');
  const me = useMe();
  const health = useHealth();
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
  useEffect(() => { scroll.current?.scrollTo({ y: 0, animated: false }); }, [tab, life]);
  // Системная «Назад» на Android: из раздела — на главную пациента, а не выход из кабинета.
  useEffect(() => {
    if (!focused || (tab === 'Главная' && life === 'home')) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { setLife('home'); setTab('Главная'); return true; });
    return () => sub.remove();
  }, [focused, tab, life]);
  if (!ready) return <Loading />;
  if (!session) return <Redirect href="/login" />;
  if (session.activeRole !== 'patient') return <Redirect href="/profile" />;
  if (me.isError) return <ErrorState error={me.error} onRetry={() => me.refetch()} />;
  if (!me.data) return <Loading />;
  const records = me.data.data.patient?.records ?? [];
  const key = (item: typeof records[number]) => [item.tenantId, item.branchId, item.patientId].join(':');
  const owner = records.find(r => key(r) === selected) ?? records.find(r => r.branchId === Number(branchId)) ?? records[0];
  if (!owner) return <Empty text={t('notLinked')} />;
  const name = (r: typeof owner) => clinics.data?.data.find(c => c.tenantId === r.tenantId && c.branchId === r.branchId)?.name ?? t('branch') + ' ' + r.branchId;
  // Несколько карточек одного человека в одном филиале различаем номером, иначе чипы одинаковые.
  const label = (r: typeof owner) => {
    const same = records.filter(x => x.tenantId === r.tenantId && x.branchId === r.branchId);
    return same.length > 1 ? name(r) + ' · ' + t('card') + ' ' + (same.indexOf(r) + 1) : name(r);
  };
  const clinic = clinics.data?.data.find(c => c.tenantId === owner.tenantId && c.branchId === owner.branchId);
  const book = () => router.push({ pathname: '/clinic/[branchId]', params: { branchId: owner.branchId } });
  const home = tab === 'Главная' && life === 'home';
  const archive = (k: Section, id?: string) => { setProtocol(id); setSection(k); setTab('Медкарта'); };
  const visits = (past = false) => { setHistory(past); setTab('Записи'); };
  const select = (t: string) => {
    setLife('home');
    if (t === 'Профиль') return router.push('/profile');
    if (t === 'Медкарта') return archive('protocols');
    if (t === 'Записи') return visits();
    setProtocol(undefined);
    setTab(t);
  };
  const branches = records.map(r => <ChoiceChip key={key(r)} label={label(r)} selected={r === owner} onPress={() => { setProtocol(undefined); setSelected(key(r)); }} />);
  const fullName = me.data.data.patient?.fullName.trim().replace(/\s+/g, ' ');
  const nameWords = fullName ? fullName.split(' ') : [];
  const nameLabel = nameWords.length >= 2 ? nameWords[1] : fullName;
  const openLife = (view: LifeView) => { setTab('Главная'); setLife(view); };
  const lifeTitles = { home: t('home'), ready: t('ready'), favorites: t('favorites'), calendar: t('calendar'), settings: t('settings') };
  const title = tab === 'Маршрут' ? t('myRoute') : tab === 'Записи' ? t('visits') :
    tab === 'Медкарта' ? t('records') : home ? 'MyDoc Care' : lifeTitles[life];
  const demo = !!me.data.data.auth?.demo;
  const testStand = !!(health.data?.data.testStand ?? health.data?.data.demoMode);
  const persistent = !demo && Platform.OS !== 'web';
  const scope = Array.from(key(owner), char => char.codePointAt(0)!.toString(36)).join('_') +
    (persistent ? '' : '.' + session.refreshToken.split('.')[0]);
  const lifeProps = { owner, address: clinic?.address, scope, persist: persistent, openVisits: () => visits(),
    openPlan: () => select('Маршрут'), openReady: () => openLife('ready') };
  return <View style={{ flex: 1 }}>
    <Stack.Screen options={{ title, headerBackVisible: !home, ...(home ? { headerLeft: () => null } : {}), headerRight: home && !compact && !simple ? () =>
      <Pressable accessibilityRole="button" onPress={() => openLife('settings')}
        style={{ minHeight:44, justifyContent:'center', paddingHorizontal:space.sm }}>
        <Text style={{ ...font.small, color:colors.primary, fontWeight:'600' }}>{t('settings')}</Text>
      </Pressable> : undefined }} />
    <ScrollView ref={scroll} key={key(owner) + (protocol ?? "")} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: simple ? space.lg : DOCK_SPACE + space.lg }}>
      {home && (compact || simple) && <PatientRow title={t('settings')} onPress={() => openLife('settings')} />}
      {tab === 'Главная' && !home && <PatientRow title={t('home')} onPress={() => openLife('home')} />}
      {home && <EditorialTitle>{t('hello')}{nameLabel ? ', ' + nameLabel : ''}</EditorialTitle>}
      <View style={{flexDirection:'row',alignItems:'center',gap:space.sm,flexWrap:'wrap'}}>
        {!!clinic && <Text style={{ ...font.small, borderLeftWidth: 4, borderLeftColor: colors.primary, paddingLeft: space.sm }}>{clinic.tenantName}</Text>}
        {testStand && <TestCardBadge />}
      </View>
      {records.length === 1 ? <Text style={font.h2}>{name(owner)}</Text> :
        compact || simple ? <View style={{ gap: space.sm }}>{branches}</View> : <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.sm, paddingRight: space.xxl }}>
          {records.map(r => <View key={key(r)} style={{ maxWidth: Math.round(width * 0.78) }}>
            <ChoiceChip label={label(r)} selected={r === owner} onPress={() => { setProtocol(undefined); setSelected(key(r)); }} />
          </View>)}
        </ScrollView>}
      <Reveal>
        {tab === 'Маршрут' && <Plan owner={owner} openVisits={() => visits()} openProtocol={id => archive('protocols',id)} />}
        {tab === 'Главная' && (life === 'settings' ? <PatientSettings /> : life === 'favorites' ?
          <FavoriteDoctors key={scope} {...lifeProps} /> : <PatientLife {...lifeProps} life={life} />)}
        {home && <>
          <HomeBook owner={owner} label={t('book')} onPress={book} />
          {!simple
            ? <SearchEntry onPress={() => router.push({ pathname: '/search', params: { branchId: owner.branchId } })} />
            : <PatientRow title={t('search')} onPress={() => router.push({ pathname: '/search', params: { branchId: owner.branchId } })} />}
          {!simple && <>
            <Text accessibilityRole="header" style={font.h2}>{t('findHelp')}</Text>
            <CareCategories onChoose={index => index === 2 ? router.push('/') : router.push({ pathname: '/search', params: { branchId: owner.branchId, mode: index === 0 ? 'doctors' : 'services' } })} />
          </>}
          <View style={{ borderRadius: radius.lg, overflow: 'hidden', backgroundColor: colors.surface, boxShadow: elevation.raised }}>
            <PatientRow title={t('calendar')} onPress={() => openLife('calendar')} />
            <PatientRow title={t('favorites')} onPress={() => openLife('favorites')} />
            <PatientRow title={t('notices')} onPress={() => archive('notifications')} />
          </View>
        </>}
        {/* Вкладка «Записи» не размонтируется при переходе на другие вкладки: начатый перенос записи сохраняется. */}
        <View style={tab === 'Записи' ? { gap: space.md } : { display: 'none' }}>
          <Button label={t('book')} onPress={book} />
          <Visits address={clinic?.address} openProtocol={id => archive('protocols',id)} key={String(history)} initialPast={history}
            owner={owner} home={false} openPlan={() => select('Маршрут')} />
        </View>
        {home && <Pressable accessibilityRole="button" onPress={() => archive('documents')}
          style={({pressed}) => ({ backgroundColor:pressed ? colors.tint : colors.surface, borderRadius:radius.lg, overflow:'hidden', boxShadow:elevation.raised,
            padding:space.lg, gap:space.md, flexDirection:'row', alignItems:'center' })}>
          <Icon name="Медкарта" /><Text style={{...font.body, flex:1}}>{t('documents')}</Text><Icon name="Далее" />
        </Pressable>}
        {tab === 'Медкарта' && <Records openPlan={() => select('Маршрут')} upcoming={() => visits()} openVisits={() => visits(true)} active={section} select={k => archive(k)}
          owner={owner} protocol={protocol} clear={() => setProtocol(undefined)} />}
      </Reveal>
    </ScrollView>
    {simple ? <BottomBar><PatientNav active={tab} select={select} /></BottomBar> :
      <LiquidDock active={tab} onSelect={select} items={tabs.map((name, i) => ({ key: name, icon: name, label: t((['home', 'visits', 'route', 'records', 'profile'] as const)[i]) }))} />}
  </View>;
}
