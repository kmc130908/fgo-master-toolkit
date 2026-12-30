import React, { useEffect, useRef, useState } from "react";
import { ArrowUp, GripVertical } from "lucide-react";

interface FloatingBackToTopProps {
  scrollContainerRef: React.RefObject<HTMLElement | null>;
  threshold?: number;
}

const POS_STORAGE_KEY = "fgo-back-to-top-pos-v1";

interface OffsetPos {
  right: number;
  bottom: number;
}

function loadSavedPos(): OffsetPos {
  try {
    const raw = window.localStorage.getItem(POS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<OffsetPos>;
      if (
        typeof parsed.right === "number" &&
        typeof parsed.bottom === "number" &&
        Number.isFinite(parsed.right) &&
        Number.isFinite(parsed.bottom)
      ) {
        return clampOffset(parsed.right, parsed.bottom);
      }
    }
  } catch {
    // ignore storage errors
  }
  return { right: 20, bottom: 24 };
}

function clampOffset(right: number, bottom: number): OffsetPos {
  const maxRight = Math.max(12, window.innerWidth - 96);
  const maxBottom = Math.max(12, window.innerHeight - 96);
  return {
    right: Math.min(Math.max(12, Math.round(right)), maxRight),
    bottom: Math.min(Math.max(12, Math.round(bottom)), maxBottom),
  };
}

/**
 * Draggable floating "Back to Top" button.
 * - Auto-hides near the top (scrollTop <= threshold) so it never clutters short views.
 * - Click to smoothly scroll back to top; drag anywhere on screen to avoid covering content.
 */
export const FloatingBackToTop: React.FC<FloatingBackToTopProps> = ({
  scrollContainerRef,
  threshold = 320,
}) => {
  const [visible, setVisible] = useState(false);
  const [pos, setPos] = useState<OffsetPos>(() =>
    typeof window !== "undefined" ? loadSavedPos() : { right: 20, bottom: 24 }
  );
  const [dragging, setDragging] = useState(false);

  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origRight: number;
    origBottom: number;
    moved: boolean;
  } | null>(null);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const onScroll = () => {
      setVisible(el.scrollTop > threshold);
    };
    onScroll();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [scrollContainerRef, threshold]);

  useEffect(() => {
    const onResize = () => {
      setPos((prev) => clampOffset(prev.right, prev.bottom));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const st = dragStateRef.current;
      if (!st || st.pointerId !== e.pointerId) return;
      const dx = e.clientX - st.startX;
      const dy = e.clientY - st.startY;
      if (!st.moved && Math.hypot(dx, dy) < 6) return;
      st.moved = true;
      setDragging(true);
      const next = clampOffset(st.origRight - dx, st.origBottom - dy);
      setPos(next);
    };

    const finishDrag = (e: PointerEvent, cancelled: boolean) => {
      const st = dragStateRef.current;
      if (!st || st.pointerId !== e.pointerId) return;
      dragStateRef.current = null;
      if (st.moved) {
        setDragging(false);
        setPos((latest) => {
          try {
            window.localStorage.setItem(POS_STORAGE_KEY, JSON.stringify(latest));
          } catch {
            // ignore
          }
          return latest;
        });
      } else if (!cancelled) {
        scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
      }
    };

    const onUp = (e: PointerEvent) => finishDrag(e, false);
    const onCancel = (e: PointerEvent) => finishDrag(e, true);

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };
  }, [scrollContainerRef]);

  if (!visible) return null;

  return (
    <button
      type="button"
      onPointerDown={(e) => {
        if (e.pointerType === "mouse" && e.button !== 0) return;
        e.preventDefault();
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {}
        dragStateRef.current = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          origRight: pos.right,
          origBottom: pos.bottom,
          moved: false,
        };
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
        }
      }}
      title="点击一键返回顶部 · 按住可拖动到任意位置避免遮挡内容"
      aria-label="返回顶部（可拖动）"
      style={{
        right: `${pos.right}px`,
        bottom: `${pos.bottom}px`,
        background: "var(--bg-panel)",
        borderColor: dragging
          ? "var(--accent-gold-border)"
          : "var(--border-strong)",
        color: "var(--accent-gold)",
      }}
      className={`fixed z-40 inline-flex items-center gap-1 pl-1.5 pr-2.5 py-1.5 rounded-full border backdrop-blur-md shadow-lg text-xs font-semibold select-none transition-opacity duration-150 ${
        dragging
          ? "cursor-grabbing opacity-100 scale-105"
          : "cursor-grab opacity-80 hover:opacity-100"
      }`}
    >
      <GripVertical className="w-3 h-3 opacity-50 shrink-0" />
      <ArrowUp className="w-3.5 h-3.5 shrink-0" />
      <span>顶部</span>
    </button>
  );
};
