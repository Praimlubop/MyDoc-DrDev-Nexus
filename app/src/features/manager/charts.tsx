/** Графики кабинета руководителя на чистом RN (react-native-svg в зависимостях нет): столбцы из View, подписи для скринридера на контейнере. */
import { StyleSheet, Text, View } from 'react-native';
import { useI18n } from '../../i18n';
import { makeStyles, radius, space, useTheme } from '../../ui/theme';

/** Две серии одним рядом столбцов: светлая (всего) и тёмная (часть) поверх неё. */
export function TrendBars({ labels, total, part, a11y }: { labels: string[]; total: number[]; part: number[]; a11y: string }) {
  const { colors, font } = useTheme();
  const styles = useStyles();
  const max = Math.max(1, ...total);
  return (
    <View accessible accessibilityLabel={a11y} accessibilityRole="image" style={{ gap: space.xs }}>
      <View style={styles.bars} importantForAccessibility="no-hide-descendants">
        {total.map((v, i) => (
          <View key={labels[i] ?? i} style={styles.col}>
            <View style={{ height: `${Math.max(3, Math.round((100 * v) / max))}%`, backgroundColor: colors.tint, borderRadius: radius.sm / 2, justifyContent: 'flex-end', overflow: 'hidden' }}>
              <View style={{ height: `${v > 0 ? Math.round((100 * (part[i] ?? 0)) / v) : 0}%`, backgroundColor: colors.primary }} />
            </View>
          </View>
        ))}
      </View>
      <View style={styles.axis}>
        <Text style={font.small}>{labels[0]}</Text>
        <Text style={font.small}>{labels[labels.length - 1]}</Text>
      </View>
    </View>
  );
}

/** Столбцы с подписью снизу и числом сверху: свободные окна по дням. */
export function ColumnChart({ items, tone = 'primary' }: { items: Array<{ label: string; value: number; a11y: string }>; tone?: 'primary' | 'success' }) {
  const { colors, font } = useTheme();
  const styles = useStyles();
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <View style={styles.colChart}>
      {items.map((it) => (
        <View key={it.label} style={styles.colItem} accessible accessibilityLabel={it.a11y}>
          <Text style={[font.small, { fontVariant: ['tabular-nums'], color: colors.text }]}>{it.value}</Text>
          <View style={styles.colTrack}>
            <View style={{ height: `${Math.max(it.value > 0 ? 4 : 0, Math.round((100 * it.value) / max))}%`, backgroundColor: tone === 'success' ? colors.success : colors.primary, borderRadius: radius.sm / 2 }} />
          </View>
          <Text style={font.small}>{it.label}</Text>
        </View>
      ))}
    </View>
  );
}

/** Изменение к предыдущему периоду с понятной базой. Знак и стрелка, не только цвет. */
export function Delta({ cur, prev, days, goodWhenUp = true }: { cur: number; prev: number; days: number; goodWhenUp?: boolean }) {
  const { colors } = useTheme();
  const { t } = useI18n();
  if (prev <= 0) return null;
  const pct = Math.round((100 * (cur - prev)) / prev);
  if (pct === 0) return <Text style={{ fontSize: 12, color: colors.textMuted }}>{t('mgr.delta.flat', { days })}</Text>;
  const good = (pct > 0) === goodWhenUp;
  return <Text style={{ fontSize: 12, color: good ? colors.success : colors.warning, fontWeight: '600' }}>{t(pct > 0 ? 'mgr.delta.up' : 'mgr.delta.down', { pct: Math.abs(pct), days })}</Text>;
}

const useStyles = makeStyles(() => StyleSheet.create({
  bars: { flexDirection: 'row', alignItems: 'flex-end', gap: 2, height: 96 },
  col: { flex: 1, height: '100%', justifyContent: 'flex-end' },
  axis: { flexDirection: 'row', justifyContent: 'space-between' },
  colChart: { flexDirection: 'row', gap: space.xs, alignItems: 'flex-end' },
  colItem: { flex: 1, alignItems: 'center', gap: 2 },
  colTrack: { height: 72, width: '70%', justifyContent: 'flex-end' },
}));
