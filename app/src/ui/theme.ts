import { createContext, useContext, useMemo } from 'react';
import { Platform, StyleSheet } from 'react-native';

const serif = Platform.select({ ios: 'Georgia', android: 'serif', default: 'Georgia, serif' });

/** Сетка 4/8: все отступы кратны 4. */
export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, huge: 48 };
/** Радиусы: sm — метки, md — поля и кнопки-плитки, lg — карточки, xl — крупные поверхности и герои. */
export const radius = { sm: 8, md: 12, lg: 20, xl: 28, pill: 999 };
/** Движение: пружины для жестов и нажатий, длительности для появления. При «Уменьшении движения» не используются. */
export const motion = {
  spring: { damping: 18, stiffness: 220, mass: 0.7 },
  press: { damping: 22, stiffness: 420, mass: 0.5 },
  fast: 120, base: 190, slow: 320, pressScale: 0.97,
};

/** «#RRGGBB» → rgba(): полупрозрачные поверхности и тени из цвета темы. */
export function alpha(hex: string, a: number) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}
const shared = {
  segment: '#E7E7EC', glassStroke: 'rgba(255, 255, 255, 0.78)',
  surface: '#FFFFFF', primaryText: '#FFFFFF', success: '#106B50', warning: '#88410B',
  warningSurface: '#FFF0D6', danger: '#B52D24', live: '#106B50', local: '#704090', mock: '#88410B',
};
const rose = {
  ...shared, primary: '#883953', bg: '#FAF5F3', text: '#2C2027', textMuted: '#635359',
  border: '#E1D2D4', tint: '#F0DCE2', ink: '#56213F', mint: '#FFD7E8', ornament: '#97516F', sunken: '#F5ECEA',
  journey: '#502638', onJourney: '#FFF8F5', journeyAccent: '#F3BAC8', journeyTrack: '#815A6A',
};
export type Palette = typeof rose;
export function defineTheme(id: string, name: string, description: string, colors: Palette) {
  // Шкала в духе системной типографики Apple: крупные заголовки с отрицательным трекингом, читаемый текст с межстрочным 1.4.
  const font = {
    large: { fontSize: 34, letterSpacing: -0.9, fontWeight: '700' as const, color: colors.text },
    title: { fontSize: 27, letterSpacing: -0.55, fontWeight: '700' as const, color: colors.text },
    h2: { fontSize: 19, letterSpacing: -0.3, fontWeight: '600' as const, color: colors.text },
    body: { fontSize: 16, lineHeight: 23, letterSpacing: -0.1, color: colors.text },
    small: { fontSize: 14, lineHeight: 20, color: colors.textMuted },
  };
  /** Расширенная шкала для новых экранов: свой межстрочный у каждого стиля. Serif — только editorial-заголовки. */
  const type = {
    display: { fontSize: 38, lineHeight: 42, letterSpacing: -1, fontFamily: serif, color: colors.text },
    headline: { fontSize: 22, lineHeight: 28, letterSpacing: -0.4, fontWeight: '700' as const, color: colors.text },
    callout: { fontSize: 17, lineHeight: 23, letterSpacing: -0.2, fontWeight: '600' as const, color: colors.text },
    body: { fontSize: 16, lineHeight: 23, letterSpacing: -0.1, color: colors.text },
    footnote: { fontSize: 13, lineHeight: 18, color: colors.textMuted },
    overline: { fontSize: 12, lineHeight: 16, letterSpacing: 0.9, fontWeight: '700' as const, textTransform: 'uppercase' as const, color: colors.textMuted },
    numeric: { fontVariant: ['tabular-nums' as const], letterSpacing: -0.3 },
  };
  // Глубина: слои теней разного радиуса и непрозрачности из цвета чернил темы, а не серая «тень по умолчанию».
  const elevation = {
    flat: `0 0 0 ${StyleSheet.hairlineWidth}px ${alpha(colors.ink, 0.1)}`,
    raised: `0 1px 2px ${alpha(colors.ink, 0.06)}, 0 6px 18px ${alpha(colors.ink, 0.07)}`,
    floating: `0 2px 4px ${alpha(colors.ink, 0.07)}, 0 14px 36px ${alpha(colors.ink, 0.16)}`,
  };
  return { id, name, description, colors, font, type, elevation, motion, space, radius };
}
export type Theme = ReturnType<typeof defineTheme>;
export const themes = [
  defineTheme('rose', 'Rose Care', 'Пудровый фон и ягодные акценты', rose),
  defineTheme('teal', 'Medical Teal', 'Глубокий бирюзовый и свежая мята', {
    ...shared, primary: '#155B50', bg: '#EEF5F2', ink: '#143F39', mint: '#BCF5DF', sunken: '#E4EFEA',
    text: '#192E2A', textMuted: '#496057', border: '#C5D9D1', tint: '#D8EBE2', ornament: '#20616A',
    journey: '#143F39', onJourney: '#FFFFFF', journeyAccent: '#BCF5DF', journeyTrack: '#37636B',
  }),
];
export function resolveTheme(id?: string | null) {
  return themes.find(t => t.id === id) ?? themes[0];
}

export const ThemeContext = createContext<Theme>(themes[0]);
export function useTheme() { return useContext(ThemeContext); }
export function makeStyles<T>(factory: (theme: Theme) => T) {
  return function useStyles() {
    const theme = useTheme();
    return useMemo(() => factory(theme), [theme]);
  };
}
