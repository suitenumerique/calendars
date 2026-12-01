import { useAppContext } from "@/features/app/AppContext";
import { themeForVariant } from "./themeForVariant";
import { useColorVariant } from "./useColorVariant";

export const useThemeName = () => {
  const { theme } = useAppContext();
  return themeForVariant(theme, useColorVariant());
};
