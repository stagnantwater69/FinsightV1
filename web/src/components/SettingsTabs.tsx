import { useLayoutEffect, useRef } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { SlidingIndicator } from "./SlidingIndicator";
import { InSettings, SETTINGS_TABS } from "../lib/settingsNav";

/** Router state the tabs carry, so a page knows it was opened inside Settings. */
const FROM_SETTINGS = { fromSettings: true };

/** Always tabbed: these are only reached as settings. */
const ALWAYS_TABBED = ["/settings/appearance", "/settings/plan", "/account-settings"];

/**
 * The settings tab strip and the layout route that turns it on. Each tab is
 * still its own route and page; PageHead draws the strip under the title.
 *
 * My profile and Business profile are also everyday pages (sidebar, account
 * menu, search), so they show the strip only when opened from Settings — the
 * gear's Appearance tab or another tab — and stay plain otherwise.
 */
export function SettingsLayout() {
  const { pathname, state } = useLocation();
  const fromSettings = (state as { fromSettings?: boolean } | null)?.fromSettings === true;
  return (
    <InSettings.Provider value={fromSettings || ALWAYS_TABBED.includes(pathname)}>
      <Outlet />
    </InSettings.Provider>
  );
}

export function SettingsTabs() {
  const { pathname } = useLocation();
  const strip = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const nav = strip.current;
    const active = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !active) return;
    const reveal = () => {
      const item = active.getBoundingClientRect();
      const viewport = nav.getBoundingClientRect();
      if (item.left < viewport.left || item.right > viewport.right) {
        nav.scrollLeft += item.left - viewport.left - (viewport.width - item.width) / 2;
      }
    };
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(nav);
    observer.observe(active);
    return () => observer.disconnect();
  }, [pathname]);
  return (
    <nav ref={strip} aria-label="Settings" className="scroll-slim -mx-1 mt-4 overflow-x-auto px-1">
      <div className="relative flex min-w-max gap-1 border-b border-paper-200">
        <SlidingIndicator activeKey={pathname} className="border-b-2 border-ink-900" />
        {SETTINGS_TABS.map((tab) => (
          <NavLink
            key={tab.to}
            to={tab.to}
            state={FROM_SETTINGS}
            end
            className={({ isActive }) =>
              `relative z-10 flex min-h-tap items-center px-3.5 text-[13.5px] font-semibold transition-colors ${
                isActive ? "text-ink-900" : "text-ink-500 hover:text-ink-900"
              }`
            }
          >
            {tab.label}
          </NavLink>
        ))}
      </div>
    </nav>
  );
}
