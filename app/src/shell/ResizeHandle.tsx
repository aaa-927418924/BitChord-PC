import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

interface ResizeHandleProps {
  label: string;
  /** Current panel width in CSS pixels. */
  value: number;
  min: number;
  max: number;
  onChange: (width: number) => void;
  onReset: () => void;
  /**
   * Which edge of its panel the handle sits on: `right` for the left sidebar
   * (drag right to grow), `left` for the right panel (drag left to grow).
   */
  edge: 'left' | 'right';
  className?: string;
}

/**
 * A vertical drag handle for resizing a side panel. Pointer capture keeps the
 * drag alive outside the handle; arrow keys resize by 10px (Shift: 40px) and
 * Home or a double-click returns the panel to its default width.
 */
export function ResizeHandle({ label, value, min, max, onChange, onReset, edge, className = '' }: ResizeHandleProps) {
  const dragRef = useRef<{ startX: number; startWidth: number; pointerId: number; lastWidth: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const clamp = (width: number) => Math.round(Math.min(max, Math.max(min, width)));

  const finishDrag = (target?: HTMLElement, pointerId?: number) => {
    if (!dragRef.current) return;
    if (target && pointerId !== undefined && target.hasPointerCapture?.(pointerId)) {
      target.releasePointerCapture?.(pointerId);
    }
    dragRef.current = null;
    setDragging(false);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = { startX: event.clientX, startWidth: value, pointerId: event.pointerId, lastWidth: value };
    setDragging(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = event.clientX - drag.startX;
    const raw = edge === 'right' ? drag.startWidth + dx : drag.startWidth - dx;
    const next = clamp(raw);
    if (next !== drag.lastWidth) {
      drag.lastWidth = next;
      onChange(next);
    }
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    finishDrag(event.currentTarget, event.pointerId);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Home') {
      event.preventDefault();
      onReset();
      return;
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const step = event.shiftKey ? 40 : 10;
    const towardRight = event.key === 'ArrowRight';
    const delta = towardRight === (edge === 'right') ? step : -step;
    onChange(clamp(value + delta));
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Math.round(value)}
      tabIndex={0}
      title="Drag to resize. Double-click to reset."
      data-dragging={dragging || undefined}
      className={`group/handle touch-none select-none ${className}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={(event) => finishDrag(event.currentTarget, event.pointerId)}
      onLostPointerCapture={() => finishDrag()}
      onDoubleClick={(event) => {
        event.preventDefault();
        onReset();
      }}
      onKeyDown={onKeyDown}
    >
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-y-0 w-[2px] transition-colors duration-150 ${
          edge === 'right' ? 'right-0' : 'left-0'
        } ${
          dragging
            ? 'bg-key'
            : 'bg-transparent group-hover/handle:bg-key group-focus-visible/handle:bg-key'
        }`}
      />
    </div>
  );
}
