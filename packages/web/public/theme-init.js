// FB-43: applies the stored theme to <html> before the first paint. A blocking classic script
// from the same origin (the CSP allows no inline script). Mirrors src/theme/theme.ts
// (readThemeChoice, themeClassName); theme.test.ts keeps the two equal.
(() => {
  const themes = ["clear", "contrast", "warm"];
  const modes = ["system", "light", "dark"];
  let theme = "clear";
  let mode = "system";
  try {
    const storedTheme = localStorage.getItem("agent-hub.theme");
    const storedMode = localStorage.getItem("agent-hub.mode");
    if (themes.includes(storedTheme)) theme = storedTheme;
    if (modes.includes(storedMode)) mode = storedMode;
  } catch (_) {
    // Blocked storage: the defaults apply.
  }
  document.documentElement.className =
    mode === "system" ? `theme-${theme}` : `theme-${theme} mode-${mode}`;
})();
