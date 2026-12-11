/** Общие состояния экрана: загрузка, ошибка, пусто. */
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { ApiError } from '../api/client';
import { colors, font, radius, space } from './theme';

export function Loading() {
  return (
    <View style={styles.center}>
      <ActivityIndicator color={colors.primary} />
    </View>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const message = error instanceof ApiError ? error.message : 'Не удалось загрузить данные.';
  return (
    <View style={styles.center}>
      <Text style={[font.body, styles.text]}>{message}</Text>
      {onRetry ? (
        <Pressable style={styles.button} onPress={onRetry} accessibilityRole="button">
          <Text style={styles.buttonText}>Повторить</Text>
        </Pressable>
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
  button: { backgroundColor: colors.primary, borderRadius: radius.md, paddingHorizontal: space.xl, paddingVertical: space.md },
  buttonText: { color: colors.primaryText, fontWeight: '600', fontSize: 16 },
});
