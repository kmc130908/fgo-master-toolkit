import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Award,
  Check,
  Copy,
  Download,
  Gift,
  GripVertical,
  Heart,
  Languages,
  Layers,
  Lock,
  Maximize2,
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
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  CeHolding,
  EnrichedServant,
  MasterEquip,
  ParsedAccount,
  ServerProgressMode,
} from "../types";
import {
  CE_EFFECT_LABELS,
  formatCeDetailText,
  formatPercent,
} from "../utils/bondCalc";
import { matchesCeSearch } from "../utils/fgoAliases";
import { hasJapaneseKana, translateFgoJpEffect } from "../utils/fgoJpTranslate";
import { resolveFgoImageUrl } from "../utils/imageUrl";
import { BuffCategoryIcon } from "./FgoIcons";
import { AppCheckbox } from "./AppCheckbox";
import { FilterStepper } from "./FilterStepper";
import { LoadMoreBar } from "./LoadMoreBar";
import { FloatingBackToTop } from "./FloatingBackToTop";
import {
  copyImageUrlToClipboard,
  isGlobalContextMenuOpen,
  saveImageUrlToDisk,
  useContextMenu,
} from "./GlobalContextMenu";
import {
  Bond10Filter,
  Bond10SortKey,
  CampaignFilter,
  CampaignKindFilter,
  CampaignSortKey,
  CeInventoryPage,
  CeInventorySubTab,
  EventDupFilter,
  EventSortKey,
  EventSourceFilter,
  ExpFilter,
  ExpSortKey,
  InventorySortDir,
  ValFilter,
  ValSortKey,
  resolveBond10Owner,
} from "./CeInventoryPage";
import { useAppDrag } from "../utils/dragContext";

type CeCodexMode = "filter" | CeInventorySubTab;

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
const CE_FILTER_PREFS_STORAGE_KEY = "fgo-codex-ce-filter-prefs-v1";

interface CeFilterPrefs {
  onlyOwned: boolean;
  hideServantBondCe: boolean;
  hideEventLimited: boolean;
  hideExpCe: boolean;
  hideValentineCe: boolean;
  hideCampaignCe: boolean;
}

const DEFAULT_CE_FILTER_PREFS: CeFilterPrefs = {
  onlyOwned: true,
  hideServantBondCe: true,
  hideEventLimited: false,
  hideExpCe: true,
  hideValentineCe: true,
  hideCampaignCe: true,
};

