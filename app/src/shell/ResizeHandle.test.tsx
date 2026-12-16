// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ResizeHandle } from './ResizeHandle';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

function renderHandle(edge: 'left' | 'right', value = 300) {
  const onChange = vi.fn();
  const onReset = vi.fn();
  act(() => {
    root.render(
      <ResizeHandle
        label={edge === 'right' ? 'Resize sidebar' : 'Resize lyrics sidebar'}
        edge={edge}
        value={value}
        min={240}
        max={560}
        onChange={onChange}
        onReset={onReset}
      />,
    );
  });
  const handle = host.querySelector<HTMLElement>('[role="separator"]')!;
  return { handle, onChange, onReset };
}

function key(handle: HTMLElement, keyName: string, shiftKey = false) {
  act(() => {
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: keyName, shiftKey, bubbles: true, cancelable: true }));
  });
}

describe('ResizeHandle', () => {
  it('resizes the right-edge sidebar handle away from the edge', () => {
    const { handle, onChange } = renderHandle('right');
    expect(handle.getAttribute('aria-orientation')).toBe('vertical');
    expect(handle.getAttribute('aria-valuenow')).toBe('300');
    key(handle, 'ArrowRight');
    expect(onChange).toHaveBeenLastCalledWith(310);
    key(handle, 'ArrowLeft', true);
    expect(onChange).toHaveBeenLastCalledWith(260);
  });

  it('resizes the left-edge lyrics panel by dragging its edge in the opposite direction', () => {
    const { handle, onChange } = renderHandle('left');
    key(handle, 'ArrowLeft');
    expect(onChange).toHaveBeenLastCalledWith(310);
    key(handle, 'ArrowRight', true);
    expect(onChange).toHaveBeenLastCalledWith(260);
  });

  it('clamps to its bounds and resets on Home or double-click', () => {
    const atMax = renderHandle('left', 555);
    key(atMax.handle, 'ArrowLeft', true);
    expect(atMax.onChange).toHaveBeenLastCalledWith(560);

    const atMin = renderHandle('right', 205);
    key(atMin.handle, 'ArrowLeft');
    expect(atMin.onChange).toHaveBeenLastCalledWith(240);
    key(atMin.handle, 'Home');
    expect(atMin.onReset).toHaveBeenCalledOnce();

    act(() => {
      atMin.handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    });
    expect(atMin.onReset).toHaveBeenCalledTimes(2);
  });
});
