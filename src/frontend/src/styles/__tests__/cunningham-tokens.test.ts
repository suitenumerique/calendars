import { tokens } from "../cunningham-tokens";

type BrandComponents = Pick<
  typeof tokens.themes.default.components,
  "gaufre" | "favicon" | "logo" | "logo-icon"
>;

// An assignment, not a cast: a theme with no brand components fails the type check.
const themes: Record<keyof typeof tokens.themes, { components: BrandComponents }> = tokens.themes;

const brandComponents = (theme: keyof typeof themes): BrandComponents => {
  const { gaufre, favicon, logo, "logo-icon": logoIcon } = themes[theme].components;
  return { gaufre, favicon, logo, "logo-icon": logoIcon };
};

describe("cunningham tokens", () => {
  it.each([
    ["anct-light", "anct"],
    ["anct-dark", "anct"],
    ["dsfr-light", "default"],
    ["dsfr-dark", "dark"],
  ] as const)("give the %s theme the brand components of %s", (theme, brand) => {
    expect(brandComponents(theme)).toEqual(brandComponents(brand));
  });
});
