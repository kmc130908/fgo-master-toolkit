import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Search,
  X,
  Pin,
  Check,
  Sparkles,
  Ban,
  Images,
  RotateCcw,
} from "lucide-react";
import { CeHolding, EnrichedServant, MasterEquip } from "../types";
import {
  COMMEMORATIVE_FAMILY_LABELS,
  CommemorativeFamily,
  collapseCommemorativeCes,
  formatCeDetailText,
  formatPercent,
  getCommemorativeFamily,
  getMaxOwnCeCopies,
} from "../utils/bondCalc";
import { matchesCeSearch } from "../utils/fgoAliases";
import { resolveFgoImageUrl } from "../utils/imageUrl";
import { LoadMoreBar } from "./LoadMoreBar";

const COMMEMORATIVE_COVERS_STORAGE_KEY = "fgo-commemorative-ce-covers-v1";

type PickerSortKey =
  | "rarity"
  | "collectionNo"
  | "bestLv"
  | "limitCount"
  | "atk"
  | "hp"
  | "cost"
  | "initialNp"
  | "ownedCount";

type SortDir = "asc" | "desc";

const PICKER_SORT_OPTIONS: ReadonlyArray<{
  key: PickerSortKey;
  label: string;
  defaultDir: SortDir;
}> = [
  { key: "rarity", label: "稀有度", defaultDir: "desc" },
  { key: "collectionNo", label: "编号", defaultDir: "asc" },
  { key: "bestLv", label: "当前最高等级", defaultDir: "desc" },
  { key: "limitCount", label: "突破数（满破优先）", defaultDir: "desc" },
  { key: "atk", label: "当前 ATK", defaultDir: "desc" },
  { key: "hp", label: "当前 HP", defaultDir: "desc" },
  { key: "cost", label: "Cost", defaultDir: "desc" },
  { key: "initialNp", label: "初始 NP", defaultDir: "desc" },
  { key: "ownedCount", label: "持有总数", defaultDir: "desc" },
];

function getHoldingTotal(h?: CeHolding): number {
  if (!h) return 0;
  return (h.warehouseTotal ?? 0) + (h.storageTotal ?? 0) + (h.presentBox ?? 0);
}

function hasHoldingStats(h?: CeHolding): h is CeHolding {
  if (!h) return false;
  return (h.bestLv ?? 0) > 0 || (h.bestAtk ?? 0) + (h.bestHp ?? 0) > 0;
}

type PreferredCoverMap = Partial<Record<CommemorativeFamily, number>>;

