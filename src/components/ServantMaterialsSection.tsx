import React, { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Check,
  Coins,
  Flame,
  Gem,
  Minus,
  Package,
  Plus,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import type {
  EnrichedServant,
  IdCountLocations,
  MasterItem,
  MaterialCostItem,
  MaterialStageCost,
  ParsedAccount,
  ServantDetail,
} from "../types";
import {
  APPEND_UNLOCK_COINS,
  EMBER_4_MATCH_EXP,
  EMBER_5_MATCH_EXP,
  ITEM_ID_GRAIL,
  ITEM_ID_LORE,
  aggregateAscensionCosts,
  aggregateSkillTrackCosts,
  estimateServantLevelUp,
  evaluateAccountExpCards,
  formatQpCompact,
  getMaterialFallbackIconUrl,
  getNaturalMaxLv,
} from "../utils/servantGrowth";
import { resolveFgoImageUrl } from "../utils/imageUrl";

const QP_ICON_FALLBACK = "https://static.atlasacademy.io/CN/Items/5.png";

/** FGO in-game style Servant Coin icon (golden circular coin rim wrapping servant portrait) */
const ServantCoinIcon: React.FC<{
  faceUrl: string;
  name: string;
  sizeClass?: string;
}> = ({ faceUrl, name, sizeClass = "w-8 h-8" }) => {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [faceUrl]);
  return (
    <div
      className={`${sizeClass} rounded-full p-[2px] shrink-0 flex items-center justify-center shadow-xs`}
      style={{
        background:
          "linear-gradient(135deg, #fbe49f 0%, #d89b2b 52%, #8e5c10 100%)",
        boxShadow: "inset 0 0 0 1px rgba(255,248,220,0.55)",
      }}
    >
      <div className="w-full h-full rounded-full overflow-hidden bg-amber-950/80 flex items-center justify-center ring-1 ring-amber-200/60">
        {!failed && faceUrl ? (
          <img
            src={faceUrl}
            alt={`${name}的从者硬币`}
            loading="lazy"
            draggable={false}
            onError={() => setFailed(true)}
            className="w-full h-full object-cover scale-105"
          />
        ) : (
          <Coins className="w-3.5 h-3.5 text-amber-300" />
        )}
      </div>
    </div>
  );
};

/** Official FGO QP (Quantum Piece) in-game icon */
const QpGameIcon: React.FC<{
  qpIconUrl: string;
  sizeClass?: string;
}> = ({ qpIconUrl, sizeClass = "w-4 h-4" }) => {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [qpIconUrl]);
  if (failed || !qpIconUrl) {
    return (
      <Coins
        className={`${sizeClass} shrink-0`}
        style={{ color: "var(--accent-gold)" }}
      />
    );
  }
  return (
    <img
      src={qpIconUrl}
      alt="QP"
      loading="lazy"
      draggable={false}
      onError={() => setFailed(true)}
      className={`${sizeClass} object-contain shrink-0`}
    />
  );
};

export type MaterialsCategoryTab = "skill" | "append" | "ascension";
export type SkillScope = 1 | 2 | 3 | "all";
export type AppendScope = 1 | 2 | 3 | 4 | 5 | "all";

interface ServantMaterialsSectionProps {
  servant: EnrichedServant;
  detail: ServantDetail | null;
  hasAccount: boolean;
  account?: ParsedAccount | null;
  itemMap: Map<number, MasterItem>;
  inventoryMap: Map<number, IdCountLocations>;
  activeTab: MaterialsCategoryTab;
  onTabChange: (tab: MaterialsCategoryTab) => void;
  skillScope: SkillScope;
  onSkillScopeChange: (scope: SkillScope) => void;
  appendScope: AppendScope;
  onAppendScopeChange: (scope: AppendScope) => void;
  highlightPulseKey?: number;
}

function getMaterialRarityFrame(itemId: number, item?: MasterItem): {
  border: string;
  bg: string;
  iconBg: string;
} {
  if (itemId === ITEM_ID_LORE || itemId === ITEM_ID_GRAIL) {
    return {
      border: "var(--accent-gold-border)",
      bg: "var(--accent-gold-bg)",
      iconBg: "rgba(234, 185, 92, 0.22)",
    };
  }
  const bg = item?.background ?? "";
  const cat = item?.category ?? "";
  if (bg === "gold" || cat === "mat_gold") {
    return {
      border: "var(--rarity-5)",
      bg: "rgba(234, 185, 92, 0.08)",
      iconBg: "rgba(234, 185, 92, 0.16)",
    };
  }
  if (bg === "silver" || cat === "mat_silver") {
    return {
      border: "var(--rarity-3)",
      bg: "rgba(148, 168, 200, 0.08)",
      iconBg: "rgba(148, 168, 200, 0.16)",
    };
  }
  if (bg === "bronze" || cat === "mat_bronze") {
    return {
      border: "var(--rarity-low)",
      bg: "rgba(180, 114, 70, 0.09)",
      iconBg: "rgba(180, 114, 70, 0.18)",
    };
  }
  return {
    border: "var(--border-subtle)",
    bg: "var(--bg-control)",
    iconBg: "rgba(128, 128, 128, 0.12)",
  };
}

interface MaterialBadgeProps {
  cost: MaterialCostItem;
  itemMap: Map<number, MasterItem>;
  inventoryMap: Map<number, IdCountLocations>;
  hasAccount: boolean;
  showSufficiencyBadge?: boolean;
  compact?: boolean;
}

const MaterialBadge: React.FC<MaterialBadgeProps> = ({
  cost,
  itemMap,
  inventoryMap,
  hasAccount,
  showSufficiencyBadge = false,
  compact = false,
}) => {
  const [imgFailed, setImgFailed] = useState(false);
  const item = itemMap.get(cost.id);
  const name = item?.name || `素材 #${cost.id}`;
  const iconUrl = resolveFgoImageUrl(
    item?.icon || getMaterialFallbackIconUrl(cost.id)
  );
  useEffect(() => {
    setImgFailed(false);
  }, [iconUrl]);
  const inv = inventoryMap.get(cost.id);
  const warehouse = inv?.warehouse ?? 0;
  const storage = inv?.storage ?? 0;
  const presentBox = inv?.presentBox ?? 0;
  const totalOwned = warehouse + storage + presentBox;
  const deficit = Math.max(0, cost.amount - totalOwned);
  const isEnough = totalOwned >= cost.amount;
  const frame = getMaterialRarityFrame(cost.id, item);

  const tooltipLines = [
    item ? name : `${name}（日服新增/未收录名称）`,
    `本次需求：×${cost.amount.toLocaleString()}`,
  ];
  if (hasAccount) {
    tooltipLines.push(
      `当前持有：仓库 ${warehouse.toLocaleString()}${
        presentBox > 0 ? ` + 礼物箱 ${presentBox.toLocaleString()}` : ""
      }${storage > 0 ? ` + 保管室 ${storage.toLocaleString()}` : ""}`
    );
    tooltipLines.push(
      isEnough
        ? `库存充足（余 +${(totalOwned - cost.amount).toLocaleString()}）`
        : `库存不足（还缺 ${deficit.toLocaleString()}）`
    );
  }

  return (
    <div
      data-tooltip={tooltipLines.join("\n")}
      className={`chaldea-lift-sm relative inline-flex items-center rounded-lg border select-none ${
        compact ? "gap-1 px-1.5 py-0.5" : "gap-1.5 px-2 py-1.5"
      }`}
      style={{
        background: frame.bg,
        borderColor:
          showSufficiencyBadge && hasAccount && !isEnough
            ? "var(--status-danger)"
            : frame.border,
      }}
    >
      <div
        className={`${
          compact ? "w-6 h-6" : "w-8 h-8"
        } rounded-md flex items-center justify-center shrink-0 overflow-hidden`}
        style={{ background: frame.iconBg }}
      >
        {!imgFailed && iconUrl ? (
          <img
            src={iconUrl}
            alt={name}
            loading="lazy"
            draggable={false}
            onError={() => setImgFailed(true)}
            className="w-full h-full object-contain p-0.5"
          />
        ) : (
          <Package
            className="w-4 h-4 opacity-60"
            style={{ color: "var(--text-muted)" }}
          />
        )}
      </div>

      <div className="min-w-0 leading-tight">
        <div className="flex items-center gap-1">
          <span
            className={`${
              compact ? "text-[11px]" : "text-xs"
            } font-bold tabular-nums`}
            style={{ color: "var(--text-primary)" }}
          >
            ×{cost.amount.toLocaleString()}
          </span>
          {showSufficiencyBadge && hasAccount && (
            <span
              className="px-1 py-0 rounded text-[10px] font-bold tabular-nums leading-snug"
              style={
                isEnough
                  ? {
                      background: "var(--status-safe-bg)",
                      color: "var(--status-safe)",
                    }
                  : {
                      background: "var(--status-danger-bg)",
                      color: "var(--status-danger)",
                    }
              }
            >
              {isEnough ? "足" : `缺${deficit.toLocaleString()}`}
            </span>
          )}
        </div>
        {!compact && (
          <div
            className="text-[11px] truncate max-w-[96px]"
            style={{ color: "var(--text-secondary)" }}
          >
            {name}
          </div>
        )}
      </div>
    </div>
  );
};

