import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  GripVertical,
  Heart,
  Layers,
  Lock,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Pin,
  PinOff,
  RotateCcw,
  Search,
  Sparkles,
  Unlock,
  X,
} from "lucide-react";
import {
  CeHolding,
  EnrichedServant,
  MasterEquip,
  ParsedAccount,
} from "../types";
import { CE_EFFECT_LABELS, formatPercent } from "../utils/bondCalc";
import { matchesCeSearch } from "../utils/fgoAliases";
import { resolveFgoImageUrl } from "../utils/imageUrl";
import { BuffCategoryIcon } from "./FgoIcons";
import { FilterStepper } from "./FilterStepper";
import { LoadMoreBar } from "./LoadMoreBar";
import { CeInventoryPage } from "./CeInventoryPage";
import { useAppDrag } from "../utils/dragContext";

type CeCodexMode = "filter" | "event" | "exp" | "valentine";

interface CeCodexPageProps {
  equips: MasterEquip[];
  account: ParsedAccount | null;
  servantMap: Map<number, EnrichedServant>;
  ownedCeIds: Set<number>;
  favoriteCeIds: number[];
  onToggleFavoriteCe: (id: number) => void;
  formatTraitLabel: (t: string) => string;
  teamDrawerOpen: boolean;
  onOpenTeamDrawer: () => void;
  onOpenImport: () => void;
  teamDrawerSlot?: React.ReactNode;
  savedScrollTop?: number;
  onSaveScrollTop?: (scrollTop: number) => void;
}

function rarityBorderVar(rarity: number): string {
  if (rarity >= 5) return "var(--rarity-5)";
  if (rarity === 4) return "var(--rarity-4)";
  if (rarity === 3) return "var(--rarity-3)";
  return "var(--rarity-low)";
}

