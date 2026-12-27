import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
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
  ServerProgressMode,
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

type CeSortKey =
  | "collectionNo"
  | "rarity"
  | "bestLv"
  | "limitCount"
  | "atk"
  | "hp"
  | "cost"
  | "initialNp"
  | "ownedCount";

type SortDir = "asc" | "desc";

interface CeSortState {
  key: CeSortKey;
  dir: SortDir;
}

const CE_SORT_STORAGE_KEY = "fgo-codex-ce-sort";

const CE_SORT_OPTIONS: ReadonlyArray<{
  key: CeSortKey;
  label: string;
  defaultDir: SortDir;
}> = [
  { key: "collectionNo", label: "编号", defaultDir: "asc" },
  { key: "rarity", label: "稀有度", defaultDir: "desc" },
  { key: "bestLv", label: "当前最高等级", defaultDir: "desc" },
  { key: "limitCount", label: "突破数（满破优先）", defaultDir: "desc" },
  { key: "atk", label: "当前 ATK", defaultDir: "desc" },
  { key: "hp", label: "当前 HP", defaultDir: "desc" },
  { key: "cost", label: "Cost", defaultDir: "desc" },
  { key: "initialNp", label: "初始 NP", defaultDir: "desc" },
  { key: "ownedCount", label: "持有总数", defaultDir: "desc" },
];

function loadStoredCeSort(): CeSortState {
  try {
    const raw = window.localStorage.getItem(CE_SORT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CeSortState>;
      const validKey = CE_SORT_OPTIONS.some((o) => o.key === parsed.key);
      const validDir = parsed.dir === "asc" || parsed.dir === "desc";
      if (validKey && validDir) {
        return { key: parsed.key as CeSortKey, dir: parsed.dir as SortDir };
      }
    }
  } catch {
    // ignore storage errors
  }
  return { key: "collectionNo", dir: "asc" };
}

function hasCurrentHoldingStats(
  hasAccount: boolean,
  holding?: CeHolding
): holding is CeHolding {
  if (!hasAccount || !holding) return false;
  return (
    (holding.bestLv ?? 0) > 0 ||
    (holding.bestAtk ?? 0) + (holding.bestHp ?? 0) > 0
  );
}

function getCeOwnedTotal(holding?: CeHolding): number {
  if (!holding) return 0;
  return (
    (holding.warehouseTotal ?? 0) +
    (holding.storageTotal ?? 0) +
    (holding.presentBox ?? 0)
  );
}

