import React, { useEffect, useMemo, useRef, useState } from "react";
import { Search, X, UserMinus, Sparkles } from "lucide-react";
import { EnrichedServant } from "../types";
import {
  CLASS_CN_FULL_MAP,
  CLASS_CN_MAP,
  getClassFilterKey,
  getClassFullLabel,
} from "../utils/bondCalc";
import { matchesServantSearch } from "../utils/fgoAliases";
import { resolveFgoImageUrl } from "../utils/imageUrl";
import { FgoClassIcon } from "./FgoIcons";
import { npCardStyle, npTargetShort } from "./ServantCard";

export interface ServantQuickPickerAnchor {
  pos: number;
  isSupport: boolean;
  currentSvtId: number | null;
  rect: { left: number; bottom: number; top: number; width: number };
}

interface ServantQuickPickerProps {
  anchor: ServantQuickPickerAnchor | null;
  servantMap: Map<number, EnrichedServant>;
  ownSlotPosBySvtId: Map<number, number>;
  onSelect: (pos: number, svtId: number) => void;
  onClear: (pos: number) => void;
  onClose: () => void;
}

const CLASS_TOKEN_MAP: Record<string, string> = (() => {
  const map: Record<string, string> = {};
  for (const [key, shortName] of Object.entries(CLASS_CN_MAP)) {
    map[key.toLowerCase()] = key;
    map[shortName] = key;
    map[`${shortName}阶`] = key;
  }
  for (const [key, fullName] of Object.entries(CLASS_CN_FULL_MAP)) {
    map[fullName] = key;
  }
  map["反兽"] = "beast";
  map["unbeast"] = "beast";
  map["mooncancer"] = "moonCancer";
  map["alterego"] = "alterEgo";
  map["mc"] = "moonCancer";
  map["ae"] = "alterEgo";
  return map;
})();

function matchQuickToken(s: EnrichedServant, rawToken: string): boolean {
  const token = rawToken.trim().toLowerCase();
  if (!token) return true;
  const clsBucket = CLASS_TOKEN_MAP[token];
  if (clsBucket && getClassFilterKey(s.master.className) === clsBucket) {
    return true;
  }
  if (token === "15绊" || token === "满15" || token === "满绊") {
    return s.bondRank >= 15;
  }
  return matchesServantSearch(s.master, token);
}

