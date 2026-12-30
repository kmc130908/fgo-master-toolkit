import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import {
  CheckCircle2,
  ClipboardPaste,
  Copy,
  Eraser,
  Scissors,
  TextSelect,
} from "lucide-react";

export type ContextMenuTone = "default" | "gold" | "cyan" | "warn" | "danger";

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: React.ReactNode;
  shortcut?: string;
  tone?: ContextMenuTone;
  disabled?: boolean;
  dividerBefore?: boolean;
  onSelect: () => void | Promise<void>;
}

interface MenuState {
  x: number;
  y: number;
  title?: string;
  items: ContextMenuItem[];
}

interface ContextMenuApi {
  openContextMenu: (
    e: React.MouseEvent | MouseEvent,
    items: ContextMenuItem[],
    title?: string
  ) => void;
  closeContextMenu: () => void;
  showMenuToast: (text: string) => void;
}

const ContextMenuCtx = createContext<ContextMenuApi>({
  openContextMenu: () => {},
  closeContextMenu: () => {},
  showMenuToast: () => {},
});

export const useContextMenu = () => useContext(ContextMenuCtx);

let globalContextMenuOpenFlag = false;

/** Synchronously check whether the global custom context menu is currently open (for Escape priority). */
export function isGlobalContextMenuOpen(): boolean {
  return globalContextMenuOpenFlag;
}

function isEditableTextElement(
  el: HTMLElement | null
): el is HTMLInputElement | HTMLTextAreaElement {
  if (!el) return false;
  if (el.tagName === "TEXTAREA") return true;
  if (el.tagName === "INPUT") {
    const type = ((el as HTMLInputElement).type || "text").toLowerCase();
    return [
      "text",
      "search",
      "url",
      "tel",
      "email",
      "number",
      "password",
    ].includes(type);
  }
  return false;
}

function setReactInputValue(
  el: HTMLInputElement | HTMLTextAreaElement,
  nextValue: string
) {
  const proto =
    el.tagName === "TEXTAREA"
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) {
    setter.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

function sanitizeFileName(raw: string): string {
  return raw.replace(/[\\/:*?"<>|]+/g, "_").trim() || "fgo_image";
}

/**
 * Fetch an image (including local `fgoimg://` protocol URLs) and convert it into a PNG Blob
 * via an offscreen canvas so clipboard copy works reliably across PNG/WebP/JPEG sources.
 */
async function imageUrlToPngBlob(url: string): Promise<Blob> {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const rawBlob = await resp.blob();
  if (rawBlob.type === "image/png") return rawBlob;

  const bmpUrl = URL.createObjectURL(rawBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("图像解码失败"));
      el.src = bmpUrl;
    });
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 初始化失败");
    ctx.drawImage(img, 0, 0);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("PNG 编码失败"))),
        "image/png"
      );
    });
  } finally {
    URL.revokeObjectURL(bmpUrl);
  }
}

export async function copyImageUrlToClipboard(url: string): Promise<void> {
  const pngBlob = await imageUrlToPngBlob(url);
  if (
    typeof ClipboardItem !== "undefined" &&
    navigator.clipboard &&
    typeof navigator.clipboard.write === "function"
  ) {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
    return;
  }
  throw new Error("当前环境不支持复制图片到剪贴板");
}

export async function saveImageUrlToDisk(
  url: string,
  suggestedBaseName: string
): Promise<boolean> {
  const cleanName = `${sanitizeFileName(suggestedBaseName)}.png`;
  // Convert to real PNG via canvas when needed so saved `.png` files always match their extension
  const pngBlob = await imageUrlToPngBlob(url);
  const buf = await pngBlob.arrayBuffer();
  const bytes = Array.from(new Uint8Array(buf));

  try {
    const targetPath = await save({
      title: "保存高清立绘 / 卡面",
      defaultPath: cleanName,
      filters: [{ name: "PNG 图片", extensions: ["png"] }],
    });
    if (!targetPath) return false;
    await invoke("save_image_file", { targetPath, data: bytes });
    return true;
  } catch (err) {
    // Graceful fallback if running against an older debug binary before save_image_file is compiled
    const msg = String(err);
    if (msg.includes("not found") || msg.includes("unknown command")) {
      const blobUrl = URL.createObjectURL(pngBlob);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = cleanName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);
      return true;
    }
    throw err;
  }
}

