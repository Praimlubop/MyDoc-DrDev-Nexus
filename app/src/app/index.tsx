import { Hero, Icon } from '../ui/Identity';
import { useSession } from '../auth/session';
/** Гостевой вход: список клиник без регистрации («пусть заходят все»). */
import { router } from 'expo-router';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { useClinics } from '../api/public';
import { SourceBadge } from '../ui/SourceBadge';
import { Empty, ErrorState, Loading } from '../ui/States';
import { colors, font, radius, space } from '../ui/theme';

export default function ClinicsScreen() {
  const patient = useSession(s => s.session?.activeRole === 'patient');
  const q = useClinics();
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const clinics = q.data.data;
  return (
    <FlatList
      contentContainerStyle={styles.list}
      data={clinics}
      keyExtractor={(c) => `${c.tenantId}:${c.branchId}`}
      ListEmptyComponent={<Empty text="Клиники пока не подключены." />}
      ListHeaderComponent={
        <View style={{ gap: space.lg }}>
          <Hero>
            <Text accessibilityRole="header" style={{ ...font.title, color: colors.surface }}>{patient ? 'Ваши визиты' : 'Запись на приём'}</Text>
            {patient ? <>
              <Pressable accessibilityRole="button" onPress={() => router.push('/patient')} style={({ pressed }) => [styles.entry, pressed && { opacity: 0.8 }]}>
                <Text style={{ ...font.body, fontWeight: '700' }}>Мой кабинет</Text><Icon name="Далее" />
              </Pressable>
            </> : <Text style={{ ...font.body, color: colors.surface }}>Выберите врача и время. Войти можно при подтверждении.</Text>}
          </Hero>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm }}>
            <Text style={font.h2}>Выберите филиал</Text>
            <SourceBadge source={q.data.meta.source} />
          </View>
        </View>
      }
      renderItem={({ item }) => (
        <Pressable onPress={() => router.push({ pathname: '/clinic/[branchId]', params: { branchId: String(item.branchId) } })} style={({ pressed }) => [styles.card, pressed && { backgroundColor: colors.tint }]} accessibilityRole="button">
            <View style={styles.mark}><Icon name="Плюс" color={item.accentColor} /></View>
            <View style={styles.cardBody}>
              <Text style={font.h2}>{item.name}</Text>
              <Text style={font.small}>{item.tenantName}</Text>
              {!!item.address && <Text style={font.body}>{item.address}</Text>}
            </View>
            <Icon name="Далее" />
          </Pressable>

      )}
    />
  );
}

const styles = StyleSheet.create({
  list: { padding: space.lg, paddingBottom: 55, gap: space.md },
  mark: { padding: space.sm, backgroundColor: colors.tint, borderRadius: radius.md },
  entry: { flexDirection: 'row', justifyContent: 'space-between', minHeight: 50, alignItems: 'center', backgroundColor: colors.mint, borderRadius: radius.md, paddingHorizontal: space.lg },
  card: {
    alignItems: 'center', paddingHorizontal: space.md,
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  cardBody: { padding: space.lg, gap: space.xs, flex: 1 },
});
