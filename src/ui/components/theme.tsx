import { createContext, useContext, useState, type ReactNode } from 'react';

export type Theme = 'light' | 'dark';

const storageKey = 'matato-pi-theme';

const themes: Record<Theme, string> = {
  light:
    '[color-scheme:light] [--canvas:oklch(0.985_0.003_170)] [--panel:oklch(0.97_0.004_170)] [--subtle:oklch(0.94_0.004_170)] [--ink:oklch(0.23_0.008_170)] [--muted:oklch(0.46_0.008_170)] [--accent:oklch(0.506028_0.156627_262.579641)] [--accent-ink:oklch(0.99_0.003_170)] [--secondary:oklch(0.45_0.12_260)] [--danger:oklch(0.48_0.18_25)] [--caution:oklch(0.47_0.1_75)] [--positive:oklch(0.43_0.09_155)]',
  dark: '[color-scheme:dark] [--canvas:oklch(0.22_0.004_170)] [--panel:oklch(0.18_0.004_170)] [--subtle:#1e1e1e] [--ink:oklch(0.94_0.004_170)] [--muted:oklch(0.7_0.008_170)] [--accent:oklch(0.754128_0.101731_260.572377)] [--accent-ink:oklch(0.19_0.018_175)] [--secondary:oklch(0.76_0.1_260)] [--danger:oklch(0.77_0.13_25)] [--caution:oklch(0.8_0.12_75)] [--positive:oklch(0.77_0.1_155)]',
};

function isTheme(value: string | null): value is Theme {
  return value === 'light' || value === 'dark';
}

function storedTheme(): Theme {
  try {
    const value = localStorage.getItem(storageKey);

    return isTheme(value) ? value : 'light';
  } catch {
    return 'light';
  }
}

const ThemeContext = createContext<{ theme: Theme; setTheme: (theme: Theme) => void } | null>(null);

const controls = [
  '[:where(&)_button]:cursor-pointer [:where(&)_button:disabled]:cursor-not-allowed [:where(&)_button:disabled]:opacity-45 [:where(&)_summary]:cursor-pointer',
  '[:where(&)_a]:transition-colors [:where(&)_button]:transition-colors motion-reduce:[:where(&)_button]:transition-none',
  '[:where(&)_:focus-visible]:outline-2 [:where(&)_:focus-visible]:outline-offset-3 [:where(&)_:focus-visible]:outline-primary',
  '[:where(&)_:where(input:not([type=checkbox]):not([type=radio]))]:w-full [:where(&)_:where(input:not([type=checkbox]):not([type=radio]))]:min-w-0 [:where(&)_:where(input:not([type=checkbox]):not([type=radio]))]:rounded-lg [:where(&)_:where(input:not([type=checkbox]):not([type=radio]))]:bg-base-200 [:where(&)_:where(input:not([type=checkbox]):not([type=radio]))]:px-3 [:where(&)_:where(input:not([type=checkbox]):not([type=radio]))]:py-2.5',
  '[:where(&)_select]:min-h-11 [:where(&)_select]:w-full [:where(&)_select]:min-w-0 [:where(&)_select]:rounded-lg [:where(&)_select]:bg-base-200 [:where(&)_select]:px-3 [:where(&)_select]:py-2',
  '[:where(&)_textarea]:w-full [:where(&)_textarea]:min-w-0 [:where(&)_textarea]:rounded-lg [:where(&)_textarea]:bg-base-200 [:where(&)_textarea]:px-3 [:where(&)_textarea]:py-2.5',
  '[:where(&)_input]:accent-primary [:where(&)_input]:caret-primary [:where(&)_textarea]:caret-primary [:where(&)_input]:placeholder:text-muted [:where(&)_textarea]:placeholder:text-muted',
  '[:where(&)_option]:bg-base-100 [:where(&)_small]:text-xs [:where(&)_small]:text-muted [:where(&)_h1]:text-2xl [:where(&)_h1]:font-semibold [:where(&)_h1]:tracking-tight [:where(&)_h2]:text-lg [:where(&)_h2]:font-semibold [:where(&)_h3]:font-semibold [:where(&)_pre]:overflow-x-auto [:where(&)_svg]:shrink-0',
].join(' ');

/** Apply one shared theme to every route without changing application state. */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, updateTheme] = useState<Theme>(storedTheme);

  function setTheme(next: Theme) {
    updateTheme(next);

    try {
      localStorage.setItem(storageKey, next);
    } catch {
      // Theme switching must still work when browser storage is unavailable.
    }
  }

  return (
    <ThemeContext.Provider value={{ theme, setTheme }}>
      <div
        data-theme={theme}
        className={`${themes[theme]} ${controls} min-h-dvh min-w-80 bg-base-300 font-sans text-sm leading-relaxed text-base-content antialiased selection:bg-primary/20 [--radius-lg:0.375rem] [--radius-xl:0.375rem] [--radius-2xl:1.25rem] [--radius-3xl:1.75rem]`}
      >
        {children}
      </div>
    </ThemeContext.Provider>
  );
}

/** Apply the local appearance preference immediately from General settings. */
export function ThemePicker() {
  const context = useContext(ThemeContext);

  if (!context) return null;

  return (
    <label className="flex min-w-0 flex-col gap-2">
      <span className="text-sm font-medium text-base-content">Theme</span>
      <select
        aria-label="Theme"
        value={context.theme}
        onChange={(event) => {
          if (isTheme(event.target.value)) context.setTheme(event.target.value);
        }}
      >
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
    </label>
  );
}