export const ServantMaterialsSection: React.FC<ServantMaterialsSectionProps> = ({
  servant,
  detail,
  hasAccount,
  account = null,
  itemMap,
  inventoryMap,
  activeTab,
  onTabChange,
  skillScope,
  onSkillScopeChange,
  appendScope,
  onAppendScopeChange,
  highlightPulseKey = 0,
}) => {
  const { master } = servant;
  const [viewMode, setViewMode] = useState<"per_stage" | "summary">("per_stage");
  const [pulsing, setPulsing] = useState(false);

  // Manual override for "仅算未升 / 完整" toggle (null = smart auto default)
  const [onlyRemainingOverride, setOnlyRemainingOverride] = useState<boolean | null>(
    null
  );

  // Level-up estimator states
  const ownedLv = servant.owned && servant.bestOwned ? servant.bestOwned.lv : 1;
  const ownedLimitCount =
    servant.owned && servant.bestOwned ? servant.bestOwned.limitCount : 0;
  const ownedExceedCount =
    servant.owned && servant.bestOwned ? servant.bestOwned.exceedCount : 0;
  const effectiveRarity =
    master.id === 800100 && (ownedLv > 80 || ownedExceedCount > 0)
      ? 5
      : master.rarity;
  const naturalMaxLv = getNaturalMaxLv(effectiveRarity);

  const [simulateFromLv1, setSimulateFromLv1] = useState(false);
  const effectiveStartLv = simulateFromLv1 ? 1 : ownedLv;
  const effectiveStartExceed = simulateFromLv1 ? 0 : ownedExceedCount;
  const effectiveStartLimit = simulateFromLv1 ? 0 : ownedLimitCount;

  const defaultTargetForStart = (startLv: number) => {
    if (startLv < naturalMaxLv) return naturalMaxLv;
    if (startLv < 100) return 100;
    return 120;
  };

  const [targetLv, setTargetLv] = useState<number>(() =>
    defaultTargetForStart(ownedLv)
  );
  const [emberRarity, setEmberRarity] = useState<5 | 4>(5);
  const [classMatch, setClassMatch] = useState<boolean>(true);

  // Reset per-servant defaults cleanly when switching servant
  useEffect(() => {
    setOnlyRemainingOverride(null);
    setSimulateFromLv1(false);
    setTargetLv(defaultTargetForStart(ownedLv));
  }, [master.id, ownedLv, naturalMaxLv]);

  // Reset manual remaining override when changing tab/scope so smart default stays intuitive
  useEffect(() => {
    setOnlyRemainingOverride(null);
  }, [activeTab, skillScope, appendScope]);

  // Keep targetLv >= effectiveStartLv
  useEffect(() => {
    setTargetLv((prev) => {
      if (prev < effectiveStartLv) return defaultTargetForStart(effectiveStartLv);
      return prev;
    });
  }, [effectiveStartLv, naturalMaxLv]);

  // Brief highlight ring when triggered by a quick-jump button
  useEffect(() => {
    if (highlightPulseKey <= 0) return;
    setPulsing(true);
    const t = window.setTimeout(() => setPulsing(false), 950);
    return () => window.clearTimeout(t);
  }, [highlightPulseKey]);

  const skillMaterials: MaterialStageCost[] = detail?.skillMaterials ?? [];
  const appendMaterials: MaterialStageCost[] = detail?.appendSkillMaterials ?? [];
  const ascensionMaterials: MaterialStageCost[] = detail?.ascensionMaterials ?? [];

  const hasAnyMaterialData =
    skillMaterials.length > 0 ||
    appendMaterials.length > 0 ||
    ascensionMaterials.length > 0;

  const playerSkillLvs = servant.owned && servant.bestOwned
    ? [
        servant.bestOwned.skillLv1,
        servant.bestOwned.skillLv2,
        servant.bestOwned.skillLv3,
      ]
    : [0, 0, 0];

  const playerAppendLvs = useMemo(() => {
    const raw = servant.owned ? servant.bestOwned?.appendSkillLvs ?? [] : [];
    return [0, 1, 2, 3, 4].map((i) => raw[i] ?? 0);
  }, [servant.owned, servant.bestOwned?.appendSkillLvs]);

  const ownedCoins = account?.servantCoins?.[String(master.id)] ?? 0;
  const ownedQp = account?.userInfo?.qp ?? 0;
  const qpIconUrl = useMemo(
    () => resolveFgoImageUrl(itemMap.get(1)?.icon || QP_ICON_FALLBACK),
    [itemMap]
  );
  const servantFaceUrl = useMemo(
    () => resolveFgoImageUrl(master.face),
    [master.face]
  );
  const ownedGrails = useMemo(() => {
    const g = inventoryMap.get(ITEM_ID_GRAIL);
    return g ? (g.warehouse ?? 0) + (g.storage ?? 0) + (g.presentBox ?? 0) : 0;
  }, [inventoryMap]);

  // Selected skill levels for Active Skill tab
  const selectedSkillLvs = useMemo(() => {
    if (!servant.owned) {
      return skillScope === "all" ? [1, 1, 1] : [1];
    }
    if (skillScope === "all") return playerSkillLvs;
    return [playerSkillLvs[skillScope - 1] ?? 1];
  }, [servant.owned, skillScope, playerSkillLvs]);

  // Selected append levels for Append Skill tab
  const selectedAppendLvs = useMemo(() => {
    if (!servant.owned) {
      return appendScope === "all" ? [0, 0, 0, 0, 0] : [0];
    }
    if (appendScope === "all") return playerAppendLvs;
    return [playerAppendLvs[appendScope - 1] ?? 0];
  }, [servant.owned, appendScope, playerAppendLvs]);

  // Smart default for `仅算未升 / 完整`
  const canUseRemaining = useMemo(() => {
    if (!hasAccount || !servant.owned) return false;
    if (activeTab === "skill") {
      return selectedSkillLvs.some((lv) => lv < 10);
    }
    if (activeTab === "append") {
      return selectedAppendLvs.some((lv) => lv < 10);
    }
    return ownedLimitCount < 4;
  }, [
    hasAccount,
    servant.owned,
    activeTab,
    selectedSkillLvs,
    selectedAppendLvs,
    ownedLimitCount,
  ]);

  const onlyRemaining =
    onlyRemainingOverride !== null ? onlyRemainingOverride : canUseRemaining;

  // Aggregated summary for active tab
  const activeSummary = useMemo(() => {
    if (activeTab === "skill") {
      return aggregateSkillTrackCosts({
        stages: skillMaterials,
        currentLvs: selectedSkillLvs,
        onlyRemaining,
        isAppend: false,
        itemMap,
      });
    }
    if (activeTab === "append") {
      return aggregateSkillTrackCosts({
        stages: appendMaterials,
        currentLvs: selectedAppendLvs,
        onlyRemaining,
        isAppend: true,
        itemMap,
      });
    }
    return aggregateAscensionCosts({
      stages: ascensionMaterials,
      currentLimitCount: ownedLimitCount,
      onlyRemaining,
      itemMap,
    });
  }, [
    activeTab,
    skillMaterials,
    appendMaterials,
    ascensionMaterials,
    selectedSkillLvs,
    selectedAppendLvs,
    ownedLimitCount,
    onlyRemaining,
    itemMap,
  ]);

  const shortageCount = useMemo(() => {
    if (!hasAccount) return 0;
    let cnt = 0;
    for (const c of activeSummary.items) {
      const inv = inventoryMap.get(c.id);
      const total =
        (inv?.warehouse ?? 0) + (inv?.storage ?? 0) + (inv?.presentBox ?? 0);
      if (total < c.amount) cnt += 1;
    }
    return cnt;
  }, [hasAccount, activeSummary.items, inventoryMap]);

  // Level-up EXP & QP Estimator
  const levelEstimate = useMemo(() => {
    return estimateServantLevelUp({
      rarity: effectiveRarity,
      currentLv: effectiveStartLv,
      targetLv,
      currentExceedCount: effectiveStartExceed,
      currentLimitCount: effectiveStartLimit,
      ascensionMaterials,
      emberRarity,
      classMatch,
    });
  }, [
    effectiveRarity,
    effectiveStartLv,
    targetLv,
    effectiveStartExceed,
    effectiveStartLimit,
    ascensionMaterials,
    emberRarity,
    classMatch,
  ]);

  const accountExpSummary = useMemo(
    () => evaluateAccountExpCards(account?.expCards, master.className),
    [account?.expCards, master.className]
  );

  const renderOldCacheNotice = (label: string) => (
    <div
      className="rounded-xl border p-4 flex items-start gap-2.5 text-xs"
      style={{
        background: "var(--status-warn-bg)",
        borderColor: "var(--status-warn)",
        color: "var(--status-warn)",
      }}
    >
      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
      <div className="space-y-0.5">
        <div className="font-semibold">
          当前本地图鉴缓存尚未包含{label}数据
        </div>
        <div className="opacity-90">
          请点击页面右上角「同步数据 / 刷新主数据」按钮更新一次图鉴，即可自动补全所有从者的技能、附加技能与灵基再临素材。
        </div>
      </div>
    </div>
  );

  const renderSummaryView = (fullLabel: string, remainingLabel: string) => {
    const qpShortage = hasAccount ? Math.max(0, activeSummary.qp - ownedQp) : 0;
    const coinShortage =
      hasAccount && activeSummary.coins > 0
        ? Math.max(0, activeSummary.coins - ownedCoins)
        : 0;
    const hasSummaryCosts =
      activeSummary.items.length > 0 ||
      activeSummary.coins > 0 ||
      activeSummary.qp > 0;
    const totalShortages =
      shortageCount + (qpShortage > 0 ? 1 : 0) + (coinShortage > 0 ? 1 : 0);

    return (
      <div className="space-y-2.5">
        {/* Compact Scope & Sufficiency Bar */}
        <div
          className="rounded-xl border px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs"
          style={{
            background: "var(--bg-control)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <div
              className="inline-flex rounded-lg border chaldea-divider p-0.5 text-[11px]"
              style={{ background: "var(--bg-card)" }}
            >
              <button
                type="button"
                onClick={() => setOnlyRemainingOverride(true)}
                disabled={!hasAccount || !servant.owned}
                title={
                  !hasAccount || !servant.owned
                    ? "导入账号并持有该从者后可按当前练度过滤未升部分"
                    : "仅汇总当前尚未升级的阶段"
                }
                className="px-2 py-0.5 rounded-md font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                style={
                  onlyRemaining
                    ? {
                        background: "var(--accent-cyan-bg)",
                        color: "var(--accent-cyan)",
                        fontWeight: 700,
                      }
                    : { color: "var(--text-secondary)" }
                }
              >
                {remainingLabel}
              </button>
              <button
                type="button"
                onClick={() => setOnlyRemainingOverride(false)}
                className="px-2 py-0.5 rounded-md font-medium cursor-pointer transition-colors"
                style={
                  !onlyRemaining
                    ? {
                        background: "var(--accent-gold-bg)",
                        color: "var(--accent-gold)",
                        fontWeight: 700,
                      }
                    : { color: "var(--text-secondary)" }
                }
              >
                {fullLabel}
              </button>
            </div>

            {hasAccount && hasSummaryCosts && (
              <span
                className="px-2 py-0.5 rounded-md text-[11px] font-semibold"
                style={
                  totalShortages === 0
                    ? {
                        background: "var(--status-safe-bg)",
                        color: "var(--status-safe)",
                      }
                    : {
                        background: "var(--status-danger-bg)",
                        color: "var(--status-danger)",
                      }
                }
              >
                {totalShortages === 0
                  ? "全部素材、QP 与硬币充足"
                  : `有 ${totalShortages} 项库存不足`}
              </span>
            )}
          </div>

          <span
            className="text-[11px] tabular-nums"
            style={{ color: "var(--text-muted)" }}
          >
            共 {activeSummary.items.length} 种素材
            {activeSummary.coins > 0 ? " + 硬币" : ""}
            {activeSummary.qp > 0 ? " + QP" : ""}
          </span>
        </div>

        {/* Aggregated Material Tiles (including Servant Coin & QP game-icon cards) */}
        {!hasSummaryCosts ? (
          <div
            className="rounded-xl border p-4 text-center text-xs"
            style={{
              background: "var(--bg-control)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-muted)",
            }}
          >
            {onlyRemaining ? (
              <span
                className="inline-flex items-center gap-1.5"
                style={{ color: "var(--status-safe)" }}
              >
                <Check className="w-4 h-4" />
                当前所选范围已全部升满！点击上方「{fullLabel}」可查阅完整消耗。
              </span>
            ) : (
              "该阶段无需消耗额外材料。"
            )}
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {/* Servant Coin card (Append skills) */}
            {activeSummary.coins > 0 && (
              <div
                data-tooltip={
                  hasAccount
                    ? `${master.name}的从者硬币\n解锁附加技能需：×${activeSummary.coins.toLocaleString()} 枚\n当前持有：${ownedCoins.toLocaleString()} 枚\n${
                        coinShortage > 0
                          ? `硬币不足（还缺 ${coinShortage.toLocaleString()} 枚）`
                          : `硬币充足（余 +${(
                              ownedCoins - activeSummary.coins
                            ).toLocaleString()} 枚）`
                      }`
                    : `${master.name}的从者硬币\n解锁附加技能需：×${activeSummary.coins.toLocaleString()} 枚`
                }
                className="chaldea-lift-sm relative inline-flex items-center gap-1.5 rounded-lg border px-2 py-1.5 select-none"
                style={{
                  background: "var(--accent-gold-bg)",
                  borderColor:
                    hasAccount && coinShortage > 0
                      ? "var(--status-danger)"
                      : "var(--accent-gold-border)",
                }}
              >
                <ServantCoinIcon
                  faceUrl={servantFaceUrl}
                  name={master.name}
                  sizeClass="w-8 h-8"
                />
                <div className="min-w-0 leading-tight">
                  <div className="flex items-center gap-1">
                    <span
                      className="text-xs font-bold tabular-nums"
                      style={{ color: "var(--text-primary)" }}
                    >
                      ×{activeSummary.coins.toLocaleString()}
                    </span>
                    {hasAccount && (
                      <span
                        className="px-1 py-0 rounded text-[10px] font-bold tabular-nums leading-snug"
                        style={
                          coinShortage === 0
                            ? {
                                background: "var(--status-safe-bg)",
                                color: "var(--status-safe)",
                              }
                            : {
                                background: "var(--status-danger-bg)",
                                color: "var(--status-danger)",
                              }
                        }
                      >
                        {coinShortage === 0
                          ? "足"
                          : `缺${coinShortage.toLocaleString()}`}
                      </span>
                    )}
                  </div>
                  <div
                    className="text-[11px] truncate max-w-[96px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    从者硬币
                  </div>
                </div>
              </div>
            )}

            {/* Regular Materials */}
            {activeSummary.items.map((c) => (
              <MaterialBadge
                key={c.id}
                cost={c}
                itemMap={itemMap}
                inventoryMap={inventoryMap}
                hasAccount={hasAccount}
                showSufficiencyBadge
              />
            ))}

            {/* QP (Quantum Piece) game-icon card */}
            {activeSummary.qp > 0 && (
              <div
                data-tooltip={
                  hasAccount
                    ? `QP（量子）\n本次需求：${activeSummary.qp.toLocaleString()}\n当前持有：${ownedQp.toLocaleString()}\n${
                        qpShortage > 0
                          ? `QP 不足（还缺 ${qpShortage.toLocaleString()}）`
                          : `QP 充足（余 +${(
                              ownedQp - activeSummary.qp
                            ).toLocaleString()}）`
                      }`
                    : `QP（量子）\n本次需求：${activeSummary.qp.toLocaleString()}`
                }
                className="chaldea-lift-sm relative inline-flex items-center gap-1.5 rounded-lg border px-2 py-1.5 select-none"
                style={{
                  background: "rgba(234, 185, 92, 0.08)",
                  borderColor:
                    hasAccount && qpShortage > 0
                      ? "var(--status-danger)"
                      : "var(--rarity-5)",
                }}
              >
                <div
                  className="w-8 h-8 rounded-md flex items-center justify-center shrink-0 overflow-hidden"
                  style={{ background: "rgba(234, 185, 92, 0.16)" }}
                >
                  <QpGameIcon qpIconUrl={qpIconUrl} sizeClass="w-7 h-7" />
                </div>
                <div className="min-w-0 leading-tight">
                  <div className="flex items-center gap-1">
                    <span
                      className="text-xs font-bold tabular-nums"
                      style={{ color: "var(--accent-gold)" }}
                    >
                      {formatQpCompact(activeSummary.qp)}
                    </span>
                    {hasAccount && (
                      <span
                        className="px-1 py-0 rounded text-[10px] font-bold tabular-nums leading-snug"
                        style={
                          qpShortage === 0
                            ? {
                                background: "var(--status-safe-bg)",
                                color: "var(--status-safe)",
                              }
                            : {
                                background: "var(--status-danger-bg)",
                                color: "var(--status-danger)",
                              }
                        }
                      >
                        {qpShortage === 0
                          ? "足"
                          : `缺${formatQpCompact(qpShortage)}`}
                      </span>
                    )}
                  </div>
                  <div
                    className="text-[11px] truncate max-w-[96px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    QP（量子）
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderSkillStagesPerLevel = (
    stages: MaterialStageCost[],
    trackLvs: number[],
    isAll: boolean,
    isAppend: boolean
  ) => {
    const trackCount = trackLvs.length;
    const lockedCount = isAppend ? trackLvs.filter((lv) => lv <= 0).length : 0;
    const allUnlocked = isAppend && servant.owned && lockedCount === 0;
    const coinsNeeded =
      (isAll ? (servant.owned ? lockedCount : trackCount) : 1) *
      APPEND_UNLOCK_COINS;
    const coinsEnough = ownedCoins >= coinsNeeded;

    return (
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
        {/* Append Lv.1 Unlock Cell — makes Append a neat 10-cell (2×5) horizontal table! */}
        {isAppend && (
          <div
            className={`rounded-xl border overflow-hidden flex flex-col transition-opacity ${
              allUnlocked ? "opacity-45 grayscale" : ""
            }`}
            style={{
              background: "var(--bg-control)",
              borderColor: allUnlocked
                ? "var(--border-subtle)"
                : "var(--accent-gold-border)",
            }}
          >
            <div
              className="px-2 py-1 border-b chaldea-divider flex items-center justify-between gap-1 text-[11px]"
              style={{
                background: allUnlocked
                  ? "var(--bg-card)"
                  : "var(--accent-gold-bg)",
              }}
            >
              <span
                className="font-bold tabular-nums"
                style={{ color: "var(--accent-gold)" }}
              >
                解锁 Lv.1
              </span>
              {allUnlocked ? (
                <span
                  className="inline-flex items-center gap-0.5 text-[10px] font-semibold"
                  style={{ color: "var(--status-safe)" }}
                >
                  <Check className="w-3 h-3" />
                  已开
                </span>
              ) : isAll && servant.owned && lockedCount > 0 ? (
                <span
                  className="px-1 py-0 rounded text-[10px] font-bold tabular-nums"
                  style={{
                    background: "var(--bg-card)",
                    color: "var(--accent-gold)",
                  }}
                >
                  ×{lockedCount}
                </span>
              ) : null}
            </div>

            <div className="p-2 flex-1 flex flex-wrap items-center content-start gap-1.5">
              <div
                data-tooltip={
                  hasAccount
                    ? `${master.name}的从者硬币\n每个附加技能解锁需：×${APPEND_UNLOCK_COINS} 枚${
                        isAll && lockedCount > 1
                          ? `\n剩余 ${lockedCount} 个共需：×${coinsNeeded} 枚`
                          : ""
                      }\n当前持有：${ownedCoins.toLocaleString()} 枚`
                    : `${master.name}的从者硬币\n每个附加技能解锁需：×${APPEND_UNLOCK_COINS} 枚`
                }
                className="chaldea-lift-sm inline-flex items-center gap-1.5 rounded-lg border px-1.5 py-0.5 select-none"
                style={{
                  background: "var(--accent-gold-bg)",
                  borderColor: "var(--accent-gold-border)",
                }}
              >
                <ServantCoinIcon
                  faceUrl={servantFaceUrl}
                  name={master.name}
                  sizeClass="w-6 h-6"
                />
                <span
                  className="text-[11px] font-bold tabular-nums"
                  style={{ color: "var(--text-primary)" }}
                >
                  ×{APPEND_UNLOCK_COINS}
                </span>
              </div>
            </div>

            <div
              className="px-2 py-1 border-t chaldea-divider flex items-center justify-between gap-1 text-[11px] tabular-nums"
              style={{ background: "var(--bg-card)" }}
            >
              <span style={{ color: "var(--text-muted)" }}>
                {hasAccount ? `持有 ${ownedCoins}` : "从者硬币"}
              </span>
              {hasAccount && !allUnlocked && (
                <span
                  className="font-bold text-[10px]"
                  style={{
                    color: coinsEnough
                      ? "var(--status-safe)"
                      : "var(--status-danger)",
                  }}
                >
                  {coinsEnough ? "足" : `缺${coinsNeeded - ownedCoins}`}
                </span>
              )}
            </div>
          </div>
        )}

        {/* Lv.1->2 .. Lv.9->10 Horizontal Table Cells (2 rows × 5 cols on desktop) */}
        {stages.map((st, idx) => {
          const fromLv = idx + 1;
          const toLv = idx + 2;
          const remainingTracks = servant.owned
            ? trackLvs.filter((lv) => lv < toLv).length
            : trackCount;
          const isCleared = servant.owned && remainingTracks === 0;
          const stageQpDisplay =
            isAll && remainingTracks > 1 ? st.qp * remainingTracks : st.qp;
          const isMaxStep = toLv === 10;

          return (
            <div
              key={idx}
              className={`rounded-xl border overflow-hidden flex flex-col transition-opacity ${
                isCleared ? "opacity-45 grayscale" : ""
              }`}
              style={{
                background: "var(--bg-control)",
                borderColor:
                  isMaxStep && !isCleared
                    ? "var(--accent-gold-border)"
                    : "var(--border-subtle)",
              }}
            >
              {/* Stage Header */}
              <div
                className="px-2 py-1 border-b chaldea-divider flex items-center justify-between gap-1 text-[11px]"
                style={{
                  background:
                    isMaxStep && !isCleared
                      ? "var(--accent-gold-bg)"
                      : "var(--bg-card)",
                }}
              >
                <span
                  className="font-bold tabular-nums"
                  style={{
                    color: isMaxStep
                      ? "var(--accent-gold)"
                      : "var(--text-primary)",
                  }}
                >
                  Lv.{fromLv} → {toLv}
                </span>

                {isCleared ? (
                  <span
                    className="inline-flex items-center gap-0.5 text-[10px] font-semibold"
                    style={{ color: "var(--status-safe)" }}
                  >
                    <Check className="w-3 h-3" />
                    {isAll ? `${trackCount}/${trackCount}` : "已升"}
                  </span>
                ) : isAll && servant.owned && remainingTracks > 0 ? (
                  <span
                    className="px-1 py-0 rounded text-[10px] font-bold tabular-nums"
                    style={{
                      background: "var(--accent-cyan-bg)",
                      color: "var(--accent-cyan)",
                    }}
                  >
                    ×{remainingTracks}
                  </span>
                ) : null}
              </div>

              {/* Materials Cell */}
              <div className="p-2 flex-1 flex flex-wrap items-center content-start gap-1.5">
                {st.items.length === 0 ? (
                  <span
                    className="text-[11px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    无素材
                  </span>
                ) : (
                  st.items.map((c) => (
                    <MaterialBadge
                      key={c.id}
                      cost={c}
                      itemMap={itemMap}
                      inventoryMap={inventoryMap}
                      hasAccount={hasAccount}
                      compact
                    />
                  ))
                )}
              </div>

              {/* QP Footer Bar with Official FGO QP Game Icon */}
              <div
                className="px-2 py-1 border-t chaldea-divider flex items-center justify-between gap-1 text-[11px] tabular-nums"
                style={{ background: "var(--bg-card)" }}
                data-tooltip={`单技能本级 QP：${st.qp.toLocaleString()}${
                  isAll && remainingTracks > 1
                    ? `\n剩余 ${remainingTracks} 个合计：${stageQpDisplay.toLocaleString()}`
                    : ""
                }`}
              >
                <span
                  className="inline-flex items-center gap-1 font-semibold"
                  style={{ color: "var(--accent-gold)" }}
                >
                  <QpGameIcon qpIconUrl={qpIconUrl} sizeClass="w-3.5 h-3.5" />
                  {formatQpCompact(st.qp)}
                </span>
                {isAll && remainingTracks > 1 && (
                  <span
                    className="text-[10px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    合 {formatQpCompact(stageQpDisplay)}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  const renderAscensionStagesPerLevel = () => {
    return (
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        {ascensionMaterials.map((st, idx) => {
          const stageNum = idx + 1;
          const isCleared = servant.owned && ownedLimitCount >= stageNum;
          const isFinalStage = stageNum === 4;

          return (
            <div
              key={idx}
              className={`rounded-xl border overflow-hidden flex flex-col transition-opacity ${
                isCleared ? "opacity-45 grayscale" : ""
              }`}
              style={{
                background: "var(--bg-control)",
                borderColor:
                  isFinalStage && !isCleared
                    ? "var(--accent-gold-border)"
                    : "var(--border-subtle)",
              }}
            >
              {/* Stage Header */}
              <div
                className="px-2.5 py-1 border-b chaldea-divider flex items-center justify-between gap-1 text-[11px]"
                style={{
                  background:
                    isFinalStage && !isCleared
                      ? "var(--accent-gold-bg)"
                      : "var(--bg-card)",
                }}
              >
                <span
                  className="font-bold tabular-nums"
                  style={{
                    color: isFinalStage
                      ? "var(--accent-gold)"
                      : "var(--text-primary)",
                  }}
                >
                  再临 {idx} → {stageNum}
                </span>
                {isCleared && (
                  <span
                    className="inline-flex items-center gap-0.5 text-[10px] font-semibold"
                    style={{ color: "var(--status-safe)" }}
                  >
                    <Check className="w-3 h-3" />
                    已再临
                  </span>
                )}
              </div>

              {/* Materials Cell */}
              <div className="p-2 flex-1 flex flex-wrap items-center content-start gap-1.5">
                {st.items.length === 0 ? (
                  <span
                    className="text-[11px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    无素材需求（剧情/活动）
                  </span>
                ) : (
                  st.items.map((c) => (
                    <MaterialBadge
                      key={c.id}
                      cost={c}
                      itemMap={itemMap}
                      inventoryMap={inventoryMap}
                      hasAccount={hasAccount}
                      compact
                    />
                  ))
                )}
              </div>

              {/* QP Footer Bar with Official FGO QP Game Icon */}
              <div
                className="px-2.5 py-1 border-t chaldea-divider flex items-center justify-between gap-1 text-[11px] tabular-nums"
                style={{ background: "var(--bg-card)" }}
                data-tooltip={`本阶段 QP：${st.qp.toLocaleString()}`}
              >
                <span
                  className="inline-flex items-center gap-1 font-semibold"
                  style={{ color: "var(--accent-gold)" }}
                >
                  <QpGameIcon qpIconUrl={qpIconUrl} sizeClass="w-3.5 h-3.5" />
                  {formatQpCompact(st.qp)}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <section
      className="rounded-xl chaldea-card p-3.5 space-y-3 transition-shadow duration-300"
      style={
        pulsing
          ? {
              boxShadow:
                "0 0 0 2px var(--accent-gold), 0 8px 24px rgba(234, 185, 92, 0.22)",
            }
          : undefined
      }
    >
      {/* Header Row: Title + 3 Category Tabs + View Mode Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div
            className="flex items-center gap-1.5 text-sm font-bold shrink-0"
            style={{ color: "var(--accent-gold)" }}
          >
            <Gem className="w-4 h-4" />
            养成素材与升级估算
          </div>

          <div
            className="inline-flex rounded-xl border chaldea-divider p-0.5 text-xs"
            style={{ background: "var(--bg-control)" }}
          >
            {(
              [
                { key: "skill", label: "主动技能" },
                { key: "append", label: "附加技能 (Append)" },
                { key: "ascension", label: "灵基再临 & 升级" },
              ] as const
            ).map((tab) => {
              const active = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => onTabChange(tab.key)}
                  className="px-2.5 py-1 rounded-lg font-medium cursor-pointer transition-colors"
                  style={
                    active
                      ? {
                          background: "var(--accent-gold-bg)",
                          color: "var(--accent-gold)",
                          fontWeight: 700,
                        }
                      : { color: "var(--text-secondary)" }
                  }
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* View Mode Toggle: 逐级明细 (DEFAULT) <-> 全部汇总 */}
        <div
          className="inline-flex rounded-xl border chaldea-divider p-0.5 text-xs shrink-0"
          style={{ background: "var(--bg-control)" }}
        >
          <button
            type="button"
            onClick={() => setViewMode("per_stage")}
            className="px-2.5 py-1 rounded-lg font-medium cursor-pointer transition-colors"
            style={
              viewMode === "per_stage"
                ? {
                    background: "var(--accent-cyan-bg)",
                    color: "var(--accent-cyan)",
                    fontWeight: 700,
                  }
                : { color: "var(--text-secondary)" }
            }
          >
            逐级明细
          </button>
          <button
            type="button"
            onClick={() => setViewMode("summary")}
            className="px-2.5 py-1 rounded-lg font-medium cursor-pointer transition-colors"
            style={
              viewMode === "summary"
                ? {
                    background: "var(--accent-cyan-bg)",
                    color: "var(--accent-cyan)",
                    fontWeight: 700,
                  }
                : { color: "var(--text-secondary)" }
            }
          >
            全部汇总
          </button>
        </div>
      </div>

      {/* TAB 1: Active Skills */}
      {activeTab === "skill" && (
        <div className="space-y-2.5">
          {/* Selector Pills: 技能 1 | 技能 2 | 技能 3 | 全技能 */}
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {([1, 2, 3, "all"] as SkillScope[]).map((sc) => {
              const active = skillScope === sc;
              const lv =
                sc !== "all" && servant.owned ? playerSkillLvs[sc - 1] : 0;
              return (
                <button
                  key={String(sc)}
                  type="button"
                  onClick={() => onSkillScopeChange(sc)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border font-medium cursor-pointer transition-colors"
                  style={
                    active
                      ? {
                          background: "var(--accent-cyan-bg)",
                          borderColor: "var(--accent-cyan-border)",
                          color: "var(--accent-cyan)",
                          fontWeight: 700,
                        }
                      : {
                          background: "var(--bg-control)",
                          borderColor: "var(--border-subtle)",
                          color: "var(--text-secondary)",
                        }
                  }
                >
                  <span>{sc === "all" ? "全技能" : `技能 ${sc}`}</span>
                  {lv > 0 && (
                    <span
                      className="text-[10px] tabular-nums opacity-85"
                      style={{
                        color:
                          lv >= 10 ? "var(--status-safe)" : "var(--text-muted)",
                      }}
                    >
                      Lv.{lv}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {skillMaterials.length === 0
            ? renderOldCacheNotice("主动技能素材")
            : viewMode === "per_stage"
            ? renderSkillStagesPerLevel(
                skillMaterials,
                selectedSkillLvs,
                skillScope === "all",
                false
              )
            : renderSummaryView("完整 1→10", "仅算未升")}
        </div>
      )}

      {/* TAB 2: Append Skills */}
      {activeTab === "append" && (
        <div className="space-y-2.5">
          {/* Selector Pills: A1 | A2 | A3 | A4 | A5 | 全附加 */}
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {([1, 2, 3, 4, 5, "all"] as AppendScope[]).map((sc) => {
              const active = appendScope === sc;
              const apDetail =
                sc !== "all" ? detail?.appendPassives?.[sc - 1] : undefined;
              const lv =
                sc !== "all" && servant.owned ? playerAppendLvs[sc - 1] : 0;
              return (
                <button
                  key={String(sc)}
                  type="button"
                  onClick={() => onAppendScopeChange(sc)}
                  data-tooltip={apDetail ? `A${sc} · ${apDetail.name}` : undefined}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border font-medium cursor-pointer transition-colors"
                  style={
                    active
                      ? {
                          background: "var(--accent-gold-bg)",
                          borderColor: "var(--accent-gold-border)",
                          color: "var(--accent-gold)",
                          fontWeight: 700,
                        }
                      : {
                          background: "var(--bg-control)",
                          borderColor: "var(--border-subtle)",
                          color: "var(--text-secondary)",
                        }
                  }
                >
                  <span>{sc === "all" ? "全附加" : `A${sc}`}</span>
                  {sc !== "all" && servant.owned && (
                    <span
                      className="text-[10px] tabular-nums opacity-85"
                      style={{
                        color:
                          lv >= 10
                            ? "var(--status-safe)"
                            : lv > 0
                            ? "var(--accent-cyan)"
                            : "var(--text-muted)",
                      }}
                    >
                      {lv > 0 ? `Lv.${lv}` : "未开"}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {appendMaterials.length === 0
            ? renderOldCacheNotice("附加技能素材")
            : viewMode === "per_stage"
            ? renderSkillStagesPerLevel(
                appendMaterials,
                selectedAppendLvs,
                appendScope === "all",
                true
              )
            : renderSummaryView("完整解锁+1→10", "仅算未升")}
        </div>
      )}

      {/* TAB 3: Ascension & Level-Up EXP/QP Estimator */}
      {activeTab === "ascension" && (
        <div className="space-y-4">
          {/* Part A: Ascension Materials (0->4) */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span
                className="font-bold flex items-center gap-1.5"
                style={{ color: "var(--text-primary)" }}
              >
                <Sparkles
                  className="w-3.5 h-3.5"
                  style={{ color: "var(--accent-gold)" }}
                />
                灵基再临素材（0 → 4 破）
                {servant.owned && (
                  <span
                    className="px-1.5 py-0 rounded text-[11px] font-semibold"
                    style={{
                      background:
                        ownedLimitCount >= 4
                          ? "var(--status-safe-bg)"
                          : "var(--accent-cyan-bg)",
                      color:
                        ownedLimitCount >= 4
                          ? "var(--status-safe)"
                          : "var(--accent-cyan)",
                    }}
                  >
                    当前 {ownedLimitCount}/4 破
                  </span>
                )}
              </span>
            </div>

            {!hasAnyMaterialData && ascensionMaterials.length === 0
              ? renderOldCacheNotice("灵基再临素材")
              : ascensionMaterials.length === 0
              ? (
                  <div
                    className="rounded-xl border p-3 text-xs"
                    style={{
                      background: "var(--bg-control)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-muted)",
                    }}
                  >
                    该从者无常规灵基再临素材需求。
                  </div>
                )
              : viewMode === "per_stage"
              ? renderAscensionStagesPerLevel()
              : renderSummaryView("完整 0→4", "仅算未破")}
          </div>

          {/* Part B: Level-Up EXP & QP Estimator */}
          <div
            className="rounded-xl border p-3.5 space-y-3"
            style={{
              background: "var(--bg-control)",
              borderColor: "var(--border-subtle)",
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                className="text-xs font-bold flex items-center gap-1.5"
                style={{ color: "var(--accent-cyan)" }}
              >
                <TrendingUp className="w-4 h-4" />
                等级升级经验 / 圣杯 / QP 估算器（Lv.1–120）
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                {servant.owned && ownedLv > 1 && (
                  <button
                    type="button"
                    onClick={() => setSimulateFromLv1((v) => !v)}
                    className="px-2 py-0.5 rounded-md border text-[11px] font-medium cursor-pointer transition-colors"
                    style={
                      simulateFromLv1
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
                    {simulateFromLv1 ? `当前按 Lv.1 试算` : `从 Lv.1 完整试算`}
                  </button>
                )}

                {/* Ember rarity & class-match controls */}
                <div
                  className="inline-flex rounded-lg border chaldea-divider p-0.5 text-[11px]"
                  style={{ background: "var(--bg-card)" }}
                >
                  <button
                    type="button"
                    onClick={() => setEmberRarity(5)}
                    className="px-2 py-0.5 rounded-md font-medium cursor-pointer"
                    style={
                      emberRarity === 5
                        ? {
                            background: "var(--accent-gold-bg)",
                            color: "var(--accent-gold)",
                            fontWeight: 700,
                          }
                        : { color: "var(--text-secondary)" }
                    }
                  >
                    5★ 业火
                  </button>
                  <button
                    type="button"
                    onClick={() => setEmberRarity(4)}
                    className="px-2 py-0.5 rounded-md font-medium cursor-pointer"
                    style={
                      emberRarity === 4
                        ? {
                            background: "var(--accent-cyan-bg)",
                            color: "var(--accent-cyan)",
                            fontWeight: 700,
                          }
                        : { color: "var(--text-secondary)" }
                    }
                  >
                    4★ 猛火
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setClassMatch((v) => !v)}
                  data-tooltip="同职阶或全职阶(ALL)种火享有 1.2× 经验加成（5★ 业火 97,200 / 4★ 猛火 32,400）；异职阶为 1.0×（81,000 / 27,000）"
                  className="px-2 py-0.5 rounded-md border text-[11px] font-medium cursor-pointer"
                  style={
                    classMatch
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
                >
                  {classMatch ? "同职阶 1.2×" : "异职阶 1.0×"}
                </button>
              </div>
            </div>

            {/* Level Range Controls + Quick Target Presets */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span style={{ color: "var(--text-secondary)" }}>
                  起始{" "}
                  <strong
                    className="tabular-nums"
                    style={{ color: "var(--text-primary)" }}
                  >
                    Lv.{effectiveStartLv}
                  </strong>
                  {effectiveStartExceed > 0 && (
                    <span
                      className="ml-1 text-[11px]"
                      style={{ color: "var(--accent-gold)" }}
                    >
                      (已喂圣杯×{effectiveStartExceed}，上限 Lv.
                      {levelEstimate.palingenesis.currentCap})
                    </span>
                  )}
                </span>
                <span style={{ color: "var(--text-muted)" }}>→</span>
                <span style={{ color: "var(--text-secondary)" }}>目标</span>

                {/* Stepper */}
                <div
                  className="inline-flex items-center rounded-lg border chaldea-divider overflow-hidden"
                  style={{ background: "var(--bg-card)" }}
                >
                  <button
                    type="button"
                    onClick={() =>
                      setTargetLv((v) => Math.max(effectiveStartLv, v - 1))
                    }
                    disabled={targetLv <= effectiveStartLv}
                    className="px-1.5 py-1 hover:bg-[var(--bg-subtle)] disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                    style={{ color: "var(--text-secondary)" }}
                    aria-label="目标等级减一"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <input
                    type="number"
                    min={effectiveStartLv}
                    max={120}
                    value={targetLv}
                    onChange={(e) => {
                      const raw = Number(e.target.value);
                      if (!Number.isFinite(raw)) return;
                      setTargetLv(
                        Math.max(effectiveStartLv, Math.min(120, Math.floor(raw)))
                      );
                    }}
                    className="no-native-spinner w-12 text-center bg-transparent font-bold text-xs tabular-nums focus:outline-none"
                    style={{ color: "var(--accent-gold)" }}
                  />
                  <button
                    type="button"
                    onClick={() => setTargetLv((v) => Math.min(120, v + 1))}
                    disabled={targetLv >= 120}
                    className="px-1.5 py-1 hover:bg-[var(--bg-subtle)] disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                    style={{ color: "var(--text-secondary)" }}
                    aria-label="目标等级加一"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Quick Target Presets */}
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  {
                    lv: naturalMaxLv,
                    label: `自然满级 Lv.${naturalMaxLv}`,
                  },
                  { lv: 100, label: "Lv.100" },
                  { lv: 120, label: "Lv.120" },
                ].map((preset) => {
                  const disabled = preset.lv < effectiveStartLv;
                  const active = targetLv === preset.lv;
                  return (
                    <button
                      key={preset.lv}
                      type="button"
                      disabled={disabled}
                      onClick={() => setTargetLv(preset.lv)}
                      className="px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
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
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* KPI Result Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
              {/* 1. EXP & Embers */}
              <div
                className="chaldea-lift-sm rounded-xl border p-2.5 space-y-1"
                style={{
                  background: "var(--bg-card)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                <div
                  className="flex items-center justify-between text-[11px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  <span className="inline-flex items-center gap-1">
                    <Flame
                      className="w-3.5 h-3.5"
                      style={{ color: "var(--status-warn)" }}
                    />
                    所需总经验
                  </span>
                  <span className="tabular-nums">
                    单张 {levelEstimate.emberExpEach.toLocaleString()}
                  </span>
                </div>
                <div
                  className="text-base font-bold tabular-nums"
                  style={{ color: "var(--text-primary)" }}
                >
                  {levelEstimate.expNeeded.toLocaleString()}
                </div>
                <div
                  className="text-[11px] tabular-nums leading-snug"
                  style={{ color: "var(--text-secondary)" }}
                >
                  ≈{" "}
                  <strong style={{ color: "var(--accent-gold)" }}>
                    {levelEstimate.emberCount.toLocaleString()}
                  </strong>{" "}
                  张 {emberRarity}★{classMatch ? "同职阶" : "异职阶"}
                  {emberRarity === 5 ? "业火" : "猛火"}
                  <div
                    className="text-[10px] mt-0.5"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {emberRarity === 5
                      ? `折合 4★${classMatch ? `(${EMBER_4_MATCH_EXP.toLocaleString()})` : "(27,000)"} 约 ${levelEstimate.altStar4Count.toLocaleString()} 张`
                      : `折合 5★${classMatch ? `(${EMBER_5_MATCH_EXP.toLocaleString()})` : "(81,000)"} 约 ${levelEstimate.altStar5Count.toLocaleString()} 张`}
                  </div>
                </div>
              </div>

              {/* 2. Grails & Servant Coins */}
              <div
                className="chaldea-lift-sm rounded-xl border p-2.5 space-y-1"
                style={{
                  background: "var(--bg-card)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                <div
                  className="flex items-center justify-between text-[11px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  <span className="inline-flex items-center gap-1">
                    <Sparkles
                      className="w-3.5 h-3.5"
                      style={{ color: "var(--accent-gold)" }}
                    />
                    圣杯 & 100→120 硬币
                  </span>
                  {levelEstimate.palingenesis.grails > 0 && (
                    <span className="tabular-nums">
                      上限→Lv.{levelEstimate.palingenesis.targetCap}
                    </span>
                  )}
                </div>
                <div className="flex items-baseline gap-2.5 tabular-nums">
                  <span
                    className="text-base font-bold"
                    style={{ color: "var(--accent-gold)" }}
                  >
                    圣杯 ×{levelEstimate.palingenesis.grails}
                  </span>
                  <span
                    className="text-sm font-bold"
                    style={{ color: "var(--accent-cyan)" }}
                  >
                    硬币 ×{levelEstimate.palingenesis.coins}
                  </span>
                </div>
                <div
                  className="text-[11px] tabular-nums space-y-0.5"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {hasAccount ? (
                    <>
                      <div>
                        库存圣杯 {ownedGrails} 个
                        {levelEstimate.palingenesis.grails > 0 && (
                          <span
                            className="ml-1 font-semibold"
                            style={{
                              color:
                                ownedGrails >= levelEstimate.palingenesis.grails
                                  ? "var(--status-safe)"
                                  : "var(--status-danger)",
                            }}
                          >
                            {ownedGrails >= levelEstimate.palingenesis.grails
                              ? "(足)"
                              : `(缺 ${
                                  levelEstimate.palingenesis.grails - ownedGrails
                                })`}
                          </span>
                        )}
                      </div>
                      <div>
                        持有硬币 {ownedCoins.toLocaleString()} 枚
                        {levelEstimate.palingenesis.coins > 0 && (
                          <span
                            className="ml-1 font-semibold"
                            style={{
                              color:
                                ownedCoins >= levelEstimate.palingenesis.coins
                                  ? "var(--status-safe)"
                                  : "var(--status-danger)",
                            }}
                          >
                            {ownedCoins >= levelEstimate.palingenesis.coins
                              ? "(足)"
                              : `(缺 ${
                                  levelEstimate.palingenesis.coins - ownedCoins
                                })`}
                          </span>
                        )}
                      </div>
                    </>
                  ) : (
                    <div style={{ color: "var(--text-muted)" }}>
                      100级以上每 +2 级上限需 1 圣杯 + 30 硬币（100→120 共 10 圣杯 300 硬币）
                    </div>
                  )}
                </div>
              </div>

              {/* 3. QP Breakdown */}
              <div
                className="chaldea-lift-sm rounded-xl border p-2.5 space-y-1"
                style={{
                  background: "var(--bg-card)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                <div
                  className="flex items-center justify-between text-[11px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  <span>预估总 QP 消耗</span>
                  {hasAccount && levelEstimate.totalQp > 0 && (
                    <span
                      className="font-bold"
                      style={{
                        color:
                          ownedQp >= levelEstimate.totalQp
                            ? "var(--status-safe)"
                            : "var(--status-danger)",
                      }}
                    >
                      {ownedQp >= levelEstimate.totalQp
                        ? "QP 充足"
                        : `缺 ${formatQpCompact(
                            levelEstimate.totalQp - ownedQp
                          )}`}
                    </span>
                  )}
                </div>
                <div
                  className="text-base font-bold tabular-nums"
                  style={{ color: "var(--accent-gold)" }}
                  data-tooltip={`精确合计：${levelEstimate.totalQp.toLocaleString()} QP`}
                >
                  {formatQpCompact(levelEstimate.totalQp)} QP
                </div>
                <div
                  className="text-[11px] tabular-nums space-y-0.5"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <div className="flex justify-between gap-2">
                    <span>剩余再临 QP</span>
                    <span>{formatQpCompact(levelEstimate.remainingAscensionQp)}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span>圣杯转临 QP</span>
                    <span>{formatQpCompact(levelEstimate.palingenesis.qp)}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span>喂种火强化 QP</span>
                    <span>{formatQpCompact(levelEstimate.enhancementQp)}</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Account EXP Card & QP Comparison Strip */}
            {hasAccount && (
              <div
                className="rounded-xl border px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums"
                style={{
                  background: "var(--bg-card)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                <div
                  className="flex flex-wrap items-center gap-2"
                  data-tooltip={`账号库存种火按当前从者职阶折算（含同职阶/全职阶 1.2×）：\n• 普通仓库：${accountExpSummary.warehouseExp.toLocaleString()} EXP\n• 灵基保管室：${accountExpSummary.storageExp.toLocaleString()} EXP\n• 礼物箱：${accountExpSummary.presentBoxExp.toLocaleString()} EXP\n• 5★ 业火：${accountExpSummary.star5Total.toLocaleString()} 张（同职阶/ALL ${accountExpSummary.star5Matched.toLocaleString()}）\n• 4★ 猛火：${accountExpSummary.star4Total.toLocaleString()} 张（同职阶/ALL ${accountExpSummary.star4Matched.toLocaleString()}）`}
                >
                  <span style={{ color: "var(--text-secondary)" }}>
                    库存种火折算 EXP：
                    <strong style={{ color: "var(--accent-cyan)" }}>
                      {accountExpSummary.totalExp.toLocaleString()}
                    </strong>
                    <span
                      className="ml-1 text-[11px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      ({accountExpSummary.totalCards.toLocaleString()} 张)
                    </span>
                  </span>
                  {levelEstimate.expNeeded > 0 && (
                    <span
                      className="px-1.5 py-0 rounded text-[11px] font-bold"
                      style={
                        accountExpSummary.totalExp >= levelEstimate.expNeeded
                          ? {
                              background: "var(--status-safe-bg)",
                              color: "var(--status-safe)",
                            }
                          : {
                              background: "var(--status-danger-bg)",
                              color: "var(--status-danger)",
                            }
                      }
                    >
                      {accountExpSummary.totalExp >= levelEstimate.expNeeded
                        ? "狗粮充足"
                        : `还差 ${(
                            levelEstimate.expNeeded - accountExpSummary.totalExp
                          ).toLocaleString()} EXP`}
                    </span>
                  )}
                </div>

                <div style={{ color: "var(--text-secondary)" }}>
                  当前 QP：
                  <strong style={{ color: "var(--accent-gold)" }}>
                    {formatQpCompact(ownedQp)}
                  </strong>
                </div>
              </div>
            )}

            {/* Disclaimer note */}
            <div
              className="text-[11px] leading-snug"
              style={{ color: "var(--text-muted)" }}
            >
              注：强化 QP 按 20 张同星种火分批喂养（普通成功、常规 QP）估算，未计入大成功/极大成功及强化 QP 减半活动；5★ 同职阶/ALL 业火为 97,200 EXP/张，4★ 猛火为 32,400 EXP/张。
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
