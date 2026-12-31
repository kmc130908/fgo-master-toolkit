import React from "react";
import {
  Plus,
  Sparkles,
  AlertTriangle,
  CheckCircle2,
  Archive,
  BookOpen,
  Copy,
  Crown,
  Zap,
  Crosshair,
  Eye,
  EyeOff,
} from "lucide-react";
import {
  BuffTag,
  EnrichedServant,
  MasterEquip,
  NpCardType,
  NpFormSummary,
  NpTargetType,
  ServerProgressMode,
} from "../types";
import {
  BUFF_SOURCE_LABELS,
  BUFF_TARGET_LABELS,
  NP_CARD_LABELS,
  NP_TARGET_LABELS,
  getClassDisplayLabel,
  isNearHarvest,
} from "../utils/bondCalc";
import { FgoClassIcon } from "./FgoIcons";
import { resolveFgoImageUrl } from "../utils/imageUrl";
import { useAppDrag } from "../utils/dragContext";
import { useContextMenu } from "./GlobalContextMenu";

export interface Matched20CeItem {
  equip: MasterEquip;
  owned: boolean;
  isSelectedInFilter: boolean;
  traitHint: string;
  isConditionalStage?: boolean;
  stageHint?: string;
}

export type PerRunBondSource =
  | "team_slot"
  | "team_ce"
  | "event_bonus"
  | "team_avg"
  | "quest_base"
  | "manual";

interface ServantCardProps {
  servant: EnrichedServant;
  matchedBuffs: BuffTag[];
  matched20Ces: Matched20CeItem[];
  active20Count: number;
  total20Count?: number;
  hasAccount: boolean;
  serverMode?: ServerProgressMode;
  showBuffTags: boolean;
  perRunBond: number;
  perRunBondFront?: number;
  perRunBondBack?: number;
  matchedTeamTraitCeNames?: string[];
  bondSource?: PerRunBondSource;
  plannedRuns: number;
  inTeam: boolean;
  teamDrawerOpen: boolean;
  viewMode: "minimal" | "card" | "table";
  isHidden?: boolean;
  onToggleHide?: (svtId: number) => void;
  mashPaladinMode?: boolean;
  onToggleMashPaladin?: () => void;
  onAddToTeam: (svtId: number) => void;
  onOpenDetail: (svtId: number) => void;
}

function rarityBorderVar(rarity: number): string {
  if (rarity >= 5) return "var(--rarity-5)";
  if (rarity === 4) return "var(--rarity-4)";
  if (rarity === 3) return "var(--rarity-3)";
  return "var(--rarity-low)";
}

export function npCardStyle(card: NpCardType): {
  bg: string;
  text: string;
  border: string;
  solid: string;
  short: string;
} {
  if (card === "buster") {
    return {
      bg: "rgba(239, 68, 68, 0.16)",
      text: "#f87171",
      border: "rgba(239, 68, 68, 0.55)",
      solid: "#ef4444",
      short: "红",
    };
  }
  if (card === "arts") {
    return {
      bg: "rgba(59, 130, 246, 0.16)",
      text: "#60a5fa",
      border: "rgba(59, 130, 246, 0.55)",
      solid: "#3b82f6",
      short: "蓝",
    };
  }
  return {
    bg: "rgba(34, 197, 94, 0.16)",
    text: "#4ade80",
    border: "rgba(34, 197, 94, 0.55)",
    solid: "#22c55e",
    short: "绿",
  };
}

export function npTargetShort(t: NpTargetType): string {
  if (t === "single") return "单";
  if (t === "aoe") return "群";
  return "辅";
}

function npLvBadgeStyle(npLv: number): React.CSSProperties {
  if (npLv >= 5) {
    return {
      background: "rgba(240, 194, 100, 0.92)",
      color: "#090f1d",
      borderColor: "rgba(255, 224, 130, 0.95)",
    };
  }
  if (npLv >= 2) {
    return {
      background: "rgba(14, 116, 204, 0.9)",
      color: "#ffffff",
      borderColor: "rgba(125, 211, 252, 0.75)",
    };
  }
  return {
    background: "rgba(15, 23, 42, 0.85)",
    color: "#e2e8f0",
    borderColor: "rgba(148, 163, 184, 0.4)",
  };
}

function npLvInlineStyle(npLv: number): React.CSSProperties {
  if (npLv >= 5) {
    return {
      background: "var(--accent-gold-bg)",
      color: "var(--accent-gold)",
      borderColor: "var(--accent-gold-border)",
    };
  }
  if (npLv >= 2) {
    return {
      background: "var(--accent-cyan-bg)",
      color: "var(--accent-cyan)",
      borderColor: "var(--accent-cyan-border)",
    };
  }
  return {
    background: "var(--bg-control)",
    color: "var(--text-secondary)",
    borderColor: "var(--border-subtle)",
  };
}

function buffStyleVars(b: BuffTag): React.CSSProperties {
  if (b.source === "np") {
    return {
      background: "var(--status-np-bg)",
      color: "var(--status-np)",
      borderColor: "var(--status-np)",
    };
  }
  if (b.source === "bond_ce") {
    return {
      background: "var(--status-bond-bg)",
      color: "var(--status-bond)",
      borderColor: "var(--status-bond)",
    };
  }
  if (b.source === "passive") {
    return {
      background: "var(--accent-cyan-bg)",
      color: "var(--accent-cyan)",
      borderColor: "var(--accent-cyan-border)",
    };
  }
  return {
    background: "var(--bg-control)",
    color: "var(--text-primary)",
    borderColor: "var(--border-subtle)",
  };
}

function collectUniqueSpecialLabels(forms: NpFormSummary[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const f of forms) {
    for (const sp of f.specialTargets ?? []) {
      if (!seen.has(sp.label)) {
        seen.add(sp.label);
        out.push(sp.label);
      }
    }
  }
  return out;
}

