import { Button } from './Controls';
/** Общие состояния экрана: загрузка, ошибка, пусто. */
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { ApiError } from '../api/client';
import { space, makeStyles, useTheme } from './theme';
import { useI18n } from '../i18n';

export function Loading() {
  const { colors } = useTheme();
  const { t } = useI18n();
  const styles = useStyles();
  return (
    <View style={styles.center}>
      <ActivityIndicator accessibilityLabel={t('common.loading')} color={colors.primary} />
    </View>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { font } = useTheme();
  const { t } = useI18n();
  const styles = useStyles();
  const message = error instanceof ApiError ? error.message : t('common.loadFailed');
  return (
    <View style={styles.center}>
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
      <Text style={[font.body, styles.text]}>{text}</Text>
    </View>
  );
}

const useStyles = makeStyles(({ colors }) => StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl, gap: space.md },
  text: { textAlign: 'center', color: colors.textMuted },
}));
