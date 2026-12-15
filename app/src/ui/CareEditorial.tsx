import type { ReactNode } from 'react';
import { Image, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Icon } from './Identity';
import { makeStyles, space, useTheme } from './theme';
import { useI18n } from '../i18n';

const serif = Platform.select({ ios: 'Georgia', android: 'serif', default: 'Georgia, serif' });
export function EditorialTitle({ children, inverse }: { children: ReactNode; inverse?: boolean }) {
  const { colors } = useTheme();
  return <Text accessibilityRole="header" style={{
    color: inverse ? colors.onJourney : colors.text, fontFamily: serif, fontSize: 32, letterSpacing: -0.8,
  }}>{children}</Text>;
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
  const { font } = useTheme();
  const { t } = useI18n();
  const styled = useStyles();
  return <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styled.search, pressed && styled.pressed]}>
    <Text style={[font.body, { flex: 1 }]}>{t('search.field')}</Text>
    <Icon name="Далее" />
  </Pressable>;
}
export function WelcomePhoto() {
  return <Image accessible={false} source={require('../../assets/care/consultation.jpg')} resizeMode="cover" style={styles.photo} />;
}
const pictures = [
  require('../../assets/care/category-0.jpg'),
  require('../../assets/care/category-1.jpg'),
  require('../../assets/care/category-2.jpg'),
] as const;
export function CareCategories({ onChoose }: { onChoose: (index: number) => void }) {
  const { font } = useTheme();
  const { t } = useI18n();
  const styled = useStyles();
  const labels = [t('patient.doctors'), t('patient.services'), t('patient.clinics')];
  return <View style={styles.categories}>
    {labels.map((label, index) => <Pressable key={label} accessibilityRole="button" accessibilityLabel={label}
      onPress={() => onChoose(index)} style={({ pressed }) => [styled.category, pressed && styled.pressed]}>
      <Image accessible={false} source={pictures[index]} style={styles.tileImage} />
      <Text style={font.small}>{label}</Text>
    </Pressable>)}
  </View>;
}
const styles = StyleSheet.create({
  photo: { width: '100%', height: 152, borderTopLeftRadius: 48, borderTopRightRadius: 12, borderBottomLeftRadius: 12, borderBottomRightRadius: 12 },
  categories: { flexDirection: 'row', gap: space.sm },
  tileImage: { width: '100%', height: 60, borderRadius: 9 },
  threads: { position: 'absolute', right: 0, top: 0, width: 180, height: 97, overflow: 'hidden', opacity: 0.33 },
  thread: { position: 'absolute', right: -15, width: 155, height: 20, borderTopWidth: 1, borderTopLeftRadius: 45 },
  point: { position: 'absolute', width: 8, height: 8, borderRadius: 4, borderWidth: 1 },
});
const useStyles = makeStyles(({ colors }) => StyleSheet.create({
  search: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: space.md, minHeight: 48, gap: space.sm },
  category: { flex: 1, minWidth: 0, gap: space.xs, borderBottomWidth: 1, borderBottomColor: colors.border, paddingBottom: space.sm },
  pressed: { opacity: 0.75 },
}));
