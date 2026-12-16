import { useRef, useState, type DragEvent, type LiHTMLAttributes } from 'react';

export type PlaylistDropPosition = 'before' | 'after';

export type PlaylistDragProps = Pick<
  LiHTMLAttributes<HTMLLIElement>,
  'draggable' | 'onDragStart' | 'onDragEnd' | 'onDragOver' | 'onDragLeave' | 'onDrop'
>;

/**
 * Native drag-and-drop reordering for the playlist rows in the sidebar.
 * Rows are dragged as a whole (the link inside is non-draggable); the row
 * under the pointer picks the top or bottom half as the insertion point.
 */
export function usePlaylistDrag(onReorder: (draggedId: string, targetId: string, position: PlaylistDropPosition) => void) {
  const draggingRef = useRef<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; position: PlaylistDropPosition } | null>(null);

  const clear = () => {
    draggingRef.current = null;
    setDraggingId(null);
    setDropTarget(null);
  };

  const positionFor = (event: DragEvent<HTMLElement>): PlaylistDropPosition => {
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
  };

  const dragProps = (id: string): PlaylistDragProps => ({
    draggable: true,
    onDragStart: (event) => {
      draggingRef.current = id;
      setDraggingId(id);
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('application/x-bitchord-playlist', id);
      event.dataTransfer.setData('text/plain', id);
    },
    onDragEnd: clear,
    onDragOver: (event) => {
      const dragged = draggingRef.current;
      if (!dragged || dragged === id) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      const position = positionFor(event);
      setDropTarget((previous) =>
        previous?.id === id && previous.position === position ? previous : { id, position },
      );
    },
    onDragLeave: (event) => {
      const rect = event.currentTarget.getBoundingClientRect();
      const { clientX, clientY } = event;
      if (clientX > rect.left && clientX < rect.right && clientY > rect.top && clientY < rect.bottom) return;
      setDropTarget((previous) => (previous?.id === id ? null : previous));
    },
    onDrop: (event) => {
      const dragged =
        draggingRef.current ||
        event.dataTransfer.getData('application/x-bitchord-playlist') ||
        event.dataTransfer.getData('text/plain') ||
        null;
      if (!dragged || dragged === id) {
        clear();
        return;
      }
      event.preventDefault();
      onReorder(dragged, id, positionFor(event));
      clear();
    },
  });

  return { draggingId, dropTarget, dragProps };
}
