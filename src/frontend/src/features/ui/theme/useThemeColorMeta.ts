import { useEffect } from "react";

/**
 * Keep the browser theme color (the color of the browser chrome) on the page
 * background. Each theme has its own background, so read the real one.
 */
export const useThemeColorMeta = (theme: string) => {
  useEffect(() => {
    // CunninghamProvider is a child, so its effect applies the theme class first.
    const color = getComputedStyle(document.body).backgroundColor;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", color);
  }, [theme]);
};
