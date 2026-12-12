import { Button } from './Controls';
/** Общие состояния экрана: загрузка, ошибка, пусто. */
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { ApiError } from '../api/client';
import { colors, font, space } from './theme';

export function Loading() {
  return (
    <View style={styles.center}>
      <ActivityIndicator accessibilityLabel="Загрузка" color={colors.primary} />
    </View>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const message = error instanceof ApiError ? error.message : 'Не удалось загрузить данные.';
  return (
    <View style={styles.center}>
      <Text accessibilityRole="alert" style={[font.body, styles.text]}>{message}</Text>
      {onRetry ? (
        <Button label="Повторить" onPress={onRetry} />
      ) : null}
    </View>
  );
}

export function Empty({ text }: { text: string }) {
  return (
    <View style={styles.center}>
      <Text style={[font.body, styles.text]}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl, gap: space.md },
  text: { textAlign: 'center', color: colors.textMuted },
});
