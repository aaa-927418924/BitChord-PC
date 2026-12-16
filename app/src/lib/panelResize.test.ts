import { describe, expect, it } from 'vitest';
import {
  clampSidePanelWidth,
  clampSidebarWidth,
  maxSidePanelWidth,
  maxSidebarWidth,
  SIDE_PANEL_WIDTH_DEFAULT,
  SIDE_PANEL_WIDTH_MAX,
  SIDE_PANEL_WIDTH_MIN,
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
} from './panelResize';

describe('panel width limits', () => {
  it('clamps the sidebar between its minimum, maximum and room left for the page', () => {
    expect(clampSidebarWidth(SIDEBAR_WIDTH_DEFAULT, 1280)).toBe(260);
    expect(clampSidebarWidth(10, 1280)).toBe(SIDEBAR_WIDTH_MIN);
    expect(clampSidebarWidth(900, 1280)).toBe(SIDEBAR_WIDTH_MAX);
    expect(clampSidebarWidth(Number.NaN, 1280)).toBe(SIDEBAR_WIDTH_DEFAULT);
    // A 760px window keeps 420px for the page, so the sidebar tops out at 340px.
    expect(maxSidebarWidth(760)).toBe(340);
    expect(clampSidebarWidth(420, 760)).toBe(340);
  });

  it('clamps the right panel between its minimum, maximum and room left for the page', () => {
    expect(clampSidePanelWidth(SIDE_PANEL_WIDTH_DEFAULT, 1280)).toBe(300);
    expect(clampSidePanelWidth(10, 1280)).toBe(SIDE_PANEL_WIDTH_MIN);
    expect(clampSidePanelWidth(900, 1280)).toBe(SIDE_PANEL_WIDTH_MAX);
    expect(clampSidePanelWidth(Number.NaN, 1280)).toBe(SIDE_PANEL_WIDTH_DEFAULT);
    expect(maxSidePanelWidth(800)).toBe(260);
    expect(maxSidePanelWidth(1000)).toBe(460);
    expect(maxSidePanelWidth(1400)).toBe(SIDE_PANEL_WIDTH_MAX);
    expect(clampSidePanelWidth(560, 800)).toBe(260);
  });
});
