import React, { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Coins,
  Crosshair,
  Crown,
  Gift,
  Plus,
  Shield,
  Sparkles,
  Swords,
  Zap,
  Archive,
  ExternalLink,
  Layers,
  RefreshCw,
} from "lucide-react";
import {
  CharaGraphEntry,
  EnrichedServant,
  MasterEquip,
  NpCardType,
  ServerProgressMode,
  ServantDetail,
  ServantFormProfile,
  ServantNpDetail,
  ServantSkillDetail,
} from "../types";
import {
  ATTRIBUTE_CN_MAP,
  GENDER_CN_MAP,
  NP_CARD_LABELS,
  NP_TARGET_LABELS,
  evaluateServantTraitMatch,
  getClassFullLabel,
  sqRewardForNextRank,
} from "../utils/bondCalc";
import { resolveFgoImageUrl } from "../utils/imageUrl";
import { FgoClassIcon } from "./FgoIcons";
import { npCardStyle } from "./ServantCard";

// Module-level cache keyed by revision:svtId so master refresh invalidates stale entries automatically
const servantDetailCache = new Map<string, ServantDetail>();

export async function fetchServantDetailCached(
  svtId: number,
  revision = ""
): Promise<ServantDetail | null> {
  const cacheKey = `${revision}:${svtId}`;
  const hit = servantDetailCache.get(cacheKey);
  if (hit) return hit;
  const res = await invoke<ServantDetail | null>("get_servant_detail", {
    svtId,
    revision: revision || null,
  });
  if (res) servantDetailCache.set(cacheKey, res);
  return res;
}

export function clearServantDetailCache() {
  servantDetailCache.clear();
}

interface ServantDetailPanelProps {
  servant: EnrichedServant;
  hasAccount: boolean;
  masterRevision?: string;
  serverMode?: ServerProgressMode;
  clearedQuestIds?: Set<number>;
  traitBondCes: MasterEquip[];
  ownedCeIds: Set<number>;
  formatTraitLabel: (t: string) => string;
  inTeam: boolean;
  onAddToTeam: (svtId: number) => void;
  onClose?: () => void;
  onOpenInCodex?: (svtId: number) => void;
  onFilterByTrait?: (traitKey: string) => void;
  onFilterBySpecialTarget?: (targetKey: string) => void;
  mode?: "overlay" | "embedded";
  leftAction?: React.ReactNode;
}

function formatOpenDate(ts?: number | null): string {
  if (!ts || ts <= 0 || ts >= 2145888000) return "";
  const d = new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return "";
  const nowYear = new Date().getFullYear();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return y !== nowYear ? `${y}/${m}/${day} ${hh}:${mm}` : `${m}月${day}日 ${hh}:${mm}`;
}

function pickDefaultGraphIndex(
  graphs: CharaGraphEntry[],
  serverMode: ServerProgressMode,
  isJpOnlyServant: boolean
): number {
  if (graphs.length === 0) return 0;
  const idx4 = graphs.findIndex((g) => g.stage === "4");
  if (idx4 >= 0) return idx4;
  if (serverMode === "cn" && !isJpOnlyServant) {
    for (let i = graphs.length - 1; i >= 0; i--) {
      if ((graphs[i].availability ?? "cn") === "cn") return i;
    }
  }
  return Math.max(0, graphs.length - 1);
}

function cardLabelAndColor(card: string): { label: string; bg: string; border: string; text: string } {
  if (card === "buster") {
    return {
      label: "Buster",
      bg: "rgba(239, 68, 68, 0.18)",
      border: "rgba(239, 68, 68, 0.55)",
      text: "#f87171",
    };
  }
  if (card === "arts") {
    return {
      label: "Arts",
      bg: "rgba(59, 130, 246, 0.18)",
      border: "rgba(59, 130, 246, 0.55)",
      text: "#60a5fa",
    };
  }
  return {
    label: "Quick",
    bg: "rgba(34, 197, 94, 0.18)",
    border: "rgba(34, 197, 94, 0.55)",
    text: "#4ade80",
  };
}

