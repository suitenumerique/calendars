import { useTranslation } from "react-i18next";
import { Button } from "@gouvfr-lasuite/ui-components";
import { ArrowLeft } from "@gouvfr-lasuite/ui-components/icons";
import { useBackFromSettings } from "@/features/layouts/hooks/useBackFromSettings";

export const CalendarSettingsHeader = () => {
  const { t } = useTranslation();
  const goBack = useBackFromSettings();

  return (
    <div className="calendar-settings__header">
      <Button
        color="neutral"
        size="small"
        icon={<ArrowLeft />}
        onClick={goBack}
        aria-label={t("app_title")}
      />
      <h2>{t("settings.calendars.title")}</h2>
    </div>
  );
};
