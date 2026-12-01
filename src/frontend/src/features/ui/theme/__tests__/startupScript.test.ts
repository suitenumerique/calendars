import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { COLOR_SCHEME_KEY, loadColorScheme, resolveVariant } from "../colorScheme";
import { tokens } from "@/styles/cunningham-tokens";

const DARK_CLASS = "cunningham-theme--dark";

const html = readFileSync(resolve(__dirname, "../../../../../index.html"), "utf8");
const startupScript = html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? "";

const runStartupScript = () => {
  document.documentElement.classList.remove(DARK_CLASS);
  new Function(startupScript)();
  return document.documentElement.classList.contains(DARK_CLASS);
};

const stubPrefersDark = (matches: boolean) => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches, media: query }));
};

/**
 * The startup script of index.html runs before React. It must select the
 * same variant as React, so a dark-mode user sees no light flash. React
 * applies the configured theme later.
 */
describe("startup script", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.documentElement.classList.remove(DARK_CLASS);
  });

  it("is in index.html", () => {
    expect(startupScript).toContain(COLOR_SCHEME_KEY);
  });

  for (const stored of [null, "system", "light", "dark", "sepia"]) {
    for (const prefersDark of [false, true]) {
      it(`matches React for ${stored} with a ${prefersDark ? "dark" : "light"} system`, () => {
        if (stored) localStorage.setItem(COLOR_SCHEME_KEY, stored);
        stubPrefersDark(prefersDark);
        const reactIsDark = resolveVariant(loadColorScheme(), prefersDark) === "dark";
        expect(runStartupScript()).toBe(reactIsDark);
      });
    }
  }

  it("gives the browser the background of the dark theme it applies", () => {
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    meta.content = "#FFFFFF";
    document.head.append(meta);
    localStorage.setItem(COLOR_SCHEME_KEY, "dark");

    runStartupScript();

    expect(meta.content).toBe(tokens.themes.dark.contextuals.background.surface.primary);
    meta.remove();
  });

  it("follows the system when the storage is blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    stubPrefersDark(true);
    expect(loadColorScheme()).toBe("system");
    expect(runStartupScript()).toBe(true);
  });
});
