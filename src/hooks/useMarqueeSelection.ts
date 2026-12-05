import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type RefObject } from 'react';

export type MarqueeRect = {
  left: number;
  top: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
};

export type MarqueeBounds = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

export function normalizeMarqueeRect(
  startX: number,
  startY: number,
  endX: number,
  endY: number
): MarqueeRect {
  const left = Math.min(startX, endX);
  const top = Math.min(startY, endY);
  const right = Math.max(startX, endX);
  const bottom = Math.max(startY, endY);
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
  };
}

export function rectsIntersect(a: MarqueeBounds, b: MarqueeBounds): boolean {
  return a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top;
}

/**
 * Pure helper computing the next selected ID set given item bounding boxes
 * and the active marquee rectangle.
 */
export function computeMarqueeSelection(
  items: { id: string; bounds: MarqueeBounds }[],
  marquee: MarqueeBounds,
  baseSelection: Set<string>,
  additive: boolean
): Set<string> {
  const next = additive ? new Set<string>(baseSelection) : new Set<string>();
  for (const item of items) {
    if (rectsIntersect(marquee, item.bounds)) {
      next.add(item.id);
    }
  }
  return next;
}

/**
 * Pure helper computing continuous auto-scroll step (px per frame) when dragging
 * near or beyond the edges of a scrollable container.
 */
export function computeAutoScrollDelta(
  pointerPos: number,
  viewportStart: number,
  viewportEnd: number,
  currentScroll: number,
  maxScroll: number,
  edgeSize = 68,
  maxStep = 34
): number {
  if (maxScroll <= 0 || viewportEnd <= viewportStart) return 0;
  const minStep = 5;

  if (pointerPos < viewportStart + edgeSize && currentScroll > 0) {
    const overshoot = viewportStart + edgeSize - pointerPos;
    const ratio = Math.min(2.2, Math.max(0, overshoot / edgeSize));
    const step = Math.min(maxStep, Math.max(minStep, Math.round(minStep + ratio * ((maxStep - minStep) / 1.45))));
    return -Math.min(currentScroll, step);
  }

  if (pointerPos > viewportEnd - edgeSize && currentScroll < maxScroll) {
    const overshoot = pointerPos - (viewportEnd - edgeSize);
    const ratio = Math.min(2.2, Math.max(0, overshoot / edgeSize));
    const step = Math.min(maxStep, Math.max(minStep, Math.round(minStep + ratio * ((maxStep - minStep) / 1.45))));
    return Math.min(maxScroll - currentScroll, step);
  }

  return 0;
}

function isVerticallyScrollable(el: HTMLElement | null): boolean {
  if (!el) return false;
  if (el.scrollHeight <= el.clientHeight + 2) return false;
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return true;
  const style = window.getComputedStyle(el);
  return style.overflowY === 'auto' || style.overflowY === 'scroll' || style.overflowY === 'overlay';
}

