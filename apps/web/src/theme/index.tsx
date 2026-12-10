import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

export type ThemeMode = 'dark' | 'light' | 'warm' | 'ocean' | 'system';
export type EffectiveTheme = 'dark' | 'light' | 'warm' | 'ocean';
export type AccentColor = 'indigo' | 'blue' | 'emerald' | 'violet' | 'rose' | 'amber';
export type FontScale = 'normal' | 'large';

const THEME_STORAGE_KEY = 'nebulaloom_theme_mode';
const ACCENT_STORAGE_KEY = 'nebulaloom_accent_color';
const FONT_STORAGE_KEY = 'nebulaloom_font_scale';

function loadSaved<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const val = window.localStorage?.getItem(key) as T | null;
    if (val && allowed.includes(val)) return val;
  } catch {
    // ignore storage errors
  }
  return fallback;
}

function detectSystemDark(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return true;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export interface ThemeContextValue {
  themeMode: ThemeMode;
  effectiveTheme: EffectiveTheme;
  accent: AccentColor;
  fontScale: FontScale;
  setThemeMode: (mode: ThemeMode) => void;
  setAccent: (accent: AccentColor) => void;
  setFontScale: (scale: FontScale) => void;
  cycleQuickTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [themeMode, setThemeModeState] = useState<ThemeMode>(() =>
    loadSaved<ThemeMode>(THEME_STORAGE_KEY, ['dark', 'light', 'warm', 'ocean', 'system'], 'dark')
  );
  const [accent, setAccentState] = useState<AccentColor>(() =>
    loadSaved<AccentColor>(
      ACCENT_STORAGE_KEY,
      ['indigo', 'blue', 'emerald', 'violet', 'rose', 'amber'],
      'indigo'
    )
  );
  const [fontScale, setFontScaleState] = useState<FontScale>(() =>
    loadSaved<FontScale>(FONT_STORAGE_KEY, ['normal', 'large'], 'normal')
  );
  const [systemDark, setSystemDark] = useState<boolean>(detectSystemDark);

  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const effectiveTheme: EffectiveTheme =
    themeMode === 'system' ? (systemDark ? 'dark' : 'light') : themeMode;

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', effectiveTheme);
    root.setAttribute('data-accent', accent);
    root.setAttribute('data-font-scale', fontScale);
    root.style.colorScheme = effectiveTheme === 'light' || effectiveTheme === 'warm' ? 'light' : 'dark';
    try {
      window.localStorage?.setItem(THEME_STORAGE_KEY, themeMode);
      window.localStorage?.setItem(ACCENT_STORAGE_KEY, accent);
      window.localStorage?.setItem(FONT_STORAGE_KEY, fontScale);
    } catch {
      // ignore
    }
  }, [themeMode, effectiveTheme, accent, fontScale]);

  const cycleQuickTheme = () => {
    const order: ThemeMode[] = ['dark', 'light', 'warm', 'ocean'];
    const idx = order.indexOf(themeMode === 'system' ? effectiveTheme : themeMode);
    setThemeModeState(order[(idx + 1) % order.length]!);
  };

  return (
    <ThemeContext.Provider
      value={{
        themeMode,
        effectiveTheme,
        accent,
        fontScale,
        setThemeMode: setThemeModeState,
        setAccent: setAccentState,
        setFontScale: setFontScaleState,
        cycleQuickTheme,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside <ThemeProvider>');
  return ctx;
}