export const CeCodexPage: React.FC<CeCodexPageProps> = ({
  equips,
  account,
  servantMap,
  ownedCeIds,
  favoriteCeIds,
  onToggleFavoriteCe,
  formatTraitLabel,
  teamDrawerOpen,
  onOpenTeamDrawer,
  onOpenImport,
  teamDrawerSlot,
  savedScrollTop = 0,
  onSaveScrollTop,
}) => {
  const { beginPointerDrag } = useAppDrag();
  const hasAccount = Boolean(account);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mode, setMode] = useState<CeCodexMode>("filter");
  const [search, setSearch] = useState("");
  const [lockedEffects, setLockedEffects] = useState<string[]>([]);
  const [optionalEffects, setOptionalEffects] = useState<string[]>([]);
  const [optionalMin, setOptionalMin] = useState(1);

  const [selectedRarities, setSelectedRarities] = useState<number[]>([]);
  const [onlyOwned, setOnlyOwned] = useState(true);
  const [hideEventLimited, setHideEventLimited] = useState(false);
  const [hideServantBondCe, setHideServantBondCe] = useState(true);
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [displayLimit, setDisplayLimit] = useState(160);
  const [detailCe, setDetailCe] = useState<MasterEquip | null>(null);
  const [detailImgLoaded, setDetailImgLoaded] = useState(false);

  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    equip: MasterEquip;
  } | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const favSet = useMemo(() => new Set(favoriteCeIds), [favoriteCeIds]);
  const holdingMap = useMemo(() => {
    const m = new Map<number, CeHolding>();
    for (const h of account?.ceHoldings ?? []) m.set(h.ceId, h);
    return m;
  }, [account]);

  useEffect(() => {
    if (scrollRef.current && savedScrollTop > 0) {
      requestAnimationFrame(() => {
        if (scrollRef.current) scrollRef.current.scrollTop = savedScrollTop;
      });
    }
  }, []);

  useEffect(() => {
    setDetailImgLoaded(false);
  }, [detailCe?.id]);

  useEffect(() => {
    if (!detailCe) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDetailCe(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [detailCe]);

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
    return equips.filter((ce) => {
      if (hideServantBondCe && ce.isServantBondCe) return false;
      if (hideEventLimited && ce.isEventLimited) return false;
      if (onlyFavorites && !favSet.has(ce.id)) return false;
      if (onlyOwned && hasAccount && !ownedCeIds.has(ce.id)) return false;
      if (selectedRarities.length > 0 && !selectedRarities.includes(ce.rarity)) {
        return false;
      }
      if (search.trim() && !matchesCeSearch(ce, search)) return false;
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
  const totalFilterCount =
    totalEffectSelected +
    selectedRarities.length +
    (search.trim() ? 1 : 0) +
    (onlyFavorites ? 1 : 0);

  const resetFilters = () => {
    setSearch("");
    setLockedEffects([]);
    setOptionalEffects([]);
    setOptionalMin(1);
    setSelectedRarities([]);
    setOnlyFavorites(false);
  };

  const detailHolding = detailCe ? holdingMap.get(detailCe.id) : undefined;
  const detailGraphUrl = detailCe
    ? resolveFgoImageUrl(detailCe.charaGraph || detailCe.face)
    : "";

  return (
    <div className="h-[calc(100vh-54px)] flex overflow-hidden anim-page-enter">
      {/* Left Collapsible CE Codex Sidebar */}
      {sidebarOpen && (
        <aside
          className="w-[320px] shrink-0 h-full border-r chaldea-divider flex flex-col overflow-hidden"
          style={{ background: "var(--bg-panel)" }}
        >
          {/* Sidebar Header + Search */}
          <div
            className="p-2.5 border-b chaldea-divider space-y-2 shrink-0"
            style={{ background: "var(--bg-header)" }}
          >
            <div className="flex items-center justify-between gap-1.5">
              <div
                className="flex items-center gap-1.5 text-xs font-bold"
                style={{ color: "var(--accent-gold)" }}
              >
                <Layers className="w-3.5 h-3.5" />
                礼装图鉴
              </div>
              <div className="flex items-center gap-1">
                {mode === "filter" && totalFilterCount > 0 && (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md border text-[11px] cursor-pointer hover:bg-[var(--bg-subtle)]"
                    style={{
                      background: "var(--bg-control)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <RotateCcw className="w-3 h-3" />
                    重置
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSidebarOpen(false)}
                  title="收起礼装侧栏"
                  className="p-1 rounded-md border hover:bg-[var(--bg-subtle)] cursor-pointer"
                  style={{
                    background: "var(--bg-control)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <PanelLeftClose className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="relative">
              <Search
                className="w-3.5 h-3.5 absolute left-2.5 top-2"
                style={{ color: "var(--text-muted)" }}
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜礼装名 / 黑话(黑杯、宝石、午餐、2030)..."
                className="w-full rounded-lg chaldea-input pl-8 pr-7 py-1.5 text-xs"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  className="absolute right-2 top-2 cursor-pointer"
                  style={{ color: "var(--text-muted)" }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Sidebar Scroll Body */}
          <div className="flex-1 overflow-y-auto p-3 space-y-3.5">
            {/* Sub-View Mode Switcher (Unifies CE Filter + CE Inventory!) */}
            <div className="space-y-1.5">
              <div
                className="text-[11px] font-semibold"
                style={{ color: "var(--text-secondary)" }}
              >
                图鉴视图模式
              </div>
              <div className="grid grid-cols-2 gap-1.5 text-xs">
                {(
                  [
                    ["filter", "效果筛选与配队", Sparkles, "var(--accent-gold)", "var(--accent-gold-bg)", "var(--accent-gold-border)"],
                    ["event", "活动礼装整理", Package, "var(--accent-gold)", "var(--accent-gold-bg)", "var(--accent-gold-border)"],
                    ["exp", "经验礼装收集", Sparkles, "var(--accent-cyan)", "var(--accent-cyan-bg)", "var(--accent-cyan-border)"],
                    ["valentine", "情人节礼装", Heart, "var(--status-bond)", "var(--status-bond-bg)", "var(--status-bond)"],
                  ] as const
                ).map(([k, lbl, Icon, clr, bg, bd]) => {
                  const active = mode === k;
                  return (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setMode(k)}
                      className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer transition-colors"
                      style={
                        active
                          ? { background: bg, borderColor: bd, color: clr, fontWeight: 600 }
                          : {
                              background: "var(--bg-control)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--text-secondary)",
                            }
                      }
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{lbl}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {mode === "filter" && (
              <>
                {/* Quick Toggles */}
                <div className="space-y-1.5 pt-2.5 border-t chaldea-divider text-xs">
                  <div
                    className="text-[11px] font-semibold"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    范围与常用池
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 text-[11px]">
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
                      className="inline-flex items-center gap-1.5 cursor-pointer font-medium"
                      style={{ color: "var(--accent-gold)" }}
                    >
                      <input
                        type="checkbox"
                        checked={onlyFavorites}
                        onChange={(e) => setOnlyFavorites(e.target.checked)}
                      />
                      仅常用池 ({favoriteCeIds.length})
                    </label>
                    <label
                      className="inline-flex items-center gap-1.5 cursor-pointer"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <input
                        type="checkbox"
                        checked={hideServantBondCe}
                        onChange={(e) => setHideServantBondCe(e.target.checked)}
                      />
                      隐藏10绊礼装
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
                  </div>
                </div>

                {/* Rarity */}
                <div className="space-y-1.5 pt-2.5 border-t chaldea-divider">
                  <div
                    className="text-[11px] font-semibold"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    星级
                  </div>
                  <div
                    className="grid grid-cols-5 rounded-lg border chaldea-divider overflow-hidden text-xs"
                    style={{ background: "var(--bg-control)" }}
                  >
                    {[5, 4, 3, 2, 1].map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() =>
                          toggleArr(selectedRarities, r, setSelectedRarities)
                        }
                        className="py-1 border-r chaldea-divider last:border-r-0 cursor-pointer"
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

                {/* Effect Combinations */}
                <div className="space-y-2 pt-2.5 border-t chaldea-divider">
                  <div className="flex items-center justify-between">
                    <span
                      className="text-[11px] font-semibold"
                      style={{ color: "var(--accent-gold)" }}
                    >
                      效果组合筛选
                    </span>
                    {totalEffectSelected > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setLockedEffects([]);
                          setOptionalEffects([]);
                        }}
                        className="text-[10px] hover:underline cursor-pointer"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        清空 ({totalEffectSelected})
                      </button>
                    )}
                  </div>
                  <div
                    className="text-[10px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    左键备选 · 右键/点锁设为必选
                  </div>

                  {(lockedEffects.length > 0 || optionalEffects.length > 0) && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {lockedEffects.length > 0 && (
                        <span
                          className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] font-medium border"
                          style={{
                            background: "var(--accent-gold-bg)",
                            borderColor: "var(--accent-gold-border)",
                            color: "var(--accent-gold)",
                          }}
                        >
                          <Lock className="w-2.5 h-2.5" />
                          必选 {lockedEffects.length}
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
                  )}

                  <div className="grid grid-cols-2 gap-1">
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
                          className="flex items-center gap-1 pl-1.5 pr-1 py-1 rounded-lg border text-[11px] cursor-pointer select-none"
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
                          <BuffCategoryIcon category={key} className="w-3.5 h-3.5" />
                          <span className="truncate flex-1">{label}</span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleEffectLocked(key);
                            }}
                            className="p-0.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
                            style={{
                              color: isLocked
                                ? "var(--accent-gold)"
                                : "var(--text-muted)",
                              opacity: isLocked ? 1 : 0.45,
                            }}
                          >
                            {isLocked ? (
                              <Lock className="w-2.5 h-2.5" />
                            ) : (
                              <Unlock className="w-2.5 h-2.5" />
                            )}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </>
            )}
          </div>
        </aside>
      )}

      {/* Right Main Workspace */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {teamDrawerSlot}

        {/* Toolbar */}
        <div
          className="px-4 py-2 border-b chaldea-divider flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs"
          style={{ background: "var(--bg-panel)" }}
        >
          <div className="flex items-center gap-2">
            {!sidebarOpen && (
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border font-medium cursor-pointer"
                style={{
                  background: "var(--accent-gold-bg)",
                  borderColor: "var(--accent-gold-border)",
                  color: "var(--accent-gold)",
                }}
              >
                <PanelLeftOpen className="w-3.5 h-3.5" />
                展开礼装侧栏
              </button>
            )}
            {mode === "filter" ? (
              <span style={{ color: "var(--text-secondary)" }}>
                共筛出{" "}
                <strong style={{ color: "var(--accent-gold)" }}>
                  {filtered.length}
                </strong>{" "}
                张礼装 · 点击看高清详情，按住可拖入上方配队栏
              </span>
            ) : (
              <span style={{ color: "var(--text-secondary)" }}>
                当前盘点视图：
                <strong style={{ color: "var(--accent-gold)" }}>
                  {mode === "event"
                    ? "活动礼装整理"
                    : mode === "exp"
                    ? "经验礼装收集"
                    : "情人节礼装图鉴"}
                </strong>
              </span>
            )}
          </div>

          {mode === "filter" && !teamDrawerOpen && (
            <button
              type="button"
              onClick={onOpenTeamDrawer}
              className="px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer"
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

        {/* Scrollable Content */}
        <div
          ref={scrollRef}
          onScroll={(e) => onSaveScrollTop?.(e.currentTarget.scrollTop)}
          className="flex-1 overflow-y-auto p-3.5"
        >
          {mode !== "filter" ? (
            <CeInventoryPage
              equips={equips}
              account={account}
              servantMap={servantMap}
              onOpenImport={onOpenImport}
              controlledSubTab={mode}
              externalSearch={search}
              onInspectCe={(ce) => setDetailCe(ce)}
            />
          ) : (
            <div
              className={`grid gap-2.5 ${
                sidebarOpen
                  ? "grid-cols-1 lg:grid-cols-2 xl:grid-cols-3"
                  : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
              }`}
            >
              {filtered.slice(0, displayLimit).map((ce) => {
                const pinned = favSet.has(ce.id);
                const traitSummary = ce.triggerTraitGroups
                  .map((g) => g.map(formatTraitLabel).join("且"))
                  .join(" / ");

                return (
                  <div
                    key={ce.id}
                    onClick={() => setDetailCe(ce)}
                    onPointerDown={(e) => {
                      if ((e.target as HTMLElement).closest("button")) return;
                      beginPointerDrag(
                        {
                          kind: "ce-from-pool",
                          ceId: ce.id,
                          name: ce.name,
                          face: resolveFgoImageUrl(ce.face),
                        },
                        e
                      );
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setCtxMenu({ x: e.clientX, y: e.clientY, equip: ce });
                    }}
                    className="perf-card rounded-xl chaldea-card p-2.5 flex gap-2.5 transition-colors duration-150 select-none cursor-pointer"
                    style={{
                      borderColor: pinned
                        ? "var(--accent-gold-border)"
                        : rarityBorderVar(ce.rarity),
                    }}
                  >
                    <div className="relative shrink-0">
                      <img
                        src={resolveFgoImageUrl(ce.face)}
                        alt={ce.name}
                        loading="lazy"
                        draggable={false}
                        className="w-14 h-14 rounded-lg border-2 object-cover"
                        style={{ borderColor: rarityBorderVar(ce.rarity) }}
                      />
                      <span className="absolute -bottom-1 -right-1 px-1 rounded bg-black/85 text-[10px] text-[#f3cb74]">
                        C{ce.cost}
                      </span>
                    </div>

                    <div className="min-w-0 flex-1 flex flex-col gap-1">
                      <div className="flex items-start justify-between gap-1">
                        <div className="min-w-0">
                          <div
                            className="text-xs font-semibold truncate flex items-center gap-1"
                            style={{ color: "var(--text-primary)" }}
                            title={ce.name}
                          >
                            <GripVertical className="w-3 h-3 shrink-0 opacity-45" />
                            <span className="truncate">{ce.name}</span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1 mt-0.5">
                            <span
                              className="text-[10px]"
                              style={{ color: "var(--accent-gold)" }}
                            >
                              {"★".repeat(ce.rarity)}
                            </span>
                            {((ce.atkMax ?? 0) > 0 || (ce.hpMax ?? 0) > 0) && (
                              <span
                                className="text-[10px] tabular-nums"
                                style={{ color: "var(--text-muted)" }}
                                title={`满级满破白值：ATK ${ce.atkMax ?? 0} / HP ${ce.hpMax ?? 0}`}
                              >
                                ATK {ce.atkMax ?? 0} / HP {ce.hpMax ?? 0}
                              </span>
                            )}
                            {(() => {
                              const h = holdingMap.get(ce.id);
                              if (!h || (h.bestLv ?? 0) <= 0) return null;
                              const isMlb = (h.bestLimitCount ?? 0) >= 4;
                              if (!isMlb && (h.bestLv ?? 1) <= 1 && (h.bestLimitCount ?? 0) === 0) {
                                return null;
                              }
                              return (
                                <span
                                  className="px-1 rounded text-[9px] font-semibold tabular-nums border"
                                  style={
                                    isMlb
                                      ? {
                                          background: "var(--accent-gold-bg)",
                                          borderColor: "var(--accent-gold-border)",
                                          color: "var(--accent-gold)",
                                        }
                                      : {
                                          background: "var(--accent-cyan-bg)",
                                          borderColor: "var(--accent-cyan-border)",
                                          color: "var(--accent-cyan)",
                                        }
                                  }
                                  title={`当前最高练度：Lv.${h.bestLv}${
                                    isMlb ? " 满破" : ` ${h.bestLimitCount}破`
                                  } · ATK ${h.bestAtk ?? 0} / HP ${h.bestHp ?? 0}`}
                                >
                                  Lv.{h.bestLv}
                                  {isMlb ? " 满破" : ` ${h.bestLimitCount}破`}
                                </span>
                              );
                            })()}
                            {ce.isEventLimited && (
                              <span
                                className="px-1 rounded text-[9px] font-medium"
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
                                className="px-1 rounded text-[9px] font-medium"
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
                                className="px-1 rounded text-[9px] font-medium"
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
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleFavoriteCe(ce.id);
                          }}
                          title={pinned ? "移出常用池" : "加入配队常用池"}
                          className="p-1 rounded-md border shrink-0 transition-colors cursor-pointer"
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
                          className="text-[10px] truncate"
                          style={{ color: "var(--status-safe)" }}
                        >
                          适用：{traitSummary}
                        </div>
                      )}

                      <p
                        className="text-[11px] line-clamp-2 leading-snug"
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
          )}
        </div>
      </div>

      {/* CE Detail Modal (preserves underlying scroll position 100%) */}
      {detailCe && (
        <div
          onClick={() => setDetailCe(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4 anim-backdrop"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl rounded-2xl chaldea-panel shadow-2xl overflow-hidden flex flex-col max-h-[84vh] anim-modal-pop"
          >
            <div className="px-4 py-3 border-b chaldea-divider flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="text-xs font-mono"
                  style={{ color: "var(--text-muted)" }}
                >
                  No.{detailCe.collectionNo}
                </span>
                <h3
                  className="text-sm font-bold truncate"
                  style={{ color: "var(--text-primary)" }}
                >
                  {detailCe.name}
                </h3>
                <span
                  className="text-xs"
                  style={{ color: "var(--accent-gold)" }}
                >
                  ★{detailCe.rarity} · C{detailCe.cost}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => onToggleFavoriteCe(detailCe.id)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer"
                  style={
                    favSet.has(detailCe.id)
                      ? {
                          background: "var(--accent-gold-bg)",
                          borderColor: "var(--accent-gold-border)",
                          color: "var(--accent-gold)",
                        }
                      : {
                          background: "var(--bg-control)",
                          borderColor: "var(--border-subtle)",
                          color: "var(--text-primary)",
                        }
                  }
                >
                  <Pin className="w-3.5 h-3.5" />
                  {favSet.has(detailCe.id) ? "已在常用池" : "加入常用池"}
                </button>
                <button
                  type="button"
                  onClick={() => setDetailCe(null)}
                  className="p-1 rounded-lg hover:bg-[var(--bg-subtle)] cursor-pointer"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-4 overflow-y-auto grid grid-cols-1 sm:grid-cols-[200px_1fr] gap-4">
              <div
                className="relative w-full aspect-[512/724] max-h-[300px] rounded-xl overflow-hidden border flex items-center justify-center"
                style={{
                  borderColor: rarityBorderVar(detailCe.rarity),
                  background: "var(--bg-control)",
                }}
              >
                {!detailImgLoaded && (
                  <div className="absolute inset-0 flex items-center justify-center text-xs animate-pulse" style={{ color: "var(--text-muted)" }}>
                    加载礼装卡面...
                  </div>
                )}
                <img
                  key={detailGraphUrl}
                  src={detailGraphUrl}
                  alt={detailCe.name}
                  onLoad={() => setDetailImgLoaded(true)}
                  className="w-full h-full object-cover transition-opacity duration-200"
                  style={{ opacity: detailImgLoaded ? 1 : 0 }}
                />
              </div>

              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  <div
                    className="rounded-lg p-2 border"
                    style={{
                      background: "var(--bg-control)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <div className="text-[10px]" style={{ color: "var(--text-muted)" }}>
                      ATK（Lv.1 → 满级）
                    </div>
                    <div className="font-bold mt-0.5 tabular-nums" style={{ color: "var(--text-primary)" }}>
                      {(detailCe.atkBase ?? 0).toLocaleString()} →{" "}
                      {(detailCe.atkMax ?? 0).toLocaleString()}
                    </div>
                  </div>
                  <div
                    className="rounded-lg p-2 border"
                    style={{
                      background: "var(--bg-control)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <div className="text-[10px]" style={{ color: "var(--text-muted)" }}>
                      HP（Lv.1 → 满级）
                    </div>
                    <div className="font-bold mt-0.5 tabular-nums" style={{ color: "var(--text-primary)" }}>
                      {(detailCe.hpBase ?? 0).toLocaleString()} →{" "}
                      {(detailCe.hpMax ?? 0).toLocaleString()}
                    </div>
                  </div>
                </div>

                {detailHolding && (
                  <div
                    className="rounded-xl p-2.5 border space-y-1.5"
                    style={{
                      background: "var(--bg-control)",
                      borderColor: "var(--accent-gold-border)",
                    }}
                  >
                    {(detailHolding.bestLv ?? 0) > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span
                          className="font-bold flex items-center gap-1.5"
                          style={{ color: "var(--accent-gold)" }}
                        >
                          当前最高练度：Lv.{detailHolding.bestLv}
                          <span
                            className="px-1.5 py-0.2 rounded text-[10px] border"
                            style={{
                              background:
                                (detailHolding.bestLimitCount ?? 0) >= 4
                                  ? "var(--accent-gold-bg)"
                                  : "var(--accent-cyan-bg)",
                              borderColor:
                                (detailHolding.bestLimitCount ?? 0) >= 4
                                  ? "var(--accent-gold-border)"
                                  : "var(--accent-cyan-border)",
                              color:
                                (detailHolding.bestLimitCount ?? 0) >= 4
                                  ? "var(--accent-gold)"
                                  : "var(--accent-cyan)",
                            }}
                          >
                            {(detailHolding.bestLimitCount ?? 0) >= 4
                              ? "满破"
                              : `${detailHolding.bestLimitCount ?? 0}破`}
                          </span>
                        </span>
                        <span
                          className="font-semibold tabular-nums"
                          style={{ color: "var(--text-primary)" }}
                        >
                          当前 ATK {(detailHolding.bestAtk ?? 0).toLocaleString()} / HP{" "}
                          {(detailHolding.bestHp ?? 0).toLocaleString()}
                        </span>
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-3 text-[11px]">
                      <span style={{ color: "var(--text-primary)" }}>
                        仓库 <strong>{detailHolding.warehouseTotal}</strong>（满破{" "}
                        {detailHolding.warehouseMlb} · 散{" "}
                        {detailHolding.warehouseLoose}）
                      </span>
                      <span style={{ color: "var(--accent-cyan)" }}>
                        保管室 <strong>{detailHolding.storageTotal}</strong>（满破{" "}
                        {detailHolding.storageMlb} · 散{" "}
                        {detailHolding.storageLoose}）
                      </span>
                      {detailHolding.presentBox > 0 && (
                        <span style={{ color: "var(--accent-gold)" }}>
                          礼物箱 <strong>{detailHolding.presentBox}</strong>
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {detailCe.baseDetail && detailCe.baseDetail !== detailCe.detail && (
                  <div className="space-y-1">
                    <div
                      className="font-semibold"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      未满破效果（初始）
                    </div>
                    <p
                      className="leading-relaxed whitespace-pre-line rounded-lg p-2.5 border"
                      style={{
                        background: "var(--bg-control)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {detailCe.baseDetail}
                    </p>
                  </div>
                )}

                <div className="space-y-1">
                  <div className="font-semibold" style={{ color: "var(--accent-gold)" }}>
                    {detailCe.baseDetail && detailCe.baseDetail !== detailCe.detail
                      ? "最大解放效果（满破）"
                      : "常驻效果"}
                  </div>
                  <p
                    className="leading-relaxed whitespace-pre-line rounded-lg p-2.5 border"
                    style={{
                      background: "var(--bg-control)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {detailCe.detail || "无常驻效果描述"}
                  </p>
                </div>

                {detailCe.eventDetail && (
                  <div className="space-y-1">
                    <div className="font-semibold" style={{ color: "var(--accent-cyan)" }}>
                      活动限定效果
                    </div>
                    <p
                      className="leading-relaxed whitespace-pre-line rounded-lg p-2.5 border"
                      style={{
                        background: "var(--bg-control)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--accent-cyan)",
                      }}
                    >
                      {detailCe.eventDetail}
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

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
            className="w-full px-3 py-2 text-left hover:bg-[var(--bg-subtle)] flex items-center gap-2 cursor-pointer"
            style={{ color: "var(--accent-gold)" }}
          >
            {favSet.has(ctxMenu.equip.id) ? (
              <>
                <PinOff
                  className="w-3.5 h-3.5"
                  style={{ color: "var(--status-danger)" }}
                />
                从配队常用池移出
              </>
            ) : (
              <>
                <Pin className="w-3.5 h-3.5" />
                加入到配队常用池
              </>
            )}
          </button>
        </div>
      )}
    </div>
  );
};
