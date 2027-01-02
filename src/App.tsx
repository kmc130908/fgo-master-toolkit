import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import pkg from "../package.json";
import {
  Database,
  Upload,
  Users,
  Sparkles,
  LayoutGrid,
  Grid3x3,
  Table2,
  RefreshCw,
  X,
  AlertTriangle,
  ShieldCheck,
  CheckCircle2,
  Layers,
  Sun,
  Moon,
  BarChart3,
  BookOpen,
  PanelLeftOpen,
  HardDrive,
  ArrowUp,
  ArrowDown,
  Eye,
  EyeOff,
  Ticket,
  Undo2,
} from "lucide-react";
import {
  AccountSummary,
  AppSettings,
  AppTheme,
  BuffSource,
  BuffTarget,
  CustomTeam,
  CustomTeamSlot,
  EnrichedServant,
  InGameDeck,
  MasterData,
  MasterEquip,
  NpCardType,
  NpTargetType,
  ParsedAccount,
  ServerProgressMode,
  UpdateCheckResult,
} from "./types";
import {
  CLASS_CN_FULL_MAP,
  NP_CARD_LABELS,
  NP_TARGET_LABELS,
  OFFICIAL_CLASS_ORDER,
  cleanTeamSlotsForGrandClasses,
  computeMaxSingleStageCeCount,
  countOwnedUniqueServants,
  enrichServants,
  estimateCandidateServantBond,
  evaluateServantStageConstraints,
  evaluateServantTraitMatch,
  evaluateTeamBond,
  getCoexistingTraitCeIdsForServant,
  filterEquipsForProgressMode,
  filterServantsForProgressMode,
  getClassFilterKey,
  getGrandQuestClasses,
  hydrateCustomTeamSlots,
  matchesNpFilters,
  normalizeServantId,
  toggleServantInTeamSlots,
} from "./utils/bondCalc";
import { matchesServantSearch } from "./utils/fgoAliases";
import { AccountSwitcher } from "./components/AccountSwitcher";
import { ImportModal } from "./components/ImportModal";
import { LightweightButton } from "./components/LightweightButton";
import {
  Matched20CeItem,
  PerRunBondSource,
  ServantCard,
} from "./components/ServantCard";
import { TeamDrawer } from "./components/TeamDrawer";
import { CeCodexPage } from "./components/CeCodexPage";
import { InventoryStatsPage } from "./components/InventoryStatsPage";
import { GachaAnalysisPage } from "./components/GachaAnalysisPage";
import { ResourceCenterModal } from "./components/ResourceCenterModal";
import {
  OwnFilterMode,
  ServantFilterSidebar,
  ServantPageMode,
  SpecialTargetOption,
} from "./components/ServantFilterSidebar";
import {
  ServantDetailPanel,
  clearServantDetailCache,
} from "./components/ServantDetailPanel";
import { FloatingBackToTop } from "./components/FloatingBackToTop";
import { GlobalContextMenuProvider } from "./components/GlobalContextMenu";
import { GlobalTooltip } from "./components/GlobalTooltip";
import { AppDragProvider } from "./utils/dragContext";
import { useUiScale } from "./utils/uiScale";

type ActivePage = "servants" | "equips" | "stats" | "gacha";

const TEAM_DRAFT_STORAGE_KEY = "fgo-team-draft-v1";
const TEAM_DRAFT_LEGACY_MIGRATED_KEY = "fgo-team-draft-legacy-migrated";
const SERVER_MODE_STORAGE_KEY = "fgo-server-progress-mode";
const PROXY_POST_CAPTURE_MODE_KEY = "fgo-proxy-post-capture-mode";
const HIDDEN_BOND_SVTS_KEY = "fgo-hidden-bond-svts";
const HIDDEN_SVTS_LEGACY_MIGRATED_KEY = "fgo-hidden-svts-legacy-migrated";
const BOND_SORT_STORAGE_KEY = "fgo-bond-sort-v1";
const CODEX_SORT_STORAGE_KEY = "fgo-codex-sort-v1";

const OFFICIAL_CLASS_ORDER_INDEX: Record<string, number> = Object.fromEntries(
  OFFICIAL_CLASS_ORDER.map((cls, idx) => [cls, idx])
);

function draftStorageKeyFor(accountKey?: string | null): string {
  return accountKey ? `${TEAM_DRAFT_STORAGE_KEY}::${accountKey}` : TEAM_DRAFT_STORAGE_KEY;
}

function hiddenSvtsStorageKeyFor(accountKey?: string | null): string {
  return accountKey ? `${HIDDEN_BOND_SVTS_KEY}::${accountKey}` : HIDDEN_BOND_SVTS_KEY;
}

type BondSortKey =
  | "cap"
  | "next"
  | "ce_hits"
  | "lv"
  | "np_lv"
  | "rarity"
  | "atk"
  | "hp"
  | "cost"
  | "rank"
  | "class_order"
  | "no";
type SortDir = "asc" | "desc";

const BOND_SORT_DEFAULT_DIR: Record<BondSortKey, SortDir> = {
  cap: "asc",
  next: "asc",
  ce_hits: "desc",
  lv: "desc",
  np_lv: "desc",
  rarity: "desc",
  atk: "desc",
  hp: "desc",
  cost: "asc",
  rank: "desc",
  class_order: "asc",
  no: "asc",
};

const VALID_SORT_KEYS: BondSortKey[] = [
  "cap",
  "next",
  "ce_hits",
  "lv",
  "np_lv",
  "rarity",
  "atk",
  "hp",
  "cost",
  "rank",
  "class_order",
  "no",
];

function loadInitialServantSort(
  mode: ServantPageMode
): { key: BondSortKey; dir: SortDir } {
  const storageKey =
    mode === "codex" ? CODEX_SORT_STORAGE_KEY : BOND_SORT_STORAGE_KEY;
  const fallback: { key: BondSortKey; dir: SortDir } =
    mode === "codex"
      ? { key: "no", dir: "asc" }
      : { key: "cap", dir: "asc" };
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw) {
      const parsed = JSON.parse(raw) as { key?: string; dir?: string };
      if (
        parsed.key &&
        VALID_SORT_KEYS.includes(parsed.key as BondSortKey) &&
        (parsed.dir === "asc" || parsed.dir === "desc")
      ) {
        return { key: parsed.key as BondSortKey, dir: parsed.dir };
      }
    }
  } catch {}
  return fallback;
}

interface ServantModeSnapshot {
  scrollTop: number;
  searchText: string;
  ownFilter: OwnFilterMode;
  includeStorage: boolean;
  showActive: boolean;
  showCapped: boolean;
  showMax15: boolean;
  onlyJpDiff: boolean;
  lockedCeIds: number[];
  optionalCeIds: number[];
  optionalCeMin: number;
  noTraitCeOnly: boolean;
  ceCountOwnedOnly: boolean;
  selectedClasses: string[];
  selectedRarities: number[];
  selectedNpCards: NpCardType[];
  selectedNpTypes: NpTargetType[];
  selectedNpLevels: number[];
  minSelfCharge: number;
  chargeIncludeAppend2: boolean;
  chargeIncludeConditional: boolean;
  specialAtkMode: "all" | "has" | "none";
  includeSkillSpecial: boolean;
  specialTargetMode: "AND" | "OR";
  selectedSpecialKeys: string[];
  lockedBuffCats: string[];
  optionalBuffCats: string[];
  optionalBuffMin: number;
  allowedSources: BuffSource[];
  allowedTargets: BuffTarget[];
  includeConditionalBuffs: boolean;
  excludeExternalFieldBuffs: boolean;
  traitMode: "AND" | "OR";
  includeTraits: string[];
  excludeTraits: string[];
  sort: { key: BondSortKey; dir: SortDir };
  viewMode: "minimal" | "card" | "table";
  showHiddenInList: boolean;
}

function createDefaultServantModeSnapshot(
  mode: ServantPageMode
): ServantModeSnapshot {
  const isCodex = mode === "codex";
  return {
    scrollTop: 0,
    searchText: "",
    ownFilter: isCodex ? "all" : "owned",
    includeStorage: true,
    showActive: true,
    showCapped: isCodex,
    showMax15: isCodex,
    onlyJpDiff: false,
    lockedCeIds: [],
    optionalCeIds: [],
    optionalCeMin: 1,
    noTraitCeOnly: false,
    ceCountOwnedOnly: false,
    selectedClasses: [],
    selectedRarities: [],
    selectedNpCards: [],
    selectedNpTypes: [],
    selectedNpLevels: [],
    minSelfCharge: 0,
    chargeIncludeAppend2: false,
    chargeIncludeConditional: true,
    specialAtkMode: "all",
    includeSkillSpecial: false,
    specialTargetMode: "OR",
    selectedSpecialKeys: [],
    lockedBuffCats: [],
    optionalBuffCats: [],
    optionalBuffMin: 1,
    allowedSources: ["skill", "passive", "np"],
    allowedTargets: ["pt_all", "pt_one", "pt_other", "enemy_all", "enemy_one"],
    includeConditionalBuffs: true,
    excludeExternalFieldBuffs: false,
    traitMode: "AND",
    includeTraits: [],
    excludeTraits: [],
    sort: loadInitialServantSort(mode),
    viewMode: "card",
    showHiddenInList: isCodex,
  };
}

function loadHiddenSvtsForAccount(accountKey?: string | null): number[] {
  try {
    const scopedKey = hiddenSvtsStorageKeyFor(accountKey);
    let raw = localStorage.getItem(scopedKey);
    if (
      raw === null &&
      accountKey &&
      !localStorage.getItem(HIDDEN_SVTS_LEGACY_MIGRATED_KEY)
    ) {
      const legacy = localStorage.getItem(HIDDEN_BOND_SVTS_KEY);
      if (legacy !== null) {
        localStorage.setItem(scopedKey, legacy);
        raw = legacy;
      }
      localStorage.setItem(HIDDEN_SVTS_LEGACY_MIGRATED_KEY, accountKey);
    }
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        return arr.filter((x): x is number => typeof x === "number" && x > 0);
      }
    }
  } catch {}
  return [];
}

interface PersistedTeamDraft {
  slots: CustomTeamSlot[];
  activityBonus: number;
  selectedEventId: number | null;
}

function emptySlots(): CustomTeamSlot[] {
  return Array.from({ length: 6 }, (_, i) => ({
    position: i,
    svtId: null,
    ceId: null,
    secondCeId: null,
    isGrand: false,
    grandBondCeMode: "none",
    isSupport: i === 2,
    personalBonus: 0,
    auraBonus: 0,
  }));
}

function loadTeamDraftForAccount(accountKey?: string | null): PersistedTeamDraft {
  const fallback: PersistedTeamDraft = {
    slots: emptySlots(),
    activityBonus: 0,
    selectedEventId: null,
  };
  try {
    const scopedKey = draftStorageKeyFor(accountKey);
    let raw = localStorage.getItem(scopedKey);
    if (
      raw === null &&
      accountKey &&
      !localStorage.getItem(TEAM_DRAFT_LEGACY_MIGRATED_KEY)
    ) {
      const legacy = localStorage.getItem(TEAM_DRAFT_STORAGE_KEY);
      if (legacy !== null) {
        localStorage.setItem(scopedKey, legacy);
        raw = legacy;
      }
      localStorage.setItem(TEAM_DRAFT_LEGACY_MIGRATED_KEY, accountKey);
    }
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PersistedTeamDraft> | null;
    if (!parsed || typeof parsed !== "object") return fallback;

    let slots = emptySlots();
    if (Array.isArray(parsed.slots) && parsed.slots.length > 0) {
      let seenSupport = false;
      const seenOwnSvts = new Set<number>();
      slots = Array.from({ length: 6 }, (_, i) => {
        const s = parsed.slots?.[i] as Partial<CustomTeamSlot> | undefined;
        if (!s || typeof s !== "object") {
          return {
            position: i,
            svtId: null,
            ceId: null,
            secondCeId: null,
            isGrand: false,
            grandBondCeMode: "none",
            isSupport: false,
            personalBonus: 0,
            auraBonus: 0,
          };
        }
        const isSupport = Boolean(s.isSupport) && !seenSupport;
        if (isSupport) seenSupport = true;
        const isGrand = Boolean(s.isGrand);

        let svtId =
          typeof s.svtId === "number" &&
          Number.isFinite(s.svtId) &&
          s.svtId > 0
            ? normalizeServantId(s.svtId)
            : null;
        if (!isSupport && svtId !== null) {
          if (seenOwnSvts.has(svtId)) {
            svtId = null;
          } else {
            seenOwnSvts.add(svtId);
          }
        }

        const ceId =
          typeof s.ceId === "number" && Number.isFinite(s.ceId) && s.ceId > 0
            ? s.ceId
            : null;
        const secondCeId =
          isGrand &&
          typeof s.secondCeId === "number" &&
          Number.isFinite(s.secondCeId) &&
          s.secondCeId > 0
            ? s.secondCeId
            : null;
        const grandBondCeMode =
          isGrand &&
          (s.grandBondCeMode === "original" || s.grandBondCeMode === "np50")
            ? s.grandBondCeMode
            : "none";

        return {
          position: i,
          svtId,
          ceId,
          ceMlb: typeof s.ceMlb === "boolean" ? s.ceMlb : undefined,
          secondCeId,
          secondCeMlb:
            typeof s.secondCeMlb === "boolean" ? s.secondCeMlb : undefined,
          isGrand,
          grandBondCeMode,
          isSupport,
          personalBonus:
            typeof s.personalBonus === "number" &&
            Number.isFinite(s.personalBonus) &&
            s.personalBonus >= 0
              ? s.personalBonus
              : 0,
          auraBonus:
            typeof s.auraBonus === "number" &&
            Number.isFinite(s.auraBonus) &&
            s.auraBonus >= 0
              ? s.auraBonus
              : 0,
          costOverride:
            typeof s.costOverride === "number" &&
            Number.isFinite(s.costOverride) &&
            s.costOverride >= 0
              ? s.costOverride
              : undefined,
          simulateDreamfire:
            !isSupport && s.simulateDreamfire === true ? true : undefined,
        };
      });
    }

    const activityBonus =
      typeof parsed.activityBonus === "number" &&
      Number.isFinite(parsed.activityBonus) &&
      parsed.activityBonus >= 0
        ? parsed.activityBonus
        : 0;
    const selectedEventId =
      typeof parsed.selectedEventId === "number" &&
      Number.isFinite(parsed.selectedEventId) &&
      parsed.selectedEventId > 0
        ? parsed.selectedEventId
        : null;

    return { slots, activityBonus, selectedEventId };
  } catch {
    return fallback;
  }
}

