"use client";

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { useColorVariant } from "@/features/ui/theme/useColorVariant";
import type { ColorVariant } from "@/features/ui/theme/colorScheme";

// An SVG in an <img> does not get the CSS variables of the page.
// So the light and dark variants use different files.
const LOGOTYPES: Record<ColorVariant, string> = {
  light: "/cal_logotype_text_no_number.svg",
  dark: "/cal_logotype_text_no_number_dark.svg",
};

interface DynamicCalendarLogoProps {
  variant?: "header" | "icon";
  className?: string;
}

export const DynamicCalendarLogo = ({
  variant = "header",
  className,
}: DynamicCalendarLogoProps) => {
  const { t } = useTranslation();
  const colorVariant = useColorVariant();
  const [day, setDay] = useState<number | null>(null);

  useEffect(() => {
    setDay(new Date().getDate());
  }, []);

  const isIcon = variant === "icon";
  const isDoubleDigit = day !== null && day >= 10;

  return (
    <div
      className={`calendars__dynamic-logo ${isIcon ? "calendars__dynamic-logo--icon" : "calendars__dynamic-logo--header"} ${className ?? ""}`}
    >
      <img
        src={isIcon ? "/cal_icon_no_number.svg" : LOGOTYPES[colorVariant]}
        alt={t("app_title")}
        className="calendars__dynamic-logo__img"
      />
      {day !== null && (
        <span
          className={`calendars__dynamic-logo__day ${isDoubleDigit ? "calendars__dynamic-logo__day--small" : ""}`}
        >
          {day}
        </span>
      )}
    </div>
  );
};
