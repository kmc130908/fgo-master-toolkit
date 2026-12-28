import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { Ban } from "lucide-react";

export type DragPayload =
  | {
      kind: "ce-from-pool";
      ceId: number;
      name: string;
      face: string;
    }
  | {
      kind: "servant-from-pool";
      svtId: number;
      name: string;
      face: string;
    }
  | {
      kind: "team-slot";
      fromPos: number;
      label: string;
      face?: string;
    }
  | {
      kind: "team-servant";
      fromPos: number;
      svtId: number;
      name: string;
      face: string;
    }
  | {
      kind: "team-ce";
      fromPos: number;
      fromWhich: "ce1" | "ce2";
      fromSupport: boolean;
      ceId: number;
      name: string;
      face: string;
    };

export interface DropTargetInfo {
  kind: "team-slot" | "team-ce" | "team-servant";
  pos: number;
  which?: "ce1" | "ce2";
  isSupport: boolean;
  forbidden: boolean;
}

export interface DragDropHandlers {
  onDropCeToTeam?: (
    ceId: number,
    targetPos: number,
    targetWhich: "ce1" | "ce2"
  ) => void;
  onDropServantToTeam?: (svtId: number, targetPos: number) => void;
  onSwapTeamSlots?: (fromPos: number, toPos: number) => void;
  onSwapTeamServant?: (fromPos: number, toPos: number) => void;
  onSwapTeamCe?: (
    fromPos: number,
    fromWhich: "ce1" | "ce2",
    toPos: number,
    toWhich: "ce1" | "ce2"
  ) => void;
}

interface DragContextValue {
  activeDrag: DragPayload | null;
  hoverTarget: DropTargetInfo | null;
  beginPointerDrag: (payload: DragPayload, e: React.PointerEvent) => void;
  registerHandlers: (handlers: DragDropHandlers) => void;
}

const DragContext = createContext<DragContextValue>({
  activeDrag: null,
  hoverTarget: null,
  beginPointerDrag: () => {},
  registerHandlers: () => {},
});

export const useAppDrag = () => useContext(DragContext);

function detectDropTarget(
  clientX: number,
  clientY: number,
  payload: DragPayload
): DropTargetInfo | null {
  const els = document.elementsFromPoint(clientX, clientY);

  if (payload.kind === "team-servant") {
    let fallbackSlot: DropTargetInfo | null = null;
    for (const el of els) {
      const htmlEl = el as HTMLElement;
      const dropKind = htmlEl.dataset?.dropKind;
      if (!dropKind) continue;
      if (dropKind === "team-servant") {
        const pos = Number(htmlEl.dataset.dropPos);
        if (Number.isNaN(pos)) continue;
        return {
          kind: "team-servant",
          pos,
          isSupport: htmlEl.dataset.dropSupport === "true",
          forbidden: false,
        };
      }
      if (!fallbackSlot && dropKind === "team-slot") {
        const pos = Number(htmlEl.dataset.dropPos);
        if (!Number.isNaN(pos)) {
          fallbackSlot = {
            kind: "team-servant",
            pos,
            isSupport: htmlEl.dataset.dropSupport === "true",
            forbidden: false,
          };
        }
      }
    }
    return fallbackSlot;
  }

  if (payload.kind === "servant-from-pool") {
    let fallbackSlot: DropTargetInfo | null = null;
    for (const el of els) {
      const htmlEl = el as HTMLElement;
      const dropKind = htmlEl.dataset?.dropKind;
      if (!dropKind) continue;
      if (dropKind === "team-servant") {
        const pos = Number(htmlEl.dataset.dropPos);
        if (Number.isNaN(pos)) continue;
        return {
          kind: "team-servant",
          pos,
          isSupport: htmlEl.dataset.dropSupport === "true",
          forbidden: false,
        };
      }
      if (!fallbackSlot && dropKind === "team-slot") {
        const pos = Number(htmlEl.dataset.dropPos);
        if (!Number.isNaN(pos)) {
          fallbackSlot = {
            kind: "team-slot",
            pos,
            isSupport: htmlEl.dataset.dropSupport === "true",
            forbidden: false,
          };
        }
      }
    }
    return fallbackSlot;
  }

  for (const el of els) {
    const htmlEl = el as HTMLElement;
    const dropKind = htmlEl.dataset?.dropKind;
    if (!dropKind) continue;

    if (payload.kind === "team-slot" && dropKind === "team-slot") {
      const pos = Number(htmlEl.dataset.dropPos);
      if (Number.isNaN(pos)) continue;
      return {
        kind: "team-slot",
        pos,
        isSupport: htmlEl.dataset.dropSupport === "true",
        forbidden: false,
      };
    }

    if (
      (payload.kind === "ce-from-pool" || payload.kind === "team-ce") &&
      dropKind === "team-ce"
    ) {
      const pos = Number(htmlEl.dataset.dropPos);
      const which = htmlEl.dataset.dropWhich as "ce1" | "ce2";
      const isSupport = htmlEl.dataset.dropSupport === "true";
      if (Number.isNaN(pos) || (which !== "ce1" && which !== "ce2")) continue;
      // Support CE cannot be swapped with own servant CE, but Grand Support CE1 <-> CE2 swap is allowed
      const forbidden =
        payload.kind === "team-ce" &&
        (isSupport !== payload.fromSupport ||
          (isSupport && pos !== payload.fromPos));
      return {
        kind: "team-ce",
        pos,
        which,
        isSupport,
        forbidden,
      };
    }
  }
  return null;
}