export const ServantCard: React.FC<ServantCardProps> = ({
  servant,
  matchedBuffs,
  matched20Ces,
  active20Count,
  total20Count,
  hasAccount,
  serverMode = "cn",
  showBuffTags,
  perRunBond,
  perRunBondFront,
  perRunBondBack,
  matchedTeamTraitCeNames,
  bondSource = "quest_base",
  plannedRuns,
  inTeam,
  teamDrawerOpen,
  viewMode,
  isHidden = false,
  onToggleHide,
  mashPaladinMode = false,
  onToggleMashPaladin,
  onAddToTeam,
  onOpenDetail,
}) => {
  const { beginPointerDrag } = useAppDrag();
  const { openContextMenu, showMenuToast } = useContextMenu();
  const bondSourceTag =
    bondSource === "team_slot"
      ? "槽位实算"
      : bondSource === "team_ce"
      ? "队内礼装"
      : bondSource === "event_bonus"
      ? "活动加成"
      : bondSource === "team_avg"
      ? "均绊估算"
      : bondSource === "manual"
      ? "手动值"
      : "";
  const { master } = servant;
  const handleServantContextMenu = (e: React.MouseEvent) => {
    openContextMenu(
      e,
      [
        {
          id: "detail",
          label: "查看从者详情",
          icon: <BookOpen className="w-3.5 h-3.5" />,
          tone: "gold",
          onSelect: () => onOpenDetail(master.id),
        },
        {
          id: "team",
          label: inTeam ? "移出当前配队" : "加入当前配队",
          icon: inTeam ? (
            <CheckCircle2 className="w-3.5 h-3.5" />
          ) : (
            <Plus className="w-3.5 h-3.5" />
          ),
          tone: inTeam ? "warn" : "cyan",
          onSelect: () => onAddToTeam(master.id),
        },
        {
          id: "copy-name",
          label: "复制从者名",
          icon: <Copy className="w-3.5 h-3.5" />,
          dividerBefore: true,
          onSelect: async () => {
            try {
              await navigator.clipboard.writeText(master.name);
              showMenuToast(`已复制：${master.name}`);
            } catch {}
          },
        },
        ...(onToggleHide
          ? [
              {
                id: "toggle-hide",
                label: isHidden ? "取消屏蔽此从者" : "临时屏蔽此从者",
                icon: isHidden ? (
                  <Eye className="w-3.5 h-3.5" />
                ) : (
                  <EyeOff className="w-3.5 h-3.5" />
                ),
                tone: (isHidden ? "cyan" : "warn") as "cyan" | "warn",
                onSelect: () => onToggleHide(master.id),
              },
            ]
          : []),
      ],
      master.name
    );
  };
  const handleServantPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest("button")) return;
    beginPointerDrag(
      {
        kind: "servant-from-pool",
        svtId: master.id,
        name: master.name,
        face: resolveFgoImageUrl(master.face),
      },
      e
    );
  };
  const hasFrontBackRange =
    (bondSource === "team_ce" || bondSource === "event_bonus") &&
    typeof perRunBondFront === "number" &&
    typeof perRunBondBack === "number" &&
    perRunBondFront > 0 &&
    perRunBondBack > 0;
  const runsCount = Math.max(1, plannedRuns);
  const totalPlannedBond = Math.max(0, perRunBond) * runsCount;
  const safeRuns =
    perRunBond > 0 && servant.needCurrentCap > 0
      ? Math.floor(servant.needCurrentCap / perRunBond)
      : 0;
  const safeRunsFront =
    hasFrontBackRange && servant.needCurrentCap > 0
      ? Math.floor(servant.needCurrentCap / perRunBondFront!)
      : safeRuns;
  const safeRunsBack =
    hasFrontBackRange && servant.needCurrentCap > 0
      ? Math.floor(servant.needCurrentCap / perRunBondBack!)
      : safeRuns;
  const safeRunsRangeText =
    hasFrontBackRange && safeRunsFront !== safeRunsBack
      ? `${safeRunsFront}~${safeRunsBack}`
      : `${safeRunsBack}`;

  const wastedFront = hasFrontBackRange
    ? runsCount * perRunBondFront! - servant.needCurrentCap
    : totalPlannedBond - servant.needCurrentCap;
  const wastedBack = hasFrontBackRange
    ? runsCount * perRunBondBack! - servant.needCurrentCap
    : totalPlannedBond - servant.needCurrentCap;
  const willOverflowBack =
    servant.bondCategory === "active" &&
    servant.needCurrentCap > 0 &&
    wastedBack > 0;
  const willOverflowFrontOnly =
    hasFrontBackRange &&
    servant.bondCategory === "active" &&
    servant.needCurrentCap > 0 &&
    wastedBack <= 0 &&
    wastedFront > 0;
  const willOverflow = willOverflowBack || willOverflowFrontOnly;
  const wastedPoints = willOverflowBack
    ? wastedBack
    : willOverflowFrontOnly
    ? wastedFront
    : 0;
  const wastedRangeText =
    hasFrontBackRange && willOverflowBack && wastedFront !== wastedBack
      ? `${wastedBack.toLocaleString()}~${wastedFront.toLocaleString()}`
      : wastedPoints.toLocaleString();

  const teamCeTooltip = hasFrontBackRange
    ? `${
        bondSource === "event_bonus"
          ? "按当前活动加成实时计算"
          : "按当前配队礼装实时计算"
      }（× ${runsCount} 次）：\n前排单次 ${perRunBondFront!.toLocaleString()}（可蹭 ${safeRunsFront} 次）｜后排单次 ${perRunBondBack!.toLocaleString()}（可蹭 ${safeRunsBack} 次）${
        matchedTeamTraitCeNames && matchedTeamTraitCeNames.length > 0
          ? `\n命中队内特性礼装：${matchedTeamTraitCeNames.join("、")}`
          : bondSource === "event_bonus"
          ? "\n当前配队暂无礼装，仅计入活动加成"
          : "\n未命中队内特性礼装（仅吃通用/助战/光环）"
      }`
    : `按单次 ${perRunBond.toLocaleString()}（${bondSourceTag || "基础羁绊"}）× ${runsCount} 次估算`;

  const nearHarvest = isNearHarvest(servant, perRunBond, plannedRuns);

  const classLabel = getClassDisplayLabel(master.className);
  const isMashPaladinDual = master.id === 800100;
  const effectiveRarity = isMashPaladinDual
    ? mashPaladinMode
      ? 5
      : 4
    : master.rarity;
  const effectiveCost = isMashPaladinDual
    ? mashPaladinMode
      ? 16
      : 0
    : master.cost;
  const rarityDisplay = `★${effectiveRarity}`;
  const costDisplay = `C${effectiveCost}`;
  const mashDualHint = isMashPaladinDual
    ? `当前：${mashPaladinMode ? "帕拉丁形态 (★5 · 16 Cost)" : "常规/奥尔特瑙斯 (★4 · 0 Cost)"}｜点击形态标签可切换并同步配队 Cost`
    : undefined;
  const hasCensoredDiff = master.cnName && master.cnName !== master.name;
  const isJpOnly = master.serverStatus === "jp_only";
  const hasJpUpgradeIndicator =
    serverMode === "jp" && Boolean(master.hasJpUpgrade) && !isJpOnly;
  const showSeparateNextLv =
    servant.bondCategory === "active" &&
    servant.needNextLv !== servant.needCurrentCap;

  const npForms = master.npForms ?? [];
  const npSpecialLabels = collectUniqueSpecialLabels(npForms);
  const npLv = servant.bestOwned?.npLv ?? 0;
  const selfCharge = master.selfNpCharge ?? 0;
  const condSelfCharge = master.conditionalSelfNpCharge ?? 0;
  const condSelfHint = master.conditionalSelfNpHint ?? "";

  const progressColor =
    servant.bondCategory === "max15"
      ? "var(--accent-gold)"
      : servant.bondCategory === "capped"
      ? "var(--status-danger)"
      : willOverflow
      ? "var(--status-warn)"
      : "var(--accent-cyan)";

  const renderNpPills = (compact = false) => {
    if (npForms.length === 0) return null;
    return (
      <div className="flex flex-wrap items-center gap-1">
        {npForms.map((f) => {
          const st = npCardStyle(f.card);
          return (
            <span
              key={f.id}
              title={`${f.name} · ${NP_CARD_LABELS[f.card]}${NP_TARGET_LABELS[f.targetType]}宝具${
                f.isSwitchable ? "（可切换形态）" : ""
              }${f.isStrengthened ? "（已强化）" : ""}`}
              style={{
                background: st.bg,
                color: st.text,
                borderColor: st.border,
              }}
              className="inline-flex items-center px-1.5 py-0.2 rounded text-[10px] font-semibold border leading-tight"
            >
              {st.short}·{npTargetShort(f.targetType)}
            </span>
          );
        })}
        {(selfCharge >= 20 || condSelfCharge >= 20) && (
          <span
            title={
              condSelfCharge > selfCharge
                ? `常态自充 ${selfCharge}% NP；${condSelfHint || `特定阶段/分支可达 ${condSelfCharge}% NP`}（不含被动2）`
                : `技能合计自充 ${selfCharge}% NP（不含被动2）`
            }
            className="inline-flex items-center gap-0.5 px-1 py-0.2 rounded text-[10px] border leading-tight"
            style={{
              background: "var(--accent-cyan-bg)",
              color: "var(--accent-cyan)",
              borderColor: "var(--accent-cyan-border)",
            }}
          >
            <Zap className="w-2.5 h-2.5" />
            {condSelfCharge > selfCharge
              ? `${selfCharge}%/${condSelfCharge}%*`
              : `${selfCharge}%`}
          </span>
        )}
        {npSpecialLabels.slice(0, compact ? 2 : 3).map((lbl) => (
          <span
            key={lbl}
            title={`宝具特攻：${lbl}`}
            className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded text-[10px] border leading-tight"
            style={{
              background: "var(--status-np-bg)",
              color: "var(--status-np)",
              borderColor: "var(--status-np)",
            }}
          >
            <Crosshair className="w-2.5 h-2.5 shrink-0" />
            {lbl}
          </span>
        ))}
        {npSpecialLabels.length > (compact ? 2 : 3) && (
          <span
            className="text-[10px]"
            style={{ color: "var(--text-muted)" }}
            title={`全部宝具特攻：${npSpecialLabels.join(" / ")}`}
          >
            +{npSpecialLabels.length - (compact ? 2 : 3)}
          </span>
        )}
      </div>
    );
  };

  const renderCeIcons = (iconPx: string) => {
    if (matched20Ces.length === 0) {
      return (
        <span className="text-[10px]" style={{ color: "var(--text-muted)" }}>
          无匹配20%礼装
        </span>
      );
    }
    const ownedCount = matched20Ces.filter((x) => x.owned).length;
    return (
      <div className="flex items-center gap-1 flex-wrap">
        {matched20Ces.map((item) => {
          const dimmed = hasAccount && !item.owned;
          return (
            <div
              key={item.equip.id}
              title={`${item.equip.name} (+20%)\n触发条件：${item.traitHint}${
                item.isConditionalStage && item.stageHint
                  ? `\n⚠ 形态限定：仅【${item.stageHint}】生效，上场前请确认切换对应再临/灵衣！`
                  : ""
              }${
                hasAccount
                  ? item.owned
                    ? "\n状态：已持有"
                    : "\n状态：未持有（可借好友助战）"
                  : ""
              }`}
              className={`relative rounded overflow-hidden border shrink-0 transition-opacity duration-150 ${iconPx} ${
                dimmed ? "opacity-35 grayscale" : ""
              }`}
              style={{
                borderColor: item.isSelectedInFilter
                  ? "var(--accent-gold-border)"
                  : item.isConditionalStage
                  ? "var(--status-warn)"
                  : dimmed
                  ? "var(--border-subtle)"
                  : "var(--rarity-5)",
                boxShadow: item.isSelectedInFilter
                  ? "0 0 0 1.5px var(--accent-gold-border)"
                  : undefined,
              }}
            >
              <img
                src={resolveFgoImageUrl(item.equip.face)}
                alt={item.equip.name}
                loading="lazy"
                draggable={false}
                className="w-full h-full object-cover"
              />
              {item.isConditionalStage && (
                <span className="absolute top-0 right-0 px-0.5 text-[0.625rem] font-bold leading-none bg-orange-600/95 text-white rounded-bl">
                  限
                </span>
              )}
            </div>
          );
        })}
        <span
          className="text-[10px] font-semibold ml-0.5 tabular-nums"
          style={{ color: "var(--status-safe)" }}
          title={
            hasAccount
              ? `共可吃 ${matched20Ces.length} 张 20% 羁绊礼装（其中已持有 ${ownedCount} 张）`
              : `共可吃 ${matched20Ces.length} 张 20% 羁绊礼装`
          }
        >
          ×{matched20Ces.length}
          {hasAccount && ownedCount < matched20Ces.length && (
            <span className="font-normal opacity-75"> ({ownedCount}有)</span>
          )}
        </span>
      </div>
    );
  };

  const renderBuffBadges = (limit: number) => {
    const sorted = [...matchedBuffs].sort((a, b) => {
      const score = (x: BuffTag) =>
        (x.source === "skill"
          ? 0
          : x.source === "passive"
          ? 1
          : x.source === "np"
          ? 2
          : 3) *
          10 +
        (x.target === "self" ? 5 : 0);
      return score(a) - score(b);
    });
    const slice = sorted.slice(0, limit);
    return (
      <div className="flex flex-wrap gap-1">
        {slice.map((b, idx) => {
          const hasCond = Boolean(b.conditionText);
          return (
            <span
              key={`${b.category}-${b.source}-${b.target}-${b.conditionText || ""}-${idx}`}
              title={`${BUFF_SOURCE_LABELS[b.source] ?? b.source}「${b.skillName}」· ${BUFF_TARGET_LABELS[b.target] ?? b.target}${
                hasCond ? `〔限定：${b.conditionText}〕` : ""
              } ${b.label} ${b.valueText}`}
              style={{
                ...buffStyleVars(b),
                borderStyle: hasCond ? "dashed" : "solid",
              }}
              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] border leading-none"
            >
              {b.source === "np" && <span className="font-bold">[宝具]</span>}
              {b.source === "bond_ce" && <span className="font-bold">[绊礼装]</span>}
              {b.source === "passive" && <span className="font-bold">[被动]</span>}
              <span>
                {b.target === "pt_all"
                  ? "全"
                  : b.target === "pt_one"
                  ? "单"
                  : b.target === "pt_other"
                  ? "他"
                  : b.target === "enemy_all"
                  ? "敌全"
                  : b.target === "enemy_one"
                  ? "敌单"
                  : "自"}
                {hasCond && (
                  <span style={{ color: "var(--status-warn)" }}>
                    [
                    {(b.conditionText ?? "").startsWith("需") ||
                    (b.conditionText ?? "").includes("自带")
                      ? b.conditionText
                      : `限${b.conditionText}`}
                    ]
                  </span>
                )}
                ·{b.label}
              </span>
              {b.valueText && (
                <span className="font-semibold opacity-90">{b.valueText}</span>
              )}
            </span>
          );
        })}
        {sorted.length > limit && (
          <span className="text-[10px]" style={{ color: "var(--text-muted)" }}>
            +{sorted.length - limit}
          </span>
        )}
      </div>
    );
  };

  // 1. Minimalist In-Game Avatar Wall Mode (Click card -> Detail, Click +/✓ button -> Team)
  if (viewMode === "minimal") {
    const npSummaryText =
      npForms.length > 0
        ? `宝具: ${npForms
            .map((f) => `${NP_CARD_LABELS[f.card]}${NP_TARGET_LABELS[f.targetType]}`)
            .join(" / ")}${npLv > 0 ? ` · 宝${npLv}` : ""}${
            npSpecialLabels.length > 0
              ? ` · 特攻[${npSpecialLabels.join("/")}]`
              : ""
          }`
        : "";
    const ceLines =
      matched20Ces.length > 0
        ? `可吃 20% 礼装 (${matched20Ces.length}): ${matched20Ces
            .map(
              (x) =>
                `${x.equip.name}${x.isConditionalStage && x.stageHint ? `[仅${x.stageHint}]` : ""}${hasAccount && !x.owned ? "[未持有]" : ""}`
            )
            .join("、")}`
        : "可吃 20% 礼装: 无";

    const tooltipLines = [
      `${master.name}${hasCensoredDiff ? ` (国服: ${master.cnName})` : ""} · ${classLabel} ${rarityDisplay} ${costDisplay}`,
      npSummaryText,
      `羁绊: 绊${servant.bondRank}/${servant.bondCap} (累计 ${servant.bondPoints.toLocaleString()})`,
      ceLines,
      servant.bondCategory === "max15"
        ? "15绊终极满绊（全队+25%羁绊）"
        : servant.bondCategory === "capped"
        ? `已满 ${servant.bondCap} 绊上限（可喂梦火）`
        : `距上限差 ${servant.needCurrentCap.toLocaleString()}｜距下级差 ${servant.needNextLv.toLocaleString()}${
            willOverflow
              ? `｜本次将溢出 ${wastedPoints.toLocaleString()}`
              : perRunBond > 0
              ? `｜还能蹭 ${safeRuns} 次`
              : ""
          }`,
      "点击卡片查看图鉴详情 · 按住可拖入编队 · 点右上角按钮入队",
    ]
      .filter(Boolean)
      .join("\n");

    const cardStripeBg =
      npForms.length === 1
        ? npCardStyle(npForms[0].card).solid
        : npForms.length > 1
        ? `linear-gradient(90deg, ${npForms
            .map((f) => npCardStyle(f.card).solid)
            .join(", ")})`
        : "transparent";

    return (
      <div
        role="button"
        tabIndex={0}
        onClick={() => onOpenDetail(master.id)}
        onContextMenu={handleServantContextMenu}
        onPointerDown={handleServantPointerDown}
        onDragStart={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onOpenDetail(master.id);
          }
        }}
        title={tooltipLines}
        style={{
          borderColor: inTeam
            ? "var(--accent-gold-border)"
            : rarityBorderVar(effectiveRarity),
          boxShadow: inTeam ? "0 0 0 2px var(--accent-gold-border)" : undefined,
        }}
        className="perf-card group relative rounded-lg chaldea-card p-1.5 flex flex-col gap-1 text-left cursor-pointer select-none transition-[transform,background-color] duration-150 hover:-translate-y-0.5"
      >
        <div className="relative w-full aspect-square rounded-md overflow-hidden bg-black/40">
          <img
            src={resolveFgoImageUrl(master.face)}
            alt={master.name}
            loading="lazy"
            draggable={false}
            className="w-full h-full object-cover"
          />
          <div className="absolute top-0.5 left-0.5 p-0.5 rounded bg-black/75 flex items-center gap-0.5">
            <FgoClassIcon
              classNameName={master.className}
              size="w-4 h-4"
              alt={classLabel}
            />
            {servant.isInGameGrand && (
              <Crown className="w-2.5 h-2.5 text-[#f5d07a]" />
            )}
          </div>

          {/* Independent Hide + Team Add/Remove buttons */}
          <div className="absolute top-0.5 right-0.5 flex items-center gap-0.5">
            {onToggleHide && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleHide(master.id);
                }}
                title={isHidden ? "取消屏蔽此从者" : "临时屏蔽此从者"}
                className={`w-5 h-5 rounded-md flex items-center justify-center border transition-opacity duration-150 cursor-pointer ${
                  isHidden
                    ? "opacity-100"
                    : "opacity-0 group-hover:opacity-100 focus:opacity-100"
                }`}
                style={{
                  background: "rgba(9, 16, 31, 0.82)",
                  color: isHidden ? "#f5d07a" : "#cbd5e1",
                  borderColor: "rgba(148, 179, 224, 0.4)",
                }}
              >
                {isHidden ? (
                  <Eye className="w-3 h-3" />
                ) : (
                  <EyeOff className="w-3 h-3" />
                )}
              </button>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onAddToTeam(master.id);
              }}
              title={inTeam ? "移出当前配队" : "加入当前配队"}
              className="w-5 h-5 rounded-md flex items-center justify-center border transition-transform duration-150 hover:scale-110 cursor-pointer"
              style={
                inTeam
                  ? {
                      background: "rgba(240, 194, 100, 0.95)",
                      color: "#090f1d",
                      borderColor: "rgba(255, 232, 160, 0.95)",
                    }
                  : {
                      background: "rgba(9, 16, 31, 0.82)",
                      color: "#eef4fc",
                      borderColor: "rgba(148, 179, 224, 0.45)",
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

          {/* NP Level Badge */}
          {npLv > 0 && (
            <span
              style={npLvBadgeStyle(npLv)}
              className="absolute bottom-6 left-1 px-1.5 py-0.2 rounded border text-[0.6875rem] font-bold leading-tight tabular-nums"
            >
              {npLv}宝
            </span>
          )}

          {active20Count > 0 && (
            <span
              title={
                total20Count && total20Count > active20Count
                  ? `可选 ${total20Count} 种 20% 特性礼装，同一形态最多同时触发 ${active20Count} 张`
                  : `同一形态可同时触发 ${active20Count} 张 20% 特性礼装`
              }
              className="absolute bottom-6 right-1 px-1.5 py-0.2 rounded bg-emerald-950/90 border border-emerald-400/60 text-[0.6875rem] font-semibold text-emerald-200 leading-tight tabular-nums"
            >
              20%×{active20Count}
              {total20Count && total20Count > active20Count
                ? `/${total20Count}`
                : ""}
            </span>
          )}

          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/95 via-black/70 to-transparent px-1.5 pt-3.5 pb-1 flex items-center justify-between text-[0.75rem]">
            <span className="font-semibold text-white">
              绊{servant.bondRank}
              <span className="text-slate-300/80 font-normal">
                /{servant.bondCap}
              </span>
            </span>
            <span className="flex items-center gap-0.5 text-[0.6875rem] text-[#f5d07a]">
              {nearHarvest ? (
                <Sparkles className="w-3 h-3 text-[#f5d07a]" />
              ) : willOverflow ? (
                <AlertTriangle className="w-3 h-3 text-orange-400" />
              ) : (
                <span title={mashDualHint}>{costDisplay}</span>
              )}
            </span>
          </div>

          {/* Crisp 2.5px NP Card color stripe at avatar bottom */}
          {npForms.length > 0 && (
            <div
              className="absolute inset-x-0 bottom-0 h-[2.5px]"
              style={{ background: cardStripeBg }}
            />
          )}
        </div>

        <div
          className="w-full h-1 rounded-full overflow-hidden"
          style={{ background: "var(--bg-control)" }}
        >
          <div
            className="h-full"
            style={{
              width: `${Math.round(servant.rankProgress * 100)}%`,
              background: progressColor,
            }}
          />
        </div>

        <div className="flex items-center gap-1 min-w-0">
          <div
            className="text-[0.75rem] font-medium truncate leading-tight flex-1"
            style={{ color: "var(--text-primary)" }}
          >
            {master.name}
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
          {hasJpUpgradeIndicator && (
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

        <div className="text-[0.6875rem] leading-tight truncate">
          {servant.bondCategory === "max15" ? (
            <span style={{ color: "var(--accent-gold)" }}>15绊 +25%</span>
          ) : servant.bondCategory === "capped" ? (
            <span style={{ color: "var(--status-danger)" }}>
              满{servant.bondCap}绊上限
            </span>
          ) : willOverflow ? (
            <span style={{ color: "var(--status-warn)" }}>
              差{servant.needCurrentCap.toLocaleString()} (溢)
            </span>
          ) : (
            <span style={{ color: "var(--text-secondary)" }}>
              差{servant.needCurrentCap.toLocaleString()}
              {perRunBond > 0 && (
                <span
                  className="ml-1 font-medium"
                  style={{ color: "var(--status-safe)" }}
                >
                  {safeRuns}次
                </span>
              )}
            </span>
          )}
        </div>

        {showBuffTags && matchedBuffs.length > 0 && (
          <div className="pt-0.5 flex flex-wrap gap-0.5">
            {matchedBuffs.slice(0, 2).map((b, i) => (
              <span
                key={i}
                style={buffStyleVars(b)}
                className="px-1 py-0.2 rounded text-[0.625rem] border leading-tight truncate max-w-full"
              >
                {b.source === "np" ? "[宝]" : ""}
                {b.label}
              </span>
            ))}
          </div>
        )}
      </div>
    );
  }

  // 2. Compact Table Row Mode (Click row -> Detail, Click button -> Team)
  if (viewMode === "table") {
    return (
      <tr
        onClick={() => onOpenDetail(master.id)}
        onContextMenu={handleServantContextMenu}
        onPointerDown={handleServantPointerDown}
        onDragStart={(e) => e.preventDefault()}
        className="border-b chaldea-divider transition-colors duration-150 hover:bg-[var(--bg-subtle)] cursor-pointer select-none"
        style={{ background: inTeam ? "var(--accent-gold-bg)" : undefined }}
      >
        <td className="py-2 pl-2.5 pr-2 w-[215px] xl:w-[260px]">
          <div className="flex items-center gap-2 min-w-0 max-w-[205px] xl:max-w-[250px]">
            <img
              src={resolveFgoImageUrl(master.face)}
              alt={master.name}
              loading="lazy"
              draggable={false}
              style={{ borderColor: rarityBorderVar(effectiveRarity) }}
              className="w-9 h-9 rounded-md border object-cover shrink-0"
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1 min-w-0">
                <FgoClassIcon
                  classNameName={master.className}
                  size="w-4 h-4"
                  alt={classLabel}
                />
                <span
                  className="font-medium text-[13px] truncate"
                  style={{ color: "var(--text-primary)" }}
                  title={
                    hasCensoredDiff
                      ? `${master.name} (${master.cnName})`
                      : master.name
                  }
                >
                  {master.name}
                </span>
                {hasCensoredDiff && (
                  <span
                    className="text-[11px] truncate hidden xl:inline"
                    style={{ color: "var(--text-muted)" }}
                  >
                    ({master.cnName})
                  </span>
                )}
                {servant.isInGameGrand && (
                  <Crown
                    className="w-3.5 h-3.5 shrink-0"
                    style={{ color: "var(--accent-gold)" }}
                  />
                )}
                {isJpOnly && (
                  <span
                    className="px-1 py-0 rounded border text-[10px] font-semibold leading-tight shrink-0"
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
                {hasJpUpgradeIndicator && (
                  <span
                    className="px-1 py-0 rounded border text-[10px] font-semibold leading-tight shrink-0"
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
              <div
                className="text-[11px] flex items-center gap-1.5 mt-0.5 whitespace-nowrap"
                style={{ color: "var(--text-secondary)" }}
              >
                <span title={mashDualHint}>{rarityDisplay}</span>
                <span title={mashDualHint}>{costDisplay}</span>
                {isMashPaladinDual && onToggleMashPaladin && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleMashPaladin();
                    }}
                    title="点击切换玛修形态（常规 ★4·0C ↔ 帕拉丁 ★5·16C），实时同步配队 Cost"
                    className="px-1 py-0.2 rounded border text-[10px] font-semibold leading-none cursor-pointer transition-colors"
                    style={
                      mashPaladinMode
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
                    {mashPaladinMode ? "帕拉丁" : "常规"}
                  </button>
                )}
                {npLv > 0 && (
                  <span
                    style={npLvInlineStyle(npLv)}
                    className="px-1 py-0.2 rounded border text-[10px] font-bold leading-none"
                  >
                    {npLv}宝
                  </span>
                )}
                {servant.bestOwned && (
                  <span className="truncate" style={{ color: "var(--text-muted)" }}>
                    Lv.{servant.bestOwned.lv} · {servant.bestOwned.skillLv1}/
                    {servant.bestOwned.skillLv2}/{servant.bestOwned.skillLv3}
                  </span>
                )}
              </div>
            </div>
          </div>
        </td>
        <td className="py-2 px-1.5 min-w-[92px] max-w-[148px]">{renderNpPills(true)}</td>
        <td className="py-2 px-1.5 text-xs whitespace-nowrap w-[82px]">
          <div className="font-semibold" style={{ color: "var(--text-primary)" }}>
            绊 {servant.bondRank}{" "}
            <span
              className="font-normal"
              style={{ color: "var(--text-muted)" }}
            >
              / {servant.bondCap}
            </span>
          </div>
          <div
            className="w-16 h-1.5 rounded-full mt-1 overflow-hidden"
            style={{ background: "var(--bg-control)" }}
          >
            <div
              className="h-full"
              style={{
                width: `${Math.round(servant.rankProgress * 100)}%`,
                background: progressColor,
              }}
            />
          </div>
        </td>
        <td className="py-2 px-1.5 text-xs whitespace-nowrap">
          {servant.bondCategory === "max15" ? (
            <span style={{ color: "var(--accent-gold)" }}>15绊满绊</span>
          ) : servant.bondCategory === "capped" ? (
            <span style={{ color: "var(--status-danger)" }}>
              满上限·可梦火
            </span>
          ) : (
            <div>
              <div style={{ color: "var(--text-primary)" }}>
                距上限 {servant.needCurrentCap.toLocaleString()}
              </div>
              {showSeparateNextLv && (
                <div
                  className="text-[11px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  下级 {servant.needNextLv.toLocaleString()}
                  {servant.nextLevelSqReward > 0 && (
                    <span
                      className="ml-1 font-medium"
                      style={{ color: "var(--accent-gold)" }}
                    >
                      +{servant.nextLevelSqReward}石
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </td>
        <td className="py-2 px-1.5 text-xs whitespace-nowrap">
          {servant.bondCategory === "max15" ? (
            <span style={{ color: "var(--accent-gold)" }}>全队+25%</span>
          ) : servant.bondCategory === "capped" ? (
            <span style={{ color: "var(--status-danger)" }}>会溢出</span>
          ) : willOverflowFrontOnly ? (
            <div className="leading-tight" title={teamCeTooltip}>
              <div className="font-medium" style={{ color: "var(--status-warn)" }}>
                后安全({safeRunsBack}次) / 前溢
              </div>
              {bondSourceTag && (
                <div className="text-[10px] opacity-70" style={{ color: "var(--text-muted)" }}>
                  {bondSourceTag}
                </div>
              )}
            </div>
          ) : willOverflow ? (
            <div className="leading-tight" title={teamCeTooltip}>
              <div className="font-medium" style={{ color: "var(--status-warn)" }}>
                溢出 {wastedRangeText} 点
              </div>
              {bondSourceTag && (
                <div className="text-[10px] opacity-70" style={{ color: "var(--text-muted)" }}>
                  {bondSourceTag}
                </div>
              )}
            </div>
          ) : perRunBond > 0 ? (
            <div className="leading-tight" title={teamCeTooltip}>
              <div style={{ color: "var(--status-safe)" }}>
                安全 · {safeRunsRangeText} 次
              </div>
              {bondSourceTag && (
                <div className="text-[10px] opacity-70" style={{ color: "var(--text-muted)" }}>
                  {bondSourceTag}
                </div>
              )}
            </div>
          ) : (
            <span style={{ color: "var(--text-muted)" }}>-</span>
          )}
        </td>
        <td className="py-2 px-1.5 min-w-[122px]">{renderCeIcons("w-[22px] h-[22px]")}</td>
        {showBuffTags && (
          <td className="py-2 px-1.5 max-w-[220px]">{renderBuffBadges(4)}</td>
        )}
        <td className="py-2 pl-1.5 pr-2.5 text-right whitespace-nowrap">
          <div className="inline-flex items-center gap-1">
            {onToggleHide && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleHide(master.id);
                }}
                title={isHidden ? "取消屏蔽此从者" : "临时屏蔽此从者"}
                className="p-1 rounded-lg border transition-colors duration-150 cursor-pointer hover:bg-[var(--bg-subtle)]"
                style={{
                  background: "var(--bg-control)",
                  borderColor: "var(--border-subtle)",
                  color: isHidden ? "var(--accent-gold)" : "var(--text-muted)",
                }}
              >
                {isHidden ? (
                  <Eye className="w-3.5 h-3.5" />
                ) : (
                  <EyeOff className="w-3.5 h-3.5" />
                )}
              </button>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onAddToTeam(master.id);
              }}
              className="px-2 py-1 rounded-lg text-xs font-medium inline-flex items-center gap-0.5 transition-colors duration-150 cursor-pointer"
              style={
                inTeam
                  ? {
                      background: "var(--accent-gold-bg)",
                      color: "var(--accent-gold)",
                      border: "1px solid var(--accent-gold-border)",
                    }
                  : {
                      background: "var(--bg-control)",
                      color: "var(--text-primary)",
                      border: "1px solid var(--border-subtle)",
                    }
              }
            >
              {inTeam ? (
                <CheckCircle2 className="w-3.5 h-3.5" />
              ) : (
                <Plus className="w-3.5 h-3.5" />
              )}
              {inTeam ? "在队" : "入队"}
            </button>
          </div>
        </td>
      </tr>
    );
  }

  // 3. Compact Detailed Card Mode (Click card -> Detail, Click button -> Team)
  return (
    <div
      onClick={() => onOpenDetail(master.id)}
      onContextMenu={handleServantContextMenu}
      onPointerDown={handleServantPointerDown}
      onDragStart={(e) => e.preventDefault()}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpenDetail(master.id);
        }
      }}
      style={{
        borderColor: inTeam
          ? "var(--accent-gold-border)"
          : rarityBorderVar(effectiveRarity),
        boxShadow: inTeam ? "0 0 0 2px var(--accent-gold-border)" : undefined,
      }}
      className="perf-card group relative rounded-xl chaldea-card p-2 flex flex-col gap-1.5 cursor-pointer select-none transition-[border-color,background-color] duration-150"
    >
      <div className="flex items-start gap-2.5">
        {/* Large FGO Portrait Avatar (68x68) */}
        <div className="relative shrink-0">
          <img
            src={resolveFgoImageUrl(master.face)}
            alt={master.name}
            loading="lazy"
            draggable={false}
            style={{ borderColor: rarityBorderVar(effectiveRarity) }}
            className="w-[68px] h-[68px] rounded-lg border-2 object-cover bg-black/30"
          />
          <div className="absolute top-0.5 left-0.5 p-0.5 rounded bg-black/75">
            <FgoClassIcon
              classNameName={master.className}
              size="w-4 h-4"
              alt={classLabel}
            />
          </div>
          <span
            title={mashDualHint}
            className="absolute top-0.5 right-0.5 px-1 rounded bg-black/80 text-[0.625rem] font-medium text-[#f5d07a]"
          >
            {costDisplay}
          </span>
          <span
            title={mashDualHint}
            className="absolute bottom-0.5 left-0.5 px-1 rounded bg-black/75 text-[0.625rem] text-[#f5d07a] leading-tight"
          >
            {rarityDisplay}
          </span>
          {servant.inStorageOnly && (
            <span
              title="仅在灵基保管室"
              className="absolute bottom-0.5 right-0.5 p-0.5 rounded bg-black/80 text-slate-300"
            >
              <Archive className="w-2.5 h-2.5" />
            </span>
          )}
        </div>

        {/* Right Compact Info Stack */}
        <div className="min-w-0 flex-1 flex flex-col gap-1">
          <div className="flex items-center justify-between gap-1">
            <div className="min-w-0 flex items-center gap-1">
              <h3
                className="text-[13px] font-semibold truncate"
                style={{ color: "var(--text-primary)" }}
                title={
                  hasCensoredDiff
                    ? `${master.name}（国服名：${master.cnName}）`
                    : master.name
                }
              >
                {master.name}
              </h3>
              {isMashPaladinDual && onToggleMashPaladin && (
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleMashPaladin();
                  }}
                  title="点击切换玛修形态（常规 ★4·0C ↔ 帕拉丁 ★5·16C），实时同步入队与配队 Cost"
                  className="px-1.5 py-0 rounded border text-[10px] font-semibold leading-tight shrink-0 cursor-pointer transition-colors hover:opacity-90"
                  style={
                    mashPaladinMode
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
                  {mashPaladinMode ? "帕拉丁 16C" : "常规 0C"}
                </button>
              )}
              {servant.isInGameGrand && (
                <Crown
                  className="w-3.5 h-3.5 shrink-0"
                  style={{ color: "var(--accent-gold)" }}
                />
              )}
              {hasCensoredDiff && (
                <span
                  className="text-[10px] shrink-0"
                  style={{ color: "var(--text-muted)" }}
                >
                  ({master.cnName})
                </span>
              )}
              {isJpOnly && (
                <span
                  className="px-1 py-0 rounded border text-[10px] font-semibold leading-tight shrink-0"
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
              {hasJpUpgradeIndicator && (
                <span
                  className="px-1 py-0 rounded border text-[10px] font-semibold leading-tight shrink-0"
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

            <div className="shrink-0 flex items-center gap-1">
              {onToggleHide && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleHide(master.id);
                  }}
                  title={isHidden ? "取消屏蔽此从者" : "临时屏蔽（不参与列表展示，可随时恢复）"}
                  className="p-0.5 rounded-md border transition-colors duration-150 hover:bg-[var(--bg-subtle)] cursor-pointer"
                  style={{
                    background: "var(--bg-control)",
                    borderColor: "var(--border-subtle)",
                    color: isHidden ? "var(--accent-gold)" : "var(--text-muted)",
                  }}
                >
                  {isHidden ? (
                    <Eye className="w-3 h-3" />
                  ) : (
                    <EyeOff className="w-3 h-3" />
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onAddToTeam(master.id);
                }}
                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] font-medium transition-opacity duration-150 hover:opacity-90 cursor-pointer"
                style={
                  inTeam
                    ? {
                        background: "var(--accent-gold-bg)",
                        color: "var(--accent-gold)",
                        border: "1px solid var(--accent-gold-border)",
                      }
                    : teamDrawerOpen
                    ? {
                        background: "var(--accent-gold)",
                        color: "var(--accent-gold-ink)",
                      }
                    : {
                        background: "var(--bg-control)",
                        color: "var(--text-secondary)",
                        border: "1px solid var(--border-subtle)",
                      }
                }
              >
                {inTeam ? (
                  <CheckCircle2 className="w-3 h-3" />
                ) : (
                  <Plus className="w-3 h-3" />
                )}
                {inTeam ? "在队" : "入队"}
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-1 text-[11px]">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span
                className="font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                绊{servant.bondRank}
                <span
                  className="font-normal"
                  style={{ color: "var(--text-muted)" }}
                >
                  /{servant.bondCap}
                </span>
              </span>
              {npLv > 0 && (
                <span
                  style={npLvInlineStyle(npLv)}
                  className="px-1 py-0.2 rounded border text-[10px] font-bold leading-none"
                >
                  {npLv}宝
                </span>
              )}
              {servant.bestOwned && (
                <span style={{ color: "var(--text-muted)" }}>
                  Lv.{servant.bestOwned.lv} · {servant.bestOwned.skillLv1}/
                  {servant.bestOwned.skillLv2}/{servant.bestOwned.skillLv3}
                </span>
              )}
            </div>
            {servant.bondCategory === "active" && (
              <span
                className="font-semibold shrink-0"
                style={{ color: "var(--text-primary)" }}
              >
                差 {servant.needCurrentCap.toLocaleString()}
              </span>
            )}
          </div>

          <div
            className="w-full h-1.5 rounded-full overflow-hidden"
            style={{ background: "var(--bg-control)" }}
          >
            <div
              className="h-full"
              style={{
                width: `${Math.round(servant.rankProgress * 100)}%`,
                background: progressColor,
              }}
            />
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
            {servant.bondCategory === "max15" ? (
              <span
                className="font-medium"
                style={{ color: "var(--accent-gold)" }}
              >
                15绊满绊 · 全队+25%
              </span>
            ) : servant.bondCategory === "capped" ? (
              <span
                className="font-medium"
                style={{ color: "var(--status-danger)" }}
              >
                已满{servant.bondCap}绊上限 · 可梦火
              </span>
            ) : willOverflowFrontOnly ? (
              <span
                className="inline-flex items-center gap-0.5 font-medium"
                style={{ color: "var(--status-warn)" }}
                title={teamCeTooltip}
              >
                <AlertTriangle className="w-3 h-3" />
                后排安全({safeRunsBack}次) · 前排将溢出
                {bondSourceTag && (
                  <span className="text-[10px] opacity-75">({bondSourceTag})</span>
                )}
              </span>
            ) : willOverflow ? (
              <span
                className="inline-flex items-center gap-0.5 font-medium"
                style={{ color: "var(--status-warn)" }}
                title={teamCeTooltip}
              >
                <AlertTriangle className="w-3 h-3" />
                将溢出 {wastedRangeText}
                {bondSourceTag && (
                  <span className="text-[10px] opacity-75">({bondSourceTag})</span>
                )}
              </span>
            ) : perRunBond > 0 ? (
              <span
                className="font-medium"
                style={{ color: "var(--status-safe)" }}
                title={teamCeTooltip}
              >
                安全 · 可蹭 {safeRunsRangeText} 次
                {bondSourceTag && (
                  <span className="ml-1 text-[10px] opacity-75">({bondSourceTag})</span>
                )}
              </span>
            ) : null}

            {showSeparateNextLv && (
              <span
                className="text-[10px]"
                style={{ color: "var(--text-secondary)" }}
              >
                下级差 {servant.needNextLv.toLocaleString()}
                {servant.nextLevelSqReward > 0 && (
                  <span
                    className="ml-0.5 font-medium"
                    style={{ color: "var(--accent-gold)" }}
                  >
                    (+{servant.nextLevelSqReward}石)
                  </span>
                )}
              </span>
            )}

            {nearHarvest && !showSeparateNextLv && (
              <span
                className="inline-flex items-center gap-0.5 font-medium text-[10px]"
                style={{ color: "var(--accent-gold)" }}
              >
                <Sparkles className="w-3 h-3" />
                快收菜 +{servant.nextLevelSqReward}石
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Combined Single Row: Left NP/Charge/Special-Attack Pills (wraps up to 2 lines), Right 20% Trait CE Thumbnails */}
      <div className="pt-1 border-t chaldea-divider flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          {npForms.length > 0 ? renderNpPills(false) : null}
        </div>
        <div className="shrink-0 flex justify-end">
          {renderCeIcons("w-6 h-6")}
        </div>
      </div>

      {/* Buff Tags */}
      {showBuffTags && matchedBuffs.length > 0 && (
        <div className="pt-1 border-t chaldea-divider">
          {renderBuffBadges(5)}
        </div>
      )}
    </div>
  );
};
