import { Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { DataSource, Doctor, Service } from '../../../../contracts/api';
import { useClinics, useServices } from '../../api/public';
import { dayLabel, Doctors, priceLabel, Schedule } from '../../features/booking/Schedule';
import { SourceBadge } from '../../ui/SourceBadge';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { colors, font, radius, space } from '../../ui/theme';

export default function ClinicServicesScreen() {
  const { branchId } = useLocalSearchParams<{ branchId: string }>();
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
        <SourceBadge source={clinics.data.meta.source} />
      </View>
      <Booking clinicSource={clinics.data.meta.source} key={branchId} branchId={clinic.branchId} />
    </SafeAreaView>
  );
}

function Booking({ branchId, clinicSource }: { branchId: number; clinicSource: DataSource }) {
  const query = useServices(branchId);
  const [search, setSearch] = useState('');
  const [service, setService] = useState<Service>();
  const [doctor, setDoctor] = useState<Doctor>();
  if (query.isPending) return <Loading />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  const sources = [clinicSource, query.data.meta.source];
  const available = query.data.data.services.filter(item => item.online && item.branchId === branchId);
  const results = available.filter(item => item.name.toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <ScrollView key={doctor ? 'times' : service ? 'doctors' : 'services'}
      keyboardShouldPersistTaps="handled" contentContainerStyle={styles.list}>
      {query.data.meta.source !== clinicSource && <SourceBadge source={query.data.meta.source} />}
      {service && (
        <Pressable accessibilityRole="button" onPress={() => { setDoctor(undefined); setService(undefined); }} style={styles.change}>
          <Text style={font.body}>{service.name}</Text>
          <Text style={styles.action}>Изменить услугу</Text>
        </Pressable>
      )}
      {doctor && (
        <Pressable accessibilityRole="button" onPress={() => setDoctor(undefined)} style={styles.change}>
          <Text style={font.body}>{doctor.fullName}</Text>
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
              placeholder="Название услуги" placeholderTextColor={colors.textMuted} style={styles.input}
              clearButtonMode="while-editing" returnKeyType="search" />
          )}
          {!results.length && <Empty text={available.length ? 'Попробуйте другое название.' : 'В этом филиале пока нет онлайн-записи.'} />}
          {results.map(item => (
            <Pressable key={item.id} accessibilityRole="button" onPress={() => setService(item)}
              style={({ pressed }) => [styles.card, pressed && styles.pressed]}>
              <Text style={font.h2}>{item.name}</Text>
              <Text style={font.body}>{priceLabel(item)} · {item.durationMin} мин</Text>
              {!!item.firstDate && <Text style={styles.action}>Ближайшая запись · {dayLabel(item.firstDate)}</Text>}
            </Pressable>
          ))}
        </>
      ) : doctor ? <Schedule sources={sources} service={service} doctor={doctor} /> : <Doctors sources={sources} service={service} choose={setDoctor} />}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  branch: { margin: space.lg, paddingLeft: space.md, borderLeftWidth: 4, gap: space.xs },
  list: { paddingHorizontal: space.lg, paddingBottom: space.xl, gap: space.md },
  change: { minHeight: 48, gap: space.xs, justifyContent: 'center' },
  action: { ...font.small, fontWeight: '600', color: colors.primary },
  input: { ...font.body, minHeight: 50, backgroundColor: colors.surface, borderRadius: radius.md, padding: space.md },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, gap: space.sm },
  pressed: { opacity: 0.75 },
});
