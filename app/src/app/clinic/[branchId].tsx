import { ChoiceChip } from '../../ui/Controls';
import { useHealth } from '../../api/auth';
import { Icon } from '../../ui/Identity';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { DataSource, Doctor } from '../../../../contracts/api';
import { useClinics, useServices } from '../../api/public';
import { dayLabel, Doctors, Portrait, priceLabel, Schedule } from '../../features/booking/Schedule';
import { DemoBadge, SourceBadge } from '../../ui/SourceBadge';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { radius, space, makeStyles, useTheme } from '../../ui/theme';

export default function ClinicServicesScreen() {
  const { font } = useTheme();
  const styles = useStyles();
  const { branchId, serviceId, doctorId } = useLocalSearchParams<{ branchId: string; serviceId?: string; doctorId?: string }>();
  const health = useHealth();
  const clinics = useClinics();
  if (clinics.isPending) return <Loading />;
  if (clinics.isError) return <ErrorState error={clinics.error} onRetry={() => clinics.refetch()} />;
  const matches = clinics.data.data.filter(item => item.branchId === Number(branchId));
  if (matches.length !== 1) return <Empty text="Не удалось определить филиал. Вернитесь к выбору клиники." />;
  const clinic = matches[0];
  return (
    <SafeAreaView edges={['bottom']} style={styles.page}>
      <Stack.Screen options={{ title: 'Запись на приём' }} />
      <View style={[styles.branch, { borderLeftColor: clinic.accentColor }]}>
        <Text style={font.small}>{clinic.tenantName}</Text>
        <Text style={font.h2}>{clinic.name}</Text>
        <View style={{flexDirection:'row',alignItems:'center',gap:space.sm,flexWrap:'wrap'}}>
          {health.data?.data.demoMode ? <DemoBadge /> : <SourceBadge source={clinics.data.meta.source} />}
          {clinics.data.data.length > 1 && <Pressable accessibilityRole="button" onPress={() => router.push('/')}
            style={{minHeight:44,justifyContent:'center'}}><Text style={styles.action}>Сменить филиал</Text></Pressable>}
        </View>
      </View>
      <Booking clinicSource={clinics.data.meta.source} key={[branchId, serviceId, doctorId].join(":")} branchId={clinic.branchId} initialServiceId={Number(serviceId)} initialDoctorId={Number(doctorId)} />
    </SafeAreaView>
  );
}

function Booking({ branchId, clinicSource, initialServiceId, initialDoctorId }: { branchId: number; clinicSource: DataSource; initialServiceId: number; initialDoctorId: number }) {
  const { colors, font } = useTheme();
  const styles = useStyles();
  const query = useServices(branchId);
  const [category,setCategory] = useState<number>();
  const [search, setSearch] = useState('');
  const [chosenServiceId, setChosenServiceId] = useState(initialServiceId);
  const [doctor, setDoctor] = useState<Doctor>();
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
      <View accessible accessibilityLabel={'Шаг ' + step + ' из 3'} style={{ flexDirection:'row', gap: space.xs }}>
        {[1,2,3].map(n => <View key={n} style={{ flex: 1, height: 4, borderRadius: 4, backgroundColor: n <= step ? colors.primary : colors.border }} />)}
      </View>
      {query.data.meta.source !== clinicSource && <SourceBadge source={query.data.meta.source} />}
      {service && (
        <Pressable accessibilityRole="button" onPress={() => { setDoctor(undefined); setChosenServiceId(NaN); }} style={styles.change}>
          <Text style={font.body}>{service.name}</Text>
          <Text style={styles.action}>Изменить услугу</Text>
        </Pressable>
      )}
      {doctor && service && (
        <Pressable accessibilityRole="button" onPress={() => setDoctor(undefined)} style={styles.change}>
          <View style={{flexDirection:'row',alignItems:'center',gap:space.md}}>
            <Portrait doctor={doctor} />
            <View style={{flex:1,gap:space.xs}}>
              <Text style={font.h2}>{doctor.fullName}</Text>
              {!!doctor.position && <Text style={font.small}>{doctor.position}</Text>}
            </View>
          </View>
          <Text style={font.small}>{priceLabel(service,doctor)} · {doctor.durationMin ?? service.durationMin} мин</Text>
          <Text style={styles.action}>Изменить врача</Text>
        </Pressable>
      )}
      <Text accessibilityRole="header" style={font.title}>
        {doctor ? 'Дата и время' : service ? 'Выберите врача' : 'Выберите услугу'}
      </Text>
      {!service ? (
        <>
          {!!available.length && (
            <TextInput value={search} onChangeText={setSearch} accessibilityLabel="Поиск услуги"
              placeholder="Поиск по названию" placeholderTextColor={colors.textMuted} style={styles.input}
              clearButtonMode="while-editing" returnKeyType="search" />
          )}
          {categories.length > 1 && <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{gap:space.sm}}>
            <ChoiceChip label="Все" selected={category == null} onPress={() => setCategory(undefined)} />
            {categories.map(c => <ChoiceChip key={c.id} label={c.name} selected={category === c.id} onPress={() => setCategory(c.id)} />)}
          </ScrollView>}
          {!!search && <Pressable accessibilityRole="button" style={{ minHeight: 44, justifyContent: 'center' }} onPress={() => setSearch('')}>
            <Text style={styles.action}>Очистить поиск</Text>
          </Pressable>}
          {!results.length && <Empty text={available.length ? 'Попробуйте другое название.' : 'В этом филиале пока нет онлайн-записи.'} />}
          {results.map(item => (
            <Pressable key={item.id} accessibilityRole="button" onPress={() => setChosenServiceId(item.id)}
              style={({ pressed }) => [styles.card, pressed && styles.pressed]}>
              <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center' }}>
                <Text style={{ ...font.h2, flex: 1 }}>{item.name}</Text>
                <Icon name="Далее" />
              </View>
              <Text style={font.body}>{priceLabel(item)} · {item.durationMin} мин</Text>
              {!!item.firstDate && <View style={styles.next}><Text style={styles.action}>Ближайшая запись · {dayLabel(item.firstDate)}</Text></View>}
            </Pressable>
          ))}
        </>
      ) : doctor ? <Schedule sources={sources} service={service} doctor={doctor} /> : <Doctors sources={sources} service={service} choose={setDoctor} preferredId={initialDoctorId} />}
    </ScrollView>
  );
}

const useStyles = makeStyles(({ colors, font }) => StyleSheet.create({
  page: { flex: 1 },
  branch: { margin: space.lg, paddingLeft: space.md, borderLeftWidth: 4, gap: space.xs },
  list: { paddingHorizontal: space.lg, paddingBottom: space.xl, gap: space.md },
  change: { minHeight: 48, gap: space.xs, justifyContent: 'center' },
  action: { ...font.small, fontWeight: '600', color: colors.primary },
  input: { ...font.body, minHeight: 50, backgroundColor: colors.surface, borderRadius: radius.md, padding: space.md },
  next: { backgroundColor: colors.tint, padding: space.sm, borderRadius: radius.md, alignSelf: 'flex-start' },
  card: { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, gap: space.sm },
  pressed: { opacity: 0.75 },
}));