export default function App() {
  const {
    scale: uiScale,
    cycleScale: cycleUiScale,
    options: uiScaleOptions,
  } = useUiScale();

  const [theme, setTheme] = useState<AppTheme>(() => {
    try {
      return localStorage.getItem("fgo-theme") === "light" ? "light" : "dark";
    } catch {
      return "dark";
    }
  });
  const [serverMode, setServerMode] = useState<ServerProgressMode>(() => {
    try {
      return localStorage.getItem(SERVER_MODE_STORAGE_KEY) === "jp"
        ? "jp"
        : "cn";
    } catch {
      return "cn";
    }
  });
  const [activePage, setActivePage] = useState<ActivePage>("servants");
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 768 : true
  );

  const [master, setMaster] = useState<MasterData | null>(null);
  const [masterLoading, setMasterLoading] = useState(false);
  const [masterError, setMasterError] = useState<string | null>(null);

  const [account, setAccount] = useState<ParsedAccount | null>(null);
  const [accounts, setAccounts] = useState<AccountSummary[]>([]);
  const [customTeams, setCustomTeams] = useState<CustomTeam[]>([]);
  const [favoriteCeIds, setFavoriteCeIds] = useState<number[]>([]);
  const activeAccountKeyRef = useRef<string | null>(null);
  const accountHydratedRef = useRef(false);
  const refreshAccountsSeqRef = useRef(0);

  const [importOpen, setImportOpen] = useState(false);
  const [resourceModalOpen, setResourceModalOpen] = useState(false);
  const [appUpdateInfo, setAppUpdateInfo] = useState<UpdateCheckResult | null>(
    null
  );
  const [teamDrawerOpen, setTeamDrawerOpen] = useState(false);
  const [proxySuccessPrompt, setProxySuccessPrompt] =
    useState<ParsedAccount | null>(null);
  const [proxyRestoreWarning, setProxyRestoreWarning] = useState<string | null>(
    null
  );
  const [incrementalToast, setIncrementalToast] = useState<string | null>(null);
  const incrementalToastTimerRef = useRef<number | null>(null);
  const [grandCleanUndo, setGrandCleanUndo] = useState<{
    accountKey: string;
    expectedSlotsRef: CustomTeamSlot[];
    expectedQuestKey: string;
    message: string;
    prevSlots: CustomTeamSlot[];
    prevQuest: {
      bond: number;
      label: string;
      questId: number | null;
      questCategory: string;
    };
    prevSelectedClasses: string[];
    prevAutoGrandClasses: string[] | null;
  } | null>(null);
  const grandCleanUndoTimerRef = useRef<number | null>(null);

  const clearGrandCleanUndo = useCallback(() => {
    if (grandCleanUndoTimerRef.current) {
      window.clearTimeout(grandCleanUndoTimerRef.current);
      grandCleanUndoTimerRef.current = null;
    }
    setGrandCleanUndo(null);
  }, []);
  const [proxyErrorBanner, setProxyErrorBanner] = useState<string | null>(null);
  const [jpFetching, setJpFetching] = useState(false);
  const [jpFetchError, setJpFetchError] = useState<string | null>(null);

  // Slide-over Servant Detail Overlay (preserves underlying page DOM & scroll position 100%)
  const [detailOverlaySvtId, setDetailOverlaySvtId] = useState<number | null>(
    null
  );

  // Unified Servant Page dual-mode ("bond" | "codex") with full independent filter/sort/view/scroll memory
  const [servantMode, setServantMode] = useState<ServantPageMode>("bond");
  const servantModeSnapshotsRef = useRef<
    Record<ServantPageMode, ServantModeSnapshot>
  >({
    bond: createDefaultServantModeSnapshot("bond"),
    codex: createDefaultServantModeSnapshot("codex"),
  });

  // Strict scroll position preservation across all pages
  const scrollTopByPageRef = useRef<Record<string, number>>({});
  const servantsListRef = useRef<HTMLDivElement | null>(null);
  const statsScrollRef = useRef<HTMLDivElement | null>(null);
  const gachaScrollRef = useRef<HTMLDivElement | null>(null);
  const [gachaLiveTick, setGachaLiveTick] = useState(0);

  // Team draft state (auto-restored from localStorage, scoped per active account)
  const initialDraftRef = useRef<PersistedTeamDraft | null>(null);
  if (initialDraftRef.current === null) {
    initialDraftRef.current = loadTeamDraftForAccount(null);
  }
  const [teamSlots, setTeamSlots] = useState<CustomTeamSlot[]>(
    () => initialDraftRef.current!.slots
  );
  const [teamBaseBond, setTeamBaseBond] = useState(3164);
  const [teamQuestLabel, setTeamQuestLabel] = useState("");
  const [teamQuestId, setTeamQuestId] = useState<number | null>(null);
  const [teamQuestCategory, setTeamQuestCategory] = useState("");
  const [teamEventQuestScope, setTeamEventQuestScope] = useState<
    "event_free" | "event_main_or_raid"
  >("event_free");
  const [teamActivityBonus, setTeamActivityBonus] = useState(
    () => initialDraftRef.current!.activityBonus
  );
  const [selectedEventId, setSelectedEventId] = useState<number | null>(
    () => initialDraftRef.current!.selectedEventId
  );

  // Auto-persist active team draft to account-scoped localStorage
  useEffect(() => {
    if (!accountHydratedRef.current) return;
    try {
      const payload: PersistedTeamDraft = {
        slots: teamSlots,
        activityBonus: teamActivityBonus,
        selectedEventId,
      };
      localStorage.setItem(
        draftStorageKeyFor(activeAccountKeyRef.current),
        JSON.stringify(payload)
      );
    } catch {
      // Ignore storage quota or restricted context errors
    }
  }, [teamSlots, teamActivityBonus, selectedEventId]);

  // 20% Trait Bond CE Filter: Locked (Must Match ALL) + Optional Pool (Must Match >= K) + Exclusive "No 20% Trait"
  const [lockedCeIds, setLockedCeIds] = useState<number[]>([]);
  const [optionalCeIds, setOptionalCeIds] = useState<number[]>([]);
  const [optionalCeMin, setOptionalCeMin] = useState(1);
  const [noTraitCeOnly, setNoTraitCeOnly] = useState(false);
  const [ceCountOwnedOnly, setCeCountOwnedOnly] = useState(false);

  // Custom Traits & Search
  const [searchText, setSearchText] = useState("");
  const [openTraitSection, setOpenTraitSection] = useState(false);
  const [traitMode, setTraitMode] = useState<"AND" | "OR">("AND");
  const [includeTraits, setIncludeTraits] = useState<string[]>([]);
  const [excludeTraits, setExcludeTraits] = useState<string[]>([]);

  const [selectedClasses, setSelectedClasses] = useState<string[]>([]);
  const [selectedRarities, setSelectedRarities] = useState<number[]>([]);

  // NP Filters (Card, Type, Level, Self Charge, Special Attack)
  const [selectedNpCards, setSelectedNpCards] = useState<NpCardType[]>([]);
  const [selectedNpTypes, setSelectedNpTypes] = useState<NpTargetType[]>([]);
  const [selectedNpLevels, setSelectedNpLevels] = useState<number[]>([]);
  const [minSelfCharge, setMinSelfCharge] = useState(0);
  const [chargeIncludeAppend2, setChargeIncludeAppend2] = useState(false);
  const [chargeIncludeConditional, setChargeIncludeConditional] = useState(true);

  // Special Attack Filter (Default Closed!)
  const [openSpecialSection, setOpenSpecialSection] = useState(false);
  const [specialAtkMode, setSpecialAtkMode] = useState<"all" | "has" | "none">(
    "all"
  );
  const [includeSkillSpecial, setIncludeSkillSpecial] = useState(false);
  const [specialTargetMode, setSpecialTargetMode] = useState<"AND" | "OR">(
    "OR"
  );
  const [selectedSpecialKeys, setSelectedSpecialKeys] = useState<string[]>([]);

  // Ownership, Bond status & JP diff filter
  const [showActive, setShowActive] = useState(true);
  const [showCapped, setShowCapped] = useState(false);
  const [showMax15, setShowMax15] = useState(false);
  const [ownFilter, setOwnFilter] = useState<OwnFilterMode>("owned");
  const [includeStorage, setIncludeStorage] = useState(true);
  const [onlyJpDiff, setOnlyJpDiff] = useState(false);

  const [perRunBond, setPerRunBond] = useState(3164);
  const [perRunBondManual, setPerRunBondManual] = useState(false);
  const questSaveTimerRef = useRef<number | null>(null);
  const latestQuestRef = useRef<{
    bond: number;
    label: string;
    questId: number | null;
    questCategory: string;
  }>({
    bond: 3164,
    label: "",
    questId: null,
    questCategory: "",
  });
  const [plannedRuns] = useState(1);
  const autoGrandClassesRef = useRef<string[] | null>(null);
  const [bondSort, setBondSort] = useState<{ key: BondSortKey; dir: SortDir }>(
    () => loadInitialServantSort("bond")
  );
  const [viewMode, setViewMode] = useState<"minimal" | "card" | "table">(
    "card"
  );
  const [hiddenSvtIds, setHiddenSvtIds] = useState<number[]>(() =>
    loadHiddenSvtsForAccount(null)
  );
  const [showHiddenPopover, setShowHiddenPopover] = useState(false);
  const [showHiddenInList, setShowHiddenInList] = useState(false);

  // Buff Filter: Locked (Must Match ALL) + Optional Pool (Must Match >= K) (Default Closed!)
  const [showBuffFilter, setShowBuffFilter] = useState(false);
  const [showBuffTagsPref, setShowBuffTagsPref] = useState<boolean>(() => {
    try {
      return localStorage.getItem("fgo-show-buff-tags") === "1";
    } catch {
      return false;
    }
  });
  const toggleShowBuffTagsPref = () => {
    setShowBuffTagsPref((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("fgo-show-buff-tags", next ? "1" : "0");
      } catch {}
      return next;
    });
  };
  const [mashPaladinMode, setMashPaladinMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem("fgo-mash-paladin-mode") === "1";
    } catch {
      return false;
    }
  });
  const handleToggleMashPaladin = () => {
    setMashPaladinMode((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("fgo-mash-paladin-mode", next ? "1" : "0");
      } catch {}
      setTeamSlots((slots) =>
        slots.map((s) =>
          !s.isSupport && s.svtId === 800100
            ? { ...s, costOverride: next ? 16 : undefined }
            : s
        )
      );
      return next;
    });
  };
  const [lockedBuffCats, setLockedBuffCats] = useState<string[]>([]);
  const [optionalBuffCats, setOptionalBuffCats] = useState<string[]>([]);
  const [optionalBuffMin, setOptionalBuffMin] = useState(1);
  const [allowedSources, setAllowedSources] = useState<BuffSource[]>([
    "skill",
    "passive",
    "np",
  ]);
  const [allowedTargets, setAllowedTargets] = useState<BuffTarget[]>([
    "pt_all",
    "pt_one",
    "pt_other",
    "enemy_all",
    "enemy_one",
  ]);
  const [includeConditionalBuffs, setIncludeConditionalBuffs] = useState(true);
  const [excludeExternalFieldBuffs, setExcludeExternalFieldBuffs] =
    useState(false);

  useEffect(() => {
    try {
      const storageKey =
        servantMode === "codex"
          ? CODEX_SORT_STORAGE_KEY
          : BOND_SORT_STORAGE_KEY;
      localStorage.setItem(storageKey, JSON.stringify(bondSort));
    } catch {}
  }, [bondSort, servantMode]);

  const switchServantMode = (nextMode: ServantPageMode) => {
    if (nextMode === servantMode) return;
    // Save full current mode state (filters, sort, view, and exact scroll position)
    const curScroll = servantsListRef.current?.scrollTop ?? 0;
    servantModeSnapshotsRef.current[servantMode] = {
      scrollTop: curScroll,
      searchText,
      ownFilter,
      includeStorage,
      showActive,
      showCapped,
      showMax15,
      onlyJpDiff,
      lockedCeIds,
      optionalCeIds,
      optionalCeMin,
      noTraitCeOnly,
      ceCountOwnedOnly,
      selectedClasses,
      selectedRarities,
      selectedNpCards,
      selectedNpTypes,
      selectedNpLevels,
      minSelfCharge,
      chargeIncludeAppend2,
      chargeIncludeConditional,
      specialAtkMode,
      includeSkillSpecial,
      specialTargetMode,
      selectedSpecialKeys,
      lockedBuffCats,
      optionalBuffCats,
      optionalBuffMin,
      allowedSources,
      allowedTargets,
      includeConditionalBuffs,
      excludeExternalFieldBuffs,
      traitMode,
      includeTraits,
      excludeTraits,
      sort: bondSort,
      viewMode,
      showHiddenInList,
    };

    const target = servantModeSnapshotsRef.current[nextMode];
    setServantMode(nextMode);
    setSearchText(target.searchText);
    setOwnFilter(target.ownFilter);
    setIncludeStorage(target.includeStorage);
    setShowActive(target.showActive);
    setShowCapped(target.showCapped);
    setShowMax15(target.showMax15);
    setOnlyJpDiff(target.onlyJpDiff);
    setLockedCeIds(target.lockedCeIds);
    setOptionalCeIds(target.optionalCeIds);
    setOptionalCeMin(target.optionalCeMin);
    setNoTraitCeOnly(target.noTraitCeOnly);
    setCeCountOwnedOnly(target.ceCountOwnedOnly);
    setSelectedClasses(target.selectedClasses);
    setSelectedRarities(target.selectedRarities);
    setSelectedNpCards(target.selectedNpCards);
    setSelectedNpTypes(target.selectedNpTypes);
    setSelectedNpLevels(target.selectedNpLevels);
    setMinSelfCharge(target.minSelfCharge);
    setChargeIncludeAppend2(target.chargeIncludeAppend2);
    setChargeIncludeConditional(target.chargeIncludeConditional);
    setSpecialAtkMode(target.specialAtkMode);
    setIncludeSkillSpecial(target.includeSkillSpecial);
    setSpecialTargetMode(target.specialTargetMode);
    setSelectedSpecialKeys(target.selectedSpecialKeys);
    setLockedBuffCats(target.lockedBuffCats);
    setOptionalBuffCats(target.optionalBuffCats);
    setOptionalBuffMin(target.optionalBuffMin);
    setAllowedSources(target.allowedSources);
    setAllowedTargets(target.allowedTargets);
    setIncludeConditionalBuffs(target.includeConditionalBuffs);
    setExcludeExternalFieldBuffs(target.excludeExternalFieldBuffs);
    setTraitMode(target.traitMode);
    setIncludeTraits(target.includeTraits);
    setExcludeTraits(target.excludeTraits);
    setBondSort(target.sort);
    setViewMode(target.viewMode);
    setShowHiddenInList(target.showHiddenInList);
    scrollTopByPageRef.current.servants = target.scrollTop;

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (servantsListRef.current) {
          servantsListRef.current.scrollTop = target.scrollTop;
        }
      });
    });
  };

  useEffect(() => {
    if (accountHydratedRef.current) {
      try {
        localStorage.setItem(
          hiddenSvtsStorageKeyFor(activeAccountKeyRef.current),
          JSON.stringify(hiddenSvtIds)
        );
      } catch {}
    }
    if (hiddenSvtIds.length === 0) {
      setShowHiddenPopover(false);
      setShowHiddenInList(false);
    }
  }, [hiddenSvtIds]);

  const hiddenSvtIdSet = useMemo(
    () => new Set<number>(hiddenSvtIds),
    [hiddenSvtIds]
  );

  const handleToggleHideServant = (svtId: number) => {
    setHiddenSvtIds((prev) =>
      prev.includes(svtId)
        ? prev.filter((id) => id !== svtId)
        : [...prev, svtId]
    );
  };

  // Apply theme attribute to root & sync to localStorage for zero-flash startup
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    document.documentElement.style.backgroundColor =
      theme === "light" ? "#e9eff8" : "#070c18";
    try {
      localStorage.setItem("fgo-theme", theme);
    } catch {}
  }, [theme]);

  // Expose data-lightweight on <html> so CSS micro-motion utilities auto-disable when enabled
  useEffect(() => {
    const root = document.documentElement;
    if (!root.hasAttribute("data-lightweight")) {
      let enabled = false;
      try {
        enabled = localStorage.getItem("fgo-lightweight-motion") === "true";
      } catch {}
      root.setAttribute("data-lightweight", enabled ? "true" : "false");
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(SERVER_MODE_STORAGE_KEY, serverMode);
    } catch {}
  }, [serverMode]);

  // ESC key closes servant detail overlay
  useEffect(() => {
    if (detailOverlaySvtId === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDetailOverlaySvtId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [detailOverlaySvtId]);

  // Android full-screen back gesture / hardware back button handler (invoked from MainActivity.kt)
  const androidBackHandlerRef = useRef<() => "handled" | "exit">(() => "exit");
  androidBackHandlerRef.current = () => {
    if (proxySuccessPrompt) {
      setProxySuccessPrompt(null);
      return "handled";
    }
    if (importOpen) {
      setImportOpen(false);
      return "handled";
    }
    if (resourceModalOpen) {
      setResourceModalOpen(false);
      return "handled";
    }
    // Let inner overlays (e.g. Servant portrait lightbox, CE lightbox/detail, CC detail) consume back FIRST
    const evt = new CustomEvent("fgo-android-back", { cancelable: true });
    window.dispatchEvent(evt);
    if (evt.defaultPrevented) {
      return "handled";
    }
    if (detailOverlaySvtId !== null) {
      setDetailOverlaySvtId(null);
      return "handled";
    }
    if (showHiddenPopover) {
      setShowHiddenPopover(false);
      return "handled";
    }
    if (teamDrawerOpen) {
      setTeamDrawerOpen(false);
      return "handled";
    }
    if (activePage === "servants" && sidebarOpen && window.innerWidth < 768) {
      setSidebarOpen(false);
      return "handled";
    }
    if (activePage !== "servants") {
      switchPage("servants");
      return "handled";
    }
    return "exit";
  };

  useEffect(() => {
    (window as unknown as Record<string, unknown>).__fgoHandleAndroidBack = () =>
      androidBackHandlerRef.current();
    return () => {
      delete (window as unknown as Record<string, unknown>).__fgoHandleAndroidBack;
    };
  }, []);

  // Restore scroll position for Servants & Equips; always start at top for Stats & Gacha
  const switchPage = (nextPage: ActivePage) => {
    if (nextPage === activePage) return;
    // Save current page scroll before switching (only for long catalog pages: servants / equips)
    if (activePage === "servants" && servantsListRef.current) {
      scrollTopByPageRef.current.servants = servantsListRef.current.scrollTop;
    }
    setActivePage(nextPage);
    // Auto-collapse TeamDrawer when entering non-team pages (Stats / Gacha)
    if (nextPage === "stats" || nextPage === "gacha") {
      setTeamDrawerOpen(false);
    }
    requestAnimationFrame(() => {
      if (nextPage === "servants" && servantsListRef.current) {
        servantsListRef.current.scrollTop =
          scrollTopByPageRef.current.servants ?? 0;
      } else if (nextPage === "stats" && statsScrollRef.current) {
        statsScrollRef.current.scrollTop = 0;
      } else if (nextPage === "gacha" && gachaScrollRef.current) {
        gachaScrollRef.current.scrollTop = 0;
      }
    });
  };

  // Clamp K when optional pools shrink
  useEffect(() => {
    if (optionalCeIds.length > 0 && optionalCeMin > optionalCeIds.length) {
      setOptionalCeMin(optionalCeIds.length);
    } else if (optionalCeIds.length === 0 && optionalCeMin !== 1) {
      setOptionalCeMin(1);
    }
  }, [optionalCeIds.length, optionalCeMin]);

  useEffect(() => {
    if (
      optionalBuffCats.length > 0 &&
      optionalBuffMin > optionalBuffCats.length
    ) {
      setOptionalBuffMin(optionalBuffCats.length);
    } else if (optionalBuffCats.length === 0 && optionalBuffMin !== 1) {
      setOptionalBuffMin(1);
    }
  }, [optionalBuffCats.length, optionalBuffMin]);

  const applyActiveAccountState = (
    nextAcc: ParsedAccount | null,
    forceReloadScoped = false
  ) => {
    const nextKey = nextAcc?.accountKey || null;
    const keyChanged = nextKey !== activeAccountKeyRef.current;
    if (keyChanged || forceReloadScoped) {
      // Never allow a previous account's Grand cleanup undo to survive an account switch (R12)
      clearGrandCleanUndo();
    }
    setAccount(nextAcc);
    if (keyChanged || forceReloadScoped || !accountHydratedRef.current) {
      activeAccountKeyRef.current = nextKey;
      const draft = loadTeamDraftForAccount(nextKey);
      setTeamSlots(draft.slots);
      setTeamActivityBonus(draft.activityBonus);
      setSelectedEventId(draft.selectedEventId);
      setHiddenSvtIds(loadHiddenSvtsForAccount(nextKey));
      accountHydratedRef.current = true;
    }
  };

  // Invalidate Grand cleanup undo automatically if account, teamSlots, or quest changes afterwards (R12)
  useEffect(() => {
    if (!grandCleanUndo) return;
    const curAccKey = account?.accountKey ?? "";
    const curQuestKey = `${teamQuestId ?? "none"}:${teamQuestCategory}:${teamQuestLabel}`;
    if (
      grandCleanUndo.accountKey !== curAccKey ||
      grandCleanUndo.expectedSlotsRef !== teamSlots ||
      grandCleanUndo.expectedQuestKey !== curQuestKey
    ) {
      clearGrandCleanUndo();
    }
  }, [
    grandCleanUndo,
    account?.accountKey,
    teamSlots,
    teamQuestId,
    teamQuestCategory,
    teamQuestLabel,
    clearGrandCleanUndo,
  ]);

  const refreshAccountsAndTeams = async () => {
    const seq = ++refreshAccountsSeqRef.current;
    try {
      const [accList, teams] = await Promise.all([
        invoke<AccountSummary[]>("list_accounts"),
        invoke<CustomTeam[]>("list_custom_teams"),
      ]);
      if (seq !== refreshAccountsSeqRef.current) return;
      setAccounts(accList);
      setCustomTeams(teams);
    } catch (e) {
      console.error("refresh accounts/teams err:", e);
    }
  };

  const handleSwitchAccount = async (accountKey: string) => {
    const switched = await invoke<ParsedAccount>("switch_account", {
      accountKey,
    });
    applyActiveAccountState(switched, true);
    await refreshAccountsAndTeams();
    showSyncToast(
      `已切换账号：${switched.userInfo.name} (Lv.${switched.userInfo.lv})`,
      3000
    );
  };

  const handleRenameAccount = async (accountKey: string, alias: string) => {
    const updated = await invoke<AccountSummary[]>("rename_account", {
      accountKey,
      alias,
    });
    setAccounts(updated);
  };

  const handleDeleteAccount = async (accountKey: string) => {
    const nextAcc = await invoke<ParsedAccount | null>("delete_account", {
      accountKey,
    });
    try {
      localStorage.removeItem(draftStorageKeyFor(accountKey));
      localStorage.removeItem(hiddenSvtsStorageKeyFor(accountKey));
    } catch {}
    applyActiveAccountState(nextAcc, true);
    await refreshAccountsAndTeams();
    showSyncToast(
      nextAcc
        ? `已删除账号，已切换至 ${nextAcc.userInfo.name}`
        : "已删除账号数据",
      3000
    );
  };

  const loadInitial = async () => {
    const initSeq = ++refreshAccountsSeqRef.current;
    try {
      const [acc, accList, teams, favs, settings] = await Promise.all([
        invoke<ParsedAccount | null>("get_account"),
        invoke<AccountSummary[]>("list_accounts"),
        invoke<CustomTeam[]>("list_custom_teams"),
        invoke<number[]>("get_favorite_ces"),
        invoke<AppSettings>("get_settings"),
      ]);
      applyActiveAccountState(acc, true);
      if (initSeq === refreshAccountsSeqRef.current) {
        setAccounts(accList);
        setCustomTeams(teams);
      }
      setFavoriteCeIds(favs);
      if (settings.theme === "light" || settings.theme === "dark") {
        setTheme(settings.theme);
      }
      if (
        settings.lastQuestBond !== null &&
        settings.lastQuestBond !== undefined &&
        settings.lastQuestBond >= 0
      ) {
        setTeamBaseBond(settings.lastQuestBond);
        setPerRunBond(settings.lastQuestBond);
        latestQuestRef.current.bond = settings.lastQuestBond;
      }
      if (settings.lastQuestLabel) {
        setTeamQuestLabel(settings.lastQuestLabel);
        latestQuestRef.current.label = settings.lastQuestLabel;
      }
      if (settings.lastQuestId !== undefined) {
        setTeamQuestId(settings.lastQuestId ?? null);
        latestQuestRef.current.questId = settings.lastQuestId ?? null;
      }
      if (settings.lastQuestCategory) {
        setTeamQuestCategory(settings.lastQuestCategory);
        latestQuestRef.current.questCategory = settings.lastQuestCategory;
      }
    } catch (e) {
      console.error("init load err:", e);
    } finally {
      // Reveal main window only after initial theme & state have painted at pre-applied size (zero blank/size flash!)
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          invoke("show_main_window").catch(() => {});
        });
      });
    }
    fetchMaster(false);
  };

  const flushQuestSelectionNow = () => {
    if (questSaveTimerRef.current) {
      window.clearTimeout(questSaveTimerRef.current);
      questSaveTimerRef.current = null;
    }
    invoke("save_quest_selection", {
      bond: latestQuestRef.current.bond,
      label: latestQuestRef.current.label,
      questId: latestQuestRef.current.questId,
      questCategory: latestQuestRef.current.questCategory,
    }).catch((e) => console.error("save quest setting err:", e));
  };

  const persistQuestSelection = (
    bond: number,
    label: string,
    questId: number | null,
    questCategory: string,
    immediate = false
  ) => {
    latestQuestRef.current = { bond, label, questId, questCategory };
    if (questSaveTimerRef.current) {
      window.clearTimeout(questSaveTimerRef.current);
      questSaveTimerRef.current = null;
    }
    if (immediate) {
      flushQuestSelectionNow();
      return;
    }
    questSaveTimerRef.current = window.setTimeout(() => {
      questSaveTimerRef.current = null;
      invoke("save_quest_selection", {
        bond: latestQuestRef.current.bond,
        label: latestQuestRef.current.label,
        questId: latestQuestRef.current.questId,
        questCategory: latestQuestRef.current.questCategory,
      }).catch((e) => console.error("save quest setting err:", e));
    }, 120);
  };

  useEffect(() => {
    const onBeforeUnload = () => {
      if (questSaveTimerRef.current) {
        flushQuestSelectionNow();
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  const handleToggleTheme = async () => {
    const next: AppTheme = theme === "dark" ? "light" : "dark";
    setTheme(next);
    try {
      // Patch ONLY theme so concurrent quest/watch settings are never overwritten (R10)
      await invoke("patch_settings", { patch: { theme: next } });
    } catch (e) {
      console.error(e);
    }
  };

  const fetchMaster = async (
    forceRefresh: boolean
  ): Promise<MasterData | null> => {
    setMasterLoading(true);
    setMasterError(null);
    if (forceRefresh) clearServantDetailCache();
    try {
      const data = await invoke<MasterData>("get_master_data", {
        forceRefresh,
      });
      setMaster(data);
      if (data.hasJpData) setJpFetchError(null);
      return data;
    } catch (e) {
      setMasterError(String(e));
      return null;
    } finally {
      setMasterLoading(false);
    }
  };

  const handleSelectJpMode = async () => {
    if (masterLoading) return;
    setJpFetchError(null);
    if (master?.hasJpData) {
      setServerMode("jp");
      return;
    }
    setJpFetching(true);
    try {
      const data = await fetchMaster(true);
      if (data?.hasJpData) {
        setServerMode("jp");
      } else {
        setJpFetchError("日服数据拉取失败，请检查网络或代理设置后重试");
      }
    } finally {
      setJpFetching(false);
    }
  };

  const showSyncToast = (message: string, durationMs = 3500) => {
    setIncrementalToast(message);
    if (incrementalToastTimerRef.current) {
      window.clearTimeout(incrementalToastTimerRef.current);
    }
    incrementalToastTimerRef.current = window.setTimeout(() => {
      incrementalToastTimerRef.current = null;
      setIncrementalToast(null);
    }, durationMs);
  };

  const handleConfirmStopProxyAfterCapture = async () => {
    try {
      const st = await invoke<{ restoreWarnings?: string[] }>("stop_proxy");
      if (st?.restoreWarnings && st.restoreWarnings.length > 0) {
        setProxyRestoreWarning(st.restoreWarnings.join("；"));
      } else {
        setProxyRestoreWarning(null);
      }
    } catch (e) {
      setProxyRestoreWarning(String(e));
    }
    setProxySuccessPrompt(null);
    setImportOpen(false);
  };

  useEffect(() => {
    loadInitial();
    const unlistenAcc = listen<ParsedAccount>("account-updated", (ev) => {
      applyActiveAccountState(ev.payload);
      refreshAccountsAndTeams();
    });
    const unlistenCleared = listen<void>("account-cleared", () => {
      applyActiveAccountState(null, true);
      refreshAccountsAndTeams();
    });
    // Only live proxy captures trigger post-capture handling; snapshot rollbacks never do (R05)
    const unlistenProxyCap = listen<ParsedAccount>("proxy-captured", (ev) => {
      setProxyErrorBanner(null);
      let postMode: string | null = null;
      try {
        postMode = localStorage.getItem(PROXY_POST_CAPTURE_MODE_KEY);
      } catch {}
      if (postMode === "auto_stop") {
        handleConfirmStopProxyAfterCapture().then(() => {
          showSyncToast("抓包同步成功！已自动关闭代理并恢复直连", 4000);
        });
        return;
      }
      if (postMode === "keep_live") {
        setProxySuccessPrompt(null);
        showSyncToast(
          "抓包同步成功！已保持代理开启，后续刷本将自动实时同步",
          4500
        );
        return;
      }
      setProxySuccessPrompt(ev.payload);
    });
    // Live post-battle incremental sync: update account quietly with a subtle auto-dismissing toast
    const unlistenProxyInc = listen<ParsedAccount>(
      "proxy-incremental",
      (ev) => {
        applyActiveAccountState(ev.payload);
        refreshAccountsAndTeams();
        setProxyErrorBanner(null);
        showSyncToast("实时增量同步：羁绊与资源已更新", 3500);
      }
    );
    // Silent background multi-account sync: refresh top-bar account list metadata WITHOUT switching active account
    const unlistenProxyBgInc = listen<{
      accountKey: string;
      masterName: string;
      importedAt: string;
    }>("proxy-background-incremental", (ev) => {
      refreshAccountsAndTeams();
      setProxyErrorBanner(null);
      if (ev.payload?.masterName) {
        showSyncToast(
          `后台静默同步：御主 ${ev.payload.masterName} 已更新`,
          3200
        );
      }
    });
    // Live Track-2 gacha draw capture notification
    const unlistenGachaDraws = listen<{
      accountKey: string;
      masterName: string;
      gachaId: number;
      addedCount: number;
      isActive: boolean;
    }>("gacha-draws-recorded", (ev) => {
      setGachaLiveTick((t) => t + 1);
      if (ev.payload?.addedCount > 0) {
        showSyncToast(
          `抽卡分析已自动记录 ${ev.payload.addedCount} 抽（${ev.payload.masterName}）`,
          3500
        );
      }
    });
    // Upstream proxy network error: surface immediately in a dismissible warning toast
    const unlistenProxyErr = listen<string>("proxy-error", (ev) => {
      if (ev.payload) {
        setProxyErrorBanner(ev.payload);
      }
    });
    // Silent background GitHub update check (delayed 2.5s, max once per 24h, never blocks or pops errors)
    const updateTimer = window.setTimeout(() => {
      invoke<UpdateCheckResult | null>("check_app_update", { silent: true })
        .then((res) => {
          if (res) setAppUpdateInfo(res);
        })
        .catch(() => {});
    }, 2500);
    return () => {
      window.clearTimeout(updateTimer);
      if (incrementalToastTimerRef.current) {
        window.clearTimeout(incrementalToastTimerRef.current);
        incrementalToastTimerRef.current = null;
      }
      unlistenAcc.then((fn) => fn());
      unlistenCleared.then((fn) => fn());
      unlistenProxyCap.then((fn) => fn());
      unlistenProxyInc.then((fn) => fn());
      unlistenProxyBgInc.then((fn) => fn());
      unlistenGachaDraws.then((fn) => fn());
      unlistenProxyErr.then((fn) => fn());
    };
  }, []);

  const handleToggleFavoriteCe = async (id: number) => {
    const next = favoriteCeIds.includes(id)
      ? favoriteCeIds.filter((x) => x !== id)
      : [...favoriteCeIds, id];
    setFavoriteCeIds(next);
    try {
      await invoke("set_favorite_ces", { ids: next });
    } catch (e) {
      console.error(e);
    }
  };

  const hasJpData = Boolean(master?.hasJpData);
  const effectiveServerMode: ServerProgressMode = hasJpData ? serverMode : "cn";

  const effectiveServants = useMemo(
    () =>
      filterServantsForProgressMode(
        master?.servants ?? [],
        effectiveServerMode
      ),
    [master, effectiveServerMode]
  );

  const effectiveEquips = useMemo(
    () =>
      filterEquipsForProgressMode(master?.equips ?? [], effectiveServerMode),
    [master, effectiveServerMode]
  );

  const enrichedServants = useMemo(
    () => enrichServants(effectiveServants, account),
    [effectiveServants, account]
  );

  const servantMap = useMemo(() => {
    const m = new Map<number, EnrichedServant>();
    for (const s of enrichedServants) m.set(s.master.id, s);
    return m;
  }, [enrichedServants]);

  // Full JP-inclusive servant map (includes JP-only future servants) for Future Vision & detail fallback (R13)
  const jpServantMap = useMemo(() => {
    if (effectiveServerMode === "jp") return servantMap;
    const jpList = filterServantsForProgressMode(master?.servants ?? [], "jp");
    const m = new Map<number, EnrichedServant>();
    for (const s of enrichServants(jpList, account)) {
      m.set(s.master.id, s);
    }
    return m;
  }, [effectiveServerMode, servantMap, master, account]);

  const equipMap = useMemo(() => {
    const m = new Map<number, MasterEquip>();
    for (const c of effectiveEquips) m.set(c.id, c);
    return m;
  }, [effectiveEquips]);

  const selectedEventPreset = useMemo(() => {
    if (!selectedEventId || !master?.eventBonuses) return null;
    return (
      master.eventBonuses.find((e) => e.eventId === selectedEventId) ?? null
    );
  }, [selectedEventId, master]);

  const ceHoldingMap = useMemo(() => {
    const m = new Map<number, NonNullable<ParsedAccount["ceHoldings"]>[number]>();
    for (const h of account?.ceHoldings ?? []) m.set(h.ceId, h);
    return m;
  }, [account]);

  const teamBondEval = useMemo(
    () =>
      evaluateTeamBond(
        teamSlots,
        teamBaseBond,
        teamActivityBonus,
        servantMap,
        equipMap,
        selectedEventPreset,
        {
          ceHoldingMap,
          questContext: {
            questId: teamQuestId,
            questCategory: teamQuestCategory,
            eventQuestScope: teamEventQuestScope,
          },
        }
      ),
    [
      teamSlots,
      teamBaseBond,
      teamActivityBonus,
      servantMap,
      equipMap,
      selectedEventPreset,
      ceHoldingMap,
      teamQuestId,
      teamQuestCategory,
      teamEventQuestScope,
    ]
  );

  // Auto-sync sidebar "单次羁绊" to current team's average bond (fallback to selected quest base bond)
  // whenever the user has not manually overridden it; changing quest resets manual override.
  useEffect(() => {
    if (perRunBondManual) return;
    const autoBond =
      teamBondEval.avgOwnBondPoints > 0
        ? teamBondEval.avgOwnBondPoints
        : teamBaseBond;
    setPerRunBond(autoBond);
  }, [teamBondEval.avgOwnBondPoints, teamBaseBond, perRunBondManual]);

  const ownedCeIdSet = useMemo(
    () => new Set<number>(account?.ownedCeIds ?? []),
    [account]
  );

  const clearedQuestIdSet = useMemo(
    () => new Set<number>(account?.clearedQuestIds ?? []),
    [account]
  );

  const formatTraitLabel = (t: string): string => {
    if (t.startsWith("svt:")) {
      const sid = Number(t.slice(4));
      return servantMap.get(sid)?.master.name ?? t;
    }
    return master?.traitNames[t] || t;
  };

  const traitBondCes = useMemo(() => {
    return effectiveEquips.filter(
      (c) =>
        c.isBondCe &&
        !c.isEventLimited &&
        c.bonusType === "trait" &&
        c.bonusValue >= 0.19
    );
  }, [effectiveEquips]);

  const lockedCes: MasterEquip[] = useMemo(() => {
    if (lockedCeIds.length === 0) return [];
    const s = new Set(lockedCeIds);
    return effectiveEquips.filter((c) => s.has(c.id));
  }, [lockedCeIds, effectiveEquips]);

  const optionalCes: MasterEquip[] = useMemo(() => {
    if (optionalCeIds.length === 0) return [];
    const s = new Set(optionalCeIds);
    return effectiveEquips.filter((c) => s.has(c.id));
  }, [optionalCeIds, effectiveEquips]);

  const toggleCeOptional = (id: number) => {
    setNoTraitCeOnly(false);
    if (lockedCeIds.includes(id)) {
      setLockedCeIds(lockedCeIds.filter((x) => x !== id));
      return;
    }
    if (optionalCeIds.includes(id)) {
      setOptionalCeIds(optionalCeIds.filter((x) => x !== id));
    } else {
      setOptionalCeIds([...optionalCeIds, id]);
    }
  };

  const toggleCeLocked = (id: number) => {
    setNoTraitCeOnly(false);
    if (lockedCeIds.includes(id)) {
      setLockedCeIds(lockedCeIds.filter((x) => x !== id));
    } else {
      setOptionalCeIds(optionalCeIds.filter((x) => x !== id));
      setLockedCeIds([...lockedCeIds, id]);
    }
  };

  const toggleNoTraitCeOnly = () => {
    setNoTraitCeOnly((prev) => {
      const next = !prev;
      if (next) {
        setLockedCeIds([]);
        setOptionalCeIds([]);
        setOptionalCeMin(1);
      }
      return next;
    });
  };

  const toggleBuffOptional = (cat: string) => {
    if (lockedBuffCats.includes(cat)) {
      setLockedBuffCats(lockedBuffCats.filter((x) => x !== cat));
      return;
    }
    if (optionalBuffCats.includes(cat)) {
      setOptionalBuffCats(optionalBuffCats.filter((x) => x !== cat));
    } else {
      setOptionalBuffCats([...optionalBuffCats, cat]);
    }
  };

  const toggleBuffLocked = (cat: string) => {
    if (lockedBuffCats.includes(cat)) {
      setLockedBuffCats(lockedBuffCats.filter((x) => x !== cat));
    } else {
      setOptionalBuffCats(optionalBuffCats.filter((x) => x !== cat));
      setLockedBuffCats([...lockedBuffCats, cat]);
    }
  };

  const allTraitOptions = useMemo(() => {
    if (!master) return [];
    const counts = new Map<string, number>();
    for (const s of effectiveServants) {
      for (const t of s.traits) {
        if (
          t.startsWith("svt:") ||
          t.startsWith("class") ||
          t.endsWith("StarServant")
        ) {
          continue;
        }
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .map(([key, count]) => ({
        key,
        label: master.traitNames[key] || key,
        count,
      }))
      .sort((a, b) => b.count - a.count);
  }, [master, effectiveServants]);

  const allSpecialTargetOptions: SpecialTargetOption[] = useMemo(() => {
    const map = new Map<string, { label: string; svts: Set<number> }>();
    for (const s of effectiveServants) {
      const addTarget = (key: string, label: string) => {
        let entry = map.get(key);
        if (!entry) {
          entry = { label, svts: new Set() };
          map.set(key, entry);
        }
        entry.svts.add(s.id);
      };
      for (const f of s.npForms ?? []) {
        for (const sp of f.specialTargets ?? []) {
          addTarget(sp.key, sp.label);
        }
      }
      if (includeSkillSpecial) {
        for (const sp of s.skillSpecialTargets ?? []) {
          addTarget(sp.key, sp.label);
        }
      }
    }
    return [...map.entries()]
      .map(([key, v]) => ({ key, label: v.label, count: v.svts.size }))
      .sort((a, b) => b.count - a.count);
  }, [effectiveServants, includeSkillSpecial]);

  const ownedServantCount = useMemo(
    () => countOwnedUniqueServants(account),
    [account]
  );

  // Clear JP-only filter when leaving JP mode
  useEffect(() => {
    if (effectiveServerMode !== "jp") {
      if (onlyJpDiff) setOnlyJpDiff(false);
      servantModeSnapshotsRef.current.bond.onlyJpDiff = false;
      servantModeSnapshotsRef.current.codex.onlyJpDiff = false;
    }
  }, [effectiveServerMode, onlyJpDiff]);

  const jpDiffCount = useMemo(() => {
    if (effectiveServerMode !== "jp") return 0;
    return enrichedServants.filter(
      (s) =>
        s.master.serverStatus === "jp_only" || Boolean(s.master.hasJpUpgrade)
    ).length;
  }, [enrichedServants, effectiveServerMode]);

  const handleToggleOnlyJpDiff = () => {
    setOnlyJpDiff((prev) => {
      const next = !prev;
      if (next && ownFilter === "owned") {
        setOwnFilter("all");
      }
      return next;
    });
  };

  const bondStats = useMemo(() => {
    let active = 0;
    let capped = 0;
    let max15 = 0;
    for (const s of enrichedServants) {
      if (!showHiddenInList && hiddenSvtIdSet.has(s.master.id)) continue;
      if (account) {
        if (ownFilter === "owned" && !s.owned) continue;
        if (ownFilter === "unowned" && s.owned) continue;
      }
      if (ownFilter !== "unowned" && !includeStorage && s.inStorageOnly) continue;
      if (s.bondCategory === "active") active++;
      else if (s.bondCategory === "capped") capped++;
      else max15++;
    }
    return { active, capped, max15 };
  }, [
    enrichedServants,
    ownFilter,
    account,
    includeStorage,
    showHiddenInList,
    hiddenSvtIdSet,
  ]);

  // Map own in-team servants to their exact slot bond points so auto overflow checks never contradict TeamDrawer
  const inTeamBondBySvtId = useMemo(() => {
    const m = new Map<number, number>();
    for (const sl of teamBondEval.slots) {
      if (!sl.isSupport && !sl.unknownServant && sl.svtId && sl.bondPoints > 0) {
        m.set(sl.svtId, sl.bondPoints);
      }
    }
    return m;
  }, [teamBondEval.slots]);

  const { filteredResults, traitCeCounts, noTraitCeCount } = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const sourceSet = new Set<BuffSource>(allowedSources);
    const targetSet = new Set<BuffTarget>(allowedTargets);
    const allSelectedBuffSet = new Set([...lockedBuffCats, ...optionalBuffCats]);
    const selectedCeIdSet = new Set<number>([...lockedCeIds, ...optionalCeIds]);

    const traitCeWithHints = traitBondCes.map((ce) => ({
      ce,
      traitHint: ce.triggerTraitGroups
        .map((g) => g.map(formatTraitLabel).join("且"))
        .join(" / "),
    }));
    const ceCountMap: Record<number, number> = {};
    for (const { ce } of traitCeWithHints) ceCountMap[ce.id] = 0;
    let noCeCount = 0;

    const eventPersonalBonusMap = new Map<number, number>();
    if (selectedEventPreset) {
      for (const b of selectedEventPreset.bonuses) {
        if (!b.isPartyAura && b.bonus > 0) {
          eventPersonalBonusMap.set(
            b.svtId,
            (eventPersonalBonusMap.get(b.svtId) ?? 0) + b.bonus
          );
        }
      }
    }

    const out: {
      servant: EnrichedServant;
      matchedBuffs: EnrichedServant["master"]["buffTags"];
      matched20Ces: Matched20CeItem[];
      active20Count: number;
      total20Count: number;
      selectedCeHitCount: number;
      effectivePerRunBond: number;
      perRunBondFront?: number;
      perRunBondBack?: number;
      matchedTeamTraitCeNames?: string[];
      bondSource: PerRunBondSource;
    }[] = [];

    for (const s of enrichedServants) {
      if (!showHiddenInList && hiddenSvtIdSet.has(s.master.id)) continue;
      if (effectiveServerMode === "jp" && onlyJpDiff) {
        if (s.master.serverStatus !== "jp_only" && !s.master.hasJpUpgrade) {
          continue;
        }
      }
      if (account) {
        if (ownFilter === "owned" && !s.owned) continue;
        if (ownFilter === "unowned" && s.owned) continue;
      }
      if (ownFilter !== "unowned") {
        if (!includeStorage && s.inStorageOnly) continue;
        if (s.bondCategory === "active" && !showActive) continue;
        if (s.bondCategory === "capped" && !showCapped) continue;
        if (s.bondCategory === "max15" && !showMax15) continue;
      }

      if (q && !matchesServantSearch(s.master, q)) continue;

      if (
        selectedClasses.length > 0 &&
        !selectedClasses.includes(getClassFilterKey(s.master.className))
      ) {
        continue;
      }
      if (
        selectedRarities.length > 0 &&
        !(
          selectedRarities.includes(s.master.rarity) ||
          (s.master.id === 800100 && selectedRarities.includes(5))
        )
      ) {
        continue;
      }

      // Unified per-NP-form evaluation for card + target type + special attack (prevents cross-form mismatches)
      if (
        !matchesNpFilters(s.master, {
          selectedCards: selectedNpCards,
          selectedTypes: selectedNpTypes,
          specialAtkMode,
          selectedSpecialKeys,
          specialTargetMode,
          includeSkillSpecial,
        })
      ) {
        continue;
      }

      // NP Level filter
      if (selectedNpLevels.length > 0 && account) {
        const lv = s.bestOwned?.npLv ?? 0;
        if (!selectedNpLevels.includes(lv)) continue;
      }

      // Self NP Charge filter (normal vs optional stage/branch conditional charge)
      if (minSelfCharge > 0) {
        const baseCharge = s.master.selfNpCharge ?? 0;
        const condCharge = chargeIncludeConditional
          ? Math.max(baseCharge, s.master.conditionalSelfNpCharge ?? 0)
          : baseCharge;
        const effCharge = condCharge + (chargeIncludeAppend2 ? 20 : 0);
        if (effCharge < minSelfCharge) continue;
      }

      // Pre-CE trait constraints (include/exclude traits evaluated before 20% CE faceted counts)
      if (includeTraits.length > 0 || excludeTraits.length > 0) {
        const preTraitEval = evaluateServantStageConstraints(
          s.master,
          [],
          [],
          1,
          includeTraits,
          traitMode,
          excludeTraits
        );
        if (!preTraitEval.matched) continue;
      }

      // Buff Filter (applied before 20% CE faceted counts so counts reflect all active non-CE filters)
      const eligibleBuffs = s.master.buffTags.filter(
        (b) =>
          sourceSet.has(b.source) &&
          targetSet.has(b.target) &&
          (includeConditionalBuffs || !b.conditionText) &&
          (!excludeExternalFieldBuffs ||
            !(
              b.conditionText?.includes("需") &&
              b.conditionText?.includes("场地")
            ))
      );
      if (lockedBuffCats.length > 0 || optionalBuffCats.length > 0) {
        const hasCats = new Set(eligibleBuffs.map((b) => b.category));
        if (lockedBuffCats.some((cat) => !hasCats.has(cat))) continue;
        if (optionalBuffCats.length > 0) {
          const optHits = optionalBuffCats.filter((cat) => hasCats.has(cat)).length;
          const needK = Math.min(optionalBuffMin, optionalBuffCats.length);
          if (optHits < needK) continue;
        }
      }

      // Compute ALL matching 20% trait bond CEs for this servant
      const matched20Ces: Matched20CeItem[] = [];
      for (const { ce, traitHint } of traitCeWithHints) {
        const matchRes = evaluateServantTraitMatch(
          s.master,
          ce.triggerTraitGroups
        );
        if (matchRes.matched) {
          matched20Ces.push({
            equip: ce,
            owned: ownedCeIdSet.has(ce.id),
            isSelectedInFilter: selectedCeIdSet.has(ce.id),
            traitHint,
            isConditionalStage: matchRes.isConditionalStage,
            stageHint: matchRes.stageHint,
          });
        }
      }

      // Apply 20% Trait CE filter (exclusive "no 20% trait" OR locked/optional stage constraints)
      let selectedCeHitCount = 0;
      if (noTraitCeOnly) {
        if (matched20Ces.length > 0) continue;
      } else if (lockedCes.length > 0 || optionalCes.length > 0) {
        const stageEval = evaluateServantStageConstraints(
          s.master,
          lockedCes,
          optionalCes,
          optionalCeMin,
          includeTraits,
          traitMode,
          excludeTraits
        );
        if (!stageEval.matched) continue;
        selectedCeHitCount = stageEval.selectedCeHitCount;
      }

      // Real-time live counts strictly enforcing single-form coexistence across ALL active filters
      // (locked CEs, optional K/N CEs, AND custom include/exclude traits — R14).
      if (matched20Ces.length === 0) {
        noCeCount += 1;
      } else {
        const compatibleIds = getCoexistingTraitCeIdsForServant(
          s.master,
          matched20Ces.map((m) => m.equip),
          lockedCes,
          optionalCes,
          optionalCeMin,
          includeTraits,
          traitMode,
          excludeTraits
        );
        for (const cid of compatibleIds) {
          ceCountMap[cid] = (ceCountMap[cid] ?? 0) + 1;
        }
      }

      // Determine exact effective per-run bond for this servant:
      // manual override > in-team exact slot > live team CE/aura front & back estimate > quest base
      let effectivePerRunBond = perRunBond;
      let perRunBondFront: number | undefined;
      let perRunBondBack: number | undefined;
      let matchedTeamTraitCeNames: string[] | undefined;
      let bondSource: PerRunBondSource = "quest_base";
      const svtEventPersonal = eventPersonalBonusMap.get(s.master.id) ?? 0;

      if (perRunBondManual) {
        effectivePerRunBond = perRunBond;
        bondSource = "manual";
      } else if (inTeamBondBySvtId.has(s.master.id)) {
        effectivePerRunBond = inTeamBondBySvtId.get(s.master.id)!;
        bondSource = "team_slot";
      } else if (
        teamBaseBond > 0 &&
        (teamBondEval.partyEnv.hasActiveTeamBonuses ||
          teamActivityBonus > 0 ||
          svtEventPersonal > 0)
      ) {
        const est = estimateCandidateServantBond(
          s.master,
          teamBondEval.partyEnv,
          teamBaseBond,
          teamActivityBonus,
          svtEventPersonal
        );
        perRunBondFront = est.frontBond;
        perRunBondBack = est.backBond;
        matchedTeamTraitCeNames = est.matchedTraitCeNames;
        effectivePerRunBond = est.backBond;
        bondSource = teamBondEval.partyEnv.hasActiveTeamBonuses
          ? "team_ce"
          : "event_bonus";
      }

      matched20Ces.sort(
        (a, b) =>
          (b.isSelectedInFilter ? 1 : 0) - (a.isSelectedInFilter ? 1 : 0) ||
          (b.owned ? 1 : 0) - (a.owned ? 1 : 0)
      );

      const candidate20Pool =
        ceCountOwnedOnly && account
          ? matched20Ces.filter((x) => x.owned).map((x) => x.equip)
          : matched20Ces.map((x) => x.equip);
      // Max simultaneously triggerable on ONE single real stage (R12)
      const active20Count = computeMaxSingleStageCeCount(
        s.master,
        candidate20Pool
      );
      const total20Count = candidate20Pool.length;

      const displayBuffs =
        allSelectedBuffSet.size > 0
          ? eligibleBuffs.filter((b) => allSelectedBuffSet.has(b.category))
          : eligibleBuffs;

      out.push({
        servant: s,
        matchedBuffs: displayBuffs,
        matched20Ces,
        active20Count,
        total20Count,
        selectedCeHitCount,
        effectivePerRunBond,
        perRunBondFront,
        perRunBondBack,
        matchedTeamTraitCeNames,
        bondSource,
      });
    }

    out.sort((a, b) => {
      const sa = a.servant;
      const sb = b.servant;
      const sign = bondSort.dir === "asc" ? 1 : -1;

      // Ownership-dependent stats always place unowned servants last
      if (
        bondSort.key === "lv" ||
        bondSort.key === "np_lv" ||
        bondSort.key === "rank"
      ) {
        if (!sa.owned && !sb.owned) {
          return sa.master.collectionNo - sb.master.collectionNo;
        }
        if (!sa.owned) return 1;
        if (!sb.owned) return -1;
      }

      switch (bondSort.key) {
        case "ce_hits": {
          const primary =
            ceCountOwnedOnly && account
              ? a.active20Count - b.active20Count ||
                a.selectedCeHitCount - b.selectedCeHitCount
              : a.selectedCeHitCount - b.selectedCeHitCount ||
                a.active20Count - b.active20Count;
          if (primary !== 0) return primary * sign;
          return sa.needCurrentCap - sb.needCurrentCap;
        }
        case "lv": {
          const primary = (sa.bestOwned?.lv ?? 0) - (sb.bestOwned?.lv ?? 0);
          if (primary !== 0) return primary * sign;
          return (
            (sb.master.rarity - sa.master.rarity) ||
            sa.master.collectionNo - sb.master.collectionNo
          );
        }
        case "np_lv": {
          const primary =
            (sa.bestOwned?.npLv ?? 0) - (sb.bestOwned?.npLv ?? 0);
          if (primary !== 0) return primary * sign;
          return (
            (sb.master.atkMax ?? 0) - (sa.master.atkMax ?? 0) ||
            sa.master.collectionNo - sb.master.collectionNo
          );
        }
        case "rarity": {
          const primary = sa.master.rarity - sb.master.rarity;
          if (primary !== 0) return primary * sign;
          return sa.master.collectionNo - sb.master.collectionNo;
        }
        case "atk": {
          const primary = (sa.master.atkMax ?? 0) - (sb.master.atkMax ?? 0);
          if (primary !== 0) return primary * sign;
          return (sb.bestOwned?.npLv ?? 0) - (sa.bestOwned?.npLv ?? 0);
        }
        case "hp": {
          const primary = (sa.master.hpMax ?? 0) - (sb.master.hpMax ?? 0);
          if (primary !== 0) return primary * sign;
          return sa.master.collectionNo - sb.master.collectionNo;
        }
        case "cap": {
          if (bondSort.dir === "asc") {
            const ga =
              sa.bondCategory === "active"
                ? 0
                : sa.bondCategory === "capped"
                ? 1
                : 2;
            const gb =
              sb.bondCategory === "active"
                ? 0
                : sb.bondCategory === "capped"
                ? 1
                : 2;
            if (ga !== gb) return ga - gb;
          }
          const primary = sa.needCurrentCap - sb.needCurrentCap;
          if (primary !== 0) return primary * sign;
          return sa.master.collectionNo - sb.master.collectionNo;
        }
        case "next": {
          if (bondSort.dir === "asc") {
            const ga = sa.bondCategory === "active" ? 0 : 1;
            const gb = sb.bondCategory === "active" ? 0 : 1;
            if (ga !== gb) return ga - gb;
          }
          const primary = sa.needNextLv - sb.needNextLv;
          if (primary !== 0) return primary * sign;
          return sa.master.collectionNo - sb.master.collectionNo;
        }
        case "cost": {
          const primary = sa.master.cost - sb.master.cost;
          if (primary !== 0) return primary * sign;
          return sa.needCurrentCap - sb.needCurrentCap;
        }
        case "rank": {
          const primary =
            sa.bondRank - sb.bondRank || sa.bondPoints - sb.bondPoints;
          if (primary !== 0) return primary * sign;
          return sa.master.collectionNo - sb.master.collectionNo;
        }
        case "class_order": {
          const idxA =
            OFFICIAL_CLASS_ORDER_INDEX[getClassFilterKey(sa.master.className)] ??
            99;
          const idxB =
            OFFICIAL_CLASS_ORDER_INDEX[getClassFilterKey(sb.master.className)] ??
            99;
          const primary = idxA - idxB;
          if (primary !== 0) return primary * sign;
          return (
            (sb.master.rarity - sa.master.rarity) ||
            sa.master.collectionNo - sb.master.collectionNo
          );
        }
        case "no":
        default:
          return (sa.master.collectionNo - sb.master.collectionNo) * sign;
      }
    });

    return {
      filteredResults: out,
      traitCeCounts: ceCountMap,
      noTraitCeCount: noCeCount,
    };
  }, [
    enrichedServants,
    showHiddenInList,
    hiddenSvtIdSet,
    effectiveServerMode,
    onlyJpDiff,
    ownFilter,
    account,
    includeStorage,
    showActive,
    showCapped,
    showMax15,
    searchText,
    selectedClasses,
    selectedRarities,
    selectedNpCards,
    selectedNpTypes,
    selectedNpLevels,
    minSelfCharge,
    chargeIncludeAppend2,
    chargeIncludeConditional,
    specialAtkMode,
    includeSkillSpecial,
    specialTargetMode,
    selectedSpecialKeys,
    lockedCes,
    optionalCes,
    optionalCeMin,
    lockedCeIds,
    optionalCeIds,
    noTraitCeOnly,
    traitBondCes,
    ownedCeIdSet,
    ceCountOwnedOnly,
    includeTraits,
    excludeTraits,
    traitMode,
    perRunBond,
    perRunBondManual,
    inTeamBondBySvtId,
    teamBondEval.partyEnv,
    teamBaseBond,
    teamActivityBonus,
    selectedEventPreset,
    allowedSources,
    allowedTargets,
    includeConditionalBuffs,
    excludeExternalFieldBuffs,
    lockedBuffCats,
    optionalBuffCats,
    optionalBuffMin,
    bondSort,
  ]);

  // Own-slot servants & their 1-based slot numbers (support slot allows duplicates with own slots for double-support combos)
  const teamSlotNumberBySvtId = useMemo(() => {
    const m = new Map<number, number>();
    teamSlots.forEach((s, idx) => {
      if (!s.isSupport && s.svtId !== null && !m.has(s.svtId)) {
        m.set(s.svtId, idx + 1);
      }
    });
    return m;
  }, [teamSlots]);

  const teamSvtIds = useMemo(
    () => new Set(teamSlotNumberBySvtId.keys()),
    [teamSlotNumberBySvtId]
  );

  const teamFilledCount = useMemo(
    () => teamSlots.filter((s) => s.svtId !== null).length,
    [teamSlots]
  );

  const handleAddToTeam = (svtId: number) => {
    setTeamDrawerOpen(true);
    setTeamSlots((prev) =>
      toggleServantInTeamSlots(prev, svtId, mashPaladinMode)
    );
  };

  const handleSaveCustomTeam = async (name: string, note: string) => {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const sortableTime = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(
      now.getDate()
    )} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(
      now.getSeconds()
    )}`;
    const team: CustomTeam = {
      id: `team_${Date.now()}`,
      name,
      note,
      baseBond: teamBaseBond,
      activityBonus: teamActivityBonus,
      questLabel: teamQuestLabel,
      questId: teamQuestId,
      questCategory: teamQuestCategory,
      eventQuestScope: teamEventQuestScope,
      selectedEventId,
      slots: teamSlots,
      updatedAt: sortableTime,
    };
    await invoke("save_custom_team", { team });
    const list = await invoke<CustomTeam[]>("list_custom_teams");
    setCustomTeams(list);
  };

  const handleDeleteCustomTeam = async (id: string) => {
    await invoke("delete_custom_team", { id });
    const list = await invoke<CustomTeam[]>("list_custom_teams");
    setCustomTeams(list);
  };

  const handleLoadCustomTeam = (t: CustomTeam) => {
    setTeamSlots(hydrateCustomTeamSlots(t.slots));
    const qId = t.questId ?? null;
    const qCat = t.questCategory ?? "";
    setTeamBaseBond(t.baseBond);
    setTeamActivityBonus(t.activityBonus);
    setTeamQuestLabel(t.questLabel ?? "");
    setTeamQuestId(qId);
    setTeamQuestCategory(qCat);
    setTeamEventQuestScope(
      t.eventQuestScope === "event_main_or_raid"
        ? "event_main_or_raid"
        : "event_free"
    );
    setPerRunBondManual(false);
    persistQuestSelection(t.baseBond, t.questLabel ?? "", qId, qCat, true);
    // When master data is not ready yet, preserve raw selectedEventId so it resolves once master arrives
    const validEventId = !t.selectedEventId
      ? null
      : !master
      ? t.selectedEventId
      : master.eventBonuses?.some((e) => e.eventId === t.selectedEventId)
      ? t.selectedEventId
      : null;
    setSelectedEventId(validEventId);
  };

  const handleCopyInGameDeck = (deck: InGameDeck) => {
    const mapped: CustomTeamSlot[] = Array.from({ length: 6 }, (_, i) => {
      const src = deck.slots[i];
      // Preserve raw ceSvtId when master data hasn't loaded yet; validate when ready
      const ceId = !src?.ceSvtId
        ? null
        : !master || master.equips.some((c) => c.id === src.ceSvtId)
        ? src.ceSvtId
        : null;
      return {
        position: i,
        svtId: normalizeServantId(src?.svtId ?? null),
        ceId,
        ceMlb: src?.ceIsMlb ?? undefined,
        secondCeId: null,
        secondCeMlb: undefined,
        isGrand: false,
        grandBondCeMode: "none",
        isSupport: src?.isSupport ?? false,
        personalBonus: 0,
        auraBonus: 0,
      };
    });
    setTeamSlots(mapped);
  };

  const handleResetAllFilters = () => {
    setSearchText("");
    setOnlyJpDiff(false);
    setLockedCeIds([]);
    setOptionalCeIds([]);
    setOptionalCeMin(1);
    setNoTraitCeOnly(false);
    setSelectedClasses([]);
    setSelectedRarities([]);
    setSelectedNpCards([]);
    setSelectedNpTypes([]);
    setSelectedNpLevels([]);
    setMinSelfCharge(0);
    setSpecialAtkMode("all");
    setSelectedSpecialKeys([]);
    setLockedBuffCats([]);
    setOptionalBuffCats([]);
    setOptionalBuffMin(1);
    setIncludeTraits([]);
    setExcludeTraits([]);
    autoGrandClassesRef.current = null;
  };

  const totalActiveFilters =
    (searchText.trim() ? 1 : 0) +
    (onlyJpDiff ? 1 : 0) +
    lockedCes.length +
    optionalCes.length +
    (noTraitCeOnly ? 1 : 0) +
    selectedClasses.length +
    selectedRarities.length +
    selectedNpCards.length +
    selectedNpTypes.length +
    selectedNpLevels.length +
    (minSelfCharge > 0 ? 1 : 0) +
    (specialAtkMode !== "all" ? 1 : 0) +
    selectedSpecialKeys.length +
    lockedBuffCats.length +
    optionalBuffCats.length +
    includeTraits.length +
    excludeTraits.length;

  const handleFilterByTraitFromDetail = (traitKey: string) => {
    setDetailOverlaySvtId(null);
    if (!includeTraits.includes(traitKey)) {
      setIncludeTraits([...includeTraits, traitKey]);
    }
    setOpenTraitSection(true);
    setSidebarOpen(true);
    switchPage("servants");
  };

  const handleFilterBySpecialTargetFromDetail = (targetKey: string) => {
    setDetailOverlaySvtId(null);
    if (specialAtkMode === "none") {
      setSpecialAtkMode("all");
    }
    if (!selectedSpecialKeys.includes(targetKey)) {
      setSelectedSpecialKeys([...selectedSpecialKeys, targetKey]);
    }
    setOpenSpecialSection(true);
    setSidebarOpen(true);
    switchPage("servants");
  };

  // Clear stale overlay ID when switching from JP -> CN hides a jp_only servant
  useEffect(() => {
    if (
      detailOverlaySvtId !== null &&
      master !== null &&
      !servantMap.has(detailOverlaySvtId) &&
      !jpServantMap.has(detailOverlaySvtId)
    ) {
      setDetailOverlaySvtId(null);
    }
  }, [detailOverlaySvtId, master, servantMap, jpServantMap]);

  const overlayServant = detailOverlaySvtId
    ? servantMap.get(detailOverlaySvtId) ?? jpServantMap.get(detailOverlaySvtId) ?? null
    : null;

  const showBuffTagsOnCards =
    showBuffTagsPref ||
    lockedBuffCats.length > 0 ||
    optionalBuffCats.length > 0;

  // Compact active filter summary chips for the right main toolbar
  const activeChips: { id: string; label: string; onRemove: () => void }[] = [];
  for (const c of selectedNpCards) {
    activeChips.push({
      id: `npc-${c}`,
      label: NP_CARD_LABELS[c],
      onRemove: () =>
        setSelectedNpCards(selectedNpCards.filter((x) => x !== c)),
    });
  }
  for (const t of selectedNpTypes) {
    activeChips.push({
      id: `npt-${t}`,
      label: `${NP_TARGET_LABELS[t]}宝具`,
      onRemove: () =>
        setSelectedNpTypes(selectedNpTypes.filter((x) => x !== t)),
    });
  }
  if (selectedNpLevels.length > 0) {
    activeChips.push({
      id: "nplv",
      label: `宝${selectedNpLevels.join("/")}`,
      onRemove: () => setSelectedNpLevels([]),
    });
  }
  if (minSelfCharge > 0) {
    activeChips.push({
      id: "npchg",
      label: `自充≥${minSelfCharge}%${chargeIncludeAppend2 ? "(含A2)" : ""}`,
      onRemove: () => setMinSelfCharge(0),
    });
  }
  if (specialAtkMode !== "all") {
    activeChips.push({
      id: "spmode",
      label: specialAtkMode === "has" ? "有特攻" : "无特攻",
      onRemove: () => setSpecialAtkMode("all"),
    });
  }
  for (const sk of selectedSpecialKeys) {
    const lbl =
      allSpecialTargetOptions.find((o) => o.key === sk)?.label ?? sk;
    activeChips.push({
      id: `spk-${sk}`,
      label: `特攻:${lbl}`,
      onRemove: () =>
        setSelectedSpecialKeys(selectedSpecialKeys.filter((x) => x !== sk)),
    });
  }
  for (const cls of selectedClasses) {
    activeChips.push({
      id: `cls-${cls}`,
      label: cls === "beast" ? "兽 / 反兽" : CLASS_CN_FULL_MAP[cls] ?? cls,
      onRemove: () =>
        setSelectedClasses(selectedClasses.filter((x) => x !== cls)),
    });
  }
  if (noTraitCeOnly) {
    activeChips.push({
      id: "ce20-none",
      label: "无20%特性礼装",
      onRemove: () => setNoTraitCeOnly(false),
    });
  } else if (lockedCes.length + optionalCes.length > 0) {
    activeChips.push({
      id: "ce20",
      label: `20%礼装(${lockedCes.length + optionalCes.length})`,
      onRemove: () => {
        setLockedCeIds([]);
        setOptionalCeIds([]);
        setOptionalCeMin(1);
      },
    });
  }

  const restoreAutoGrandClassesIfActive = () => {
    if (!autoGrandClassesRef.current) return;
    const prevAuto = autoGrandClassesRef.current;
    const matchesPrevAuto =
      selectedClasses.length === prevAuto.length &&
      prevAuto.every((c) => selectedClasses.includes(c));
    if (matchesPrevAuto) {
      setSelectedClasses([]);
    }
    autoGrandClassesRef.current = null;
  };

  const teamDrawerNode = (embedded: boolean) => (
    <TeamDrawer
      accountKey={account?.accountKey ?? ""}
      isOpen={teamDrawerOpen}
      onClose={() => setTeamDrawerOpen(false)}
      slots={teamSlots}
      onChangeSlots={(next) => {
        setTeamSlots(next);
        setPerRunBondManual(false);
      }}
      baseBond={teamBaseBond}
      onChangeBaseBond={(v) => {
        setTeamBaseBond(v);
        setTeamQuestLabel("");
        setTeamQuestId(null);
        setTeamQuestCategory("");
        setPerRunBondManual(false);
        persistQuestSelection(v, "", null, "", false);
        restoreAutoGrandClassesIfActive();
      }}
      onFlushBaseBond={flushQuestSelectionNow}
      selectedQuestLabel={teamQuestLabel}
      selectedQuestId={teamQuestId}
      selectedQuestCategory={teamQuestCategory}
      eventQuestScope={teamEventQuestScope}
      onClearQuest={() => {
        setTeamQuestLabel("");
        setTeamQuestId(null);
        setTeamQuestCategory("");
        setPerRunBondManual(false);
        persistQuestSelection(teamBaseBond, "", null, "", true);
        restoreAutoGrandClassesIfActive();
      }}
      onSelectQuest={(bond, label, questId, questCategory) => {
        const prevQuestSnapshot = {
          bond: teamBaseBond,
          label: teamQuestLabel,
          questId: teamQuestId,
          questCategory: teamQuestCategory,
        };
        const prevClassesSnapshot = [...selectedClasses];
        const prevAutoGrandSnapshot = autoGrandClassesRef.current
          ? [...autoGrandClassesRef.current]
          : null;

        setTeamBaseBond(bond);
        setTeamQuestLabel(label);
        setTeamQuestId(questId);
        setTeamQuestCategory(questCategory);
        setPerRunBondManual(false);
        persistQuestSelection(bond, label, questId, questCategory, true);

        // Auto-apply class filter for Grand Battle quests (and restore when leaving Grand Battle)
        const matchedQuest =
          questId != null
            ? master?.quests.find((q) => q.id === questId)
            : null;
        const grandClasses = getGrandQuestClasses(
          matchedQuest ?? { category: questCategory, name: label }
        );
        if (grandClasses && grandClasses.length > 0) {
          setSelectedClasses(grandClasses);
          autoGrandClassesRef.current = grandClasses;

          // Auto-clean incompatible servants & <=1-hit trait bond CEs from teamSlots (with full atomic undo #B6)
          const cleanRes = cleanTeamSlotsForGrandClasses(
            teamSlots,
            grandClasses,
            effectiveServants,
            equipMap
          );
          if (cleanRes.changed) {
            const prevSnapshot = teamSlots.map((s) => ({ ...s }));
            const nextSlotsRef = cleanRes.nextSlots;
            setTeamSlots(nextSlotsRef);
            const parts: string[] = [];
            if (cleanRes.removedServants > 0) {
              parts.push(`${cleanRes.removedServants} 名跨职阶从者`);
            }
            if (cleanRes.removedCes > 0) {
              parts.push(`${cleanRes.removedCes} 张无效特性礼装`);
            }
            const shortLabel = label.length > 18 ? `${label.slice(0, 18)}…` : label;
            setGrandCleanUndo({
              accountKey: account?.accountKey ?? "",
              expectedSlotsRef: nextSlotsRef,
              expectedQuestKey: `${questId ?? "none"}:${questCategory}:${label}`,
              message: `已切至「${shortLabel}」，自动移除 ${parts.join("、")}`,
              prevSlots: prevSnapshot,
              prevQuest: prevQuestSnapshot,
              prevSelectedClasses: prevClassesSnapshot,
              prevAutoGrandClasses: prevAutoGrandSnapshot,
            });
            if (grandCleanUndoTimerRef.current) {
              window.clearTimeout(grandCleanUndoTimerRef.current);
            }
            grandCleanUndoTimerRef.current = window.setTimeout(() => {
              grandCleanUndoTimerRef.current = null;
              setGrandCleanUndo(null);
            }, 8000);
          }
        } else {
          restoreAutoGrandClassesIfActive();
        }
      }}
      onChangeEventQuestScope={(scope) => {
        setTeamEventQuestScope(scope);
        setPerRunBondManual(false);
      }}
      onSwitchToEventSimulation={(scope = "event_free") => {
        setTeamQuestId(null);
        setTeamQuestCategory("event");
        setTeamQuestLabel(
          scope === "event_main_or_raid" ? "活动主线/团体战模拟" : "活动本模拟"
        );
        setTeamEventQuestScope(scope);
        setPerRunBondManual(false);
        persistQuestSelection(
          teamBaseBond,
          scope === "event_main_or_raid" ? "活动主线/团体战模拟" : "活动本模拟",
          null,
          "event",
          true
        );
      }}
      activityBonus={teamActivityBonus}
      onChangeActivityBonus={(v) => {
        setTeamActivityBonus(v);
        setPerRunBondManual(false);
      }}
      selectedEventId={selectedEventId}
      onChangeSelectedEventId={(id) => {
        setSelectedEventId(id);
        setPerRunBondManual(false);
      }}
      eventBonuses={master?.eventBonuses ?? []}
      costMax={account?.userInfo.costMax ?? 113}
      servantMap={servantMap}
      equips={effectiveEquips}
      ceHoldings={account?.ceHoldings}
      quests={master?.quests ?? []}
      clearedQuestIds={clearedQuestIdSet}
      favoriteCeIds={favoriteCeIds}
      onToggleFavoriteCe={handleToggleFavoriteCe}
      traitNames={master?.traitNames ?? {}}
      formatTraitLabel={formatTraitLabel}
      customTeams={customTeams}
      inGameDecks={account?.inGameDecks ?? []}
      onSaveCustomTeam={handleSaveCustomTeam}
      onLoadCustomTeam={handleLoadCustomTeam}
      onDeleteCustomTeam={handleDeleteCustomTeam}
      onCopyInGameDeckToDraft={handleCopyInGameDeck}
      onOpenServantDetail={(svtId) => setDetailOverlaySvtId(svtId)}
      mashPaladinMode={mashPaladinMode}
      onToggleMashPaladin={handleToggleMashPaladin}
      embedded={embedded}
    />
  );

  return (
    <GlobalContextMenuProvider>
      <AppDragProvider>
      <div className="h-full w-full overflow-clip flex flex-col">
        {/* GPU-composited FGO atmospheric backdrop */}
        <div className="fgo-backdrop" />

        {/* Top Header */}
        <header className="relative z-30 shrink-0 min-h-[var(--app-header-h)] chaldea-header backdrop-blur-md px-2.5 md:px-3 py-1 md:py-0 flex items-center justify-between gap-1.5 md:gap-2">
          <div className="flex items-center gap-1.5 md:gap-2 min-w-0">
            <img
              src="/app-icon.png"
              alt="FGO 御主工具箱"
              className="w-[32px] h-[32px] md:w-[36px] md:h-[36px] rounded-lg shrink-0 shadow"
            />
            <div className="min-w-0">
              <h1
                className="hidden md:flex text-[15.5px] font-bold tracking-tight leading-tight truncate items-center gap-1.5"
                style={{ color: "var(--text-primary)" }}
              >
                <span>FGO 御主工具箱</span>
                <button
                  type="button"
                  onClick={() => setResourceModalOpen(true)}
                  title={
                    appUpdateInfo?.hasUpdate
                      ? `发现新版本 v${appUpdateInfo.latestVersion}，点击打开资源与更新中心`
                      : "点击检查软件更新与离线资源"
                  }
                  className="inline-flex items-center gap-1 text-[12px] font-normal hover:underline cursor-pointer"
                  style={{ color: "var(--accent-gold)" }}
                >
                  <span>v{pkg.version}</span>
                  {appUpdateInfo?.hasUpdate && (
                    <span
                      className="inline-flex items-center gap-1 px-1.5 py-0 rounded-full text-[10px] font-bold"
                      style={{
                        background: "var(--status-danger-bg)",
                        color: "var(--status-danger)",
                        border: "1px solid var(--status-danger)",
                      }}
                    >
                      <span
                        className="w-1.5 h-1.5 rounded-full animate-pulse"
                        style={{ background: "var(--status-danger)" }}
                      />
                      新版
                    </span>
                  )}
                </button>
              </h1>
              <AccountSwitcher
                account={account}
                accounts={accounts}
                ownedServantCount={ownedServantCount}
                onSwitchAccount={handleSwitchAccount}
                onRenameAccount={handleRenameAccount}
                onDeleteAccount={handleDeleteAccount}
                onOpenImport={() => setImportOpen(true)}
              />
            </div>

            {/* Page Navigation Tabs (Desktop header; fixed px sizing prevents shift on UI scale toggle) */}
            <nav
              className="hidden md:inline-flex items-center ml-[6px] h-[38px] rounded-[9px] border chaldea-divider p-[3px] text-[13.5px] leading-none shrink-0"
              style={{ background: "var(--bg-control)" }}
            >
              {(
                [
                  ["servants", "从者", Sparkles, "icon-anim-sparkles"],
                  ["equips", "礼装图鉴", Layers, "icon-anim-layers"],
                  ["stats", "资产统计", BarChart3, "icon-anim-bars"],
                  ["gacha", "抽卡分析", Ticket, "icon-anim-ticket"],
                ] as const
              ).map(([key, label, Icon, animClass]) => (
                <button
                  key={key}
                  onClick={() => switchPage(key)}
                  className={`${animClass} h-[30px] px-[11px] rounded-[6px] font-medium transition-[background-color,color,transform] duration-150 active:scale-[0.97] inline-flex items-center gap-[5px] whitespace-nowrap cursor-pointer`}
                  style={
                    activePage === key
                      ? {
                          background: "var(--accent-gold-bg)",
                          color: "var(--accent-gold)",
                        }
                      : { color: "var(--text-secondary)" }
                  }
                >
                  <Icon className="w-[15.5px] h-[15.5px] shrink-0" />
                  <span>{label}</span>
                  {key === "equips" && favoriteCeIds.length > 0 && (
                    <span
                      className="text-[12px] tabular-nums"
                      style={{ color: "var(--accent-gold)" }}
                    >
                      ({favoriteCeIds.length})
                    </span>
                  )}
                </button>
              ))}
            </nav>
          </div>

          {/* Right Header Controls — fixed px (38px height inside 54px bar) so font-scale cycling causes 0px shift */}
          <div className="flex items-center gap-[7px] shrink-0">
            {/* Group 1: App Preferences Capsule (Font Scale · Theme · Lightweight) */}
            <div
              role="group"
              aria-label="软件偏好设置"
              className="inline-flex items-center h-[38px] p-[3px] gap-[2px] rounded-[9px] border shrink-0"
              style={{
                background: "var(--bg-control)",
                borderColor: "var(--border-subtle)",
              }}
            >
              {(() => {
                const curIdx = Math.max(
                  0,
                  uiScaleOptions.findIndex((o) => o.value === uiScale)
                );
                const curOpt = uiScaleOptions[curIdx] ?? uiScaleOptions[0];
                const nextOpt =
                  uiScaleOptions[(curIdx + 1) % uiScaleOptions.length];
                return (
                  <button
                    type="button"
                    onClick={cycleUiScale}
                    aria-label={`界面字号：${curOpt.label}，点击切换为${nextOpt.label}`}
                    title={`界面字号：${curOpt.label}（点击切换为 ${nextOpt.label}）`}
                    className="icon-anim-pop hidden md:inline-flex w-[32px] h-[30px] items-center justify-center rounded-[6px] text-[13.5px] leading-none font-semibold transition-[background-color,color,transform] duration-150 active:scale-[0.97] cursor-pointer shrink-0 hover:bg-[var(--bg-subtle)]"
                    style={{ color: "var(--accent-gold)" }}
                  >
                    <span className="icon-anim-glyph inline-block">{curOpt.shortLabel}</span>
                  </button>
                );
              })()}

              <button
                type="button"
                onClick={handleToggleTheme}
                title={
                  theme === "dark"
                    ? "切换到浅色主题（白纸化地球 · 迦勒底晨曦）"
                    : "切换到深色主题（迦勒底星象观测台）"
                }
                className={`${
                  theme === "dark" ? "icon-anim-spin" : "icon-anim-swing"
                } inline-flex w-[32px] h-[30px] items-center justify-center rounded-[6px] transition-[background-color,color,transform] duration-150 active:scale-[0.97] cursor-pointer shrink-0 hover:bg-[var(--bg-subtle)]`}
                style={{ color: "var(--accent-gold)" }}
              >
                {theme === "dark" ? (
                  <Sun className="w-[16px] h-[16px]" />
                ) : (
                  <Moon className="w-[16px] h-[16px]" />
                )}
              </button>

              <div className="hidden md:inline-flex items-center">
                <LightweightButton compact className="chaldea-lightweight-btn" />
              </div>
            </div>

            {/* Subtle visual divider separating App Settings from Game/Data Actions */}
            <div
              className="hidden md:block w-[1px] h-[22px] mx-[1px] shrink-0"
              style={{ background: "var(--border-subtle)" }}
            />

            {/* Group 2: Functional / Game Data Controls (Server · Resources · Sync · Team) */}
            <div
              role="group"
              aria-label="进度模式"
              title={
                hasJpData
                  ? `切换进度模式（当前含日服未来视：+${
                      master?.jpServantCount ?? 0
                    } 从者 / +${master?.jpEquipCount ?? 0} 礼装）`
                  : "切换国服 / 日服未来视（点击「日服」自动拉取最新日服数据）"
              }
              className="inline-flex items-center h-[38px] rounded-[9px] border p-[3px] gap-[2px] text-[13.5px] leading-none shrink-0"
              style={{
                background: "var(--bg-control)",
                borderColor:
                  effectiveServerMode === "jp" || jpFetching
                    ? "var(--accent-cyan-border)"
                    : "var(--border-subtle)",
              }}
            >
              <button
                type="button"
                onClick={() => {
                  setJpFetchError(null);
                  setServerMode("cn");
                }}
                title="严格按国服当前已开放进度筛选与展示"
                className="h-[30px] px-[9px] rounded-[6px] font-medium whitespace-nowrap transition-[background-color,color,transform] duration-150 active:scale-[0.97] cursor-pointer inline-flex items-center"
                style={
                  effectiveServerMode === "cn"
                    ? {
                        background: "var(--accent-gold-bg)",
                        color: "var(--accent-gold)",
                      }
                    : { color: "var(--text-secondary)" }
                }
              >
                国服
              </button>
              <button
                type="button"
                disabled={masterLoading}
                onClick={handleSelectJpMode}
                title={
                  jpFetching
                    ? "正在拉取日服未来视数据，请稍候..."
                    : hasJpData
                    ? `含日服未来视（+${master?.jpServantCount ?? 0} 从者 / +${
                        master?.jpEquipCount ?? 0
                      } 礼装 / 后续强化与灵衣）`
                    : "点击自动拉取并切换至日服未来视（含未实装从者、礼装与强化）"
                }
                className={`inline-flex items-center gap-[4px] h-[30px] px-[9px] rounded-[6px] font-medium whitespace-nowrap transition-[background-color,color,transform] duration-150 active:scale-[0.97] ${
                  masterLoading
                    ? "opacity-60 cursor-wait"
                    : "cursor-pointer"
                }`}
                style={
                  effectiveServerMode === "jp" || jpFetching
                    ? {
                        background: "var(--accent-cyan-bg)",
                        color: "var(--accent-cyan)",
                      }
                    : { color: "var(--text-secondary)" }
                }
              >
                {jpFetching && <RefreshCw className="w-[13px] h-[13px] animate-spin" />}
                <span>{jpFetching ? "拉取中..." : "日服"}</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => setResourceModalOpen(true)}
              title={
                appUpdateInfo?.hasUpdate
                  ? `发现新版本 v${appUpdateInfo.latestVersion} · 点击打开资源与更新中心`
                  : "打开离线资源与更新中心（检查软件更新 / 更新国服库 / 离线立绘与图标）"
              }
              className="icon-anim-pop relative inline-flex items-center gap-[6px] h-[38px] px-[10px] rounded-[9px] border text-[13.5px] leading-none font-medium transition-[background-color,border-color,transform] duration-150 active:scale-[0.97] cursor-pointer whitespace-nowrap hover:bg-[var(--bg-control-hover)]"
              style={{
                background: "var(--bg-control)",
                borderColor: appUpdateInfo?.hasUpdate
                  ? "var(--accent-gold-border)"
                  : "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              {appUpdateInfo?.hasUpdate && (
                <span
                  className="absolute -top-[3px] -right-[3px] w-[9px] h-[9px] rounded-full border"
                  style={{
                    background: "var(--status-danger)",
                    borderColor: "var(--bg-header)",
                  }}
                />
              )}
              {masterLoading ? (
                <RefreshCw className="w-[15px] h-[15px] animate-spin shrink-0" />
              ) : (
                <HardDrive className="w-[15px] h-[15px] shrink-0" style={{ color: "var(--accent-cyan)" }} />
              )}
              <span className="hidden md:inline tabular-nums">
                {master
                  ? `资源/离线 (${effectiveServants.length})`
                  : masterLoading
                  ? "同步中..."
                  : "同步资源"}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setImportOpen(true)}
              title="同步/导入账号数据"
              className="icon-anim-bounce-y inline-flex items-center gap-[6px] h-[38px] px-[11px] rounded-[9px] border text-[13.5px] leading-none font-medium transition-[background-color,border-color,transform] duration-150 active:scale-[0.97] cursor-pointer whitespace-nowrap hover:bg-[var(--bg-control-hover)]"
              style={{
                background: "var(--bg-control)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              <Upload className="w-[15px] h-[15px] shrink-0" style={{ color: "var(--accent-gold)" }} />
              <span className="hidden sm:inline">同步数据</span>
            </button>

            <button
              type="button"
              onClick={() => setTeamDrawerOpen(!teamDrawerOpen)}
              className="icon-anim-pop inline-flex items-center gap-[6px] h-[38px] px-[13px] rounded-[9px] text-[13.5px] leading-none font-semibold transition-[opacity,transform] duration-150 hover:opacity-90 active:scale-[0.97] cursor-pointer whitespace-nowrap shrink-0"
              style={{
                background: "var(--accent-gold)",
                color: "var(--accent-gold-ink)",
              }}
            >
              <Users className="w-[16px] h-[16px] shrink-0" />
              <span className="hidden sm:inline">
                {teamDrawerOpen ? "收起配队" : "唤出配队"}
              </span>
              <span className="sm:hidden">配队</span>
              {teamFilledCount > 0 && (
                <span className="px-[6px] py-[2px] rounded-full bg-black/15 text-[11px] leading-none tabular-nums">
                  {teamFilledCount}/6
                </span>
              )}
            </button>
          </div>
        </header>

        {/* Global TeamDrawer only on non-sidebar pages (servants, codex & equips embed it inside right workspace) */}
        {(activePage === "stats" || activePage === "gacha") && teamDrawerNode(false)}

        {proxyRestoreWarning && (
          <div
            className="mx-4 mt-3 rounded-xl border p-3 text-xs flex items-center justify-between gap-2"
            style={{
              background: "var(--status-warn-bg)",
              borderColor: "var(--status-warn)",
              color: "var(--status-warn)",
            }}
          >
            <span>部分设备网络代理未能自动恢复：{proxyRestoreWarning}</span>
            <button
              onClick={() => setProxyRestoreWarning(null)}
              className="px-2 py-0.5 rounded-md font-medium shrink-0"
              style={{
                background: "var(--bg-control)",
                color: "var(--text-primary)",
              }}
            >
              知道了
            </button>
          </div>
        )}

        {masterError && (
          <div
            className="mx-4 mt-3 rounded-xl border p-3 text-xs flex items-center justify-between"
            style={{
              background: "var(--status-danger-bg)",
              borderColor: "var(--status-danger)",
              color: "var(--status-danger)",
            }}
          >
            <span>国服基础数据拉取失败：{masterError}</span>
            <button
              onClick={() => fetchMaster(true)}
              className="px-2.5 py-1 rounded-lg font-medium"
              style={{ background: "var(--status-danger)", color: "#fff" }}
            >
              重试
            </button>
          </div>
        )}

        {/* Main Page Content */}
        {activePage === "servants" ? (
          <div className="flex-1 min-h-0 flex overflow-clip anim-page-enter">
            {/* Left Collapsible Filter Sidebar (Overlay drawer on mobile, docked column on desktop) */}
            {sidebarOpen && (
              <div className="fixed inset-x-0 top-[var(--app-header-h)] bottom-14 z-40 flex md:static md:inset-auto md:z-auto md:h-full">
                <div
                  className="w-[min(88vw,340px)] md:w-auto h-full shadow-2xl md:shadow-none"
                  style={{ background: "var(--bg-panel-solid)" }}
                >
                  <ServantFilterSidebar
                hasAccount={Boolean(account)}
                masterLoading={masterLoading}
                onCollapse={() => setSidebarOpen(false)}
                onResetAll={handleResetAllFilters}
                totalActiveFilters={totalActiveFilters}
                servantMode={servantMode}
                onSwitchServantMode={switchServantMode}
                serverMode={effectiveServerMode}
                onlyJpDiff={onlyJpDiff}
                onToggleOnlyJpDiff={handleToggleOnlyJpDiff}
                jpDiffCount={jpDiffCount}
                searchText={searchText}
                setSearchText={setSearchText}
                bondStats={bondStats}
                showActive={showActive}
                setShowActive={setShowActive}
                showCapped={showCapped}
                setShowCapped={setShowCapped}
                showMax15={showMax15}
                setShowMax15={setShowMax15}
                ownFilter={ownFilter}
                setOwnFilter={setOwnFilter}
                includeStorage={includeStorage}
                setIncludeStorage={setIncludeStorage}
                traitBondCes={traitBondCes}
                traitCeCounts={traitCeCounts}
                noTraitCeCount={noTraitCeCount}
                noTraitCeOnly={noTraitCeOnly}
                toggleNoTraitCeOnly={toggleNoTraitCeOnly}
                lockedCeIds={lockedCeIds}
                optionalCeIds={optionalCeIds}
                optionalCeMin={optionalCeMin}
                setOptionalCeMin={setOptionalCeMin}
                toggleCeOptional={toggleCeOptional}
                toggleCeLocked={toggleCeLocked}
                clearCeFilter={() => {
                  setLockedCeIds([]);
                  setOptionalCeIds([]);
                  setOptionalCeMin(1);
                  setNoTraitCeOnly(false);
                }}
                formatTraitLabel={formatTraitLabel}
                selectedClasses={selectedClasses}
                setSelectedClasses={(v) => {
                  autoGrandClassesRef.current = null;
                  setSelectedClasses(v);
                }}
                selectedRarities={selectedRarities}
                setSelectedRarities={setSelectedRarities}
                selectedNpCards={selectedNpCards}
                setSelectedNpCards={setSelectedNpCards}
                selectedNpTypes={selectedNpTypes}
                setSelectedNpTypes={setSelectedNpTypes}
                selectedNpLevels={selectedNpLevels}
                setSelectedNpLevels={setSelectedNpLevels}
                minSelfCharge={minSelfCharge}
                setMinSelfCharge={setMinSelfCharge}
                chargeIncludeAppend2={chargeIncludeAppend2}
                setChargeIncludeAppend2={setChargeIncludeAppend2}
                chargeIncludeConditional={chargeIncludeConditional}
                setChargeIncludeConditional={setChargeIncludeConditional}
                openSpecialSection={openSpecialSection}
                setOpenSpecialSection={setOpenSpecialSection}
                specialAtkMode={specialAtkMode}
                setSpecialAtkMode={setSpecialAtkMode}
                includeSkillSpecial={includeSkillSpecial}
                setIncludeSkillSpecial={setIncludeSkillSpecial}
                specialTargetMode={specialTargetMode}
                setSpecialTargetMode={setSpecialTargetMode}
                selectedSpecialKeys={selectedSpecialKeys}
                setSelectedSpecialKeys={setSelectedSpecialKeys}
                allSpecialTargetOptions={allSpecialTargetOptions}
                showBuffFilter={showBuffFilter}
                setShowBuffFilter={setShowBuffFilter}
                lockedBuffCats={lockedBuffCats}
                optionalBuffCats={optionalBuffCats}
                optionalBuffMin={optionalBuffMin}
                setOptionalBuffMin={setOptionalBuffMin}
                toggleBuffOptional={toggleBuffOptional}
                toggleBuffLocked={toggleBuffLocked}
                clearBuffFilter={() => {
                  setLockedBuffCats([]);
                  setOptionalBuffCats([]);
                  setOptionalBuffMin(1);
                }}
                allowedSources={allowedSources}
                setAllowedSources={setAllowedSources}
                allowedTargets={allowedTargets}
                setAllowedTargets={setAllowedTargets}
                includeConditionalBuffs={includeConditionalBuffs}
                setIncludeConditionalBuffs={setIncludeConditionalBuffs}
                excludeExternalFieldBuffs={excludeExternalFieldBuffs}
                setExcludeExternalFieldBuffs={setExcludeExternalFieldBuffs}
                openTraitSection={openTraitSection}
                setOpenTraitSection={setOpenTraitSection}
                traitMode={traitMode}
                setTraitMode={setTraitMode}
                includeTraits={includeTraits}
                setIncludeTraits={setIncludeTraits}
                excludeTraits={excludeTraits}
                setExcludeTraits={setExcludeTraits}
                allTraitOptions={allTraitOptions}
                  />
                </div>
                <div
                  className="flex-1 bg-black/55 backdrop-blur-[1px] md:hidden"
                  onClick={() => setSidebarOpen(false)}
                />
              </div>
            )}

            {/* Right Main Workspace: TeamDrawer (top) + Toolbar + Independent Scrollable Servant Grid */}
            <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-clip">
              {teamDrawerNode(true)}

              {/* Compact 1-Row Results & View Toolbar */}
              <div
                className="px-4 py-2 border-b chaldea-divider flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs"
                style={{ background: "var(--bg-panel)" }}
              >
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  {!sidebarOpen && (
                    <button
                      type="button"
                      onClick={() => setSidebarOpen(true)}
                      className="icon-anim-pop inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border font-medium transition-transform duration-150 active:scale-[0.97] cursor-pointer"
                      style={{
                        background: "var(--accent-gold-bg)",
                        borderColor: "var(--accent-gold-border)",
                        color: "var(--accent-gold)",
                      }}
                    >
                      <PanelLeftOpen className="w-3.5 h-3.5" />
                      展开筛选
                      {totalActiveFilters > 0 && ` (${totalActiveFilters})`}
                    </button>
                  )}

                  {/* Quick mode toggle in toolbar whenever sidebar is collapsed or on mobile */}
                  <div
                    className={`${
                      sidebarOpen ? "inline-flex md:hidden" : "inline-flex"
                    } rounded-lg border chaldea-divider overflow-hidden text-xs shrink-0`}
                    style={{ background: "var(--bg-control)" }}
                    title="羁绊模式与图鉴模式独立记忆筛选、排序、视图与滚动位置"
                  >
                    <button
                      type="button"
                      onClick={() => switchServantMode("bond")}
                      className="icon-anim-sparkles px-2 py-1 font-medium transition-[background-color,color,transform] duration-150 active:scale-[0.97] cursor-pointer inline-flex items-center gap-1"
                      style={
                        servantMode === "bond"
                          ? {
                              background: "var(--accent-gold-bg)",
                              color: "var(--accent-gold)",
                              fontWeight: 600,
                            }
                          : { color: "var(--text-secondary)" }
                      }
                    >
                      <Sparkles className="w-3 h-3" />
                      羁绊
                    </button>
                    <button
                      type="button"
                      onClick={() => switchServantMode("codex")}
                      className="icon-anim-pop px-2 py-1 font-medium border-l chaldea-divider transition-[background-color,color,transform] duration-150 active:scale-[0.97] cursor-pointer inline-flex items-center gap-1"
                      style={
                        servantMode === "codex"
                          ? {
                              background: "var(--accent-cyan-bg)",
                              color: "var(--accent-cyan)",
                              fontWeight: 600,
                            }
                          : { color: "var(--text-secondary)" }
                      }
                    >
                      <BookOpen className="w-3 h-3" />
                      图鉴
                    </button>
                  </div>

                  <span style={{ color: "var(--text-secondary)" }}>
                    共筛出{" "}
                    <strong style={{ color: "var(--accent-gold)" }}>
                      {filteredResults.length}
                    </strong>{" "}
                    位从者
                  </span>

                  {hiddenSvtIds.length > 0 && (
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => setShowHiddenPopover((v) => !v)}
                        className="icon-anim-pop inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-medium cursor-pointer transition-[background-color,color,transform] duration-150 active:scale-[0.97]"
                        style={
                          showHiddenInList
                            ? {
                                background: "var(--accent-cyan-bg)",
                                borderColor: "var(--accent-cyan-border)",
                                color: "var(--accent-cyan)",
                              }
                            : {
                                background: "var(--accent-gold-bg)",
                                borderColor: "var(--accent-gold-border)",
                                color: "var(--accent-gold)",
                              }
                        }
                        title="查看或恢复已临时屏蔽的从者"
                      >
                        <EyeOff className="w-3 h-3" />
                        已屏蔽 {hiddenSvtIds.length} 人
                      </button>

                      {showHiddenPopover && (
                        <div
                          className="absolute left-0 top-full mt-1.5 z-30 w-72 rounded-xl border shadow-xl p-2.5 space-y-2"
                          style={{
                            background: "var(--bg-card)",
                            borderColor: "var(--border-subtle)",
                          }}
                        >
                          <div className="flex items-center justify-between gap-2 pb-1.5 border-b chaldea-divider">
                            <span
                              className="text-xs font-semibold"
                              style={{ color: "var(--text-primary)" }}
                            >
                              已临时屏蔽 ({hiddenSvtIds.length})
                            </span>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setShowHiddenInList((v) => !v)}
                                className="px-1.5 py-0.5 rounded border text-[10px] cursor-pointer"
                                style={
                                  showHiddenInList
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
                                {showHiddenInList ? "隐藏已屏蔽" : "列表中显示"}
                              </button>
                              <button
                                type="button"
                                onClick={() => setHiddenSvtIds([])}
                                className="px-1.5 py-0.5 rounded border text-[10px] font-medium cursor-pointer"
                                style={{
                                  background: "var(--status-safe-bg)",
                                  borderColor: "var(--status-safe)",
                                  color: "var(--status-safe)",
                                }}
                              >
                                全部恢复
                              </button>
                              <button
                                type="button"
                                onClick={() => setShowHiddenPopover(false)}
                                className="p-0.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
                                style={{ color: "var(--text-muted)" }}
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          <div className="max-h-56 overflow-y-auto space-y-1">
                            {hiddenSvtIds.map((id) => {
                              const svt = servantMap.get(id);
                              return (
                                <div
                                  key={id}
                                  className="flex items-center justify-between gap-2 px-1.5 py-1 rounded-lg hover:bg-[var(--bg-subtle)]"
                                >
                                  <span
                                    className="text-xs truncate"
                                    style={{ color: "var(--text-primary)" }}
                                  >
                                    {svt?.master.name ?? `从者 #${id}`}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => handleToggleHideServant(id)}
                                    className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border text-[10px] cursor-pointer"
                                    style={{
                                      background: "var(--bg-control)",
                                      borderColor: "var(--border-subtle)",
                                      color: "var(--accent-gold)",
                                    }}
                                  >
                                    <Eye className="w-3 h-3" />
                                    恢复
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Active Filter Chips for quick 1-click removal */}
                  {activeChips.slice(0, 6).map((ch) => (
                    <span
                      key={ch.id}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px]"
                      style={{
                        background: "var(--bg-control)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-primary)",
                      }}
                    >
                      {ch.label}
                      <button
                        type="button"
                        onClick={ch.onRemove}
                        className="hover:text-[var(--status-danger)] cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                  {activeChips.length > 6 && (
                    <span
                      className="text-[11px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      +{activeChips.length - 6} 项
                    </span>
                  )}

                  {!account && (
                    <button
                      onClick={() => setImportOpen(true)}
                      className="hover:underline inline-flex items-center gap-1 font-medium cursor-pointer"
                      style={{ color: "var(--accent-gold)" }}
                    >
                      <AlertTriangle className="w-3.5 h-3.5" />
                      导入 ac.php 显示持有与宝具等级
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 min-w-0 max-w-full">
                  <div className="inline-flex items-center rounded-lg border chaldea-divider overflow-hidden">
                    <select
                      value={bondSort.key}
                      onChange={(e) => {
                        const nextKey = e.target.value as BondSortKey;
                        setBondSort({
                          key: nextKey,
                          dir: BOND_SORT_DEFAULT_DIR[nextKey],
                        });
                      }}
                      className="chaldea-input border-0 rounded-none px-2 py-1 text-xs"
                    >
                      <option value="cap">距上限剩余</option>
                      <option value="next">距下级剩余</option>
                      <option value="ce_hits">命中 20% 礼装数</option>
                      <option value="lv">当前等级</option>
                      <option value="np_lv">宝具等级</option>
                      <option value="rarity">稀有度</option>
                      <option value="atk">满级 ATK</option>
                      <option value="hp">满级 HP</option>
                      <option value="rank">羁绊等级</option>
                      <option value="cost">Cost 费用</option>
                      <option value="class_order">职阶顺序</option>
                      <option value="no">图鉴编号</option>
                    </select>
                    <button
                      type="button"
                      onClick={() =>
                        setBondSort((prev) => ({
                          ...prev,
                          dir: prev.dir === "asc" ? "desc" : "asc",
                        }))
                      }
                      title={
                        bondSort.dir === "asc"
                          ? "当前升序（小→大），点击切换降序"
                          : "当前降序（大→小），点击切换升序"
                      }
                      className="icon-anim-bounce-y inline-flex items-center gap-0.5 px-2 py-1 text-xs font-medium border-l chaldea-divider cursor-pointer hover:bg-[var(--bg-subtle)] transition-[background-color,transform] duration-150 active:scale-[0.97]"
                      style={{
                        background: "var(--bg-control)",
                        color: "var(--accent-gold)",
                      }}
                    >
                      {bondSort.dir === "asc" ? (
                        <>
                          <ArrowUp className="w-3.5 h-3.5" />
                          升序
                        </>
                      ) : (
                        <>
                          <ArrowDown className="w-3.5 h-3.5" />
                          降序
                        </>
                      )}
                    </button>
                  </div>

                  {account && (
                    <button
                      onClick={() => setCeCountOwnedOnly(!ceCountOwnedOnly)}
                      title="控制「命中礼装数 ↓」排序及极简角标按全部 20% 礼装计算，还是仅按自己已持有的 20% 礼装计算"
                      className="px-2 py-1 rounded-lg border text-xs transition-[background-color,color,border-color,transform] duration-150 active:scale-[0.97] cursor-pointer"
                      style={
                        ceCountOwnedOnly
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
                      20%: {ceCountOwnedOnly ? "仅持有" : "全部"}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={toggleShowBuffTagsPref}
                    title="控制从者卡片与表格是否默认展示增伤/充能技能标签（与左侧筛选折叠区独立，自动记忆）"
                    className="px-2 py-1 rounded-lg border text-xs transition-[background-color,color,border-color,transform] duration-150 active:scale-[0.97] cursor-pointer"
                    style={
                      showBuffTagsPref
                        ? {
                            background: "var(--accent-cyan-bg)",
                            borderColor: "var(--accent-cyan-border)",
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
                    增伤标签: {showBuffTagsPref ? "开" : "关"}
                  </button>

                  <div
                    className="inline-flex rounded-lg border chaldea-divider overflow-hidden"
                    style={{ background: "var(--bg-control)" }}
                  >
                    {(
                      [
                        ["minimal", "极简", Grid3x3],
                        ["card", "详细", LayoutGrid],
                        ["table", "表格", Table2],
                      ] as const
                    ).map(([mode, lbl, Icon]) => (
                      <button
                        key={mode}
                        onClick={() => setViewMode(mode)}
                        className={`icon-anim-pop ${
                          mode === "table" ? "hidden md:inline-flex" : "inline-flex"
                        } px-2 py-1 text-xs items-center gap-1 transition-[background-color,color,transform] duration-150 active:scale-[0.97] cursor-pointer`}
                        style={
                          viewMode === mode
                            ? {
                                background: "var(--accent-gold-bg)",
                                color: "var(--accent-gold)",
                                fontWeight: 600,
                              }
                            : { color: "var(--text-secondary)" }
                        }
                      >
                        <Icon className="w-3.5 h-3.5" />
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Independent Scrollable Servant Results Container */}
              <div
                ref={servantsListRef}
                onScroll={(e) => {
                  scrollTopByPageRef.current.servants =
                    e.currentTarget.scrollTop;
                }}
                className="flex-1 min-h-0 overflow-y-auto overscroll-contain stable-scroll p-3.5"
              >
                {masterLoading && !master ? (
                  <div
                    className="py-20 text-center space-y-2"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <Database
                      className="w-8 h-8 mx-auto animate-pulse"
                      style={{ color: "var(--accent-gold)" }}
                    />
                    <div className="text-sm">
                      正在同步国服基础数据（Atlas Academy CN 全从者、技能/宝具图鉴、全量礼装与关卡索引），约需 15~30 秒...
                    </div>
                  </div>
                ) : filteredResults.length === 0 ? (
                  <div
                    className="py-16 text-center rounded-2xl chaldea-panel space-y-2"
                    style={{ color: "var(--text-muted)" }}
                  >
                    <ShieldCheck className="w-8 h-8 mx-auto opacity-60" />
                    <div
                      className="text-sm"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      没有符合当前筛选条件的从者
                    </div>
                    <div className="text-xs">
                      可以尝试放宽左侧礼装/宝具/特攻条件，或勾选「可梦火」「15绊」查看已满羁绊从者。
                    </div>
                  </div>
                ) : viewMode === "minimal" ? (
                  <div className="grid gap-2.5 grid-cols-[repeat(auto-fill,minmax(112px,1fr))]">
                    {filteredResults.map(
                      ({
                        servant,
                        matchedBuffs,
                        matched20Ces,
                        active20Count,
                        total20Count,
                        effectivePerRunBond,
                        perRunBondFront,
                        perRunBondBack,
                        matchedTeamTraitCeNames,
                        bondSource,
                      }) => (
                        <ServantCard
                          key={servant.master.id}
                          servant={servant}
                          matchedBuffs={matchedBuffs}
                          matched20Ces={matched20Ces}
                          active20Count={active20Count}
                          total20Count={total20Count}
                          hasAccount={Boolean(account)}
                          showBuffTags={showBuffTagsOnCards}
                          perRunBond={effectivePerRunBond}
                          perRunBondFront={perRunBondFront}
                          perRunBondBack={perRunBondBack}
                          matchedTeamTraitCeNames={matchedTeamTraitCeNames}
                          bondSource={bondSource}
                          plannedRuns={plannedRuns}
                          inTeam={teamSvtIds.has(servant.master.id)}
                          teamSlotNumber={teamSlotNumberBySvtId.get(servant.master.id) ?? null}
                          teamDrawerOpen={teamDrawerOpen}
                          viewMode="minimal"
                          serverMode={effectiveServerMode}
                          isHidden={hiddenSvtIdSet.has(servant.master.id)}
                          onToggleHide={handleToggleHideServant}
                          mashPaladinMode={mashPaladinMode}
                          onToggleMashPaladin={handleToggleMashPaladin}
                          onAddToTeam={handleAddToTeam}
                          onOpenDetail={(id) => setDetailOverlaySvtId(id)}
                        />
                      )
                    )}
                  </div>
                ) : viewMode === "card" ||
                  (typeof window !== "undefined" && window.innerWidth < 768) ? (
                  <div
                    className={`grid gap-2 ${
                      sidebarOpen
                        ? "grid-cols-1 lg:grid-cols-2 xl:grid-cols-3"
                        : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
                    }`}
                  >
                    {filteredResults.map(
                      ({
                        servant,
                        matchedBuffs,
                        matched20Ces,
                        active20Count,
                        total20Count,
                        effectivePerRunBond,
                        perRunBondFront,
                        perRunBondBack,
                        matchedTeamTraitCeNames,
                        bondSource,
                      }) => (
                        <ServantCard
                          key={servant.master.id}
                          servant={servant}
                          matchedBuffs={matchedBuffs}
                          matched20Ces={matched20Ces}
                          active20Count={active20Count}
                          total20Count={total20Count}
                          hasAccount={Boolean(account)}
                          showBuffTags={showBuffTagsOnCards}
                          perRunBond={effectivePerRunBond}
                          perRunBondFront={perRunBondFront}
                          perRunBondBack={perRunBondBack}
                          matchedTeamTraitCeNames={matchedTeamTraitCeNames}
                          bondSource={bondSource}
                          plannedRuns={plannedRuns}
                          inTeam={teamSvtIds.has(servant.master.id)}
                          teamSlotNumber={teamSlotNumberBySvtId.get(servant.master.id) ?? null}
                          teamDrawerOpen={teamDrawerOpen}
                          viewMode="card"
                          serverMode={effectiveServerMode}
                          isHidden={hiddenSvtIdSet.has(servant.master.id)}
                          onToggleHide={handleToggleHideServant}
                          mashPaladinMode={mashPaladinMode}
                          onToggleMashPaladin={handleToggleMashPaladin}
                          onAddToTeam={handleAddToTeam}
                          onOpenDetail={(id) => setDetailOverlaySvtId(id)}
                        />
                      )
                    )}
                  </div>
                ) : (
                  <div className="@container rounded-2xl chaldea-panel overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr
                          className="border-b chaldea-divider text-xs"
                          style={{
                            background: "var(--bg-control)",
                            color: "var(--text-secondary)",
                          }}
                        >
                          <th className="py-2 pl-2.5 pr-1.5 min-w-[175px] whitespace-nowrap">从者 / 宝具等级</th>
                          <th className="py-2 px-1 whitespace-nowrap">宝具 / 特攻</th>
                          <th className="py-2 px-1 w-[74px] whitespace-nowrap">当前羁绊</th>
                          <th className="py-2 px-1 whitespace-nowrap">精确剩余点数</th>
                          <th className="py-2 px-1 whitespace-nowrap">防溢出状态</th>
                          <th className="py-2 px-1 min-w-[104px] whitespace-nowrap">可吃 20% 礼装</th>
                          {showBuffTagsOnCards && (
                            <th className="py-2 px-1 whitespace-nowrap">技能 / Buff 标签</th>
                          )}
                          <th
                            className="sticky right-0 z-10 py-2 pl-1.5 pr-2 text-right whitespace-nowrap border-l chaldea-divider"
                            style={{ background: "var(--bg-control)" }}
                          >
                            操作
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredResults.map(
                          ({
                            servant,
                            matchedBuffs,
                            matched20Ces,
                            active20Count,
                            total20Count,
                            effectivePerRunBond,
                            perRunBondFront,
                            perRunBondBack,
                            matchedTeamTraitCeNames,
                            bondSource,
                          }) => (
                            <ServantCard
                              key={servant.master.id}
                              servant={servant}
                              matchedBuffs={matchedBuffs}
                              matched20Ces={matched20Ces}
                              active20Count={active20Count}
                              total20Count={total20Count}
                              hasAccount={Boolean(account)}
                              showBuffTags={showBuffTagsOnCards}
                              perRunBond={effectivePerRunBond}
                              perRunBondFront={perRunBondFront}
                              perRunBondBack={perRunBondBack}
                              matchedTeamTraitCeNames={matchedTeamTraitCeNames}
                              bondSource={bondSource}
                              plannedRuns={plannedRuns}
                              inTeam={teamSvtIds.has(servant.master.id)}
                              teamSlotNumber={teamSlotNumberBySvtId.get(servant.master.id) ?? null}
                              teamDrawerOpen={teamDrawerOpen}
                              viewMode="table"
                              serverMode={effectiveServerMode}
                              isHidden={hiddenSvtIdSet.has(servant.master.id)}
                              onToggleHide={handleToggleHideServant}
                              mashPaladinMode={mashPaladinMode}
                              onToggleMashPaladin={handleToggleMashPaladin}
                              onAddToTeam={handleAddToTeam}
                              onOpenDetail={(id) => setDetailOverlaySvtId(id)}
                            />
                          )
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
              <FloatingBackToTop scrollContainerRef={servantsListRef} />
            </div>
          </div>
        ) : activePage === "equips" ? (
          <CeCodexPage
            equips={effectiveEquips}
            account={account}
            servantMap={servantMap}
            ownedCeIds={ownedCeIdSet}
            favoriteCeIds={favoriteCeIds}
            onToggleFavoriteCe={handleToggleFavoriteCe}
            formatTraitLabel={formatTraitLabel}
            teamDrawerOpen={teamDrawerOpen}
            onOpenTeamDrawer={() => setTeamDrawerOpen(true)}
            onOpenImport={() => setImportOpen(true)}
            teamDrawerSlot={teamDrawerNode(true)}
            savedScrollTop={scrollTopByPageRef.current.equips ?? 0}
            onSaveScrollTop={(top) => {
              scrollTopByPageRef.current.equips = top;
            }}
            serverMode={effectiveServerMode}
          />
        ) : activePage === "stats" ? (
          <div
            ref={statsScrollRef}
            className="flex-1 min-h-0 overflow-y-auto overscroll-contain stable-scroll anim-page-enter"
          >
            <main className="p-4 space-y-3 max-w-[1720px] w-full mx-auto">
              <InventoryStatsPage
                account={account}
                servantMap={hasJpData ? jpServantMap : servantMap}
                equips={hasJpData && master?.equips ? master.equips : effectiveEquips}
                items={master?.items ?? []}
                commandCodes={master?.commandCodes ?? []}
                serverMode={effectiveServerMode}
                onOpenImport={() => setImportOpen(true)}
                onOpenServantDetail={(id) => setDetailOverlaySvtId(id)}
                onResetScroll={() => {
                  if (statsScrollRef.current) {
                    statsScrollRef.current.scrollTop = 0;
                  }
                }}
              />
            </main>
            <FloatingBackToTop scrollContainerRef={statsScrollRef} />
          </div>
        ) : (
          <div
            ref={gachaScrollRef}
            className="flex-1 min-h-0 overflow-y-auto overscroll-contain stable-scroll anim-page-enter"
          >
            <main className="p-4 space-y-3 max-w-[1720px] w-full mx-auto">
              <GachaAnalysisPage
                account={account}
                servantMap={servantMap}
                jpServantMap={jpServantMap}
                equipMap={equipMap}
                serverMode={effectiveServerMode}
                liveRefreshTick={gachaLiveTick}
                onOpenImport={() => setImportOpen(true)}
                onOpenServantDetail={(id) => setDetailOverlaySvtId(id)}
              />
            </main>
            <FloatingBackToTop scrollContainerRef={gachaScrollRef} />
          </div>
        )}

        {/* Mobile Fixed Bottom Navigation Bar */}
        <nav
          className="md:hidden shrink-0 h-14 border-t chaldea-divider grid grid-cols-4 px-1"
          style={{ background: "var(--bg-header)" }}
        >
          {(
            [
              ["servants", "从者", Sparkles, "icon-anim-sparkles"],
              ["equips", "礼装图鉴", Layers, "icon-anim-layers"],
              ["stats", "资产统计", BarChart3, "icon-anim-bars"],
              ["gacha", "抽卡分析", Ticket, "icon-anim-ticket"],
            ] as const
          ).map(([key, label, Icon, animClass]) => {
            const active = activePage === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => switchPage(key)}
                className={`${animClass} flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-[color,transform] duration-150 active:scale-[0.97] cursor-pointer`}
                style={{
                  color: active ? "var(--accent-gold)" : "var(--text-secondary)",
                }}
              >
                <Icon className="w-4 h-4" />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>

        {/* Slide-Over Servant Detail Overlay (Underlying page never unmounts -> 100% scroll position preserved!) */}
        {overlayServant && (
          <div
            onClick={() => setDetailOverlaySvtId(null)}
            className="fixed inset-0 z-40 bg-black/65 backdrop-blur-xs flex justify-end anim-backdrop"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-5xl h-full border-l shadow-2xl overflow-hidden anim-drawer-right"
              style={{
                background: "var(--bg-canvas)",
                borderColor: "var(--border-strong)",
              }}
            >
              <ServantDetailPanel
                servant={overlayServant}
                hasAccount={Boolean(account)}
                account={account}
                items={master?.items ?? []}
                commandCodes={master?.commandCodes ?? []}
                masterRevision={master?.revision || master?.updatedAt || ""}
                traitBondCes={traitBondCes}
                ownedCeIds={ownedCeIdSet}
                formatTraitLabel={formatTraitLabel}
                inTeam={teamSvtIds.has(overlayServant.master.id)}
                onAddToTeam={handleAddToTeam}
                onClose={() => setDetailOverlaySvtId(null)}
                onFilterByTrait={handleFilterByTraitFromDetail}
                onFilterBySpecialTarget={handleFilterBySpecialTargetFromDetail}
                mode="overlay"
                serverMode={effectiveServerMode}
                clearedQuestIds={clearedQuestIdSet}
              />
            </div>
          </div>
        )}

        {/* Offline Resource & Update Center Modal */}
        <ResourceCenterModal
          isOpen={resourceModalOpen}
          onClose={() => setResourceModalOpen(false)}
          master={master}
          masterLoading={masterLoading}
          masterError={masterError}
          onRefreshMaster={() => fetchMaster(true)}
          updateInfo={appUpdateInfo}
          onUpdateInfoChange={setAppUpdateInfo}
        />

        {/* Import Center Modal */}
        <ImportModal
          isOpen={importOpen}
          onClose={() => setImportOpen(false)}
          onImported={(acc) => {
            applyActiveAccountState(acc);
            refreshAccountsAndTeams();
          }}
        />

        {/* Auto-popup confirmation when built-in proxy captures ac.php */}
        {proxySuccessPrompt && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
            <div className="w-full max-w-md rounded-2xl chaldea-panel shadow-2xl p-5 space-y-4">
              <div className="flex items-start gap-3">
                <CheckCircle2
                  className="w-7 h-7 shrink-0 mt-0.5"
                  style={{ color: "var(--status-safe)" }}
                />
                <div className="space-y-1">
                  <h3
                    className="text-base font-bold"
                    style={{ color: "var(--status-safe)" }}
                  >
                    抓包同步成功！
                  </h3>
                  <p
                    className="text-xs leading-relaxed"
                    style={{ color: "var(--text-primary)" }}
                  >
                    已同步御主{" "}
                    <strong style={{ color: "var(--accent-gold)" }}>
                      {proxySuccessPrompt.userInfo.name}
                    </strong>{" "}
                    （Lv.{proxySuccessPrompt.userInfo.lv}）的最新数据：共{" "}
                    <strong>{proxySuccessPrompt.ownedServants.length}</strong>{" "}
                    张从者、
                    <strong>
                      {Object.keys(proxySuccessPrompt.bondRecords).length}
                    </strong>{" "}
                    条图鉴羁绊记录。
                  </p>
                  <p
                    className="text-[11px] leading-relaxed"
                    style={{ color: "var(--text-muted)" }}
                  >
                    保持代理开启可在后续刷本时自动实时同步羁绊与资源；如无需挂机同步，可关闭代理以恢复模拟器直连。
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setProxySuccessPrompt(null)}
                  className="px-3 py-2 rounded-lg border text-xs font-semibold transition-opacity duration-150 hover:opacity-90 cursor-pointer"
                  style={{
                    background: "var(--accent-cyan-bg)",
                    borderColor: "var(--accent-cyan-border)",
                    color: "var(--accent-cyan)",
                  }}
                >
                  保持代理（实时同步）
                </button>
                <button
                  type="button"
                  onClick={handleConfirmStopProxyAfterCapture}
                  className="px-3 py-2 rounded-lg border text-xs font-semibold transition-opacity duration-150 hover:opacity-90 cursor-pointer"
                  style={{
                    background: "var(--status-safe-bg)",
                    borderColor: "var(--status-safe)",
                    color: "var(--status-safe)",
                  }}
                >
                  关闭代理（恢复直连）
                </button>
              </div>
            </div>
          </div>
        )}
        {/* Non-intrusive live proxy incremental toast & dismissible proxy / JP fetch error banners */}
        {(proxyErrorBanner || jpFetchError || incrementalToast || grandCleanUndo) && (
          <div className="fixed bottom-4 right-4 z-[60] flex flex-col items-end gap-2 max-w-md pointer-events-none">
            {grandCleanUndo && (
              <div
                role="status"
                aria-live="polite"
                className="pointer-events-auto rounded-xl border px-3 py-2 text-xs shadow-lg backdrop-blur-md flex items-center gap-2 anim-modal-pop"
                style={{
                  background: "var(--bg-panel)",
                  borderColor: "var(--accent-gold-border)",
                  color: "var(--text-primary)",
                }}
              >
                <Sparkles
                  className="w-4 h-4 shrink-0"
                  style={{ color: "var(--accent-gold)" }}
                />
                <span className="font-medium">{grandCleanUndo.message}</span>
                <button
                  type="button"
                  onClick={() => {
                    // Verify account & draft identity before restoring so an expired/cross-account undo can never apply (R12)
                    const curAccKey = account?.accountKey ?? "";
                    const curQuestKey = `${teamQuestId ?? "none"}:${teamQuestCategory}:${teamQuestLabel}`;
                    const snap = grandCleanUndo;
                    clearGrandCleanUndo();
                    if (
                      snap.accountKey !== curAccKey ||
                      snap.expectedSlotsRef !== teamSlots ||
                      snap.expectedQuestKey !== curQuestKey
                    ) {
                      return;
                    }
                    // Atomically restore team slots + quest + class filter (#B6)
                    setTeamSlots(snap.prevSlots);
                    setTeamBaseBond(snap.prevQuest.bond);
                    setTeamQuestLabel(snap.prevQuest.label);
                    setTeamQuestId(snap.prevQuest.questId);
                    setTeamQuestCategory(snap.prevQuest.questCategory);
                    persistQuestSelection(
                      snap.prevQuest.bond,
                      snap.prevQuest.label,
                      snap.prevQuest.questId,
                      snap.prevQuest.questCategory,
                      true
                    );
                    setSelectedClasses(snap.prevSelectedClasses);
                    autoGrandClassesRef.current = snap.prevAutoGrandClasses;
                  }}
                  className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md font-semibold text-[11px] shrink-0 cursor-pointer border hover:brightness-110"
                  style={{
                    background: "var(--accent-gold-bg)",
                    borderColor: "var(--accent-gold-border)",
                    color: "var(--accent-gold)",
                  }}
                >
                  <Undo2 className="w-3 h-3" />
                  撤回
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (grandCleanUndoTimerRef.current) {
                      window.clearTimeout(grandCleanUndoTimerRef.current);
                      grandCleanUndoTimerRef.current = null;
                    }
                    setGrandCleanUndo(null);
                  }}
                  aria-label="关闭清理提示"
                  className="p-0.5 rounded-md hover:opacity-80 cursor-pointer shrink-0"
                  style={{ color: "var(--text-muted)" }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            {jpFetchError && (
              <div
                role="alert"
                className="pointer-events-auto rounded-xl border px-3.5 py-2.5 text-xs shadow-xl backdrop-blur-md flex items-start gap-2.5 anim-modal-pop"
                style={{
                  background: "var(--bg-panel)",
                  borderColor: "var(--status-danger)",
                  color: "var(--text-primary)",
                }}
              >
                <AlertTriangle
                  className="w-4 h-4 shrink-0 mt-0.5"
                  style={{ color: "var(--status-danger)" }}
                />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div
                    className="font-semibold"
                    style={{ color: "var(--status-danger)" }}
                  >
                    日服未来视拉取失败
                  </div>
                  <div
                    className="leading-snug break-words"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {jpFetchError}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={masterLoading}
                  onClick={handleSelectJpMode}
                  className="px-2 py-0.5 rounded-md font-medium text-[11px] shrink-0 cursor-pointer disabled:opacity-50"
                  style={{
                    background: "var(--bg-control)",
                    color: "var(--accent-cyan)",
                  }}
                >
                  重试
                </button>
                <button
                  type="button"
                  onClick={() => setJpFetchError(null)}
                  aria-label="关闭日服拉取错误提示"
                  className="p-0.5 rounded-md hover:opacity-80 cursor-pointer shrink-0"
                  style={{ color: "var(--text-muted)" }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {proxyErrorBanner && (
              <div
                role="alert"
                className="pointer-events-auto rounded-xl border px-3.5 py-2.5 text-xs shadow-xl backdrop-blur-md flex items-start gap-2.5 anim-modal-pop"
                style={{
                  background: "var(--bg-panel)",
                  borderColor: "var(--status-warn)",
                  color: "var(--text-primary)",
                }}
              >
                <AlertTriangle
                  className="w-4 h-4 shrink-0 mt-0.5"
                  style={{ color: "var(--status-warn)" }}
                />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div
                    className="font-semibold"
                    style={{ color: "var(--status-warn)" }}
                  >
                    抓包代理网络异常
                  </div>
                  <div
                    className="leading-snug break-words"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {proxyErrorBanner}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setProxyErrorBanner(null)}
                  aria-label="关闭代理错误提示"
                  className="p-0.5 rounded-md hover:opacity-80 cursor-pointer shrink-0"
                  style={{ color: "var(--text-muted)" }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {incrementalToast && (
              <div
                role="status"
                aria-live="polite"
                className="pointer-events-auto rounded-xl border px-3 py-2 text-xs shadow-lg backdrop-blur-md flex items-center gap-2 anim-modal-pop"
                style={{
                  background: "var(--bg-panel)",
                  borderColor: "var(--status-safe)",
                  color: "var(--text-primary)",
                }}
              >
                <CheckCircle2
                  className="w-4 h-4 shrink-0"
                  style={{ color: "var(--status-safe)" }}
                />
                <span className="font-medium">{incrementalToast}</span>
              </div>
            )}
          </div>
        )}
      </div>
      <GlobalTooltip />
      </AppDragProvider>
    </GlobalContextMenuProvider>
  );
}
