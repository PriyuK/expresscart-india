import { useColorScheme } from 'react-native';
import { useCartStore } from '../../store/useCartStore';
import { DARK, LIGHT, Palette, ThemeMode } from '../../theme/ec';

/** The current palette, and the shopper's light / dark / automatic choice. */
export function useTheme(): {
  c: Palette;
  dark: boolean;
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
} {
  const dark = useCartStore((s) => s.isDarkMode);
  const mode = useCartStore((s) => s.themeMode ?? 'system');
  const setThemeMode = useCartStore((s) => s.setThemeMode);
  const scheme = useColorScheme();
  return {
    c: dark ? DARK : LIGHT,
    dark,
    mode,
    setMode: (m) => setThemeMode(m, scheme === 'dark'),
  };
}
