import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ArrowDownWideNarrow,
  ArrowLeft,
  ArrowUpNarrowWide,
  BookOpen,
  CheckCircle2,
  Columns2,
  Crosshair,
  LayoutGrid,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import {
  EnrichedServant,
  MasterEquip,
  NpCardType,
  NpTargetType,
  ServerProgressMode,
} from "../types";
import {
  CLASS_CN_FULL_MAP,
  CLASS_CN_MAP,
  NP_CARD_LABELS,
  NP_TARGET_LABELS,
  OFFICIAL_CLASS_ORDER,
  getClassDisplayLabel,
  getClassFilterKey,
  matchesNpFilters,
} from "../utils/bondCalc";
import { FgoClassIcon } from "./FgoIcons";
import { npCardStyle, npTargetShort } from "./ServantCard";
import { ServantDetailPanel } from "./ServantDetailPanel";
import { matchesServantSearch } from "../utils/fgoAliases";
import { resolveFgoImageUrl } from "../utils/imageUrl";
import { useAppDrag } from "../utils/dragContext";

export interface CodexInitialFilter {
  selectedSvtId?: number | null;
  nonce?: number;
}

type SvtCodexViewMode = "grid" | "split";

type SvtSortKey =
  | "collectionNo"
  | "rarity"
  | "lv"
  | "npLv"
  | "bondRank"
  | "atk"
  | "hp"
  | "classOrder";

type SortDir = "asc" | "desc";

interface SvtSortState {
  key: SvtSortKey;
  dir: SortDir;
}

const VIEW_STORAGE_KEY = "fgo-codex-svt-view";
const SORT_STORAGE_KEY = "fgo-codex-svt-sort";

const CLASS_ORDER_LIST = OFFICIAL_CLASS_ORDER;

const CLASS_ORDER_INDEX: Record<string, number> = Object.fromEntries(
  CLASS_ORDER_LIST.map((cls, idx) => [cls, idx])
);

const SVT_SORT_OPTIONS: ReadonlyArray<{
  key: SvtSortKey;
  label: string;
  defaultDir: SortDir;
}> = [
  { key: "collectionNo", label: "编号", defaultDir: "asc" },
  { key: "rarity", label: "稀有度", defaultDir: "desc" },
  { key: "lv", label: "当前等级", defaultDir: "desc" },
  { key: "npLv", label: "宝具等级", defaultDir: "desc" },
  { key: "bondRank", label: "羁绊等级", defaultDir: "desc" },
  { key: "atk", label: "ATK", defaultDir: "desc" },
  { key: "hp", label: "HP", defaultDir: "desc" },
  { key: "classOrder", label: "职阶顺序", defaultDir: "asc" },
];

function loadStoredViewMode(): SvtCodexViewMode {
  try {
    const raw = window.localStorage.getItem(VIEW_STORAGE_KEY);
    if (raw === "grid" || raw === "split") return raw;
  } catch {
    // ignore storage errors
  }
  return "grid";
}

function loadStoredSort(): SvtSortState {
  try {
    const raw = window.localStorage.getItem(SORT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SvtSortState>;
      const validKey = SVT_SORT_OPTIONS.some((o) => o.key === parsed.key);
      const validDir = parsed.dir === "asc" || parsed.dir === "desc";
      if (validKey && validDir) {
        return { key: parsed.key as SvtSortKey, dir: parsed.dir as SortDir };
      }
    }
  } catch {
    // ignore storage errors
  }
  return { key: "collectionNo", dir: "asc" };
}

function rarityBorderVar(rarity: number): string {
  if (rarity >= 5) return "var(--rarity-5)";
  if (rarity === 4) return "var(--rarity-4)";
  if (rarity === 3) return "var(--rarity-3)";
  return "var(--rarity-low)";
}

interface ServantCodexPageProps {
  servants: EnrichedServant[];
  hasAccount: boolean;
  masterRevision?: string;
  serverMode?: ServerProgressMode;
  clearedQuestIds?: Set<number>;
  traitBondCes: MasterEquip[];
  ownedCeIds: Set<number>;
  formatTraitLabel: (t: string) => string;
  teamSvtIds: Set<number>;
  onAddToTeam: (svtId: number) => void;
  onFilterByTrait: (traitKey: string) => void;
  onFilterBySpecialTarget: (targetKey: string) => void;
  initialFilter?: CodexInitialFilter | null;
  teamDrawerSlot?: React.ReactNode;
  savedScrollTop?: number;
  onSaveScrollTop?: (scrollTop: number) => void;
}

