import { Pressable, StyleSheet, Text, View } from 'react-native';
import { makeStyles, radius, space } from '../ui/theme';
import { useI18n, type Locale } from './index';

const OPTIONS: Array<{ id: Locale; label: string; a11y: string }> = [
  { id: 'ru', label: 'RU', a11y: 'Русский' },
  { id: 'kk', label: 'ҚАЗ', a11y: 'Қазақ тілі' },
];

/** Переключатель языка интерфейса. Медицинские тексты и названия услуг остаются как в MyDoc. */
export function LanguageSwitch() {
  const { locale, setLocale } = useI18n();
  const styles = useStyles();
  return (
    <View style={styles.row} accessibilityRole="radiogroup" accessibilityLabel="Язык / Тіл">
      {OPTIONS.map((o) => {
        const on = o.id === locale;
        return (
          <Pressable key={o.id} onPress={() => setLocale(o.id)} accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={o.a11y} hitSlop={6} style={[styles.item, on && styles.on]}>
            <Text style={[styles.text, on && styles.textOn]}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const useStyles = makeStyles(({ colors }) =>
  StyleSheet.create({
    row: { flexDirection: 'row', borderRadius: radius.pill, backgroundColor: colors.tint, padding: 2 },
    item: { paddingHorizontal: space.sm, paddingVertical: 4, borderRadius: radius.pill, minWidth: 36, alignItems: 'center' },
    on: { backgroundColor: colors.primary },
    text: { fontSize: 12, fontWeight: '700', color: colors.textMuted },
    textOn: { color: colors.primaryText },
  }),
);
