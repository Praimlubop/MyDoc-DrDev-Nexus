import { createContext, useContext, useMemo } from 'react';

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 };
export const radius = { sm: 8, md: 12, lg: 20, pill: 999 };
const shared = {
  segment: '#E7E7EC',
  surface: '#FFFFFF', primaryText: '#FFFFFF', success: '#106B50', warning: '#88410B',
  warningSurface: '#FFF0D6', danger: '#B52D24', live: '#106B50', local: '#704090', mock: '#88410B',
};
const rose = {
  ...shared, primary: '#AF125B', bg: '#FCF6F8', text: '#292434', textMuted: '#695967',
  border: '#EDDDE5', tint: '#FBE4EF', ink: '#56213F', mint: '#FFD7E8', ornament: '#97516F',
  journey: '#F7DBE7', onJourney: '#56213F', journeyAccent: '#A00D52', journeyTrack: '#DAB3C6',
};
export type Palette = typeof rose;
export function defineTheme(id: string, name: string, description: string, colors: Palette) {
  const font = {
    large: { fontSize: 32, letterSpacing: -0.85, fontWeight: '700' as const, color: colors.text },
    title: { fontSize: 26, letterSpacing: -0.5, fontWeight: '700' as const, color: colors.text },
    h2: { fontSize: 18, letterSpacing: -0.25, fontWeight: '600' as const, color: colors.text },
    body: { fontSize: 16, color: colors.text },
    small: { fontSize: 14, color: colors.textMuted },
  };
  return { id, name, description, colors, font, space, radius };
}
export type Theme = ReturnType<typeof defineTheme>;
export const themes = [
  defineTheme('rose', 'Rose Care', 'Пудровый фон и ягодные акценты', rose),
  defineTheme('teal', 'Medical Teal', 'Глубокий бирюзовый и свежая мята', {
    ...shared, primary: '#006D68', bg: '#F1F6F7', ink: '#0B3945', mint: '#BCF5DF',
    text: '#102E39', textMuted: '#4C6470', border: '#D7E4E7', tint: '#DDF4EE', ornament: '#20616A',
    journey: '#0B3945', onJourney: '#FFFFFF', journeyAccent: '#BCF5DF', journeyTrack: '#37636B',
  }),
];
export function resolveTheme(id?: string | null) {
  return themes.find(t => t.id === id) ?? themes[0];
}
// Совместимость до миграции экранов врача владельцем.
export const { colors, font } = themes[0];
export const ThemeContext = createContext<Theme>(themes[0]);
export function useTheme() { return useContext(ThemeContext); }
export function makeStyles<T>(factory: (theme: Theme) => T) {
  return function useStyles() {
    const theme = useTheme();
    return useMemo(() => factory(theme), [theme]);
  };
}
