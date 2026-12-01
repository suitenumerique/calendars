import { useEffect } from "react";

/**
 * Set the browser theme color to the page background when the theme changes.
 * Each theme has its own background, so read the background of the page.
 *
 * Call this hook in a component above CunninghamProvider. The effect of the
 * provider applies the theme class before this effect reads the background.
 */
export const useThemeColorMeta = (theme: string) => {
  useEffect(() => {
    const color = getComputedStyle(document.body).backgroundColor;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", color);
  }, [theme]);
};
