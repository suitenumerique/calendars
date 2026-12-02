import { useResponsive } from "@gouvfr-lasuite/ui-components";
import { useNavigate } from "@tanstack/react-router";
import { useLeftPanel } from "@/features/layouts/contexts/LeftPanelContext";

/**
 * Return a callback that goes back to the calendar. On tablet and mobile,
 * the user opens the settings pages from the side panel, so the callback
 * opens the side panel again.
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
