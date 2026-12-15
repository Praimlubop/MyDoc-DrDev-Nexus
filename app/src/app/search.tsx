import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import type { Clinic } from '../../../contracts/api';
import { useClinics, useDoctors, useServices } from '../api/public';
import { EditorialTitle } from '../ui/CareEditorial';
import { Monogram } from '../ui/Brand';
import { Button, ChoiceChip, Field, ListRow } from '../ui/Controls';
import { Empty, ErrorState, Loading } from '../ui/States';
import { space, useTheme } from '../ui/theme';
import { useI18n } from '../i18n';

const normalize = (input: string) => input.trim().toLocaleLowerCase('ru').replaceAll('ё', 'е');
export default function CatalogSearch() {
  const { font } = useTheme();
  const { t } = useI18n();
  const params = useLocalSearchParams<{ branchId?: string; mode?: string }>();
  const [mode, setMode] = useState(params.mode === 'doctors' ? 'doctors' : 'services');
  const [selected, setSelected] = useState(params.branchId ?? '');
  const [query, setQuery] = useState('');
  const clinics = useClinics();
  if (clinics.isPending) return <Loading />;
  if (clinics.isError) return <ErrorState error={clinics.error} onRetry={clinics.refetch} />;
  const all = clinics.data.data;
  const usable = all.filter(c => all.filter(b => b.branchId === c.branchId).length === 1);
  const clinic = usable.find(c => String(c.branchId) === selected) ?? usable[0];
  const q = normalize(query);
  const matchingClinics = q ? usable.filter(c => normalize(c.name + ' ' + c.tenantName + ' ' + (c.address ?? '')).includes(q)) : [];
  return <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={{ padding: space.lg, gap: space.md }}>
    <Stack.Screen options={{ title: t('search.catalog') }} />
    <EditorialTitle>{t('patient.findHelp')}</EditorialTitle>
    <Field label={t('search.field')} value={query} onChangeText={setQuery} returnKeyType="search" autoCorrect={false} />
    {!!matchingClinics.length && <View style={{ gap: space.sm }}>
      <Text style={font.h2}>{t('search.clinicsBranches')}</Text>
      {matchingClinics.map(c => <ChoiceChip key={c.branchId} label={c.tenantName + ' · ' + c.name} selected={c === clinic} onPress={() => setSelected(String(c.branchId))} />)}
    </View>}
    <Text style={font.h2}>{t('search.inBranch')}</Text>
    {!clinic && <Empty text={t('search.noBranches')} />}
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
      {usable.map(c => <ChoiceChip key={c.branchId} label={c.name} selected={c === clinic} onPress={() => setSelected(String(c.branchId))} />)}
    </View>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
      <ChoiceChip label={t('patient.services')} selected={mode === 'services'} onPress={() => setMode('services')} />
      <ChoiceChip label={t('patient.doctors')} selected={mode === 'doctors'} onPress={() => setMode('doctors')} />
    </View>
    {clinic && (mode === 'doctors' ? <DoctorResults clinic={clinic} q={q} /> : <ServiceResults clinic={clinic} q={q} />)}
  </ScrollView>;
}

function link(clinic: Clinic, serviceId?: number, doctorId?: number) {
  router.push({ pathname: '/clinic/[branchId]', params: {
    branchId: String(clinic.branchId), serviceId: serviceId && String(serviceId), doctorId: doctorId && String(doctorId),
  } });
}
function ServiceResults({ clinic, q }: { clinic: Clinic; q: string }) {
  const { font } = useTheme();
  const { t } = useI18n();
  const services = useServices(clinic.branchId);
  if (services.isPending) return <Loading />;
  if (services.isError) return <ErrorState error={services.error} onRetry={services.refetch} />;
  const categoryNames = new Map(services.data.data.categories.filter(c => c.branchId === clinic.branchId).map(c => [c.id, c.name]));
  const results = services.data.data.services.filter(s => s.branchId === clinic.branchId && s.online && normalize(s.name + ' ' + (categoryNames.get(s.categoryId) ?? '')).includes(q));
  return results.length ? <>
    <Text style={font.small}>{results.length} · {clinic.name}</Text>
    {results.slice(0, 25).map(s => <ListRow key={s.id} title={s.name} overline={categoryNames.get(s.categoryId)} onPress={() => link(clinic, s.id)} />)}
    {results.length > 25 && <Button label={t('search.openAll')} onPress={() => link(clinic)} />}
  </> : <Empty text={t('search.noService')} />;
}
function DoctorResults({ clinic, q }: { clinic: Clinic; q: string }) {
  const { font } = useTheme();
  const { t } = useI18n();
  const doctors = useDoctors(clinic.branchId, [], true);
  if (doctors.isPending) return <Loading />;
  if (doctors.isError) return <ErrorState error={doctors.error} onRetry={doctors.refetch} />;
  const results = doctors.data.data.filter(d => normalize(d.fullName + ' ' + d.position).includes(q));
  return results.length ? <>
    <Text style={font.small}>{t('search.pickDoctor')}</Text>
    {results.map(d => <ListRow key={d.id} title={d.fullName} overline={d.position || undefined} lead={<Monogram name={d.fullName} size={48} accent={clinic.accentColor} />} onPress={() => link(clinic, undefined, d.id)} />)}
  </> : <Empty text={t('search.noDoctor')} />;
}
