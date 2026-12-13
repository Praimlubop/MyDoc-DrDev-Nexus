/**
 * Метки данных (правило проекта №4, решение пользователя 12.12):
 * - live «MyDoc» — данные из МИС MyDoc (по умолчанию не показываем);
 * - local «В приложении» — работающая функция приложения, данные в шлюзе, в MyDoc не передаются (метода в API нет);
 * - mock «Имитация» — имитация внешней системы (WhatsApp, оплата);
 * - DemoBadge «Демо-данные» — только демонстрационный режим и синтетические аккаунты.
 */
import { StyleSheet, Text, View } from 'react-native';
import type { DataSource } from '../../../contracts/api';
import { radius, space, makeStyles, useTheme } from './theme';

const LABEL: Record<DataSource, string> = { live: 'MyDoc', local: 'В приложении', mock: 'Имитация' };

export function SourceBadge({ source, hideLive = true }: { source: DataSource; hideLive?: boolean }) {
  const { colors } = useTheme();
  const styles = useStyles();
  if (source === 'live' && hideLive) return null;
  return (
    <View style={[styles.badge, { borderColor: colors[source] }]} accessibilityLabel={`Источник: ${LABEL[source]}`}>
      <Text style={[styles.text, { color: colors[source] }]}>{LABEL[source]}</Text>
    </View>
  );
}

/** Демонстрационный режим и синтетические аккаунты. Не путать с local: local — настоящая функция приложения. */
export function DemoBadge() {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <View style={[styles.badge, { borderColor: colors.mock }]} accessibilityLabel="Демо-данные: синтетические, не реальные пациенты">
      <Text style={[styles.text, { color: colors.mock }]}>Демо-данные</Text>
    </View>
  );
}

const useStyles = makeStyles(() => StyleSheet.create({
  badge: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: space.sm,
    paddingVertical: 2,
  },
  text: { fontSize: 12, fontWeight: '600' },
}));
