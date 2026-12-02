import { useResponsive } from "@gouvfr-lasuite/ui-components";
import { useNavigate } from "@tanstack/react-router";
import { useLeftPanel } from "@/features/layouts/contexts/LeftPanelContext";

/**
 * Return a callback that goes to the calendar. On tablet and mobile, it also
 * opens the side panel.
 */
export const useBackToCalendar = () => {
  const navigate = useNavigate();
  const { isTablet } = useResponsive();
  const { setIsLeftPanelOpen } = useLeftPanel();

  return () => {
    if (isTablet) setIsLeftPanelOpen(true);
    void navigate({ to: "/" });
  };
};
