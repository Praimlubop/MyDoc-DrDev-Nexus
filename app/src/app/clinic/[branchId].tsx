/** Услуги филиала с ближайшей датой записи. Дальше — выбор врача и времени (зона Codex). */
import { Stack, useLocalSearchParams } from 'expo-router';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { useServices } from '../../api/public';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { colors, font, radius, space } from '../../ui/theme';

function formatDate(iso: string | null | undefined) {
  if (!iso) return null;
  const [y, m, d] = iso.split('-');
  return `${d}.${m}.${y}`;
}

export default function ClinicServicesScreen() {
  const { branchId, name } = useLocalSearchParams<{ branchId: string; name?: string }>();
  const q = useServices(Number(branchId));
  return (
    <>
      <Stack.Screen options={{ title: name ?? 'Услуги' }} />
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.data.data.services.length === 0 ? (
        <Empty text="Онлайн-запись в этом филиале пока недоступна." />
      ) : (
        <FlatList
          contentContainerStyle={styles.list}
          data={q.data.data.services}
          keyExtractor={(s) => String(s.id)}
          renderItem={({ item }) => (
            <View style={styles.card}>
              <Text style={font.body}>{item.name}</Text>
              <Text style={font.small}>
                {item.priceMin === item.priceMax ? `${item.price.toLocaleString('ru-RU')} ₸` : `от ${item.priceMin.toLocaleString('ru-RU')} ₸`}
                {' · '}
                {item.durationMin} мин
                {item.firstDate ? ` · ближайшая запись ${formatDate(item.firstDate)}` : ''}
              </Text>
            </View>
          )}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  list: { padding: space.lg, gap: space.sm },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.lg,
    gap: space.xs,
  },
});
