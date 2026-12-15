import { ChoiceChip } from '../../ui/Controls';
import { useHealth } from '../../api/auth';
import { Icon } from '../../ui/Identity';
import { Press } from '../../ui/Press';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { DataSource, Doctor } from '../../../../contracts/api';
import { useClinics, useDoctors, useServices } from '../../api/public';
import { Doctors, Portrait, priceLabel, Schedule } from '../../features/booking/Schedule';
import { SourceBadge } from '../../ui/SourceBadge';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { radius, space, makeStyles, useTheme } from '../../ui/theme';
import { useI18n } from '../../i18n';
import { dayLabelL } from '../../i18n/dates';

export default function ClinicServicesScreen() {
  const { font } = useTheme();
  const { t } = useI18n();
  const styles = useStyles();
  const { branchId, serviceId, doctorId, day, time, stepId } = useLocalSearchParams<{ branchId: string; serviceId?: string; doctorId?: string; day?: string; time?: string; stepId?: string }>();
  const health = useHealth();
  const clinics = useClinics();
  if (clinics.isPending) return <Loading />;
  if (clinics.isError) return <ErrorState error={clinics.error} onRetry={() => clinics.refetch()} />;
  const matches = clinics.data.data.filter(item => item.branchId === Number(branchId));
  if (matches.length !== 1) return <Empty text={t('booking.notFound')} />;
  const clinic = matches[0];
  return (
    <SafeAreaView edges={['bottom']} style={styles.page}>
      <Stack.Screen options={{ title: t('booking.title') }} />
      <View style={[styles.branch, { borderLeftColor: clinic.accentColor }]}>
        <Text style={font.small}>{clinic.tenantName}</Text>
        <Text style={font.h2}>{clinic.name}</Text>
        <View style={{flexDirection:'row',alignItems:'center',gap:space.sm,flexWrap:'wrap'}}>
          <SourceBadge source={clinics.data.meta.source} hideLive={false} />
          {clinics.data.data.length > 1 && <Pressable accessibilityRole="button" onPress={() => router.push('/')}
            style={{minHeight:44,justifyContent:'center'}}><Text style={styles.action}>{t('booking.changeBranch')}</Text></Pressable>}
        </View>
      </View>
      <Booking clinicSource={clinics.data.meta.source} key={[branchId, serviceId, doctorId, day, time, stepId].join(":")} branchId={clinic.branchId} initialServiceId={Number(serviceId)} initialDoctorId={Number(doctorId)}
        plan={stepId && day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? { stepId, day, time: time && /^\d{2}:\d{2}$/.test(time) ? time : undefined } : undefined} />
    </SafeAreaView>
  );
}

type PlanSlot = { stepId: string; day: string; time?: string };

