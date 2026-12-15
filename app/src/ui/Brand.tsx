/**
 * Фирменные формы MyDoc Care без фотографий: тёмная «пластина» с концентрическими дугами (след маршрута Nexus),
 * монограмма-знак и круглая монограмма-инициалы для людей и клиник. Всё рисуется View, ресурсов не требует.
 */
import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Icon } from './Identity';
import { alpha, radius, space, useTheme } from './theme';

/** Две заглавные буквы: «Иванова Мария Петровна» → «ИМ», «Клиника» → «К». Для пустой строки — «·». */
export function initials(name: string) {
  const parts = name.replace(/[^\p{L}\s-]/gu, ' ').split(/[\s-]+/).filter(Boolean);
  if (!parts.length) return '·';
  return (parts[0][0] + (parts.length > 1 ? parts[1][0] : '')).toUpperCase();
}

/** Монограмма человека или клиники вместо фотографии. Цвет — акцент клиники или тема. */
export function Monogram({ name, size = 48, accent }: { name: string; size?: number; accent?: string }) {
  const { colors } = useTheme();
  const base = accent && /^#[0-9a-f]{6}$/i.test(accent) ? accent : colors.primary;
  return (
    <View accessible={false} importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, borderRadius: size * 0.34, backgroundColor: alpha(base, 0.12), borderWidth: 1, borderColor: alpha(base, 0.22), alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ fontSize: size * 0.36, fontWeight: '700', letterSpacing: -0.3, color: colors.ink }}>{initials(name)}</Text>
    </View>
  );
}

/** Знак бренда: мятная плитка с плюсом. */
export function BrandMark({ size = 32 }: { size?: number }) {
  const { colors } = useTheme();
  return (
    <View accessible={false} style={{ width: size, height: size, borderRadius: size * 0.32, backgroundColor: colors.mint, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name="Плюс" color={colors.ink} />
    </View>
  );
}

/** Тёмная пластина-шапка: дуги маршрута справа, свечение, контент поверх. */
export function BrandPlate({ children, padded = true }: { children: ReactNode; padded?: boolean }) {
  const { colors, elevation } = useTheme();
  return (
    <View style={[styles.plate, { backgroundColor: colors.journey, boxShadow: elevation.floating, padding: padded ? space.xl : 0 }]}>
      <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants" style={StyleSheet.absoluteFill}>
        <View style={[styles.glow, { backgroundColor: alpha(colors.journeyAccent, 0.16) }]} />
        {[0, 1, 2, 3].map(i => (
          <View key={i} style={[styles.arc, { width: 190 + i * 54, height: 190 + i * 54, borderRadius: 140 + i * 27, right: -80 - i * 27, top: -70 - i * 27,
            borderColor: alpha(colors.journeyAccent, 0.28 - i * 0.055) }]} />
        ))}
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  plate: { borderRadius: radius.xl, overflow: 'hidden', gap: space.sm },
  glow: { position: 'absolute', width: 220, height: 220, borderRadius: 110, right: -50, top: -60 },
  arc: { position: 'absolute', borderWidth: 1 },
});