function toneColor(tone?: ContextMenuTone): string {
  switch (tone) {
    case "gold":
      return "var(--accent-gold)";
    case "cyan":
      return "var(--accent-cyan)";
    case "warn":
      return "var(--status-warn)";
    case "danger":
      return "var(--status-danger)";
    default:
      return "var(--text-primary)";
  }
}

export const GlobalContextMenuProvider: React.FC<{
  children: React.ReactNode;
}> = ({ children }) => {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({
    left: 0,
    top: 0,
  });
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    globalContextMenuOpenFlag = menu !== null;
    return () => {
      globalContextMenuOpenFlag = false;
    };
  }, [menu]);

  const showMenuToast = useCallback((text: string) => {
    setToast(text);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 2200);
  }, []);

  const closeContextMenu = useCallback(() => {
    globalContextMenuOpenFlag = false;
    setMenu(null);
  }, []);

  const openContextMenu = useCallback(
    (
      e: React.MouseEvent | MouseEvent,
      items: ContextMenuItem[],
      title?: string
    ) => {
      e.preventDefault();
      e.stopPropagation();
      if (items.length === 0) {
        globalContextMenuOpenFlag = false;
        setMenu(null);
        return;
      }
      globalContextMenuOpenFlag = true;
      setMenu({ x: e.clientX, y: e.clientY, items, title });
      setPos({ left: e.clientX, top: e.clientY });
    },
    []
  );

  // Auto-clamp rendered menu inside viewport bounds
  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    const pad = 8;
    const maxX = Math.max(pad, window.innerWidth - rect.width - pad);
    const maxY = Math.max(pad, window.innerHeight - rect.height - pad);
    setPos({
      left: Math.max(pad, Math.min(menu.x, maxX)),
      top: Math.max(pad, Math.min(menu.y, maxY)),
    });
  }, [menu]);

  // Close menu on outside click, Escape, scroll, blur, or resize
  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && menuRef.current.contains(e.target as Node)) return;
      setMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setMenu(null);
      }
    };
    const onDismiss = () => setMenu(null);
    window.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onDismiss, true);
    window.addEventListener("resize", onDismiss);
    window.addEventListener("blur", onDismiss);
    return () => {
      window.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onDismiss, true);
      window.removeEventListener("resize", onDismiss);
      window.removeEventListener("blur", onDismiss);
    };
  }, [menu]);

  // Global document-level contextmenu interceptor: replaces browser menu with native Chaldea edit menu or clean silence
  useEffect(() => {
    const onDocumentContextMenu = (e: MouseEvent) => {
      // Respect local custom context menus (TeamDrawer, CeCodexPage, ServantFilterSidebar, ServantCard, Portraits, etc.)
      if (e.defaultPrevented) return;
      e.preventDefault();

      const target = e.target as HTMLElement | null;

      // 1. Text inputs & textareas -> sleek native Cut / Copy / Paste / Select All / Clear menu
      if (isEditableTextElement(target)) {
        const el = target;
        const canEdit = !el.readOnly && !el.disabled;
        const start = el.selectionStart ?? 0;
        const end = el.selectionEnd ?? 0;
        const selected = el.value.slice(start, end);
        const hasVal = el.value.length > 0;

        const items: ContextMenuItem[] = [];
        if (canEdit) {
          items.push({
            id: "cut",
            label: "剪切",
            shortcut: "Ctrl+X",
            icon: <Scissors className="w-3.5 h-3.5" />,
            disabled: !selected,
            onSelect: async () => {
              if (!selected) return;
              try {
                await navigator.clipboard.writeText(selected);
              } catch {}
              const nextVal = el.value.slice(0, start) + el.value.slice(end);
              setReactInputValue(el, nextVal);
              el.focus();
              try {
                el.setSelectionRange(start, start);
              } catch {}
            },
          });
        }
        items.push({
          id: "copy",
          label: "复制",
          shortcut: "Ctrl+C",
          icon: <Copy className="w-3.5 h-3.5" />,
          disabled: !selected,
          onSelect: async () => {
            if (!selected) return;
            try {
              await navigator.clipboard.writeText(selected);
              showMenuToast("已复制选中内容");
            } catch {}
          },
        });
        if (canEdit) {
          items.push({
            id: "paste",
            label: "粘贴",
            shortcut: "Ctrl+V",
            icon: <ClipboardPaste className="w-3.5 h-3.5" />,
            onSelect: async () => {
              try {
                const clip = await navigator.clipboard.readText();
                const nextVal =
                  el.value.slice(0, start) + clip + el.value.slice(end);
                setReactInputValue(el, nextVal);
                el.focus();
                const caret = start + clip.length;
                try {
                  el.setSelectionRange(caret, caret);
                } catch {}
              } catch {
                showMenuToast("读取剪贴板失败，请尝试 Ctrl+V");
              }
            },
          });
        }
        items.push({
          id: "select-all",
          label: "全选",
          shortcut: "Ctrl+A",
          icon: <TextSelect className="w-3.5 h-3.5" />,
          disabled: !hasVal,
          dividerBefore: true,
          onSelect: () => {
            el.focus();
            el.select();
          },
        });
        if (canEdit && hasVal) {
          items.push({
            id: "clear",
            label: "清空",
            icon: <Eraser className="w-3.5 h-3.5" />,
            tone: "warn",
            onSelect: () => {
              setReactInputValue(el, "");
              el.focus();
            },
          });
        }

        setMenu({ x: e.clientX, y: e.clientY, items });
        setPos({ left: e.clientX, top: e.clientY });
        return;
      }

      // 2. Non-input selected text -> sleek "复制选中文本"
      const selText = window.getSelection?.()?.toString().trim() ?? "";
      if (selText.length > 0) {
        setMenu({
          x: e.clientX,
          y: e.clientY,
          items: [
            {
              id: "copy-selection",
              label: "复制选中文本",
              shortcut: "Ctrl+C",
              icon: <Copy className="w-3.5 h-3.5" />,
              tone: "gold",
              onSelect: async () => {
                try {
                  await navigator.clipboard.writeText(selText);
                  showMenuToast("已复制选中文本");
                } catch {}
              },
            },
          ],
        });
        setPos({ left: e.clientX, top: e.clientY });
        return;
      }

      // 3. Anywhere else -> silently suppress browser menu (and close any previously open custom menu)
      setMenu(null);
    };

    document.addEventListener("contextmenu", onDocumentContextMenu);
    return () => {
      document.removeEventListener("contextmenu", onDocumentContextMenu);
    };
  }, [showMenuToast]);

  return (
    <ContextMenuCtx.Provider
      value={{ openContextMenu, closeContextMenu, showMenuToast }}
    >
      {children}

      {menu &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            onContextMenu={(e) => e.preventDefault()}
            className="fixed z-[200] min-w-[172px] max-w-[240px] rounded-xl border shadow-2xl py-1 text-xs backdrop-blur-md anim-soft-fade"
            style={{
              left: pos.left,
              top: pos.top,
              background: "var(--bg-panel-solid)",
              borderColor: "var(--border-strong)",
            }}
          >
            {menu.title && (
              <div
                className="px-3 py-1.5 text-[11px] font-semibold truncate border-b chaldea-divider"
                style={{ color: "var(--accent-gold)" }}
                title={menu.title}
              >
                {menu.title}
              </div>
            )}
            {menu.items.map((item) => (
              <React.Fragment key={item.id}>
                {item.dividerBefore && (
                  <div className="my-1 border-t chaldea-divider" />
                )}
                <button
                  type="button"
                  role="menuitem"
                  disabled={item.disabled}
                  onClick={() => {
                    if (item.disabled) return;
                    setMenu(null);
                    void item.onSelect();
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center justify-between gap-3 transition-colors hover:bg-[var(--bg-subtle)] disabled:opacity-35 cursor-pointer disabled:cursor-default"
                  style={{ color: toneColor(item.tone) }}
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    {item.icon && (
                      <span className="shrink-0 opacity-90">{item.icon}</span>
                    )}
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.shortcut && (
                    <span
                      className="text-[10px] font-mono shrink-0"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {item.shortcut}
                    </span>
                  )}
                </button>
              </React.Fragment>
            ))}
          </div>,
          document.body
        )}

      {toast &&
        createPortal(
          <div
            role="status"
            aria-live="polite"
            className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[210] pointer-events-none px-3 py-1.5 rounded-xl border shadow-xl text-xs font-medium flex items-center gap-1.5 backdrop-blur-md anim-modal-pop"
            style={{
              background: "var(--bg-panel-solid)",
              borderColor: "var(--accent-gold-border)",
              color: "var(--text-primary)",
            }}
          >
            <CheckCircle2
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--status-safe)" }}
            />
            <span>{toast}</span>
          </div>,
          document.body
        )}
    </ContextMenuCtx.Provider>
  );
};
