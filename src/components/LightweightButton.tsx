import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Check, Feather, Minimize2, Power } from "lucide-react";

export type CloseBehavior = "exit" | "tray" | "lightweight";

const CLOSE_BEHAVIOR_CACHE_KEY = "fgo-close-behavior";

export function readCachedCloseBehavior(): CloseBehavior | null {
  try {
    const raw = localStorage.getItem(CLOSE_BEHAVIOR_CACHE_KEY);
    if (raw === "exit" || raw === "tray" || raw === "lightweight") {
      return raw;
    }
  } catch {}
  return null;
}

export function writeCachedCloseBehavior(val: CloseBehavior): void {
  try {
    localStorage.setItem(CLOSE_BEHAVIOR_CACHE_KEY, val);
  } catch {}
}

interface CloseBehaviorOption {
  value: CloseBehavior;
  shortLabel: string;
  shortDesc: string;
}

const QUICK_BEHAVIOR_OPTIONS: CloseBehaviorOption[] = [
  {
    value: "exit",
    shortLabel: "直接退出",
    shortDesc: "停代理并恢复直连",
  },
  {
    value: "tray",
    shortLabel: "最小化到托盘",
    shortDesc: "热保留界面，瞬开",
  },
  {
    value: "lightweight",
    shortLabel: "轻量模式",
    shortDesc: "销毁界面释放 WebView2 内存，后台继续抓包",
  },
];

interface LightweightButtonProps {
  className?: string;
  compact?: boolean;
}

export const LightweightButton: React.FC<LightweightButtonProps> = ({
  className = "",
  compact = false,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [behavior, setBehavior] = useState<CloseBehavior | null>(() =>
    readCachedCloseBehavior()
  );
  const [savingBehavior, setSavingBehavior] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const fetchBehavior = async () => {
    try {
      const current = await invoke<CloseBehavior>("get_close_behavior");
      if (
        current === "exit" ||
        current === "tray" ||
        current === "lightweight"
      ) {
        setBehavior(current);
        writeCachedCloseBehavior(current);
      }
    } catch (e) {
      console.error("get_close_behavior failed:", e);
    }
  };

  useEffect(() => {
    if (!menuOpen) return;
    fetchBehavior();

    const handlePointerDown = (ev: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(ev.target as Node)
      ) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setMenuOpen(false);
      }
    };

    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuOpen]);

  const handleEnterLightweight = async () => {
    if (busy) return;
    setMenuOpen(false);
    setBusy(true);
    try {
      await invoke("enter_lightweight_mode");
    } catch (e) {
      console.error("enter_lightweight_mode failed:", e);
    } finally {
      setBusy(false);
    }
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setMenuOpen((prev) => !prev);
  };

  const handleSelectBehavior = async (next: CloseBehavior) => {
    if (savingBehavior) return;
    setSavingBehavior(true);
    try {
      const saved = await invoke<CloseBehavior>("set_close_behavior", {
        behavior: next,
      });
      setBehavior(saved);
      writeCachedCloseBehavior(saved);
      setMenuOpen(false);
    } catch (e) {
      console.error("set_close_behavior failed:", e);
    } finally {
      setSavingBehavior(false);
    }
  };

  return (
    <div ref={containerRef} className={`relative inline-flex ${className}`}>
      <button
        type="button"
        disabled={busy}
        onClick={handleEnterLightweight}
        onContextMenu={handleContextMenu}
        title="点击立即进入轻量模式（销毁界面释放 WebView2 内存，后台继续抓包）；右键可快捷切换关闭窗口默认行为"
        className={
          compact
            ? "inline-flex items-center justify-center gap-[5px] h-[30px] rounded-[6px] px-[9px] text-[13.5px] leading-none font-medium transition-colors duration-150 cursor-pointer disabled:opacity-50 hover:bg-[var(--bg-subtle)] whitespace-nowrap"
            : "inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-medium transition-colors duration-150 cursor-pointer disabled:opacity-50 hover:bg-[var(--bg-control-hover)]"
        }
        style={
          compact
            ? {
                background: menuOpen ? "var(--accent-cyan-bg)" : "transparent",
                color: menuOpen ? "var(--accent-cyan)" : "var(--text-secondary)",
              }
            : {
                background: "var(--bg-control)",
                borderColor: menuOpen
                  ? "var(--accent-cyan-border)"
                  : "var(--border-subtle)",
                color: "var(--text-secondary)",
              }
        }
      >
        <Feather
          className={compact ? "w-[15px] h-[15px] shrink-0" : "w-3.5 h-3.5 shrink-0"}
          style={{ color: "var(--accent-cyan)" }}
        />
        <span>轻量</span>
      </button>

      {menuOpen && (
        <div
          role="menu"
          aria-label="轻量模式与关闭窗口快捷菜单"
          className="absolute right-0 top-full mt-1.5 z-50 w-56 rounded-xl chaldea-panel p-1.5 shadow-2xl anim-modal-pop"
        >
          <button
            type="button"
            role="menuitem"
            disabled={busy}
            onClick={handleEnterLightweight}
            className="w-full flex items-start gap-2 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer hover:bg-[var(--accent-cyan-bg)] disabled:opacity-50"
          >
            <Feather
              className="w-3.5 h-3.5 shrink-0 mt-0.5"
              style={{ color: "var(--accent-cyan)" }}
            />
            <div className="min-w-0">
              <div
                className="text-xs font-semibold leading-tight"
                style={{ color: "var(--accent-cyan)" }}
              >
                立即进入轻量模式
              </div>
              <div
                className="text-[10px] mt-0.5 leading-snug"
                style={{ color: "var(--text-muted)" }}
              >
                销毁界面释放 WebView2 内存，后台继续抓包
              </div>
            </div>
          </button>

          <div className="my-1.5 border-t chaldea-divider" />

          <div
            className="px-2.5 py-1 text-[10px] font-medium flex items-center gap-1"
            style={{ color: "var(--text-muted)" }}
          >
            <Power className="w-3 h-3 shrink-0" />
            <span>关闭窗口 (×) 默认行为</span>
          </div>

          <div className="space-y-0.5">
            {QUICK_BEHAVIOR_OPTIONS.map((opt) => {
              const active = behavior === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  disabled={savingBehavior}
                  onClick={() => handleSelectBehavior(opt.value)}
                  className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors cursor-pointer hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                  style={
                    active
                      ? {
                          background: "var(--accent-gold-bg)",
                        }
                      : undefined
                  }
                >
                  <div className="min-w-0">
                    <div
                      className="text-xs font-medium leading-tight flex items-center gap-1"
                      style={{
                        color: active
                          ? "var(--accent-gold)"
                          : "var(--text-primary)",
                      }}
                    >
                      {opt.value === "tray" && (
                        <Minimize2 className="w-3 h-3 shrink-0 opacity-80" />
                      )}
                      {opt.value === "lightweight" && (
                        <Feather className="w-3 h-3 shrink-0 opacity-80" />
                      )}
                      {opt.value === "exit" && (
                        <Power className="w-3 h-3 shrink-0 opacity-80" />
                      )}
                      <span>{opt.shortLabel}</span>
                    </div>
                    <div
                      className="text-[10px] mt-0.5 leading-snug"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {opt.shortDesc}
                    </div>
                  </div>
                  {active && (
                    <Check
                      className="w-3.5 h-3.5 shrink-0"
                      style={{ color: "var(--accent-gold)" }}
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
