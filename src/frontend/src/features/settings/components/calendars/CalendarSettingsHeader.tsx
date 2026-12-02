import { useTranslation } from "react-i18next";
import { Button } from "@gouvfr-lasuite/ui-components";
import { ArrowLeft } from "@gouvfr-lasuite/ui-components/icons";
import { useBackToCalendar } from "@/features/layouts/hooks/useBackToCalendar";

export const CalendarSettingsHeader = () => {
  const { t } = useTranslation();
  const backToCalendar = useBackToCalendar();

  return (
    <div className="calendar-settings__header">
      <Button
        color="neutral"
        size="small"
        icon={<ArrowLeft />}
        onClick={backToCalendar}
        aria-label={t("app_title")}
      />
      <h2>{t("settings.calendars.title")}</h2>
    </div>
  );
};