function loadPreferredCovers(): PreferredCoverMap {
  try {
    const raw = window.localStorage.getItem(COMMEMORATIVE_COVERS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: PreferredCoverMap = {};
    for (const k of ["polar", "foma", "portrait"] as const) {
      if (typeof parsed[k] === "number" && Number.isFinite(parsed[k])) {
        out[k] = parsed[k] as number;
      }
    }
    return out;
  } catch {
    return {};
  }
}

interface CePickerModalProps {
  isOpen: boolean;
  title: string;
  selectedCeId: number | null;
  equips: MasterEquip[];
  favoriteCeIds: number[];
  onToggleFavoriteCe?: (ceId: number) => void;
  servantMap?: Map<number, EnrichedServant>;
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
  onToggleFavoriteCe,
  servantMap,
  formatTraitLabel,
  targetIsSupport = false,
  otherOwnSlotLabels,
  ceHoldingMap,
  onSelect,
  onClose,
}) => {
  // I11: Default tab is permanent bond CEs; favorites is its own dedicated tab right next to it
  const [tab, setTab] = useState<"bond" | "favorites" | "event" | "all">("bond");
  const [search, setSearch] = useState("");
  const [displayLimit, setDisplayLimit] = useState(120);
  const [allSort, setAllSort] = useState<{ key: PickerSortKey; dir: SortDir }>({
    key: "rarity",
    dir: "desc",
  });
  const [preferredCovers, setPreferredCovers] = useState<PreferredCoverMap>(() =>
    loadPreferredCovers()
  );
  const [coverPickerFamily, setCoverPickerFamily] =
    useState<CommemorativeFamily | null>(null);
  const [coverSearch, setCoverSearch] = useState("");

  const favSet = useMemo(() => new Set(favoriteCeIds), [favoriteCeIds]);
  const rawNameById = useMemo(() => {
    const m = new Map<number, string>();
    for (const c of equips) m.set(c.id, c.name);
    return m;
  }, [equips]);

  useEffect(() => {
    setDisplayLimit(120);
  }, [tab, search, allSort]);

  useEffect(() => {
    if (!isOpen) {
      setCoverPickerFamily(null);
      setCoverSearch("");
    }
  }, [isOpen]);

  const updatePreferredCover = (
    family: CommemorativeFamily,
    ceId: number | null
  ) => {
    setPreferredCovers((prev) => {
      const next: PreferredCoverMap = { ...prev };
      if (ceId === null) delete next[family];
      else next[family] = ceId;
      try {
        window.localStorage.setItem(
          COMMEMORATIVE_COVERS_STORAGE_KEY,
          JSON.stringify(next)
        );
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const familyCandidates = useMemo(() => {
    if (!coverPickerFamily) return [];
    const q = coverSearch.trim().toLowerCase();
    const list = equips.filter((ce) => {
      if (getCommemorativeFamily(ce) !== coverPickerFamily) return false;
      if (q && !matchesCeSearch(ce, q)) return false;
      return true;
    });
    const isOwned = (id: number) => {
      const h = ceHoldingMap?.get(id);
      return h ? h.warehouseTotal + h.storageTotal + h.presentBox > 0 : false;
    };
    list.sort((a, b) => {
      const ao = isOwned(a.id) ? 1 : 0;
      const bo = isOwned(b.id) ? 1 : 0;
      if (ao !== bo) return bo - ao;
      return a.collectionNo - b.collectionNo;
    });
    return list;
  }, [coverPickerFamily, coverSearch, equips, ceHoldingMap]);

  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    const raw = equips.filter((ce) => {
      if (ce.isServantBondCe) return false;
      if (q && !matchesCeSearch(ce, q)) return false;
      if (tab === "bond") {
        return ce.isBondCe && !ce.isEventLimited;
      }
      if (tab === "favorites") {
        return favSet.has(ce.id);
      }
      if (tab === "event") {
        return ce.isBondCe && ce.isEventLimited;
      }
      // I12: "all" tab excludes permanent bond CEs to avoid duplication with the default bond tab
      return !(ce.isBondCe && !ce.isEventLimited);
    });

    // I13: Deduplicate commemorative bond CE families with user-chosen / owned-first cover art
    const base =
      tab === "bond"
        ? collapseCommemorativeCes(raw, {
            preferredIds: preferredCovers,
            holdingMap: ceHoldingMap,
          })
        : raw;

    if (tab === "bond") {
      base.sort((a, b) => {
        const score = (c: MasterEquip) => {
          if (c.bonusType === "trait" && c.bonusValue >= 0.19) return 1;
          if (c.bonusType === "universal" && c.bonusValue >= 0.09) return 2;
          if (c.supportBonus >= 0.14) return 2;
          if (c.flatBonus >= 50) return 3;
          if (c.bonusType === "universal" && c.bonusValue >= 0.04) return 4;
          return 5;
        };
        return score(a) - score(b);
      });
    } else if (tab === "all") {
      const { key, dir } = allSort;
      const mult = dir === "asc" ? 1 : -1;
      const hasAccount = Boolean(ceHoldingMap && ceHoldingMap.size > 0);
      base.sort((a, b) => {
        const ha = ceHoldingMap?.get(a.id);
        const hb = ceHoldingMap?.get(b.id);
        const aHeldStats = hasAccount && hasHoldingStats(ha);
        const bHeldStats = hasAccount && hasHoldingStats(hb);

        if (key === "bestLv" || key === "limitCount" || key === "ownedCount") {
          const aHas =
            key === "ownedCount" ? getHoldingTotal(ha) > 0 : aHeldStats;
          const bHas =
            key === "ownedCount" ? getHoldingTotal(hb) > 0 : bHeldStats;
          if (!aHas && !bHas) return a.collectionNo - b.collectionNo;
          if (!aHas) return 1;
          if (!bHas) return -1;
        }

        let cmp = 0;
        switch (key) {
          case "rarity":
            cmp = (a.rarity - b.rarity) * mult;
            break;
          case "collectionNo":
            cmp = (a.collectionNo - b.collectionNo) * mult;
            break;
          case "bestLv":
            cmp = ((ha?.bestLv ?? 0) - (hb?.bestLv ?? 0)) * mult;
            break;
          case "limitCount":
            cmp = ((ha?.bestLimitCount ?? 0) - (hb?.bestLimitCount ?? 0)) * mult;
            if (cmp === 0) {
              cmp = ((ha?.bestLv ?? 0) - (hb?.bestLv ?? 0)) * mult;
            }
            break;
          case "atk": {
            const atkA = aHeldStats ? (ha?.bestAtk ?? 0) : (a.atkMax ?? 0);
            const atkB = bHeldStats ? (hb?.bestAtk ?? 0) : (b.atkMax ?? 0);
            cmp = (atkA - atkB) * mult;
            break;
          }
          case "hp": {
            const hpA = aHeldStats ? (ha?.bestHp ?? 0) : (a.hpMax ?? 0);
            const hpB = bHeldStats ? (hb?.bestHp ?? 0) : (b.hpMax ?? 0);
            cmp = (hpA - hpB) * mult;
            break;
          }
          case "cost":
            cmp = (a.cost - b.cost) * mult;
            break;
          case "initialNp":
            cmp = (a.initialNp - b.initialNp) * mult;
            break;
          case "ownedCount":
            cmp = (getHoldingTotal(ha) - getHoldingTotal(hb)) * mult;
            break;
        }
        if (cmp !== 0) return cmp;
        return a.collectionNo - b.collectionNo;
      });
    }
    return base;
  }, [equips, favSet, tab, search, allSort, preferredCovers, ceHoldingMap]);

  if (!isOpen) return null;

  const isOwnedCe = (id: number) => {
    const h = ceHoldingMap?.get(id);
    return h ? h.warehouseTotal + h.storageTotal + h.presentBox > 0 : false;
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4 anim-backdrop"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-3xl rounded-2xl chaldea-panel shadow-2xl overflow-hidden flex flex-col h-[min(680px,82vh)] anim-modal-pop"
      >
        <div className="px-4 py-3 border-b chaldea-divider flex items-center justify-between">
          <div
            className="text-sm font-semibold flex items-center gap-1.5"
            style={{ color: "var(--accent-gold)" }}
          >
            <Sparkles className="w-4 h-4" />
            {title}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onSelect(null);
                onClose();
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs transition-colors duration-150 cursor-pointer"
              style={{
                background: "var(--status-danger-bg)",
                color: "var(--status-danger)",
              }}
            >
              <Ban className="w-3.5 h-3.5" />
              清空礼装
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded-lg hover:bg-[var(--bg-subtle)] cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Tabs & Search */}
        <div
          className="px-4 py-2.5 border-b chaldea-divider flex flex-wrap items-center justify-between gap-2"
          style={{ background: "var(--bg-control)" }}
        >
          <div className="flex flex-wrap items-center gap-1 text-xs">
            {(
              [
                ["bond", "常驻羁绊礼装"],
                ["favorites", `常用礼装 (${favoriteCeIds.length})`],
                ["event", "活动限定羁绊"],
                ["all", "全部礼装"],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setTab(k)}
                className="px-2.5 py-1 rounded-lg transition-colors duration-150 font-medium cursor-pointer"
                style={
                  tab === k
                    ? {
                        background: "var(--accent-gold-bg)",
                        color: "var(--accent-gold)",
                        border: "1px solid var(--accent-gold-border)",
                        boxShadow:
                          "inset 0 0 0 0.75px var(--accent-gold-border)",
                      }
                    : {
                        color: "var(--text-secondary)",
                        border: "1px solid var(--border-subtle)",
                        background: "var(--bg-card)",
                      }
                }
              >
                {lbl}
              </button>
            ))}
          </div>

          <div className="relative w-52">
            <Search
              className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2"
              style={{ color: "var(--text-muted)" }}
            />
            <input
              type="text"
              autoFocus
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜礼装名 / 黑话(黑杯、宝石、午餐)..."
              className="w-full rounded-lg chaldea-input pl-8 pr-6 py-1 text-xs"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
                style={{ color: "var(--text-muted)" }}
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        {/* Sort Bar for "全部礼装" tab (consistent with CeCodexPage sort + asc/desc toggle) */}
        {tab === "all" && (
          <div
            className="px-4 py-1.5 border-b chaldea-divider flex flex-wrap items-center justify-between gap-2 text-xs"
            style={{ background: "var(--bg-panel)" }}
          >
            <span style={{ color: "var(--text-muted)" }}>
              共{" "}
              <strong style={{ color: "var(--accent-gold)" }}>
                {list.length}
              </strong>{" "}
              张礼装 · 点击右侧图钉可加入常用礼装
            </span>
            <div className="flex items-center gap-1.5">
              <select
                value={allSort.key}
                onChange={(e) => {
                  const key = e.target.value as PickerSortKey;
                  const opt = PICKER_SORT_OPTIONS.find((o) => o.key === key);
                  setAllSort({ key, dir: opt?.defaultDir ?? "desc" });
                }}
                aria-label="全部礼装排序方式"
                className="rounded-lg chaldea-input px-2 py-1 text-xs cursor-pointer"
              >
                {PICKER_SORT_OPTIONS.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    排序：{opt.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() =>
                  setAllSort((prev) => ({
                    ...prev,
                    dir: prev.dir === "asc" ? "desc" : "asc",
                  }))
                }
                title={
                  allSort.dir === "asc"
                    ? "当前正序，点击切换倒序"
                    : "当前倒序，点击切换正序"
                }
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-xs font-medium cursor-pointer hover:bg-[var(--bg-subtle)]"
                style={{
                  background: "var(--bg-control)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                {allSort.dir === "asc" ? (
                  <>
                    <ArrowUpNarrowWide
                      className="w-3.5 h-3.5"
                      style={{ color: "var(--accent-cyan)" }}
                    />
                    <span>正序</span>
                  </>
                ) : (
                  <>
                    <ArrowDownWideNarrow
                      className="w-3.5 h-3.5"
                      style={{ color: "var(--accent-gold)" }}
                    />
                    <span>倒序</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* Visual CE Grid */}
        <div className="p-3 overflow-y-auto stable-scroll grid grid-cols-1 sm:grid-cols-2 gap-2 flex-1 content-start">
          {list.length === 0 ? (
            <div
              className="col-span-full py-16 text-center text-xs space-y-1.5"
              style={{ color: "var(--text-muted)" }}
            >
              {tab === "favorites" && !search.trim() ? (
                <>
                  <div>暂无常用礼装</div>
                  <div>
                    可切换到「全部礼装」或前往「礼装图鉴」，点击礼装右上角的图钉图标一键加入常用
                  </div>
                </>
              ) : (
                <div>
                  未找到匹配的礼装（可切换「全部礼装」或尝试简称如：黑杯、宝石、午餐、2030）
                </div>
              )}
            </div>
          ) : null}
          {list.slice(0, displayLimit).map((ce) => {
            const active = selectedCeId === ce.id;
            const isFav = favSet.has(ce.id);
            const family = tab === "bond" ? getCommemorativeFamily(ce) : null;
            const realCoverName = family ? rawNameById.get(ce.id) : null;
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
            const cleanDetail = formatCeDetailText(ce.detail, servantMap);
            const showPinBtn =
              Boolean(onToggleFavoriteCe) && tab !== "bond";

            return (
              <div
                key={ce.id}
                role="button"
                tabIndex={0}
                onClick={() => {
                  onSelect(ce.id);
                  onClose();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelect(ce.id);
                    onClose();
                  }
                }}
                className="text-left rounded-xl p-2 flex items-start gap-2.5 transition-colors duration-150 border cursor-pointer hover:border-[var(--accent-gold-border)]"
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
                  <div className="flex items-center justify-between gap-1.5">
                    <span
                      className="text-xs font-semibold truncate"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {ce.name}
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className="text-[10px] font-medium"
                        style={{ color: "var(--accent-gold)" }}
                      >
                        ★{ce.rarity}
                      </span>
                      <span
                        className="text-[11px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        C{ce.cost}
                      </span>
                      {family && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setCoverSearch("");
                            setCoverPickerFamily(family);
                          }}
                          title={`自定义此系列占位图标${
                            realCoverName ? `（当前封面：${realCoverName}）` : ""
                          }`}
                          className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md border text-[10px] font-medium cursor-pointer hover:brightness-110 transition-colors"
                          style={{
                            background: "var(--accent-cyan-bg)",
                            borderColor: "var(--accent-cyan-border)",
                            color: "var(--accent-cyan)",
                          }}
                        >
                          <Images className="w-3 h-3" />
                          换卡面
                        </button>
                      )}
                      {showPinBtn && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleFavoriteCe?.(ce.id);
                          }}
                          title={isFav ? "移出常用礼装" : "钉选到常用礼装"}
                          className="p-1 rounded-md border transition-colors cursor-pointer"
                          style={
                            isFav
                              ? {
                                  background: "var(--accent-gold-bg)",
                                  borderColor: "var(--accent-gold-border)",
                                  color: "var(--accent-gold)",
                                }
                              : {
                                  background: "var(--bg-control)",
                                  borderColor: "var(--border-subtle)",
                                  color: "var(--text-muted)",
                                }
                          }
                        >
                          {isFav ? (
                            <Check className="w-3 h-3" />
                          ) : (
                            <Pin className="w-3 h-3" />
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1 mt-0.5">
                    {isFav && tab !== "favorites" && (
                      <span
                        className="inline-flex items-center gap-0.5 px-1.5 rounded text-[10px] font-medium"
                        style={{
                          background: "var(--accent-gold-bg)",
                          color: "var(--accent-gold)",
                        }}
                      >
                        <Pin className="w-2.5 h-2.5" />
                        常用
                      </span>
                    )}
                    {realCoverName && (
                      <span
                        className="text-[10px] truncate max-w-[175px]"
                        style={{ color: "var(--accent-cyan)" }}
                        title={`当前占位卡面：${realCoverName}`}
                      >
                        封面：{realCoverName.replace(/^英灵(?:极点|逢魔|肖像)[：:]/, "")}
                      </span>
                    )}
                    {atOwnLimit && (
                      <span
                        className="px-1.5 rounded text-[10px] font-medium"
                        style={{
                          background: "var(--status-warn-bg)",
                          color: "var(--status-warn)",
                        }}
                        title="唯一礼装或已达持有上限，选择后将从原槽位移至此槽"
                      >
                        已装于{otherSlots[0]} · 点此移入
                      </span>
                    )}
                    {!atOwnLimit && otherSlots.length > 0 && (
                      <span
                        className="px-1.5 rounded text-[10px] font-medium"
                        style={{
                          background: "var(--accent-cyan-bg)",
                          color: "var(--accent-cyan)",
                        }}
                      >
                        已装 {otherSlots.length}/{maxOwnCopies}
                      </span>
                    )}
                    {ce.isEventLimited && (
                      <span
                        className="px-1.5 rounded text-[10px] font-medium"
                        style={{
                          background: "var(--status-danger-bg)",
                          color: "var(--status-danger)",
                        }}
                      >
                        活动限定
                      </span>
                    )}
                    {ce.isBondCe && (
                      <span
                        className="px-1.5 rounded text-[10px] font-medium"
                        style={{
                          background: "var(--status-bond-bg)",
                          color: "var(--status-bond)",
                        }}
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
                        style={{
                          background: "var(--accent-cyan-bg)",
                          color: "var(--accent-cyan)",
                        }}
                      >
                        NP {ce.initialNp}%
                      </span>
                    )}
                    {traitHint && (
                      <span
                        className="text-[10px] truncate max-w-[160px]"
                        style={{ color: "var(--status-safe)" }}
                      >
                        {traitHint}
                      </span>
                    )}
                  </div>
                  <div
                    className="text-[11px] line-clamp-1 mt-0.5"
                    style={{ color: "var(--text-secondary)" }}
                    title={cleanDetail}
                  >
                    {cleanDetail}
                  </div>
                </div>
              </div>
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

        {/* Inline Cover Picker Overlay for Commemorative Bond CE Placeholders (I13) */}
        {coverPickerFamily && (
          <div
            onClick={() => setCoverPickerFamily(null)}
            className="absolute inset-0 z-20 bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-2xl max-h-[82%] rounded-2xl chaldea-panel border shadow-2xl overflow-hidden flex flex-col anim-modal-pop"
              style={{ borderColor: "var(--accent-cyan-border)" }}
            >
              <div
                className="px-4 py-2.5 border-b chaldea-divider flex items-center justify-between gap-2"
                style={{ background: "var(--bg-control)" }}
              >
                <div
                  className="text-xs font-semibold flex items-center gap-1.5 truncate"
                  style={{ color: "var(--accent-cyan)" }}
                >
                  <Images className="w-4 h-4 shrink-0" />
                  <span className="truncate">
                    自定义占位图标：{COMMEMORATIVE_FAMILY_LABELS[coverPickerFamily]}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {preferredCovers[coverPickerFamily] !== undefined && (
                    <button
                      type="button"
                      onClick={() => {
                        updatePreferredCover(coverPickerFamily, null);
                        setCoverPickerFamily(null);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] cursor-pointer hover:bg-[var(--bg-subtle)]"
                      style={{
                        background: "var(--bg-card)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      <RotateCcw className="w-3 h-3" />
                      恢复默认（优先已持有）
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setCoverPickerFamily(null)}
                    className="p-1 rounded-lg hover:bg-[var(--bg-subtle)] cursor-pointer"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="px-4 py-2 border-b chaldea-divider flex items-center justify-between gap-2 text-[11px]">
                <span style={{ color: "var(--text-muted)" }}>
                  共 {familyCandidates.length} 张同效果卡面 · 已持有优先置顶，点选即设为占位封面
                </span>
                <div className="relative w-44">
                  <Search
                    className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2"
                    style={{ color: "var(--text-muted)" }}
                  />
                  <input
                    type="text"
                    value={coverSearch}
                    onChange={(e) => setCoverSearch(e.target.value)}
                    placeholder="搜从者名..."
                    className="w-full rounded-lg chaldea-input pl-7 pr-2 py-1 text-xs"
                  />
                </div>
              </div>

              <div className="p-3 overflow-y-auto grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
                {familyCandidates.map((c) => {
                  const owned = isOwnedCe(c.id);
                  const isActiveCover = preferredCovers[coverPickerFamily] === c.id;
                  const shortTitle = c.name.replace(
                    /^英灵(?:极点|逢魔|肖像)[：:]/,
                    ""
                  );
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        updatePreferredCover(coverPickerFamily, c.id);
                        setCoverPickerFamily(null);
                      }}
                      className="rounded-xl p-2 border flex items-center gap-2 text-left transition-colors cursor-pointer hover:border-[var(--accent-gold-border)]"
                      style={{
                        background: isActiveCover
                          ? "var(--accent-gold-bg)"
                          : "var(--bg-card)",
                        borderColor: isActiveCover
                          ? "var(--accent-gold-border)"
                          : owned
                          ? "var(--accent-cyan-border)"
                          : "var(--border-subtle)",
                      }}
                    >
                      <img
                        src={resolveFgoImageUrl(c.face)}
                        alt={c.name}
                        loading="lazy"
                        className="w-10 h-10 rounded-lg border object-cover shrink-0"
                        style={{ borderColor: "var(--rarity-4)" }}
                      />
                      <div className="min-w-0 flex-1">
                        <div
                          className="text-xs font-semibold truncate"
                          style={{ color: "var(--text-primary)" }}
                          title={c.name}
                        >
                          {shortTitle}
                        </div>
                        <div className="flex items-center gap-1 mt-0.5 text-[10px]">
                          {isActiveCover && (
                            <span
                              className="px-1 rounded font-semibold"
                              style={{
                                background: "var(--accent-gold-bg)",
                                color: "var(--accent-gold)",
                              }}
                            >
                              当前
                            </span>
                          )}
                          {owned ? (
                            <span
                              className="px-1 rounded font-medium"
                              style={{
                                background: "var(--status-safe-bg)",
                                color: "var(--status-safe)",
                              }}
                            >
                              已持有
                            </span>
                          ) : (
                            <span style={{ color: "var(--text-muted)" }}>
                              未持有
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
