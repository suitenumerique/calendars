export const COLOR_SCHEMES = ["system", "light", "dark"] as const;

export type ColorScheme = (typeof COLOR_SCHEMES)[number];

export type ColorVariant = "light" | "dark";

export const COLOR_SCHEME_KEY = "calendars-color-scheme";

/**
 * Read the color scheme the user selected in this browser.
 * Return "system" when the value is absent, unknown or not available.
 */
export const loadColorScheme = (): ColorScheme => {
  try {
    const stored = localStorage.getItem(COLOR_SCHEME_KEY);
    return COLOR_SCHEMES.find((scheme) => scheme === stored) ?? "system";
  } catch {
    return "system";
  }
};

export const saveColorScheme = (scheme: ColorScheme) => {
  try {
    localStorage.setItem(COLOR_SCHEME_KEY, scheme);
  } catch {
    // Ignore storage errors
  }
};

export const resolveVariant = (scheme: ColorScheme, systemPrefersDark: boolean): ColorVariant => {
  if (scheme !== "system") return scheme;
  return systemPrefersDark ? "dark" : "light";
};
