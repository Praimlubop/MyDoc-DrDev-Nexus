import type { ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from './Identity';
import { Press } from './Press';
import { alpha, radius, space, makeStyles, useTheme } from './theme';

type Action = {
  label: string;
  onPress: () => void;
  destructive?: boolean;
  disabled?: boolean;
  busy?: boolean;
};

export function Button({ label, onPress, disabled, busy, destructive }: Action) {
  const { colors } = useTheme();
  const styles = useStyles();
  const blocked = !!(disabled || busy);
  return (
    <Press
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: blocked, busy }}
      disabled={blocked}
      onPress={onPress}
      style={[styles.button, destructive && { backgroundColor: colors.danger }, blocked && styles.blocked]}
    >
      {busy && <ActivityIndicator color={colors.primaryText} />}
      <Text style={styles.buttonText}>{label}</Text>
    </Press>
  );
}

/** Второстепенное действие: тонированный фон и текст цвета темы (на тёмной поверхности — светлый). Поведение как у Button. */
export function QuietButton({ label, onPress, disabled, onDark }: { label: string; onPress: () => void; disabled?: boolean; onDark?: boolean }) {
  const { colors, font } = useTheme();
  return (
    <Press accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress}
      style={{ minHeight: 48, minWidth: 44, borderRadius: 24, paddingVertical: space.sm, paddingHorizontal: space.lg, alignItems: 'center', justifyContent: 'center',
        backgroundColor: onDark ? alpha(colors.onJourney, 0.16) : alpha(colors.primary, 0.1), opacity: disabled ? 0.5 : 1 }}>
      <Text style={{ ...font.body, fontWeight: '600', letterSpacing: -0.2, textAlign: 'center', color: onDark ? colors.onJourney : colors.primary }}>{label}</Text>
    </Press>
  );
}

export function Card({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return <View style={styles.card}>{children}</View>;
}

export function Field({ label, error, style, ...props }: TextInputProps & { label: string; error?: string }) {
  const { colors, font } = useTheme();
  const styles = useStyles();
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
  const { font } = useTheme();
  const styles = useStyles();
  return (
    <Press
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
      scale={0.96}
      style={[styles.chip, selected && styles.selected]}
    >
      <Text style={[font.body, selected && styles.buttonText]}>{label}</Text>
    </Press>
  );
}

export function BottomBar({ children }: { children: ReactNode }) {
  const styles = useStyles();
  const { bottom } = useSafeAreaInsets();
  return <View style={[styles.bar, { paddingBottom: Math.max(bottom, space.sm) }]}>{children}</View>;
}

const useStyles = makeStyles(({ colors, font, elevation }) => StyleSheet.create({
  button: {
    minHeight: 54, minWidth: 44, borderRadius: 27, backgroundColor: colors.primary, boxShadow: elevation.raised,
    paddingVertical: space.md, paddingHorizontal: space.lg, flexDirection: 'row',
    alignItems: 'center', justifyContent: 'center', gap: space.sm,
  },
  buttonText: { ...font.body, color: colors.primaryText, fontWeight: '600', letterSpacing: -0.2, flexShrink: 1, textAlign: 'center' },
  blocked: { backgroundColor: colors.textMuted, boxShadow: 'none' },
  pressed: { opacity: 0.76 },
  card: { boxShadow: elevation.raised, backgroundColor: colors.surface, padding: space.lg, gap: space.sm, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  field: { gap: space.sm },
  input: {
    ...font.body, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.textMuted,
    paddingHorizontal: space.md, paddingVertical: space.md, minHeight: 52, borderRadius: radius.md,
  },
  invalid: { borderColor: colors.danger },
  error: { ...font.small, color: colors.danger },
  chip: {
    backgroundColor: colors.surface, paddingHorizontal: space.md, borderColor: colors.border, borderWidth: 1, paddingVertical: space.sm,
    minHeight: 46, minWidth: 46, borderRadius: 23, boxShadow: elevation.flat, justifyContent: 'center', alignItems: 'center',
  },
  selected: { backgroundColor: colors.primary, borderColor: colors.primary, boxShadow: 'none' },
  bar: {
    padding: space.sm, gap: space.md, backgroundColor: colors.surface,
    borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border,
  },
}));

/** Строка списка-карточка: слева монограмма или иконка, заголовок, подпись, стрелка. Каталог врачей и услуг, поиск. */
export function ListRow({ title, caption, overline, lead, onPress }: { title: string; caption?: string; overline?: string; lead?: ReactNode; onPress: () => void }) {
  const { colors, type, elevation } = useTheme();
  return (
    <Press accessibilityRole="button" accessibilityLabel={[overline, title, caption].filter(Boolean).join(', ')} onPress={onPress}
      style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg, borderRadius: radius.lg, backgroundColor: colors.surface, boxShadow: elevation.raised }}>
      {lead}
      <View style={{ flex: 1, gap: 2 }}>
        {!!overline && <Text numberOfLines={2} style={type.overline}>{overline}</Text>}
        <Text style={type.callout}>{title}</Text>
        {!!caption && <Text style={type.footnote}>{caption}</Text>}
      </View>
      <Icon name="Далее" color={colors.textMuted} />
    </Press>
  );
}
