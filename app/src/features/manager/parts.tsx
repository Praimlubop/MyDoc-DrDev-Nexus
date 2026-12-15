/** Элементы дашборда руководителя: число с источником, столбец, плашка. Графики — простые столбцы на View, без библиотек. */
import { createContext, useContext } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { ClinicIntelMetric } from '../../../../contracts/api';
import { useI18n } from '../../i18n';
import { makeStyles, radius, space, useTheme } from '../../ui/theme';

/** В синтетическом сценарии источник пишется один раз в подвале карточки, а не под каждым числом. */
export const QuietSource = createContext(false);

/**
 * Число в казахстанском формате для RU и KK: «947 000», «4,5», «947 000 ₸».
 * Без Intl: локали kk-KZ нет ни в части браузеров, ни в Hermes — там выходило «KZT 947,000» и «4.5».
 */
export function formatNum(v: number, digits = 1): string {
  const p = 10 ** digits;
  const r = Math.round(Math.abs(v) * p) / p;
  const [int, frac] = r.toFixed(digits).split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
  const tail = frac && /[1-9]/.test(frac) ? ',' + frac.replace(/0+$/, '') : '';
  return (v < 0 && r !== 0 ? '−' : '') + grouped + tail;
}

export function useNum() {
  return { num: (v: number, digits = 1) => formatNum(v, digits), money: (v: number) => formatNum(v, 0) + '\u00a0₸' };
}

/** Откуда число и за какой период: «MyDoc · за период». */
export function SourceCaption({ m }: { m: Pick<ClinicIntelMetric, 'source' | 'scope'> }) {
  const { colors } = useTheme();
  const { t } = useI18n();
  const k = m.source === 'live' ? 'live' : m.source === 'mock' ? 'mock' : 'local';
  const color = colors[k];
  return (
    <Text style={{ fontSize: 12, color: colors.textMuted }} accessibilityLabel={`${t(`mgr.src.${k}`)}, ${t(`mgr.scope.${m.scope}`)}`}>
      <Text style={{ color, fontWeight: '700' }}>{t(`mgr.src.${k}`)}</Text>
      {` · ${t(`mgr.scope.${m.scope}`)}`}
    </Text>
  );
}

export function Section({ title, hint, scope, badge, children }: { title: string; hint?: string; scope?: ClinicIntelMetric['scope']; badge?: string; children: React.ReactNode }) {
  const { font, colors } = useTheme();
  const styles = useStyles();
  const quiet = useContext(QuietSource);
  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <Text style={[font.h2, styles.flex]} accessibilityRole="header">{title}</Text>
        {badge ? <Text style={{ fontSize: 11, fontWeight: '700', color: colors.warning, backgroundColor: colors.warningSurface, borderRadius: radius.pill, paddingHorizontal: space.sm, paddingVertical: 3, overflow: 'hidden' }} numberOfLines={1}>{badge}</Text> : null}
      </View>
      {hint ? <Text style={font.small}>{hint}</Text> : null}
      {children}
      {quiet && scope ? <SourceCaption m={{ source: 'mock', scope }} /> : null}
    </View>
  );
}

/** Строка со столбцом: подпись, число, доля от максимума. */
export function BarRow({ label, m, max, tone = 'primary', suffix, format }: { label: string; m: ClinicIntelMetric; max: number; tone?: 'primary' | 'warning' | 'success' | 'danger'; suffix?: string; format?: (v: number) => string }) {
  const { num } = useNum();
  const quiet = useContext(QuietSource);
  const shown = `${format ? format(m.value) : num(m.value)}${suffix ?? ''}`;
  const { colors, font } = useTheme();
  const styles = useStyles();
  const share = max > 0 ? Math.max(0, Math.min(1, m.value / max)) : 0;
  const color = tone === 'primary' ? colors.primary : colors[tone];
  return (
    <View style={styles.barRow} accessible accessibilityLabel={`${label}: ${shown}`}>
      <View style={styles.barHead}>
        <Text style={[font.body, styles.flex]}>{label}</Text>
        <Text style={[font.h2, { fontVariant: ['tabular-nums'] }]}>{shown}</Text>
      </View>
      <View style={styles.track}>
        <View style={{ width: `${Math.round(share * 100)}%`, backgroundColor: color, height: '100%', borderRadius: radius.pill }} />
      </View>
      {quiet ? null : <SourceCaption m={m} />}
    </View>
  );
}

/** Плитка с одним числом. */
export function Tile({ label, m, tone, format }: { label: string; m: ClinicIntelMetric; tone?: 'warning' | 'success' | 'danger'; format?: (v: number) => string }) {
  const { colors, font } = useTheme();
  const styles = useStyles();
  const { num } = useNum();
  const quiet = useContext(QuietSource);
  const shown = format ? format(m.value) : num(m.value);
  return (
    <View style={styles.tile} accessible accessibilityLabel={`${label}: ${shown}`}>
      <Text style={{ ...font.large, color: tone ? colors[tone] : colors.text, fontVariant: ['tabular-nums'] }}>{shown}</Text>
      <Text style={font.small}>{label}</Text>
      {quiet ? null : <SourceCaption m={m} />}
    </View>
  );
}

const useStyles = makeStyles(({ colors }) => StyleSheet.create({
  flex: { flex: 1 },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.md },
  barRow: { gap: 4 },
  barHead: { flexDirection: 'row', alignItems: 'baseline', gap: space.sm },
  track: { height: 8, borderRadius: radius.pill, backgroundColor: colors.tint, overflow: 'hidden' },
  tile: { flexGrow: 1, flexBasis: 140, gap: 2, backgroundColor: colors.bg, borderRadius: radius.md, padding: space.md, borderWidth: 1, borderColor: colors.border },
}));
