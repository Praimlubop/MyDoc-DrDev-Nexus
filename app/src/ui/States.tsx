import { Button } from './Controls';
/** Общие состояния экрана: загрузка (скелетон), ошибка, пусто. Единый вид: круглая монограмма-знак, текст по центру, действие. */
import { StyleSheet, Text, View } from 'react-native';
import { Icon } from './Identity';
import { SkeletonList } from './Skeleton';
import { space, makeStyles, useTheme } from './theme';
import { useI18n } from '../i18n';

export function Loading() {
  const styles = useStyles();
  return (
    <View style={styles.loading}>
      <SkeletonList rows={3} />
    </View>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { font, colors } = useTheme();
  const { t, errorText } = useI18n();
  const styles = useStyles();
  const message = errorText(error, t('common.loadFailed'));
  return (
    <View style={styles.center}>
      <View style={[styles.mark, { backgroundColor: colors.warningSurface }]}>
        <Text accessibilityElementsHidden importantForAccessibility="no" style={{ color: colors.warning, fontSize: 24, fontWeight: '700' }}>!</Text>
      </View>
      <Text accessibilityRole="alert" style={[font.body, styles.text]}>{message}</Text>
      {onRetry ? (
        <Button label={t('common.retry')} onPress={onRetry} />
      ) : null}
    </View>
  );
}

export function Empty({ text }: { text: string }) {
  const { font } = useTheme();
  const styles = useStyles();
  return (
    <View style={styles.center}>
      <View style={styles.mark}><Icon name="Плюс" /></View>
      <Text style={[font.body, styles.text]}>{text}</Text>
    </View>
  );
}

const useStyles = makeStyles(({ colors }) => StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl, gap: space.md },
  loading: { flex: 1, padding: space.lg, paddingTop: space.xl, justifyContent: 'flex-start' },
  mark: { width: 56, height: 56, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.tint },
  text: { textAlign: 'center', color: colors.textMuted, maxWidth: 320 },
}));