export const ServantDetailPanel: React.FC<ServantDetailPanelProps> = ({
  servant,
  hasAccount,
  masterRevision = "",
  serverMode = "cn",
  clearedQuestIds,
  traitBondCes,
  ownedCeIds,
  formatTraitLabel,
  inTeam,
  onAddToTeam,
  onClose,
  onOpenInCodex,
  onFilterByTrait,
  onFilterBySpecialTarget,
  mode = "embedded",
  leftAction,
}) => {
  const { master } = servant;
  const isJpOnlyServant = master.serverStatus === "jp_only";
  const cacheKey = `${masterRevision}:${master.id}`;
  const [detail, setDetail] = useState<ServantDetail | null>(
    servantDetailCache.get(cacheKey) ?? null
  );
  const [loading, setLoading] = useState(!servantDetailCache.has(cacheKey));
  const [selectedGraphIdx, setSelectedGraphIdx] = useState(0);
  const [selectedFormIdx, setSelectedFormIdx] = useState(0);
  const [selectedNpIdx, setSelectedNpIdx] = useState(0);
  const [skillVersionIdx, setSkillVersionIdx] = useState<Record<number, number>>({});
  const [showBondTable, setShowBondTable] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);
  const [imgRetryKey, setImgRetryKey] = useState(0);

  useEffect(() => {
    let active = true;
    const key = `${masterRevision}:${master.id}`;
    const cached = servantDetailCache.get(key) ?? null;
    setDetail(cached);
    setSelectedFormIdx(0);
    setSelectedNpIdx(0);
    setSkillVersionIdx({});
    setImgLoaded(false);
    setImgFailed(false);
    if (cached) {
      const visible =
        serverMode === "cn" && !isJpOnlyServant
          ? cached.charaGraphs.filter((g) => g.availability !== "jp_only")
          : cached.charaGraphs;
      const pool = visible.length > 0 ? visible : cached.charaGraphs;
      setSelectedGraphIdx(pickDefaultGraphIndex(pool, serverMode, isJpOnlyServant));
      setLoading(false);
      return;
    }
    setSelectedGraphIdx(0);
    setLoading(true);
    fetchServantDetailCached(master.id, masterRevision)
      .then((res) => {
        if (active && res) {
          setDetail(res);
          const visible =
            serverMode === "cn" && !isJpOnlyServant
              ? res.charaGraphs.filter((g) => g.availability !== "jp_only")
              : res.charaGraphs;
          const pool = visible.length > 0 ? visible : res.charaGraphs;
          setSelectedGraphIdx(pickDefaultGraphIndex(pool, serverMode, isJpOnlyServant));
        }
      })
      .catch((e) => console.error("load servant detail err:", e))
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [master.id, masterRevision]);

  // Reset selected NP & per-skill version index when switching form/costume profile or server mode
  useEffect(() => {
    setSelectedNpIdx(0);
    setSkillVersionIdx({});
  }, [selectedFormIdx, serverMode]);

  const forms: ServantFormProfile[] = detail?.forms ?? [];
  const activeFormProfile: ServantFormProfile | null =
    forms.length > 1 ? forms[selectedFormIdx] ?? forms[0] : null;

  const effectiveClassName = activeFormProfile?.className || master.className;
  const classLabel = getClassFullLabel(effectiveClassName);
  const hasCensoredDiff = master.cnName && master.cnName !== master.name;

  const matched20Ces = useMemo(() => {
    const out: {
      ce: MasterEquip;
      owned: boolean;
      traitHint: string;
      isConditionalStage: boolean;
      stageHint: string;
    }[] = [];
    for (const ce of traitBondCes) {
      const m = evaluateServantTraitMatch(master, ce.triggerTraitGroups);
      if (m.matched) {
        out.push({
          ce,
          owned: ownedCeIds.has(ce.id),
          traitHint: ce.triggerTraitGroups
            .map((g) => g.map(formatTraitLabel).join("且"))
            .join(" / "),
          isConditionalStage: m.isConditionalStage,
          stageHint: m.stageHint,
        });
      }
    }
    out.sort((a, b) => (b.owned ? 1 : 0) - (a.owned ? 1 : 0));
    return out;
  }, [master, traitBondCes, ownedCeIds, formatTraitLabel]);

  const visibleCharaGraphs = useMemo(() => {
    if (!detail) return [];
    if (serverMode === "cn" && !isJpOnlyServant) {
      const filtered = detail.charaGraphs.filter(
        (g) => g.availability !== "jp_only"
      );
      return filtered.length > 0 ? filtered : detail.charaGraphs;
    }
    return detail.charaGraphs;
  }, [detail, serverMode, isJpOnlyServant]);

  useEffect(() => {
    if (visibleCharaGraphs.length === 0) return;
    setSelectedGraphIdx((prev) =>
      prev < visibleCharaGraphs.length
        ? prev
        : pickDefaultGraphIndex(visibleCharaGraphs, serverMode, isJpOnlyServant)
    );
  }, [visibleCharaGraphs, serverMode, isJpOnlyServant]);

  const isUncompletedCnUpgrade = (item: {
    availability?: string;
    isStrengthened: boolean;
    condQuestId?: number;
  }): boolean => {
    return (
      (item.availability ?? "cn") === "cn" &&
      item.isStrengthened &&
      (item.condQuestId ?? 0) > 0 &&
      hasAccount &&
      servant.owned &&
      Boolean(clearedQuestIds && clearedQuestIds.size > 0) &&
      !clearedQuestIds!.has(item.condQuestId!)
    );
  };

  // Filter & group skills by num (1, 2, 3), respecting active form/costume profile & serverMode!
  const groupedSkills = useMemo(() => {
    if (!detail) return [];
    const allowedSkillIds =
      activeFormProfile && activeFormProfile.skillIds.length > 0
        ? new Set(activeFormProfile.skillIds)
        : null;
    const byNum = new Map<number, ServantSkillDetail[]>();
    for (const sk of detail.skills) {
      if (allowedSkillIds && !allowedSkillIds.has(sk.id)) continue;
      if (
        serverMode === "cn" &&
        !isJpOnlyServant &&
        sk.availability === "jp_only"
      ) {
        continue;
      }
      const arr = byNum.get(sk.num) ?? [];
      arr.push(sk);
      byNum.set(sk.num, arr);
    }

    const availRank = (av?: string): number => {
      if (serverMode === "cn") {
        if ((av ?? "cn") === "cn") return 0;
        if (av === "cn_upcoming") return 1;
        return 2;
      }
      // JP mode: newest future-sight upgrade first (jp_only -> cn_upcoming -> cn)
      if (av === "jp_only") return 0;
      if (av === "cn_upcoming") return 1;
      return 2;
    };

    return [1, 2, 3]
      .map((num) => {
        const raw = byNum.get(num) ?? [];
        const sorted = raw
          .map((v, idx) => ({ v, idx }))
          .sort((a, b) => {
            const r = availRank(a.v.availability) - availRank(b.v.availability);
            if (r !== 0) return r;
            return a.idx - b.idx;
          })
          .map((x) => x.v);
        return { num, versions: sorted };
      })
      .filter((g) => g.versions.length > 0);
  }, [detail, activeFormProfile, serverMode, isJpOnlyServant]);

  const filteredNps = useMemo(() => {
    if (!detail) return [];
    let base = detail.noblePhantasms;
    if (activeFormProfile && activeFormProfile.npIds.length > 0) {
      const set = new Set(activeFormProfile.npIds);
      const matched = detail.noblePhantasms.filter((n) => set.has(n.id));
      if (matched.length > 0) base = matched;
    }
    if (serverMode === "cn" && !isJpOnlyServant) {
      const noJp = base.filter((n) => n.availability !== "jp_only");
      if (noJp.length > 0) base = noJp;
    }
    const availRank = (av?: string): number => {
      if (serverMode === "cn") {
        if ((av ?? "cn") === "cn") return 0;
        if (av === "cn_upcoming") return 1;
        return 2;
      }
      if (av === "jp_only") return 0;
      if (av === "cn_upcoming") return 1;
      return 2;
    };
    return base
      .map((v, idx) => ({ v, idx }))
      .sort((a, b) => {
        const r = availRank(a.v.availability) - availRank(b.v.availability);
        if (r !== 0) return r;
        return a.idx - b.idx;
      })
      .map((x) => x.v);
  }, [detail, activeFormProfile, serverMode, isJpOnlyServant]);

  const activeNp: ServantNpDetail | null =
    filteredNps.length > 0
      ? filteredNps[selectedNpIdx] ?? filteredNps[0]
      : null;

  const playerNpLv = servant.bestOwned?.npLv ?? 0;
  const playerSkillLvs = servant.bestOwned
    ? [
        servant.bestOwned.skillLv1,
        servant.bestOwned.skillLv2,
        servant.bestOwned.skillLv3,
      ]
    : [0, 0, 0];
  const playerAppendLvs = servant.bestOwned?.appendSkillLvs ?? [];
  const hasAppendDataSynced = playerAppendLvs.length > 0;
  const hasAnyAppendLv = playerAppendLvs.some((lv) => lv > 0);

  const currentGraph =
    visibleCharaGraphs.length > 0
      ? visibleCharaGraphs[selectedGraphIdx] ?? visibleCharaGraphs[0]
      : null;
  const resolvedGraphUrl = currentGraph
    ? resolveFgoImageUrl(currentGraph.url)
    : "";

  useEffect(() => {
    setImgLoaded(false);
    setImgFailed(false);
  }, [resolvedGraphUrl, imgRetryKey]);

  const visibleTraits = useMemo(() => {
    return master.traits.filter(
      (t) =>
        !t.startsWith("svt:") &&
        !t.startsWith("class") &&
        !t.endsWith("StarServant")
    );
  }, [master.traits]);

  const attrCn =
    ATTRIBUTE_CN_MAP[detail?.attribute || master.attribute || ""] ||
    master.attribute ||
    "-";
  const genderCn =
    GENDER_CN_MAP[detail?.gender || master.gender || ""] ||
    master.gender ||
    "-";

  return (
    <div className="flex flex-col h-full overflow-clip">
      {/* Top Action Bar */}
      <div
        className="px-4 py-2.5 border-b chaldea-divider flex items-center justify-between gap-2 shrink-0"
        style={{ background: "var(--bg-header)" }}
      >
        <div className="flex items-center gap-2 min-w-0">
          {leftAction}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-medium hover:bg-[var(--bg-subtle)] cursor-pointer shrink-0"
              style={{
                background: "var(--bg-control)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              返回
            </button>
          )}
          <FgoClassIcon
            classNameName={effectiveClassName}
            size="w-5 h-5"
            alt={classLabel}
          />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span
                className="text-xs font-mono"
                style={{ color: "var(--text-muted)" }}
              >
                No.{master.collectionNo}
              </span>
              <h2
                className="text-base font-bold truncate"
                style={{ color: "var(--text-primary)" }}
              >
                {master.name}
              </h2>
              {hasCensoredDiff && (
                <span
                  className="text-xs truncate"
                  style={{ color: "var(--text-muted)" }}
                >
                  (国服: {master.cnName})
                </span>
              )}
              {servant.isInGameGrand && (
                <span
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded text-[0.6875rem] font-semibold"
                  style={{
                    background: "var(--accent-gold-bg)",
                    color: "var(--accent-gold)",
                  }}
                >
                  <Crown className="w-3 h-3" />
                  冠位
                </span>
              )}
              {isJpOnlyServant && (
                <span
                  className="inline-flex items-center px-1.5 py-0.2 rounded border text-[0.6875rem] font-semibold shrink-0"
                  style={{
                    background: "var(--status-np-bg)",
                    borderColor: "var(--status-np)",
                    color: "var(--status-np)",
                  }}
                  title="日服未来视 · 国服尚未实装"
                >
                  日服未实装
                </span>
              )}
              {master.hasJpUpgrade && serverMode === "jp" && !isJpOnlyServant && (
                <span
                  className="inline-flex items-center px-1.5 py-0.2 rounded border text-[0.6875rem] font-semibold shrink-0"
                  style={{
                    background: "var(--accent-cyan-bg)",
                    borderColor: "var(--accent-cyan-border)",
                    color: "var(--accent-cyan)",
                  }}
                  title="该从者在日服已有后续技能/宝具强化或灵衣实装"
                >
                  含日服强化
                </span>
              )}
              {master.hasUpcomingCnContent && (
                <span
                  className="inline-flex items-center px-1.5 py-0.2 rounded border text-[0.6875rem] font-medium shrink-0"
                  style={{
                    background: "var(--status-warn-bg)",
                    borderColor: "var(--status-warn)",
                    color: "var(--status-warn)",
                  }}
                  title={
                    formatOpenDate(master.upcomingCostumeOpenAt)
                      ? `国服已预载即将开放的新内容（预计 ${formatOpenDate(
                          master.upcomingCostumeOpenAt
                        )}）`
                      : "国服客户端已预载即将开放的强化或灵衣"
                  }
                >
                  国服即将开放新内容
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {onOpenInCodex && mode === "overlay" && (
            <button
              type="button"
              onClick={() => onOpenInCodex(master.id)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer"
              style={{
                background: "var(--bg-control)",
                borderColor: "var(--border-subtle)",
                color: "var(--accent-cyan)",
              }}
            >
              <ExternalLink className="w-3.5 h-3.5" />
              在图鉴页打开
            </button>
          )}
          <button
            type="button"
            onClick={() => onAddToTeam(master.id)}
            className="inline-flex items-center gap-1 px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer"
            style={
              inTeam
                ? {
                    background: "var(--accent-gold-bg)",
                    color: "var(--accent-gold)",
                    border: "1px solid var(--accent-gold-border)",
                  }
                : {
                    background: "var(--accent-gold)",
                    color: "var(--accent-gold-ink)",
                  }
            }
          >
            {inTeam ? (
              <CheckCircle2 className="w-3.5 h-3.5" />
            ) : (
              <Plus className="w-3.5 h-3.5" />
            )}
            {inTeam ? "已在配队" : "加入配队"}
          </button>
        </div>
      </div>

      {/* Main Scrollable Detail Body */}
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 space-y-4 anim-soft-fade">
        {/* Form / Costume / Transformation Switcher Bar (Mash, Ptolemaios, Jekyll/Hyde, Aoko, Melusine, etc.) */}
        {forms.length > 1 && (
          <div
            className="rounded-xl border p-2.5 flex flex-wrap items-center gap-2"
            style={{
              background: "var(--bg-control)",
              borderColor: "var(--accent-gold-border)",
            }}
          >
            <span
              className="inline-flex items-center gap-1 text-xs font-bold shrink-0"
              style={{ color: "var(--accent-gold)" }}
            >
              <Layers className="w-3.5 h-3.5" />
              形态 / 灵衣切换
            </span>
            <div className="flex flex-wrap gap-1.5">
              {forms.map((fm, idx) => {
                const active = selectedFormIdx === idx;
                return (
                  <button
                    key={fm.key}
                    type="button"
                    onClick={() => setSelectedFormIdx(idx)}
                    title={fm.subtitle}
                    className="px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer transition-colors"
                    style={
                      active
                        ? {
                            background: "var(--accent-gold-bg)",
                            borderColor: "var(--accent-gold-border)",
                            color: "var(--accent-gold)",
                            fontWeight: 700,
                          }
                        : {
                            background: "var(--bg-card)",
                            borderColor: "var(--border-subtle)",
                            color: "var(--text-secondary)",
                          }
                    }
                  >
                    {fm.label}
                  </button>
                );
              })}
            </div>
            {activeFormProfile?.subtitle && (
              <span
                className="text-xs ml-auto"
                style={{ color: "var(--text-muted)" }}
              >
                {activeFormProfile.subtitle}
              </span>
            )}
          </div>
        )}

        {/* Hero Grid: Saint Graph + Basic Info & Personal Status */}
        <div className="grid grid-cols-1 lg:grid-cols-[220px_1fr] gap-4">
          {/* Left: Saint Graph Portrait Switcher (Zero thumbnail-stretch flash!) */}
          <div className="space-y-2">
            <div
              className="relative w-full aspect-[512/724] max-h-[330px] rounded-xl overflow-hidden border flex items-center justify-center"
              style={{
                borderColor: "var(--border-strong)",
                background: "var(--bg-control)",
              }}
            >
              {/* Smooth Skeleton Placeholder while image loads */}
              {(!imgLoaded || !resolvedGraphUrl) && !imgFailed && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 animate-pulse">
                  <Sparkles
                    className="w-6 h-6 opacity-45"
                    style={{ color: "var(--accent-gold)" }}
                  />
                  <span
                    className="text-xs"
                    style={{ color: "var(--text-muted)" }}
                  >
                    正在读取无和谐立绘...
                  </span>
                </div>
              )}

              {imgFailed && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-3 text-center">
                  <span
                    className="text-xs"
                    style={{ color: "var(--text-muted)" }}
                  >
                    立绘加载失败
                  </span>
                  <button
                    type="button"
                    onClick={() => setImgRetryKey((k) => k + 1)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs cursor-pointer"
                    style={{
                      background: "var(--bg-card)",
                      borderColor: "var(--border-strong)",
                      color: "var(--accent-gold)",
                    }}
                  >
                    <RefreshCw className="w-3 h-3" />
                    重试加载
                  </button>
                </div>
              )}

              {resolvedGraphUrl && !imgFailed && (
                <img
                  key={`${resolvedGraphUrl}#${imgRetryKey}`}
                  src={resolvedGraphUrl}
                  alt={`${master.name} ${currentGraph?.label ?? ""}`}
                  onLoad={() => setImgLoaded(true)}
                  onError={() => setImgFailed(true)}
                  className="w-full h-full object-cover transition-opacity duration-200"
                  style={{ opacity: imgLoaded ? 1 : 0 }}
                />
              )}
              <div className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-black/75 text-xs font-bold text-[#f5d07a]">
                ★{master.rarity} · C{master.cost}
              </div>
              {playerNpLv > 0 && (
                <div
                  className="absolute top-2 right-2 px-2 py-0.5 rounded text-xs font-bold border"
                  style={{
                    background:
                      playerNpLv >= 5
                        ? "rgba(240, 194, 100, 0.95)"
                        : "rgba(14, 116, 204, 0.92)",
                    color: playerNpLv >= 5 ? "#090f1d" : "#fff",
                    borderColor: "rgba(255,255,255,0.35)",
                  }}
                >
                  {playerNpLv}宝
                </div>
              )}
            </div>
            {currentGraph?.availability === "cn_upcoming" && (
              <div
                className="rounded-lg border px-2 py-1 text-[0.6875rem] leading-snug"
                style={{
                  background: "var(--status-warn-bg)",
                  borderColor: "var(--status-warn)",
                  color: "var(--status-warn)",
                }}
              >
                {serverMode === "cn"
                  ? "国服未开放（暂不计入灵衣特性）"
                  : "国服即将开放（日服已实装）"}
                {formatOpenDate(currentGraph.openAt) && (
                  <span className="ml-1 opacity-90">
                    · 预计 {formatOpenDate(currentGraph.openAt)}
                  </span>
                )}
              </div>
            )}
            {currentGraph?.availability === "jp_only" && !isJpOnlyServant && (
              <div
                className="rounded-lg border px-2 py-1 text-[0.6875rem] leading-snug"
                style={{
                  background: "var(--status-np-bg)",
                  borderColor: "var(--status-np)",
                  color: "var(--status-np)",
                }}
              >
                日服实装灵衣（国服未实装）
              </div>
            )}
            {visibleCharaGraphs.length > 1 && (
              <div className="flex flex-wrap gap-1">
                {visibleCharaGraphs.map((g, i) => {
                  const openStr = formatOpenDate(g.openAt);
                  const isUpcoming = g.availability === "cn_upcoming";
                  const isJpCostume =
                    g.availability === "jp_only" && !isJpOnlyServant;
                  const graphTitle = isUpcoming
                    ? openStr
                      ? `国服预计 ${openStr} 开放（暂不计入国服灵衣特性）`
                      : "国服尚未正式开放（暂不计入国服灵衣特性）"
                    : isJpCostume
                    ? "日服已实装灵衣，国服尚未实装"
                    : g.label;
                  return (
                    <button
                      key={g.stage}
                      type="button"
                      onClick={() => setSelectedGraphIdx(i)}
                      title={graphTitle}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs border cursor-pointer transition-colors"
                      style={
                        selectedGraphIdx === i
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
                      <span>{g.label}</span>
                      {isUpcoming && (
                        <span
                          className="px-1 py-0 rounded text-[0.625rem] font-semibold leading-tight"
                          style={{
                            background: "var(--status-warn-bg)",
                            color: "var(--status-warn)",
                          }}
                        >
                          即将开放
                        </span>
                      )}
                      {isJpCostume && (
                        <span
                          className="px-1 py-0 rounded text-[0.625rem] font-semibold leading-tight"
                          style={{
                            background: "var(--status-np-bg)",
                            color: "var(--status-np)",
                          }}
                        >
                          日服
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right: Overview + Personal Cultivation + Base Stats */}
          <div className="space-y-3 min-w-0">
            {/* Metadata Chips */}
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span
                className="px-2 py-0.5 rounded-lg border font-medium"
                style={{
                  background: "var(--bg-control)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                {classLabel}
              </span>
              <span
                className="px-2 py-0.5 rounded-lg border"
                style={{
                  background: "var(--bg-control)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-secondary)",
                }}
              >
                阵营：{attrCn}
              </span>
              <span
                className="px-2 py-0.5 rounded-lg border"
                style={{
                  background: "var(--bg-control)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-secondary)",
                }}
              >
                性别：{genderCn}
              </span>
              {(master.selfNpCharge ?? 0) > 0 && (
                <span
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border font-medium"
                  style={{
                    background: "var(--accent-cyan-bg)",
                    borderColor: "var(--accent-cyan-border)",
                    color: "var(--accent-cyan)",
                  }}
                >
                  <Zap className="w-3 h-3" />
                  技能自充 {master.selfNpCharge}%
                </span>
              )}
              {detail?.cv && (
                <span
                  className="px-2 py-0.5 rounded-lg border"
                  style={{
                    background: "var(--bg-control)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-muted)",
                  }}
                >
                  CV：{detail.cv}
                </span>
              )}
              {detail?.illustrator && (
                <span
                  className="px-2 py-0.5 rounded-lg border"
                  style={{
                    background: "var(--bg-control)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-muted)",
                  }}
                >
                  画师：{detail.illustrator}
                </span>
              )}
            </div>

            {/* Personal Account Status Box */}
            {isJpOnlyServant && !servant.owned ? (
              <div
                className="rounded-xl border p-3 flex items-center justify-between gap-2 text-xs"
                style={{
                  background: "var(--status-np-bg)",
                  borderColor: "var(--status-np)",
                  color: "var(--status-np)",
                }}
              >
                <span className="font-semibold">日服未来视 · 国服未实装</span>
                <span className="opacity-85">
                  仅用于未来视参考与预演配队，国服尚无法获取
                </span>
              </div>
            ) : (
              hasAccount && (
              <div
                className="rounded-xl border p-3 space-y-2"
                style={{
                  background: "var(--bg-control)",
                  borderColor: servant.owned
                    ? "var(--accent-gold-border)"
                    : "var(--border-subtle)",
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-[0.8125rem]">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="font-semibold"
                      style={{
                        color: servant.owned
                          ? "var(--accent-gold)"
                          : "var(--text-muted)",
                      }}
                    >
                      {servant.owned ? "已持有" : "未持有"}
                    </span>
                    {servant.bestOwned && (
                      <>
                        <span
                          className="font-semibold"
                          style={{ color: "var(--text-primary)" }}
                        >
                          Lv.{servant.bestOwned.lv}
                          {servant.bestOwned.exceedCount > 0 && (
                            <span
                              className="ml-1 text-xs"
                              style={{ color: "var(--accent-gold)" }}
                            >
                              (圣杯×{servant.bestOwned.exceedCount})
                            </span>
                          )}
                        </span>
                        <span
                          className="px-1.5 py-0.2 rounded font-bold border"
                          style={{
                            background: "var(--accent-gold-bg)",
                            borderColor: "var(--accent-gold-border)",
                            color: "var(--accent-gold)",
                          }}
                        >
                          {servant.bestOwned.npLv}宝
                        </span>
                        <span style={{ color: "var(--text-secondary)" }}>
                          技能 {servant.bestOwned.skillLv1}/
                          {servant.bestOwned.skillLv2}/
                          {servant.bestOwned.skillLv3}
                        </span>
                        {hasAnyAppendLv && (
                          <span
                            className="text-xs"
                            style={{ color: "var(--accent-cyan)" }}
                            title="附加技能（被动 A1~A5）当前等级"
                          >
                            被动 {playerAppendLvs.slice(0, 5).map((v) => (v > 0 ? v : "-")).join("/")}
                          </span>
                        )}
                      </>
                    )}
                  </div>

                  <div
                    className="flex items-center gap-2.5 text-xs"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {(servant.coinCount ?? 0) > 0 && (
                      <span className="inline-flex items-center gap-1">
                        <Coins
                          className="w-3.5 h-3.5"
                          style={{ color: "var(--accent-gold)" }}
                        />
                        硬币 {servant.coinCount}
                      </span>
                    )}
                    {(servant.ownedCopies?.length ?? 0) > 1 && (
                      <span className="inline-flex items-center gap-1">
                        <Archive className="w-3.5 h-3.5" />
                        共 {servant.ownedCopies!.length} 张副本
                      </span>
                    )}
                    {(servant.presentBoxCount ?? 0) > 0 && (
                      <span
                        className="inline-flex items-center gap-1"
                        style={{ color: "var(--status-bond)" }}
                      >
                        <Gift className="w-3.5 h-3.5" />
                        礼物箱 ×{servant.presentBoxCount}
                      </span>
                    )}
                  </div>
                </div>

                {/* Bond Progress */}
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between text-xs">
                    <span style={{ color: "var(--text-primary)" }}>
                      当前羁绊：
                      <strong>
                        绊 {servant.bondRank} / {servant.bondCap}
                      </strong>
                      <span
                        className="ml-2 text-xs"
                        style={{ color: "var(--text-muted)" }}
                      >
                        (累计 {servant.bondPoints.toLocaleString()})
                      </span>
                    </span>
                    <span
                      className="text-xs"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {servant.bondCategory === "max15"
                        ? "已满 15 绊（全队+25%羁绊）"
                        : `距下级 ${servant.needNextLv.toLocaleString()} · 距上限 ${servant.needCurrentCap.toLocaleString()} · 距15绊 ${servant.needMax15.toLocaleString()}`}
                    </span>
                  </div>
                  <div
                    className="w-full h-1.5 rounded-full overflow-hidden"
                    style={{ background: "var(--bg-card)" }}
                  >
                    <div
                      className="h-full"
                      style={{
                        width: `${Math.round(servant.rankProgress * 100)}%`,
                        background:
                          servant.bondCategory === "max15"
                            ? "var(--accent-gold)"
                            : servant.bondCategory === "capped"
                            ? "var(--status-danger)"
                            : "var(--accent-cyan)",
                      }}
                    />
                  </div>
                </div>
              </div>
              )
            )}

            {/* Stats Table (Lv Base / Max / 90 / 100 / 120) */}
            <div className="rounded-xl chaldea-card p-3 space-y-2.5">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[0.8125rem]">
                <div
                  className="rounded-lg p-2 border"
                  style={{
                    background: "var(--bg-control)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <div
                    className="text-[0.6875rem]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    满级 ATK / HP
                  </div>
                  <div
                    className="font-bold mt-0.5 tabular-nums"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {(detail?.atkMax ?? master.atkMax ?? 0).toLocaleString()} /{" "}
                    {(detail?.hpMax ?? master.hpMax ?? 0).toLocaleString()}
                  </div>
                </div>
                <div
                  className="rounded-lg p-2 border"
                  style={{
                    background: "var(--bg-control)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <div
                    className="text-[0.6875rem]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    Lv.90 ATK / HP
                  </div>
                  <div
                    className="font-bold mt-0.5 tabular-nums"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {(detail?.atkLv90 ?? 0).toLocaleString()} /{" "}
                    {(detail?.hpLv90 ?? 0).toLocaleString()}
                  </div>
                </div>
                <div
                  className="rounded-lg p-2 border"
                  style={{
                    background: "var(--bg-control)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <div
                    className="text-[0.6875rem]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    Lv.100 ATK / HP
                  </div>
                  <div
                    className="font-bold mt-0.5 tabular-nums"
                    style={{ color: "var(--accent-cyan)" }}
                  >
                    {(detail?.atkLv100 ?? 0).toLocaleString()} /{" "}
                    {(detail?.hpLv100 ?? 0).toLocaleString()}
                  </div>
                </div>
                <div
                  className="rounded-lg p-2 border"
                  style={{
                    background: "var(--bg-control)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <div
                    className="text-[0.6875rem]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    Lv.120 ATK / HP
                  </div>
                  <div
                    className="font-bold mt-0.5 tabular-nums"
                    style={{ color: "var(--accent-gold)" }}
                  >
                    {(detail?.atkLv120 ?? 0).toLocaleString()} /{" "}
                    {(detail?.hpLv120 ?? 0).toLocaleString()}
                  </div>
                </div>
              </div>

              {/* Command Cards + Hits + NP Rate */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t chaldea-divider text-xs">
                <div className="flex items-center gap-1">
                  <span
                    className="text-xs mr-1"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    配卡
                  </span>
                  {(detail?.cards ?? master.cards ?? []).map((c, idx) => {
                    const st = cardLabelAndColor(c);
                    return (
                      <span
                        key={idx}
                        style={{
                          background: st.bg,
                          borderColor: st.border,
                          color: st.text,
                        }}
                        className="px-1.5 py-0.5 rounded border text-[0.6875rem] font-bold"
                      >
                        {c === "buster" ? "红" : c === "arts" ? "蓝" : "绿"}
                      </span>
                    );
                  })}
                </div>
                {detail && (
                  <div
                    className="flex flex-wrap items-center gap-2.5 text-xs tabular-nums"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <span>
                      Hits: 红{detail.hits.buster ?? "-"} / 蓝
                      {detail.hits.arts ?? "-"} / 绿{detail.hits.quick ?? "-"} /
                      EX{detail.hits.extra ?? "-"}
                    </span>
                    {detail.npRate.arts !== undefined && (
                      <span>
                        NP率:{" "}
                        <strong style={{ color: "var(--accent-cyan)" }}>
                          {detail.npRate.arts.toFixed(2)}%
                        </strong>{" "}
                        (受击 {(detail.npRate.def ?? 0).toFixed(1)}%)
                      </span>
                    )}
                    <span>集星 {detail.starAbsorb}</span>
                    <span>
                      掉星 {(detail.starGen / 10).toFixed(1)}%
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Matched 20% Trait Bond CEs */}
            <div className="rounded-xl chaldea-card p-3 space-y-2">
              <div
                className="text-xs font-semibold flex items-center justify-between"
                style={{ color: "var(--accent-gold)" }}
              >
                <span className="inline-flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" />
                  可吃 20% 特性羁绊礼装 ({matched20Ces.length} 张)
                </span>
              </div>
              {matched20Ces.length === 0 ? (
                <div
                  className="text-xs"
                  style={{ color: "var(--text-muted)" }}
                >
                  暂无匹配的常驻 20% 特性羁绊礼装
                </div>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {matched20Ces.map((item) => (
                    <div
                      key={item.ce.id}
                      title={`触发条件：${item.traitHint}${
                        item.isConditionalStage
                          ? `\n⚠ 仅【${item.stageHint}】形态生效`
                          : ""
                      }`}
                      className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border text-xs ${
                        hasAccount && !item.owned ? "opacity-55" : ""
                      }`}
                      style={{
                        background: "var(--bg-control)",
                        borderColor: item.isConditionalStage
                          ? "var(--status-warn)"
                          : "var(--border-subtle)",
                      }}
                    >
                      <img
                        src={resolveFgoImageUrl(item.ce.face)}
                        alt={item.ce.name}
                        className={`w-6 h-6 rounded object-cover ${
                          hasAccount && !item.owned ? "grayscale" : ""
                        }`}
                      />
                      <div>
                        <div
                          className="font-medium leading-tight"
                          style={{ color: "var(--text-primary)" }}
                        >
                          {item.ce.name}
                          {item.isConditionalStage && (
                            <span
                              className="ml-1 text-[0.6875rem]"
                              style={{ color: "var(--status-warn)" }}
                            >
                              [限:{item.stageHint}]
                            </span>
                          )}
                        </div>
                        <div
                          className="text-[0.6875rem] leading-tight"
                          style={{ color: "var(--status-safe)" }}
                        >
                          {item.traitHint}
                          {hasAccount && !item.owned ? " · 未持有" : ""}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Loading indicator for SQLite detail */}
        {loading && (
          <div
            className="rounded-xl chaldea-card p-6 text-center text-xs"
            style={{ color: "var(--text-secondary)" }}
          >
            正在加载从者完整技能与宝具数据...
          </div>
        )}

        {!loading && !detail && (
          <div
            className="rounded-xl chaldea-card p-5 text-center text-xs space-y-1"
            style={{ color: "var(--text-secondary)" }}
          >
            <div>当前本地缓存尚未包含该从者的完整技能与宝具详情。</div>
            <div style={{ color: "var(--text-muted)" }}>
              请点击右上角「国服库」按钮刷新一次图鉴数据即可自动补全。
            </div>
          </div>
        )}

        {/* Noble Phantasm Detail Section */}
        {activeNp && detail && (
          <section className="rounded-xl chaldea-card p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                className="flex items-center gap-1.5 text-sm font-bold"
                style={{ color: "var(--accent-gold)" }}
              >
                <Swords className="w-4 h-4" />
                宝具详情
              </div>
              {filteredNps.length > 1 && (
                <div className="flex flex-wrap gap-1">
                  {(() => {
                    const hasFutureNp = filteredNps.some(
                      (n) =>
                        n.availability === "jp_only" ||
                        n.availability === "cn_upcoming"
                    );
                    let seenCnCurrent = false;
                    return filteredNps.map((np, i) => {
                      const st = npCardStyle(np.card as NpCardType);
                      const openStr = formatOpenDate(np.openAt);
                      let availTag = "";
                      if (np.availability === "jp_only" && !isJpOnlyServant) {
                        availTag = "日服强化";
                      } else if (np.availability === "cn_upcoming") {
                        availTag = "即将开放";
                      } else if (
                        serverMode === "jp" &&
                        hasFutureNp &&
                        (np.availability ?? "cn") === "cn" &&
                        !seenCnCurrent
                      ) {
                        seenCnCurrent = true;
                        availTag = "国服当前";
                      }
                      const btnTitle =
                        np.availability === "cn_upcoming"
                          ? openStr
                            ? `国服预计 ${openStr} 开放`
                            : "国服即将开放宝具强化"
                          : np.availability === "jp_only" && !isJpOnlyServant
                          ? "日服已实装宝具强化，国服尚未实装"
                          : np.name;
                      return (
                        <button
                          key={np.id}
                          type="button"
                          onClick={() => setSelectedNpIdx(i)}
                          title={btnTitle}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-xs cursor-pointer"
                          style={
                            selectedNpIdx === i
                              ? {
                                  background: st.bg,
                                  borderColor: st.border,
                                  color: st.text,
                                  fontWeight: 600,
                                }
                              : {
                                  background: "var(--bg-control)",
                                  borderColor: "var(--border-subtle)",
                                  color: "var(--text-secondary)",
                                }
                          }
                        >
                          <span>
                            {st.short}·{NP_TARGET_LABELS[np.targetType]} ·{" "}
                            {np.name.slice(0, 8)}
                            {np.isStrengthened ? " ▲" : ""}
                          </span>
                          {availTag && (
                            <span
                              className="px-1 py-0 rounded text-[0.625rem] font-semibold leading-tight"
                              style={
                                np.availability === "jp_only"
                                  ? {
                                      background: "var(--status-np-bg)",
                                      color: "var(--status-np)",
                                    }
                                  : np.availability === "cn_upcoming"
                                  ? {
                                      background: "var(--status-warn-bg)",
                                      color: "var(--status-warn)",
                                    }
                                  : {
                                      background: "var(--accent-cyan-bg)",
                                      color: "var(--accent-cyan)",
                                    }
                              }
                            >
                              {availTag}
                            </span>
                          )}
                        </button>
                      );
                    });
                  })()}
                </div>
              )}
            </div>

            {(() => {
              const st = npCardStyle(activeNp.card as NpCardType);
              const npOpenStr = formatOpenDate(activeNp.openAt);
              const npUncompleted = isUncompletedCnUpgrade(activeNp);
              return (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      style={{
                        background: st.bg,
                        color: st.text,
                        borderColor: st.border,
                      }}
                      className="px-2 py-0.5 rounded-md border text-xs font-bold"
                    >
                      {NP_CARD_LABELS[activeNp.card]} ·{" "}
                      {NP_TARGET_LABELS[activeNp.targetType]}
                    </span>
                    <span
                      className="text-sm font-bold"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {activeNp.name}
                    </span>
                    {activeNp.rank && (
                      <span
                        className="text-xs px-1.5 py-0.2 rounded border"
                        style={{
                          background: "var(--bg-control)",
                          borderColor: "var(--border-subtle)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {activeNp.rank} · {activeNp.npType}
                      </span>
                    )}
                    {activeNp.hits > 0 && (
                      <span
                        className="text-xs"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {activeNp.hits} Hits
                      </span>
                    )}
                    {activeNp.availability === "jp_only" && (
                      <span
                        className="px-1.5 py-0.2 rounded border text-[0.6875rem] font-semibold"
                        style={{
                          background: "var(--status-np-bg)",
                          borderColor: "var(--status-np)",
                          color: "var(--status-np)",
                        }}
                        title="数值表与倍率已自动中文化，效果描述保留日服原文"
                      >
                        {!isJpOnlyServant || activeNp.isStrengthened
                          ? "日服未实装强化"
                          : "日服未实装"}
                      </span>
                    )}
                    {activeNp.availability === "cn_upcoming" && (
                      <span
                        className="px-1.5 py-0.2 rounded border text-[0.6875rem] font-semibold"
                        style={{
                          background: "var(--status-warn-bg)",
                          borderColor: "var(--status-warn)",
                          color: "var(--status-warn)",
                        }}
                        title={
                          npOpenStr
                            ? `国服预计 ${npOpenStr} 开放`
                            : "国服客户端已预载，尚未开放"
                        }
                      >
                        国服即将开放{npOpenStr ? ` · ${npOpenStr}` : ""}
                      </span>
                    )}
                    {npUncompleted && (
                      <span
                        className="px-1.5 py-0.2 rounded border text-[0.6875rem] font-semibold"
                        style={{
                          background: "var(--status-warn-bg)",
                          borderColor: "var(--status-warn)",
                          color: "var(--status-warn)",
                        }}
                        title="国服已开放该强化本，但你当前账号尚未通关"
                      >
                        强化本未通关
                      </span>
                    )}
                  </div>
                  {activeNp.availability === "jp_only" && (
                    <div
                      className="text-[0.6875rem]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      注：下方结构化倍率/OC 数值表已自动中文化，描述文本保留日服原文。
                    </div>
                  )}

                  {/* Special Attack Target Chips (Clickable -> Filter Page!) */}
                  {activeNp.specialTargets.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span
                        className="inline-flex items-center gap-1 font-medium"
                        style={{ color: "var(--status-np)" }}
                      >
                        <Crosshair className="w-3.5 h-3.5" />
                        宝具特攻目标：
                      </span>
                      {activeNp.specialTargets.map((sp) => (
                        <button
                          key={`${sp.key}-${sp.kind}`}
                          type="button"
                          onClick={() => onFilterBySpecialTarget?.(sp.key)}
                          title={
                            onFilterBySpecialTarget
                              ? `点击反向筛选具有「${sp.label}」特攻的从者`
                              : sp.label
                          }
                          className="px-2 py-0.5 rounded-lg border text-xs font-medium cursor-pointer hover:opacity-85"
                          style={{
                            background: "var(--status-np-bg)",
                            borderColor: "var(--status-np)",
                            color: "var(--status-np)",
                          }}
                        >
                          {sp.label}
                          <span className="ml-1 opacity-75 text-[0.6875rem]">
                            {sp.kind === "np_damage" ? "倍率" : "前置状态"}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  <p
                    className="text-[0.8125rem] leading-relaxed whitespace-pre-line rounded-lg p-2.5 border"
                    style={{
                      background: "var(--bg-control)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {activeNp.detail}
                  </p>

                  {/* NP Lv1~Lv5 Damage Multiplier Table */}
                  {activeNp.npDamageValues.length > 0 && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs border-collapse text-center">
                        <thead>
                          <tr
                            style={{
                              background: "var(--bg-control)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            <th className="py-1.5 px-2 text-left border chaldea-divider">
                              宝具等级倍率
                            </th>
                            {[1, 2, 3, 4, 5].map((lv) => (
                              <th
                                key={lv}
                                className="py-1.5 px-2 border chaldea-divider"
                                style={
                                  playerNpLv === lv
                                    ? {
                                        background: "var(--accent-gold-bg)",
                                        color: "var(--accent-gold)",
                                      }
                                    : undefined
                                }
                              >
                                {lv}宝
                                {playerNpLv === lv ? " ★" : ""}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          <tr>
                            <td
                              className="py-1.5 px-2 text-left border chaldea-divider font-medium"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              伤害倍率
                            </td>
                            {[0, 1, 2, 3, 4].map((idx) => {
                              const v = activeNp.npDamageValues[idx];
                              const isMine = playerNpLv === idx + 1;
                              return (
                                <td
                                  key={idx}
                                  className="py-1.5 px-2 border chaldea-divider font-semibold tabular-nums"
                                  style={
                                    isMine
                                      ? {
                                          background: "var(--accent-gold-bg)",
                                          color: "var(--accent-gold)",
                                        }
                                      : { color: "var(--text-primary)" }
                                  }
                                >
                                  {v ? `${(v / 10).toFixed(0)}%` : "-"}
                                </td>
                              );
                            })}
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  )}

                  {/* OC Scalings */}
                  {activeNp.ocScalings.length > 0 && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs border-collapse text-center">
                        <thead>
                          <tr
                            style={{
                              background: "var(--bg-control)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            <th className="py-1 px-2 text-left border chaldea-divider">
                              宝具附带 / OC 数值
                            </th>
                            {["OC1", "OC2", "OC3", "OC4", "OC5"].map((oc) => (
                              <th
                                key={oc}
                                className="py-1 px-2 border chaldea-divider"
                              >
                                {oc}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {activeNp.ocScalings.map((sc, i) => (
                            <tr key={i}>
                              <td
                                className="py-1 px-2 text-left border chaldea-divider"
                                style={{ color: "var(--text-secondary)" }}
                              >
                                {sc.label}
                              </td>
                              {sc.values.length === 1 ? (
                                <td
                                  colSpan={5}
                                  className="py-1 px-2 border chaldea-divider font-medium"
                                  style={{ color: "var(--text-primary)" }}
                                >
                                  固定 {sc.values[0]}
                                </td>
                              ) : (
                                [0, 1, 2, 3, 4].map((j) => (
                                  <td
                                    key={j}
                                    className="py-1 px-2 border chaldea-divider tabular-nums"
                                    style={{ color: "var(--text-primary)" }}
                                  >
                                    {sc.values[j] ?? "-"}
                                  </td>
                                ))
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })()}
          </section>
        )}

        {/* Active Skills 1~3 */}
        {detail && groupedSkills.length > 0 && (
          <section className="rounded-xl chaldea-card p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div
                className="flex items-center gap-1.5 text-sm font-bold"
                style={{ color: "var(--accent-cyan)" }}
              >
                <BookOpen className="w-4 h-4" />
                主动技能
                {activeFormProfile && (
                  <span
                    className="text-xs font-normal ml-1"
                    style={{ color: "var(--text-muted)" }}
                  >
                    （{activeFormProfile.label}）
                  </span>
                )}
              </div>
            </div>

            <div className="space-y-3">
              {groupedSkills.map(({ num, versions }) => {
                const vIdx = Math.min(skillVersionIdx[num] ?? 0, versions.length - 1);
                const sk = versions[vIdx];
                const myLv = playerSkillLvs[num - 1] ?? 0;
                const cdStart = sk.coolDown[0];
                const cdEnd = sk.coolDown[sk.coolDown.length - 1];
                return (
                  <div
                    key={`${num}-${sk.id}`}
                    className="rounded-xl border p-3 space-y-2"
                    style={{
                      background: "var(--bg-control)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        {sk.icon && (
                          <img
                            src={resolveFgoImageUrl(sk.icon)}
                            alt=""
                            className="w-8 h-8 rounded-lg object-contain shrink-0 bg-black/25 p-0.5"
                          />
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span
                              className="px-1.5 py-0.2 rounded text-[0.6875rem] font-bold"
                              style={{
                                background: "var(--accent-cyan-bg)",
                                color: "var(--accent-cyan)",
                              }}
                            >
                              技能 {num}
                            </span>
                            <span
                              className="text-[0.8125rem] font-bold"
                              style={{ color: "var(--text-primary)" }}
                            >
                              {sk.name}
                            </span>
                            {(sk.availability ?? "cn") === "cn" &&
                              sk.formLabel &&
                              !sk.isStrengthened && (
                                <span
                                  className="px-1.5 py-0.2 rounded text-[0.6875rem] font-semibold"
                                  style={{
                                    background: "var(--accent-cyan-bg)",
                                    color: "var(--accent-cyan)",
                                  }}
                                >
                                  {sk.formLabel}
                                </span>
                              )}
                            {(sk.availability ?? "cn") === "cn" && sk.isStrengthened && (
                              <span
                                className="px-1.5 py-0.2 rounded text-[0.6875rem] font-semibold"
                                style={{
                                  background: "var(--accent-gold-bg)",
                                  color: "var(--accent-gold)",
                                }}
                              >
                                {sk.formLabel || "已强化"}
                              </span>
                            )}
                            {sk.availability === "jp_only" && (
                              <span
                                className="px-1.5 py-0.2 rounded border text-[0.6875rem] font-semibold"
                                style={{
                                  background: "var(--status-np-bg)",
                                  borderColor: "var(--status-np)",
                                  color: "var(--status-np)",
                                }}
                                title="数值表已自动中文化，效果描述保留日服原文"
                              >
                                {!isJpOnlyServant || sk.isStrengthened
                                  ? "日服未实装强化"
                                  : "日服未实装"}
                              </span>
                            )}
                            {sk.availability === "cn_upcoming" && (() => {
                              const openStr = formatOpenDate(sk.openAt);
                              return (
                                <span
                                  className="px-1.5 py-0.2 rounded border text-[0.6875rem] font-semibold"
                                  style={{
                                    background: "var(--status-warn-bg)",
                                    borderColor: "var(--status-warn)",
                                    color: "var(--status-warn)",
                                  }}
                                  title={
                                    openStr
                                      ? `国服预计 ${openStr} 开放`
                                      : "国服客户端已预载，尚未开放"
                                  }
                                >
                                  国服即将开放{openStr ? ` · ${openStr}` : ""}
                                </span>
                              );
                            })()}
                            {isUncompletedCnUpgrade(sk) && (
                              <span
                                className="px-1.5 py-0.2 rounded border text-[0.6875rem] font-semibold"
                                style={{
                                  background: "var(--status-warn-bg)",
                                  borderColor: "var(--status-warn)",
                                  color: "var(--status-warn)",
                                }}
                                title="国服已开放该强化本，但你当前账号尚未通关"
                              >
                                强化本未通关
                              </span>
                            )}
                            {myLv > 0 && vIdx === 0 && (
                              <span
                                className="px-1.5 py-0.2 rounded text-[0.6875rem] font-semibold"
                                style={{
                                  background: "var(--status-safe-bg)",
                                  color: "var(--status-safe)",
                                }}
                              >
                                当前 Lv.{myLv}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {versions.length > 1 && (
                          <div className="inline-flex rounded-lg border chaldea-divider overflow-hidden text-[0.6875rem]">
                            {(() => {
                              const hasFutureVer = versions.some(
                                (v) =>
                                  v.availability === "jp_only" ||
                                  v.availability === "cn_upcoming"
                              );
                              let cnSeen = 0;
                              let jpSeen = 0;
                              return versions.map((ver, idx) => {
                                const openStr = formatOpenDate(ver.openAt);
                                let tabLabel = "";
                                let tabTitle: string | undefined;
                                if (ver.formLabel) {
                                  tabLabel = ver.formLabel;
                                  tabTitle = `灵基/形态技能：${ver.formLabel}`;
                                } else if (
                                  ver.availability === "jp_only" &&
                                  !isJpOnlyServant
                                ) {
                                  jpSeen += 1;
                                  tabLabel =
                                    jpSeen === 1
                                      ? "日服强化"
                                      : `日服强化${jpSeen}`;
                                  tabTitle = "日服已实装强化，国服尚未实装";
                                } else if (ver.availability === "cn_upcoming") {
                                  tabLabel = "即将开放";
                                  tabTitle = openStr
                                    ? `国服预计 ${openStr} 开放`
                                    : "国服即将开放强化";
                                } else if (
                                  serverMode === "jp" &&
                                  hasFutureVer &&
                                  (ver.availability ?? "cn") === "cn"
                                ) {
                                  cnSeen += 1;
                                  tabLabel =
                                    cnSeen === 1
                                      ? "国服当前"
                                      : `强化前${cnSeen > 2 ? cnSeen - 1 : ""}`;
                                } else {
                                  tabLabel =
                                    idx === 0
                                      ? ver.isStrengthened
                                        ? "强化后"
                                        : "状态1"
                                      : versions[0].isStrengthened
                                      ? `强化前${versions.length > 2 ? idx : ""}`
                                      : `状态${idx + 1}`;
                                }
                                return (
                                  <button
                                    key={ver.id}
                                    type="button"
                                    title={tabTitle}
                                    onClick={() =>
                                      setSkillVersionIdx((prev) => ({
                                        ...prev,
                                        [num]: idx,
                                      }))
                                    }
                                    className="px-2 py-0.5 cursor-pointer transition-colors"
                                    style={
                                      vIdx === idx
                                        ? {
                                            background: "var(--accent-gold-bg)",
                                            color: "var(--accent-gold)",
                                            fontWeight: 600,
                                          }
                                        : { color: "var(--text-secondary)" }
                                    }
                                  >
                                    {tabLabel}
                                  </button>
                                );
                              });
                            })()}
                          </div>
                        )}
                        {cdStart !== undefined && (
                          <span
                            className="text-xs tabular-nums"
                            style={{ color: "var(--text-muted)" }}
                          >
                            CD {cdStart} → {cdEnd}
                          </span>
                        )}
                      </div>
                    </div>

                    {sk.availability === "jp_only" && (
                      <div
                        className="text-[0.6875rem]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        注：下方结构化倍率数值表已自动中文化，技能描述保留日服原文。
                      </div>
                    )}

                    <p
                      className="text-[0.8125rem] leading-relaxed whitespace-pre-line"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {sk.detail}
                    </p>

                    {sk.scalings.length > 0 && (
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs border-collapse text-center">
                          <thead>
                            <tr
                              style={{
                                background: "var(--bg-card)",
                                color: "var(--text-muted)",
                              }}
                            >
                              <th className="py-1 px-2 text-left border chaldea-divider">
                                效果数值
                              </th>
                              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((lv) => (
                                <th
                                  key={lv}
                                  className="py-1 px-1 border chaldea-divider"
                                  style={
                                    myLv === lv && vIdx === 0
                                      ? {
                                          background: "var(--accent-gold-bg)",
                                          color: "var(--accent-gold)",
                                        }
                                      : undefined
                                  }
                                >
                                  {lv}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {sk.scalings.map((sc, sIdx) => (
                              <tr key={sIdx}>
                                <td
                                  className="py-1 px-2 text-left border chaldea-divider whitespace-nowrap"
                                  style={{ color: "var(--text-secondary)" }}
                                >
                                  {sc.label}
                                </td>
                                {sc.values.length === 1 ? (
                                  <td
                                    colSpan={10}
                                    className="py-1 px-2 border chaldea-divider font-medium"
                                    style={{ color: "var(--text-primary)" }}
                                  >
                                    固定 {sc.values[0]}
                                  </td>
                                ) : (
                                  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((j) => (
                                    <td
                                      key={j}
                                      className="py-1 px-1 border chaldea-divider tabular-nums"
                                      style={
                                        myLv === j + 1 && vIdx === 0
                                          ? {
                                              background:
                                                "var(--accent-gold-bg)",
                                              color: "var(--accent-gold)",
                                              fontWeight: 700,
                                            }
                                          : {
                                              color: "var(--text-primary)",
                                            }
                                      }
                                    >
                                      {sc.values[j] ?? "-"}
                                    </td>
                                  ))
                                )}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Class Passives & Append Passives */}
        {detail &&
          (detail.classPassives.length > 0 ||
            detail.appendPassives.length > 0) && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {detail.classPassives.length > 0 && (
                <section className="rounded-xl chaldea-card p-3 space-y-2">
                  <div
                    className="text-xs font-bold flex items-center gap-1.5"
                    style={{ color: "var(--text-primary)" }}
                  >
                    <Shield className="w-3.5 h-3.5" style={{ color: "var(--accent-cyan)" }} />
                    职阶技能（被动）
                  </div>
                  <div className="space-y-1.5">
                    {detail.classPassives.map((p) => (
                      <div
                        key={p.id}
                        className="flex items-start gap-2 rounded-lg p-2 border text-xs"
                        style={{
                          background: "var(--bg-control)",
                          borderColor: "var(--border-subtle)",
                        }}
                      >
                        {p.icon && (
                          <img
                            src={resolveFgoImageUrl(p.icon)}
                            alt=""
                            className="w-6 h-6 rounded shrink-0"
                          />
                        )}
                        <div className="min-w-0">
                          <div
                            className="font-semibold"
                            style={{ color: "var(--text-primary)" }}
                          >
                            {p.name}
                          </div>
                          <div
                            className="text-xs leading-snug mt-0.5"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {p.detail}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {detail.appendPassives.length > 0 && (
                <section className="rounded-xl chaldea-card p-3 space-y-2">
                  <div
                    className="text-xs font-bold flex items-center gap-1.5"
                    style={{ color: "var(--text-primary)" }}
                  >
                    <Sparkles className="w-3.5 h-3.5" style={{ color: "var(--accent-gold)" }} />
                    附加技能（Append）
                  </div>
                  <div className="space-y-1.5">
                    {detail.appendPassives.map((ap, i) => {
                      const apLv = playerAppendLvs[i] ?? 0;
                      const unlocked = apLv > 0;
                      return (
                        <div
                          key={`${ap.id}-${i}`}
                          className="flex items-start gap-2 rounded-lg p-2 border text-xs"
                          style={{
                            background: unlocked
                              ? "var(--accent-gold-bg)"
                              : "var(--bg-control)",
                            borderColor: unlocked
                              ? "var(--accent-gold-border)"
                              : "var(--border-subtle)",
                          }}
                        >
                          {ap.icon && (
                            <img
                              src={resolveFgoImageUrl(ap.icon)}
                              alt=""
                              className="w-6 h-6 rounded shrink-0"
                            />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-1.5">
                              <span
                                className="font-semibold truncate"
                                style={{ color: "var(--text-primary)" }}
                              >
                                A{i + 1} · {ap.name}
                              </span>
                              {hasAccount && servant.owned && (
                                <span
                                  className="shrink-0 px-1.5 py-0.2 rounded text-[0.6875rem] font-bold border tabular-nums"
                                  style={
                                    !hasAppendDataSynced
                                      ? {
                                          background: "var(--status-warn-bg)",
                                          borderColor: "var(--status-warn)",
                                          color: "var(--status-warn)",
                                        }
                                      : unlocked
                                      ? {
                                          background: "var(--status-safe-bg)",
                                          borderColor: "var(--status-safe)",
                                          color: "var(--status-safe)",
                                        }
                                      : {
                                          background: "var(--bg-card)",
                                          borderColor: "var(--border-subtle)",
                                          color: "var(--text-muted)",
                                        }
                                  }
                                  title={
                                    !hasAppendDataSynced
                                      ? "当前为旧版账号快照，不含附加技能数据，请重新抓包/导入一次 ac.php"
                                      : undefined
                                  }
                                >
                                  {!hasAppendDataSynced
                                    ? "请重新同步"
                                    : unlocked
                                    ? `Lv.${apLv}`
                                    : "未开启"}
                                </span>
                              )}
                            </div>
                            <div
                              className="text-xs leading-snug mt-0.5"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {ap.detail.replace(
                                /\{\{[^}]+\}\}%?/g,
                                i === 3 ? "20%～30%（Lv.1～10）" : "（随等级提升）"
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}
            </div>
          )}

        {/* Skill Special Targets (if any) */}
        {(master.skillSpecialTargets?.length ?? 0) > 0 && (
          <section className="rounded-xl chaldea-card p-3 space-y-2">
            <div
              className="text-xs font-bold flex items-center gap-1.5"
              style={{ color: "var(--status-np)" }}
            >
              <Crosshair className="w-3.5 h-3.5" />
              技能特攻目标
            </div>
            <div className="flex flex-wrap gap-1.5">
              {master.skillSpecialTargets!.map((sp) => (
                <button
                  key={sp.key}
                  type="button"
                  onClick={() => onFilterBySpecialTarget?.(sp.key)}
                  className="px-2 py-0.5 rounded-lg border text-xs cursor-pointer hover:opacity-85"
                  style={{
                    background: "var(--status-np-bg)",
                    borderColor: "var(--status-np)",
                    color: "var(--status-np)",
                  }}
                >
                  {sp.label}
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Traits & Stage-Conditional Traits */}
        <section className="rounded-xl chaldea-card p-3 space-y-2.5">
          <div className="flex items-center justify-between">
            <span
              className="text-xs font-bold"
              style={{ color: "var(--text-primary)" }}
            >
              特性标签（{visibleTraits.length}）
            </span>
            {onFilterByTrait && (
              <span
                className="text-xs"
                style={{ color: "var(--text-muted)" }}
              >
                点击任意特性可反向筛选同类从者
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {visibleTraits.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => onFilterByTrait?.(t)}
                className="px-2 py-0.5 rounded-lg border text-xs transition-colors hover:border-[var(--accent-gold-border)] cursor-pointer"
                style={{
                  background: "var(--bg-control)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-secondary)",
                }}
              >
                {formatTraitLabel(t)}
              </button>
            ))}
          </div>

          {master.stageTraits && master.stageTraits.length > 1 && (
            <div className="pt-2 border-t chaldea-divider space-y-1.5">
              <div
                className="text-xs font-semibold"
                style={{ color: "var(--status-warn)" }}
              >
                不同再临 / 灵衣形态特性差异：
              </div>
              {master.stageTraits.map((st, idx) => {
                const others = master.stageTraits!.filter((_, j) => j !== idx);
                const uniqueHere = st.traits.filter(
                  (t) =>
                    !t.startsWith("svt:") &&
                    others.some((o) => !o.traits.includes(t))
                );
                return (
                  <div
                    key={st.label}
                    className="text-xs flex flex-wrap items-center gap-1"
                  >
                    <span
                      className="font-semibold px-1.5 py-0.2 rounded"
                      style={{
                        background: "var(--status-warn-bg)",
                        color: "var(--status-warn)",
                      }}
                    >
                      {st.label}
                    </span>
                    <span style={{ color: "var(--text-secondary)" }}>
                      {uniqueHere.length > 0
                        ? uniqueHere.map(formatTraitLabel).join(" / ")
                        : "（无独有额外特性）"}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Bond 10 Exclusive CE + Collapsible Bond 1~15 Growth Table */}
        {master.bondEquipId && (
          <section className="rounded-xl chaldea-card p-3 space-y-2">
            <div
              className="text-xs font-bold flex items-center justify-between"
              style={{ color: "var(--status-bond)" }}
            >
              <span>专属 10 绊概念礼装</span>
              {hasAccount && (
                <span
                  className="text-[11px] font-medium"
                  style={{
                    color: ownedCeIds.has(master.bondEquipId)
                      ? "var(--status-safe)"
                      : "var(--text-muted)",
                  }}
                >
                  {ownedCeIds.has(master.bondEquipId) ? "已持有" : "未获得"}
                </span>
              )}
            </div>
            <div className="flex items-start gap-2.5">
              {master.bondEquipFace && (
                <img
                  src={resolveFgoImageUrl(master.bondEquipFace)}
                  alt={master.bondEquipName}
                  className="w-12 h-12 rounded-lg border object-cover shrink-0"
                  style={{ borderColor: "var(--rarity-4)" }}
                />
              )}
              <div className="min-w-0 space-y-1">
                <div
                  className="text-[0.8125rem] font-semibold"
                  style={{ color: "var(--text-primary)" }}
                >
                  {master.bondEquipName}
                </div>
                <p
                  className="text-xs leading-relaxed"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {master.bondEquipDetail}
                </p>
              </div>
            </div>
          </section>
        )}

        {master.bondGrowth.length > 0 && (
          <section className="rounded-xl chaldea-card p-3 space-y-2">
            <button
              type="button"
              onClick={() => setShowBondTable(!showBondTable)}
              className="w-full flex items-center justify-between text-[0.8125rem] font-bold cursor-pointer"
              style={{ color: "var(--text-primary)" }}
            >
              <span>羁绊 1~15 级需求点数与圣晶石奖励</span>
              <span style={{ color: "var(--accent-cyan)" }}>
                {showBondTable ? "收起" : "展开"}
              </span>
            </button>
            {showBondTable && (
              <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5 text-xs">
                {master.bondGrowth.slice(0, 15).map((cum, idx) => {
                  const lv = idx + 1;
                  const prev = idx > 0 ? master.bondGrowth[idx - 1] : 0;
                  const step = cum - prev;
                  const sq = sqRewardForNextRank(master.rarity, lv - 1);
                  const reached = hasAccount && servant.bondRank >= lv;
                  return (
                    <div
                      key={lv}
                      className="rounded-lg p-1.5 border"
                      style={{
                        background: reached
                          ? "var(--status-safe-bg)"
                          : "var(--bg-control)",
                        borderColor: reached
                          ? "var(--status-safe)"
                          : "var(--border-subtle)",
                      }}
                    >
                      <div className="flex items-center justify-between font-semibold">
                        <span style={{ color: "var(--text-primary)" }}>
                          绊{lv}
                        </span>
                        {sq > 0 && (
                          <span style={{ color: "var(--accent-gold)" }}>
                            +{sq}石
                          </span>
                        )}
                      </div>
                      <div
                        className="text-[0.6875rem] tabular-nums"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        本级 {step.toLocaleString()}
                      </div>
                      <div
                        className="text-[0.6875rem] tabular-nums"
                        style={{ color: "var(--text-muted)" }}
                      >
                        累计 {cum.toLocaleString()}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
};
