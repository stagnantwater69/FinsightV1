import { createContext, useContext } from "react";

/**
 * Settings — My profile, Business profile, Account settings and Appearance
 * as one tabbed area, reached from the top bar's gear (components/SettingsTabs).
 */
export const SETTINGS_TABS = [
  { to: "/profile", label: "My profile" },
  { to: "/business-profiles", label: "Business profile" },
  { to: "/account-settings", label: "Account settings" },
  { to: "/settings/plan", label: "Plan and usage" },
  { to: "/settings/appearance", label: "Appearance" },
] as const;

/** True inside SettingsLayout, where PageHead draws the settings tab strip. */
export const InSettings = createContext(false);

export function useInSettings() {
  return useContext(InSettings);
}