interface CeCodexPageProps {
  equips: MasterEquip[];
  account: ParsedAccount | null;
  serverMode?: ServerProgressMode;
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
  serverMode = "cn",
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
  const [hideEventLimited, setHideEventLimited] = useState(true);
  const [hideServantBondCe, setHideServantBondCe] = useState(true);
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [onlyJpUnimplemented, setOnlyJpUnimplemented] = useState(false);
  const [sortState, setSortState] = useState<CeSortState>(() =>
    loadStoredCeSort()
  );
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
    try {
      window.localStorage.setItem(CE_SORT_STORAGE_KEY, JSON.stringify(sortState));
    } catch {
      // ignore storage errors
    }
  }, [sortState]);

  useEffect(() => {
    if (serverMode !== "jp") {
      if (onlyJpUnimplemented) setOnlyJpUnimplemented(false);
      if (detailCe?.serverStatus === "jp_only") setDetailCe(null);
    }
  }, [serverMode, onlyJpUnimplemented, detailCe]);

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
    onlyJpUnimplemented,
    sortState,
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

  const handleSortKeyChange = (key: CeSortKey) => {
    const opt = CE_SORT_OPTIONS.find((o) => o.key === key);
    setSortState({ key, dir: opt?.defaultDir ?? "desc" });
  };

  const toggleSortDir = () => {
    setSortState((prev) => ({
      ...prev,
      dir: prev.dir === "asc" ? "desc" : "asc",
    }));
  };

  const filtered = useMemo(() => {
    const jpFilterActive = serverMode === "jp" && onlyJpUnimplemented;
    const matched = equips.filter((ce) => {
      if (jpFilterActive && ce.serverStatus !== "jp_only") return false;
      if (hideServantBondCe && ce.isServantBondCe) return false;
      if (hideEventLimited && ce.isEventLimited) return false;
      if (onlyFavorites && !favSet.has(ce.id)) return false;
      if (onlyOwned && !jpFilterActive && hasAccount && !ownedCeIds.has(ce.id)) {
        return false;
      }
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

    const { key, dir } = sortState;
    const mult = dir === "asc" ? 1 : -1;

    return [...matched].sort((a, b) => {
      const ha = holdingMap.get(a.id);
      const hb = holdingMap.get(b.id);
      const aHeldStats = hasCurrentHoldingStats(hasAccount, ha);
      const bHeldStats = hasCurrentHoldingStats(hasAccount, hb);

      // Ownership-dependent sorting always places unheld entries last
      if (key === "bestLv" || key === "limitCount" || key === "ownedCount") {
        const aHas =
          key === "ownedCount" ? getCeOwnedTotal(ha) > 0 : aHeldStats;
        const bHas =
          key === "ownedCount" ? getCeOwnedTotal(hb) > 0 : bHeldStats;
        if (!aHas && !bHas) return a.collectionNo - b.collectionNo;
        if (!aHas) return 1;
        if (!bHas) return -1;
      }

      let cmp = 0;
      switch (key) {
        case "collectionNo":
          cmp = (a.collectionNo - b.collectionNo) * mult;
          break;
        case "rarity":
          cmp = (a.rarity - b.rarity) * mult;
          break;
        case "bestLv":
          cmp = ((ha?.bestLv ?? 0) - (hb?.bestLv ?? 0)) * mult;
          break;
        case "limitCount": {
          cmp = ((ha?.bestLimitCount ?? 0) - (hb?.bestLimitCount ?? 0)) * mult;
          if (cmp === 0) {
            cmp = ((ha?.bestLv ?? 0) - (hb?.bestLv ?? 0)) * mult;
          }
          break;
        }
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
          cmp = (getCeOwnedTotal(ha) - getCeOwnedTotal(hb)) * mult;
          break;
      }

      if (cmp !== 0) return cmp;
      return a.collectionNo - b.collectionNo;
    });
  }, [
    equips,
    serverMode,
    onlyJpUnimplemented,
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
    sortState,
    holdingMap,
  ]);

  const totalEffectSelected = lockedEffects.length + optionalEffects.length;
  const totalFilterCount =
    totalEffectSelected +
    selectedRarities.length +
    (search.trim() ? 1 : 0) +
    (onlyFavorites ? 1 : 0) +
    (onlyJpUnimplemented ? 1 : 0);

  const resetFilters = () => {
    setSearch("");
    setLockedEffects([]);
    setOptionalEffects([]);
    setOptionalMin(1);
    setSelectedRarities([]);
    setOnlyFavorites(false);
    setOnlyJpUnimplemented(false);
  };

  const detailHolding = detailCe ? holdingMap.get(detailCe.id) : undefined;
  const detailHasCurrentStats = hasCurrentHoldingStats(hasAccount, detailHolding);
  const detailGraphUrl = detailCe
    ? resolveFgoImageUrl(detailCe.charaGraph || detailCe.face)
    : "";

  return (
    <div className="h-[calc(100vh-var(--app-header-h,54px))] flex overflow-hidden anim-page-enter">
      {/* Left Collapsible CE Codex Sidebar (widened to 340px / 21.25rem) */}
      {sidebarOpen && (
        <aside
          className="w-[21.25rem] max-w-[38vw] shrink-0 h-full border-r chaldea-divider flex flex-col overflow-hidden"
          style={{ background: "var(--bg-panel)" }}
        >
          {/* Sidebar Header + Search */}
          <div
            className="p-2.5 border-b chaldea-divider space-y-2 shrink-0"
            style={{ background: "var(--bg-header)" }}
          >
            <div className="flex items-center justify-between gap-1.5">
              <div
                className="flex items-center gap-1.5 text-[0.8125rem] font-bold"
                style={{ color: "var(--accent-gold)" }}
              >
                <Layers className="w-4 h-4" />
                礼装图鉴
              </div>
              <div className="flex items-center gap-1">
                {mode === "filter" && totalFilterCount > 0 && (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md border text-xs cursor-pointer hover:bg-[var(--bg-subtle)]"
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
                className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2"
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
                  className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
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
                className="text-xs font-semibold"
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
                      className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors"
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
                    className="text-xs font-semibold"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    范围与常用池
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 text-xs">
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
                    {serverMode === "jp" && (
                      <label
                        className="inline-flex items-center gap-1.5 cursor-pointer font-medium col-span-2"
                        style={{ color: "var(--status-np)" }}
                      >
                        <input
                          type="checkbox"
                          checked={onlyJpUnimplemented}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setOnlyJpUnimplemented(checked);
                            if (checked && onlyOwned) {
                              setOnlyOwned(false);
                            }
                          }}
                        />
                        仅看日服未实装
                      </label>
                    )}
                  </div>
                </div>

                {/* Rarity */}
                <div className="space-y-1.5 pt-2.5 border-t chaldea-divider">
                  <div
                    className="text-xs font-semibold"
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
                      className="text-xs font-semibold"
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
                        className="text-[0.6875rem] hover:underline cursor-pointer"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        清空 ({totalEffectSelected})
                      </button>
                    )}
                  </div>
                  <div
                    className="text-[0.6875rem]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    左键备选 · 右键/点锁设为必选
                  </div>

                  {(lockedEffects.length > 0 || optionalEffects.length > 0) && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {lockedEffects.length > 0 && (
                        <span
                          className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[0.6875rem] font-medium border"
                          style={{
                            background: "var(--accent-gold-bg)",
                            borderColor: "var(--accent-gold-border)",
                            color: "var(--accent-gold)",
                          }}
                        >
                          <Lock className="w-3 h-3" />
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

                  <div className="grid grid-cols-2 gap-1.5">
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
                          className="flex items-center gap-1 pl-1.5 pr-1 py-1 rounded-lg border text-xs cursor-pointer select-none"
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
                              <Lock className="w-3 h-3" />
                            ) : (
                              <Unlock className="w-3 h-3" />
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
          <div className="flex flex-wrap items-center gap-2">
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

          <div className="flex flex-wrap items-center gap-2">
            {mode === "filter" && (
              <div className="flex items-center gap-1.5">
                <select
                  value={sortState.key}
                  onChange={(e) =>
                    handleSortKeyChange(e.target.value as CeSortKey)
                  }
                  aria-label="礼装排序方式"
                  className="rounded-lg chaldea-input px-2 py-1 text-xs cursor-pointer"
                >
                  {CE_SORT_OPTIONS.map((opt) => (
                    <option key={opt.key} value={opt.key}>
                      排序：{opt.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={toggleSortDir}
                  title={
                    sortState.dir === "asc"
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
                  {sortState.dir === "asc" ? (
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
            )}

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
                const holding = holdingMap.get(ce.id);
                const showCurrentStats = hasCurrentHoldingStats(
                  hasAccount,
                  holding
                );
                const ownedTotal = getCeOwnedTotal(holding);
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
                            {ce.serverStatus === "jp_only" && (
                              <span
                                className="px-1 py-0 rounded border text-[0.625rem] font-semibold leading-tight shrink-0"
                                style={{
                                  background: "var(--status-np-bg)",
                                  borderColor: "var(--status-np)",
                                  color: "var(--status-np)",
                                }}
                                title="日服未实装概念礼装"
                              >
                                日服
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                            <span
                              className="text-[0.6875rem]"
                              style={{ color: "var(--accent-gold)" }}
                            >
                              {"★".repeat(ce.rarity)}
                            </span>
                            {showCurrentStats ? (
                              <span
                                className="text-[0.6875rem] font-medium tabular-nums"
                                style={{ color: "var(--text-primary)" }}
                                title={`当前最高练度白值：ATK ${holding.bestAtk ?? 0} / HP ${holding.bestHp ?? 0}（满级 ATK ${ce.atkMax ?? 0} / HP ${ce.hpMax ?? 0}）`}
                              >
                                ATK {holding.bestAtk ?? 0} / HP{" "}
                                {holding.bestHp ?? 0}
                              </span>
                            ) : (
                              ((ce.atkMax ?? 0) > 0 || (ce.hpMax ?? 0) > 0) && (
                                <span
                                  className="text-[0.6875rem] tabular-nums"
                                  style={{ color: "var(--text-muted)" }}
                                  title={`满级满破白值：ATK ${ce.atkMax ?? 0} / HP ${ce.hpMax ?? 0}`}
                                >
                                  满级 ATK {ce.atkMax ?? 0} / HP {ce.hpMax ?? 0}
                                </span>
                              )
                            )}
                            {showCurrentStats && (holding.bestLv ?? 0) > 0 && (() => {
                              const isMlb = (holding.bestLimitCount ?? 0) >= 4;
                              const lbCount = holding.bestLimitCount ?? 0;
                              return (
                                <span
                                  className="px-1 rounded text-[0.6875rem] font-semibold tabular-nums border leading-tight"
                                  style={
                                    isMlb
                                      ? {
                                          background: "var(--accent-gold-bg)",
                                          borderColor:
                                            "var(--accent-gold-border)",
                                          color: "var(--accent-gold)",
                                        }
                                      : {
                                          background: "var(--accent-cyan-bg)",
                                          borderColor:
                                            "var(--accent-cyan-border)",
                                          color: "var(--accent-cyan)",
                                        }
                                  }
                                  title={`当前最高练度：Lv.${holding.bestLv}${
                                    isMlb ? " 满破" : ` ${lbCount}破`
                                  } · ATK ${holding.bestAtk ?? 0} / HP ${
                                    holding.bestHp ?? 0
                                  }`}
                                >
                                  Lv.{holding.bestLv}
                                  {isMlb
                                    ? " 满破"
                                    : lbCount > 0
                                    ? ` ${lbCount}破`
                                    : ""}
                                </span>
                              );
                            })()}
                            {hasAccount && ownedTotal > 0 && (
                              <span
                                className="text-[0.6875rem] tabular-nums"
                                style={{ color: "var(--text-muted)" }}
                                title={`仓库 ${holding?.warehouseTotal ?? 0} · 保管室 ${holding?.storageTotal ?? 0} · 礼物箱 ${holding?.presentBox ?? 0}`}
                              >
                                ×{ownedTotal}
                              </span>
                            )}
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
                {detailCe.serverStatus === "jp_only" && (
                  <span
                    className="px-1.5 py-0.2 rounded border text-[0.6875rem] font-semibold shrink-0"
                    style={{
                      background: "var(--status-np-bg)",
                      borderColor: "var(--status-np)",
                      color: "var(--status-np)",
                    }}
                    title="日服未来视 · 国服尚未实装"
                  >
                    日服
                  </span>
                )}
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

              <div className="space-y-3 text-[0.8125rem]">
                {/* 3-Tier Stat Breakdown: Lv.1 (Initial) / Current Highest Copy (if owned) / Max Lv MLB */}
                <div
                  className={`grid gap-2 ${
                    detailHasCurrentStats
                      ? "grid-cols-1 sm:grid-cols-3"
                      : "grid-cols-2"
                  }`}
                >
                  <div
                    className="rounded-lg p-2.5 border"
                    style={{
                      background: "var(--bg-control)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <div
                      className="text-xs font-medium"
                      style={{ color: "var(--text-muted)" }}
                    >
                      Lv.1（初始）
                    </div>
                    <div
                      className="font-bold mt-1 tabular-nums text-[0.8125rem]"
                      style={{ color: "var(--text-primary)" }}
                    >
                      ATK {(detailCe.atkBase ?? 0).toLocaleString()}
                    </div>
                    <div
                      className="font-semibold tabular-nums text-xs mt-0.5"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      HP {(detailCe.hpBase ?? 0).toLocaleString()}
                    </div>
                  </div>

                  {detailHasCurrentStats && detailHolding && (
                    <div
                      className="rounded-lg p-2.5 border"
                      style={{
                        background: "var(--accent-gold-bg)",
                        borderColor: "var(--accent-gold-border)",
                      }}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span
                          className="text-xs font-semibold"
                          style={{ color: "var(--accent-gold)" }}
                        >
                          当前最高练度
                        </span>
                        <span
                          className="px-1.5 py-0 rounded text-[0.6875rem] font-semibold border tabular-nums"
                          style={{
                            background:
                              (detailHolding.bestLimitCount ?? 0) >= 4
                                ? "var(--bg-panel-solid)"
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
                          Lv.{detailHolding.bestLv ?? 1}{" "}
                          {(detailHolding.bestLimitCount ?? 0) >= 4
                            ? "满破"
                            : `${detailHolding.bestLimitCount ?? 0}破`}
                        </span>
                      </div>
                      <div
                        className="font-bold mt-1 tabular-nums text-[0.8125rem]"
                        style={{ color: "var(--text-primary)" }}
                      >
                        ATK {(detailHolding.bestAtk ?? 0).toLocaleString()}
                      </div>
                      <div
                        className="font-semibold tabular-nums text-xs mt-0.5"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        HP {(detailHolding.bestHp ?? 0).toLocaleString()}
                      </div>
                    </div>
                  )}

                  <div
                    className="rounded-lg p-2.5 border"
                    style={{
                      background: "var(--bg-control)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <div
                      className="text-xs font-medium"
                      style={{ color: "var(--accent-cyan)" }}
                    >
                      满级满破
                    </div>
                    <div
                      className="font-bold mt-1 tabular-nums text-[0.8125rem]"
                      style={{ color: "var(--text-primary)" }}
                    >
                      ATK {(detailCe.atkMax ?? 0).toLocaleString()}
                    </div>
                    <div
                      className="font-semibold tabular-nums text-xs mt-0.5"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      HP {(detailCe.hpMax ?? 0).toLocaleString()}
                    </div>
                  </div>
                </div>

                {detailHolding && (
                  <div
                    className="rounded-xl p-2.5 border space-y-1"
                    style={{
                      background: "var(--bg-control)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <div className="flex flex-wrap items-center gap-3 text-xs">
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
                      <span
                        className="ml-auto font-semibold"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        合计 {getCeOwnedTotal(detailHolding)} 张
                      </span>
                    </div>
                  </div>
                )}

                {detailCe.baseDetail && detailCe.baseDetail !== detailCe.detail && (
                  <div className="space-y-1">
                    <div
                      className="font-semibold text-xs"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      未满破效果（初始）
                    </div>
                    <p
                      className="leading-relaxed whitespace-pre-line rounded-lg p-2.5 border text-[0.8125rem]"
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
                  <div className="font-semibold text-xs" style={{ color: "var(--accent-gold)" }}>
                    {detailCe.baseDetail && detailCe.baseDetail !== detailCe.detail
                      ? "最大解放效果（满破）"
                      : "常驻效果"}
                  </div>
                  <p
                    className="leading-relaxed whitespace-pre-line rounded-lg p-2.5 border text-[0.8125rem]"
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
                    <div className="font-semibold text-xs" style={{ color: "var(--accent-cyan)" }}>
                      活动限定效果
                    </div>
                    <p
                      className="leading-relaxed whitespace-pre-line rounded-lg p-2.5 border text-[0.8125rem]"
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
