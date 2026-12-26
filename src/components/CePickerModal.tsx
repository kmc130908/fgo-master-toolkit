import React, { useEffect, useMemo, useState } from "react";
import { Search, X, Pin, Sparkles, Ban } from "lucide-react";
import { CeHolding, MasterEquip } from "../types";
import {
  collapseCommemorativeCes,
  formatPercent,
  getMaxOwnCeCopies,
} from "../utils/bondCalc";
import { matchesCeSearch } from "../utils/fgoAliases";
import { resolveFgoImageUrl } from "../utils/imageUrl";
import { LoadMoreBar } from "./LoadMoreBar";

interface CePickerModalProps {
  isOpen: boolean;
  title: string;
  selectedCeId: number | null;
  equips: MasterEquip[];
  favoriteCeIds: number[];
  traitNames: Record<string, string>;
  formatTraitLabel: (t: string) => string;
  targetIsSupport?: boolean;
  otherOwnSlotLabels?: Map<number, string[]>;
  ceHoldingMap?: Map<number, CeHolding>;
  onSelect: (ceId: number | null) => void;
  onClose: () => void;
}

export const CePickerModal: React.FC<CePickerModalProps> = ({
  isOpen,
  title,
  selectedCeId,
  equips,
  favoriteCeIds,
  formatTraitLabel,
  targetIsSupport = false,
  otherOwnSlotLabels,
  ceHoldingMap,
  onSelect,
  onClose,
}) => {
  const [tab, setTab] = useState<"quick" | "bond" | "event" | "all">("quick");
  const [search, setSearch] = useState("");
  const [displayLimit, setDisplayLimit] = useState(120);
  const favSet = useMemo(() => new Set(favoriteCeIds), [favoriteCeIds]);

  useEffect(() => {
    setDisplayLimit(120);
  }, [tab, search]);

  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    const raw = equips.filter((ce) => {
      if (ce.isServantBondCe) return false;
      if (q && !matchesCeSearch(ce, q)) return false;
      if (tab === "quick") {
        return favSet.has(ce.id) || (ce.isBondCe && !ce.isEventLimited);
      }
      if (tab === "bond") {
        return ce.isBondCe && !ce.isEventLimited;
      }
      if (tab === "event") {
        return ce.isBondCe && ce.isEventLimited;
      }
      return true;
    });

    // Deduplicate commemorative bond CE families (英灵极点 / 英灵逢魔 / 英灵肖像) in bond/quick tabs
    const base =
      tab === "quick" || tab === "bond" ? collapseCommemorativeCes(raw) : raw;

    if (tab === "quick" || tab === "bond") {
      base.sort((a, b) => {
        const score = (c: MasterEquip) => {
          if (tab === "quick" && favSet.has(c.id)) return 0;
          if (c.bonusType === "trait" && c.bonusValue >= 0.19) return 1;
          if (c.bonusType === "universal" && c.bonusValue >= 0.09) return 2;
          if (c.supportBonus >= 0.14) return 2;
          if (c.flatBonus >= 50) return 3;
          if (c.bonusType === "universal" && c.bonusValue >= 0.04) return 4;
          return 5;
        };
        return score(a) - score(b);
      });
    }
    return base;
  }, [equips, favSet, tab, search]);

  if (!isOpen) return null;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4 anim-backdrop"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl rounded-2xl chaldea-panel shadow-2xl overflow-hidden flex flex-col h-[min(680px,82vh)] anim-modal-pop"
      >
        <div className="px-4 py-3 border-b chaldea-divider flex items-center justify-between">
          <div className="text-sm font-semibold flex items-center gap-1.5" style={{ color: "var(--accent-gold)" }}>
            <Sparkles className="w-4 h-4" />
            {title}
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => {
                onSelect(null);
                onClose();
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs transition-colors duration-150"
              style={{
                background: "var(--status-danger-bg)",
                color: "var(--status-danger)",
              }}
            >
              <Ban className="w-3.5 h-3.5" />
              清空礼装
            </button>
            <button
              onClick={onClose}
              className="p-1 rounded-lg hover:bg-[var(--bg-subtle)]"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Tabs & Search */}
        <div className="px-4 py-2.5 border-b chaldea-divider flex flex-wrap items-center justify-between gap-2" style={{ background: "var(--bg-control)" }}>
          <div className="flex items-center gap-1 text-xs">
            {(
              [
                ["quick", `常用 & 常驻羁绊 (${favoriteCeIds.length}自选)`],
                ["bond", "常驻羁绊礼装"],
                ["event", "活动限定羁绊"],
                ["all", "全部礼装"],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                onClick={() => setTab(k)}
                className="px-2.5 py-1 rounded-lg transition-colors duration-150 font-medium"
                style={
                  tab === k
                    ? {
                        background: "var(--accent-gold-bg)",
                        color: "var(--accent-gold)",
                        border: "1px solid var(--accent-gold-border)",
                      }
                    : {
                        color: "var(--text-secondary)",
                        border: "1px solid transparent",
                      }
                }
              >
                {lbl}
              </button>
            ))}
          </div>

          <div className="relative w-52">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-2" style={{ color: "var(--text-muted)" }} />
            <input
              type="text"
              autoFocus
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜礼装名 / 黑话(黑杯、宝石、午餐) / 效果..."
              className="w-full rounded-lg chaldea-input pl-8 pr-2.5 py-1 text-xs"
            />
          </div>
        </div>

        {/* Visual CE Grid (fixed container height; align cards to top without stretching) */}
        <div className="p-3 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-2 flex-1 content-start">
          {list.length === 0 ? (
            <div
              className="col-span-full py-16 text-center text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              未找到匹配的礼装（可切换「全部礼装」或尝试简称如：黑杯、宝石、午餐、2030）
            </div>
          ) : null}
          {list.slice(0, displayLimit).map((ce) => {
            const active = selectedCeId === ce.id;
            const isFav = favSet.has(ce.id);
            const traitHint = ce.triggerTraitGroups
              .map((g) => g.map(formatTraitLabel).join("且"))
              .join(" / ");
            const holding = ceHoldingMap?.get(ce.id);
            const maxOwnCopies = getMaxOwnCeCopies(ce, holding);
            const otherSlots = !targetIsSupport
              ? otherOwnSlotLabels?.get(ce.id) ?? []
              : [];
            const atOwnLimit =
              !targetIsSupport && otherSlots.length >= maxOwnCopies;

            return (
              <button
                key={ce.id}
                onClick={() => {
                  onSelect(ce.id);
                  onClose();
                }}
                className="text-left rounded-xl p-2 flex items-start gap-2.5 transition-colors duration-150 border"
                style={{
                  background: active
                    ? "var(--accent-gold-bg)"
                    : atOwnLimit
                    ? "var(--bg-control)"
                    : "var(--bg-card)",
                  borderColor: active
                    ? "var(--accent-gold-border)"
                    : atOwnLimit
                    ? "var(--status-warn)"
                    : "var(--border-subtle)",
                }}
              >
                <img
                  src={resolveFgoImageUrl(ce.face)}
                  alt={ce.name}
                  loading="lazy"
                  className="w-12 h-12 rounded-lg border object-cover shrink-0"
                  style={{ borderColor: "var(--rarity-5)" }}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs font-semibold truncate" style={{ color: "var(--text-primary)" }}>
                      {ce.name}
                    </span>
                    <span className="text-[11px] shrink-0" style={{ color: "var(--text-muted)" }}>
                      C{ce.cost}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1 mt-0.5">
                    {isFav && (
                      <span
                        className="inline-flex items-center gap-0.5 px-1.5 rounded text-[10px] font-medium"
                        style={{ background: "var(--accent-gold-bg)", color: "var(--accent-gold)" }}
                      >
                        <Pin className="w-2.5 h-2.5" />
                        常用
                      </span>
                    )}
                    {atOwnLimit && (
                      <span
                        className="px-1.5 rounded text-[10px] font-medium"
                        style={{ background: "var(--status-warn-bg)", color: "var(--status-warn)" }}
                        title="唯一礼装或已达持有上限，选择后将从原槽位移至此槽"
                      >
                        已装于{otherSlots[0]} · 点此移入
                      </span>
                    )}
                    {!atOwnLimit && otherSlots.length > 0 && (
                      <span
                        className="px-1.5 rounded text-[10px] font-medium"
                        style={{ background: "var(--accent-cyan-bg)", color: "var(--accent-cyan)" }}
                      >
                        已装 {otherSlots.length}/{maxOwnCopies}
                      </span>
                    )}
                    {ce.isEventLimited && (
                      <span
                        className="px-1.5 rounded text-[10px] font-medium"
                        style={{ background: "var(--status-danger-bg)", color: "var(--status-danger)" }}
                      >
                        活动限定
                      </span>
                    )}
                    {ce.isBondCe && (
                      <span
                        className="px-1.5 rounded text-[10px] font-medium"
                        style={{ background: "var(--status-bond-bg)", color: "var(--status-bond)" }}
                      >
                        {ce.bonusType === "trait"
                          ? `特性+${formatPercent(ce.bonusValue)}`
                          : ce.supportBonus > 0
                          ? `助战+${formatPercent(ce.supportBonus)}`
                          : ce.flatBonus > 0
                          ? `固定+${ce.flatBonus}`
                          : `通用+${formatPercent(ce.bonusValue)}`}
                      </span>
                    )}
                    {ce.initialNp > 0 && (
                      <span
                        className="px-1.5 rounded text-[10px] font-medium"
                        style={{ background: "var(--accent-cyan-bg)", color: "var(--accent-cyan)" }}
                      >
                        NP {ce.initialNp}%
                      </span>
                    )}
                    {traitHint && (
                      <span className="text-[10px] truncate max-w-[160px]" style={{ color: "var(--status-safe)" }}>
                        {traitHint}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] line-clamp-1 mt-0.5" style={{ color: "var(--text-secondary)" }}>
                    {ce.detail}
                  </div>
                </div>
              </button>
            );
          })}
          <LoadMoreBar
            shown={Math.min(displayLimit, list.length)}
            total={list.length}
            step={150}
            onShowMore={setDisplayLimit}
            unit="张礼装"
          />
        </div>
      </div>
    </div>
  );
};
