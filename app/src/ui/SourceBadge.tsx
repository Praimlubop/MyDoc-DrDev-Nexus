/**
 * Метки данных (правило проекта №4, решение пользователя 12.12):
 * - live «MyDoc» — данные из МИС MyDoc (по умолчанию не показываем);
 * - local «В приложении» — работающая функция приложения, данные в шлюзе, в MyDoc не передаются (метода в API нет);
 * - mock «Имитация» — имитация внешней системы (WhatsApp, оплата);
 * - DemoBadge «Демо-данные» — только демонстрационный режим и синтетические аккаунты.
 */
import { StyleSheet, Text, View } from 'react-native';
import type { DataSource } from '../../../contracts/api';
import { colors, radius, space } from './theme';

const LABEL: Record<DataSource, string> = { live: 'MyDoc', local: 'В приложении', mock: 'Имитация' };
const COLOR: Record<DataSource, string> = { live: colors.live, local: colors.local, mock: colors.mock };

export function SourceBadge({ source, hideLive = true }: { source: DataSource; hideLive?: boolean }) {
  if (source === 'live' && hideLive) return null;
  return (
    <View style={[styles.badge, { borderColor: COLOR[source] }]} accessibilityLabel={`Источник: ${LABEL[source]}`}>
      <Text style={[styles.text, { color: COLOR[source] }]}>{LABEL[source]}</Text>
    </View>
  );
}

/** Демонстрационный режим и синтетические аккаунты. Не путать с local: local — настоящая функция приложения. */
export function DemoBadge() {
  return (
    <View style={[styles.badge, { borderColor: colors.mock }]} accessibilityLabel="Демо-данные: синтетические, не реальные пациенты">
      <Text style={[styles.text, { color: colors.mock }]}>Демо-данные</Text>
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
