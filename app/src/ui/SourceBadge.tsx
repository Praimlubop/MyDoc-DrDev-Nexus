/**
 * Метка происхождения данных. Обязательна везде, где source ≠ live (правило проекта №4).
 * live — данные из МИС MyDoc; local — локальная реализация (метода в API нет); mock — имитация внешней интеграции.
 */
import { StyleSheet, Text, View } from 'react-native';
import type { DataSource } from '../../../contracts/api';
import { colors, radius, space } from './theme';

const LABEL: Record<DataSource, string> = { live: 'MyDoc', local: 'Демо-данные', mock: 'Имитация' };
const COLOR: Record<DataSource, string> = { live: colors.live, local: colors.local, mock: colors.mock };

export function SourceBadge({ source, hideLive = true }: { source: DataSource; hideLive?: boolean }) {
  if (source === 'live' && hideLive) return null;
  return (
    <View style={[styles.badge, { borderColor: COLOR[source] }]} accessibilityLabel={`Источник: ${LABEL[source]}`}>
      <Text style={[styles.text, { color: COLOR[source] }]}>{LABEL[source]}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: space.sm,
    paddingVertical: 2,
  },
  text: { fontSize: 12, fontWeight: '600' },
});
