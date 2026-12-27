import { useCallback, useEffect, useState } from "react";

export type UiScaleLevel = 100 | 110 | 120;

export const UI_SCALE_STORAGE_KEY = "fgo-ui-scale";
const UI_SCALE_EVENT = "fgo-ui-scale-change";

export const UI_SCALE_OPTIONS: ReadonlyArray<{
  value: UiScaleLevel;
  label: string;
  shortLabel: string;
}> = [
  { value: 100, label: "100% 标准", shortLabel: "100%" },
  { value: 110, label: "110% 舒适", shortLabel: "110%" },
  { value: 120, label: "120% 大字", shortLabel: "120%" },
];

function isValidUiScale(v: unknown): v is UiScaleLevel {
  return v === 100 || v === 110 || v === 120;
}

export function getStoredUiScale(): UiScaleLevel {
  if (typeof window === "undefined") return 100;
  try {
    const raw = window.localStorage.getItem(UI_SCALE_STORAGE_KEY);
    if (!raw) return 100;
    const parsed = Number(raw);
    if (isValidUiScale(parsed)) return parsed;
  } catch {
    // ignore storage errors
  }
  return 100;
}

/**
 * Apply UI scale via root `html { font-size }` and CSS custom properties.
 * Avoids CSS `zoom` so `100vh` layouts, `position: fixed`, and
 * `document.elementsFromPoint(clientX, clientY)` pointer drag coordinates stay 100% exact.
 */
export function applyUiScale(scale: UiScaleLevel): void {
  const safeScale: UiScaleLevel = isValidUiScale(scale) ? scale : 100;

  if (typeof document !== "undefined") {
    const root = document.documentElement;
    root.style.fontSize = `${safeScale}%`;
    root.dataset.uiScale = String(safeScale);
    root.style.setProperty("--ui-scale", String(safeScale / 100));
  }

  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(UI_SCALE_STORAGE_KEY, String(safeScale));
    } catch {
      // ignore storage errors
    }
    window.dispatchEvent(
      new CustomEvent<UiScaleLevel>(UI_SCALE_EVENT, { detail: safeScale })
    );
  }
}

export function useUiScale() {
  const [scale, setScaleState] = useState<UiScaleLevel>(() =>
    getStoredUiScale()
  );

  useEffect(() => {
    applyUiScale(scale);
  }, [scale]);

  useEffect(() => {
    const onCustom = (e: Event) => {
      const next = (e as CustomEvent<UiScaleLevel>).detail;
      if (isValidUiScale(next)) {
        setScaleState((prev) => (prev === next ? prev : next));
      }
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key !== UI_SCALE_STORAGE_KEY) return;
      const next = getStoredUiScale();
      setScaleState((prev) => (prev === next ? prev : next));
    };
    window.addEventListener(UI_SCALE_EVENT, onCustom);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(UI_SCALE_EVENT, onCustom);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const setScale = useCallback((next: UiScaleLevel) => {
    setScaleState(next);
    applyUiScale(next);
  }, []);

  const cycleScale = useCallback(() => {
    const idx = UI_SCALE_OPTIONS.findIndex((o) => o.value === scale);
    const next = UI_SCALE_OPTIONS[(idx + 1) % UI_SCALE_OPTIONS.length].value;
    setScale(next);
  }, [scale, setScale]);

  return {
    scale,
    setScale,
    cycleScale,
    options: UI_SCALE_OPTIONS,
  };
}
