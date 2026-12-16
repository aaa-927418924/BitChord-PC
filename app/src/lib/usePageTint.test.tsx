// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useUi } from '@/state/ui';
import type { ArtworkColor } from './artworkColor';
import { usePageTint } from './usePageTint';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const color: ArtworkColor = { background: 'rgb(10, 20, 30)', dark: true };

function Harness({ tint }: { tint: ArtworkColor | null }) {
  usePageTint(tint);
  return null;
}

let page: HTMLElement;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
  useUi.setState({ pageTintEnabled: true });
  page = document.createElement('main');
  page.id = 'scrollable-page';
  document.body.append(page);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  page.remove();
});

describe('usePageTint appearance toggle', () => {
  it('tints the page while enabled and removes the tint when switched off', () => {
    act(() => root.render(<Harness tint={color} />));
    expect(page.dataset.tint).toBe('dark');
    expect(page.style.getPropertyValue('--page-tint')).toBe('rgb(10, 20, 30)');

    act(() => useUi.getState().setPageTintEnabled(false));
    expect(page.dataset.tint).toBeUndefined();
    expect(page.style.getPropertyValue('--page-tint')).toBe('');
    expect(localStorage.getItem('bitchord:page-tint')).toBe('0');

    act(() => useUi.getState().setPageTintEnabled(true));
    expect(page.dataset.tint).toBe('dark');
    expect(page.style.getPropertyValue('--page-tint')).toBe('rgb(10, 20, 30)');
    expect(localStorage.getItem('bitchord:page-tint')).toBe('1');
  });

  it('clears the tint when the page has no colour', () => {
    act(() => root.render(<Harness tint={color} />));
    expect(page.dataset.tint).toBe('dark');
    act(() => root.render(<Harness tint={null} />));
    expect(page.dataset.tint).toBeUndefined();
    expect(page.style.getPropertyValue('--page-tint')).toBe('');
  });
});