export const ServantCodexPage: React.FC<ServantCodexPageProps> = ({
  servants,
  hasAccount,
  masterRevision = "",
  serverMode = "cn",
  clearedQuestIds,
  traitBondCes,
  ownedCeIds,
  formatTraitLabel,
  teamSvtIds,
  onAddToTeam,
  onFilterByTrait,
  onFilterBySpecialTarget,
  initialFilter,
  teamDrawerSlot,
  savedScrollTop = 0,
  onSaveScrollTop,
}) => {
  const { beginPointerDrag } = useAppDrag();
  const [viewMode, setViewMode] = useState<SvtCodexViewMode>(() =>
    loadStoredViewMode()
  );
  const [sortState, setSortState] = useState<SvtSortState>(() =>
    loadStoredSort()
  );
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [searchText, setSearchText] = useState("");
  const [ownFilter, setOwnFilter] = useState<"all" | "owned" | "unowned">("all");
  const [selectedClasses, setSelectedClasses] = useState<string[]>([]);
  const [selectedRarities, setSelectedRarities] = useState<number[]>([]);
  const [selectedNpCards, setSelectedNpCards] = useState<NpCardType[]>([]);
  const [selectedNpTypes, setSelectedNpTypes] = useState<NpTargetType[]>([]);
  const [onlySpecialAtk, setOnlySpecialAtk] = useState(false);
  const [onlyJpDiff, setOnlyJpDiff] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [selectedSvtId, setSelectedSvtId] = useState<number | null>(
    servants[0]?.master.id ?? null
  );
  // In Grid Overview mode, non-null means inspecting that servant's detail view
  const [gridDetailSvtId, setGridDetailSvtId] = useState<number | null>(null);

  const listRef = useRef<HTMLDivElement | null>(null);
  const gridScrollRef = useRef<HTMLDivElement | null>(null);
  const gridScrollTopRef = useRef<number>(savedScrollTop);
  const splitScrollTopRef = useRef<number>(savedScrollTop);
  const lastAppliedNonceRef = useRef<number | undefined>(undefined);

  // Persist view mode & sort preferences
  useEffect(() => {
    try {
      window.localStorage.setItem(VIEW_STORAGE_KEY, viewMode);
    } catch {
      // ignore
    }
  }, [viewMode]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(sortState));
    } catch {
      // ignore
    }
  }, [sortState]);

  // Restore scroll position when mounting / returning to Codex tab
  useEffect(() => {
    if (savedScrollTop <= 0) return;
    requestAnimationFrame(() => {
      if (viewMode === "grid" && gridDetailSvtId === null && gridScrollRef.current) {
        gridScrollRef.current.scrollTop = savedScrollTop;
      } else if (viewMode === "split" && listRef.current) {
        listRef.current.scrollTop = savedScrollTop;
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Strictly restore Grid Overview scroll position when returning from servant detail or switching back to grid
  useLayoutEffect(() => {
    if (viewMode !== "grid" || gridDetailSvtId !== null) return;
    const targetScroll = gridScrollTopRef.current;
    if (gridScrollRef.current) {
      gridScrollRef.current.scrollTop = targetScroll;
    }
    const rafId = requestAnimationFrame(() => {
      if (gridScrollRef.current) {
        gridScrollRef.current.scrollTop = targetScroll;
      }
    });
    return () => cancelAnimationFrame(rafId);
  }, [viewMode, gridDetailSvtId]);

  // Restore Split Detail list scroll position when switching back to split mode
  useLayoutEffect(() => {
    if (viewMode !== "split" || !sidebarOpen) return;
    const targetScroll = splitScrollTopRef.current;
    if (listRef.current && targetScroll > 0) {
      listRef.current.scrollTop = targetScroll;
    }
  }, [viewMode, sidebarOpen]);

  // Jump to specific servant when opened via "在图鉴页打开" (never locks the full codex list)
  useEffect(() => {
    if (!initialFilter) return;
    if (
      initialFilter.nonce !== undefined &&
      initialFilter.nonce === lastAppliedNonceRef.current
    ) {
      return;
    }
    lastAppliedNonceRef.current = initialFilter.nonce;
    if (initialFilter.selectedSvtId) {
      setSelectedSvtId(initialFilter.selectedSvtId);
      if (viewMode === "grid") {
        if (gridScrollRef.current) {
          gridScrollTopRef.current = gridScrollRef.current.scrollTop;
        }
        setGridDetailSvtId(initialFilter.selectedSvtId);
      }
    }
  }, [initialFilter, viewMode]);

  const handleSwitchViewMode = (nextMode: SvtCodexViewMode) => {
    if (nextMode === viewMode) {
      if (nextMode === "grid" && gridDetailSvtId !== null) {
        setGridDetailSvtId(null);
      }
      return;
    }
    if (viewMode === "grid" && gridScrollRef.current) {
      gridScrollTopRef.current = gridScrollRef.current.scrollTop;
    }
    if (viewMode === "split" && listRef.current) {
      splitScrollTopRef.current = listRef.current.scrollTop;
    }
    if (nextMode === "split" && gridDetailSvtId !== null) {
      setSelectedSvtId(gridDetailSvtId);
      setGridDetailSvtId(null);
    }
    if (nextMode === "grid") {
      setGridDetailSvtId(null);
    }
    setViewMode(nextMode);
  };

  const handleOpenDetailFromGrid = (svtId: number) => {
    if (gridScrollRef.current) {
      gridScrollTopRef.current = gridScrollRef.current.scrollTop;
      onSaveScrollTop?.(gridScrollRef.current.scrollTop);
    }
    setSelectedSvtId(svtId);
    setGridDetailSvtId(svtId);
  };

  const handleReturnToGrid = () => {
    setGridDetailSvtId(null);
  };

  const handleServantPointerDown = (
    s: EnrichedServant,
    e: React.PointerEvent
  ) => {
    if ((e.target as HTMLElement).closest("button")) return;
    beginPointerDrag(
      {
        kind: "servant-from-pool",
        svtId: s.master.id,
        name: s.master.name,
        face: resolveFgoImageUrl(s.master.face),
      },
      e
    );
  };

  const handleSortKeyChange = (key: SvtSortKey) => {
    const opt = SVT_SORT_OPTIONS.find((o) => o.key === key);
    setSortState({ key, dir: opt?.defaultDir ?? "desc" });
  };

  const toggleSortDir = () => {
    setSortState((prev) => ({
      ...prev,
      dir: prev.dir === "asc" ? "desc" : "asc",
    }));
  };

  useEffect(() => {
    if (serverMode !== "jp" && onlyJpDiff) {
      setOnlyJpDiff(false);
    }
  }, [serverMode, onlyJpDiff]);

  useEffect(() => {
    if (servants.length === 0) return;
    if (
      gridDetailSvtId !== null &&
      !servants.some((s) => s.master.id === gridDetailSvtId)
    ) {
      setGridDetailSvtId(null);
    }
    if (
      selectedSvtId !== null &&
      !servants.some((s) => s.master.id === selectedSvtId)
    ) {
      setSelectedSvtId(null);
    }
  }, [servants, gridDetailSvtId, selectedSvtId]);

  const jpDiffCount = useMemo(() => {
    if (serverMode !== "jp") return 0;
    return servants.filter(
      (s) => s.master.serverStatus === "jp_only" || Boolean(s.master.hasJpUpgrade)
    ).length;
  }, [servants, serverMode]);

  const toggleOnlyJpDiff = () => {
    setOnlyJpDiff((prev) => {
      const next = !prev;
      if (next && ownFilter === "owned") {
        setOwnFilter("all");
      }
      return next;
    });
  };

  const filteredAndSortedList = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const filtered = servants.filter((s) => {
      if (serverMode === "jp" && onlyJpDiff) {
        if (s.master.serverStatus !== "jp_only" && !s.master.hasJpUpgrade) {
          return false;
        }
      }
      if (hasAccount) {
        if (ownFilter === "owned" && !s.owned) return false;
        if (ownFilter === "unowned" && s.owned) return false;
      }
      if (q && !matchesServantSearch(s.master, q)) return false;
      if (
        selectedClasses.length > 0 &&
        !selectedClasses.includes(getClassFilterKey(s.master.className))
      ) {
        return false;
      }
      if (
        selectedRarities.length > 0 &&
        !selectedRarities.includes(s.master.rarity)
      ) {
        return false;
      }
      if (
        !matchesNpFilters(s.master, {
          selectedCards: selectedNpCards,
          selectedTypes: selectedNpTypes,
          specialAtkMode: onlySpecialAtk ? "has" : "all",
        })
      ) {
        return false;
      }
      return true;
    });

    const { key, dir } = sortState;
    const mult = dir === "asc" ? 1 : -1;

    return [...filtered].sort((a, b) => {
      // Ownership-dependent stats always place unowned servants last
      if (key === "lv" || key === "npLv" || key === "bondRank") {
        if (!a.owned && !b.owned) {
          return a.master.collectionNo - b.master.collectionNo;
        }
        if (!a.owned) return 1;
        if (!b.owned) return -1;
      }

      let cmp = 0;
      switch (key) {
        case "collectionNo":
          cmp = (a.master.collectionNo - b.master.collectionNo) * mult;
          break;
        case "rarity":
          cmp = (a.master.rarity - b.master.rarity) * mult;
          break;
        case "lv":
          cmp = ((a.bestOwned?.lv ?? 0) - (b.bestOwned?.lv ?? 0)) * mult;
          break;
        case "npLv":
          cmp = ((a.bestOwned?.npLv ?? 0) - (b.bestOwned?.npLv ?? 0)) * mult;
          break;
        case "bondRank": {
          cmp = (a.bondRank - b.bondRank) * mult;
          if (cmp === 0) {
            cmp = (a.bondPoints - b.bondPoints) * mult;
          }
          break;
        }
        case "atk":
          cmp = ((a.master.atkMax ?? 0) - (b.master.atkMax ?? 0)) * mult;
          break;
        case "hp":
          cmp = ((a.master.hpMax ?? 0) - (b.master.hpMax ?? 0)) * mult;
          break;
        case "classOrder": {
          const idxA =
            CLASS_ORDER_INDEX[getClassFilterKey(a.master.className)] ?? 99;
          const idxB =
            CLASS_ORDER_INDEX[getClassFilterKey(b.master.className)] ?? 99;
          cmp = (idxA - idxB) * mult;
          if (cmp === 0) {
            cmp = b.master.rarity - a.master.rarity;
          }
          break;
        }
      }

      if (cmp !== 0) return cmp;
      return a.master.collectionNo - b.master.collectionNo;
    });
  }, [
    servants,
    serverMode,
    onlyJpDiff,
    hasAccount,
    ownFilter,
    searchText,
    selectedClasses,
    selectedRarities,
    selectedNpCards,
    selectedNpTypes,
    onlySpecialAtk,
    sortState,
  ]);

  const activeServant = useMemo(() => {
    const targetId =
      viewMode === "grid" ? gridDetailSvtId : selectedSvtId;
    if (targetId) {
      const found = servants.find((s) => s.master.id === targetId);
      if (found) return found;
    }
    return filteredAndSortedList[0] ?? servants[0] ?? null;
  }, [viewMode, gridDetailSvtId, selectedSvtId, servants, filteredAndSortedList]);

  const toggleItem = <T,>(arr: T[], item: T, setter: (v: T[]) => void) => {
    setter(arr.includes(item) ? arr.filter((x) => x !== item) : [...arr, item]);
  };

  const clearAllFilters = () => {
    setSelectedClasses([]);
    setSelectedRarities([]);
    setSelectedNpCards([]);
    setSelectedNpTypes([]);
    setOnlySpecialAtk(false);
    setOnlyJpDiff(false);
  };

  const activeFilterCount =
    selectedClasses.length +
    selectedRarities.length +
    selectedNpCards.length +
    selectedNpTypes.length +
    (onlySpecialAtk ? 1 : 0);

  const renderViewSwitcher = (compact = false) => (
    <div
      className="inline-flex rounded-lg border chaldea-divider overflow-hidden text-xs shrink-0"
      style={{ background: "var(--bg-control)" }}
    >
      <button
        type="button"
        onClick={() => handleSwitchViewMode("grid")}
        title="高密度网格总览视图"
        className={`inline-flex items-center gap-1 ${
          compact ? "px-2 py-1" : "px-2.5 py-1"
        } font-medium cursor-pointer transition-colors`}
        style={
          viewMode === "grid"
            ? {
                background: "var(--accent-gold-bg)",
                color: "var(--accent-gold)",
                fontWeight: 600,
              }
            : { color: "var(--text-secondary)" }
        }
      >
        <LayoutGrid className="w-3.5 h-3.5" />
        网格总览
      </button>
      <button
        type="button"
        onClick={() => handleSwitchViewMode("split")}
        title="左侧列表 + 右侧详情分栏视图"
        className={`inline-flex items-center gap-1 ${
          compact ? "px-2 py-1" : "px-2.5 py-1"
        } font-medium border-l chaldea-divider cursor-pointer transition-colors`}
        style={
          viewMode === "split"
            ? {
                background: "var(--accent-gold-bg)",
                color: "var(--accent-gold)",
                fontWeight: 600,
              }
            : { color: "var(--text-secondary)" }
        }
      >
        <Columns2 className="w-3.5 h-3.5" />
        分栏详情
      </button>
    </div>
  );

  const renderSortControls = (fullWidth = false) => (
    <div className={`flex items-center gap-1.5 ${fullWidth ? "w-full" : ""}`}>
      <select
        value={sortState.key}
        onChange={(e) => handleSortKeyChange(e.target.value as SvtSortKey)}
        aria-label="从者排序方式"
        className={`${
          fullWidth ? "flex-1 min-w-0" : "min-w-[6.75rem]"
        } rounded-lg chaldea-input px-2 py-1 text-xs cursor-pointer`}
      >
        {SVT_SORT_OPTIONS.map((opt) => (
          <option key={opt.key} value={opt.key}>
            排序：{opt.label}
          </option>
        ))}
      </select>
      <button
        type="button"
        onClick={toggleSortDir}
        title={sortState.dir === "asc" ? "当前正序，点击切换倒序" : "当前倒序，点击切换正序"}
        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-xs font-medium cursor-pointer shrink-0 hover:bg-[var(--bg-subtle)]"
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
  );

  const renderFilterControls = (wide = false) => (
    <div
      className={`${
        wide ? "px-4 py-3 border-b" : "pt-2.5 border-t"
      } chaldea-divider space-y-2.5 text-xs`}
      style={wide ? { background: "var(--bg-control)" } : undefined}
    >
      <div className={wide ? "flex flex-wrap items-center gap-3" : "space-y-2"}>
        {/* NP Card + Target + Special Atk */}
        <div className="flex flex-wrap items-center gap-1.5">
          {(["buster", "arts", "quick"] as NpCardType[]).map((c) => {
            const active = selectedNpCards.includes(c);
            const st = npCardStyle(c);
            return (
              <button
                key={c}
                type="button"
                onClick={() =>
                  toggleItem(selectedNpCards, c, setSelectedNpCards)
                }
                className="px-2 py-0.5 rounded-md border font-medium cursor-pointer"
                style={
                  active
                    ? {
                        background: st.bg,
                        borderColor: st.border,
                        color: st.text,
                      }
                    : {
                        background: "var(--bg-card)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-secondary)",
                      }
                }
              >
                {NP_CARD_LABELS[c]}
              </button>
            );
          })}
          {(["single", "aoe", "support"] as NpTargetType[]).map((t) => {
            const active = selectedNpTypes.includes(t);
            return (
              <button
                key={t}
                type="button"
                onClick={() =>
                  toggleItem(selectedNpTypes, t, setSelectedNpTypes)
                }
                className="px-2 py-0.5 rounded-md border font-medium cursor-pointer"
                style={
                  active
                    ? {
                        background: "var(--accent-gold-bg)",
                        borderColor: "var(--accent-gold-border)",
                        color: "var(--accent-gold)",
                      }
                    : {
                        background: "var(--bg-card)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-secondary)",
                      }
                }
              >
                {NP_TARGET_LABELS[t]}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setOnlySpecialAtk(!onlySpecialAtk)}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border font-medium cursor-pointer"
            style={
              onlySpecialAtk
                ? {
                    background: "var(--status-np-bg)",
                    borderColor: "var(--status-np)",
                    color: "var(--status-np)",
                  }
                : {
                    background: "var(--bg-card)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }
            }
          >
            <Crosshair className="w-3 h-3" />
            宝具特攻
          </button>
        </div>

        {/* Rarity */}
        <div
          className={`flex items-center gap-1 ${
            wide ? "min-w-[14rem]" : ""
          }`}
        >
          {[5, 4, 3, 2, 1].map((r) => {
            const active = selectedRarities.includes(r);
            return (
              <button
                key={r}
                type="button"
                onClick={() =>
                  toggleItem(selectedRarities, r, setSelectedRarities)
                }
                className="flex-1 px-2 py-0.5 rounded-md border cursor-pointer"
                style={
                  active
                    ? {
                        background: "var(--accent-gold-bg)",
                        borderColor: "var(--accent-gold-border)",
                        color: "var(--accent-gold)",
                        fontWeight: 600,
                      }
                    : {
                        background: "var(--bg-card)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-secondary)",
                      }
                }
              >
                ★{r}
              </button>
            );
          })}
        </div>

        {wide && activeFilterCount > 0 && (
          <button
            type="button"
            onClick={clearAllFilters}
            className="text-xs font-medium hover:underline cursor-pointer ml-auto"
            style={{ color: "var(--accent-cyan)" }}
          >
            清空图鉴筛选
          </button>
        )}
      </div>

      {/* Classes */}
      <div
        className={
          wide
            ? "flex flex-wrap gap-1.5"
            : "grid grid-cols-5 gap-1"
        }
      >
        {CLASS_ORDER_LIST.map((cls) => {
          const active = selectedClasses.includes(cls);
          return (
            <button
              key={cls}
              type="button"
              onClick={() =>
                toggleItem(selectedClasses, cls, setSelectedClasses)
              }
              className={`flex items-center justify-center gap-1 ${
                wide ? "px-2 py-1" : "py-1"
              } rounded-md border cursor-pointer`}
              style={
                active
                  ? {
                      background: "var(--accent-gold-bg)",
                      borderColor: "var(--accent-gold-border)",
                      color: "var(--accent-gold)",
                      fontWeight: 600,
                    }
                  : {
                      background: "var(--bg-card)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }
              }
            >
              <FgoClassIcon
                classNameName={cls}
                size="w-3.5 h-3.5"
                alt={CLASS_CN_FULL_MAP[cls]}
              />
              <span>
                {wide
                  ? CLASS_CN_FULL_MAP[cls] ?? cls
                  : cls === "beast"
                  ? "兽"
                  : CLASS_CN_MAP[cls]}
              </span>
            </button>
          );
        })}
      </div>

      {!wide && activeFilterCount > 0 && (
        <button
          type="button"
          onClick={clearAllFilters}
          className="text-xs font-medium hover:underline cursor-pointer"
          style={{ color: "var(--accent-cyan)" }}
        >
          清空图鉴筛选
        </button>
      )}
    </div>
  );

  // =========================================================================
  // GRID OVERVIEW MODE (with Seamless Detail Drill-Down & Strict Scroll Save)
  // =========================================================================
  if (viewMode === "grid") {
    return (
      <div className="h-[calc(100vh-var(--app-header-h,54px))] flex flex-col overflow-hidden anim-page-enter">
        {teamDrawerSlot}

        {gridDetailSvtId !== null && activeServant ? (
          <div className="flex-1 min-h-0 overflow-hidden">
            <ServantDetailPanel
              key={`${masterRevision}:${activeServant.master.id}`}
              servant={activeServant}
              hasAccount={hasAccount}
              masterRevision={masterRevision}
              serverMode={serverMode}
              clearedQuestIds={clearedQuestIds}
              traitBondCes={traitBondCes}
              ownedCeIds={ownedCeIds}
              formatTraitLabel={formatTraitLabel}
              inTeam={teamSvtIds.has(activeServant.master.id)}
              onAddToTeam={onAddToTeam}
              onFilterByTrait={onFilterByTrait}
              onFilterBySpecialTarget={onFilterBySpecialTarget}
              mode="embedded"
              leftAction={
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={handleReturnToGrid}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-semibold cursor-pointer hover:opacity-90"
                    style={{
                      background: "var(--accent-gold-bg)",
                      borderColor: "var(--accent-gold-border)",
                      color: "var(--accent-gold)",
                    }}
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    返回网格总览
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwitchViewMode("split")}
                    title="切换到左侧列表 + 右侧详情分栏视图"
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-xs font-medium cursor-pointer hover:bg-[var(--bg-subtle)]"
                    style={{
                      background: "var(--bg-control)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <Columns2 className="w-3.5 h-3.5" />
                    分栏详情
                  </button>
                </div>
              }
            />
          </div>
        ) : (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            {/* Top Toolbar */}
            <div
              className="px-4 py-2.5 border-b chaldea-divider flex flex-wrap items-center gap-2.5 shrink-0"
              style={{ background: "var(--bg-panel)" }}
            >
              <div
                className="flex items-center gap-1.5 text-[0.8125rem] font-bold shrink-0"
                style={{ color: "var(--accent-gold)" }}
              >
                <BookOpen className="w-4 h-4" />
                从者图鉴 ({filteredAndSortedList.length}/{servants.length})
              </div>

              {renderViewSwitcher()}

              {/* Search */}
              <div className="relative flex-1 min-w-[13rem] max-w-[24rem]">
                <Search
                  className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2"
                  style={{ color: "var(--text-muted)" }}
                />
                <input
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="搜真名 / 黑话(C呆、狂呆、杀狐) / 编号..."
                  className="w-full rounded-lg chaldea-input pl-8 pr-7 py-1.5 text-xs"
                />
                {searchText && (
                  <button
                    type="button"
                    onClick={() => setSearchText("")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
                    style={{ color: "var(--text-muted)" }}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Own Filter */}
              {hasAccount && (
                <div
                  className="inline-flex rounded-lg border chaldea-divider overflow-hidden text-xs shrink-0"
                  style={{ background: "var(--bg-control)" }}
                >
                  {(
                    [
                      ["all", "全部"],
                      ["owned", "已持有"],
                      ["unowned", "未持有"],
                    ] as const
                  ).map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setOwnFilter(k)}
                      className="px-2.5 py-1 font-medium cursor-pointer border-r chaldea-divider last:border-r-0"
                      style={
                        ownFilter === k
                          ? {
                              background: "var(--accent-gold-bg)",
                              color: "var(--accent-gold)",
                              fontWeight: 600,
                            }
                          : { color: "var(--text-secondary)" }
                      }
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              )}

              {/* Sort Controls */}
              <div className="shrink-0">{renderSortControls(false)}</div>

              {serverMode === "jp" && (
                <button
                  type="button"
                  onClick={toggleOnlyJpDiff}
                  title="仅显示日服未实装从者及含日服新强化/灵衣的国服从者"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-semibold cursor-pointer shrink-0 transition-colors"
                  style={
                    onlyJpDiff
                      ? {
                          background: "var(--status-np-bg)",
                          borderColor: "var(--status-np)",
                          color: "var(--status-np)",
                        }
                      : {
                          background: "var(--bg-control)",
                          borderColor: "var(--border-subtle)",
                          color: "var(--text-secondary)",
                        }
                  }
                >
                  仅看日服/新强化 ({jpDiffCount})
                </button>
              )}

              {/* Filter Toggle */}
              <button
                type="button"
                onClick={() => setShowFilters(!showFilters)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer shrink-0"
                style={
                  showFilters || activeFilterCount > 0
                    ? {
                        background: "var(--accent-cyan-bg)",
                        borderColor: "var(--accent-cyan-border)",
                        color: "var(--accent-cyan)",
                      }
                    : {
                        background: "var(--bg-control)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-secondary)",
                      }
                }
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                筛选{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
              </button>
            </div>

            {showFilters && renderFilterControls(true)}

            {/* High-Density Responsive Grid Overview */}
            <div
              ref={gridScrollRef}
              onScroll={(e) => {
                const top = e.currentTarget.scrollTop;
                gridScrollTopRef.current = top;
                onSaveScrollTop?.(top);
              }}
              className="flex-1 overflow-y-auto stable-scroll p-3.5"
            >
              {filteredAndSortedList.length === 0 ? (
                <div
                  className="py-16 text-center text-sm"
                  style={{ color: "var(--text-muted)" }}
                >
                  没有匹配的从者
                </div>
              ) : (
                <div
                  className="grid gap-2"
                  style={{
                    gridTemplateColumns:
                      "repeat(auto-fill, minmax(8.125rem, 1fr))",
                  }}
                >
                  {filteredAndSortedList.map((s) => {
                    const inTeam = teamSvtIds.has(s.master.id);
                    const npForms = s.master.npForms ?? [];
                    const npLv = s.bestOwned?.npLv ?? 0;
                    const lv = s.bestOwned?.lv ?? 0;
                    const isJpOnly = s.master.serverStatus === "jp_only";
                    const hasJpUpgradePill =
                      serverMode === "jp" &&
                      !isJpOnly &&
                      Boolean(s.master.hasJpUpgrade);
                    const isUnowned = hasAccount && !s.owned && !isJpOnly;
                    const bondColor =
                      s.bondCategory === "max15"
                        ? "var(--accent-gold)"
                        : s.bondCategory === "capped"
                        ? "var(--status-danger)"
                        : "var(--accent-cyan)";

                    return (
                      <div
                        key={s.master.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => handleOpenDetailFromGrid(s.master.id)}
                        onPointerDown={(e) => handleServantPointerDown(s, e)}
                        onDragStart={(e) => e.preventDefault()}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            handleOpenDetailFromGrid(s.master.id);
                          }
                        }}
                        title={`No.${s.master.collectionNo} ${s.master.name} (★${s.master.rarity}) · 点击看详情，按住可拖入上方配队栏`}
                        className={`perf-card group rounded-xl chaldea-card p-1.5 flex flex-col gap-1.5 cursor-pointer select-none transition-[border-color,background-color,opacity] duration-150 hover:border-[var(--accent-gold-border)] ${
                          isUnowned ? "opacity-60 hover:opacity-95" : ""
                        }`}
                        style={{
                          borderColor: inTeam
                            ? "var(--accent-gold-border)"
                            : "var(--border-subtle)",
                        }}
                      >
                        {/* Portrait Frame */}
                        <div className="relative w-full aspect-square rounded-lg overflow-hidden">
                          <img
                            src={resolveFgoImageUrl(s.master.face)}
                            alt={s.master.name}
                            loading="lazy"
                            draggable={false}
                            className="w-full h-full object-cover rounded-lg border-2"
                            style={{
                              borderColor: rarityBorderVar(s.master.rarity),
                            }}
                          />

                          {/* Top-Left: Class Icon + Rarity */}
                          <div className="absolute top-1 left-1 flex items-center gap-0.5 px-1 py-0.5 rounded-md bg-black/78 backdrop-blur-[1px]">
                            <FgoClassIcon
                              classNameName={s.master.className}
                              size="w-3.5 h-3.5"
                              alt={getClassDisplayLabel(s.master.className)}
                            />
                            <span className="text-[0.6875rem] font-bold leading-none text-[#f5d07a]">
                              ★{s.master.rarity}
                            </span>
                          </div>

                          {/* Top-Right: Quick Add-to-Team Button */}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onAddToTeam(s.master.id);
                            }}
                            title={inTeam ? "移出配队" : "加入配队"}
                            className="absolute top-1 right-1 p-1 rounded-md border shadow-sm cursor-pointer transition-transform active:scale-95"
                            style={
                              inTeam
                                ? {
                                    background: "rgba(240, 194, 100, 0.94)",
                                    borderColor: "rgba(255, 255, 255, 0.4)",
                                    color: "#080d1a",
                                  }
                                : {
                                    background: "rgba(9, 16, 31, 0.82)",
                                    borderColor: "rgba(148, 179, 224, 0.45)",
                                    color: "#eef4fc",
                                  }
                            }
                          >
                            {inTeam ? (
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            ) : (
                              <Plus className="w-3.5 h-3.5" />
                            )}
                          </button>

                          {/* Bottom-Left: Owned NP Lv & Lv */}
                          {hasAccount && s.owned && (
                            <div className="absolute bottom-1 left-1 flex items-center gap-0.5">
                              {npLv > 0 && (
                                <span
                                  className="px-1 py-0.2 rounded text-[0.6875rem] font-bold leading-tight tabular-nums"
                                  style={
                                    npLv >= 5
                                      ? {
                                          background: "rgba(240, 194, 100, 0.95)",
                                          color: "#090f1d",
                                        }
                                      : {
                                          background: "rgba(14, 116, 204, 0.92)",
                                          color: "#ffffff",
                                        }
                                  }
                                >
                                  {npLv}宝
                                </span>
                              )}
                              {lv > 0 && (
                                <span className="px-1 py-0.2 rounded bg-black/78 text-[0.6875rem] font-semibold leading-tight text-white tabular-nums">
                                  {lv}
                                </span>
                              )}
                            </div>
                          )}

                          {/* Bottom-Right: Bond Badge */}
                          {hasAccount && s.owned && (
                            <span
                              className="absolute bottom-1 right-1 px-1 py-0.2 rounded bg-black/80 text-[0.6875rem] font-bold leading-tight tabular-nums"
                              style={{ color: bondColor }}
                              title={`羁绊 ${s.bondRank}/${s.bondCap}`}
                            >
                              绊{s.bondRank}
                            </span>
                          )}
                        </div>

                        {/* Servant Name + NP Badges */}
                        <div className="min-w-0 space-y-1 px-0.5">
                          <div className="flex items-center gap-1 min-w-0">
                            <div
                              className="text-xs font-semibold truncate leading-tight flex-1"
                              style={{ color: "var(--text-primary)" }}
                            >
                              {s.master.name}
                            </div>
                            {isJpOnly && (
                              <span
                                className="px-1 py-0 rounded border text-[0.625rem] font-semibold leading-tight shrink-0"
                                style={{
                                  background: "var(--status-np-bg)",
                                  borderColor: "var(--status-np)",
                                  color: "var(--status-np)",
                                }}
                                title="日服未实装从者"
                              >
                                日服
                              </span>
                            )}
                            {hasJpUpgradePill && (
                              <span
                                className="px-1 py-0 rounded border text-[0.625rem] font-semibold leading-tight shrink-0"
                                style={{
                                  background: "var(--accent-cyan-bg)",
                                  borderColor: "var(--accent-cyan-border)",
                                  color: "var(--accent-cyan)",
                                }}
                                title="含日服后续强化或灵衣"
                              >
                                日服强化
                              </span>
                            )}
                          </div>
                          <div className="flex items-center justify-between gap-1 flex-wrap">
                            <div className="flex items-center gap-1 flex-wrap min-w-0">
                              {npForms.slice(0, 2).map((f) => {
                                const st = npCardStyle(f.card);
                                return (
                                  <span
                                    key={f.id}
                                    style={{
                                      background: st.bg,
                                      color: st.text,
                                      borderColor: st.border,
                                    }}
                                    className="px-1 py-0 rounded border text-[0.6875rem] font-semibold leading-tight"
                                  >
                                    {st.short}·{npTargetShort(f.targetType)}
                                  </span>
                                );
                              })}
                            </div>
                            <span
                              className="text-[0.6875rem] font-mono tabular-nums shrink-0"
                              style={{ color: "var(--text-muted)" }}
                            >
                              #{s.master.collectionNo}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // SPLIT DETAIL MODE (Collapsible Left List + Right ServantDetailPanel)
  // =========================================================================
  return (
    <div className="h-[calc(100vh-var(--app-header-h,54px))] flex overflow-hidden anim-page-enter">
      {/* Left Collapsible Master List Column (widened to 340px / 21.25rem) */}
      {sidebarOpen && (
        <aside
          className="w-[21.25rem] max-w-[38vw] shrink-0 h-full border-r chaldea-divider flex flex-col overflow-hidden"
          style={{ background: "var(--bg-panel)" }}
        >
          <div className="p-3 border-b chaldea-divider space-y-2 shrink-0">
            <div className="flex items-center justify-between gap-1.5">
              <div
                className="flex items-center gap-1.5 text-[0.8125rem] font-bold truncate"
                style={{ color: "var(--accent-gold)" }}
              >
                <BookOpen className="w-4 h-4 shrink-0" />
                <span className="truncate">
                  从者图鉴 ({filteredAndSortedList.length}/{servants.length})
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowFilters(!showFilters)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-xs cursor-pointer"
                  style={
                    showFilters || activeFilterCount > 0
                      ? {
                          background: "var(--accent-cyan-bg)",
                          borderColor: "var(--accent-cyan-border)",
                          color: "var(--accent-cyan)",
                        }
                      : {
                          background: "var(--bg-control)",
                          borderColor: "var(--border-subtle)",
                          color: "var(--text-secondary)",
                        }
                  }
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  筛选{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
                </button>
                <button
                  type="button"
                  onClick={() => setSidebarOpen(false)}
                  title="收起从者列表栏，全宽查看图鉴详情"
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

            {/* View Switcher */}
            <div className="flex items-center justify-between gap-1.5 flex-wrap">
              {renderViewSwitcher(true)}
              {serverMode === "jp" && (
                <button
                  type="button"
                  onClick={toggleOnlyJpDiff}
                  title="仅显示日服未实装从者及含日服新强化/灵衣的国服从者"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[0.6875rem] font-semibold cursor-pointer transition-colors"
                  style={
                    onlyJpDiff
                      ? {
                          background: "var(--status-np-bg)",
                          borderColor: "var(--status-np)",
                          color: "var(--status-np)",
                        }
                      : {
                          background: "var(--bg-control)",
                          borderColor: "var(--border-subtle)",
                          color: "var(--text-secondary)",
                        }
                  }
                >
                  仅看日服/新强化 ({jpDiffCount})
                </button>
              )}
            </div>

            {/* Search */}
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2"
                style={{ color: "var(--text-muted)" }}
              />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="搜真名 / 黑话(C呆、狂呆、杀狐) / 编号..."
                className="w-full rounded-lg chaldea-input pl-8 pr-7 py-1.5 text-xs"
              />
              {searchText && (
                <button
                  type="button"
                  onClick={() => setSearchText("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
                  style={{ color: "var(--text-muted)" }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Sort Controls */}
            {renderSortControls(true)}

            {hasAccount && (
              <div
                className="grid grid-cols-3 rounded-lg border chaldea-divider overflow-hidden text-xs"
                style={{ background: "var(--bg-control)" }}
              >
                {(
                  [
                    ["all", "全部"],
                    ["owned", "已持有"],
                    ["unowned", "未持有"],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setOwnFilter(k)}
                    className="py-1 font-medium cursor-pointer"
                    style={
                      ownFilter === k
                        ? {
                            background: "var(--accent-gold-bg)",
                            color: "var(--accent-gold)",
                            fontWeight: 600,
                          }
                        : { color: "var(--text-secondary)" }
                    }
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            )}

            {showFilters && renderFilterControls(false)}
          </div>

          {/* Scrollable Servant List */}
          <div
            ref={listRef}
            onScroll={(e) => {
              const top = e.currentTarget.scrollTop;
              splitScrollTopRef.current = top;
              onSaveScrollTop?.(top);
            }}
            className="flex-1 overflow-y-auto p-2 space-y-1.5"
          >
            {filteredAndSortedList.length === 0 ? (
              <div
                className="py-12 text-center text-[0.8125rem]"
                style={{ color: "var(--text-muted)" }}
              >
                没有匹配的从者
              </div>
            ) : (
              filteredAndSortedList.map((s) => {
                const isSel = activeServant?.master.id === s.master.id;
                const inTeam = teamSvtIds.has(s.master.id);
                const npForms = s.master.npForms ?? [];
                const npLv = s.bestOwned?.npLv ?? 0;
                const lv = s.bestOwned?.lv ?? 0;
                const isJpOnly = s.master.serverStatus === "jp_only";
                const hasJpUpgradePill =
                  serverMode === "jp" &&
                  !isJpOnly &&
                  Boolean(s.master.hasJpUpgrade);
                return (
                  <div
                    key={s.master.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedSvtId(s.master.id)}
                    onPointerDown={(e) => handleServantPointerDown(s, e)}
                    onDragStart={(e) => e.preventDefault()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedSvtId(s.master.id);
                      }
                    }}
                    title={`No.${s.master.collectionNo} ${s.master.name} · 点击查看详情，按住可拖入上方配队栏`}
                    className="perf-card flex items-center gap-2 p-1.5 rounded-xl border cursor-pointer select-none transition-colors"
                    style={
                      isSel
                        ? {
                            background: "var(--accent-gold-bg)",
                            borderColor: "var(--accent-gold-border)",
                          }
                        : {
                            background: "var(--bg-card)",
                            borderColor: "var(--border-subtle)",
                            opacity: hasAccount && !s.owned && !isJpOnly ? 0.65 : 1,
                          }
                    }
                  >
                    <img
                      src={resolveFgoImageUrl(s.master.face)}
                      alt={s.master.name}
                      loading="lazy"
                      draggable={false}
                      className="w-11 h-11 rounded-lg border-2 object-cover shrink-0"
                      style={{
                        borderColor: isSel
                          ? "var(--accent-gold-border)"
                          : rarityBorderVar(s.master.rarity),
                      }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1">
                        <FgoClassIcon
                          classNameName={s.master.className}
                          size="w-3.5 h-3.5"
                          alt={getClassDisplayLabel(s.master.className)}
                        />
                        <span
                          className="text-[0.8125rem] font-semibold truncate"
                          style={{ color: "var(--text-primary)" }}
                        >
                          {s.master.name}
                        </span>
                        {isJpOnly && (
                          <span
                            className="px-1 py-0 rounded border text-[0.625rem] font-semibold leading-tight shrink-0"
                            style={{
                              background: "var(--status-np-bg)",
                              borderColor: "var(--status-np)",
                              color: "var(--status-np)",
                            }}
                            title="日服未实装从者"
                          >
                            日服
                          </span>
                        )}
                        {hasJpUpgradePill && (
                          <span
                            className="px-1 py-0 rounded border text-[0.625rem] font-semibold leading-tight shrink-0"
                            style={{
                              background: "var(--accent-cyan-bg)",
                              borderColor: "var(--accent-cyan-border)",
                              color: "var(--accent-cyan)",
                            }}
                            title="含日服后续强化或灵衣"
                          >
                            日服强化
                          </span>
                        )}
                        <span
                          className="text-[0.6875rem] shrink-0"
                          style={{ color: "var(--text-muted)" }}
                        >
                          ★{s.master.rarity}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                        {npForms.slice(0, 2).map((f) => {
                          const st = npCardStyle(f.card);
                          return (
                            <span
                              key={f.id}
                              style={{
                                background: st.bg,
                                color: st.text,
                                borderColor: st.border,
                              }}
                              className="px-1 py-0 rounded border text-[0.6875rem] font-semibold leading-tight"
                            >
                              {st.short}·{npTargetShort(f.targetType)}
                            </span>
                          );
                        })}
                        {npLv > 0 && (
                          <span
                            className="text-[0.6875rem] font-bold"
                            style={{ color: "var(--accent-gold)" }}
                          >
                            {npLv}宝
                          </span>
                        )}
                        {lv > 0 && (
                          <span
                            className="text-[0.6875rem] tabular-nums"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            Lv.{lv}
                          </span>
                        )}
                        {hasAccount && s.owned && (
                          <span
                            className="text-[0.6875rem] tabular-nums"
                            style={{ color: "var(--text-muted)" }}
                          >
                            绊{s.bondRank}/{s.bondCap}
                          </span>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onAddToTeam(s.master.id);
                      }}
                      title={inTeam ? "移出配队" : "加入配队"}
                      className="p-1.5 rounded-lg border shrink-0 cursor-pointer"
                      style={
                        inTeam
                          ? {
                              background: "var(--accent-gold-bg)",
                              borderColor: "var(--accent-gold-border)",
                              color: "var(--accent-gold)",
                            }
                          : {
                              background: "var(--bg-control)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--text-secondary)",
                            }
                      }
                    >
                      {inTeam ? (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      ) : (
                        <Plus className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </aside>
      )}

      {/* Right Full Detail Pane (TeamDrawer pinned on top, matching Servant Bond & CE Codex pages) */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {teamDrawerSlot}
        <div className="flex-1 min-h-0 overflow-hidden">
          {activeServant ? (
            <ServantDetailPanel
              key={`${masterRevision}:${activeServant.master.id}`}
              servant={activeServant}
              hasAccount={hasAccount}
              masterRevision={masterRevision}
              serverMode={serverMode}
              clearedQuestIds={clearedQuestIds}
              traitBondCes={traitBondCes}
              ownedCeIds={ownedCeIds}
              formatTraitLabel={formatTraitLabel}
              inTeam={teamSvtIds.has(activeServant.master.id)}
              onAddToTeam={onAddToTeam}
              onFilterByTrait={onFilterByTrait}
              onFilterBySpecialTarget={onFilterBySpecialTarget}
              mode="embedded"
              leftAction={
                !sidebarOpen ? (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setSidebarOpen(true)}
                      title="展开从者图鉴列表"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer"
                      style={{
                        background: "var(--accent-gold-bg)",
                        borderColor: "var(--accent-gold-border)",
                        color: "var(--accent-gold)",
                      }}
                    >
                      <PanelLeftOpen className="w-3.5 h-3.5" />
                      列表
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSwitchViewMode("grid")}
                      title="切换到网格总览视图"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-xs font-medium cursor-pointer hover:bg-[var(--bg-subtle)]"
                      style={{
                        background: "var(--bg-control)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      <LayoutGrid className="w-3.5 h-3.5" />
                      网格总览
                    </button>
                  </div>
                ) : undefined
              }
            />
          ) : (
            <div
              className="h-full flex items-center justify-center text-sm"
              style={{ color: "var(--text-muted)" }}
            >
              请选择一位从者查看详细图鉴
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