export const AppDragProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [activeDrag, setActiveDrag] = useState<DragPayload | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [hoverTarget, setHoverTarget] = useState<DropTargetInfo | null>(null);

  const pendingRef = useRef<{
    payload: DragPayload;
    startX: number;
    startY: number;
    active: boolean;
  } | null>(null);

  const handlersRef = useRef<DragDropHandlers>({});
  const hoverRef = useRef<DropTargetInfo | null>(null);

  const registerHandlers = useCallback((h: DragDropHandlers) => {
    handlersRef.current = h;
  }, []);

  const beginPointerDrag = useCallback(
    (payload: DragPayload, e: React.PointerEvent) => {
      if (e.button !== 0) return;
      pendingRef.current = {
        payload,
        startX: e.clientX,
        startY: e.clientY,
        active: false,
      };
    },
    []
  );

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const p = pendingRef.current;
      if (!p) return;
      if (!p.active) {
        const dx = e.clientX - p.startX;
        const dy = e.clientY - p.startY;
        if (Math.hypot(dx, dy) < 6) return;
        p.active = true;
        window.getSelection?.()?.removeAllRanges();
        setActiveDrag(p.payload);
      }
      setCursor({ x: e.clientX, y: e.clientY });
      const target = detectDropTarget(e.clientX, e.clientY, p.payload);
      hoverRef.current = target;
      setHoverTarget(target);
    };

    const onUp = () => {
      const p = pendingRef.current;
      if (!p) return;
      if (p.active) {
        const target = hoverRef.current;
        if (target && !target.forbidden) {
          if (
            p.payload.kind === "ce-from-pool" &&
            target.kind === "team-ce" &&
            target.which
          ) {
            handlersRef.current.onDropCeToTeam?.(
              p.payload.ceId,
              target.pos,
              target.which
            );
          } else if (
            p.payload.kind === "servant-from-pool" &&
            (target.kind === "team-servant" || target.kind === "team-slot")
          ) {
            handlersRef.current.onDropServantToTeam?.(
              p.payload.svtId,
              target.pos
            );
          } else if (
            p.payload.kind === "team-slot" &&
            target.kind === "team-slot" &&
            p.payload.fromPos !== target.pos
          ) {
            handlersRef.current.onSwapTeamSlots?.(p.payload.fromPos, target.pos);
          } else if (
            p.payload.kind === "team-servant" &&
            target.kind === "team-servant" &&
            p.payload.fromPos !== target.pos
          ) {
            handlersRef.current.onSwapTeamServant?.(
              p.payload.fromPos,
              target.pos
            );
          } else if (
            p.payload.kind === "team-ce" &&
            target.kind === "team-ce" &&
            target.which &&
            !(
              p.payload.fromPos === target.pos &&
              p.payload.fromWhich === target.which
            )
          ) {
            handlersRef.current.onSwapTeamCe?.(
              p.payload.fromPos,
              p.payload.fromWhich,
              target.pos,
              target.which
            );
          }
        }
        // Suppress accidental click right after a drag completes
        const suppress = (ev: MouseEvent) => {
          ev.stopPropagation();
          ev.preventDefault();
        };
        window.addEventListener("click", suppress, { capture: true, once: true });
        setTimeout(() => {
          window.removeEventListener("click", suppress, { capture: true });
        }, 80);
      }
      pendingRef.current = null;
      hoverRef.current = null;
      setActiveDrag(null);
      setHoverTarget(null);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, []);

  return (
    <DragContext.Provider
      value={{ activeDrag, hoverTarget, beginPointerDrag, registerHandlers }}
    >
      {children}
      {activeDrag && (
        <div
          className="fixed z-[9999] pointer-events-none flex items-center gap-2 px-2.5 py-1.5 rounded-xl border shadow-2xl text-xs font-medium"
          style={{
            left: cursor.x + 14,
            top: cursor.y + 14,
            background: "var(--bg-panel-solid)",
            borderColor: hoverTarget?.forbidden
              ? "var(--status-danger)"
              : hoverTarget?.isSupport &&
                (activeDrag.kind === "servant-from-pool" ||
                  activeDrag.kind === "team-servant")
              ? "var(--accent-cyan-border)"
              : "var(--accent-gold-border)",
            color: "var(--text-primary)",
          }}
        >
          {"face" in activeDrag && activeDrag.face && (
            <img
              src={activeDrag.face}
              alt=""
              className="w-7 h-7 rounded border object-cover"
              style={{ borderColor: "var(--rarity-5)" }}
            />
          )}
          <div className="flex flex-col">
            <span className="max-w-[180px] truncate">
              {activeDrag.kind === "team-slot"
                ? `整槽换位：${activeDrag.label}`
                : activeDrag.kind === "team-servant"
                ? `仅换从者：${activeDrag.name}`
                : activeDrag.kind === "servant-from-pool"
                ? hoverTarget?.isSupport
                  ? `设为助战：${activeDrag.name}`
                  : `放入编队：${activeDrag.name}`
                : activeDrag.name}
            </span>
            {hoverTarget?.forbidden && (
              <span
                className="text-[10px] inline-flex items-center gap-0.5 font-semibold"
                style={{ color: "var(--status-danger)" }}
              >
                <Ban className="w-3 h-3" />
                助战礼装不可与自有从者互换
              </span>
            )}
          </div>
        </div>
      )}
    </DragContext.Provider>
  );
};
