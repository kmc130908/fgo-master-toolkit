import React, { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Activity,
  ArrowUp,
  Calendar,
  ChevronDown,
  ChevronRight,
  Compass,
  Download,
  History,
  Info,
  Layers,
  Radio,
  RefreshCw,
  Search,
  Sparkles,
  Ticket,
  Upload,
  X,
} from "lucide-react";
import {
  EnrichedServant,
  GachaAnalysisPayload,
  GachaBannerBundle,
  GachaBannerInfo,
  MasterEquip,
  ParsedAccount,
  ServerProgressMode,
} from "../types";
import { matchesServantSearch } from "../utils/fgoAliases";
import { resolveFgoImageUrl } from "../utils/imageUrl";

interface GachaAnalysisPageProps {
  account: ParsedAccount | null;
  servantMap: Map<number, EnrichedServant>;
  /** Full JP-inclusive servant map so Future Vision shows JP-only UP servants even in CN progress mode (R13) */
  jpServantMap?: Map<number, EnrichedServant>;
  equipMap: Map<number, MasterEquip>;
  serverMode?: ServerProgressMode;
  liveRefreshTick?: number;
  onOpenImport: () => void;
  onOpenServantDetail?: (svtId: number) => void;
}

type GachaSubTab = "history" | "live" | "future";
type ChronicleMode = "unstacked" | "first" | "last";

const JP_TO_CN_OFFSET_SEC = 365 * 86400;

function formatEstCnMonth(jpTs: number): string {
  if (!jpTs || jpTs <= 0) return "—";
  const d = new Date((jpTs + JP_TO_CN_OFFSET_SEC) * 1000);
  if (Number.isNaN(d.getTime())) return "—";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  return `约 ${y}-${m}`;
}

function prettifyJpBannerName(raw: string): string {
  return (raw || "")
    .replace(/\s+/g, " ")
    .replace(/ピックアップ召喚/g, "推荐召唤")
    .replace(/ピックアップ/g, "UP")
    .replace(/ニューイヤー/g, "新年")
    .replace(/冠位戴冠戦/g, "冠位戴冠战")
    .replace(/デスティニーオーダー召喚/g, "命运召唤")
    .replace(/福袋召喚/g, "福袋召唤")
    .replace(/サーヴァント全騎/g, "全从者")
    .replace(/開幕記念/g, "开幕纪念")
    .replace(/開幕！/g, "开幕！")
    .replace(/記念キャンペーン/g, "纪念活动")
    .replace(/期間限定/g, "期间限定")
    .replace(/日替り/g, "日替")
    .trim();
}

interface BannerDropBadge {
  svt: EnrichedServant;
  count: number;
  source: "live" | "inferred";
  timestamps: number[];
}

interface PoolRowItem {
  gachaId: number;
  num: number;
  createdAt: number;
  updatedAt: number;
  name: string;
  rawName?: string;
  gachaType: string;
  openedAt: number;
  closedAt: number;
  featuredSvtIds: number[];
  mapped: boolean;
  drops5: BannerDropBadge[];
  drops4: BannerDropBadge[];
}

interface PoolGroupItem {
  kind: "group";
  groupKey: string;
  title: string;
  gachaType: string;
  openedAt: number;
  totalPulls: number;
  drawnPoolCount: number;
  items: PoolRowItem[];
  drops5: BannerDropBadge[];
  drops4: BannerDropBadge[];
}

type PoolDisplayEntry = ({ kind: "single" } & PoolRowItem) | PoolGroupItem;

