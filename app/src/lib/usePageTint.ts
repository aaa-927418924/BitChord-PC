import { useEffect, useSyncExternalStore } from 'react';
import { useUi } from '@/state/ui';
import type { ArtworkColor } from './artworkColor';

let currentPageTint: ArtworkColor | null = null;
let activeTintOwner: symbol | null = null;
const tintListeners = new Set<() => void>();

function setActiveTint(color: ArtworkColor | null) {
  currentPageTint = color;
  for (const listener of tintListeners) listener();
}

/** Subscribes to the active page tint colour (`--page-tint` / `data-tint`). */
export function useCurrentPageTint(): ArtworkColor | null {
  return useSyncExternalStore(
    (onChange) => {
      tintListeners.add(onChange);
      return () => tintListeners.delete(onChange);
    },
    () => currentPageTint,
    () => null,
  );
}

/** Reactive check whether the app's resolved theme (`data-theme`) is dark. */
export function useIsDarkTheme(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const observer = new MutationObserver(onChange);
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
      return () => observer.disconnect();
    },
    () => document.documentElement.dataset.theme === 'dark',
    () => false,
  );
}

/**
 * Tints the whole scrolling page with the artwork's colour while a detail
 * page is open, as Apple's album and playlist pages do (report §3,
 * `has-theme-override`). The text colours that sit on it are switched in
 * tokens.css by `data-tint`. Appearance settings can switch the effect off;
 * returns the tint that is actually active.
 */
export function usePageTint(color: ArtworkColor | null): ArtworkColor | null {
  const enabled = useUi((s) => s.pageTintEnabled);
  const active = enabled ? color : null;
  useEffect(() => {
    const page = document.getElementById('scrollable-page');
    if (!page || !active) return;
    const owner = Symbol('page-tint');
    activeTintOwner = owner;
    page.style.setProperty('--page-tint', active.background);
    page.dataset.tint = active.dark ? 'dark' : 'light';
    setActiveTint(active);
    return () => {
      if (activeTintOwner !== owner) return;
      activeTintOwner = null;
      page.style.removeProperty('--page-tint');
      delete page.dataset.tint;
      setActiveTint(null);
    };
  }, [active]);
  return active;
}

/**
 * Tints navigation icons across chrome (`Sidebar`, `MobileTopBar`) with the
 * current artist's colour while an artist page is open, leaving labels untouched.
 */
export function useArtistIconColor(color: string | null) {
  useEffect(() => {
    const root = document.documentElement;
    if (!color) return;
    root.style.setProperty('--artist-icon', color);
    return () => {
      root.style.removeProperty('--artist-icon');
    };
  }, [color]);
}
