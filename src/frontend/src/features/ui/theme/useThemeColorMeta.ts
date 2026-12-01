import { useEffect } from "react";
import { tokens } from "@/styles/cunningham-tokens";
import type { ColorVariant } from "./colorScheme";
import { useColorVariant } from "./useColorVariant";

/** The page background of each variant. All the themes use the same values. */
export const THEME_COLORS: Record<ColorVariant, string> = {
  light: tokens.themes.default.contextuals.background.surface.primary,
  dark: tokens.themes.dark.contextuals.background.surface.primary,
};

/** Keep the browser theme color (the color of the browser chrome) on the page background. */
export const useThemeColorMeta = () => {
  const variant = useColorVariant();

  useEffect(() => {
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", THEME_COLORS[variant]);
  }, [variant]);
};
