import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, font, radius, space } from './theme';

type Action = {
  label: string;
  onPress: () => void;
  destructive?: boolean;
  disabled?: boolean;
  busy?: boolean;
};

export function Button({ label, onPress, disabled, busy, destructive }: Action) {
  const blocked = !!(disabled || busy);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: blocked, busy }}
      disabled={blocked}
      onPress={onPress}
      style={({ pressed }) => [styles.button, destructive && { backgroundColor: colors.danger }, blocked && styles.blocked, pressed && styles.pressed]}
    >
      {busy && <ActivityIndicator color={colors.primaryText} />}
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

export function Card({ children }: { children: ReactNode }) {
  return <View style={styles.card}>{children}</View>;
}

export function Field({ label, error, style, ...props }: TextInputProps & { label: string; error?: string }) {
  return (
    <View style={styles.field}>
      <Text style={font.body}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        accessibilityHint={error}
        placeholderTextColor={colors.textMuted}
        {...props}
        style={[styles.input, style, error ? styles.invalid : null]}
      />
      {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    </View>
  );
}

export function ChoiceChip({ label, selected, onPress }: Pick<Action, 'label' | 'onPress'> & { selected: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => [styles.chip, selected && styles.selected, pressed && styles.pressed]}
    >
      <Text style={[font.body, selected && styles.buttonText]}>{label}</Text>
    </Pressable>
  );
}

export function BottomBar({ children }: { children: ReactNode }) {
  const { bottom } = useSafeAreaInsets();
  return <View style={[styles.bar, { paddingBottom: Math.max(bottom, space.sm) }]}>{children}</View>;
}

const styles = StyleSheet.create({
  button: {
    minHeight: 52, minWidth: 44, borderRadius: radius.lg, backgroundColor: colors.primary,
    paddingVertical: space.md, paddingHorizontal: space.lg, flexDirection: 'row',
    alignItems: 'center', justifyContent: 'center', gap: space.sm,
  },
  buttonText: { ...font.body, color: colors.primaryText, fontWeight: '600', flexShrink: 1, textAlign: 'center' },
  blocked: { backgroundColor: colors.textMuted },
  pressed: { opacity: 0.76 },
  card: { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, padding: space.lg, gap: space.sm, borderRadius: radius.lg },
  field: { gap: space.sm },
  input: {
    ...font.body, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.textMuted,
    padding: space.md, minHeight: 48, borderRadius: radius.md,
  },
  invalid: { borderColor: colors.danger },
  error: { ...font.small, color: colors.danger },
  chip: {
    backgroundColor: colors.surface, paddingHorizontal: space.md, borderColor: colors.border, borderWidth: 1, paddingVertical: space.sm,
    minHeight: 46, minWidth: 46, borderRadius: radius.md, justifyContent: 'center', alignItems: 'center',
  },
  selected: { backgroundColor: colors.primary, borderColor: colors.primary },
  bar: {
    padding: space.sm, gap: space.md, backgroundColor: colors.surface,
    borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border,
  },
});
