import type { ReactNode } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { Icon, type IconName } from './Identity';
import { Press } from './Press';
import { alpha, makeStyles, radius, space, useTheme } from './theme';
import { useI18n } from '../i18n';

/** Editorial-заголовок: serif крупно, как в журнале; остальной текст приложения — системный. */
export function EditorialTitle({ children, inverse }: { children: ReactNode; inverse?: boolean }) {
  const { colors, type } = useTheme();
  return <Text accessibilityRole="header" style={{ ...type.display, color: inverse ? colors.onJourney : colors.text }}>{children}</Text>;
}
/** Лупа, нарисованная View: отдельной иконки поиска в наборе нет. */
function SearchGlyph({ color }: { color: string }) {
  return <View accessible={false} importantForAccessibility="no-hide-descendants" style={{ width: 22, height: 22 }}>
    <View style={{ position: 'absolute', left: 1, top: 1, width: 14, height: 14, borderRadius: 7, borderWidth: 2, borderColor: color }} />
    <View style={{ position: 'absolute', left: 13, top: 17, width: 8, height: 2, borderRadius: 1, backgroundColor: color, transform: [{ rotate: '45deg' }] }} />
  </View>;
}
export function NexusThreads() {
  const { colors } = useTheme();
  return <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants" style={styles.threads}>
    {[0, 1, 2, 3, 4].map(index => <View key={index} style={[styles.thread,
      { borderColor: colors.journeyAccent, top: 13 + index * 7, transform: [{ rotate: (index - 10) + 'deg' }] }]} />)}
    {[0, 1, 2].map(index => <View key={index} style={[styles.point,
      { borderColor: colors.journeyAccent, right: index * 43 + 14, top: 22 + index * 11 }]} />)}
  </View>;
}
export function SearchEntry({ onPress }: { onPress: () => void }) {
  const { font, colors } = useTheme();
  const { t } = useI18n();
  const styled = useStyles();
  return <Press accessibilityRole="button" onPress={onPress} scale={0.985} style={styled.search}>
    <SearchGlyph color={colors.textMuted} />
    <Text style={[font.body, { flex: 1, color: colors.textMuted }]}>{t('search.field')}</Text>
  </Press>;
}
export function WelcomePhoto() {
  return <Image accessible={false} source={require('../../assets/care/consultation.jpg')} resizeMode="cover" style={styles.photo} />;
}
// Векторные значки вместо стоковых фото: врачи, услуги, клиники (файлы category-*.jpg в assets остаются, не используются).
const glyphs = ['Профиль', 'Медкарта', 'Главная'] as const satisfies readonly IconName[];
export function CareCategories({ onChoose }: { onChoose: (index: number) => void }) {
  const { font, colors } = useTheme();
  const { t } = useI18n();
  const styled = useStyles();
  const labels = [t('patient.doctors'), t('patient.services'), t('patient.clinics')];
  return <View style={styles.categories}>
    {labels.map((label, index) => <Press key={label} accessibilityRole="button" accessibilityLabel={label}
      onPress={() => onChoose(index)} style={styled.category}>
      <View accessible={false} importantForAccessibility="no-hide-descendants" style={[styles.tileGlyph, { backgroundColor: alpha(colors.primary, 0.1) }]}>
        <View style={{ transform: [{ scale: 1.3 }] }}><Icon name={glyphs[index]} color={colors.primary} /></View>
      </View>
      <Text numberOfLines={2} style={[font.small, { color: styled.labelColor.color, fontWeight: '600', paddingHorizontal: space.xs, fontSize: 13, lineHeight: 17, textAlign: 'center' }]}>{label}</Text>
    </Press>)}
  </View>;
}
const styles = StyleSheet.create({
  photo: { width: '100%', height: 152, borderTopLeftRadius: 48, borderTopRightRadius: 12, borderBottomLeftRadius: 12, borderBottomRightRadius: 12 },
  categories: { flexDirection: 'row', gap: space.sm },
  tileGlyph: { width: '100%', height: 64, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  threads: { position: 'absolute', right: 0, top: 0, width: 180, height: 97, overflow: 'hidden', opacity: 0.33 },
  thread: { position: 'absolute', right: -15, width: 155, height: 20, borderTopWidth: 1, borderTopLeftRadius: 45 },
  point: { position: 'absolute', width: 8, height: 8, borderRadius: 4, borderWidth: 1 },
});
const useStyles = makeStyles(({ colors, elevation }) => ({
  search: { flexDirection: 'row' as const, alignItems: 'center' as const, backgroundColor: colors.surface, boxShadow: elevation.raised, borderRadius: radius.pill, paddingHorizontal: space.lg, minHeight: 52, gap: space.md },
  category: { flex: 1, minWidth: 0, gap: space.sm, backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.sm, paddingBottom: space.md, boxShadow: elevation.raised },
  labelColor: { color: colors.text },
}));
