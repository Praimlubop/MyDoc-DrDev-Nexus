/**
 * Базовые токены дизайна. Владелец дизайн-системы — Codex (интерфейсы);
 * меняйте значения здесь, а не цвета в экранах.
 */
export const colors = {
  bg: '#F6F7FB',
  surface: '#FFFFFF',
  text: '#101828',
  textMuted: '#5B6475',
  border: '#E4E7EE',
  primary: '#2457D6',
  primaryText: '#FFFFFF',
  success: '#12805C',
  warning: '#B25E09',
  danger: '#C4320A',
  live: '#12805C',
  local: '#7A4CC2',
  mock: '#B25E09',
};

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 };
export const radius = { sm: 8, md: 12, lg: 16, pill: 999 };
export const font = {
  title: { fontSize: 24, fontWeight: '700' as const, color: colors.text },
  h2: { fontSize: 18, fontWeight: '600' as const, color: colors.text },
  body: { fontSize: 16, color: colors.text },
  small: { fontSize: 13, color: colors.textMuted },
};
