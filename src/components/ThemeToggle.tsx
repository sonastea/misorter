import { Switch } from "@headlessui/react";
import { type KeyboardEvent, useEffect, useState } from "react";

const THEME_MODE = {
  LIGHT: "light",
  DARK: "dark",
} as const;

type ThemeMode = (typeof THEME_MODE)[keyof typeof THEME_MODE];

const Sun = ({ className }: { className: string }) => (
  <svg
    className={className}
    viewBox="0 0 24 24"
    aria-hidden="true"
    focusable="false"
  >
    <circle cx="12" cy="12" r="4.25" fill="currentColor" />
    <path
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      d="M12 2.5v2.25M12 19.25v2.25M2.5 12h2.25M19.25 12h2.25M5.28 5.28l1.6 1.6M17.12 17.12l1.6 1.6M5.28 18.72l1.6-1.6M17.12 6.88l1.6-1.6"
    />
  </svg>
);

const Moon = ({ className }: { className: string }) => (
  <svg
    className={className}
    viewBox="0 0 24 24"
    aria-hidden="true"
    focusable="false"
  >
    <path
      fill="currentColor"
      d="M20.2 14.6A8.5 8.5 0 0 1 9.4 3.8a8.5 8.5 0 1 0 10.8 10.8z"
    />
  </svg>
);

const ThemeToggle = () => {
  const [theme, setTheme] = useState<ThemeMode>(() => {
    if (typeof window === "undefined") {
      return THEME_MODE.LIGHT;
    }

    // The document bootstrap resolves saved/system preferences before paint.
    const initialTheme = document.documentElement.dataset.theme;
    if (initialTheme === THEME_MODE.LIGHT || initialTheme === THEME_MODE.DARK) {
      return initialTheme;
    }

    return window.matchMedia("(prefers-color-scheme: dark)").matches
      ? THEME_MODE.DARK
      : THEME_MODE.LIGHT;
  });
  const dark = theme === THEME_MODE.DARK;

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  const setDark = (on: boolean) => {
    const targetTheme = on ? THEME_MODE.DARK : THEME_MODE.LIGHT;

    try {
      localStorage.setItem("theme", targetTheme);
    } catch {
      // Theme switching still works when storage is unavailable.
    }
    setTheme(targetTheme);
  };

  // Headless UI toggles on Space only; Enter flips it too, as it did when
  // this was a button.
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Enter" && !event.repeat) setDark(!dark);
  };

  return (
    <div className="themeSwitch-container">
      <Switch
        className="themeSwitch"
        checked={dark}
        onChange={setDark}
        onKeyDown={onKeyDown}
        aria-label="Dark mode"
      >
        {/* Sun on the left (off), moon on the right (on); the thumb slides
            over the current one and carries it in colour. */}
        <Sun className="themeSwitch-trackIcon themeSwitch-trackSun" />
        <Moon className="themeSwitch-trackIcon themeSwitch-trackMoon" />
        <span className="themeSwitch-thumb" aria-hidden="true">
          <Sun className="themeSwitch-thumbIcon themeSwitch-sun" />
          <Moon className="themeSwitch-thumbIcon themeSwitch-moon" />
        </span>
      </Switch>
    </div>
  );
};

export default ThemeToggle;