function Booking({ branchId, clinicSource, initialServiceId, initialDoctorId, plan }: { branchId: number; clinicSource: DataSource; initialServiceId: number; initialDoctorId: number; plan?: PlanSlot }) {
  const { colors, font } = useTheme();
  const { t, locale } = useI18n();
  const styles = useStyles();
  const query = useServices(branchId);
  const [category,setCategory] = useState<number>();
  const [search, setSearch] = useState('');
  const [chosenServiceId, setChosenServiceId] = useState(initialServiceId);
  const [doctor, setDoctor] = useState<Doctor>();
  // Пришли из Nexus Smart Schedule: врач и услуга уже выбраны планом. Выбираем врача один раз, дальше пациент волен менять.
  const [fromPlan, setFromPlan] = useState(!!plan);
  const planned = useDoctors(branchId, fromPlan && Number.isFinite(chosenServiceId) ? [chosenServiceId] : []);
  const plannedDoctor = fromPlan && !doctor ? planned.data?.data.find(d => d.id === initialDoctorId) : undefined;
  useEffect(() => { if (plannedDoctor) setDoctor(plannedDoctor); }, [plannedDoctor]);
  if (query.isPending) return <Loading />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  const sources = [clinicSource, query.data.meta.source];
  const available = query.data.data.services.filter(item => item.online && item.branchId === branchId);
  const service = available.find(item => item.id === chosenServiceId);
  const categories = query.data.data.categories.filter(c => c.branchId === branchId && available.some(s => s.categoryId === c.id));
  const results = available.filter(item => (category == null || item.categoryId === category) && item.name.toLowerCase().includes(search.trim().toLowerCase()));
  const step = doctor ? 3 : service ? 2 : 1;
  return (
    <ScrollView key={doctor ? 'times' : service ? 'doctors' : 'services'}
      automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" contentContainerStyle={styles.list}>
      <View accessible accessibilityLabel={t('booking.stepOf', { step })} style={{ flexDirection:'row', gap: space.xs }}>
        {[1,2,3].map(n => <View key={n} style={{ flex: 1, height: 4, borderRadius: 4, backgroundColor: n <= step ? colors.primary : colors.border }} />)}
      </View>
      {query.data.meta.source !== clinicSource && <SourceBadge source={query.data.meta.source} />}
      {service && (
        <Pressable accessibilityRole="button" onPress={() => { setFromPlan(false); setDoctor(undefined); setChosenServiceId(NaN); }} style={styles.change}>
          <Text style={font.body}>{service.name}</Text>
          <Text style={styles.action}>{t('booking.changeService')}</Text>
        </Pressable>
      )}
      {doctor && service && (
        <Pressable accessibilityRole="button" onPress={() => { setFromPlan(false); setDoctor(undefined); }} style={styles.change}>
          <View style={{flexDirection:'row',alignItems:'center',gap:space.md}}>
            <Portrait doctor={doctor} />
            <View style={{flex:1,gap:space.xs}}>
              <Text style={font.h2}>{doctor.fullName}</Text>
              {!!doctor.position && <Text style={font.small}>{doctor.position}</Text>}
            </View>
          </View>
          <Text style={font.small}>{priceLabel(service,doctor,locale)} · {t('common.minutes', { n: doctor.durationMin ?? service.durationMin })}</Text>
          <Text style={styles.action}>{t('booking.changeDoctor')}</Text>
        </Pressable>
      )}
      <Text accessibilityRole="header" style={font.title}>
        {doctor ? t('booking.dateTime') : service ? t('patient.selectDoctor') : t('booking.pickService')}
      </Text>
      {!service ? (
        <>
          {!!available.length && (
            <TextInput value={search} onChangeText={setSearch} accessibilityLabel={t('booking.searchLabel')}
              placeholder={t('booking.searchPlaceholder')} placeholderTextColor={colors.textMuted} style={styles.input}
              clearButtonMode="while-editing" returnKeyType="search" />
          )}
          {categories.length > 1 && <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{gap:space.sm}}>
            <ChoiceChip label={t('common.all')} selected={category == null} onPress={() => setCategory(undefined)} />
            {categories.map(c => <ChoiceChip key={c.id} label={c.name} selected={category === c.id} onPress={() => setCategory(c.id)} />)}
          </ScrollView>}
          {!!search && <Pressable accessibilityRole="button" style={{ minHeight: 44, justifyContent: 'center' }} onPress={() => setSearch('')}>
            <Text style={styles.action}>{t('booking.clearSearch')}</Text>
          </Pressable>}
          {!results.length && <Empty text={available.length ? t('booking.tryOther') : t('booking.noOnline')} />}
          {results.map(item => (
            <Press key={item.id} accessibilityRole="button" onPress={() => setChosenServiceId(item.id)}
              style={styles.card}>
              <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center' }}>
                <Text style={{ ...font.h2, flex: 1 }}>{item.name}</Text>
                <Icon name="Далее" />
              </View>
              <Text style={font.body}>{priceLabel(item, undefined, locale)} · {t('common.minutes', { n: item.durationMin })}</Text>
              {!!item.firstDate && <View style={styles.next}><Text style={styles.action}>{t('booking.nearest', { day: dayLabelL(item.firstDate, locale) })}</Text></View>}
            </Press>
          ))}
        </>
      ) : doctor ? <Schedule sources={sources} service={service} doctor={doctor} plan={plan} /> : <Doctors sources={sources} service={service} choose={setDoctor} preferredId={initialDoctorId} />}
    </ScrollView>
  );
}

const useStyles = makeStyles(({ colors, font, elevation }) => StyleSheet.create({
  page: { flex: 1 },
  branch: { margin: space.lg, paddingLeft: space.md, borderLeftWidth: 3, borderRadius: 2, gap: space.xs },
  list: { paddingHorizontal: space.lg, paddingBottom: space.xl, gap: space.md },
  change: { minHeight: 48, gap: space.xs, justifyContent: 'center' },
  action: { ...font.small, fontWeight: '600', color: colors.primary },
  input: { ...font.body, minHeight: 52, backgroundColor: colors.surface, borderRadius: radius.md, padding: space.md, boxShadow: elevation.flat },
  next: { backgroundColor: colors.tint, padding: space.sm, borderRadius: radius.md, alignSelf: 'flex-start' },
  card: { boxShadow: elevation.raised, backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, gap: space.sm },
  pressed: { opacity: 0.75 },
}));
