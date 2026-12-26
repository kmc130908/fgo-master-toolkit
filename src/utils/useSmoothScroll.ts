import { useEffect } from "react";

/**
 * Silky inertia wheel scrolling for Windows WebView2 while preserving native
 * scrolling inside nested scrollable elements (modals, drawers, dropdowns).
 */
export function useSmoothScroll() {
  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;

    let targetY = window.scrollY;
    let currentY = window.scrollY;
    let animating = false;
    let rafId = 0;

    const findScrollableParent = (el: HTMLElement | null): HTMLElement | null => {
      let cur = el;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        const style = window.getComputedStyle(cur);
        const overflowY = style.overflowY;
        if (
          (overflowY === "auto" || overflowY === "scroll") &&
          cur.scrollHeight > cur.clientHeight + 2
        ) {
          return cur;
        }
        cur = cur.parentElement;
      }
      return null;
    };

    const tick = () => {
      const diff = targetY - currentY;
      if (Math.abs(diff) < 0.6) {
        currentY = targetY;
        window.scrollTo(0, Math.round(currentY));
        animating = false;
        return;
      }
      currentY += diff * 0.18;
      window.scrollTo(0, currentY);
      rafId = requestAnimationFrame(tick);
    };

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (target && target.closest("input, textarea, select")) return;

      const scrollable = findScrollableParent(target);
      if (scrollable) {
        // Let nested scroll container handle its own scroll when it has room
        const atTop = scrollable.scrollTop <= 0 && e.deltaY < 0;
        const atBottom =
          scrollable.scrollTop + scrollable.clientHeight >=
            scrollable.scrollHeight - 1 && e.deltaY > 0;
        if (!atTop && !atBottom) return;
      }

      const maxScroll =
        document.documentElement.scrollHeight - window.innerHeight;
      if (maxScroll <= 1) return;

      e.preventDefault();
      if (!animating) {
        currentY = window.scrollY;
        targetY = window.scrollY;
      }
      targetY = Math.max(0, Math.min(maxScroll, targetY + e.deltaY * 1.05));
      if (!animating) {
        animating = true;
        rafId = requestAnimationFrame(tick);
      }
    };

    const onScrollSync = () => {
      if (!animating) {
        currentY = window.scrollY;
        targetY = window.scrollY;
      }
    };

    window.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("scroll", onScrollSync, { passive: true });
    return () => {
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("scroll", onScrollSync);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, []);
}
