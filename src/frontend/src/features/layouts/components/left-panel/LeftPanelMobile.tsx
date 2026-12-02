import { useResponsive } from "@gouvfr-lasuite/ui-components";
import { LeftPanelFooter } from "./LeftPanelFooter";

export const LeftPanelMobile = () => {
  const { isTablet } = useResponsive();

  if (!isTablet) {
    return null;
  }

  return (
    <div className="calendars__home__left-panel">
      <LeftPanelFooter />
    </div>
  );
};
