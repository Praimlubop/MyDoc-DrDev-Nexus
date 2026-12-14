/**
 * Метки данных (решения пользователя 12.12 и 14.12):
 * - live «Данные MyDoc» — сведения, фактически полученные через API MyDoc (по умолчанию не показываем);
 * - local «Создано в приложении» — работающая функция приложения, данные в шлюзе, в MyDoc не передаются (метода в API нет);
 * - mock «Имитация» — имитация внешней системы (WhatsApp, оплата);
 * - TestCardBadge «Тестовая карта MyDoc» — существующая карточка с тестового стенда заказчика (не пациент производственной системы);
 * - SyntheticBadge «Синтетический сценарий» — искусственно подготовленный пример работы Nexus.
 */
import { StyleSheet, Text, View } from 'react-native';
import type { DataSource } from '../../../contracts/api';
import { useI18n } from '../i18n';
import { radius, space, makeStyles, useTheme } from './theme';

export function SourceBadge({ source, hideLive = true }: { source: DataSource; hideLive?: boolean }) {
  const { colors } = useTheme();
  const { t } = useI18n();
  const styles = useStyles();
  if (source === 'live' && hideLive) return null;
  return (
    <View style={[styles.badge, { borderColor: colors[source] }]} accessibilityLabel={t(`source.${source}Hint`)}>
      <Text style={[styles.text, { color: colors[source] }]}>{t(`source.${source}`)}</Text>
    </View>
  );
}

/** Существующая карточка тестового стенда MyDoc: данные настоящие для стенда, но это не пациент производственной системы. */
export function TestCardBadge() {
  const { colors } = useTheme();
  const { t } = useI18n();
  const styles = useStyles();
  return (
    <View style={[styles.badge, { borderColor: colors.live }]} accessibilityLabel={t('source.testCardHint')}>
      <Text style={[styles.text, { color: colors.live }]}>{t('source.testCard')}</Text>
    </View>
  );
}

/** Синтетический демонстрационный сценарий Nexus. Не путать с local: local — настоящая функция приложения. */
export function SyntheticBadge() {
  const { colors } = useTheme();
  const { t } = useI18n();
  const styles = useStyles();
  return (
    <View style={[styles.badge, { borderColor: colors.mock }]} accessibilityLabel={t('source.syntheticHint')}>
      <Text style={[styles.text, { color: colors.mock }]}>{t('source.synthetic')}</Text>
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
