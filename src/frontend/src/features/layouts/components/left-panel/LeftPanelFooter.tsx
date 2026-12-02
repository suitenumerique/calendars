import { Gaufre } from "@/features/ui/components/gaufre/Gaufre";
import { UserProfile } from "@/features/ui/components/user/UserProfile";

/**
 * The bottom bar of the side panel on tablet and mobile. It holds the user
 * menu and La Gaufre, which the header shows only on desktop.
 */
export const LeftPanelFooter = () => (
  <div className="left-panel-footer">
    <UserProfile />
    <Gaufre />
  </div>
);