function findScrollableElement(
  startNode: HTMLElement | null,
  boundary: HTMLElement | null,
  itemAttribute: string
): HTMLElement | null {
  let cursor: HTMLElement | null = startNode;
  while (cursor) {
    if (isVerticallyScrollable(cursor)) return cursor;
    if (cursor === boundary) break;
    cursor = cursor.parentElement;
  }

  if (boundary) {
    const firstItem = boundary.querySelector<HTMLElement>(`[${itemAttribute}]`);
    let itemCursor: HTMLElement | null = firstItem ? firstItem.parentElement : null;
    while (itemCursor) {
      if (isVerticallyScrollable(itemCursor)) return itemCursor;
      if (itemCursor === boundary) break;
      itemCursor = itemCursor.parentElement;
    }
    if (isVerticallyScrollable(boundary)) return boundary;
  }

  if (typeof document !== 'undefined') {
    const docScroller = (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
    if (docScroller && docScroller.scrollHeight > docScroller.clientHeight + 2) {
      return docScroller;
    }
  }

  return boundary;
}

function getScrollerMetrics(scroller: HTMLElement | null) {
  const isDocumentScroller =
    typeof document !== 'undefined' &&
    Boolean(scroller) &&
    (scroller === document.scrollingElement || scroller === document.documentElement || scroller === document.body);

  if (!scroller || isDocumentScroller) {
    const docEl = typeof document !== 'undefined' ? (document.scrollingElement as HTMLElement | null) : null;
    const width = typeof window !== 'undefined' ? window.innerWidth : 0;
    const height = typeof window !== 'undefined' ? window.innerHeight : 0;
    const scrollTop = typeof window !== 'undefined' ? window.scrollY ?? docEl?.scrollTop ?? 0 : 0;
    const scrollLeft = typeof window !== 'undefined' ? window.scrollX ?? docEl?.scrollLeft ?? 0 : 0;
    const maxScrollTop = docEl ? Math.max(0, docEl.scrollHeight - height) : 0;
    const maxScrollLeft = docEl ? Math.max(0, docEl.scrollWidth - width) : 0;
    return {
      isDocumentScroller: true,
      left: 0,
      top: 0,
      right: width,
      bottom: height,
      scrollLeft,
      scrollTop,
      maxScrollLeft,
      maxScrollTop,
    };
  }

  const r = scroller.getBoundingClientRect();
  return {
    isDocumentScroller: false,
    left: r.left,
    top: r.top,
    right: r.right,
    bottom: r.bottom,
    scrollLeft: scroller.scrollLeft,
    scrollTop: scroller.scrollTop,
    maxScrollLeft: Math.max(0, scroller.scrollWidth - scroller.clientWidth),
    maxScrollTop: Math.max(0, scroller.scrollHeight - scroller.clientHeight),
  };
}

const INTERACTIVE_SELECTOR = [
  'button',
  'input',
  'select',
  'textarea',
  'a',
  'label',
  '[contenteditable="true"]',
  '[data-no-marquee="true"]',
  '.modal-backdrop',
  '.sk-floating-action-bar',
  '.sk-lib-batch-dock',
  '.sk-batch-bar',
  '.sk-canvas-toolbar',
  '.editor-document-bar',
  '.sk-lib-sidebar',
  '.offer-preview-box',
].join(', ');

const DRAG_THRESHOLD_PX = 6;

export type UseMarqueeSelectionOptions = {
  containerRef: RefObject<HTMLElement | null>;
  selectedIds: Set<string>;
  onSelectionChange: (next: Set<string>) => void;
  itemAttribute?: string;
  enabled?: boolean;
};

export function useMarqueeSelection({
  containerRef,
  selectedIds,
  onSelectionChange,
  itemAttribute = 'data-marquee-id',
  enabled = true,
}: UseMarqueeSelectionOptions) {
  const [marqueeRect, setMarqueeRect] = useState<MarqueeRect | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;

  const dragStateRef = useRef<{
    active: boolean;
    started: boolean;
    dirty: boolean;
    startClientX: number;
    startClientY: number;
    startContentX: number;
    startContentY: number;
    currentX: number;
    currentY: number;
    scroller: HTMLElement | null;
    additive: boolean;
    baseSelection: Set<string>;
  } | null>(null);

  const rafRef = useRef<number | null>(null);

  const cancelActiveDrag = useCallback(() => {
    dragStateRef.current = null;
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    setIsDragging(false);
    setMarqueeRect(null);
  }, []);

  useEffect(() => {
    if (!enabled && dragStateRef.current) {
      cancelActiveDrag();
    }
  }, [enabled, cancelActiveDrag]);

  const syncSelectionFromState = useCallback(
    (active: NonNullable<typeof dragStateRef.current>) => {
      const container = containerRef.current;
      if (!container) return;

      const metrics = getScrollerMetrics(active.scroller);
      const currentContentX = active.currentX - metrics.left + metrics.scrollLeft;
      const currentContentY = active.currentY - metrics.top + metrics.scrollTop;

      const contentRect = normalizeMarqueeRect(
        active.startContentX,
        active.startContentY,
        currentContentX,
        currentContentY
      );

      // Converte o retângulo de volta para a viewport e limita visualmente à área visível do container rolável
      const rawVisLeft = contentRect.left - metrics.scrollLeft + metrics.left;
      const rawVisRight = contentRect.right - metrics.scrollLeft + metrics.left;
      const rawVisTop = contentRect.top - metrics.scrollTop + metrics.top;
      const rawVisBottom = contentRect.bottom - metrics.scrollTop + metrics.top;

      const clampLeft = Math.max(metrics.left, Math.min(metrics.right, rawVisLeft));
      const clampRight = Math.max(metrics.left, Math.min(metrics.right, rawVisRight));
      const clampTop = Math.max(metrics.top, Math.min(metrics.bottom, rawVisTop));
      const clampBottom = Math.max(metrics.top, Math.min(metrics.bottom, rawVisBottom));

      setMarqueeRect(normalizeMarqueeRect(clampLeft, clampTop, clampRight, clampBottom));

      const nodes = container.querySelectorAll<HTMLElement>(`[${itemAttribute}]`);
      const items: { id: string; bounds: MarqueeBounds }[] = [];
      nodes.forEach(node => {
        if (node.closest('[hidden]')) return;
        const id = node.getAttribute(itemAttribute);
        if (!id) return;
        const r = node.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) return;
        items.push({
          id,
          bounds: {
            left: r.left - metrics.left + metrics.scrollLeft,
            top: r.top - metrics.top + metrics.scrollTop,
            right: r.right - metrics.left + metrics.scrollLeft,
            bottom: r.bottom - metrics.top + metrics.scrollTop,
          },
        });
      });

      const next = computeMarqueeSelection(items, contentRect, active.baseSelection, active.additive);
      onSelectionChangeRef.current(next);
    },
    [containerRef, itemAttribute]
  );

  useEffect(() => {
    const runFrame = () => {
      rafRef.current = null;
      const active = dragStateRef.current;
      if (!active || !active.active || !active.started) return;

      const metrics = getScrollerMetrics(active.scroller);
      const dy = computeAutoScrollDelta(
        active.currentY,
        metrics.top,
        metrics.bottom,
        metrics.scrollTop,
        metrics.maxScrollTop
      );
      const dx = computeAutoScrollDelta(
        active.currentX,
        metrics.left,
        metrics.right,
        metrics.scrollLeft,
        metrics.maxScrollLeft
      );

      if (dy !== 0 || dx !== 0) {
        if (metrics.isDocumentScroller) {
          window.scrollBy(dx, dy);
        } else if (active.scroller) {
          active.scroller.scrollTop += dy;
          active.scroller.scrollLeft += dx;
        }
        active.dirty = true;
      }

      if (active.dirty) {
        active.dirty = false;
        syncSelectionFromState(active);
      }

      // Mantém o loop contínuo enquanto o mouse estiver pressionado em arraste,
      // permitindo rolagem automática suave mesmo com o ponteiro parado na borda
      rafRef.current = window.requestAnimationFrame(runFrame);
    };

    const ensureLoop = () => {
      if (rafRef.current === null) {
        rafRef.current = window.requestAnimationFrame(runFrame);
      }
    };

    const handleMouseMove = (e: MouseEvent) => {
      const st = dragStateRef.current;
      if (!st || !st.active) return;

      st.currentX = e.clientX;
      st.currentY = e.clientY;
      st.dirty = true;

      if (!st.started) {
        const dist = Math.hypot(st.currentX - st.startClientX, st.currentY - st.startClientY);
        if (dist < DRAG_THRESHOLD_PX) return;
        st.started = true;
        setIsDragging(true);
        if (typeof window !== 'undefined') {
          window.getSelection()?.removeAllRanges();
        }
      }

      ensureLoop();
    };

    const handleScrollWhileDragging = () => {
      const st = dragStateRef.current;
      if (!st || !st.active || !st.started) return;
      st.dirty = true;
      ensureLoop();
    };

    const stopDragging = () => {
      const st = dragStateRef.current;
      if (!st) return;
      const hadStarted = st.started;
      dragStateRef.current = null;
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (hadStarted) {
        setIsDragging(false);
        setMarqueeRect(null);
      }
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('scroll', handleScrollWhileDragging, true);
    window.addEventListener('mouseup', stopDragging);
    window.addEventListener('blur', stopDragging);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('scroll', handleScrollWhileDragging, true);
      window.removeEventListener('mouseup', stopDragging);
      window.removeEventListener('blur', stopDragging);
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
    };
  }, [syncSelectionFromState]);

  const handleMouseDown = useCallback(
    (e: ReactMouseEvent<HTMLElement>) => {
      if (!enabled || e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.closest(INTERACTIVE_SELECTOR)) return;

      const scroller = findScrollableElement(target, containerRef.current, itemAttribute);
      const metrics = getScrollerMetrics(scroller);

      dragStateRef.current = {
        active: true,
        started: false,
        dirty: false,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startContentX: e.clientX - metrics.left + metrics.scrollLeft,
        startContentY: e.clientY - metrics.top + metrics.scrollTop,
        currentX: e.clientX,
        currentY: e.clientY,
        scroller,
        additive: e.ctrlKey || e.metaKey || e.shiftKey,
        baseSelection: new Set(selectedIdsRef.current),
      };
    },
    [containerRef, enabled, itemAttribute]
  );

  return {
    marqueeRect,
    isDragging,
    handleMouseDown,
  };
}