export const ServantQuickPicker: React.FC<ServantQuickPickerProps> = ({
  anchor,
  servantMap,
  ownSlotPosBySvtId,
  onSelect,
  onClear,
  onClose,
}) => {
  const [query, setQuery] = useState("");
  const [onlyOwned, setOnlyOwned] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!anchor) return;
    setQuery("");
    // Support slots search full codex by default; own slots default to showing owned first (without hiding unowned)
    setOnlyOwned(false);
    setActiveIdx(0);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  }, [anchor?.pos, anchor?.isSupport]);

  useEffect(() => {
    if (!anchor) return;
    const onMouseDown = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [anchor, onClose]);

  const allServants = useMemo(() => Array.from(servantMap.values()), [servantMap]);
  const hasAnyOwned = useMemo(
    () => allServants.some((s) => s.owned),
    [allServants]
  );

  const candidates = useMemo(() => {
    if (!anchor) return [];
    const tokens = query
      .trim()
      .split(/\s+/)
      .filter(Boolean);

    const matched = allServants.filter((s) => {
      if (onlyOwned && hasAnyOwned && !s.owned) return false;
      if (tokens.length === 0) return true;
      return tokens.every((tk) => matchQuickToken(s, tk));
    });

    const qLower = query.trim().toLowerCase();
    matched.sort((a, b) => {
      // Exact name / alias prefix match floats to top when searching
      if (qLower) {
        const aExact =
          a.master.name.toLowerCase() === qLower ||
          a.master.cnName.toLowerCase() === qLower;
        const bExact =
          b.master.name.toLowerCase() === qLower ||
          b.master.cnName.toLowerCase() === qLower;
        if (aExact !== bExact) return aExact ? -1 : 1;

        const aStarts = a.master.name.toLowerCase().startsWith(qLower);
        const bStarts = b.master.name.toLowerCase().startsWith(qLower);
        if (aStarts !== bStarts) return aStarts ? -1 : 1;
      }

      // Own slot prioritizes owned servants; support slot prioritizes high rarity & owned
      if (!anchor.isSupport && hasAnyOwned && a.owned !== b.owned) {
        return a.owned ? -1 : 1;
      }
      if (anchor.isSupport) {
        if (a.master.rarity !== b.master.rarity) {
          return b.master.rarity - a.master.rarity;
        }
        if (a.owned !== b.owned) return a.owned ? -1 : 1;
      } else {
        if (a.master.rarity !== b.master.rarity) {
          return b.master.rarity - a.master.rarity;
        }
      }
      return b.master.collectionNo - a.master.collectionNo;
    });

    return matched.slice(0, 60);
  }, [anchor, allServants, query, onlyOwned, hasAnyOwned]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query, onlyOwned, anchor?.pos]);

  useEffect(() => {
    const el = itemRefs.current[activeIdx];
    if (el) {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [activeIdx]);

  if (!anchor) return null;

  const panelW = Math.min(360, window.innerWidth - 20);
  const clampedLeft = Math.max(
    10,
    Math.min(anchor.rect.left, window.innerWidth - panelW - 10)
  );
  const spaceBelow = window.innerHeight - anchor.rect.bottom;
  const openAbove = spaceBelow < 320 && anchor.rect.top > spaceBelow;
  const topPos = openAbove
    ? Math.max(10, anchor.rect.top - Math.min(410, anchor.rect.top - 10))
    : Math.min(anchor.rect.bottom + 6, window.innerHeight - 120);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIdx((i) => Math.min(candidates.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = candidates[activeIdx];
      if (target) {
        onSelect(anchor.pos, target.master.id);
        onClose();
      }
    }
  };

  return (
    <div
      ref={panelRef}
      style={{
        position: "fixed",
        left: clampedLeft,
        top: topPos,
        width: panelW,
        background: "var(--bg-panel-solid)",
        borderColor: anchor.isSupport
          ? "var(--accent-cyan-border)"
          : "var(--accent-gold-border)",
        zIndex: 60,
      }}
      className="rounded-2xl border shadow-2xl overflow-hidden flex flex-col anim-modal-pop"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* Header */}
      <div
        className="px-3 py-2 border-b chaldea-divider flex items-center justify-between gap-2"
        style={{ background: "var(--bg-control)" }}
      >
        <div
          className="text-xs font-semibold flex items-center gap-1.5"
          style={{
            color: anchor.isSupport ? "var(--accent-cyan)" : "var(--accent-gold)",
          }}
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>
            {anchor.pos + 1} 号位快选{anchor.isSupport ? "助战从者" : "从者"}
          </span>
        </div>
        <div className="flex items-center gap-1">
          {anchor.currentSvtId !== null && (
            <button
              type="button"
              onClick={() => {
                onClear(anchor.pos);
                onClose();
              }}
              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[11px] font-medium cursor-pointer hover:brightness-110"
              style={{
                background: "var(--status-danger-bg)",
                color: "var(--status-danger)",
              }}
            >
              <UserMinus className="w-3 h-3" />
              卸下
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="p-0.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
            title="关闭 (Esc)"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Search Input & Scope Toggle */}
      <div className="p-2.5 border-b chaldea-divider space-y-1.5">
        <div className="relative">
          <Search
            className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2"
            style={{ color: "var(--text-muted)" }}
          />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="搜真名 / 黑话(C呆、杀狐) / 空格加职阶(如 呆毛 术)..."
            className="w-full rounded-lg chaldea-input pl-8 pr-7 py-1.5 text-xs"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 text-[10px]">
          <span style={{ color: "var(--text-muted)" }}>
            {anchor.isSupport
              ? "全图鉴直搜（含15绊/未持有）· ↑↓回车填入"
              : "绕过主列表筛选 · 支持「名 职阶」区分同位体"}
          </span>
          {hasAnyOwned && (
            <button
              type="button"
              onClick={() => setOnlyOwned((v) => !v)}
              className="px-1.5 py-0.5 rounded border shrink-0 cursor-pointer transition-colors"
              style={
                onlyOwned
                  ? {
                      background: "var(--accent-gold-bg)",
                      borderColor: "var(--accent-gold-border)",
                      color: "var(--accent-gold)",
                      fontWeight: 600,
                    }
                  : {
                      background: "var(--bg-control)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }
              }
            >
              仅已持有
            </button>
          )}
        </div>
      </div>

      {/* Candidate List (Portrait + Class Icon + Full Name + NP + Bond/Ownership) */}
      <div className="max-h-[300px] overflow-y-auto p-1.5 space-y-1">
        {candidates.length === 0 ? (
          <div
            className="py-10 text-center text-xs"
            style={{ color: "var(--text-muted)" }}
          >
            未找到匹配从者（试试黑话或「名字 职阶」如 贞德 仇）
          </div>
        ) : (
          candidates.map((s, idx) => {
            const isHighlighted = idx === activeIdx;
            const isCurrent = anchor.currentSvtId === s.master.id;
            const otherOwnPos =
              !anchor.isSupport ? ownSlotPosBySvtId.get(s.master.id) : undefined;
            const npForm = s.master.npForms?.[0];
            const classFull = getClassFullLabel(s.master.className);
            const bondColor =
              s.bondCategory === "max15"
                ? "var(--accent-gold)"
                : s.bondCategory === "capped"
                ? "var(--status-danger)"
                : "var(--accent-cyan)";

            return (
              <button
                key={s.master.id}
                ref={(el) => {
                  itemRefs.current[idx] = el;
                }}
                type="button"
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => {
                  onSelect(anchor.pos, s.master.id);
                  onClose();
                }}
                className={`w-full text-left rounded-xl px-2 py-1.5 flex items-center gap-2 border transition-colors cursor-pointer ${
                  hasAnyOwned && !s.owned && !anchor.isSupport ? "opacity-75" : ""
                }`}
                style={{
                  background: isHighlighted
                    ? anchor.isSupport
                      ? "var(--accent-cyan-bg)"
                      : "var(--accent-gold-bg)"
                    : "transparent",
                  borderColor: isHighlighted
                    ? anchor.isSupport
                      ? "var(--accent-cyan-border)"
                      : "var(--accent-gold-border)"
                    : isCurrent
                    ? "var(--border-strong)"
                    : "transparent",
                }}
              >
                <img
                  src={resolveFgoImageUrl(s.master.face)}
                  alt={s.master.name}
                  loading="lazy"
                  draggable={false}
                  className="w-9 h-9 rounded-lg border object-cover shrink-0"
                  style={{
                    borderColor:
                      s.master.rarity >= 5
                        ? "var(--rarity-5)"
                        : s.master.rarity === 4
                        ? "var(--rarity-4)"
                        : "var(--rarity-3)",
                  }}
                />

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1 min-w-0">
                    <FgoClassIcon
                      classNameName={s.master.className}
                      size="w-3.5 h-3.5"
                      alt={classFull}
                    />
                    <span
                      className="text-xs font-semibold truncate"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {s.master.name}
                    </span>
                    <span
                      className="text-[10px] shrink-0"
                      style={{ color: "var(--accent-gold)" }}
                    >
                      ★{s.master.rarity}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 mt-0.5 text-[10px] leading-tight">
                    <span style={{ color: "var(--text-secondary)" }}>
                      {classFull}
                    </span>
                    {npForm && (
                      <span
                        className="font-semibold"
                        style={{ color: npCardStyle(npForm.card).text }}
                      >
                        {npCardStyle(npForm.card).short}
                        {npTargetShort(npForm.targetType)}
                      </span>
                    )}
                    {s.master.serverStatus === "jp_only" && (
                      <span
                        className="px-1 rounded font-semibold"
                        style={{
                          background: "var(--status-np-bg)",
                          color: "var(--status-np)",
                        }}
                      >
                        日服
                      </span>
                    )}
                    {otherOwnPos !== undefined && otherOwnPos !== anchor.pos && (
                      <span
                        className="px-1 rounded"
                        style={{
                          background: "var(--status-warn-bg)",
                          color: "var(--status-warn)",
                        }}
                      >
                        已在{otherOwnPos + 1}号位
                      </span>
                    )}
                  </div>
                </div>

                <div className="text-right shrink-0 tabular-nums text-[10px] leading-tight">
                  {hasAnyOwned ? (
                    s.owned ? (
                      <>
                        <div
                          className="font-semibold"
                          style={{ color: "var(--text-primary)" }}
                        >
                          {s.bestOwned?.npLv ?? 1}宝
                        </div>
                        <div className="font-medium mt-0.5" style={{ color: bondColor }}>
                          绊{s.bondRank}/{s.bondCap}
                        </div>
                      </>
                    ) : (
                      <span style={{ color: "var(--text-muted)" }}>未持有</span>
                    )
                  ) : (
                    <span style={{ color: "var(--text-muted)" }}>
                      C{s.master.cost}
                    </span>
                  )}
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
};
