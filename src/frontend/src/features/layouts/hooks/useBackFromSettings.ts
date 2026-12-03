import { useResponsive } from "@gouvfr-lasuite/ui-components";
import { useNavigate } from "@tanstack/react-router";
import { useLeftPanel } from "@/features/layouts/contexts/LeftPanelContext";

/**
 * Return a callback for the back arrow of a settings page. On desktop, it
 * goes to the calendar. On tablet and mobile, it goes to the side panel,
 * which holds the links to the settings pages.
 */
export const useBackFromSettings = () => {
  const navigate = useNavigate();
  const { isTablet } = useResponsive();
  const { setIsLeftPanelOpen } = useLeftPanel();

  return () => {
    if (isTablet) setIsLeftPanelOpen(true);
    void navigate({ to: "/" });
  };
};
