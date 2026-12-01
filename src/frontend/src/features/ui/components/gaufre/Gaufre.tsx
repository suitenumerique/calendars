import { LaGaufreV2 } from "@gouvfr-lasuite/ui-components";
import { useConfig } from "@/features/config/ConfigProvider";
import { useAppContext } from "@/features/app/AppContext";

export const Gaufre = () => {
  const { config } = useConfig();
  const { theme: themeName } = useAppContext();
  const widgetPath = config?.FRONTEND_LAGAUFRE_WIDGET_PATH;
  const apiUrl = config?.FRONTEND_LAGAUFRE_WIDGET_API_URL;

  if (!config?.FRONTEND_LAGAUFRE_ENABLED || !widgetPath || !apiUrl) {
    return null;
  }

  return (
    <LaGaufreV2
      widgetPath={widgetPath}
      apiUrl={apiUrl}
      showMoreLimit={themeName === "anct" ? 100 : 6}
    />
  );
};
