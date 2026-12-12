/**
 * Базовые токены дизайна. Владелец дизайн-системы — Codex (интерфейсы);
 * меняйте значения здесь, а не цвета в экранах.
 */
export const colors = {
  bg: '#F1F6F7',
  ink: '#0B3945',
  mint: '#BCF5DF',
  tint: '#DDF4EE',
  surface: '#FFFFFF',
  text: '#102E39',
  textMuted: '#4C6470',
  border: '#D7E4E7',
  primary: '#006D68',
  primaryText: '#FFFFFF',
  success: '#106B50',
  warning: '#92480B',
  danger: '#C4320A',
  live: '#106B50',
  local: '#7A4CC2',
  mock: '#92480B',
};

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 };
export const radius = { sm: 8, md: 12, lg: 20, pill: 999 };
export const font = {
  title: { fontSize: 26, fontWeight: '700' as const, color: colors.text },
  h2: { fontSize: 18, fontWeight: '600' as const, color: colors.text },
  body: { fontSize: 16, color: colors.text },
  small: { fontSize: 14, color: colors.textMuted },
};
