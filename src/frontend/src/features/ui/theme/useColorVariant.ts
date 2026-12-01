import { useAppContext } from "@/features/app/AppContext";
import { resolveVariant } from "./colorScheme";
import { usePrefersDark } from "./usePrefersDark";

export const useColorVariant = () => {
  const { colorScheme } = useAppContext();
  return resolveVariant(colorScheme, usePrefersDark());
};
