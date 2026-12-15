/** Элементы дашборда руководителя: число с источником, столбец, плашка. Графики — простые столбцы на View, без библиотек. */
import { StyleSheet, Text, View } from 'react-native';
import type { ClinicIntelMetric } from '../../../../contracts/api';
import { useI18n } from '../../i18n';
import { makeStyles, radius, space, useTheme } from '../../ui/theme';

/** Откуда число и за какой период: «MyDoc · за период». */
export function SourceCaption({ m }: { m: Pick<ClinicIntelMetric, 'source' | 'scope'> }) {
  const { colors } = useTheme();
  const { t } = useI18n();
  const color = m.source === 'live' ? colors.live : colors.local;
  return (
    <Text style={{ fontSize: 12, color: colors.textMuted }} accessibilityLabel={`${t(`mgr.src.${m.source === 'live' ? 'live' : 'local'}`)}, ${t(`mgr.scope.${m.scope}`)}`}>
      <Text style={{ color, fontWeight: '700' }}>{t(m.source === 'live' ? 'mgr.src.live' : 'mgr.src.local')}</Text>
      {` · ${t(`mgr.scope.${m.scope}`)}`}
    </Text>
  );
}

export function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  const { font } = useTheme();
  const styles = useStyles();
  return (
    <View style={styles.card}>
      <Text style={font.h2} accessibilityRole="header">{title}</Text>
      {hint ? <Text style={font.small}>{hint}</Text> : null}
      {children}
    </View>
  );
}

/** Строка со столбцом: подпись, число, доля от максимума. */
export function BarRow({ label, m, max, tone = 'primary', suffix }: { label: string; m: ClinicIntelMetric; max: number; tone?: 'primary' | 'warning' | 'success' | 'danger'; suffix?: string }) {
  const { colors, font } = useTheme();
  const styles = useStyles();
  const share = max > 0 ? Math.max(0, Math.min(1, m.value / max)) : 0;
  const color = tone === 'primary' ? colors.primary : colors[tone];
  return (
    <View style={styles.barRow} accessible accessibilityLabel={`${label}: ${m.value}${suffix ?? ''}`}>
      <View style={styles.barHead}>
        <Text style={[font.body, styles.flex]}>{label}</Text>
        <Text style={[font.h2, { fontVariant: ['tabular-nums'] }]}>{m.value}{suffix ?? ''}</Text>
      </View>
      <View style={styles.track}>
        <View style={{ width: `${Math.round(share * 100)}%`, backgroundColor: color, height: '100%', borderRadius: radius.pill }} />
      </View>
      <SourceCaption m={m} />
    </View>
  );
}

/** Плитка с одним числом. */
export function Tile({ label, m, tone, format }: { label: string; m: ClinicIntelMetric; tone?: 'warning' | 'success' | 'danger'; format?: (v: number) => string }) {
  const { colors, font } = useTheme();
  const styles = useStyles();
  const shown = format ? format(m.value) : String(m.value);
  return (
    <View style={styles.tile} accessible accessibilityLabel={`${label}: ${shown}`}>
      <Text style={{ ...font.large, color: tone ? colors[tone] : colors.text, fontVariant: ['tabular-nums'] }}>{shown}</Text>
      <Text style={font.small}>{label}</Text>
      <SourceCaption m={m} />
    </View>
  );
}

const useStyles = makeStyles(({ colors }) => StyleSheet.create({
  flex: { flex: 1 },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.md },
  barRow: { gap: 4 },
  barHead: { flexDirection: 'row', alignItems: 'baseline', gap: space.sm },
  track: { height: 8, borderRadius: radius.pill, backgroundColor: colors.tint, overflow: 'hidden' },
  tile: { flexGrow: 1, flexBasis: 140, gap: 2, backgroundColor: colors.bg, borderRadius: radius.md, padding: space.md, borderWidth: 1, borderColor: colors.border },
}));
