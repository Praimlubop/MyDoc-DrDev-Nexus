import { selectionAsync } from 'expo-haptics';
import { useWindowDimensions, AccessibilityInfo, Pressable, StyleSheet, Text, View } from 'react-native';
import { useEffect, useState, type ReactNode } from 'react';
import { space, makeStyles, useTheme } from './theme';

export function useReducedMotion() {
  const [reduced, setReduced] = useState(true);
  useEffect(() => {
    let current = true;
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', value => {
      current = false;
      setReduced(value);
    });
    void AccessibilityInfo.isReduceMotionEnabled().then(v => { if (current) setReduced(v); }).catch(() => {});
    return () => { current = false; sub.remove(); };
  }, []);
  return reduced;
}

export const tabs = ['Главная', 'Записи', 'Маршрут', 'Медкарта', 'Профиль'] as const;
export type IconName = typeof tabs[number] | 'Плюс' | 'Далее';
export function Icon({ name, color: supplied }: { name: IconName; color?: string }) {
  const { colors } = useTheme();
  const color = supplied ?? colors.primary;
  const line = (x: number, y: number, width: number, angle = 0) =>
    <View style={{ position: 'absolute', left: x, top: y, width, height: 2, borderRadius: 2,
      transform: [{ rotate: angle + 'deg' }], backgroundColor: color }} />;
  const box = (left: number, top: number, width: number, height: number, borderRadius: number) =>
    <View style={{ position: 'absolute', left, top, width, height, borderRadius, borderWidth: 2, borderColor: color }} />;
  return <View accessible={false} importantForAccessibility="no-hide-descendants" style={{ width: 24, height: 24 }}>
    {name === 'Главная' ? <>{line(0,6,14,-40)}{line(10,6,14,40)}{line(-2,15,12,90)}{line(14,15,12,90)}{line(3,20,18)}{line(9,17,6,90)}</> :
      name === 'Записи' ? <>{box(2,4,20,18,4)}{line(4,3,6,90)}{line(14,3,6,90)}{line(3,9,18)}{line(7,14,4)}</> :
      name === 'Маршрут' ? <>{box(1,15,7,7,4)}{box(16,2,7,7,4)}{line(5,11,14,-44)}</> :
      name === 'Медкарта' ? <>{box(3,2,18,20,4)}{line(8,11,8)}{line(8,11,8,90)}</> :
      name === 'Профиль' ? <>{box(7,1,10,10,5)}{box(3,13,18,9,5)}</> :
      name === 'Далее' ? <>{line(7,8,10,45)}{line(7,14,10,-45)}</> :
      <>{line(3,11,18)}{line(3,11,18,90)}</>}
  </View>;
}

export function Hero({ children }: { children: ReactNode }) {
  const { colors, font } = useTheme();
  const styles = useStyles();
  return <View style={styles.hero}>
    {[0,1,2].map(i => <View pointerEvents="none" key={i} style={[styles.orbit, { right: -96 + i * 13 }]} />)}
    <View style={styles.brand}>
      <View style={styles.logo}><Icon name="Плюс" color={colors.ink} /></View>
      <Text style={{ ...font.body, color: colors.mint, fontWeight: '700', flexShrink: 1 }}>MyDoc Care</Text>
    </View>
    {children}
  </View>;
}

export function TabBar({ active, select }: { active: string; select: (tab: string) => void }) {
  const { colors } = useTheme();
  const styles = useStyles();
  const reduced = useReducedMotion();
  const {width,fontScale} = useWindowDimensions();
  const iconOnly = width / fontScale < 344;
  return <View style={{ flexDirection: 'row' }}>
    {tabs.map(t => {
      const selected = t === active;
      const color = selected ? colors.primary : colors.textMuted;
      return <Pressable key={t} accessibilityRole="tab" accessibilityLabel={t} accessibilityState={{ selected }}
        onPress={() => { if (!reduced && !selected) void selectionAsync().catch(() => {}); select(t); }} style={({ pressed }) => [styles.tab, pressed && { opacity: 0.65 }]}>
        <View style={[styles.icon, selected && { backgroundColor: colors.tint }]}><Icon name={t} color={color} /></View>
        {!iconOnly && <Text style={{ color, fontSize: 12, textAlign: 'center', fontWeight: selected ? '700' : '500' }}>{t === 'Записи' ? 'Запись' : t}</Text>}
      </Pressable>;
    })}
  </View>;
}

const useStyles = makeStyles(({ colors }) => StyleSheet.create({
  hero: { padding: 20, gap: space.md, backgroundColor: colors.ink, borderRadius: 24, overflow: 'hidden' },
  orbit: { position: 'absolute', top: -50, width: 169, height: 226, borderRadius: 100, borderWidth: 2,
    borderColor: colors.ornament, transform: [{ rotate: '33deg' }] },
  brand: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  logo: { backgroundColor: colors.mint, borderRadius: 9, padding: 2 },
  tab: { flex: 1, minHeight: 54, justifyContent: 'center', alignItems: 'center', gap: 3 },
  icon: { paddingHorizontal: 12, paddingVertical: 4, borderRadius: 20 },
}));
