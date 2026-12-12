import { useSession } from '../auth/session';
/** Гостевой вход: список клиник без регистрации («пусть заходят все»). */
import { Link } from 'expo-router';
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
        <View style={styles.cardBody}>
          <SourceBadge source={q.data.meta.source} />{patient && <Link href="/patient" style={{ ...font.h2, color: colors.primary, paddingVertical: space.md }}>Мой кабинет →</Link>}
          <Text style={font.title}>Выберите филиал</Text>
          <Text style={font.small}>Услуги, врачи и время доступны без входа.</Text>
        </View>
      }
      renderItem={({ item }) => (
        <Link href={{ pathname: '/clinic/[branchId]', params: { branchId: String(item.branchId), name: item.name } }} asChild>
          <Pressable style={styles.card} accessibilityRole="button">
            <View style={[styles.stripe, { backgroundColor: item.accentColor }]} />
            <View style={styles.cardBody}>
              <Text style={font.h2}>{item.name}</Text>
              <Text style={font.small}>{item.tenantName}</Text>
              {!!item.address && <Text style={font.body}>{item.address}</Text>}
            </View>
          </Pressable>
        </Link>
      )}
    />
  );
}

const styles = StyleSheet.create({
  list: { padding: space.lg, gap: space.md },
  card: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  stripe: { width: 6 },
  cardBody: { padding: space.lg, gap: space.xs, flex: 1 },
});