function deriveBannerSeriesKey(b: { name: string; gachaType: string; openedAt: number }): {
  key: string;
  title: string;
} | null {
  const clean = (b.name || "").replace(/\s+/g, " ").trim();
  if (!clean) return null;

  // 1. Grand Battle series (CN & JP): 「冠位戴冠战：xxx」 / 「冠位戴冠戦：xxx」
  const grandMatch = clean.match(/^(「冠位戴冠[战戦][：:][^」]+」)/);
  if (grandMatch) {
    const label = grandMatch[1].replace("戦", "战");
    return {
      key: `grand:${label}`,
      title: `${label} 系列推荐召唤`,
    };
  }

  // 2. Fukubukuro / Destiny Order series in the same month (CN & JP)
  if (
    clean.includes("福袋") ||
    clean.includes("命运召唤") ||
    clean.includes("デスティニーオーダー") ||
    b.gachaType.toLowerCase().includes("charge")
  ) {
    const d = b.openedAt > 0 ? new Date(b.openedAt * 1000) : null;
    const ym = d && !Number.isNaN(d.getTime()) ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}` : "misc";
    const ymLabel = d && !Number.isNaN(d.getTime()) ? `${d.getFullYear()}年${d.getMonth() + 1}月` : "历史";
    const isDestiny = clean.includes("命运召唤") || clean.includes("デスティニーオーダー");
    const titlePrefix = isDestiny ? "命运召唤系列" : "福袋召唤系列";
    return {
      key: `charge:${ym}:${titlePrefix}`,
      title: `${ymLabel} ${titlePrefix}`,
    };
  }

  // 3. New Year JP/CN multi-servant pickup series (e.g. ニューイヤー2027 ... / 新年2027 ...)
  const nyMatch = clean.match(/^((?:ニューイヤー|新年)\s*\d{4})/);
  if (nyMatch) {
    const tag = nyMatch[1].replace("ニューイヤー", "新年");
    return {
      key: `ny:${tag}`,
      title: `${tag} 系列推荐召唤`,
    };
  }

  // 4. Same-2-day multi-banner pickup campaigns sharing a prefix before newline / space / 「★5」 / bracket
  const dayBucket = b.openedAt > 0 ? Math.floor(b.openedAt / (86400 * 2)) : 0;
  const firstLine = (b.name || "").split(/\n/)[0].trim();
  // If banner has a newline and a shared campaign line before servant name (very common in JP all-servant campaigns)
  if (b.name.includes("\n") && firstLine.length >= 6 && dayBucket > 0) {
    const normLine = prettifyJpBannerName(firstLine);
    return {
      key: `line:${dayBucket}:${normLine}`,
      title: `${normLine}（系列）`,
    };
  }
  const prefixMatch = firstLine.match(/^(.{4,24}?)(?:\s|★|「|\(|（)/);
  if (prefixMatch && dayBucket > 0) {
    const prefix = prettifyJpBannerName(prefixMatch[1].trim());
    if (prefix.length >= 4) {
      return {
        key: `batch:${dayBucket}:${prefix}`,
        title: `${prefix} 系列推荐召唤`,
      };
    }
  }
  return null;
}

function mergeDropBadges(lists: BannerDropBadge[][]): BannerDropBadge[] {
  // Keep "live" and "inferred" sources strictly separated so inferred drops are never promoted to "live" (R08)
  const byKey = new Map<string, BannerDropBadge>();
  for (const list of lists) {
    for (const d of list) {
      const key = `${d.svt.master.id}:${d.source}`;
      const existing = byKey.get(key);
      if (existing) {
        existing.count += d.count;
        existing.timestamps.push(...d.timestamps);
      } else {
        byKey.set(key, {
          svt: d.svt,
          count: d.count,
          source: d.source,
          timestamps: [...d.timestamps],
        });
      }
    }
  }
  return Array.from(byKey.values()).sort(
    (a, b) =>
      (a.source === "live" ? 0 : 1) - (b.source === "live" ? 0 : 1) ||
      b.count - a.count ||
      a.svt.master.id - b.svt.master.id
  );
}

function isConfirmedStoneGachaType(gachaType: string | undefined): boolean {
  const low = (gachaType || "").toLowerCase();
  return (
    low === "stone" ||
    (low.includes("stone") &&
      !low.includes("charge") &&
      !low.includes("friend") &&
      !low.includes("ticket"))
  );
}

function isFriendPointGacha(gachaId: number, gachaType: string | undefined): boolean {
  if (gachaId === 1 || gachaId === 2) return true;
  return (gachaType || "").toLowerCase().includes("friend");
}

function isNonRegularStoneGacha(banner: GachaBannerInfo | undefined): boolean {
  if (!banner) return false;
  const low = (banner.gachaType || "").toLowerCase();
  if (low.includes("charge") || low.includes("ticket") || low.includes("friend")) {
    return true;
  }
  if (!low) {
    const nm = `${banner.name || ""} ${banner.rawName || ""}`;
    if (
      nm.includes("福袋") ||
      nm.includes("命运召唤") ||
      nm.includes("デスティニーオーダー")
    ) {
      return true;
    }
  }
  return false;
}

function formatDateYmd(ts: number): string {
  if (!ts || ts <= 0 || ts >= 2_000_000_000) return "—";
  const d = new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return "—";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatDateTime(ts: number): string {
  if (!ts || ts <= 0) return "—";
  const d = new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return "—";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

function gachaTypeLabel(t: string): { label: string; color: string; bg: string } {
  const low = (t || "").toLowerCase();
  if (low.includes("charge")) {
    return {
      label: "付费福袋",
      color: "var(--accent-gold)",
      bg: "var(--accent-gold-bg)",
    };
  }
  if (low.includes("ticket")) {
    return {
      label: "特殊券池",
      color: "var(--status-bond)",
      bg: "var(--status-bond-bg)",
    };
  }
  if (low.includes("stone")) {
    return {
      label: "圣晶石池",
      color: "var(--accent-cyan)",
      bg: "var(--accent-cyan-bg)",
    };
  }
  return {
    label: "历史卡池",
    color: "var(--text-secondary)",
    bg: "var(--bg-subtle)",
  };
}

/** SVG Semi-Circle Luck Gauge comparing observed 5★ rate vs official 1.0% baseline */
const LuckGaugeSvg: React.FC<{
  ratePct: number;
  label: string;
  subtitle: string;
}> = ({ ratePct, label, subtitle }) => {
  // Map 0% .. 2.0% onto 180deg semi-circle (1.0% is dead center 90deg)
  const clamped = Math.max(0, Math.min(2.0, ratePct));
  const frac = clamped / 2.0;
  const r = 64;
  const cx = 86;
  const cy = 78;
  const angleRad = Math.PI * (1 - frac);
  const needleX = cx + Math.cos(angleRad) * (r - 12);
  const needleY = cy - Math.sin(angleRad) * (r - 12);

  const verdict =
    ratePct <= 0
      ? { txt: "待统计", color: "var(--text-muted)" }
      : ratePct >= 1.25
      ? { txt: "海豹欧皇", color: "var(--accent-gold)" }
      : ratePct >= 0.92
      ? { txt: "标准正态", color: "var(--status-safe)" }
      : ratePct >= 0.72
      ? { txt: "略微偏非", color: "var(--status-warn)" }
      : { txt: "非酋护体", color: "var(--status-danger)" };

  return (
    <div className="flex flex-col items-center">
      <svg viewBox="0 0 172 102" className="w-44 h-26 overflow-visible">
        {/* Background track */}
        <path
          d={`M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`}
          fill="none"
          stroke="var(--border-subtle)"
          strokeWidth="12"
          strokeLinecap="round"
        />
        {/* Colored luck zones: red (0..0.7%), cyan (0.7..1.3%), gold (1.3..2.0%) */}
        <path
          d={`M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + Math.cos(Math.PI * 0.65) * r} ${cy - Math.sin(Math.PI * 0.65) * r}`}
          fill="none"
          stroke="var(--status-danger)"
          strokeOpacity="0.45"
          strokeWidth="12"
          strokeLinecap="round"
        />
        <path
          d={`M ${cx + Math.cos(Math.PI * 0.35) * r} ${cy - Math.sin(Math.PI * 0.35) * r} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`}
          fill="none"
          stroke="var(--accent-gold)"
          strokeOpacity="0.55"
          strokeWidth="12"
          strokeLinecap="round"
        />
        {/* Official 1.0% center tick */}
        <line
          x1={cx}
          y1={cy - r - 8}
          x2={cx}
          y2={cy - r + 7}
          stroke="var(--accent-cyan)"
          strokeWidth="2"
        />
        <text
          x={cx}
          y={cy - r - 11}
          textAnchor="middle"
          fontSize="9"
          fill="var(--accent-cyan)"
          fontWeight="600"
        >
          期望 1.0%
        </text>
        {/* Needle */}
        <line
          x1={cx}
          y1={cy}
          x2={needleX}
          y2={needleY}
          stroke={verdict.color}
          strokeWidth="3"
          strokeLinecap="round"
        />
        <circle cx={cx} cy={cy} r="5" fill={verdict.color} />
        <text
          x={cx}
          y={cy + 18}
          textAnchor="middle"
          fontSize="14"
          fontWeight="800"
          fill={verdict.color}
        >
          {ratePct > 0 ? `${ratePct.toFixed(2)}%` : "—"}
        </text>
      </svg>
      <div className="text-xs font-bold -mt-1" style={{ color: verdict.color }}>
        {verdict.txt}
      </div>
      <div className="text-[11px] text-center mt-0.5" style={{ color: "var(--text-muted)" }}>
        {label} · {subtitle}
      </div>
    </div>
  );
};

// Module-level memory caches keyed strictly by accountKey (1 latest entry per account, zero unbounded growth, R06)
const gachaAnalysisByAccountCache = new Map<string, GachaAnalysisPayload>();
const gachaBannerCache = new Map<string, GachaBannerBundle>();

export const GachaAnalysisPage: React.FC<GachaAnalysisPageProps> = ({
  account,
  servantMap,
  jpServantMap,
  equipMap,
  serverMode = "cn",
  liveRefreshTick = 0,
  onOpenImport,
  onOpenServantDetail,
}) => {
  const futureServantMap = jpServantMap ?? servantMap;
  // Historical & live banners follow the account's own server region (independent of topbar CN/JP codex toggle, R07).
  // Detect JP via sourceLabel OR presence of any jp_only owned servant; fallback to serverMode when no account is loaded.
  const accountRegion: "cn" | "jp" = useMemo(() => {
    if (!account) return serverMode === "jp" ? "jp" : "cn";
    if (account.sourceLabel?.toLowerCase().includes("fate-go.jp")) return "jp";
    for (const owned of account.ownedServants ?? []) {
      const svt = futureServantMap.get(owned.svtId);
      if (svt?.master.serverStatus === "jp_only") return "jp";
    }
    return "cn";
  }, [account, futureServantMap, serverMode]);
  const accountKey = account?.accountKey ?? "";

  const [subTab, setSubTab] = useState<GachaSubTab>("history");
  const [analysis, setAnalysis] = useState<GachaAnalysisPayload | null>(
    () => (accountKey ? gachaAnalysisByAccountCache.get(accountKey) ?? null : null)
  );
  const [loadingAnalysis, setLoadingAnalysis] = useState<boolean>(
    () => Boolean(accountKey) && !gachaAnalysisByAccountCache.has(accountKey)
  );
  const [bannerBundle, setBannerBundle] = useState<GachaBannerBundle | null>(
    () => gachaBannerCache.get(accountRegion) ?? null
  );
  const [loadingBanners, setLoadingBanners] = useState(false);
  // Dedicated JP banner bundle for the "日服未来视卡池" 3rd sub-tab (independent of topbar CN/JP mode!)
  const [jpBannerBundle, setJpBannerBundle] = useState<GachaBannerBundle | null>(
    () => gachaBannerCache.get("jp") ?? null
  );
  const [loadingJpBanners, setLoadingJpBanners] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const requestSeqRef = useRef(0);
  const bannerReqSeqRef = useRef(0);
  const jpBannerReqSeqRef = useRef(0);

  // Filters & display toggles
  const [chronicleMode, setChronicleMode] = useState<ChronicleMode>("unstacked");
  const [chronicleExpanded, setChronicleExpanded] = useState(false);
  const [poolSearch, setPoolSearch] = useState("");
  const [poolSort, setPoolSort] = useState<"recent" | "pulls">("recent");
  const [showUnpulledPools, setShowUnpulledPools] = useState(false);
  const [groupBatchSeries, setGroupBatchSeries] = useState(true);
  const [showSrDrops, setShowSrDrops] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [poolLimit, setPoolLimit] = useState(120);

  // Future Vision tab state
  const [futureSearch, setFutureSearch] = useState("");
  const [futureSort, setFutureSort] = useState<"soonest" | "latest">("soonest");
  const [futureGroupSeries, setFutureGroupSeries] = useState(true);
  const [futureExpandedGroups, setFutureExpandedGroups] = useState<Record<string, boolean>>({});
  const [futureLimit, setFutureLimit] = useState(120);

  const [livePoolFilter, setLivePoolFilter] = useState<number | "all">("all");
  const [liveRarityFilter, setLiveRarityFilter] = useState<"all" | "ssr" | "sr" | "servant">("all");
  const [liveLimit, setLiveLimit] = useState(120);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const poolSectionRef = useRef<HTMLElement | null>(null);
  const futureSectionRef = useRef<HTMLElement | null>(null);

  const loadAnalysis = async () => {
    const seq = ++requestSeqRef.current;
    const expectedKey = accountKey;
    if (!expectedKey) {
      setAnalysis(null);
      setLoadingAnalysis(false);
      return;
    }
    const cached = gachaAnalysisByAccountCache.get(expectedKey) ?? null;
    // Show cached latest for this account immediately (avoid 0-flash) while always verifying fresh DB data_version (R06)
    setAnalysis(cached);
    setLoadingAnalysis(!cached);
    try {
      const res = await invoke<GachaAnalysisPayload>("get_gacha_analysis");
      if (seq !== requestSeqRef.current) return;
      if (res.accountKey && res.accountKey !== expectedKey) return;
      gachaAnalysisByAccountCache.set(expectedKey, res);
      setAnalysis(res);
    } catch (e) {
      if (seq !== requestSeqRef.current) return;
      setStatusMsg(`读取抽卡记录失败：${String(e)}`);
    } finally {
      if (seq === requestSeqRef.current) {
        setLoadingAnalysis(false);
      }
    }
  };

  const loadBanners = async (forceRefresh = false) => {
    const seq = ++bannerReqSeqRef.current;
    const targetRegion = accountRegion;
    if (!forceRefresh && gachaBannerCache.has(targetRegion)) {
      setBannerBundle(gachaBannerCache.get(targetRegion)!);
      setLoadingBanners(false);
      return;
    }
    setLoadingBanners(true);
    try {
      const res = await invoke<GachaBannerBundle>("get_gacha_banners", {
        region: targetRegion,
        forceRefresh,
      });
      gachaBannerCache.set(targetRegion, res);
      if (seq !== bannerReqSeqRef.current) return;
      setBannerBundle(res);
      if (targetRegion === "jp") setJpBannerBundle(res);
    } catch (e) {
      if (seq !== bannerReqSeqRef.current) return;
      setStatusMsg(`卡池表加载失败：${String(e)}`);
    } finally {
      if (seq === bannerReqSeqRef.current) {
        setLoadingBanners(false);
      }
    }
  };

  const loadJpBanners = async (forceRefresh = false) => {
    const seq = ++jpBannerReqSeqRef.current;
    if (!forceRefresh && gachaBannerCache.has("jp")) {
      setJpBannerBundle(gachaBannerCache.get("jp")!);
      setLoadingJpBanners(false);
      return;
    }
    setLoadingJpBanners(true);
    try {
      const res = await invoke<GachaBannerBundle>("get_gacha_banners", {
        region: "jp",
        forceRefresh,
      });
      gachaBannerCache.set("jp", res);
      if (seq !== jpBannerReqSeqRef.current) return;
      setJpBannerBundle(res);
    } catch (e) {
      if (seq !== jpBannerReqSeqRef.current) return;
      setStatusMsg(`日服未来视卡池表加载失败：${String(e)}`);
    } finally {
      if (seq === jpBannerReqSeqRef.current) {
        setLoadingJpBanners(false);
      }
    }
  };

  // Depend directly on the `account` object reference + `liveRefreshTick` so even same-second,
  // same-servant-count reimports always re-query the backend's monotonic data_version cache (R06).
  useEffect(() => {
    void loadAnalysis();
  }, [account, liveRefreshTick]);

  // Reset live pool filter when switching accounts so stale pool IDs from another account don't persist
  useEffect(() => {
    setLivePoolFilter("all");
  }, [accountKey]);

  useEffect(() => {
    void loadBanners(false);
  }, [accountRegion]);

  // Lazily fetch JP banners when entering the Future Vision sub-tab
  useEffect(() => {
    if (subTab !== "future") return;
    void loadJpBanners(false);
  }, [subTab]);

  const bannerById = useMemo(() => {
    const m = new Map<number, GachaBannerInfo>();
    for (const b of bannerBundle?.banners ?? []) m.set(b.id, b);
    return m;
  }, [bannerBundle]);

  // Track 1: Historical Snapshot Analytics + Dual-Track Banner Drop Attribution + 3-Mode Chronicle
  const historyStats = useMemo(() => {
    const snap = analysis?.snapshot;
    const rawPools = snap?.poolCounts ?? [];
    const liveDraws = analysis?.liveDraws ?? [];

    // Collect live proxy servant draws per svtId and per gachaId (excluding Friend Point gacha)
    const liveTsBySvt = new Map<number, number[]>();
    const unconsumedLiveTsBySvt = new Map<number, number[]>();
    const liveDropsByGacha = new Map<number, { d5: Map<number, BannerDropBadge>; d4: Map<number, BannerDropBadge> }>();
    for (const d of liveDraws) {
      const b = bannerById.get(d.gachaId);
      if (isFriendPointGacha(d.gachaId, b?.gachaType)) continue;
      if (!d.isServant) continue;
      const svt = servantMap.get(d.objectId) ?? futureServantMap.get(d.objectId);
      if (!svt) continue;
      if (d.drawnAt > 0) {
        const arr = liveTsBySvt.get(d.objectId) ?? [];
        arr.push(d.drawnAt);
        liveTsBySvt.set(d.objectId, arr);
        const rem = unconsumedLiveTsBySvt.get(d.objectId) ?? [];
        rem.push(d.drawnAt);
        unconsumedLiveTsBySvt.set(d.objectId, rem);
      }
      if (svt.master.rarity === 5 || svt.master.rarity === 4) {
        let bucket = liveDropsByGacha.get(d.gachaId);
        if (!bucket) {
          bucket = { d5: new Map(), d4: new Map() };
          liveDropsByGacha.set(d.gachaId, bucket);
        }
        const targetMap = svt.master.rarity === 5 ? bucket.d5 : bucket.d4;
        const existing = targetMap.get(d.objectId);
        if (existing) {
          existing.count += 1;
          existing.timestamps.push(d.drawnAt);
        } else {
          targetMap.set(d.objectId, {
            svt,
            count: 1,
            source: "live",
            timestamps: [d.drawnAt],
          });
        }
      }
    }

    // Build drawn pools list (excluding Friend Point gacha)
    const drawnPoolMap = new Map<number, PoolRowItem>();
    for (const p of rawPools) {
      if (p.num <= 0) continue;
      const b = bannerById.get(p.gachaId);
      if (isFriendPointGacha(p.gachaId, b?.gachaType)) continue;
      const crt = p.createdAt && p.createdAt > 0 ? p.createdAt : p.updatedAt;
      const upd = p.updatedAt && p.updatedAt > 0 ? p.updatedAt : crt;
      const openedAt = b?.openedAt || crt || upd || 0;
      const closedAt = b?.closedAt || (upd > 0 ? upd + 3600 : 0);
      drawnPoolMap.set(p.gachaId, {
        gachaId: p.gachaId,
        num: p.num,
        createdAt: crt,
        updatedAt: upd,
        name: b?.name || `历史卡池 #${p.gachaId}`,
        rawName: b?.rawName,
        gachaType: b?.gachaType || "",
        openedAt,
        closedAt,
        featuredSvtIds: b?.featuredSvtIds ?? [],
        mapped: Boolean(b?.name),
        drops5: [],
        drops4: [],
      });
    }
    const drawnPools = Array.from(drawnPoolMap.values());

    // Build observable timestamps per servant (consuming matching live timestamps 1-for-1 to prevent double-counting, R08)
    const ssrRecords: {
      svt: EnrichedServant;
      getNum: number;
      firstObtainedAt: number;
      lastObtainedAt: number;
      knownTimestamps: number[];
      liveTimestamps: number[];
      unknownMergedCount: number;
    }[] = [];

    const allObservable5and4: { svt: EnrichedServant; ts: number }[] = [];
    let totalSsrCopies = 0;
    let totalSrCopies = 0;
    const uniqueSrIds = new Set<number>();
    let totalUnknownMergedSsr = 0;

    const SNAP_LIVE_DEDUP_WINDOW_SEC = 60;

    for (const acq of snap?.servantAcquisitions ?? []) {
      const svt = servantMap.get(acq.svtId) ?? futureServantMap.get(acq.svtId);
      if (!svt) continue;
      const snapTs: number[] =
        acq.copyTimestamps && acq.copyTimestamps.length > 0
          ? [...acq.copyTimestamps]
          : acq.firstObtainedAt > 0
          ? [acq.firstObtainedAt]
          : [];
      const extraLive = [...(liveTsBySvt.get(acq.svtId) ?? [])].sort((a, b) => a - b);

      // 1-for-1 consumption of live draws when merging Chronicle timestamps (preserves same-second multi-copies, R08)
      const unmatchedSnap = [...snapTs];
      const mergedTs: number[] = [...snapTs];
      for (const lts of extraLive) {
        const matchIdx = unmatchedSnap.findIndex(
          (t) => Math.abs(t - lts) <= SNAP_LIVE_DEDUP_WINDOW_SEC
        );
        if (matchIdx >= 0) {
          unmatchedSnap.splice(matchIdx, 1);
        } else {
          mergedTs.push(lts);
        }
      }
      mergedTs.sort((a, b) => a - b);
      const firstTs =
        acq.firstObtainedAt > 0
          ? acq.firstObtainedAt
          : mergedTs[0] ?? 0;
      const lastTs = mergedTs.length > 0 ? mergedTs[mergedTs.length - 1] : firstTs;

      // Only pass UNCONSUMED historical snapshot timestamps into historical banner inference (never live draws, R08)
      if (svt.master.rarity === 5 || svt.master.rarity === 4) {
        const remLive = unconsumedLiveTsBySvt.get(acq.svtId);
        for (const ts of snapTs) {
          if (ts <= 0) continue;
          if (remLive && remLive.length > 0) {
            const idx = remLive.findIndex(
              (lt) => Math.abs(lt - ts) <= SNAP_LIVE_DEDUP_WINDOW_SEC
            );
            if (idx >= 0) {
              remLive.splice(idx, 1);
              continue; // Already accurately accounted for in Track-2 liveDraws!
            }
          }
          allObservable5and4.push({ svt, ts });
        }
      }

      if (svt.master.rarity === 5) {
        const effGetNum = Math.max(acq.getNum, mergedTs.length);
        const unknownMergedCount = Math.max(0, effGetNum - mergedTs.length);
        totalSsrCopies += effGetNum;
        totalUnknownMergedSsr += unknownMergedCount;
        ssrRecords.push({
          svt,
          getNum: effGetNum,
          firstObtainedAt: firstTs,
          lastObtainedAt: lastTs,
          knownTimestamps: mergedTs,
          liveTimestamps: extraLive,
          unknownMergedCount,
        });
      } else if (svt.master.rarity === 4) {
        const effGetNum = Math.max(acq.getNum, mergedTs.length);
        totalSrCopies += effGetNum;
        if (effGetNum > 0) uniqueSrIds.add(acq.svtId);
      }
    }

    // Unique-assignment attribution of historical 5★/4★ acquisitions to drawn banners
    const inferredDropsByGacha = new Map<
      number,
      { d5: Map<number, BannerDropBadge>; d4: Map<number, BannerDropBadge> }
    >();
    const addInferred = (gid: number, svt: EnrichedServant, ts: number) => {
      let bucket = inferredDropsByGacha.get(gid);
      if (!bucket) {
        bucket = { d5: new Map(), d4: new Map() };
        inferredDropsByGacha.set(gid, bucket);
      }
      const m = svt.master.rarity === 5 ? bucket.d5 : bucket.d4;
      const ex = m.get(svt.master.id);
      if (ex) {
        ex.count += 1;
        ex.timestamps.push(ts);
      } else {
        m.set(svt.master.id, { svt, count: 1, source: "inferred", timestamps: [ts] });
      }
    };

    for (const { svt, ts } of allObservable5and4) {
      let bestPool: PoolRowItem | null = null;
      let bestScore = -Infinity;
      const candidates: PoolRowItem[] = [];
      for (const p of drawnPools) {
        const winStart = Math.min(p.openedAt || p.createdAt, p.createdAt || p.openedAt) - 300;
        const winEnd =
          Math.max(p.closedAt || p.updatedAt, p.updatedAt || p.openedAt) + 300;
        if (winStart > 0 && ts >= winStart && ts <= winEnd) {
          candidates.push(p);
        }
      }
      if (candidates.length === 0) continue;

      for (const p of candidates) {
        const isFeatured = p.featuredSvtIds.includes(svt.master.id);
        const distCrt = p.createdAt > 0 ? Math.abs(ts - p.createdAt) : Infinity;
        const distUpd = p.updatedAt > 0 ? Math.abs(ts - p.updatedAt) : Infinity;
        const minDist = Math.min(distCrt, distUpd);
        // Require either UP match, tight timestamp proximity (<= 4h to userGacha draw time), or sole active drawn banner
        if (!isFeatured && minDist > 14_400 && candidates.length > 1) continue;
        // Prefer UP match overwhelmingly, then proximity to userGacha draw time, then non-charge stone banner if tied
        let score = 0;
        if (isFeatured) score += 1_000_000;
        score += Math.max(0, 100_000 - Math.min(100_000, minDist));
        if (!p.gachaType.toLowerCase().includes("charge")) score += 500;
        score += Math.min(400, p.num);
        if (score > bestScore) {
          bestScore = score;
          bestPool = p;
        }
      }
      if (bestPool) {
        addInferred(bestPool.gachaId, svt, ts);
      }
    }

    // Attach drops to drawnPools: merge live and inferred separately so a 4★ live draw never masks historical 5★ (R08)
    for (const p of drawnPools) {
      const liveB = liveDropsByGacha.get(p.gachaId);
      const infB = inferredDropsByGacha.get(p.gachaId);
      const d5: BannerDropBadge[] = [];
      const d4: BannerDropBadge[] = [];
      if (liveB) {
        d5.push(...Array.from(liveB.d5.values()).sort((a, b) => b.count - a.count));
        d4.push(...Array.from(liveB.d4.values()).sort((a, b) => b.count - a.count));
      }
      if (infB) {
        d5.push(...Array.from(infB.d5.values()).sort((a, b) => b.count - a.count));
        d4.push(...Array.from(infB.d4.values()).sort((a, b) => b.count - a.count));
      }
      p.drops5 = d5;
      p.drops4 = d4;
    }

    const totalHistoricalPulls = drawnPools.reduce((sum, p) => sum + p.num, 0);
    const approxSq = Math.round((totalHistoricalPulls * 30) / 11);
    const estSsrRatePct =
      totalHistoricalPulls > 0 ? (totalSsrCopies / totalHistoricalPulls) * 100 : 0;
    const estSrRatePct =
      totalHistoricalPulls > 0 ? (totalSrCopies / totalHistoricalPulls) * 100 : 0;

    return {
      drawnPools,
      drawnPoolMap,
      ssrRecords,
      totalHistoricalPulls,
      approxSq,
      totalSsrCopies,
      totalUnknownMergedSsr,
      uniqueSsrCount: ssrRecords.length,
      totalSrCopies,
      uniqueSrCount: uniqueSrIds.size,
      estSsrRatePct,
      estSrRatePct,
    };
  }, [analysis?.snapshot, analysis?.liveDraws, bannerById, servantMap, futureServantMap]);

  // 3-Mode Chronicle Timeline Builder (unstacked / first / last)
  const chronicleTimeline = useMemo(() => {
    interface TimelineCard {
      key: string;
      svt: EnrichedServant;
      /** Badge count shown on avatar corner (null = hide badge, e.g. historical year-only entries in "按入手年份" mode) */
      badgeCount: number | null;
      /** Exact live-proxy-recorded pull count for this servant in this year */
      liveYearCount: number;
      totalGetNum: number;
      sortTs: number;
      yearLabel: string;
      firstObtainedAt: number;
      lastObtainedAt: number;
    }
    const byYear = new Map<string, TimelineCard[]>();

    if (chronicleMode === "unstacked") {
      // Group each servant's observable acquisition years; only display per-year ×N when live proxy recorded draws in that year
      for (const rec of historyStats.ssrRecords) {
        const tsList =
          rec.knownTimestamps.length > 0
            ? rec.knownTimestamps
            : [rec.firstObtainedAt];
        const perYear = new Map<string, number[]>();
        for (const ts of tsList) {
          const yr =
            ts > 0 ? String(new Date(ts * 1000).getFullYear()) : "早期记录";
          const arr = perYear.get(yr) ?? [];
          arr.push(ts);
          perYear.set(yr, arr);
        }
        const livePerYear = new Map<string, number>();
        for (const lts of rec.liveTimestamps) {
          const yr =
            lts > 0 ? String(new Date(lts * 1000).getFullYear()) : "早期记录";
          livePerYear.set(yr, (livePerYear.get(yr) ?? 0) + 1);
        }
        for (const [yr, tss] of perYear.entries()) {
          const liveCnt = livePerYear.get(yr) ?? 0;
          const arr = byYear.get(yr) ?? [];
          arr.push({
            key: `${yr}-${rec.svt.master.id}`,
            svt: rec.svt,
            badgeCount: liveCnt > 1 ? liveCnt : null,
            liveYearCount: liveCnt,
            totalGetNum: rec.getNum,
            sortTs: tss[0] ?? 0,
            yearLabel: yr,
            firstObtainedAt: rec.firstObtainedAt,
            lastObtainedAt: rec.lastObtainedAt,
          });
          byYear.set(yr, arr);
        }
      }
    } else {
      for (const rec of historyStats.ssrRecords) {
        const anchorTs =
          chronicleMode === "last" ? rec.lastObtainedAt : rec.firstObtainedAt;
        const yr =
          anchorTs > 0
            ? String(new Date(anchorTs * 1000).getFullYear())
            : "早期记录";
        const arr = byYear.get(yr) ?? [];
        arr.push({
          key: `${yr}-${rec.svt.master.id}`,
          svt: rec.svt,
          badgeCount: rec.getNum > 1 ? rec.getNum : null,
          liveYearCount: 0,
          totalGetNum: rec.getNum,
          sortTs: anchorTs,
          yearLabel: yr,
          firstObtainedAt: rec.firstObtainedAt,
          lastObtainedAt: rec.lastObtainedAt,
        });
        byYear.set(yr, arr);
      }
    }

    return Array.from(byYear.entries())
      .map(([year, items]) => ({
        year,
        items: items.sort((a, b) => a.sortTs - b.sortTs || a.svt.master.id - b.svt.master.id),
      }))
      .sort((a, b) => b.year.localeCompare(a.year));
  }, [historyStats.ssrRecords, chronicleMode]);

  // Combined Historical Pool List (drawn only OR + unpulled historical banners) with smart batch series folding
  const poolDisplayEntries = useMemo<PoolDisplayEntry[]>(() => {
    const nowSec = Math.floor(Date.now() / 1000);
    let sourcePools: PoolRowItem[] = historyStats.drawnPools;

    if (showUnpulledPools && bannerBundle?.banners.length) {
      const merged: PoolRowItem[] = [...historyStats.drawnPools];
      for (const b of bannerBundle.banners) {
        if (historyStats.drawnPoolMap.has(b.id)) continue;
        if (b.gachaType.toLowerCase().includes("friend")) continue;
        if (!b.openedAt || b.openedAt <= 0 || b.openedAt > nowSec + 86400) continue;
        merged.push({
          gachaId: b.id,
          num: 0,
          createdAt: 0,
          updatedAt: 0,
          name: b.name || `历史卡池 #${b.id}`,
          rawName: b.rawName,
          gachaType: b.gachaType || "",
          openedAt: b.openedAt,
          closedAt: b.closedAt || 0,
          featuredSvtIds: b.featuredSvtIds ?? [],
          mapped: true,
          drops5: [],
          drops4: [],
        });
      }
      sourcePools = merged;
    }

    const q = poolSearch.trim();
    const qLow = q.toLowerCase();
    const searched = q
      ? sourcePools.filter((p) => {
          if (p.name.toLowerCase().includes(qLow) || String(p.gachaId).includes(qLow)) return true;
          for (const sid of p.featuredSvtIds) {
            const svt = servantMap.get(sid) ?? futureServantMap.get(sid);
            if (svt && matchesServantSearch(svt.master, q)) return true;
          }
          for (const d of p.drops5) {
            if (matchesServantSearch(d.svt.master, q)) return true;
          }
          if (showSrDrops) {
            for (const d of p.drops4) {
              if (matchesServantSearch(d.svt.master, q)) return true;
            }
          }
          return false;
        })
      : sourcePools;

    const sortRows = (rows: PoolRowItem[]) =>
      [...rows].sort((a, b) =>
        poolSort === "pulls"
          ? b.num - a.num || b.openedAt - a.openedAt
          : b.openedAt - a.openedAt || b.gachaId - a.gachaId
      );

    if (!groupBatchSeries) {
      return sortRows(searched).map((p) => ({ kind: "single" as const, ...p }));
    }

    // Group同批系列池 (e.g. 戴冠战 / 同月福袋 / 同日开启 ≥3 池的系列)
    const buckets = new Map<string, { title: string; items: PoolRowItem[] }>();
    const ungrouped: PoolRowItem[] = [];

    for (const p of searched) {
      const series = deriveBannerSeriesKey(p);
      if (!series) {
        ungrouped.push(p);
        continue;
      }
      const existing = buckets.get(series.key);
      if (existing) {
        existing.items.push(p);
      } else {
        buckets.set(series.key, { title: series.title, items: [p] });
      }
    }

    const entries: PoolDisplayEntry[] = ungrouped.map((p) => ({ kind: "single", ...p }));
    for (const [groupKey, bucket] of buckets.entries()) {
      // Only fold into a series group when >= 3 banners share the series (or >= 2 for Grand/Charge when showing unpulled)
      const minFold = groupKey.startsWith("grand:") || groupKey.startsWith("charge:") ? 2 : 3;
      if (bucket.items.length < minFold) {
        for (const p of bucket.items) entries.push({ kind: "single", ...p });
      } else {
        const sortedChildren = [...bucket.items].sort(
          (a, b) =>
            (b.num > 0 ? 1 : 0) - (a.num > 0 ? 1 : 0) ||
            b.num - a.num ||
            b.openedAt - a.openedAt ||
            b.gachaId - a.gachaId
        );
        entries.push({
          kind: "group",
          groupKey,
          title: bucket.title,
          gachaType: sortedChildren[0]?.gachaType || "",
          openedAt: Math.max(...sortedChildren.map((x) => x.openedAt)),
          totalPulls: sortedChildren.reduce((s, x) => s + x.num, 0),
          drawnPoolCount: sortedChildren.filter((x) => x.num > 0).length,
          items: sortedChildren,
          drops5: mergeDropBadges(sortedChildren.map((x) => x.drops5)),
          drops4: mergeDropBadges(sortedChildren.map((x) => x.drops4)),
        });
      }
    }

    return entries.sort((a, b) => {
      const pullsA = a.kind === "group" ? a.totalPulls : a.num;
      const pullsB = b.kind === "group" ? b.totalPulls : b.num;
      if (poolSort === "pulls") {
        return pullsB - pullsA || b.openedAt - a.openedAt;
      }
      return b.openedAt - a.openedAt || pullsB - pullsA;
    });
  }, [
    historyStats.drawnPools,
    historyStats.drawnPoolMap,
    showUnpulledPools,
    bannerBundle,
    poolSearch,
    poolSort,
    groupBatchSeries,
    showSrDrops,
    servantMap,
    futureServantMap,
  ]);

  const totalMatchingPoolCount = useMemo(
    () =>
      poolDisplayEntries.reduce(
        (sum, e) => sum + (e.kind === "group" ? e.items.length : 1),
        0
      ),
    [poolDisplayEntries]
  );

  // Track 3: JP Future Vision Banners (approx. JP openedAt within last ~1 year -> upcoming CN banners)
  const futureDisplayEntries = useMemo<PoolDisplayEntry[]>(() => {
    const banners = jpBannerBundle?.banners ?? [];
    if (banners.length === 0) return [];
    const nowSec = Math.floor(Date.now() / 1000);
    // CN lags JP by ~365 days; include JP banners from ~375 days ago up to latest JP banners
    const cutoffSec = nowSec - 375 * 86400;
    const rawFuture: PoolRowItem[] = [];
    for (const b of banners) {
      if (b.gachaType.toLowerCase().includes("friend")) continue;
      if (!b.openedAt || b.openedAt < cutoffSec) continue;
      rawFuture.push({
        gachaId: b.id,
        num: 0,
        createdAt: 0,
        updatedAt: 0,
        name: b.name || `日服卡池 #${b.id}`,
        rawName: b.rawName,
        gachaType: b.gachaType || "",
        openedAt: b.openedAt,
        closedAt: b.closedAt || 0,
        featuredSvtIds: b.featuredSvtIds ?? [],
        mapped: true,
        drops5: [],
        drops4: [],
      });
    }

    const q = futureSearch.trim();
    const qLow = q.toLowerCase();
    const searched = q
      ? rawFuture.filter((p) => {
          const pretty = prettifyJpBannerName(p.name).toLowerCase();
          const rawLow = (p.rawName || "").toLowerCase();
          if (
            p.name.toLowerCase().includes(qLow) ||
            pretty.includes(qLow) ||
            rawLow.includes(qLow) ||
            String(p.gachaId).includes(qLow)
          ) {
            return true;
          }
          for (const sid of p.featuredSvtIds) {
            const svt = futureServantMap.get(sid);
            if (svt && matchesServantSearch(svt.master, q)) return true;
          }
          return false;
        })
      : rawFuture;

    const sortRows = (rows: PoolRowItem[]) =>
      [...rows].sort((a, b) =>
        futureSort === "soonest"
          ? a.openedAt - b.openedAt || a.gachaId - b.gachaId
          : b.openedAt - a.openedAt || b.gachaId - a.gachaId
      );

    if (!futureGroupSeries) {
      return sortRows(searched).map((p) => ({ kind: "single" as const, ...p }));
    }

    const buckets = new Map<string, { title: string; items: PoolRowItem[] }>();
    const ungrouped: PoolRowItem[] = [];
    for (const p of searched) {
      const series = deriveBannerSeriesKey(p);
      if (!series) {
        ungrouped.push(p);
        continue;
      }
      const ex = buckets.get(series.key);
      if (ex) ex.items.push(p);
      else buckets.set(series.key, { title: series.title, items: [p] });
    }

    const entries: PoolDisplayEntry[] = ungrouped.map((p) => ({ kind: "single", ...p }));
    for (const [groupKey, bucket] of buckets.entries()) {
      const minFold = groupKey.startsWith("grand:") || groupKey.startsWith("charge:") ? 2 : 3;
      if (bucket.items.length < minFold) {
        for (const p of bucket.items) entries.push({ kind: "single", ...p });
      } else {
        const sortedChildren = sortRows(bucket.items);
        entries.push({
          kind: "group",
          groupKey,
          title: bucket.title,
          gachaType: sortedChildren[0]?.gachaType || "",
          openedAt:
            futureSort === "soonest"
              ? Math.min(...sortedChildren.map((x) => x.openedAt))
              : Math.max(...sortedChildren.map((x) => x.openedAt)),
          totalPulls: 0,
          drawnPoolCount: 0,
          items: sortedChildren,
          drops5: [],
          drops4: [],
        });
      }
    }

    return entries.sort((a, b) =>
      futureSort === "soonest" ? a.openedAt - b.openedAt : b.openedAt - a.openedAt
    );
  }, [jpBannerBundle, futureSearch, futureSort, futureGroupSeries, futureServantMap]);

  const totalFutureBannerCount = useMemo(
    () =>
      futureDisplayEntries.reduce(
        (sum, e) => sum + (e.kind === "group" ? e.items.length : 1),
        0
      ),
    [futureDisplayEntries]
  );

  // Track 2: Live Recorded Per-Pull Analytics (strictly filters Friend Point pools & only counts confirmed stone pools for pure-SQ rate, R07)
  const liveStats = useMemo(() => {
    const rawDraws = analysis?.liveDraws ?? [];
    const draws = rawDraws.filter((d) => {
      const b = bannerById.get(d.gachaId);
      return !isFriendPointGacha(d.gachaId, b?.gachaType);
    });
    let ssrServantCount = 0;
    let srServantCount = 0;
    let ssrCeCount = 0;
    let upSsrCount = 0;
    let offRateSsrCount = 0;
    let sinceLastSsr = 0;

    const ssrIntervals: {
      drawIndex: number;
      pullsUsed: number;
      svtId: number;
      svtName: string;
      face: string;
      gachaId: number;
      bannerName: string;
      drawnAt: number;
      isUp: boolean | null;
    }[] = [];

    const poolIdSet = new Set<number>();

    draws.forEach((d, idx) => {
      poolIdSet.add(d.gachaId);
      const b = bannerById.get(d.gachaId);
      const isRegularStone = !isNonRegularStoneGacha(b);
      if (isRegularStone) {
        sinceLastSsr += 1;
      }
      if (d.isServant) {
        const svt = servantMap.get(d.objectId) ?? futureServantMap.get(d.objectId);
        const rarity = svt?.master.rarity ?? 0;
        if (rarity === 5) {
          ssrServantCount += 1;
          if (isRegularStone) {
            const featured = b?.featuredSvtIds ?? [];
            const isUp =
              featured.length > 0 ? featured.includes(d.objectId) : null;
            if (isUp === true) upSsrCount += 1;
            else if (isUp === false) offRateSsrCount += 1;
            ssrIntervals.push({
              drawIndex: idx + 1,
              pullsUsed: sinceLastSsr,
              svtId: d.objectId,
              svtName: svt?.master.name ?? `从者 #${d.objectId}`,
              face: svt?.master.face ?? "",
              gachaId: d.gachaId,
              bannerName: b?.name ?? `卡池 #${d.gachaId}`,
              drawnAt: d.drawnAt,
              isUp,
            });
            sinceLastSsr = 0;
          }
        } else if (rarity === 4) {
          srServantCount += 1;
        }
      } else {
        const ce = equipMap.get(d.objectId);
        if ((ce?.rarity ?? 0) === 5) ssrCeCount += 1;
      }
    });

    const totalLivePulls = draws.length;
    // Pure Saint Quartz pool stats: ONLY accept positively confirmed `stone` banners (excludes FP, chargeStone, ticket, unknown/loading, R07)
    let stoneLivePulls = 0;
    let stoneLiveSsr = 0;
    for (const d of draws) {
      const b = bannerById.get(d.gachaId);
      if (!b || !isConfirmedStoneGachaType(b.gachaType)) continue;
      stoneLivePulls += 1;
      const svt = servantMap.get(d.objectId) ?? futureServantMap.get(d.objectId);
      if (d.isServant && (svt?.master.rarity ?? 0) === 5) {
        stoneLiveSsr += 1;
      }
    }
    const liveSsrRatePct =
      stoneLivePulls >= 50
        ? (stoneLiveSsr / stoneLivePulls) * 100
        : totalLivePulls > 0
        ? (ssrServantCount / totalLivePulls) * 100
        : 0;
    const avgPullsPerSsr =
      ssrIntervals.length > 0
        ? Math.round(
            ssrIntervals.reduce((s, x) => s + x.pullsUsed, 0) / ssrIntervals.length
          )
        : 0;
    const upRatePct =
      upSsrCount + offRateSsrCount > 0
        ? Math.round((upSsrCount / (upSsrCount + offRateSsrCount)) * 100)
        : null;

    return {
      totalLivePulls,
      stoneLivePulls,
      ssrServantCount,
      srServantCount,
      ssrCeCount,
      upSsrCount,
      offRateSsrCount,
      upRatePct,
      sinceLastSsr,
      liveSsrRatePct,
      avgPullsPerSsr,
      ssrIntervals,
      poolIds: Array.from(poolIdSet),
    };
  }, [analysis?.liveDraws, servantMap, futureServantMap, equipMap, bannerById]);

  const filteredLiveDraws = useMemo(() => {
    const draws = [...(analysis?.liveDraws ?? [])].reverse();
    return draws.filter((d) => {
      const b = bannerById.get(d.gachaId);
      if (isFriendPointGacha(d.gachaId, b?.gachaType)) return false;
      if (livePoolFilter !== "all" && d.gachaId !== livePoolFilter) return false;
      if (liveRarityFilter === "servant" && !d.isServant) return false;
      if (liveRarityFilter === "ssr") {
        const r = d.isServant
          ? (servantMap.get(d.objectId) ?? futureServantMap.get(d.objectId))?.master.rarity ?? 0
          : equipMap.get(d.objectId)?.rarity ?? 0;
        return r === 5;
      }
      if (liveRarityFilter === "sr") {
        const r = d.isServant
          ? (servantMap.get(d.objectId) ?? futureServantMap.get(d.objectId))?.master.rarity ?? 0
          : equipMap.get(d.objectId)?.rarity ?? 0;
        return r === 4;
      }
      return true;
    });
  }, [analysis?.liveDraws, bannerById, livePoolFilter, liveRarityFilter, servantMap, futureServantMap, equipMap]);

  const handleExportJson = async () => {
    try {
      const jsonText = await invoke<string>("export_gacha_draws_json");
      const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `fgo-gacha-${account?.userInfo.name || "backup"}-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setStatusMsg("已导出抽卡分析 JSON 备份文件");
    } catch (e) {
      setStatusMsg(`导出失败：${String(e)}`);
    }
  };

  const handleImportJsonFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !account) return;
    const targetKey = account.accountKey;
    const targetName = account.userInfo.name || targetKey;
    try {
      const text = await file.text();
      // Pre-validate accountKey ownership on frontend before invoking Rust (R02)
      const parsed = JSON.parse(text) as unknown;
      if (Array.isArray(parsed)) {
        const ok = window.confirm(
          `该备份为旧版数组格式（不含账号归属标识），共 ${parsed.length} 条记录。\n确认要将其导入到当前账号「${targetName}」(${targetKey}) 吗？`
        );
        if (!ok) return;
      } else if (parsed && typeof parsed === "object" && "liveDraws" in parsed) {
        const srcKey = String((parsed as { accountKey?: string }).accountKey ?? "").trim();
        if (srcKey && srcKey !== targetKey) {
          setStatusMsg(
            `导入已拒绝：该备份归属账号「${srcKey}」，与当前账号「${targetName}」(${targetKey}) 不一致，请先切换到对应账号。`
          );
          return;
        }
      }
      const added = await invoke<number>("import_gacha_draws_json", {
        jsonText: text,
        expectedAccountKey: targetKey,
      });
      await loadAnalysis();
      setStatusMsg(`成功导入并去重合并 ${added} 条实时抽卡记录（目标账号：${targetName}）`);
    } catch (err) {
      setStatusMsg(`导入失败：${String(err)}`);
    }
  };

  if (!account) {
    return (
      <div className="rounded-2xl chaldea-panel p-10 text-center space-y-3">
        <Ticket className="w-10 h-10 mx-auto" style={{ color: "var(--accent-gold)" }} />
        <h2 className="text-base font-bold" style={{ color: "var(--text-primary)" }}>
          尚未同步御主账号数据
        </h2>
        <p className="text-xs max-w-md mx-auto" style={{ color: "var(--text-secondary)" }}>
          导入一次 FGO 登录抓包即可立即还原建号以来的历史全卡池抽数与五星入手编年史；开启内置代理后还将自动沉淀今后每一抽的逐抽明细与保底曲线。
        </p>
        <button
          type="button"
          onClick={onOpenImport}
          className="px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer"
          style={{
            background: "var(--accent-gold)",
            color: "var(--accent-gold-ink)",
          }}
        >
          立即同步账号数据
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Hero Banner + Dual-Track KPIs */}
      <section className="relative overflow-hidden rounded-2xl chaldea-panel p-5">
        {/* Subtle Chaldea Astrolabe SVG Watermark (4% opacity) */}
        <svg
          aria-hidden="true"
          viewBox="0 0 260 260"
          className="pointer-events-none absolute -right-10 -top-10 w-64 h-64 opacity-[0.06]"
        >
          <g fill="none" stroke="var(--accent-gold)" strokeWidth="1.2">
            <circle cx="130" cy="130" r="110" />
            <circle cx="130" cy="130" r="78" strokeDasharray="5 5" />
            <circle cx="130" cy="130" r="44" />
            <path d="M130 10v240M10 130h240M45 45l170 170M215 45L45 215" />
          </g>
        </svg>

        <div className="relative flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Ticket className="w-5 h-5" style={{ color: "var(--accent-gold)" }} />
              <h2 className="text-base font-bold" style={{ color: "var(--text-primary)" }}>
                双轨召唤分析 · {account.userInfo.name}
              </h2>
              <span
                className="text-[11px] px-2 py-0.5 rounded-full font-medium"
                style={{
                  background: "var(--accent-cyan-bg)",
                  color: "var(--accent-cyan)",
                }}
              >
                登录包全史 + 代理实时逐抽
              </span>
            </div>
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              轨一自动从本地登录包还原全历史卡池抽数与五星时间轴；轨二在开启内置代理（含轻量模式）时静默记录今后每次召唤的逐抽明细、UP 歪率与水位曲线。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <button
              type="button"
              disabled={loadingBanners}
              onClick={() => loadBanners(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border font-medium cursor-pointer hover:bg-[var(--bg-control-hover)] disabled:opacity-50"
              style={{
                background: "var(--bg-control)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingBanners ? "animate-spin" : ""}`} />
              {loadingBanners ? "同步卡池表..." : `卡池表 (${bannerBundle?.banners.length ?? 0})`}
            </button>
            <button
              type="button"
              onClick={handleExportJson}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border font-medium cursor-pointer hover:bg-[var(--bg-control-hover)]"
              style={{
                background: "var(--bg-control)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              <Download className="w-3.5 h-3.5" style={{ color: "var(--accent-gold)" }} />
              导出备份
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border font-medium cursor-pointer hover:bg-[var(--bg-control-hover)]"
              style={{
                background: "var(--bg-control)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              <Upload className="w-3.5 h-3.5" style={{ color: "var(--accent-cyan)" }} />
              恢复记录
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={handleImportJsonFile}
            />
          </div>
        </div>

        {/* 5 Summary KPI Cards */}
        <div className="relative grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 mt-4">
          <div className="rounded-xl border chaldea-lift p-2.5 sm:p-3 min-w-0" style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)" }}>
            <div className="text-[11px] leading-snug" style={{ color: "var(--text-muted)" }}>历史非友情池累计抽数</div>
            <div className="text-lg xl:text-xl font-extrabold tabular-nums mt-0.5 leading-tight" style={{ color: "var(--accent-gold)" }}>
              {historyStats.totalHistoricalPulls.toLocaleString()}
              <span className="text-xs font-normal ml-1" style={{ color: "var(--text-secondary)" }}>抽</span>
            </div>
            <div className="text-[11px] leading-snug tabular-nums mt-0.5" style={{ color: "var(--text-secondary)" }}>
              共 {historyStats.drawnPools.length} 池 · 约 {historyStats.approxSq.toLocaleString()} 圣晶石
            </div>
          </div>

          <div className="rounded-xl border chaldea-lift p-2.5 sm:p-3 min-w-0" style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)" }}>
            <div className="text-[11px] leading-snug" style={{ color: "var(--text-muted)" }}>全生命周期五星获取（含变还）</div>
            <div className="text-lg xl:text-xl font-extrabold tabular-nums mt-0.5 leading-tight" style={{ color: "var(--text-primary)" }}>
              {historyStats.totalSsrCopies}
              <span className="text-xs font-normal ml-1" style={{ color: "var(--text-secondary)" }}>
                骑 ({historyStats.uniqueSsrCount} 种)
              </span>
            </div>
            <div className="text-[11px] leading-snug tabular-nums mt-0.5" style={{ color: "var(--text-secondary)" }}>
              估算率 {historyStats.estSsrRatePct > 0 ? `${historyStats.estSsrRatePct.toFixed(2)}%` : "—"}（含福袋/自选）
            </div>
          </div>

          <div className="rounded-xl border chaldea-lift p-2.5 sm:p-3 min-w-0" style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)" }}>
            <div className="text-[11px] leading-snug" style={{ color: "var(--text-muted)" }}>全生命周期四星获取（含变还）</div>
            <div className="text-lg xl:text-xl font-extrabold tabular-nums mt-0.5 leading-tight" style={{ color: "var(--text-primary)" }}>
              {historyStats.totalSrCopies.toLocaleString()}
              <span className="text-xs font-normal ml-1" style={{ color: "var(--text-secondary)" }}>
                骑 ({historyStats.uniqueSrCount} 种)
              </span>
            </div>
            <div className="text-[11px] leading-snug tabular-nums mt-0.5" style={{ color: "var(--text-secondary)" }}>
              估算率 {historyStats.estSrRatePct > 0 ? `${historyStats.estSrRatePct.toFixed(2)}%` : "—"}（含赠送/自选）
            </div>
          </div>

          <div className="rounded-xl border chaldea-lift p-2.5 sm:p-3 min-w-0" style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)" }}>
            <div className="text-[11px] leading-snug" style={{ color: "var(--text-muted)" }}>实时代理已录逐抽明细</div>
            <div className="text-lg xl:text-xl font-extrabold tabular-nums mt-0.5 leading-tight" style={{ color: "var(--accent-cyan)" }}>
              {liveStats.totalLivePulls.toLocaleString()}
              <span className="text-xs font-normal ml-1" style={{ color: "var(--text-secondary)" }}>抽</span>
            </div>
            <div className="text-[11px] leading-snug tabular-nums mt-0.5" style={{ color: "var(--text-secondary)" }}>
              五星 {liveStats.ssrServantCount} · 四星 {liveStats.srServantCount} · 距上个五星已垫 {liveStats.sinceLastSsr} 抽
            </div>
          </div>

          <div className="rounded-xl border chaldea-lift p-2.5 sm:p-3 min-w-0 col-span-2 sm:col-span-1" style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)" }}>
            <div className="text-[11px] leading-snug" style={{ color: "var(--text-muted)" }}>实时记录平均出货 / UP 率</div>
            <div className="text-lg xl:text-xl font-extrabold tabular-nums mt-0.5 leading-tight" style={{ color: "var(--status-safe)" }}>
              {liveStats.avgPullsPerSsr > 0 ? `${liveStats.avgPullsPerSsr} 抽/金` : "待记录"}
            </div>
            <div className="text-[11px] leading-snug tabular-nums mt-0.5" style={{ color: "var(--text-secondary)" }}>
              {liveStats.upRatePct !== null
                ? `UP 率 ${liveStats.upRatePct}% (${liveStats.upSsrCount} UP / ${liveStats.offRateSsrCount} 歪)`
                : "开启代理后抽卡即自动统计"}
            </div>
          </div>
        </div>

        {statusMsg && (
          <div className="mt-3 text-xs px-3 py-1.5 rounded-lg inline-flex items-center gap-2" style={{ background: "var(--accent-gold-bg)", color: "var(--accent-gold)" }}>
            <span>{statusMsg}</span>
            <button type="button" onClick={() => setStatusMsg(null)} className="underline cursor-pointer">关闭</button>
          </div>
        )}
      </section>

      {/* Dual-Track Sub-Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className="inline-flex rounded-xl border chaldea-divider p-1 text-sm"
          style={{ background: "var(--bg-control)" }}
        >
          <button
            type="button"
            onClick={() => setSubTab("history")}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg font-medium transition-colors cursor-pointer"
            style={
              subTab === "history"
                ? {
                    background: "var(--accent-gold-bg)",
                    color: "var(--accent-gold)",
                    fontWeight: 600,
                  }
                : { color: "var(--text-secondary)" }
            }
          >
            <History className="w-4 h-4" />
            历史卡池总览 & 五星编年史 ({historyStats.drawnPools.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab("live")}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg font-medium transition-colors cursor-pointer"
            style={
              subTab === "live"
                ? {
                    background: "var(--accent-cyan-bg)",
                    color: "var(--accent-cyan)",
                    fontWeight: 600,
                  }
                : { color: "var(--text-secondary)" }
            }
          >
            <Radio className="w-4 h-4" />
            实时逐抽流水 & 水位曲线 ({liveStats.totalLivePulls})
          </button>
          <button
            type="button"
            onClick={() => setSubTab("future")}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg font-medium transition-colors cursor-pointer"
            style={
              subTab === "future"
                ? {
                    background: "var(--accent-gold-bg)",
                    color: "var(--accent-gold)",
                    fontWeight: 600,
                  }
                : { color: "var(--text-secondary)" }
            }
          >
            <Compass className="w-4 h-4" />
            日服未来视卡池{totalFutureBannerCount > 0 ? ` (${totalFutureBannerCount})` : ""}
          </button>
        </div>
      </div>

      {/* TRACK 1: Historical Snapshot */}
      {subTab === "history" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            {/* Left 4 cols: SVG Luck Gauge */}
            <section className="xl:col-span-4 rounded-2xl chaldea-panel chaldea-lift p-5 flex flex-col items-center justify-center gap-3">
              <h3 className="text-sm font-bold self-start flex items-center gap-1.5" style={{ color: "var(--accent-gold)" }}>
                <Activity className="w-4 h-4" />
                综合出货欧非仪表盘
              </h3>
              <LuckGaugeSvg
                ratePct={
                  liveStats.stoneLivePulls >= 50
                    ? liveStats.liveSsrRatePct
                    : historyStats.estSsrRatePct
                }
                label={
                  liveStats.stoneLivePulls >= 50
                    ? "基于实时代理纯圣晶石池逐抽"
                    : "基于全历史登录包估算"
                }
                subtitle="五星理论期望 1.00% (UP 0.80%)"
              />
              <p className="text-[11px] leading-relaxed text-center px-2" style={{ color: "var(--text-muted)" }}>
                注：登录包历史图鉴（轨一）服务端不区分从者来源，估算值会包含福袋必得与自选五星；挂代理累计 50 抽纯圣晶石池后（轨二）将自动切换为精确统计，天然忽略自选/赠送与付费福袋。
              </p>
            </section>

            {/* Right 8 cols: Chaldea 5★ Acquisition Chronicle Timeline (3 Modes, zero layout shift) */}
            <section className="xl:col-span-8 rounded-2xl chaldea-panel chaldea-lift p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold flex items-center gap-1.5" style={{ color: "var(--text-primary)" }}>
                    <Calendar className="w-4 h-4" style={{ color: "var(--accent-gold)" }} />
                    迦勒底五星入手编年史 ({historyStats.uniqueSsrCount} 位)
                  </h3>
                  <span
                    title={`「按入手年份」模式仅展示各年入手过的五星从者（历史已喂宝具的补宝因游戏服务端不保留独立时间，不标当年 ×N；今后代理实录的逐抽补宝将精确标注当年 ×N）。「按首次入队 / 按最后入队」模式展示账号累计总骑数。${
                      historyStats.totalUnknownMergedSsr > 0
                        ? `\n当前账号共有 ${historyStats.totalUnknownMergedSsr} 骑历史已喂宝具补宝无独立日期。`
                        : ""
                    }`}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] cursor-help"
                    style={{
                      background: "var(--bg-control)",
                      color: "var(--text-muted)",
                    }}
                  >
                    <Info className="w-3 h-3" />
                    说明
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div
                    className="inline-flex rounded-lg border p-0.5 text-[11px]"
                    style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)" }}
                  >
                    {(
                      [
                        ["unstacked", "按入手年份"],
                        ["first", "按首次入队"],
                        ["last", "按最后入队"],
                      ] as const
                    ).map(([mode, lbl]) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setChronicleMode(mode)}
                        className="px-2.5 py-0.5 rounded-md font-medium cursor-pointer transition-colors"
                        style={
                          chronicleMode === mode
                            ? { background: "var(--accent-gold-bg)", color: "var(--accent-gold)" }
                            : { color: "var(--text-secondary)" }
                        }
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {chronicleTimeline.length === 0 ? (
                <div className="text-xs py-10 text-center" style={{ color: "var(--text-muted)" }}>
                  {loadingAnalysis
                    ? "正在读取历史召唤记录..."
                    : analysis?.snapshot.hasRawPacket
                    ? "当前账号暂无五星从者入手时间记录。"
                    : "当前账号缺少原始登录抓包缓存，请重新同步一次抓包即可解锁全部历史抽卡与编年史。"}
                </div>
              ) : (
                <>
                  {/* Natural page-flow timeline (no nested scrollbar hijacking!) */}
                  <div className="space-y-3">
                    {(chronicleExpanded ? chronicleTimeline : chronicleTimeline.slice(0, 3)).map(({ year, items }) => {
                      const totalCopiesInGroup = items.reduce((s, x) => s + x.totalGetNum, 0);
                      const liveTotalInYear = items.reduce((s, x) => s + x.liveYearCount, 0);
                      return (
                        <div key={year} className="relative pl-5 border-l-2" style={{ borderColor: "var(--accent-gold-border)" }}>
                          <span
                            className="absolute -left-[7px] top-1 w-3 h-3 rounded-full border-2"
                            style={{
                              background: "var(--accent-gold)",
                              borderColor: "var(--bg-panel-solid)",
                            }}
                          />
                          <div className="flex items-center gap-2 mb-1.5">
                            <span className="text-xs font-extrabold tabular-nums" style={{ color: "var(--accent-gold)" }}>
                              {year}
                            </span>
                            <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                              {chronicleMode === "unstacked"
                                ? liveTotalInYear > 0
                                  ? `入手 ${items.length} 位五星（代理实录 ${liveTotalInYear} 骑）`
                                  : `入手 ${items.length} 位五星`
                                : chronicleMode === "last"
                                ? `最近入队 ${items.length} 位（累计 ${totalCopiesInGroup} 骑）`
                                : `首次入手 ${items.length} 位新五星（累计 ${totalCopiesInGroup} 骑）`}
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {items.map((rec) => {
                              const tipLines = [
                                rec.svt.master.name,
                                `首次入队：${formatDateYmd(rec.firstObtainedAt)}`,
                              ];
                              if (rec.lastObtainedAt > rec.firstObtainedAt) {
                                tipLines.push(`最近记录：${formatDateYmd(rec.lastObtainedAt)}`);
                              }
                              if (chronicleMode === "unstacked" && rec.liveYearCount > 0) {
                                tipLines.push(`${year} 年代理实录：${rec.liveYearCount} 骑`);
                              }
                              tipLines.push(`账号累计获取：${rec.totalGetNum} 骑`);
                              return (
                                <button
                                  key={rec.key}
                                  type="button"
                                  onClick={() => onOpenServantDetail?.(rec.svt.master.id)}
                                  title={tipLines.join("\n")}
                                  className="relative group rounded-lg overflow-hidden border w-10 h-10 shrink-0 cursor-pointer hover:scale-105 transition-transform"
                                  style={{ borderColor: "var(--rarity-5)" }}
                                >
                                  <img
                                    src={resolveFgoImageUrl(rec.svt.master.face)}
                                    alt={rec.svt.master.name}
                                    loading="lazy"
                                    className="w-full h-full object-cover"
                                  />
                                  {rec.badgeCount !== null && (
                                    <span className="absolute bottom-0 right-0 px-1 text-[9px] font-bold bg-black/80 text-amber-300 leading-tight rounded-tl">
                                      ×{rec.badgeCount}
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {chronicleTimeline.length > 3 && (
                    <div className="pt-1 flex justify-center">
                      <button
                        type="button"
                        onClick={() => setChronicleExpanded((v) => !v)}
                        className="inline-flex items-center gap-1 px-3 py-1 rounded-lg border text-xs font-medium cursor-pointer hover:bg-[var(--bg-subtle)]"
                        style={{
                          background: "var(--bg-control)",
                          borderColor: "var(--border-subtle)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {chronicleExpanded ? (
                          <>收起为近 3 年</>
                        ) : (
                          <>展开全部 {chronicleTimeline.length} 个年份</>
                        )}
                      </button>
                    </div>
                  )}
                </>
              )}
            </section>
          </div>

          {/* Historical Pool Roll Counts List (single page scroll, sticky toolbar with Scheme B ↑清单顶部, alias search + × clear) */}
          <section ref={poolSectionRef} className="rounded-2xl chaldea-panel scroll-mt-2">
            <div
              className="sticky top-0 z-20 px-5 py-3.5 rounded-t-2xl border-b chaldea-divider flex flex-wrap items-center justify-between gap-2 backdrop-blur-md"
              style={{ background: "var(--bg-panel-solid)" }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-bold flex items-center gap-1.5" style={{ color: "var(--text-primary)" }}>
                  <Sparkles className="w-4 h-4" style={{ color: "var(--accent-gold)" }} />
                  {showUnpulledPools ? "历史全部卡池清单" : "历史全部抽过卡池清单"} ({totalMatchingPoolCount})
                </h3>
                {groupBatchSeries && poolDisplayEntries.length < totalMatchingPoolCount && (
                  <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                    已折叠为 {poolDisplayEntries.length} 行
                  </span>
                )}
                <span
                  title={"历史出货记录说明：\n• 未挂代理前的历史卡池出货是通过「从者首次入队 / 仓库副卡时间」与「卡池开放及抽卡时间窗」近似匹配推算的，时间准确度有限（同日抽多池、自选/赠送领取、或历史已喂宝具的补宝均无法精确还原，故不标 ×N）。\n• 头像左上角带绿点的条目为开启代理后的逐抽精确记录，会显示精确 ×N。"}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] cursor-help"
                  style={{
                    background: "var(--bg-control)",
                    color: "var(--text-muted)",
                  }}
                >
                  <Info className="w-3 h-3" />
                  出货说明
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <label
                  className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border cursor-pointer select-none"
                  style={{
                    background: showUnpulledPools ? "var(--accent-cyan-bg)" : "var(--bg-control)",
                    borderColor: showUnpulledPools ? "var(--accent-cyan-border)" : "var(--border-subtle)",
                    color: showUnpulledPools ? "var(--accent-cyan)" : "var(--text-secondary)",
                  }}
                  title="勾选后展示未抽过的历史卡池（默认隐藏）"
                >
                  <input
                    type="checkbox"
                    checked={showUnpulledPools}
                    onChange={(e) => {
                      setShowUnpulledPools(e.target.checked);
                      setPoolLimit(120);
                    }}
                    className="accent-[var(--accent-cyan)]"
                  />
                  显示未抽卡池
                </label>

                <label
                  className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border cursor-pointer select-none"
                  style={{
                    background: groupBatchSeries ? "var(--accent-gold-bg)" : "var(--bg-control)",
                    borderColor: groupBatchSeries ? "var(--accent-gold-border)" : "var(--border-subtle)",
                    color: groupBatchSeries ? "var(--accent-gold)" : "var(--text-secondary)",
                  }}
                  title="将戴冠战、同月福袋、同批多池日替自动折叠为 1 行，点击可展开"
                >
                  <input
                    type="checkbox"
                    checked={groupBatchSeries}
                    onChange={(e) => setGroupBatchSeries(e.target.checked)}
                    className="accent-[var(--accent-gold)]"
                  />
                  <Layers className="w-3.5 h-3.5" />
                  折叠同批系列
                </label>

                <label
                  className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border cursor-pointer select-none"
                  style={{
                    background: showSrDrops ? "var(--accent-cyan-bg)" : "var(--bg-control)",
                    borderColor: showSrDrops ? "var(--accent-cyan-border)" : "var(--border-subtle)",
                    color: showSrDrops ? "var(--accent-cyan)" : "var(--text-secondary)",
                  }}
                  title="在出货记录列同时显示 4★ 从者（默认仅显示 5★）"
                >
                  <input
                    type="checkbox"
                    checked={showSrDrops}
                    onChange={(e) => setShowSrDrops(e.target.checked)}
                    className="accent-[var(--accent-cyan)]"
                  />
                  显示 4★ 出货
                </label>

                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute left-2.5 top-2 pointer-events-none" style={{ color: "var(--text-muted)" }} />
                  <input
                    type="text"
                    value={poolSearch}
                    onChange={(e) => {
                      setPoolSearch(e.target.value);
                      setPoolLimit(120);
                    }}
                    placeholder="搜卡池 / 绰号黑话 / ID..."
                    className="rounded-lg chaldea-input pl-8 pr-7 py-1.5 text-xs w-48"
                  />
                  {poolSearch && (
                    <button
                      type="button"
                      onClick={() => {
                        setPoolSearch("");
                        setPoolLimit(120);
                      }}
                      aria-label="清空搜索"
                      className="absolute right-2 top-1.5 p-0.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
                      style={{ color: "var(--text-muted)" }}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                <div
                  className="inline-flex rounded-lg border p-0.5"
                  style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)" }}
                >
                  <button
                    type="button"
                    onClick={() => setPoolSort("recent")}
                    className="px-2.5 py-1 rounded-md font-medium cursor-pointer"
                    style={
                      poolSort === "recent"
                        ? { background: "var(--accent-gold-bg)", color: "var(--accent-gold)" }
                        : { color: "var(--text-secondary)" }
                    }
                  >
                    按时间
                  </button>
                  <button
                    type="button"
                    onClick={() => setPoolSort("pulls")}
                    className="px-2.5 py-1 rounded-md font-medium cursor-pointer"
                    style={
                      poolSort === "pulls"
                        ? { background: "var(--accent-gold-bg)", color: "var(--accent-gold)" }
                        : { color: "var(--text-secondary)" }
                    }
                  >
                    按抽数
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => poolSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
                  title="快速回到卡池清单第一行"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border font-medium cursor-pointer hover:bg-[var(--bg-subtle)]"
                  style={{
                    background: "var(--bg-control)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                  清单顶部
                </button>
              </div>
            </div>

            <div className="p-5 pt-3 space-y-3">
            {poolDisplayEntries.length === 0 ? (
              <div className="text-xs py-10 text-center" style={{ color: "var(--text-muted)" }}>
                {loadingAnalysis
                  ? "正在加载历史卡池清单..."
                  : analysis?.snapshot.hasRawPacket
                  ? "未匹配到符合条件的历史卡池记录。"
                  : "当前缓存账号未保存原始抓包（raw_packet），请通过「同步数据」重新导入一次登录包即可解析全部历史卡池。"}
              </div>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs tabular-nums">
                    <thead>
                      <tr
                        className="border-b chaldea-divider"
                        style={{ background: "var(--bg-control)", color: "var(--text-secondary)" }}
                      >
                        <th className="py-2.5 px-3">卡池名称</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">类型</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">UP 从者</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">
                          <span
                            className="inline-flex items-center gap-1 cursor-help"
                            title="历史登录包数据按入手时间窗近似匹配，可能存在时间/串池误差（不标 ×N）；带绿点条目为代理实时精确逐抽记录。"
                          >
                            出货记录 {showSrDrops ? "(5★/4★)" : "(5★)"}
                            <Info className="w-3 h-3 opacity-70" />
                          </span>
                        </th>
                        <th className="py-2.5 px-3 whitespace-nowrap">开放日期</th>
                        <th className="py-2.5 px-3 text-right whitespace-nowrap">累计抽数</th>
                      </tr>
                    </thead>
                    <tbody>
                      {poolDisplayEntries.slice(0, poolLimit).map((entry) => {
                        const renderDropAvatars = (d5: BannerDropBadge[], d4: BannerDropBadge[]) => {
                          const list = showSrDrops ? [...d5, ...d4] : d5;
                          if (list.length === 0) {
                            return <span style={{ color: "var(--text-muted)" }}>—</span>;
                          }
                          return (
                            <div className="flex flex-wrap items-center gap-1 max-w-[240px]">
                              {list.slice(0, 8).map((d) => {
                                const isFive = d.svt.master.rarity === 5;
                                const latestTs = d.timestamps.length > 0 ? Math.max(...d.timestamps) : 0;
                                const tip =
                                  d.source === "live"
                                    ? `${d.svt.master.name} (★${d.svt.master.rarity}) ×${d.count}\n来源：代理实录精确记录`
                                    : `${d.svt.master.name} (★${d.svt.master.rarity})\n来源：历史时段近似匹配（约 ${formatDateYmd(latestTs)}）\n注：受登录包机制限制，时间匹配存在一定误差且不含已喂补宝`;
                                return (
                                  <button
                                    key={`${d.svt.master.id}-${d.source}`}
                                    type="button"
                                    title={tip}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onOpenServantDetail?.(d.svt.master.id);
                                    }}
                                    className="relative w-7 h-7 rounded border overflow-hidden cursor-pointer hover:scale-110 transition-transform shrink-0"
                                    style={{
                                      borderColor: isFive ? "var(--rarity-5)" : "var(--rarity-4)",
                                    }}
                                  >
                                    <img
                                      src={resolveFgoImageUrl(d.svt.master.face)}
                                      alt={d.svt.master.name}
                                      loading="lazy"
                                      className="w-full h-full object-cover"
                                    />
                                    {/* Only show ×N badge on exact live proxy records — never incomplete historical counts */}
                                    {d.source === "live" && d.count > 1 && (
                                      <span className="absolute bottom-0 right-0 px-0.5 text-[8px] font-bold bg-black/80 text-amber-300 leading-tight rounded-tl">
                                        ×{d.count}
                                      </span>
                                    )}
                                    {d.source === "live" && (
                                      <span
                                        className="absolute top-0 left-0 w-1.5 h-1.5 rounded-br"
                                        style={{ background: "var(--status-safe)" }}
                                      />
                                    )}
                                  </button>
                                );
                              })}
                              {list.length > 8 && (
                                <span className="text-[10px]" style={{ color: "var(--text-muted)" }}>
                                  +{list.length - 8}
                                </span>
                              )}
                            </div>
                          );
                        };

                        const renderSingleRow = (p: PoolRowItem, nested = false) => {
                          const badge = gachaTypeLabel(p.gachaType);
                          const unpulled = p.num === 0;
                          const jpRawName =
                            p.rawName && p.rawName.trim() && p.rawName.trim() !== p.name
                              ? p.rawName.trim()
                              : undefined;
                          return (
                            <tr
                              key={`${nested ? "sub-" : ""}${p.gachaId}`}
                              className={`border-b chaldea-divider hover:bg-[var(--bg-subtle)] ${
                                unpulled ? "opacity-60" : ""
                              }`}
                              style={nested ? { background: "var(--bg-control)" } : undefined}
                            >
                              <td className={`py-2 px-3 ${nested ? "pl-8" : ""}`}>
                                <div
                                  className={`font-semibold${jpRawName ? " cursor-help" : ""}`}
                                  style={{ color: "var(--text-primary)" }}
                                  data-tooltip={jpRawName ? `日文原名：${jpRawName}` : undefined}
                                >
                                  {p.name}
                                </div>
                                <div className="text-[10px]" style={{ color: "var(--text-muted)" }}>
                                  ID: {p.gachaId}
                                  {!p.mapped && " · 早期未映射池"}
                                  {unpulled && " · 未抽过"}
                                </div>
                              </td>
                              <td className="py-2 px-3 whitespace-nowrap">
                                <span
                                  className="px-2 py-0.5 rounded-full text-[11px] font-medium"
                                  style={{ background: badge.bg, color: badge.color }}
                                >
                                  {badge.label}
                                </span>
                              </td>
                              <td className="py-2 px-3">
                                <div className="flex items-center gap-1">
                                  {p.featuredSvtIds.slice(0, 5).map((sid) => {
                                    const svt = servantMap.get(sid) ?? futureServantMap.get(sid);
                                    if (!svt) return null;
                                    return (
                                      <img
                                        key={sid}
                                        src={resolveFgoImageUrl(svt.master.face)}
                                        alt={svt.master.name}
                                        title={svt.master.name}
                                        loading="lazy"
                                        onClick={() => onOpenServantDetail?.(sid)}
                                        className="w-7 h-7 rounded border object-cover cursor-pointer hover:scale-110 transition-transform"
                                        style={{ borderColor: "var(--rarity-5)" }}
                                      />
                                    );
                                  })}
                                  {p.featuredSvtIds.length === 0 && (
                                    <span style={{ color: "var(--text-muted)" }}>—</span>
                                  )}
                                </div>
                              </td>
                              <td className="py-2 px-3">{renderDropAvatars(p.drops5, p.drops4)}</td>
                              <td className="py-2 px-3 whitespace-nowrap" style={{ color: "var(--text-secondary)" }}>
                                {formatDateYmd(p.openedAt)}
                              </td>
                              <td className="py-2 px-3 text-right whitespace-nowrap">
                                {unpulled ? (
                                  <span style={{ color: "var(--text-muted)" }}>0 抽</span>
                                ) : (
                                  <>
                                    <strong
                                      className="text-sm"
                                      style={{
                                        color:
                                          p.num >= 300
                                            ? "var(--status-danger)"
                                            : p.num >= 100
                                            ? "var(--accent-gold)"
                                            : "var(--text-primary)",
                                      }}
                                    >
                                      {p.num}
                                    </strong>{" "}
                                    <span style={{ color: "var(--text-muted)" }}>抽</span>
                                  </>
                                )}
                              </td>
                            </tr>
                          );
                        };

                        if (entry.kind === "single") {
                          return renderSingleRow(entry, false);
                        }

                        const isOpen = Boolean(expandedGroups[entry.groupKey]);
                        const badge = gachaTypeLabel(entry.gachaType);
                        const previewUpIds = Array.from(
                          new Set(entry.items.flatMap((x) => x.featuredSvtIds))
                        ).slice(0, 5);

                        return (
                          <React.Fragment key={entry.groupKey}>
                            <tr
                              onClick={() =>
                                setExpandedGroups((prev) => ({
                                  ...prev,
                                  [entry.groupKey]: !prev[entry.groupKey],
                                }))
                              }
                              className={`border-b chaldea-divider cursor-pointer hover:bg-[var(--bg-subtle)] ${
                                entry.totalPulls === 0 ? "opacity-65" : ""
                              }`}
                            >
                              <td className="py-2.5 px-3">
                                <div className="flex items-center gap-1.5">
                                  {isOpen ? (
                                    <ChevronDown className="w-4 h-4 shrink-0" style={{ color: "var(--accent-gold)" }} />
                                  ) : (
                                    <ChevronRight className="w-4 h-4 shrink-0" style={{ color: "var(--text-muted)" }} />
                                  )}
                                  <span className="font-bold" style={{ color: "var(--text-primary)" }}>
                                    {entry.title}
                                  </span>
                                  <span
                                    className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                                    style={{
                                      background: "var(--bg-subtle)",
                                      color: "var(--text-secondary)",
                                    }}
                                  >
                                    共 {entry.items.length} 池
                                  </span>
                                  {entry.drawnPoolCount > 0 && (
                                    <span
                                      className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                                      style={{
                                        background: "var(--accent-gold-bg)",
                                        color: "var(--accent-gold)",
                                      }}
                                    >
                                      已抽 {entry.drawnPoolCount} 池
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap">
                                <span
                                  className="px-2 py-0.5 rounded-full text-[11px] font-medium"
                                  style={{ background: badge.bg, color: badge.color }}
                                >
                                  {badge.label}
                                </span>
                              </td>
                              <td className="py-2.5 px-3">
                                <div className="flex items-center gap-1">
                                  {previewUpIds.map((sid) => {
                                    const svt = servantMap.get(sid) ?? futureServantMap.get(sid);
                                    if (!svt) return null;
                                    return (
                                      <img
                                        key={sid}
                                        src={resolveFgoImageUrl(svt.master.face)}
                                        alt={svt.master.name}
                                        title={svt.master.name}
                                        loading="lazy"
                                        className="w-6 h-6 rounded border object-cover opacity-85"
                                        style={{ borderColor: "var(--rarity-5)" }}
                                      />
                                    );
                                  })}
                                  {entry.items.length > 5 && (
                                    <span className="text-[10px]" style={{ color: "var(--text-muted)" }}>
                                      …
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="py-2.5 px-3">{renderDropAvatars(entry.drops5, entry.drops4)}</td>
                              <td className="py-2.5 px-3 whitespace-nowrap" style={{ color: "var(--text-secondary)" }}>
                                {formatDateYmd(entry.openedAt)}
                              </td>
                              <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                {entry.totalPulls === 0 ? (
                                  <span style={{ color: "var(--text-muted)" }}>0 抽</span>
                                ) : (
                                  <>
                                    <strong
                                      className="text-sm"
                                      style={{
                                        color:
                                          entry.totalPulls >= 300
                                            ? "var(--status-danger)"
                                            : entry.totalPulls >= 100
                                            ? "var(--accent-gold)"
                                            : "var(--text-primary)",
                                      }}
                                    >
                                      {entry.totalPulls}
                                    </strong>{" "}
                                    <span style={{ color: "var(--text-muted)" }}>抽</span>
                                  </>
                                )}
                              </td>
                            </tr>
                            {isOpen && entry.items.map((child) => renderSingleRow(child, true))}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {poolDisplayEntries.length > poolLimit && (
                  <div className="text-center pt-1">
                    <button
                      type="button"
                      onClick={() => setPoolLimit((n) => n + 150)}
                      className="px-4 py-1.5 rounded-lg border text-xs font-medium cursor-pointer hover:bg-[var(--bg-subtle)]"
                      style={{
                        background: "var(--bg-control)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      加载更多（已显示 {poolLimit} / {poolDisplayEntries.length} 行）
                    </button>
                  </div>
                )}
              </>
            )}
            </div>
          </section>
        </div>
      )}

      {/* TRACK 2: Live Recorded Per-Pull Details & Pity Bar Chart */}
      {subTab === "live" && (
        <div className="space-y-4">
          {liveStats.totalLivePulls === 0 ? (
            <section className="rounded-2xl chaldea-panel p-8 text-center space-y-3">
              <Radio className="w-10 h-10 mx-auto" style={{ color: "var(--accent-cyan)" }} />
              <h3 className="text-base font-bold" style={{ color: "var(--text-primary)" }}>
                实时逐抽记录已就绪，等待你的下一次召唤
              </h3>
              <p className="text-xs max-w-lg mx-auto leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                由于 FGO 登录包本身不保存过去每一抽的逐抽明细，今后只要你在抽卡时开启本软件的内置代理（支持「轻量模式」静默后台运行），Rust 后端会自动拦截每一次召唤响应，以不到 1 毫秒开销与每抽约 100 字节空间永久记录每一发单抽 / 十一连、UP 歪率与保底曲线。
              </p>
              <div className="flex items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={onOpenImport}
                  className="px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer"
                  style={{
                    background: "var(--accent-gold)",
                    color: "var(--accent-gold-ink)",
                  }}
                >
                  打开同步 / 代理面板
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-4 py-2 rounded-lg text-xs font-medium border cursor-pointer"
                  style={{
                    background: "var(--bg-control)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  导入已有 JSON 备份
                </button>
              </div>
            </section>
          ) : (
            <>
              {/* SVG 5★ Pity Interval Bar Chart */}
              <section className="rounded-2xl chaldea-panel chaldea-lift p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold flex items-center gap-1.5" style={{ color: "var(--accent-gold)" }}>
                    <Activity className="w-4 h-4" />
                    五星出货水位曲线（间隔抽数）
                  </h3>
                  <div className="flex items-center gap-3 text-[11px]" style={{ color: "var(--text-muted)" }}>
                    <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ background: "var(--status-safe)" }} />≤50 欧皇</span>
                    <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ background: "var(--accent-gold)" }} />51~150 正常</span>
                    <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ background: "var(--status-danger)" }} />&gt;150 沉船/天井</span>
                  </div>
                </div>

                {liveStats.ssrIntervals.length === 0 ? (
                  <div className="text-xs py-6 text-center" style={{ color: "var(--text-muted)" }}>
                    目前已录 {liveStats.totalLivePulls} 抽，暂未记录到五星从者（当前已垫 {liveStats.sinceLastSsr} 抽）。
                  </div>
                ) : (
                  <div className="overflow-x-auto pb-1">
                    <div className="flex items-end gap-2.5 min-h-[168px] pt-6 px-2">
                      {liveStats.ssrIntervals.map((item, i) => {
                        const maxPull = Math.max(120, ...liveStats.ssrIntervals.map((x) => x.pullsUsed));
                        const barH = Math.max(14, Math.round((item.pullsUsed / maxPull) * 104));
                        const barColor =
                          item.pullsUsed <= 50
                            ? "var(--status-safe)"
                            : item.pullsUsed <= 150
                            ? "var(--accent-gold)"
                            : "var(--status-danger)";
                        return (
                          <div
                            key={`${item.drawIndex}-${i}`}
                            className="flex flex-col items-center gap-1 w-12 shrink-0"
                            title={`${item.svtName}\n卡池：${item.bannerName}\n耗时：${item.pullsUsed} 抽${item.isUp === true ? "（UP）" : item.isUp === false ? "（歪）" : ""}\n时间：${formatDateTime(item.drawnAt)}`}
                          >
                            <span className="text-[11px] font-bold tabular-nums" style={{ color: barColor }}>
                              {item.pullsUsed}
                            </span>
                            <div
                              className="w-7 rounded-t-md transition-all"
                              style={{ height: `${barH}px`, background: barColor, opacity: 0.9 }}
                            />
                            <button
                              type="button"
                              onClick={() => onOpenServantDetail?.(item.svtId)}
                              className="relative w-9 h-9 rounded-lg overflow-hidden border cursor-pointer hover:scale-105 transition-transform"
                              style={{ borderColor: "var(--rarity-5)" }}
                            >
                              {item.face && (
                                <img
                                  src={resolveFgoImageUrl(item.face)}
                                  alt={item.svtName}
                                  className="w-full h-full object-cover"
                                />
                              )}
                              {item.isUp !== null && (
                                <span
                                  className="absolute bottom-0 right-0 px-1 text-[8px] font-bold leading-tight rounded-tl"
                                  style={{
                                    background: item.isUp ? "rgba(240,194,100,0.95)" : "rgba(244,63,94,0.95)",
                                    color: item.isUp ? "#090f1d" : "#ffffff",
                                  }}
                                >
                                  {item.isUp ? "UP" : "歪"}
                                </span>
                              )}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </section>

              {/* Live Per-Pull Log Table */}
              <section className="rounded-2xl chaldea-panel p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold" style={{ color: "var(--text-primary)" }}>
                    逐抽明细流水 ({filteredLiveDraws.length} 条)
                  </h3>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <select
                      value={livePoolFilter}
                      onChange={(e) =>
                        setLivePoolFilter(
                          e.target.value === "all" ? "all" : Number(e.target.value)
                        )
                      }
                      className="rounded-lg chaldea-input px-2 py-1 text-xs max-w-[220px]"
                    >
                      <option value="all">全部卡池 ({liveStats.poolIds.length})</option>
                      {liveStats.poolIds.map((gid) => (
                        <option key={gid} value={gid}>
                          {bannerById.get(gid)?.name || `卡池 #${gid}`}
                        </option>
                      ))}
                    </select>
                    <div
                      className="inline-flex rounded-lg border p-0.5"
                      style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)" }}
                    >
                      {(
                        [
                          ["all", "全部"],
                          ["ssr", "仅 5★"],
                          ["sr", "仅 4★"],
                          ["servant", "仅从者"],
                        ] as const
                      ).map(([k, lbl]) => (
                        <button
                          key={k}
                          type="button"
                          onClick={() => {
                            setLiveRarityFilter(k);
                            setLiveLimit(120);
                          }}
                          className="px-2 py-1 rounded-md font-medium cursor-pointer"
                          style={
                            liveRarityFilter === k
                              ? { background: "var(--accent-cyan-bg)", color: "var(--accent-cyan)" }
                              : { color: "var(--text-secondary)" }
                          }
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs tabular-nums">
                    <thead>
                      <tr
                        className="border-b chaldea-divider"
                        style={{ background: "var(--bg-control)", color: "var(--text-secondary)" }}
                      >
                        <th className="py-2 px-3 whitespace-nowrap">时间</th>
                        <th className="py-2 px-3">出货对象</th>
                        <th className="py-2 px-3 whitespace-nowrap">类型 / 稀有度</th>
                        <th className="py-2 px-3">所属卡池</th>
                        <th className="py-2 px-3 text-right whitespace-nowrap">批次</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredLiveDraws.slice(0, liveLimit).map((d) => {
                        const svt = d.isServant
                          ? (servantMap.get(d.objectId) ?? futureServantMap.get(d.objectId))
                          : undefined;
                        const ce = !d.isServant ? equipMap.get(d.objectId) : undefined;
                        const rarity = svt?.master.rarity ?? ce?.rarity ?? 0;
                        const name = svt?.master.name ?? ce?.name ?? `#${d.objectId}`;
                        const face = svt?.master.face ?? ce?.face ?? "";
                        const banner = bannerById.get(d.gachaId);
                        const isUp =
                          d.isServant &&
                          rarity === 5 &&
                          !isNonRegularStoneGacha(banner) &&
                          (banner?.featuredSvtIds.length ?? 0) > 0
                            ? banner!.featuredSvtIds.includes(d.objectId)
                            : null;
                        return (
                          <tr
                            key={d.drawKey}
                            className="border-b chaldea-divider hover:bg-[var(--bg-subtle)]"
                            style={
                              d.isServant && rarity === 5
                                ? { background: "var(--bg-card-in-team)" }
                                : undefined
                            }
                          >
                            <td className="py-2 px-3 whitespace-nowrap" style={{ color: "var(--text-muted)" }}>
                              {formatDateTime(d.drawnAt)}
                            </td>
                            <td className="py-2 px-3">
                              <div className="flex items-center gap-2">
                                {face && (
                                  <img
                                    src={resolveFgoImageUrl(face)}
                                    alt={name}
                                    onClick={() => d.isServant && onOpenServantDetail?.(d.objectId)}
                                    className={`w-7 h-7 rounded border object-cover shrink-0 ${d.isServant ? "cursor-pointer" : ""}`}
                                    style={{
                                      borderColor:
                                        rarity >= 5
                                          ? "var(--rarity-5)"
                                          : rarity === 4
                                          ? "var(--rarity-4)"
                                          : "var(--border-subtle)",
                                    }}
                                  />
                                )}
                                <span
                                  className="font-semibold"
                                  style={{
                                    color:
                                      rarity >= 5
                                        ? "var(--accent-gold)"
                                        : rarity === 4
                                        ? "var(--accent-cyan)"
                                        : "var(--text-primary)",
                                  }}
                                >
                                  {name}
                                </span>
                                {d.isNew && (
                                  <span
                                    className="px-1.5 py-0 rounded text-[10px] font-bold"
                                    style={{
                                      background: "var(--status-safe-bg)",
                                      color: "var(--status-safe)",
                                    }}
                                  >
                                    NEW
                                  </span>
                                )}
                                {isUp !== null && (
                                  <span
                                    className="px-1.5 py-0 rounded text-[10px] font-bold"
                                    style={
                                      isUp
                                        ? {
                                            background: "var(--accent-gold-bg)",
                                            color: "var(--accent-gold)",
                                          }
                                        : {
                                            background: "var(--status-danger-bg)",
                                            color: "var(--status-danger)",
                                          }
                                    }
                                  >
                                    {isUp ? "UP" : "歪"}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-2 px-3 whitespace-nowrap" style={{ color: "var(--text-secondary)" }}>
                              {d.isServant ? "从者" : "礼装"} · ★{rarity || "?"}
                            </td>
                            <td
                              className={`py-2 px-3 truncate max-w-[260px]${
                                banner?.rawName && banner.rawName.trim() !== banner.name
                                  ? " cursor-help"
                                  : ""
                              }`}
                              style={{ color: "var(--text-secondary)" }}
                              data-tooltip={
                                banner?.rawName && banner.rawName.trim() !== banner.name
                                  ? `日文原名：${banner.rawName.trim()}`
                                  : undefined
                              }
                            >
                              {banner?.name || `卡池 #${d.gachaId}`}
                            </td>
                            <td className="py-2 px-3 text-right whitespace-nowrap" style={{ color: "var(--text-muted)" }}>
                              {d.batchSize > 1 ? `${d.batchSize}连 #${d.seqInBatch}` : "单抽"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {filteredLiveDraws.length > liveLimit && (
                  <div className="text-center pt-1">
                    <button
                      type="button"
                      onClick={() => setLiveLimit((n) => n + 120)}
                      className="px-4 py-1.5 rounded-lg border text-xs font-medium cursor-pointer hover:bg-[var(--bg-subtle)]"
                      style={{
                        background: "var(--bg-control)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      加载更多（已显示 {liveLimit} / {filteredLiveDraws.length}）
                    </button>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      )}

      {/* TRACK 3: JP Future Vision Banners (approx. +1 year ahead of CN, with alias search & series folding) */}
      {subTab === "future" && (
        <section ref={futureSectionRef} className="rounded-2xl chaldea-panel scroll-mt-2">
          <div
            className="sticky top-0 z-20 px-5 py-3.5 rounded-t-2xl border-b chaldea-divider space-y-2.5 backdrop-blur-md"
            style={{ background: "var(--bg-panel-solid)" }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-bold flex items-center gap-1.5" style={{ color: "var(--text-primary)" }}>
                  <Compass className="w-4 h-4" style={{ color: "var(--accent-gold)" }} />
                  日服未来视卡池 ({totalFutureBannerCount})
                </h3>
                {futureGroupSeries && futureDisplayEntries.length < totalFutureBannerCount && (
                  <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                    已折叠为 {futureDisplayEntries.length} 行
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <label
                  className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border cursor-pointer select-none"
                  style={{
                    background: futureGroupSeries ? "var(--accent-gold-bg)" : "var(--bg-control)",
                    borderColor: futureGroupSeries ? "var(--accent-gold-border)" : "var(--border-subtle)",
                    color: futureGroupSeries ? "var(--accent-gold)" : "var(--text-secondary)",
                  }}
                  title="将全从者复刻、新年多池、同月福袋、戴冠战等批量卡池自动折叠为 1 行"
                >
                  <input
                    type="checkbox"
                    checked={futureGroupSeries}
                    onChange={(e) => setFutureGroupSeries(e.target.checked)}
                    className="accent-[var(--accent-gold)]"
                  />
                  <Layers className="w-3.5 h-3.5" />
                  折叠同批系列
                </label>

                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute left-2.5 top-2 pointer-events-none" style={{ color: "var(--text-muted)" }} />
                  <input
                    type="text"
                    value={futureSearch}
                    onChange={(e) => {
                      setFutureSearch(e.target.value);
                      setFutureLimit(120);
                    }}
                    placeholder="搜未来 UP / 绰号黑话..."
                    className="rounded-lg chaldea-input pl-8 pr-7 py-1.5 text-xs w-52"
                  />
                  {futureSearch && (
                    <button
                      type="button"
                      onClick={() => {
                        setFutureSearch("");
                        setFutureLimit(120);
                      }}
                      aria-label="清空搜索"
                      className="absolute right-2 top-1.5 p-0.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
                      style={{ color: "var(--text-muted)" }}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <div
                  className="inline-flex rounded-lg border p-0.5"
                  style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)" }}
                >
                  <button
                    type="button"
                    onClick={() => setFutureSort("soonest")}
                    className="px-2.5 py-1 rounded-md font-medium cursor-pointer"
                    style={
                      futureSort === "soonest"
                        ? { background: "var(--accent-gold-bg)", color: "var(--accent-gold)" }
                        : { color: "var(--text-secondary)" }
                    }
                  >
                    由近到远
                  </button>
                  <button
                    type="button"
                    onClick={() => setFutureSort("latest")}
                    className="px-2.5 py-1 rounded-md font-medium cursor-pointer"
                    style={
                      futureSort === "latest"
                        ? { background: "var(--accent-gold-bg)", color: "var(--accent-gold)" }
                        : { color: "var(--text-secondary)" }
                    }
                  >
                    由远到近
                  </button>
                </div>

                <button
                  type="button"
                  disabled={loadingJpBanners}
                  onClick={() => loadJpBanners(true)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border font-medium cursor-pointer hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                  style={{
                    background: "var(--bg-control)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingJpBanners ? "animate-spin" : ""}`} />
                  刷新日服
                </button>

                <button
                  type="button"
                  onClick={() => futureSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
                  title="快速回到未来视清单第一行"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border font-medium cursor-pointer hover:bg-[var(--bg-subtle)]"
                  style={{
                    background: "var(--bg-control)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                  清单顶部
                </button>
              </div>
            </div>

            <div
              className="text-[11px] px-3 py-1.5 rounded-lg flex items-center gap-2"
              style={{
                background: "var(--accent-gold-bg)",
                color: "var(--accent-gold)",
              }}
            >
              <Info className="w-3.5 h-3.5 shrink-0" />
              <span>
                预计国服档期按「日服开放日 + 1 年」粗略推算，因国服春节、周年庆、联动及独立排期差异，实际开启时间可能提前或延后，仅供参考。支持直接输入中文名或黑话（如「杀狐」「c呆」「奥伯龙」）查找未来 UP 档期。
              </span>
            </div>
          </div>

          <div className="p-5 pt-3 space-y-3">
            {loadingJpBanners && futureDisplayEntries.length === 0 ? (
              <div className="text-xs py-12 text-center flex flex-col items-center gap-2" style={{ color: "var(--text-muted)" }}>
                <Compass className="w-6 h-6 animate-spin" style={{ color: "var(--accent-gold)" }} />
                <span>正在从 Atlas Academy 同步日服最新卡池表...</span>
              </div>
            ) : futureDisplayEntries.length === 0 ? (
              <div className="text-xs py-10 text-center" style={{ color: "var(--text-muted)" }}>
                {futureSearch ? "未匹配到符合搜索条件的日服未来视卡池。" : "暂无日服未来视卡池数据，请点击右上角「刷新日服」。"}
              </div>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs tabular-nums">
                    <thead>
                      <tr
                        className="border-b chaldea-divider"
                        style={{ background: "var(--bg-control)", color: "var(--text-secondary)" }}
                      >
                        <th className="py-2.5 px-3">日服卡池名称</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">类型</th>
                        <th className="py-2.5 px-3">UP 从者（中文）</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">日服开放日</th>
                        <th className="py-2.5 px-3 text-right whitespace-nowrap">预计国服档期</th>
                      </tr>
                    </thead>
                    <tbody>
                      {futureDisplayEntries.slice(0, futureLimit).map((entry) => {
                        const renderFutureRow = (p: PoolRowItem, nested = false) => {
                          const badge = gachaTypeLabel(p.gachaType);
                          const prettyName = prettifyJpBannerName(p.name);
                          const jpRawName =
                            p.rawName && p.rawName.trim() && p.rawName.trim() !== p.name
                              ? p.rawName.trim()
                              : p.name.trim() && p.name.trim() !== prettyName
                              ? p.name.trim()
                              : undefined;
                          return (
                            <tr
                              key={`${nested ? "fsub-" : "f-"}${p.gachaId}`}
                              className="border-b chaldea-divider hover:bg-[var(--bg-subtle)]"
                              style={nested ? { background: "var(--bg-control)" } : undefined}
                            >
                              <td className={`py-2 px-3 ${nested ? "pl-8" : ""}`}>
                                <div
                                  className={`font-semibold${jpRawName ? " cursor-help" : ""}`}
                                  style={{ color: "var(--text-primary)" }}
                                  data-tooltip={jpRawName ? `日文原名：${jpRawName}` : undefined}
                                >
                                  {prettyName}
                                </div>
                                <div className="text-[10px]" style={{ color: "var(--text-muted)" }}>
                                  JP ID: {p.gachaId}
                                </div>
                              </td>
                              <td className="py-2 px-3 whitespace-nowrap">
                                <span
                                  className="px-2 py-0.5 rounded-full text-[11px] font-medium"
                                  style={{ background: badge.bg, color: badge.color }}
                                >
                                  {badge.label}
                                </span>
                              </td>
                              <td className="py-2 px-3">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {p.featuredSvtIds.slice(0, 6).map((sid) => {
                                    const svt = futureServantMap.get(sid);
                                    if (!svt) {
                                      return (
                                        <span
                                          key={sid}
                                          className="inline-flex items-center px-2 py-0.5 rounded-md border text-[11px]"
                                          style={{
                                            background: "var(--bg-control)",
                                            borderColor: "var(--border-subtle)",
                                            color: "var(--text-muted)",
                                          }}
                                          title={`日服未收录从者 ID: ${sid}`}
                                        >
                                          从者 #{sid}
                                        </span>
                                      );
                                    }
                                    return (
                                      <button
                                        key={sid}
                                        type="button"
                                        onClick={() => onOpenServantDetail?.(sid)}
                                        className="inline-flex items-center gap-1 pr-1.5 rounded-md border cursor-pointer hover:brightness-110 transition-all"
                                        style={{
                                          background: "var(--bg-control)",
                                          borderColor:
                                            svt.master.rarity >= 5
                                              ? "var(--rarity-5)"
                                              : "var(--border-subtle)",
                                        }}
                                      >
                                        <img
                                          src={resolveFgoImageUrl(svt.master.face)}
                                          alt={svt.master.name}
                                          loading="lazy"
                                          className="w-6 h-6 rounded-l object-cover shrink-0"
                                        />
                                        <span
                                          className="text-[11px] font-medium max-w-[110px] truncate"
                                          style={{ color: "var(--text-primary)" }}
                                        >
                                          {svt.master.name}
                                        </span>
                                      </button>
                                    );
                                  })}
                                  {p.featuredSvtIds.length > 6 && (
                                    <span className="text-[10px]" style={{ color: "var(--text-muted)" }}>
                                      +{p.featuredSvtIds.length - 6}
                                    </span>
                                  )}
                                  {p.featuredSvtIds.length === 0 && (
                                    <span style={{ color: "var(--text-muted)" }}>—</span>
                                  )}
                                </div>
                              </td>
                              <td className="py-2 px-3 whitespace-nowrap" style={{ color: "var(--text-secondary)" }}>
                                {formatDateYmd(p.openedAt)}
                              </td>
                              <td className="py-2 px-3 text-right whitespace-nowrap">
                                <span
                                  className="px-2 py-0.5 rounded-md font-semibold text-[11px]"
                                  style={{
                                    background: "var(--accent-cyan-bg)",
                                    color: "var(--accent-cyan)",
                                  }}
                                >
                                  {formatEstCnMonth(p.openedAt)}
                                </span>
                              </td>
                            </tr>
                          );
                        };

                        if (entry.kind === "single") {
                          return renderFutureRow(entry, false);
                        }

                        const isOpen = Boolean(futureExpandedGroups[entry.groupKey]);
                        const badge = gachaTypeLabel(entry.gachaType);
                        const previewUpIds = Array.from(
                          new Set(entry.items.flatMap((x) => x.featuredSvtIds))
                        ).slice(0, 6);

                        return (
                          <React.Fragment key={entry.groupKey}>
                            <tr
                              onClick={() =>
                                setFutureExpandedGroups((prev) => ({
                                  ...prev,
                                  [entry.groupKey]: !prev[entry.groupKey],
                                }))
                              }
                              className="border-b chaldea-divider cursor-pointer hover:bg-[var(--bg-subtle)]"
                            >
                              <td className="py-2.5 px-3">
                                <div className="flex items-center gap-1.5">
                                  {isOpen ? (
                                    <ChevronDown className="w-4 h-4 shrink-0" style={{ color: "var(--accent-gold)" }} />
                                  ) : (
                                    <ChevronRight className="w-4 h-4 shrink-0" style={{ color: "var(--text-muted)" }} />
                                  )}
                                  <span className="font-bold" style={{ color: "var(--text-primary)" }}>
                                    {entry.title}
                                  </span>
                                  <span
                                    className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                                    style={{
                                      background: "var(--bg-subtle)",
                                      color: "var(--text-secondary)",
                                    }}
                                  >
                                    共 {entry.items.length} 池
                                  </span>
                                </div>
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap">
                                <span
                                  className="px-2 py-0.5 rounded-full text-[11px] font-medium"
                                  style={{ background: badge.bg, color: badge.color }}
                                >
                                  {badge.label}
                                </span>
                              </td>
                              <td className="py-2.5 px-3">
                                <div className="flex items-center gap-1">
                                  {previewUpIds.map((sid) => {
                                    const svt = futureServantMap.get(sid);
                                    if (!svt) return null;
                                    return (
                                      <img
                                        key={sid}
                                        src={resolveFgoImageUrl(svt.master.face)}
                                        alt={svt.master.name}
                                        title={svt.master.name}
                                        loading="lazy"
                                        className="w-6 h-6 rounded border object-cover opacity-90"
                                        style={{ borderColor: "var(--rarity-5)" }}
                                      />
                                    );
                                  })}
                                  {entry.items.length > 6 && (
                                    <span className="text-[10px]" style={{ color: "var(--text-muted)" }}>
                                      …
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap" style={{ color: "var(--text-secondary)" }}>
                                {formatDateYmd(entry.openedAt)}
                              </td>
                              <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                <span
                                  className="px-2 py-0.5 rounded-md font-semibold text-[11px]"
                                  style={{
                                    background: "var(--accent-cyan-bg)",
                                    color: "var(--accent-cyan)",
                                  }}
                                >
                                  {formatEstCnMonth(entry.openedAt)}
                                </span>
                              </td>
                            </tr>
                            {isOpen && entry.items.map((child) => renderFutureRow(child, true))}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {futureDisplayEntries.length > futureLimit && (
                  <div className="text-center pt-1">
                    <button
                      type="button"
                      onClick={() => setFutureLimit((n) => n + 150)}
                      className="px-4 py-1.5 rounded-lg border text-xs font-medium cursor-pointer hover:bg-[var(--bg-subtle)]"
                      style={{
                        background: "var(--bg-control)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      加载更多（已显示 {futureLimit} / {futureDisplayEntries.length} 行）
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </section>
      )}
    </div>
  );
};
