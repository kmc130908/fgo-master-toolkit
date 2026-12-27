import React, { useEffect, useMemo, useState } from "react";
import {
  Search,
  Pin,
  PinOff,
  Check,
  Sparkles,
  X,
  GripVertical,
  Lock,
  Unlock,
} from "lucide-react";
import { MasterEquip } from "../types";
import { CE_EFFECT_LABELS, formatPercent } from "../utils/bondCalc";
import { BuffCategoryIcon } from "./FgoIcons";
import { FilterStepper } from "./FilterStepper";
import { LoadMoreBar } from "./LoadMoreBar";
import { useAppDrag } from "../utils/dragContext";

interface CeFilterPageProps {
  equips: MasterEquip[];
  ownedCeIds: Set<number>;
  hasAccount: boolean;
  favoriteCeIds: number[];
  onToggleFavoriteCe: (id: number) => void;
  formatTraitLabel: (t: string) => string;
  teamDrawerOpen: boolean;
  onOpenTeamDrawer: () => void;
}

function rarityBorderVar(rarity: number): string {
  if (rarity >= 5) return "var(--rarity-5)";
  if (rarity === 4) return "var(--rarity-4)";
  if (rarity === 3) return "var(--rarity-3)";
  return "var(--rarity-low)";
}

export const CeFilterPage: React.FC<CeFilterPageProps> = ({
  equips,
  ownedCeIds,
  hasAccount,
  favoriteCeIds,
  onToggleFavoriteCe,
  formatTraitLabel,
  teamDrawerOpen,
  onOpenTeamDrawer,
}) => {
  const { beginPointerDrag } = useAppDrag();

  const [search, setSearch] = useState("");
  const [lockedEffects, setLockedEffects] = useState<string[]>([]);
  const [optionalEffects, setOptionalEffects] = useState<string[]>([]);
  const [optionalMin, setOptionalMin] = useState(1);

  const [selectedRarities, setSelectedRarities] = useState<number[]>([]);
  const [onlyOwned, setOnlyOwned] = useState(true);
  const [hideEventLimited, setHideEventLimited] = useState(true);
  const [hideServantBondCe, setHideServantBondCe] = useState(true);
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [displayLimit, setDisplayLimit] = useState(160);

  useEffect(() => {
    setDisplayLimit(160);
  }, [
    search,
    lockedEffects,
    optionalEffects,
    optionalMin,
    selectedRarities,
    onlyOwned,
    hideEventLimited,
    hideServantBondCe,
    onlyFavorites,
  ]);

  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    equip: MasterEquip;
  } | null>(null);

  const favSet = useMemo(() => new Set(favoriteCeIds), [favoriteCeIds]);

  useEffect(() => {
    const close = () => setCtxMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, []);

  useEffect(() => {
    if (optionalEffects.length > 0 && optionalMin > optionalEffects.length) {
      setOptionalMin(optionalEffects.length);
    } else if (optionalEffects.length === 0 && optionalMin !== 1) {
      setOptionalMin(1);
    }
  }, [optionalEffects.length, optionalMin]);

  const toggleEffectOptional = (key: string) => {
    if (lockedEffects.includes(key)) {
      setLockedEffects(lockedEffects.filter((x) => x !== key));
      return;
    }
    if (optionalEffects.includes(key)) {
      setOptionalEffects(optionalEffects.filter((x) => x !== key));
    } else {
      setOptionalEffects([...optionalEffects, key]);
    }
  };

  const toggleEffectLocked = (key: string) => {
    if (lockedEffects.includes(key)) {
      setLockedEffects(lockedEffects.filter((x) => x !== key));
    } else {
      setOptionalEffects(optionalEffects.filter((x) => x !== key));
      setLockedEffects([...lockedEffects, key]);
    }
  };

  const toggleArr = <T,>(arr: T[], val: T, set: (v: T[]) => void) => {
    set(arr.includes(val) ? arr.filter((x) => x !== val) : [...arr, val]);
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return equips.filter((ce) => {
      if (hideServantBondCe && ce.isServantBondCe) return false;
      if (hideEventLimited && ce.isEventLimited) return false;
      if (onlyFavorites && !favSet.has(ce.id)) return false;
      if (onlyOwned && hasAccount && !ownedCeIds.has(ce.id)) return false;
      if (selectedRarities.length > 0 && !selectedRarities.includes(ce.rarity))
        return false;
      if (q) {
        const hit =
          ce.name.toLowerCase().includes(q) ||
          ce.detail.toLowerCase().includes(q) ||
          String(ce.collectionNo).includes(q);
        if (!hit) return false;
      }
      if (lockedEffects.length > 0 || optionalEffects.length > 0) {
        const tagSet = new Set(ce.effectTags);
        if (lockedEffects.some((e) => !tagSet.has(e))) return false;
        if (optionalEffects.length > 0) {
          const hits = optionalEffects.filter((e) => tagSet.has(e)).length;
          const needK = Math.min(optionalMin, optionalEffects.length);
          if (hits < needK) return false;
        }
      }
      return true;
    });
  }, [
    equips,
    hideServantBondCe,
    hideEventLimited,
    onlyFavorites,
    favSet,
    onlyOwned,
    hasAccount,
    ownedCeIds,
    selectedRarities,
    search,
    lockedEffects,
    optionalEffects,
    optionalMin,
  ]);

  const totalEffectSelected = lockedEffects.length + optionalEffects.length;

  return (
    <div className="space-y-3">
      {/* Filter Header */}
      <section className="rounded-2xl chaldea-panel p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-[13px] font-semibold">
            <span
              className="inline-flex items-center gap-1.5"
              style={{ color: "var(--accent-gold)" }}
            >
              <Sparkles className="w-4 h-4" />
              礼装效果筛选与常用池
            </span>
            <span
              className="text-xs font-normal"
              style={{ color: "var(--text-muted)" }}
            >
              左键备选 · 右键/点锁设为必选 · 按住拖入配队栏
            </span>

            {lockedEffects.length > 0 && (
              <span
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-xs font-medium border"
                style={{
                  background: "var(--accent-gold-bg)",
                  borderColor: "var(--accent-gold-border)",
                  color: "var(--accent-gold)",
                }}
              >
                <Lock className="w-3 h-3" />
                必选 {lockedEffects.length} 项
              </span>
            )}

            {optionalEffects.length > 0 && (
              <FilterStepper
                value={optionalMin}
                total={optionalEffects.length}
                onChange={setOptionalMin}
              />
            )}
          </div>

          <div
            className="text-xs flex items-center gap-2"
            style={{ color: "var(--text-secondary)" }}
          >
            <span>
              常用池：
              <strong style={{ color: "var(--accent-gold)" }}>
                {favoriteCeIds.length}
              </strong>{" "}
              张
            </span>
            {!teamDrawerOpen && (
              <button
                onClick={onOpenTeamDrawer}
                className="px-2.5 py-1 rounded-lg text-xs font-medium"
                style={{
                  background: "var(--accent-gold-bg)",
                  color: "var(--accent-gold)",
                  border: "1px solid var(--accent-gold-border)",
                }}
              >
                唤出配队栏以拖入
              </button>
            )}
          </div>
        </div>

        {/* Official FGO Effect Icons with Lock / Optional support */}
        <div className="flex flex-wrap gap-1.5">
          {Object.entries(CE_EFFECT_LABELS).map(([key, label]) => {
            const isLocked = lockedEffects.includes(key);
            const isOpt = optionalEffects.includes(key);
            return (
              <div
                key={key}
                onClick={() => toggleEffectOptional(key)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  toggleEffectLocked(key);
                }}
                role="button"
                tabIndex={0}
                title={`${label}\n左键：加入/移出备选池｜右键或点锁：锁定为必选`}
                className="inline-flex items-center gap-1 pl-2 pr-1 py-1 rounded-lg border text-xs cursor-pointer transition-colors duration-150 select-none"
                style={
                  isLocked
                    ? {
                        background: "var(--accent-gold-bg)",
                        borderColor: "var(--accent-gold-border)",
                        color: "var(--accent-gold)",
                        fontWeight: 600,
                      }
                    : isOpt
                    ? {
                        background: "var(--accent-cyan-bg)",
                        borderColor: "var(--accent-cyan-border)",
                        color: "var(--text-primary)",
                        fontWeight: 600,
                      }
                    : {
                        background: "var(--bg-control)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-secondary)",
                      }
                }
              >
                <BuffCategoryIcon category={key} className="w-4 h-4" />
                <span>{label}</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleEffectLocked(key);
                  }}
                  title={isLocked ? "取消必选锁定" : "锁定为必选"}
                  className="p-0.5 rounded hover:bg-[var(--bg-subtle)]"
                  style={{
                    color: isLocked ? "var(--accent-gold)" : "var(--text-muted)",
                    opacity: isLocked ? 1 : 0.45,
                  }}
                >
                  {isLocked ? (
                    <Lock className="w-3 h-3" />
                  ) : (
                    <Unlock className="w-3 h-3" />
                  )}
                </button>
              </div>
            );
          })}
          {totalEffectSelected > 0 && (
            <button
              onClick={() => {
                setLockedEffects([]);
                setOptionalEffects([]);
              }}
              className="inline-flex items-center gap-0.5 px-2.5 py-1 rounded-lg text-xs"
              style={{
                background: "var(--bg-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              <X className="w-3 h-3" />
              清空条件
            </button>
          )}
        </div>

        {/* Search & toggles */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2.5 border-t chaldea-divider text-xs">
          <div className="flex flex-wrap items-center gap-2 flex-1">
            <div className="relative w-64">
              <Search
                className="w-3.5 h-3.5 absolute left-2.5 top-2"
                style={{ color: "var(--text-muted)" }}
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜礼装名称 / 效果关键词 / 编号"
                className="w-full rounded-xl chaldea-input pl-8 pr-3 py-1.5 text-xs"
              />
            </div>

            <div
              className="inline-flex rounded-xl border chaldea-divider overflow-hidden"
              style={{ background: "var(--bg-control)" }}
            >
              {[5, 4, 3, 2, 1].map((r) => (
                <button
                  key={r}
                  onClick={() =>
                    toggleArr(selectedRarities, r, setSelectedRarities)
                  }
                  className="px-2.5 py-1 text-xs border-r chaldea-divider last:border-r-0"
                  style={
                    selectedRarities.includes(r)
                      ? {
                          background: "var(--accent-gold-bg)",
                          color: "var(--accent-gold)",
                          fontWeight: 600,
                        }
                      : { color: "var(--text-secondary)" }
                  }
                >
                  ★{r}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {hasAccount && (
              <label
                className="inline-flex items-center gap-1.5 cursor-pointer"
                style={{ color: "var(--text-primary)" }}
              >
                <input
                  type="checkbox"
                  checked={onlyOwned}
                  onChange={(e) => setOnlyOwned(e.target.checked)}
                />
                只看持有
              </label>
            )}
            <label
              className="inline-flex items-center gap-1.5 cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <input
                type="checkbox"
                checked={hideServantBondCe}
                onChange={(e) => setHideServantBondCe(e.target.checked)}
              />
              隐藏从者10绊礼装
            </label>
            <label
              className="inline-flex items-center gap-1.5 cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <input
                type="checkbox"
                checked={hideEventLimited}
                onChange={(e) => setHideEventLimited(e.target.checked)}
              />
              隐藏活动限定
            </label>
            <label
              className="inline-flex items-center gap-1.5 cursor-pointer font-medium"
              style={{ color: "var(--accent-gold)" }}
            >
              <input
                type="checkbox"
                checked={onlyFavorites}
                onChange={(e) => setOnlyFavorites(e.target.checked)}
              />
              仅看常用池 ({favoriteCeIds.length})
            </label>
          </div>
        </div>
      </section>

      <div
        className="text-xs px-1 flex items-center justify-between"
        style={{ color: "var(--text-secondary)" }}
      >
        <span>
          共筛出{" "}
          <strong style={{ color: "var(--accent-gold)" }}>
            {filtered.length}
          </strong>{" "}
          张礼装
        </span>
        <span style={{ color: "var(--text-muted)" }}>
          按住任意礼装卡片直接拖动到上方配队栏礼装槽位，松手即装备
        </span>
      </div>

      {/* BBChannel-style Custom Pointer-Draggable CE Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2.5">
        {filtered.slice(0, displayLimit).map((ce) => {
          const pinned = favSet.has(ce.id);
          const traitSummary = ce.triggerTraitGroups
            .map((g) => g.map(formatTraitLabel).join("且"))
            .join(" / ");

          return (
            <div
              key={ce.id}
              onPointerDown={(e) => {
                if ((e.target as HTMLElement).closest("button")) return;
                beginPointerDrag(
                  {
                    kind: "ce-from-pool",
                    ceId: ce.id,
                    name: ce.name,
                    face: ce.face,
                  },
                  e
                );
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setCtxMenu({ x: e.clientX, y: e.clientY, equip: ce });
              }}
              className="perf-card rounded-xl chaldea-card p-2.5 flex gap-2.5 transition-colors duration-150 select-none cursor-grab active:cursor-grabbing"
              style={{
                borderColor: pinned
                  ? "var(--accent-gold-border)"
                  : rarityBorderVar(ce.rarity),
              }}
            >
              {/* Square CE thumbnail */}
              <div className="relative shrink-0">
                <img
                  src={ce.face}
                  alt={ce.name}
                  loading="lazy"
                  draggable={false}
                  className="w-14 h-14 rounded-lg border-2 object-cover"
                  style={{ borderColor: rarityBorderVar(ce.rarity) }}
                />
                <span className="absolute -bottom-1 -right-1 px-1 rounded bg-black/85 text-[0.6875rem] font-semibold text-[#f3cb74]">
                  C{ce.cost}
                </span>
              </div>

              <div className="min-w-0 flex-1 flex flex-col gap-1">
                <div className="flex items-start justify-between gap-1">
                  <div className="min-w-0">
                    <div
                      className="text-[0.8125rem] font-semibold truncate flex items-center gap-1"
                      style={{ color: "var(--text-primary)" }}
                      title={ce.name}
                    >
                      <GripVertical className="w-3 h-3 shrink-0 opacity-45" />
                      <span className="truncate">{ce.name}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1 mt-0.5">
                      <span
                        className="text-[0.6875rem]"
                        style={{ color: "var(--accent-gold)" }}
                      >
                        {"★".repeat(ce.rarity)}
                      </span>
                      {ce.isEventLimited && (
                        <span
                          className="px-1 rounded text-[0.6875rem] font-medium leading-tight"
                          style={{
                            background: "var(--status-danger-bg)",
                            color: "var(--status-danger)",
                          }}
                        >
                          活动限定
                        </span>
                      )}
                      {ce.isBondCe && !ce.isEventLimited && (
                        <span
                          className="px-1 rounded text-[0.6875rem] font-medium leading-tight"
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
                          className="px-1 rounded text-[0.6875rem] font-medium leading-tight"
                          style={{
                            background: "var(--accent-cyan-bg)",
                            color: "var(--accent-cyan)",
                          }}
                        >
                          NP {ce.initialNp}%
                        </span>
                      )}
                    </div>
                  </div>

                  <button
                    onClick={() => onToggleFavoriteCe(ce.id)}
                    title={pinned ? "移出常用池" : "加入配队常用池"}
                    className="p-1 rounded-md border shrink-0 transition-colors duration-150"
                    style={
                      pinned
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
                    {pinned ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Pin className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>

                {traitSummary && (
                  <div
                    className="text-xs truncate"
                    style={{ color: "var(--status-safe)" }}
                  >
                    适用：{traitSummary}
                  </div>
                )}

                <p
                  className="text-xs line-clamp-2 leading-snug"
                  style={{ color: "var(--text-secondary)" }}
                  title={ce.detail}
                >
                  {ce.detail || "无详细描述"}
                </p>
              </div>
            </div>
          );
        })}
        <LoadMoreBar
          shown={Math.min(displayLimit, filtered.length)}
          total={filtered.length}
          step={200}
          onShowMore={setDisplayLimit}
          unit="张礼装"
        />
      </div>

      {/* Right-click context menu */}
      {ctxMenu && (
        <div
          style={{
            left: ctxMenu.x,
            top: ctxMenu.y,
            background: "var(--bg-panel-solid)",
            borderColor: "var(--border-strong)",
          }}
          className="fixed z-50 min-w-[180px] rounded-xl border shadow-2xl py-1 text-xs"
        >
          <div
            className="px-3 py-1.5 text-[11px] border-b chaldea-divider truncate max-w-[220px]"
            style={{ color: "var(--text-secondary)" }}
          >
            {ctxMenu.equip.name}
          </div>
          <button
            onClick={() => {
              onToggleFavoriteCe(ctxMenu.equip.id);
              setCtxMenu(null);
            }}
            className="w-full px-3 py-2 text-left hover:bg-[var(--bg-subtle)] flex items-center gap-2"
            style={{ color: "var(--accent-gold)" }}
          >
            {favSet.has(ctxMenu.equip.id) ? (
              <>
                <PinOff
                  className="w-3.5 h-3.5"
                  style={{ color: "var(--status-danger)" }}
                />
                从配队礼装列表移出
              </>
            ) : (
              <>
                <Pin className="w-3.5 h-3.5" />
                加入到配队可选礼装列表
              </>
            )}
          </button>
        </div>
      )}
    </div>
  );
};
