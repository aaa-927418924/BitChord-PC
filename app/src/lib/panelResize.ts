/**
 * Width limits for the resizable left sidebar and right lyrics/Up Next panel.
 * Kept as plain functions so the shell, the handles and tests agree on limits.
 */

export const SIDEBAR_WIDTH_DEFAULT = 260;
export const SIDEBAR_WIDTH_MIN = 200;
export const SIDEBAR_WIDTH_MAX = 420;
/** Below Tailwind's md breakpoint the sidebar is the existing responsive column, not resizable. */
export const SIDEBAR_RESIZE_MIN_VIEWPORT = 768;
/** Room kept for the page while the sidebar is wide. */
const SIDEBAR_CONTENT_RESERVE = 420;

export const SIDE_PANEL_WIDTH_DEFAULT = 300;
export const SIDE_PANEL_WIDTH_MIN = 240;
export const SIDE_PANEL_WIDTH_MAX = 560;
/** Below 640px the right panel overlays the page; from there up the page shrinks beside it. */
export const SIDE_PANEL_DOCK_MIN_VIEWPORT = 640;
/** Room kept for the page (plus the sidebar) while the right panel is wide. */
const SIDE_PANEL_CONTENT_RESERVE = 540;

function currentViewport(fallback = 1280): number {
  return typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : fallback;
}

export function maxSidebarWidth(viewportWidth = currentViewport()): number {
  return Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, viewportWidth - SIDEBAR_CONTENT_RESERVE));
}

export function clampSidebarWidth(width: number, viewportWidth = currentViewport()): number {
  if (!Number.isFinite(width)) return SIDEBAR_WIDTH_DEFAULT;
  return Math.round(Math.min(maxSidebarWidth(viewportWidth), Math.max(SIDEBAR_WIDTH_MIN, width)));
}

export function maxSidePanelWidth(viewportWidth = currentViewport()): number {
  return Math.min(SIDE_PANEL_WIDTH_MAX, Math.max(SIDE_PANEL_WIDTH_MIN, viewportWidth - SIDE_PANEL_CONTENT_RESERVE));
}

export function clampSidePanelWidth(width: number, viewportWidth = currentViewport()): number {
  if (!Number.isFinite(width)) return SIDE_PANEL_WIDTH_DEFAULT;
  return Math.round(Math.min(maxSidePanelWidth(viewportWidth), Math.max(SIDE_PANEL_WIDTH_MIN, width)));
}
