// Visual themes for the Kairos desktop. Pure data; CSS variables per theme live in desktop.module.css.
export const THEMES = [
  { id: 'holo', label: 'HOLO GRID', icon: '◈' },
  { id: 'neon', label: 'NEON COAST', icon: '☀' },
  { id: 'cobra', label: 'COBRA KAI', icon: '🐍' },
] as const;

export type TThemeId = (typeof THEMES)[number]['id'];

export const DEFAULT_THEME: TThemeId = 'holo';

export const isThemeId = (value: unknown): value is TThemeId => THEMES.some((theme) => theme.id === value);

export const nextTheme = (current: TThemeId): TThemeId => {
  const index = THEMES.findIndex((theme) => theme.id === current);
  return THEMES[(index + 1) % THEMES.length]?.id ?? DEFAULT_THEME;
};

export const themeOf = (id: TThemeId) => THEMES.find((theme) => theme.id === id) ?? THEMES[0];