function loadStoredCeFilterPrefs(): CeFilterPrefs {
  try {
    const raw = window.localStorage.getItem(CE_FILTER_PREFS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CeFilterPrefs>;
      return {
        onlyOwned:
          typeof parsed.onlyOwned === "boolean"
            ? parsed.onlyOwned
            : DEFAULT_CE_FILTER_PREFS.onlyOwned,
        hideServantBondCe:
          typeof parsed.hideServantBondCe === "boolean"
            ? parsed.hideServantBondCe
            : DEFAULT_CE_FILTER_PREFS.hideServantBondCe,
        hideEventLimited:
          typeof parsed.hideEventLimited === "boolean"
            ? parsed.hideEventLimited
            : DEFAULT_CE_FILTER_PREFS.hideEventLimited,
        hideExpCe:
          typeof parsed.hideExpCe === "boolean"
            ? parsed.hideExpCe
            : DEFAULT_CE_FILTER_PREFS.hideExpCe,
        hideValentineCe:
          typeof parsed.hideValentineCe === "boolean"
            ? parsed.hideValentineCe
            : DEFAULT_CE_FILTER_PREFS.hideValentineCe,
        hideCampaignCe:
          typeof parsed.hideCampaignCe === "boolean"
            ? parsed.hideCampaignCe
            : DEFAULT_CE_FILTER_PREFS.hideCampaignCe,
      };
    }
  } catch {
    // ignore storage errors
  }
  return { ...DEFAULT_CE_FILTER_PREFS };
}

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

  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 768 : true
  );
  const [mode, setMode] = useState<CeCodexMode>("filter");
  const [search, setSearch] = useState("");
  const [lockedEffects, setLockedEffects] = useState<string[]>([]);
  const [optionalEffects, setOptionalEffects] = useState<string[]>([]);
  const [optionalMin, setOptionalMin] = useState(1);

  const [selectedRarities, setSelectedRarities] = useState<number[]>([]);
  const [filterPrefs, setFilterPrefs] = useState<CeFilterPrefs>(() =>
    loadStoredCeFilterPrefs()
  );
  const {
    onlyOwned,
    hideEventLimited,
    hideServantBondCe,
    hideExpCe,
    hideValentineCe,
    hideCampaignCe,
  } = filterPrefs;

  const setPref = <K extends keyof CeFilterPrefs>(
    key: K,
    val: CeFilterPrefs[K]
  ) => {
    setFilterPrefs((prev) => ({ ...prev, [key]: val }));
  };

  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [onlyJpUnimplemented, setOnlyJpUnimplemented] = useState(false);
  const [sortState, setSortState] = useState<CeSortState>(() =>
    loadStoredCeSort()
  );

  // Inventory / collection sub-view filter & sort states (I02 / I17)
  const [eventSourceFilter, setEventSourceFilter] =
    useState<EventSourceFilter>("all");
  const [eventDupFilter, setEventDupFilter] = useState<EventDupFilter>("owned");
  const [eventSort, setEventSort] = useState<{
    key: EventSortKey;
    dir: InventorySortDir;
  }>({ key: "total", dir: "desc" });

  const [expFilter, setExpFilter] = useState<ExpFilter>("all");
  const [expSort, setExpSort] = useState<{
    key: ExpSortKey;
    dir: InventorySortDir;
  }>({ key: "total", dir: "asc" });

  const [valFilter, setValFilter] = useState<ValFilter>("all");
  const [valSort, setValSort] = useState<{
    key: ValSortKey;
    dir: InventorySortDir;
  }>({ key: "owned", dir: "desc" });

  const [bond10Filter, setBond10Filter] = useState<Bond10Filter>("all");
  const [bond10Sort, setBond10Sort] = useState<{
    key: Bond10SortKey;
    dir: InventorySortDir;
  }>({ key: "owned", dir: "desc" });

  const [campaignFilter, setCampaignFilter] = useState<CampaignFilter>("all");
  const [campaignKindFilter, setCampaignKindFilter] =
    useState<CampaignKindFilter>("all");
  const [campaignSort, setCampaignSort] = useState<{
    key: CampaignSortKey;
    dir: InventorySortDir;
  }>({ key: "collectionNo", dir: "desc" });
  const [displayLimit, setDisplayLimit] = useState(160);
  const [detailCe, setDetailCe] = useState<MasterEquip | null>(null);
  const [detailShowRawJp, setDetailShowRawJp] = useState(false);
  const [detailImgLoaded, setDetailImgLoaded] = useState(false);
  const [ceLightboxOpen, setCeLightboxOpen] = useState(false);
  const [ceLightboxZoom, setCeLightboxZoom] = useState(1);
  const [ceLightboxPan, setCeLightboxPan] = useState<{ x: number; y: number }>({
    x: 0,
    y: 0,
  });
  const [cePanning, setCePanning] = useState(false);
  const cePanRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startPanX: number;
    startPanY: number;
    moved: boolean;
    clickedBackdrop: boolean;
  } | null>(null);
  const { openContextMenu, showMenuToast } = useContextMenu();

  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    equip: MasterEquip;
  } | null>(null);
  const ctxMenuRef = useRef<HTMLDivElement | null>(null);
  const [ctxMenuPos, setCtxMenuPos] = useState<{ left: number; top: number }>({
    left: 0,
    top: 0,
  });

  useLayoutEffect(() => {
    if (!ctxMenu || !ctxMenuRef.current) return;
    const rect = ctxMenuRef.current.getBoundingClientRect();
    const pad = 8;
    const maxX = Math.max(pad, window.innerWidth - rect.width - pad);
    const maxY = Math.max(pad, window.innerHeight - rect.height - pad);
    setCtxMenuPos({
      left: Math.max(pad, Math.min(ctxMenu.x, maxX)),
      top: Math.max(pad, Math.min(ctxMenu.y, maxY)),
    });
  }, [ctxMenu]);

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
    setDetailShowRawJp(false);
    setCeLightboxOpen(false);
    setCeLightboxZoom(1);
    setCeLightboxPan({ x: 0, y: 0 });
  }, [detailCe?.id]);

  useEffect(() => {
    if (!detailCe) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // Let open global context menu consume Escape first
        if (isGlobalContextMenuOpen()) return;
        if (ceLightboxOpen) {
          e.preventDefault();
          e.stopImmediatePropagation();
          setCeLightboxOpen(false);
        } else {
          setDetailCe(null);
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [detailCe, ceLightboxOpen]);

  // Handle Android back gesture: close CE lightbox, CE detail modal, or mobile filter drawer first
  useEffect(() => {
    const onAndroidBack = (e: Event) => {
      if (ceLightboxOpen) {
        e.preventDefault();
        setCeLightboxOpen(false);
        return;
      }
      if (detailCe) {
        e.preventDefault();
        setDetailCe(null);
        return;
      }
      if (sidebarOpen && window.innerWidth < 768) {
        e.preventDefault();
        setSidebarOpen(false);
      }
    };
    window.addEventListener("fgo-android-back", onAndroidBack);
    return () => window.removeEventListener("fgo-android-back", onAndroidBack);
  }, [ceLightboxOpen, detailCe, sidebarOpen]);

  useEffect(() => {
    try {
      window.localStorage.setItem(CE_SORT_STORAGE_KEY, JSON.stringify(sortState));
    } catch {
      // ignore storage errors
    }
  }, [sortState]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        CE_FILTER_PREFS_STORAGE_KEY,
        JSON.stringify(filterPrefs)
      );
    } catch {
      // ignore storage errors
    }
  }, [filterPrefs]);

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
    filterPrefs,
    onlyFavorites,
    onlyJpUnimplemented,
    sortState,
  ]);

  useEffect(() => {
    if (!ctxMenu) return;
    const onDismiss = () => setCtxMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setCtxMenu(null);
      }
    };
    const onContextMenu = (e: MouseEvent) => {
      if (ctxMenuRef.current?.contains(e.target as Node)) return;
      setCtxMenu(null);
    };
    window.addEventListener("click", onDismiss);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onDismiss, true);
    window.addEventListener("resize", onDismiss);
    window.addEventListener("blur", onDismiss);
    window.addEventListener("contextmenu", onContextMenu, true);
    return () => {
      window.removeEventListener("click", onDismiss);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onDismiss, true);
      window.removeEventListener("resize", onDismiss);
      window.removeEventListener("blur", onDismiss);
      window.removeEventListener("contextmenu", onContextMenu, true);
    };
  }, [ctxMenu]);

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
      if (
        hideServantBondCe &&
        (ce.isServantBondCe || ce.flag === "svtEquipFriendShip")
      ) {
        return false;
      }
      if (hideExpCe && ce.flag === "svtEquipExp") return false;
      if (hideValentineCe && ce.flag === "svtEquipChocolate") return false;
      if (hideCampaignCe && ce.flag === "svtEquipCampaign") return false;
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
    hideExpCe,
    hideValentineCe,
    hideCampaignCe,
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

  // Compact summary metrics for the 5 inventory/collection views (displayed cleanly in the unified top bar)
  const inventoryStats = useMemo(() => {
    const bondCeOwnerMap = new Map<number, EnrichedServant>();
    for (const s of servantMap.values()) {
      const bid = s.master.bondEquipId;
      if (bid && bid > 0) bondCeOwnerMap.set(bid, s);
    }

    let eventKinds = 0,
      eventOwnedKinds = 0,
      eventWarehouse = 0,
      eventStorage = 0,
      eventPresent = 0,
      eventLoose = 0;
    let expKinds = 0,
      expCollected = 0,
      expMissing = 0,
      expOnlyOne = 0,
      expTotalCopies = 0;
    let valKinds = 0,
      valOwned = 0,
      valOwnedSvtMissing = 0;
    let bond10Kinds = 0,
      bond10Owned = 0,
      bond10OwnedSvtMissing = 0;
    let campKinds = 0,
      campOwned = 0;

    for (const ce of equips) {
      const h = holdingMap.get(ce.id);
      const total = getCeOwnedTotal(h);

      if (ce.flag === "svtEquipEventReward" || ce.flag === "svtEquipEvent") {
        eventKinds++;
        if (total > 0) eventOwnedKinds++;
        eventWarehouse += h?.warehouseTotal ?? 0;
        eventStorage += h?.storageTotal ?? 0;
        eventPresent += h?.presentBox ?? 0;
        eventLoose += (h?.warehouseLoose ?? 0) + (h?.storageLoose ?? 0);
      } else if (ce.flag === "svtEquipExp") {
        expKinds++;
        expTotalCopies += total;
        if (total === 0) expMissing++;
        else {
          expCollected++;
          if (total === 1) expOnlyOne++;
        }
      } else if (ce.flag === "svtEquipChocolate") {
        valKinds++;
        if (total > 0) valOwned++;
        else if (ce.valentineSvtId && servantMap.get(ce.valentineSvtId)?.owned) {
          valOwnedSvtMissing++;
        }
      } else if (ce.isServantBondCe || ce.flag === "svtEquipFriendShip") {
        bond10Kinds++;
        if (total > 0) bond10Owned++;
        else {
          const owner = resolveBond10Owner(ce, bondCeOwnerMap, servantMap);
          if (owner?.owned) bond10OwnedSvtMissing++;
        }
      } else if (ce.flag === "svtEquipCampaign") {
        campKinds++;
        if (total > 0) campOwned++;
      }
    }

    return {
      event: {
        kinds: eventKinds,
        ownedKinds: eventOwnedKinds,
        warehouse: eventWarehouse,
        storage: eventStorage,
        present: eventPresent,
        loose: eventLoose,
      },
      exp: {
        kinds: expKinds,
        collected: expCollected,
        missing: expMissing,
        onlyOne: expOnlyOne,
        totalCopies: expTotalCopies,
      },
      valentine: {
        kinds: valKinds,
        owned: valOwned,
        ownedSvtMissing: valOwnedSvtMissing,
      },
      bond10: {
        kinds: bond10Kinds,
        owned: bond10Owned,
        ownedSvtMissing: bond10OwnedSvtMissing,
      },
      campaign: {
        kinds: campKinds,
        owned: campOwned,
      },
    };
  }, [equips, holdingMap, servantMap]);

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
    <div className="flex-1 min-h-0 flex overflow-clip anim-page-enter">
      {/* Left Collapsible CE Codex Sidebar (Overlay drawer on mobile, docked column on desktop) */}
      {sidebarOpen && (
        <div className="fixed inset-x-0 top-[var(--app-header-h)] bottom-14 z-40 flex md:static md:inset-auto md:z-auto md:h-full">
          <div
            className="w-[min(88vw,340px)] md:w-auto h-full shadow-2xl md:shadow-none"
            style={{ background: "var(--bg-panel-solid)" }}
          >
            <aside
              className="w-full md:w-[var(--sidebar-w)] md:max-w-[38vw] shrink-0 h-full border-r chaldea-divider flex flex-col overflow-clip"
              style={{ background: "var(--bg-panel-solid)" }}
            >
          {/* Sidebar Header + Search */}
          <div
            className="p-2.5 border-b chaldea-divider space-y-2 shrink-0"
            style={{ background: "var(--bg-header)" }}
          >
            <div className="h-7 flex items-center justify-between gap-1.5">
              <div
                className="icon-anim-layers flex items-center gap-1.5 text-[0.8125rem] font-bold"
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
                    className="icon-anim-spin active:scale-[0.96] inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md border text-xs cursor-pointer hover:bg-[var(--bg-subtle)] transition-transform"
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
                  className="icon-anim-pop active:scale-[0.95] p-1 rounded-md border hover:bg-[var(--bg-subtle)] cursor-pointer transition-transform"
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
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3 space-y-3.5">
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
                    [
                      "filter",
                      "效果筛选与配队",
                      Sparkles,
                      "var(--accent-gold)",
                      "var(--accent-gold-bg)",
                      "var(--accent-gold-border)",
                    ],
                    [
                      "event",
                      "活动礼装整理",
                      Package,
                      "var(--accent-gold)",
                      "var(--accent-gold-bg)",
                      "var(--accent-gold-border)",
                    ],
                    [
                      "bond10",
                      "从者10绊礼装",
                      Award,
                      "var(--accent-gold)",
                      "var(--accent-gold-bg)",
                      "var(--accent-gold-border)",
                    ],
                    [
                      "campaign",
                      "纪念赠送礼装",
                      Gift,
                      "var(--accent-cyan)",
                      "var(--accent-cyan-bg)",
                      "var(--accent-cyan-border)",
                    ],
                    [
                      "exp",
                      "经验礼装收集",
                      Sparkles,
                      "var(--accent-cyan)",
                      "var(--accent-cyan-bg)",
                      "var(--accent-cyan-border)",
                    ],
                    [
                      "valentine",
                      "情人节礼装",
                      Heart,
                      "var(--status-bond)",
                      "var(--status-bond-bg)",
                      "var(--status-bond)",
                    ],
                  ] as const
                ).map(([k, lbl, Icon, clr, bg, bd]) => {
                  const active = mode === k;
                  return (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setMode(k)}
                      className="chaldea-lift-sm icon-anim-pop active:scale-[0.98] flex items-center gap-1.5 px-2 py-1.5 rounded-lg border text-xs font-medium cursor-pointer"
                      style={
                        active
                          ? {
                              background: bg,
                              borderColor: bd,
                              boxShadow: `inset 0 0 0 0.75px ${bd}`,
                              color: clr,
                              fontWeight: 600,
                            }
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

            {mode === "event" && (
              <>
                <div className="space-y-1.5 pt-2.5 border-t chaldea-divider text-xs">
                  <div
                    className="text-xs font-semibold"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    礼装来源
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        ["all", "全部来源"],
                        ["reward", "活动赠送"],
                        ["gacha", "卡池限定"],
                      ] as const
                    ).map(([k, lbl]) => {
                      const active = eventSourceFilter === k;
                      return (
                        <button
                          key={k}
                          type="button"
                          onClick={() => setEventSourceFilter(k)}
                          className="chaldea-lift-sm active:scale-[0.97] py-1 px-1.5 rounded-md border text-xs cursor-pointer"
                          style={
                            active
                              ? {
                                  background: "var(--accent-gold-bg)",
                                  borderColor: "var(--accent-gold-border)",
                                  boxShadow:
                                    "inset 0 0 0 0.75px var(--accent-gold-border)",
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
                          {lbl}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1.5 pt-2.5 border-t chaldea-divider text-xs">
                  <div
                    className="text-xs font-semibold"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    持有与整理状态
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        ["owned", "仅看持有"],
                        ["dup_extra", "多张可清理/满破"],
                        ["can_mlb", "散张≥5可满破"],
                        ["has_loose", "含未满破散张"],
                        ["all", "全部活动礼装"],
                      ] as const
                    ).map(([k, lbl]) => {
                      const active = eventDupFilter === k;
                      return (
                        <button
                          key={k}
                          type="button"
                          onClick={() => setEventDupFilter(k)}
                          className="chaldea-lift-sm active:scale-[0.97] py-1 px-2 rounded-md border text-xs cursor-pointer"
                          style={
                            active
                              ? {
                                  background: "var(--accent-cyan-bg)",
                                  borderColor: "var(--accent-cyan-border)",
                                  boxShadow:
                                    "inset 0 0 0 0.75px var(--accent-cyan-border)",
                                  color: "var(--accent-cyan)",
                                  fontWeight: 600,
                                }
                              : {
                                  background: "var(--bg-control)",
                                  borderColor: "var(--border-subtle)",
                                  color: "var(--text-secondary)",
                                }
                          }
                        >
                          {lbl}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}

            {mode === "bond10" && (
              <div className="space-y-1.5 pt-2.5 border-t chaldea-divider text-xs">
                <div
                  className="text-xs font-semibold"
                  style={{ color: "var(--text-secondary)" }}
                >
                  10绊礼装持有状态
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {(
                    [
                      ["all", "全部10绊礼装"],
                      ["owned", "已持有"],
                      ["owned_svt_missing_ce", "已有从者未满10绊"],
                      ["missing", "全部未持有"],
                    ] as const
                  ).map(([k, lbl]) => {
                    const active = bond10Filter === k;
                    return (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setBond10Filter(k)}
                        className="chaldea-lift-sm active:scale-[0.97] py-1 px-2 rounded-md border text-xs cursor-pointer"
                        style={
                          active
                            ? {
                                background: "var(--accent-gold-bg)",
                                borderColor: "var(--accent-gold-border)",
                                boxShadow:
                                  "inset 0 0 0 0.75px var(--accent-gold-border)",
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
                        {lbl}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {mode === "campaign" && (
              <>
                <div className="space-y-1.5 pt-2.5 border-t chaldea-divider text-xs">
                  <div
                    className="text-xs font-semibold"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    持有状态
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        ["all", "全部"],
                        ["owned", "已持有"],
                        ["missing", "未持有"],
                      ] as const
                    ).map(([k, lbl]) => {
                      const active = campaignFilter === k;
                      return (
                        <button
                          key={k}
                          type="button"
                          onClick={() => setCampaignFilter(k)}
                          className="chaldea-lift-sm active:scale-[0.97] py-1 px-2 rounded-md border text-xs cursor-pointer"
                          style={
                            active
                              ? {
                                  background: "var(--accent-cyan-bg)",
                                  borderColor: "var(--accent-cyan-border)",
                                  boxShadow:
                                    "inset 0 0 0 0.75px var(--accent-cyan-border)",
                                  color: "var(--accent-cyan)",
                                  fontWeight: 600,
                                }
                              : {
                                  background: "var(--bg-control)",
                                  borderColor: "var(--border-subtle)",
                                  color: "var(--text-secondary)",
                                }
                          }
                        >
                          {lbl}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1.5 pt-2.5 border-t chaldea-divider text-xs">
                  <div
                    className="text-xs font-semibold"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    纪念分类
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        ["all", "全部纪念礼装"],
                        ["fp_exp", "友情 / 经验 / QP"],
                        ["bond", "羁绊纪念礼装"],
                        ["other", "其他纪念礼装"],
                      ] as const
                    ).map(([k, lbl]) => {
                      const active = campaignKindFilter === k;
                      return (
                        <button
                          key={k}
                          type="button"
                          onClick={() => setCampaignKindFilter(k)}
                          className="chaldea-lift-sm active:scale-[0.97] py-1 px-2 rounded-md border text-xs cursor-pointer"
                          style={
                            active
                              ? {
                                  background: "var(--accent-gold-bg)",
                                  borderColor: "var(--accent-gold-border)",
                                  boxShadow:
                                    "inset 0 0 0 0.75px var(--accent-gold-border)",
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
                          {lbl}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}

            {mode === "exp" && (
              <div className="space-y-1.5 pt-2.5 border-t chaldea-divider text-xs">
                <div
                  className="text-xs font-semibold"
                  style={{ color: "var(--text-secondary)" }}
                >
                  收集状态
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {(
                    [
                      ["all", "全部经验礼装"],
                      ["missing", "未收集 (0张)"],
                      ["only_one", "仅剩 1 张警戒"],
                      ["multi", "持有 ≥ 2 张"],
                    ] as const
                  ).map(([k, lbl]) => {
                    const active = expFilter === k;
                    return (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setExpFilter(k)}
                        className="chaldea-lift-sm active:scale-[0.97] py-1 px-2 rounded-md border text-xs cursor-pointer"
                        style={
                          active
                            ? {
                                background: "var(--accent-cyan-bg)",
                                borderColor: "var(--accent-cyan-border)",
                                boxShadow:
                                  "inset 0 0 0 0.75px var(--accent-cyan-border)",
                                color: "var(--accent-cyan)",
                                fontWeight: 600,
                              }
                            : {
                                background: "var(--bg-control)",
                                borderColor: "var(--border-subtle)",
                                color: "var(--text-secondary)",
                              }
                        }
                      >
                        {lbl}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {mode === "valentine" && (
              <div className="space-y-1.5 pt-2.5 border-t chaldea-divider text-xs">
                <div
                  className="text-xs font-semibold"
                  style={{ color: "var(--text-secondary)" }}
                >
                  持有状态
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {(
                    [
                      ["all", "全部情人节礼装"],
                      ["owned", "已持有"],
                      ["owned_svt_missing_val", "已有从者缺礼装"],
                      ["missing", "全部未持有"],
                    ] as const
                  ).map(([k, lbl]) => {
                    const active = valFilter === k;
                    return (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setValFilter(k)}
                        className="chaldea-lift-sm active:scale-[0.97] py-1 px-2 rounded-md border text-xs cursor-pointer"
                        style={
                          active
                            ? {
                                background: "var(--status-bond-bg)",
                                borderColor: "var(--status-bond)",
                                boxShadow:
                                  "inset 0 0 0 0.75px var(--status-bond)",
                                color: "var(--status-bond)",
                                fontWeight: 600,
                              }
                            : {
                                background: "var(--bg-control)",
                                borderColor: "var(--border-subtle)",
                                color: "var(--text-secondary)",
                              }
                        }
                      >
                        {lbl}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {mode === "filter" && (
              <>
                {/* Quick Toggles (persisted automatically per user habit - I15) */}
                <div className="space-y-1.5 pt-2.5 border-t chaldea-divider text-xs">
                  <div className="flex items-center justify-between">
                    <span
                      className="text-xs font-semibold"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      范围与常用池
                    </span>
                    <span
                      className="text-[10px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      自动记住偏好
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {hasAccount && (
                      <AppCheckbox
                        checked={onlyOwned}
                        onChange={(v) => setPref("onlyOwned", v)}
                        tone="gold"
                        className="w-full py-1"
                        label="仅看已持有"
                      />
                    )}
                    <AppCheckbox
                      checked={onlyFavorites}
                      onChange={setOnlyFavorites}
                      tone="gold"
                      className={`w-full py-1 ${!hasAccount ? "col-span-2" : ""}`}
                      label={`仅常用池 (${favoriteCeIds.length})`}
                    />
                    <AppCheckbox
                      checked={hideServantBondCe}
                      onChange={(v) => setPref("hideServantBondCe", v)}
                      tone="cyan"
                      className="w-full py-1"
                      label="隐藏10绊礼装"
                    />
                    <AppCheckbox
                      checked={hideCampaignCe}
                      onChange={(v) => setPref("hideCampaignCe", v)}
                      tone="cyan"
                      className="w-full py-1"
                      label="隐藏纪念礼装"
                    />
                    <AppCheckbox
                      checked={hideExpCe}
                      onChange={(v) => setPref("hideExpCe", v)}
                      tone="cyan"
                      className="w-full py-1"
                      label="隐藏经验礼装"
                    />
                    <AppCheckbox
                      checked={hideValentineCe}
                      onChange={(v) => setPref("hideValentineCe", v)}
                      tone="cyan"
                      className="w-full py-1"
                      label="隐藏情人节礼装"
                    />
                    <AppCheckbox
                      checked={hideEventLimited}
                      onChange={(v) => setPref("hideEventLimited", v)}
                      tone="cyan"
                      className="w-full py-1"
                      label="隐藏活动限定"
                    />
                    {serverMode === "jp" && (
                      <AppCheckbox
                        checked={onlyJpUnimplemented}
                        onChange={(checked) => {
                          setOnlyJpUnimplemented(checked);
                          if (checked && onlyOwned) {
                            setPref("onlyOwned", false);
                          }
                        }}
                        tone="np"
                        className="w-full py-1"
                        label="仅看日服未实装"
                      />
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
                        className="py-1 border-r chaldea-divider last:border-r-0 cursor-pointer transition-[color,background-color,transform] duration-150 hover:bg-[var(--bg-subtle)] active:scale-[0.95]"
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
                  <div className="h-5 flex items-center justify-between">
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
                        className="text-[0.6875rem] leading-none hover:underline cursor-pointer"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        清空 ({totalEffectSelected})
                      </button>
                    )}
                  </div>
                  {/* Fixed-height slot prevents vertical layout shift when toggling locked/optional effects */}
                  <div className="h-7 flex items-center gap-1.5 flex-nowrap overflow-hidden">
                    {lockedEffects.length === 0 &&
                    optionalEffects.length === 0 ? (
                      <span
                        className="text-[0.6875rem] truncate"
                        style={{ color: "var(--text-muted)" }}
                        title="左键加入备选池 · 右键/点锁设为必选"
                      >
                        左键备选 · 右键/点锁设为必选
                      </span>
                    ) : (
                      <>
                        {lockedEffects.length > 0 && (
                          <span
                            className="inline-flex items-center gap-0.5 h-7 px-1.5 rounded-lg text-[11px] font-medium border whitespace-nowrap shrink-0"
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
                            label="备选至少"
                          />
                        )}
                      </>
                    )}
                  </div>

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
                          className="chaldea-lift-sm active:scale-[0.98] flex items-center gap-1 pl-1.5 pr-1 py-1 rounded-lg border text-xs cursor-pointer select-none"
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
                            className="chaldea-lock-btn p-0.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
                            style={{
                              color: isLocked
                                ? "var(--accent-gold)"
                                : "var(--text-muted)",
                              opacity: isLocked ? 1 : 0.45,
                            }}
                          >
                            {isLocked ? (
                              <span key="locked" className="chaldea-lock-snap">
                                <Lock className="w-3 h-3" />
                              </span>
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
          </div>
          <div
            className="flex-1 bg-black/55 backdrop-blur-[1px] md:hidden"
            onClick={() => setSidebarOpen(false)}
          />
        </div>
      )}

      {/* Right Main Workspace */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-clip">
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
            ) : mode === "event" ? (
              <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 tabular-nums">
                <span style={{ color: "var(--text-secondary)" }}>
                  普通仓库：
                  <strong style={{ color: "var(--text-primary)" }}>
                    {inventoryStats.event.warehouse}
                  </strong>{" "}
                  张
                </span>
                <span style={{ color: "var(--text-secondary)" }}>
                  灵基保管室：
                  <strong style={{ color: "var(--accent-cyan)" }}>
                    {inventoryStats.event.storage}
                  </strong>{" "}
                  张
                </span>
                <span style={{ color: "var(--text-secondary)" }}>
                  礼物箱：
                  <strong style={{ color: "var(--accent-gold)" }}>
                    {inventoryStats.event.present}
                  </strong>{" "}
                  张
                </span>
                <span style={{ color: "var(--text-secondary)" }}>
                  未满破散张：
                  <strong style={{ color: "var(--status-warn)" }}>
                    {inventoryStats.event.loose}
                  </strong>{" "}
                  张
                </span>
              </div>
            ) : mode === "bond10" ? (
              <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 tabular-nums">
                <span style={{ color: "var(--text-secondary)" }}>
                  已持有：
                  <strong style={{ color: "var(--accent-gold)" }}>
                    {inventoryStats.bond10.owned} / {inventoryStats.bond10.kinds}
                  </strong>
                </span>
                <span style={{ color: "var(--text-secondary)" }}>
                  已有从者未满10绊：
                  <strong style={{ color: "var(--accent-cyan)" }}>
                    {inventoryStats.bond10.ownedSvtMissing}
                  </strong>{" "}
                  张
                </span>
              </div>
            ) : mode === "campaign" ? (
              <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 tabular-nums">
                <span style={{ color: "var(--text-secondary)" }}>
                  已持有：
                  <strong style={{ color: "var(--accent-cyan)" }}>
                    {inventoryStats.campaign.owned} /{" "}
                    {inventoryStats.campaign.kinds}
                  </strong>{" "}
                  种
                </span>
              </div>
            ) : mode === "exp" ? (
              <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 tabular-nums">
                <span style={{ color: "var(--text-secondary)" }}>
                  已收集：
                  <strong style={{ color: "var(--status-safe)" }}>
                    {inventoryStats.exp.collected} / {inventoryStats.exp.kinds}
                  </strong>
                </span>
                <span style={{ color: "var(--text-secondary)" }}>
                  缺失：
                  <strong style={{ color: "var(--status-danger)" }}>
                    {inventoryStats.exp.missing}
                  </strong>{" "}
                  种
                </span>
                <span style={{ color: "var(--text-secondary)" }}>
                  仅剩1张：
                  <strong style={{ color: "var(--status-warn)" }}>
                    {inventoryStats.exp.onlyOne}
                  </strong>{" "}
                  种
                </span>
                <span style={{ color: "var(--text-secondary)" }}>
                  总库存：
                  <strong style={{ color: "var(--text-primary)" }}>
                    {inventoryStats.exp.totalCopies}
                  </strong>{" "}
                  张
                </span>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 tabular-nums">
                <span style={{ color: "var(--text-secondary)" }}>
                  已持有：
                  <strong style={{ color: "var(--status-bond)" }}>
                    {inventoryStats.valentine.owned} /{" "}
                    {inventoryStats.valentine.kinds}
                  </strong>
                </span>
                <span style={{ color: "var(--text-secondary)" }}>
                  已有从者缺礼装：
                  <strong style={{ color: "var(--status-warn)" }}>
                    {inventoryStats.valentine.ownedSvtMissing}
                  </strong>{" "}
                  张
                </span>
              </div>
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
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer hover:bg-[var(--bg-subtle)]"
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

            {mode === "event" && (
              <div className="flex items-center gap-1.5">
                <select
                  value={eventSort.key}
                  onChange={(e) =>
                    setEventSort({
                      key: e.target.value as EventSortKey,
                      dir: "desc",
                    })
                  }
                  aria-label="活动礼装排序方式"
                  className="rounded-lg chaldea-input px-2 py-1 text-xs cursor-pointer"
                >
                  <option value="total">排序：总持有张数</option>
                  <option value="loose">排序：未满破散张数</option>
                  <option value="collectionNo">排序：实装编号</option>
                </select>
                <button
                  type="button"
                  onClick={() =>
                    setEventSort((prev) => ({
                      ...prev,
                      dir: prev.dir === "asc" ? "desc" : "asc",
                    }))
                  }
                  title={
                    eventSort.dir === "asc"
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
                  {eventSort.dir === "asc" ? (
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

            {mode === "bond10" && (
              <div className="flex items-center gap-1.5">
                <select
                  value={bond10Sort.key}
                  onChange={(e) => {
                    const key = e.target.value as Bond10SortKey;
                    setBond10Sort({
                      key,
                      dir: key === "owned" ? "desc" : "asc",
                    });
                  }}
                  aria-label="10绊礼装排序方式"
                  className="rounded-lg chaldea-input px-2 py-1 text-xs cursor-pointer"
                >
                  <option value="owned">排序：持有优先</option>
                  <option value="svtNo">排序：关联从者编号</option>
                  <option value="collectionNo">排序：礼装编号</option>
                </select>
                <button
                  type="button"
                  onClick={() =>
                    setBond10Sort((prev) => ({
                      ...prev,
                      dir: prev.dir === "asc" ? "desc" : "asc",
                    }))
                  }
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-xs font-medium cursor-pointer hover:bg-[var(--bg-subtle)]"
                  style={{
                    background: "var(--bg-control)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  {bond10Sort.dir === "asc" ? (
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

            {mode === "campaign" && (
              <div className="flex items-center gap-1.5">
                <select
                  value={campaignSort.key}
                  onChange={(e) =>
                    setCampaignSort({
                      key: e.target.value as CampaignSortKey,
                      dir: "desc",
                    })
                  }
                  aria-label="纪念礼装排序方式"
                  className="rounded-lg chaldea-input px-2 py-1 text-xs cursor-pointer"
                >
                  <option value="collectionNo">排序：礼装编号</option>
                  <option value="total">排序：持有张数</option>
                  <option value="rarity">排序：稀有度</option>
                </select>
                <button
                  type="button"
                  onClick={() =>
                    setCampaignSort((prev) => ({
                      ...prev,
                      dir: prev.dir === "asc" ? "desc" : "asc",
                    }))
                  }
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-xs font-medium cursor-pointer hover:bg-[var(--bg-subtle)]"
                  style={{
                    background: "var(--bg-control)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  {campaignSort.dir === "asc" ? (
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

            {mode === "exp" && (
              <div className="flex items-center gap-1.5">
                <select
                  value={expSort.key}
                  onChange={(e) => {
                    const key = e.target.value as ExpSortKey;
                    setExpSort({
                      key,
                      dir: key === "total" ? "asc" : "desc",
                    });
                  }}
                  aria-label="经验礼装排序方式"
                  className="rounded-lg chaldea-input px-2 py-1 text-xs cursor-pointer"
                >
                  <option value="total">排序：持有张数</option>
                  <option value="collectionNo">排序：礼装编号</option>
                </select>
                <button
                  type="button"
                  onClick={() =>
                    setExpSort((prev) => ({
                      ...prev,
                      dir: prev.dir === "asc" ? "desc" : "asc",
                    }))
                  }
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-xs font-medium cursor-pointer hover:bg-[var(--bg-subtle)]"
                  style={{
                    background: "var(--bg-control)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  {expSort.dir === "asc" ? (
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

            {mode === "valentine" && (
              <div className="flex items-center gap-1.5">
                <select
                  value={valSort.key}
                  onChange={(e) => {
                    const key = e.target.value as ValSortKey;
                    setValSort({
                      key,
                      dir: key === "owned" ? "desc" : "asc",
                    });
                  }}
                  aria-label="情人节礼装排序方式"
                  className="rounded-lg chaldea-input px-2 py-1 text-xs cursor-pointer"
                >
                  <option value="owned">排序：持有优先</option>
                  <option value="svtNo">排序：关联从者编号</option>
                  <option value="collectionNo">排序：礼装编号</option>
                </select>
                <button
                  type="button"
                  onClick={() =>
                    setValSort((prev) => ({
                      ...prev,
                      dir: prev.dir === "asc" ? "desc" : "asc",
                    }))
                  }
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-xs font-medium cursor-pointer hover:bg-[var(--bg-subtle)]"
                  style={{
                    background: "var(--bg-control)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  {valSort.dir === "asc" ? (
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
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain stable-scroll p-3.5"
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
              eventSourceFilter={eventSourceFilter}
              eventDupFilter={eventDupFilter}
              eventSortKey={eventSort.key}
              eventSortDir={eventSort.dir}
              expFilter={expFilter}
              expSortKey={expSort.key}
              expSortDir={expSort.dir}
              valFilter={valFilter}
              valSortKey={valSort.key}
              valSortDir={valSort.dir}
              bond10Filter={bond10Filter}
              bond10SortKey={bond10Sort.key}
              bond10SortDir={bond10Sort.dir}
              campaignFilter={campaignFilter}
              campaignKindFilter={campaignKindFilter}
              campaignSortKey={campaignSort.key}
              campaignSortDir={campaignSort.dir}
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
                const mlbCount =
                  (holding?.warehouseMlb ?? 0) + (holding?.storageMlb ?? 0);
                const looseCount =
                  (holding?.warehouseLoose ?? 0) + (holding?.storageLoose ?? 0);
                const pbCount = holding?.presentBox ?? 0;
                const holdingBreakdownTip = holding
                  ? `仓库 满破 ${holding.warehouseMlb} / 未满破 ${holding.warehouseLoose} · 保管室 满破 ${holding.storageMlb} / 未满破 ${holding.storageLoose} · 礼物箱 ${holding.presentBox}`
                  : "";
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
                      const pad = 8;
                      setCtxMenuPos({
                        left: Math.max(pad, Math.min(e.clientX, window.innerWidth - 200)),
                        top: Math.max(pad, Math.min(e.clientY, window.innerHeight - 96)),
                      });
                      setCtxMenu({ x: e.clientX, y: e.clientY, equip: ce });
                    }}
                    className="perf-card rounded-xl chaldea-card chaldea-lift p-2.5 flex gap-2.5 select-none cursor-pointer"
                    style={{
                      borderColor: pinned
                        ? "var(--accent-gold-border)"
                        : rarityBorderVar(ce.rarity),
                    }}
                  >
                    <div className="relative shrink-0 self-start">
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
                        <div className="min-w-0 flex-1">
                          {/* Row 1: Name + Stars + JP tag */}
                          <div
                            className="text-[0.8125rem] font-semibold truncate flex items-center gap-1"
                            style={{ color: "var(--text-primary)" }}
                            title={ce.name}
                          >
                            <GripVertical className="w-3 h-3 shrink-0 opacity-45" />
                            <span className="truncate">{ce.name}</span>
                            <span
                              className="text-[0.625rem] leading-none tracking-tighter shrink-0"
                              style={{ color: "var(--accent-gold)" }}
                              title={`★${ce.rarity}`}
                            >
                              {"★".repeat(ce.rarity)}
                            </span>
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

                          {/* Row 2: Stats + Best Lv */}
                          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 mt-0.5">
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
                                  className="px-1 rounded text-[0.625rem] font-semibold tabular-nums border leading-tight"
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
                                    isMlb ? "（满破）" : `（${lbCount}破）`
                                  } · ATK ${holding.bestAtk ?? 0} / HP ${
                                    holding.bestHp ?? 0
                                  }`}
                                >
                                  Lv.{holding.bestLv}
                                  {!isMlb && lbCount > 0 ? ` ${lbCount}破` : ""}
                                </span>
                              );
                            })()}
                          </div>

                          {/* Row 3: Explicit MLB / Un-MLB / Present Box Breakdown + Effect Tags */}
                          <div className="flex flex-wrap items-center gap-1 mt-1">
                            {hasAccount && ownedTotal > 0 && (
                              <>
                                {mlbCount > 0 && (
                                  <span
                                    className="px-1 rounded text-[0.625rem] font-semibold tabular-nums border leading-tight"
                                    style={{
                                      background: "var(--accent-gold-bg)",
                                      borderColor: "var(--accent-gold-border)",
                                      color: "var(--accent-gold)",
                                    }}
                                    title={holdingBreakdownTip}
                                  >
                                    满破×{mlbCount}
                                  </span>
                                )}
                                {looseCount > 0 && (
                                  <span
                                    className="px-1 rounded text-[0.625rem] font-medium tabular-nums border leading-tight"
                                    style={{
                                      background: "var(--bg-control)",
                                      borderColor: "var(--border-subtle)",
                                      color: "var(--text-secondary)",
                                    }}
                                    title={holdingBreakdownTip}
                                  >
                                    未满破×{looseCount}
                                  </span>
                                )}
                                {pbCount > 0 && (
                                  <span
                                    className="px-1 rounded text-[0.625rem] font-medium tabular-nums border leading-tight"
                                    style={{
                                      background: "var(--bg-control)",
                                      borderColor: "var(--border-subtle)",
                                      color: "var(--text-muted)",
                                    }}
                                    title={holdingBreakdownTip}
                                  >
                                    礼箱×{pbCount}
                                  </span>
                                )}
                              </>
                            )}
                            {ce.isEventLimited && (
                              <span
                                className="px-1 rounded text-[0.625rem] font-medium leading-tight"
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
                                className="px-1 rounded text-[0.625rem] font-medium leading-tight"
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
                                className="px-1 rounded text-[0.625rem] font-medium leading-tight"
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
                        title={translateFgoJpEffect(
                          formatCeDetailText(ce.detail, servantMap)
                        )}
                      >
                        {translateFgoJpEffect(
                          formatCeDetailText(ce.detail, servantMap)
                        ) || "无详细描述"}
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
                {(hasJapaneseKana(detailCe.detail) ||
                  hasJapaneseKana(detailCe.baseDetail) ||
                  hasJapaneseKana(detailCe.eventDetail)) && (
                  <button
                    type="button"
                    onClick={() => setDetailShowRawJp((v) => !v)}
                    title={
                      detailShowRawJp
                        ? "当前显示日服原文，点击切回离线中文译文"
                        : "日服礼装效果已自动离线中文化，点击可核对日文原文"
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer"
                    style={
                      detailShowRawJp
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
                    <Languages className="w-3.5 h-3.5" />
                    {detailShowRawJp ? "日文原文" : "中文译文"}
                  </button>
                )}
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
              <div className="space-y-1.5">
                <div
                  onClick={() => {
                    setCeLightboxZoom(1);
                    setCeLightboxPan({ x: 0, y: 0 });
                    setCeLightboxOpen(true);
                  }}
                  onContextMenu={(e) => {
                    openContextMenu(
                      e,
                      [
                        {
                          id: "zoom-ce",
                          label: "放大查看高清卡面",
                          icon: <Maximize2 className="w-3.5 h-3.5" />,
                          tone: "gold",
                          onSelect: () => {
                            setCeLightboxZoom(1);
                            setCeLightboxPan({ x: 0, y: 0 });
                            setCeLightboxOpen(true);
                          },
                        },
                        {
                          id: "copy-ce-img",
                          label: "复制卡面图片",
                          icon: <Copy className="w-3.5 h-3.5" />,
                          dividerBefore: true,
                          onSelect: async () => {
                            try {
                              await copyImageUrlToClipboard(detailGraphUrl);
                              showMenuToast("已复制礼装卡面到剪贴板");
                            } catch (err) {
                              showMenuToast(`复制图片失败：${String(err)}`);
                            }
                          },
                        },
                        {
                          id: "save-ce-img",
                          label: "保存卡面到本地...",
                          icon: <Download className="w-3.5 h-3.5" />,
                          tone: "cyan",
                          onSelect: async () => {
                            try {
                              const saved = await saveImageUrlToDisk(
                                detailGraphUrl,
                                detailCe.name
                              );
                              if (saved)
                                showMenuToast(`已保存卡面：${detailCe.name}.png`);
                            } catch (err) {
                              showMenuToast(`保存图片失败：${String(err)}`);
                            }
                          },
                        },
                      ],
                      detailCe.name
                    );
                  }}
                  title="点击放大查看高清卡面 · 右键可复制或保存图片"
                  className="relative w-full aspect-[512/724] max-h-[300px] rounded-xl overflow-hidden border flex items-center justify-center cursor-zoom-in select-none"
                  style={{
                    borderColor: rarityBorderVar(detailCe.rarity),
                    background: "var(--bg-control)",
                  }}
                >
                  {!detailImgLoaded && (
                    <div
                      className="absolute inset-0 flex items-center justify-center text-xs animate-pulse"
                      style={{ color: "var(--text-muted)" }}
                    >
                      加载礼装卡面...
                    </div>
                  )}
                  <img
                    key={detailGraphUrl}
                    src={detailGraphUrl}
                    alt={detailCe.name}
                    draggable={false}
                    onLoad={() => setDetailImgLoaded(true)}
                    className="w-full h-full object-cover transition-opacity duration-200"
                    style={{ opacity: detailImgLoaded ? 1 : 0 }}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setCeLightboxZoom(1);
                    setCeLightboxPan({ x: 0, y: 0 });
                    setCeLightboxOpen(true);
                  }}
                  className="w-full inline-flex items-center justify-center gap-1 py-1 rounded-lg border text-[11px] font-medium hover:bg-[var(--bg-subtle)] cursor-pointer transition-colors"
                  style={{
                    background: "var(--bg-control)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--accent-gold)",
                  }}
                >
                  <Maximize2 className="w-3 h-3" />
                  放大看卡面
                </button>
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
                      {detailShowRawJp
                        ? formatCeDetailText(detailCe.baseDetail, servantMap)
                        : translateFgoJpEffect(
                            formatCeDetailText(detailCe.baseDetail, servantMap)
                          )}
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
                    {(detailShowRawJp
                      ? formatCeDetailText(detailCe.detail, servantMap)
                      : translateFgoJpEffect(
                          formatCeDetailText(detailCe.detail, servantMap)
                        )) || "无常驻效果描述"}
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
                      {detailShowRawJp
                        ? detailCe.eventDetail
                        : translateFgoJpEffect(detailCe.eventDetail)}
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Fullscreen CE Artwork Lightbox (Portal to body for full-window framing & side-margin exit) */}
      {detailCe &&
        ceLightboxOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="fixed inset-0 z-[90] bg-black/88 backdrop-blur-md flex flex-col select-none anim-backdrop"
            onClick={() => setCeLightboxOpen(false)}
          >
            {/* Top Bar */}
            <div
              className="relative flex items-center justify-between gap-2 px-4 py-2.5 border-b border-white/10 bg-black/45 shrink-0"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-sm font-bold text-white truncate">
                  {detailCe.name}
                </span>
                <span className="text-[11px] px-2 py-0.5 rounded-md bg-amber-400/20 text-amber-300 border border-amber-300/35 font-semibold shrink-0 tabular-nums">
                  ★{detailCe.rarity} · C{detailCe.cost}
                </span>
              </div>
              <div className="hidden md:block absolute left-1/2 -translate-x-1/2 text-[11px] text-white/45 pointer-events-none whitespace-nowrap">
                滚轮或双击缩放 · 放大后可拖动 · 点击四周空白或 Esc 退出
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const next = Math.max(
                      1,
                      Math.round((ceLightboxZoom - 0.25) * 100) / 100
                    );
                    setCeLightboxZoom(next);
                    if (next <= 1) setCeLightboxPan({ x: 0, y: 0 });
                  }}
                  disabled={ceLightboxZoom <= 1}
                  title="缩小"
                  className="p-1.5 rounded-lg bg-white/10 text-white/90 hover:bg-white/20 disabled:opacity-35 cursor-pointer transition-colors"
                >
                  <ZoomOut className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCeLightboxZoom(1);
                    setCeLightboxPan({ x: 0, y: 0 });
                  }}
                  title="重置缩放"
                  className="px-2 py-1 rounded-lg text-xs font-mono text-white/85 hover:bg-white/15 cursor-pointer tabular-nums min-w-[48px]"
                >
                  {Math.round(ceLightboxZoom * 100)}%
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setCeLightboxZoom((z) =>
                      Math.min(3, Math.round((z + 0.25) * 100) / 100)
                    )
                  }
                  disabled={ceLightboxZoom >= 3}
                  title="放大"
                  className="p-1.5 rounded-lg bg-white/10 text-white/90 hover:bg-white/20 disabled:opacity-35 cursor-pointer transition-colors"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setCeLightboxOpen(false)}
                  title="关闭 (Esc)"
                  className="p-1.5 rounded-lg bg-white/10 text-white hover:bg-white/25 cursor-pointer transition-colors ml-1"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Center Viewport: dark margins around vertical CE card; click margins to close */}
            <div
              className={`relative flex-1 min-h-0 flex items-center justify-center overflow-hidden touch-none ${
                ceLightboxZoom > 1
                  ? cePanning
                    ? "cursor-grabbing"
                    : "cursor-grab"
                  : "cursor-zoom-out"
              }`}
              onClick={(e) => e.stopPropagation()}
              onWheel={(e) => {
                e.preventDefault();
                const delta = e.deltaY < 0 ? 0.2 : -0.2;
                setCeLightboxZoom((prev) => {
                  const next = Math.max(
                    1,
                    Math.min(3, Math.round((prev + delta) * 100) / 100)
                  );
                  if (next <= 1) setCeLightboxPan({ x: 0, y: 0 });
                  return next;
                });
              }}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                const clickedBackdrop =
                  (e.target as HTMLElement).tagName !== "IMG";
                e.currentTarget.setPointerCapture(e.pointerId);
                cePanRef.current = {
                  pointerId: e.pointerId,
                  startX: e.clientX,
                  startY: e.clientY,
                  startPanX: ceLightboxPan.x,
                  startPanY: ceLightboxPan.y,
                  moved: false,
                  clickedBackdrop,
                };
                if (ceLightboxZoom > 1) setCePanning(true);
              }}
              onPointerMove={(e) => {
                const st = cePanRef.current;
                if (!st || st.pointerId !== e.pointerId) return;
                const dx = e.clientX - st.startX;
                const dy = e.clientY - st.startY;
                if (Math.hypot(dx, dy) > 4) st.moved = true;
                if (ceLightboxZoom > 1) {
                  setCeLightboxPan({
                    x: st.startPanX + dx,
                    y: st.startPanY + dy,
                  });
                }
              }}
              onPointerUp={(e) => {
                const st = cePanRef.current;
                if (!st || st.pointerId !== e.pointerId) return;
                cePanRef.current = null;
                setCePanning(false);
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
                if (st.clickedBackdrop && !st.moved) {
                  setCeLightboxOpen(false);
                }
              }}
              onPointerCancel={() => {
                cePanRef.current = null;
                setCePanning(false);
              }}
            >
              <img
                src={detailGraphUrl}
                alt={detailCe.name}
                draggable={false}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  if (ceLightboxZoom > 1) {
                    setCeLightboxZoom(1);
                    setCeLightboxPan({ x: 0, y: 0 });
                  } else {
                    setCeLightboxZoom(2);
                  }
                }}
                onContextMenu={(e) => {
                  openContextMenu(
                    e,
                    [
                      {
                        id: "toggle-ce-zoom",
                        label:
                          ceLightboxZoom > 1 ? "重置为 100%" : "放大至 200%",
                        icon:
                          ceLightboxZoom > 1 ? (
                            <ZoomOut className="w-3.5 h-3.5" />
                          ) : (
                            <ZoomIn className="w-3.5 h-3.5" />
                          ),
                        tone: "gold",
                        onSelect: () => {
                          if (ceLightboxZoom > 1) {
                            setCeLightboxZoom(1);
                            setCeLightboxPan({ x: 0, y: 0 });
                          } else {
                            setCeLightboxZoom(2);
                          }
                        },
                      },
                      {
                        id: "copy-ce-lb",
                        label: "复制卡面图片",
                        icon: <Copy className="w-3.5 h-3.5" />,
                        dividerBefore: true,
                        onSelect: async () => {
                          try {
                            await copyImageUrlToClipboard(detailGraphUrl);
                            showMenuToast("已复制礼装卡面到剪贴板");
                          } catch (err) {
                            showMenuToast(`复制图片失败：${String(err)}`);
                          }
                        },
                      },
                      {
                        id: "save-ce-lb",
                        label: "保存卡面到本地...",
                        icon: <Download className="w-3.5 h-3.5" />,
                        tone: "cyan",
                        onSelect: async () => {
                          try {
                            const saved = await saveImageUrlToDisk(
                              detailGraphUrl,
                              detailCe.name
                            );
                            if (saved)
                              showMenuToast(`已保存卡面：${detailCe.name}.png`);
                          } catch (err) {
                            showMenuToast(`保存图片失败：${String(err)}`);
                          }
                        },
                      },
                    ],
                    detailCe.name
                  );
                }}
                className="max-w-[min(88vw,560px)] max-h-[calc(100vh-100px)] object-contain rounded-xl shadow-2xl cursor-default"
                style={{
                  transform: `translate3d(${ceLightboxPan.x}px, ${ceLightboxPan.y}px, 0) scale(${ceLightboxZoom})`,
                  transition: cePanning
                    ? "none"
                    : "transform 160ms cubic-bezier(0.22, 1, 0.36, 1)",
                }}
              />
            </div>
          </div>,
          document.body
        )}

      {/* Right-click context menu */}
      {ctxMenu && (
        <div
          ref={ctxMenuRef}
          onContextMenu={(e) => e.preventDefault()}
          style={{
            left: ctxMenuPos.left,
            top: ctxMenuPos.top,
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
      <FloatingBackToTop scrollContainerRef={scrollRef} />
    </div>
  );
};
