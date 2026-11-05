import { createContext, useContext, useState, type ReactNode } from 'react';

import { Palette } from 'lucide-react';

export type Theme = 'light' | 'dark';

const storageKey = 'matato-pi-theme';

const themes: Record<Theme, string> = {
  light:
    '[color-scheme:light] [--canvas:#ffffff] [--panel:#ffffff] [--subtle:#f3f3f3] [--ink:#171717] [--muted:#626262] [--accent:#171717] [--accent-ink:#ffffff] [--danger:#b42332] [--caution:#835400] [--positive:#21633e]',
  dark: '[color-scheme:dark] [--canvas:#111111] [--panel:#111111] [--subtle:#1e1e1e] [--ink:#ededed] [--muted:#a6a6a6] [--accent:#ededed] [--accent-ink:#111111] [--danger:#ff9ba9] [--caution:#f0cc7a] [--positive:#89d5b4]',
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
  '[:where(&)_:where(input:not([type=checkbox]))]:w-full [:where(&)_:where(input:not([type=checkbox]))]:min-w-0 [:where(&)_:where(input:not([type=checkbox]))]:rounded-lg [:where(&)_:where(input:not([type=checkbox]))]:bg-base-200 [:where(&)_:where(input:not([type=checkbox]))]:px-3 [:where(&)_:where(input:not([type=checkbox]))]:py-2.5',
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
        className={`${themes[theme]} ${controls} min-h-dvh min-w-80 bg-base-300 font-sans text-sm leading-relaxed text-base-content antialiased selection:bg-primary/20 [--radius-lg:0.375rem] [--radius-xl:0.375rem] [--radius-2xl:0.375rem] [--radius-3xl:0.5rem] [scrollbar-color:var(--muted)_transparent] [scrollbar-width:thin]`}
      >
        {children}
      </div>
    </ThemeContext.Provider>
  );
}

/** Keep theme selection available without adding explanatory interface copy. */
export function ThemePicker() {
  const context = useContext(ThemeContext);

  if (!context) return null;

  return (
    <label className="flex min-w-0 items-center gap-2 text-xs text-muted">
      <Palette size={16} aria-hidden="true" />
      <span className="sr-only">Theme</span>
      <select
        className="rounded-md bg-transparent"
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
