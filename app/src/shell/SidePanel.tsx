import { lazy, Suspense } from 'react';
import {
  clampSidePanelWidth,
  maxSidePanelWidth,
  SIDE_PANEL_WIDTH_MIN,
} from '@/lib/panelResize';
import { useViewportWidth } from '@/lib/useViewport';
import { useUi } from '@/state/ui';
import { ResizeHandle } from './ResizeHandle';
import { UpNext } from './UpNext';

// am-lyrics is large; it loads the first time the panel opens (prompt §3).
const LyricsPanel = lazy(() => import('./LyricsPanel').then((m) => ({ default: m.LyricsPanel })));

/** Up Next / Lyrics glass panel (report §7). */
export function SidePanel({ suppressed = false }: { suppressed?: boolean }) {
  const panel = useUi((s) => s.sidePanel);
  const sidePanelWidth = useUi((s) => s.sidePanelWidth);
  const setSidePanelWidth = useUi((s) => s.setSidePanelWidth);
  const resetSidePanelWidth = useUi((s) => s.resetSidePanelWidth);
  const viewportWidth = useViewportWidth();
  // Hidden under the full-screen player, which has its own lyrics: one am-lyrics at a time.
  const fullScreen = useUi((s) => s.fullScreen);
  if (!panel || fullScreen || suppressed) return null;

  const effectiveWidth = clampSidePanelWidth(sidePanelWidth, viewportWidth);

  return (
    <aside
      className="absolute inset-y-0 right-0 z-(--z-web-chrome) flex w-(--side-panel-width) animate-slide-in flex-col glass-material shadow-glass will-change-transform [contain:layout_style] max-sm:w-full"
      aria-label={panel === 'up-next' ? 'Up Next' : 'Lyrics'}
    >
      <ResizeHandle
        label={panel === 'up-next' ? 'Resize Up Next sidebar' : 'Resize lyrics sidebar'}
        edge="left"
        value={effectiveWidth}
        min={SIDE_PANEL_WIDTH_MIN}
        max={maxSidePanelWidth(viewportWidth)}
        onChange={setSidePanelWidth}
        onReset={resetSidePanelWidth}
        className="absolute inset-y-0 left-0 z-30 hidden w-2.5 -translate-x-1/2 cursor-col-resize sm:block"
      />
      {panel === 'up-next' ? (
        <UpNext sidePanel />
      ) : (
        <Suspense fallback={null}>
          <LyricsPanel />
        </Suspense>
      )}
    </aside>
  );
}
