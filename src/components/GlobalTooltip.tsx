import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

interface TooltipState {
  text: string;
  clientX: number;
  clientY: number;
  compact: boolean;
}

interface ActiveTarget {
  el: Element;
  text: string;
  compact: boolean;
  /** True when the tooltip came from a `data-tooltip` attribute (no `title` mutation needed) */
  fromDataAttr: boolean;
  /** True if the app explicitly cleared/removed the attribute while hovered — never restore stale text (R18) */
  clearedByApp: boolean;
}

/**
 * Global delegated tooltip layer that upgrades every HTML `title` (and `data-tooltip`) attribute
 * across the app into a crisp, theme-aware Chaldea frosted card (suppressing the legacy Windows
 * WebView2 black-border tooltip box).
 *
 * Uses scoped MutationObservers ONLY while a target is actively hovered to:
 *   1. Immediately hide if the target element unmounts from the DOM (R18)
 *   2. Immediately reflect dynamic `title`/`data-tooltip` updates or explicit removals without
 *      ever restoring a deleted title on mouseout (R18).
 */
export const GlobalTooltip: React.FC = () => {
  const [tip, setTip] = useState<TooltipState | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: -9999, top: -9999 });
  const tipRef = useRef<HTMLDivElement | null>(null);

  const activeRef = useRef<ActiveTarget | null>(null);
  const cursorRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const timerRef = useRef<number | null>(null);
  const lastHiddenAtRef = useRef<number>(0);
  const visibleRef = useRef<boolean>(false);
  const attrObserverRef = useRef<MutationObserver | null>(null);
  const removalObserverRef = useRef<MutationObserver | null>(null);

  useEffect(() => {
    const clearTimer = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const disconnectObservers = () => {
      if (attrObserverRef.current) {
        attrObserverRef.current.disconnect();
        attrObserverRef.current = null;
      }
      if (removalObserverRef.current) {
        removalObserverRef.current.disconnect();
        removalObserverRef.current = null;
      }
    };

    const isCompactTarget = (el: Element): boolean =>
      el.getAttribute("data-tooltip-compact") === "true";

    const restoreActive = () => {
      const pendingRecords = attrObserverRef.current?.takeRecords() ?? [];
      disconnectObservers();
      const cur = activeRef.current;
      if (cur) {
        const appClearedInTurn =
          !cur.fromDataAttr &&
          pendingRecords.some((r) => r.attributeName === "title") &&
          (cur.el.getAttribute("title")?.trim() ?? "") === "";
        if (
          !cur.fromDataAttr &&
          !cur.clearedByApp &&
          !appClearedInTurn &&
          cur.el.isConnected &&
          cur.el.getAttribute("title") === ""
        ) {
          cur.el.setAttribute("title", cur.text);
        }
        activeRef.current = null;
      }
    };

    const hideNow = () => {
      clearTimer();
      restoreActive();
      if (visibleRef.current) {
        visibleRef.current = false;
        lastHiddenAtRef.current = Date.now();
        setTip(null);
      }
    };

    const attachObservers = (active: ActiveTarget) => {
      disconnectObservers();

      // 1. Observe attribute mutations on the hovered element so dynamic updates/clears reflect immediately
      const attrObs = new MutationObserver((records) => {
        const cur = activeRef.current;
        if (!cur || cur.el !== active.el) return;

        const textAttrName = cur.fromDataAttr ? "data-tooltip" : "title";
        const textChanged = records.some((r) => r.attributeName === textAttrName);
        const compactChanged = records.some(
          (r) => r.attributeName === "data-tooltip-compact"
        );

        if (compactChanged) {
          cur.compact = isCompactTarget(cur.el);
        }

        if (textChanged) {
          if (cur.fromDataAttr) {
            const fresh = cur.el.getAttribute("data-tooltip")?.trim() ?? "";
            if (!fresh) {
              cur.clearedByApp = true;
              hideNow();
              return;
            }
            cur.text = fresh;
          } else {
            const hasTitle = cur.el.hasAttribute("title");
            const fresh = cur.el.getAttribute("title")?.trim() ?? "";
            if (!hasTitle || !fresh) {
              // App explicitly removed or emptied `title` while hovered -> mark cleared so mouseout never restores it
              cur.clearedByApp = true;
              hideNow();
              return;
            }
            // App updated `title` to a new value -> capture, suppress native box with empty sentinel, and drain our own record (R18)
            cur.el.setAttribute("title", "");
            attrObs.takeRecords();
            cur.text = fresh;
          }
        }

        if ((textChanged || compactChanged) && visibleRef.current) {
          setTip({
            text: cur.text,
            clientX: cursorRef.current.x,
            clientY: cursorRef.current.y,
            compact: cur.compact,
          });
        }
      });
      attrObs.observe(active.el, {
        attributes: true,
        attributeFilter: active.fromDataAttr
          ? ["data-tooltip", "data-tooltip-compact"]
          : ["title", "data-tooltip-compact"],
      });
      attrObserverRef.current = attrObs;

      // 2. Observe DOM removals only while hovering a tooltipped element so unmounted targets hide immediately
      const remObs = new MutationObserver(() => {
        const cur = activeRef.current;
        if (cur && !cur.el.isConnected) {
          hideNow();
        }
      });
      remObs.observe(document.body, { childList: true, subtree: true });
      removalObserverRef.current = remObs;
    };

    const readTooltipText = (el: Element): { text: string; fromDataAttr: boolean } | null => {
      const dt = el.getAttribute("data-tooltip");
      if (dt && dt.trim().length > 0) {
        return { text: dt.trim(), fromDataAttr: true };
      }
      const t = el.getAttribute("title");
      if (t && t.trim().length > 0) {
        return { text: t.trim(), fromDataAttr: false };
      }
      return null;
    };

    const findTooltipTarget = (node: EventTarget | null): Element | null => {
      if (!(node instanceof Element)) return null;
      let cur: Element | null = node;
      while (cur && cur !== document.documentElement) {
        if (activeRef.current && cur === activeRef.current.el) {
          return cur;
        }
        if (readTooltipText(cur)) {
          return cur;
        }
        cur = cur.parentElement;
      }
      return null;
    };

    const onMouseOver = (e: MouseEvent) => {
      cursorRef.current = { x: e.clientX, y: e.clientY };
      const targetEl = findTooltipTarget(e.target);

      if (!targetEl) {
        hideNow();
        return;
      }

      if (activeRef.current && activeRef.current.el === targetEl) {
        return;
      }

      clearTimer();
      restoreActive();

      const info = readTooltipText(targetEl);
      if (!info) {
        if (visibleRef.current) {
          visibleRef.current = false;
          lastHiddenAtRef.current = Date.now();
          setTip(null);
        }
        return;
      }

      if (!info.fromDataAttr) {
        // Use empty string sentinel instead of removeAttribute so React's subsequent
        // removeAttribute("title") or setAttribute("title", "") always emits a real DOM mutation (R18)
        targetEl.setAttribute("title", "");
      }

      const compact = isCompactTarget(targetEl);
      const nextActive: ActiveTarget = {
        el: targetEl,
        text: info.text,
        compact,
        fromDataAttr: info.fromDataAttr,
        clearedByApp: false,
      };
      activeRef.current = nextActive;
      attachObservers(nextActive);

      const warm = visibleRef.current || Date.now() - lastHiddenAtRef.current < 260;
      const delayMs = warm ? 45 : 220;

      if (visibleRef.current) {
        setTip({ text: info.text, clientX: e.clientX, clientY: e.clientY, compact });
      } else {
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          const active = activeRef.current;
          if (!active || !active.el.isConnected) return;
          visibleRef.current = true;
          setTip({
            text: active.text,
            clientX: cursorRef.current.x,
            clientY: cursorRef.current.y,
            compact: active.compact,
          });
        }, delayMs);
      }
    };

    const onMouseMove = (e: MouseEvent) => {
      cursorRef.current = { x: e.clientX, y: e.clientY };
      const active = activeRef.current;
      if (!active) return;

      if (!active.el.isConnected) {
        hideNow();
        return;
      }

      if (visibleRef.current) {
        setTip({
          text: active.text,
          clientX: e.clientX,
          clientY: e.clientY,
          compact: active.compact,
        });
      }
    };

    const onMouseOut = (e: MouseEvent) => {
      const active = activeRef.current;
      if (!active) return;
      const rel = e.relatedTarget as Node | null;
      if (rel && active.el.contains(rel)) return;
      hideNow();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") hideNow();
    };

    document.addEventListener("mouseover", onMouseOver, true);
    document.addEventListener("mousemove", onMouseMove, true);
    document.addEventListener("mouseout", onMouseOut, true);
    document.addEventListener("pointerdown", hideNow, true);
    document.addEventListener("wheel", hideNow, { capture: true, passive: true });
    document.addEventListener("scroll", hideNow, { capture: true, passive: true });
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", hideNow);

    return () => {
      hideNow();
      document.removeEventListener("mouseover", onMouseOver, true);
      document.removeEventListener("mousemove", onMouseMove, true);
      document.removeEventListener("mouseout", onMouseOut, true);
      document.removeEventListener("pointerdown", hideNow, true);
      document.removeEventListener("wheel", hideNow, true);
      document.removeEventListener("scroll", hideNow, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", hideNow);
    };
  }, []);

  useLayoutEffect(() => {
    if (!tip || !tipRef.current) return;
    const rect = tipRef.current.getBoundingClientRect();
    const pad = 10;
    const offsetX = 14;
    const offsetY = 18;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let left = tip.clientX + offsetX;
    let top = tip.clientY + offsetY;

    if (left + rect.width + pad > vw) {
      left = Math.max(pad, tip.clientX - rect.width - 12);
    }
    if (top + rect.height + pad > vh) {
      top = Math.max(pad, tip.clientY - rect.height - 12);
    }
    setPos({ left, top });
  }, [tip]);

  if (!tip) return null;

  const lines = tip.text
    .split("\n")
    .filter((l, idx, arr) => l.length > 0 || (idx > 0 && idx < arr.length - 1));
  const isMultiLine = lines.length > 1;

  return createPortal(
    <div
      ref={tipRef}
      role="tooltip"
      className={`fixed z-[9999] pointer-events-none rounded-xl border backdrop-blur-md tabular-nums anim-tooltip-in ${
        tip.compact
          ? "max-w-[300px] px-2.5 py-1.5"
          : "max-w-[340px] px-3 py-2"
      }`}
      style={{
        left: pos.left,
        top: pos.top,
        background: "var(--tooltip-bg)",
        borderColor: "var(--tooltip-border)",
        boxShadow: "var(--tooltip-shadow)",
        color: "var(--text-primary)",
      }}
    >
      {isMultiLine ? (
        <div
          className={`space-y-0.5 break-words ${
            tip.compact
              ? "text-[0.6875rem] leading-snug"
              : "text-[0.76rem] leading-relaxed"
          }`}
        >
          <div className="font-semibold" style={{ color: "var(--text-primary)" }}>
            {lines[0]}
          </div>
          {lines.slice(1).map((line, i) => (
            <div key={i} style={{ color: "var(--text-secondary)" }}>
              {line}
            </div>
          ))}
        </div>
      ) : (
        <div
          className={`font-medium break-words ${
            tip.compact
              ? "text-[0.6875rem] leading-snug"
              : "text-[0.76rem] leading-snug"
          }`}
        >
          {tip.text}
        </div>
      )}
    </div>,
    document.body
  );
};
