import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Crown,
  Lock,
  Sparkles,
  Unlock,
  Wand2,
  X,
} from "lucide-react";
import type {
  CeHolding,
  CustomTeamSlot,
  EnrichedServant,
  EventBondPreset,
  MasterEquip,
} from "../types";
import {
  CommemorativeFamily,
  QuestBondContext,
  formatPercent,
  normalizeServantId,
} from "../utils/bondCalc";
import {
  SupportRecommendation,
  isBondRelevantCeInContext,
  optimizeTeamBondCes,
} from "../utils/bondOptimizer";
import { resolveFgoImageUrl } from "../utils/imageUrl";
import { AppCheckbox } from "./AppCheckbox";
import { isGlobalContextMenuOpen } from "./GlobalContextMenu";

const COMMEMORATIVE_COVERS_STORAGE_KEY = "fgo-commemorative-ce-covers-v1";

function loadPreferredCovers(): Partial<Record<CommemorativeFamily, number>> {
  try {
    const raw = window.localStorage.getItem(COMMEMORATIVE_COVERS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Partial<Record<CommemorativeFamily, number>> = {};
    for (const k of ["polar", "foma", "portrait"] as const) {
      if (typeof parsed[k] === "number" && Number.isFinite(parsed[k])) {
        out[k] = parsed[k] as number;
      }
    }
    return out;
  } catch {
    return {};
  }
}

interface BondOptimizerModalProps {
  isOpen: boolean;
  onClose: () => void;
  slots: CustomTeamSlot[];
  baseBond: number;
  activityBonus: number;
  costMax: number;
  servantMap: Map<number, EnrichedServant>;
  equips: MasterEquip[];
  ceHoldingMap: Map<number, CeHolding> | null;
  selectedEvent: EventBondPreset | null;
  questContext: QuestBondContext;
  selectedQuestLabel: string;
  onApplySlots: (nextSlots: CustomTeamSlot[], label: string) => void;
}

function tierBadgeStyle(tone: SupportRecommendation["tierTone"]): React.CSSProperties {
  switch (tone) {
    case "gold":
      return {
        background: "var(--accent-gold-bg)",
        borderColor: "var(--accent-gold-border)",
        color: "var(--accent-gold)",
      };
    case "cyan":
      return {
        background: "var(--accent-cyan-bg)",
        borderColor: "var(--accent-cyan-border)",
        color: "var(--accent-cyan)",
      };
    case "safe":
      return {
        background: "var(--status-safe-bg)",
        borderColor: "var(--status-safe)",
        color: "var(--status-safe)",
      };
    default:
      return {
        background: "var(--bg-control)",
        borderColor: "var(--border-strong)",
        color: "var(--text-secondary)",
      };
  }
}

function formatSupportCeShortBonus(ce: MasterEquip): string {
  if (ce.supportBonus > 0) return `助战+${formatPercent(ce.supportBonus)}`;
  if (ce.bonusType === "trait" && ce.bonusValue > 0)
    return `特性+${formatPercent(ce.bonusValue)}`;
  if (ce.flatBonus > 0) return `固定+${ce.flatBonus}`;
  if (ce.bonusValue > 0) return `全队+${formatPercent(ce.bonusValue)}`;
  return "羁绊加成";
}

const AVOID_OVERFLOW_STORAGE_KEY = "fgo-bond-optimizer-avoid-overflow";

function readAvoidOverflowPref(): boolean {
  try {
    const raw = localStorage.getItem(AVOID_OVERFLOW_STORAGE_KEY);
    if (raw === "false") return false;
    if (raw === "true") return true;
  } catch {}
  return true;
}

export const BondOptimizerModal: React.FC<BondOptimizerModalProps> = ({
  isOpen,
  onClose,
  slots,
  baseBond,
  activityBonus,
  costMax,
  servantMap,
  equips,
  ceHoldingMap,
  selectedEvent,
  questContext,
  selectedQuestLabel,
  onApplySlots,
}) => {
  const hasHoldings = Boolean(ceHoldingMap && ceHoldingMap.size > 0);
  const [allowReposition, setAllowReposition] = useState(false);
  const [lockedPositions, setLockedPositions] = useState<number[]>([]);
  const [keepNonBondCes, setKeepNonBondCes] = useState(true);
  const [useOwnedOnly, setUseOwnedOnly] = useState(hasHoldings);
  const [avoidOverflow, setAvoidOverflow] = useState<boolean>(() =>
    readAvoidOverflowPref()
  );
  const [selectedRecId, setSelectedRecId] = useState<string>("");

  const handleToggleAvoidOverflow = (next: boolean) => {
    setAvoidOverflow(next);
    try {
      localStorage.setItem(AVOID_OVERFLOW_STORAGE_KEY, next ? "true" : "false");
    } catch {}
  };

  // Sync default owned-only flag when modal opens
  useEffect(() => {
    if (!isOpen) return;
    setUseOwnedOnly(hasHoldings);
    setSelectedRecId("");
    setLockedPositions((prev) =>
      prev.filter((p) => p >= 0 && p < slots.length && !slots[p]?.isSupport)
    );
  }, [isOpen, hasHoldings]);

  // Escape & Android back close
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (isGlobalContextMenuOpen()) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    const onBack = (e: Event) => {
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("fgo-android-back", onBack);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("fgo-android-back", onBack);
    };
  }, [isOpen, onClose]);

  const equipMap = useMemo(() => {
    const m = new Map<number, MasterEquip>();
    for (const e of equips) m.set(e.id, e);
    return m;
  }, [equips]);

  const preferredCovers = useMemo(
    () => (isOpen ? loadPreferredCovers() : {}),
    [isOpen]
  );

  const result = useMemo(() => {
    if (!isOpen) return null;
    return optimizeTeamBondCes({
      slots,
      baseBond,
      activityBonus,
      servantMap,
      equips,
      ceHoldingMap,
      selectedEvent,
      questContext,
      costMax,
      allowReposition,
      lockedPositions,
      keepNonBondCes,
      useOwnedOnly: hasHoldings && useOwnedOnly,
      avoidOverflow,
      preferredCommemorativeIds: preferredCovers,
    });
  }, [
    isOpen,
    slots,
    baseBond,
    activityBonus,
    servantMap,
    equips,
    ceHoldingMap,
    selectedEvent,
    questContext,
    costMax,
    allowReposition,
    lockedPositions,
    keepNonBondCes,
    hasHoldings,
    useOwnedOnly,
    avoidOverflow,
    preferredCovers,
  ]);

  const activeRec: SupportRecommendation | null = useMemo(() => {
    if (!result || result.recommendations.length === 0) return null;
    return (
      result.recommendations.find((r) => r.id === selectedRecId) ??
      result.recommendations[0]
    );
  }, [result, selectedRecId]);

  if (!isOpen || !result || typeof document === "undefined") return null;

  const toggleLockPos = (pos: number) => {
    setLockedPositions((prev) =>
      prev.includes(pos) ? prev.filter((x) => x !== pos) : [...prev, pos]
    );
  };

  const previewSlots = activeRec?.slots ?? result.optimizedOwnSlots;
  const previewEval = activeRec?.evaluation ?? result.ownOnlyEvaluation;

  return createPortal(
    <div
      className="fixed inset-0 z-[95] bg-black/68 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 anim-backdrop"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="智能配礼装"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl max-h-[90vh] rounded-2xl chaldea-panel border shadow-2xl flex flex-col overflow-hidden anim-modal-pop"
      >
        {/* Header */}
        <div
          className="px-4 py-3 border-b chaldea-divider flex items-center justify-between gap-2 shrink-0"
          style={{ background: "var(--bg-header)" }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Wand2
              className="w-4.5 h-4.5 shrink-0"
              style={{ color: "var(--accent-gold)" }}
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3
                  className="text-sm sm:text-base font-bold"
                  style={{ color: "var(--text-primary)" }}
                >
                  智能配礼装（当前阵容羁绊最大化）
                </h3>
                <span
                  className="px-1.5 py-0.5 rounded text-[11px] font-medium tabular-nums"
                  style={{
                    background: "var(--bg-control)",
                    color: "var(--text-muted)",
                  }}
                >
                  精确求解 · {result.elapsedMs < 1 ? "<1" : result.elapsedMs.toFixed(1)} ms
                </span>
              </div>
              <div
                className="text-[11px] truncate mt-0.5"
                style={{ color: "var(--text-muted)" }}
              >
                {selectedQuestLabel || "自定义关卡"} · 基础羁绊{" "}
                {baseBond.toLocaleString()} · Cost 上限 {costMax}
                {result.supportMode === "grand"
                  ? " · 冠位助战（双礼装）"
                  : result.supportMode === "normal"
                  ? " · 普通助战（单礼装）"
                  : " · 无助战位"}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-[var(--bg-subtle)] cursor-pointer shrink-0"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 space-y-4">
          {result.activeOwnServantCount === 0 ? (
            <div
              className="rounded-xl border border-dashed p-8 text-center space-y-1.5"
              style={{
                borderColor: "var(--border-strong)",
                color: "var(--text-secondary)",
              }}
            >
              <Sparkles
                className="w-7 h-7 mx-auto opacity-60"
                style={{ color: "var(--accent-gold)" }}
              />
              <div className="text-sm font-semibold">
                当前配队栏还没有放入自出从者
              </div>
              <div className="text-xs" style={{ color: "var(--text-muted)" }}>
                请先往配队栏里添加你想上的自出从者，再使用智能配礼装计算最优搭配。
              </div>
            </div>
          ) : (
            <>
              {/* 1. Optimization Switches & Optional Position Locks */}
              <section
                className="rounded-xl border p-3 space-y-2.5"
                style={{
                  background: "var(--bg-control)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <AppCheckbox
                    checked={allowReposition}
                    onChange={setAllowReposition}
                    tone="gold"
                    size="sm"
                    className="h-7 px-2.5"
                    title="允许自动调整未锁定的自出从者前后排位置（助战位固定不动）"
                    label="允许自动调整自出从者位置"
                  />
                  <AppCheckbox
                    checked={avoidOverflow}
                    onChange={handleToggleAvoidOverflow}
                    tone="cyan"
                    size="sm"
                    className="h-7 px-2.5"
                    title="默认开启：按本把扣除溢出后的实际有效羁绊优化，前排临近满绊将溢出时优先换至后排；关闭后按纯理论总羁绊优化"
                    label="防溢出浪费（按实际有效羁绊）"
                  />
                  <AppCheckbox
                    checked={keepNonBondCes}
                    onChange={setKeepNonBondCes}
                    tone="cyan"
                    size="sm"
                    className="h-7 px-2.5"
                    title="保留已装备的黑杯、宝石翁、活动倍卡等非羁绊实战礼装及其 Cost 占用"
                    label="保留已装备的非羁绊实战礼装"
                  />
                  {hasHoldings && (
                    <AppCheckbox
                      checked={useOwnedOnly}
                      onChange={setUseOwnedOnly}
                      tone="gold"
                      size="sm"
                      className="h-7 px-2.5"
                      title="开启后自出槽位仅从当前账号实际持有的羁绊礼装与真实满破状态中求解（不影响助战位，助战始终按全图鉴满破推荐）"
                      label="自出仅用已持有礼装"
                    />
                  )}
                </div>

                {/* Per-slot Position Lock strip (shown when auto-reposition is enabled) */}
                {allowReposition && (
                  <div className="pt-2 border-t chaldea-divider space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span style={{ color: "var(--text-secondary)" }}>
                        点击自出槽位可<strong>锁定原地不动</strong>
                        （例如主手/首发拐必须留前排；助战位始终固定）：
                      </span>
                      {lockedPositions.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setLockedPositions([])}
                          className="hover:underline cursor-pointer shrink-0"
                          style={{ color: "var(--accent-cyan)" }}
                        >
                          全部解锁
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
                      {slots.map((s, idx) => {
                        const sid = normalizeServantId(s.svtId);
                        const svt = sid ? servantMap.get(sid) : undefined;
                        const isLocked = lockedPositions.includes(idx);
                        const rowLabel = idx < 3 ? "前排" : "后排";
                        if (s.isSupport) {
                          return (
                            <div
                              key={idx}
                              className="rounded-lg border px-2 py-1.5 flex items-center gap-1.5 opacity-75 select-none"
                              style={{
                                background: "var(--bg-panel-solid)",
                                borderColor: "var(--border-subtle)",
                              }}
                              title="助战位固定不参与位置调整"
                            >
                              <Lock
                                className="w-3 h-3 shrink-0"
                                style={{ color: "var(--accent-cyan)" }}
                              />
                              <div className="min-w-0">
                                <div
                                  className="text-[11px] font-semibold truncate"
                                  style={{ color: "var(--accent-cyan)" }}
                                >
                                  助战 · 固定
                                </div>
                                <div
                                  className="text-[10px]"
                                  style={{ color: "var(--text-muted)" }}
                                >
                                  {rowLabel} #{idx + 1}
                                </div>
                              </div>
                            </div>
                          );
                        }
                        return (
                          <button
                            key={idx}
                            type="button"
                            disabled={!svt}
                            onClick={() => toggleLockPos(idx)}
                            className="rounded-lg border px-2 py-1.5 flex items-center gap-1.5 text-left transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                            style={
                              isLocked
                                ? {
                                    background: "var(--accent-gold-bg)",
                                    borderColor: "var(--accent-gold-border)",
                                    boxShadow:
                                      "inset 0 0 0 0.5px var(--accent-gold-border)",
                                  }
                                : {
                                    background: "var(--bg-panel-solid)",
                                    borderColor: "var(--border-subtle)",
                                  }
                            }
                            title={
                              svt
                                ? isLocked
                                  ? `点击解锁 ${svt.master.name}（当前锁定在${rowLabel} #${idx + 1}）`
                                  : `点击锁定 ${svt.master.name} 在${rowLabel} #${idx + 1} 不移动`
                                : "空位"
                            }
                          >
                            {svt?.master.face && (
                              <img
                                src={resolveFgoImageUrl(svt.master.face)}
                                alt={svt.master.name}
                                className="w-6 h-6 rounded object-cover shrink-0"
                              />
                            )}
                            <div className="min-w-0 flex-1">
                              <div
                                className="text-[11px] font-semibold truncate"
                                style={{
                                  color: isLocked
                                    ? "var(--accent-gold)"
                                    : "var(--text-primary)",
                                }}
                              >
                                {svt?.master.name ?? "空位"}
                              </div>
                              <div
                                className="text-[10px] flex items-center gap-0.5"
                                style={{ color: "var(--text-muted)" }}
                              >
                                {rowLabel} #{idx + 1}
                              </div>
                            </div>
                            {svt &&
                              (isLocked ? (
                                <Lock
                                  className="w-3 h-3 shrink-0"
                                  style={{ color: "var(--accent-gold)" }}
                                />
                              ) : (
                                <Unlock
                                  className="w-3 h-3 shrink-0 opacity-45"
                                  style={{ color: "var(--text-muted)" }}
                                />
                              ))}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </section>

              {/* All-maxed / zero-earning informational banner */}
              {result.earningOwnServantCount === 0 && (
                <div
                  className="rounded-xl border px-3 py-2 flex items-center gap-2 text-xs"
                  style={{
                    background: "var(--status-warn-bg)",
                    borderColor: "var(--status-warn)",
                    color: "var(--status-warn)",
                  }}
                >
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>
                    当前自出从者均已满 15 绊或已达当前上限（未开启「拟梦火」预览），可获取羁绊为 0；如需预览突破上限后的最优配装，请先在配队栏点击「全队拟梦火」。
                  </span>
                </div>
              )}

              {/* Base Over-Cost Warning (if servants + preserved CEs alone exceed costMax) */}
              {result.baseOverCost && (
                <div
                  className="rounded-xl border px-3 py-2 flex items-center gap-2 text-xs"
                  style={{
                    background: "var(--status-danger-bg)",
                    borderColor: "var(--status-danger)",
                    color: "var(--status-danger)",
                  }}
                >
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>
                    当前自出从者与保留实战礼装合计已占用{" "}
                    <strong>{result.fixedCostUsed}</strong> Cost（超出上限{" "}
                    {result.costMax}），无法再分配额外付费礼装，仅能利用 0 Cost
                    冠位副槽与助战礼装。
                  </span>
                </div>
              )}

              {/* Overflow-aware auto-reposition explanation banner */}
              {result.overflowRepositionNotes.length > 0 && (
                <div
                  className="rounded-xl border px-3 py-2.5 flex items-start gap-2 text-xs leading-relaxed"
                  style={{
                    background: "var(--accent-cyan-bg)",
                    borderColor: "var(--accent-cyan-border)",
                    color: "var(--accent-cyan)",
                  }}
                >
                  <Sparkles className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="space-y-1 min-w-0">
                    <div className="font-semibold">
                      已按防溢出实际收益自动调位（默认扣除本把溢出浪费）：
                    </div>
                    {result.overflowRepositionNotes.map((n) => (
                      <div key={n.svtId}>
                        <strong>{n.svtName}</strong>（距当前上限仅差{" "}
                        {n.remainingCap.toLocaleString()}，放前排预计拿 +
                        {n.frontPts.toLocaleString()} 会溢出浪费）已自动从前排 #
                        {n.fromPos + 1} 调至后排 #{n.toPos + 1}
                        ，把前排 +20% 留给未满队友
                        {n.effectiveGainSaved > 0
                          ? `，整队本把实际有效羁绊多拿 +${n.effectiveGainSaved.toLocaleString()}`
                          : n.overflowReduced > 0
                          ? `，减少本把溢出浪费 ${n.overflowReduced.toLocaleString()} 点`
                          : ""}
                        。
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* 2. Support CE Stratified Recommendations (2~3 Practical Options) */}
              <section className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h4
                    className="text-xs font-bold flex items-center gap-1.5"
                    style={{ color: "var(--accent-gold)" }}
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    {result.supportMode === "grand"
                      ? "助战冠位双礼装推荐（点击选择要应用的方案）"
                      : result.supportMode === "normal"
                      ? "助战礼装推荐（点击选择要应用的方案）"
                      : "自出最优配装方案"}
                  </h4>
                  <span
                    className="text-[11px] tabular-nums"
                    style={{ color: "var(--text-muted)" }}
                  >
                    当前配队自出总羁绊：
                    <strong style={{ color: "var(--text-secondary)" }}>
                      {result.currentEvaluation.totalBondPoints.toLocaleString()}
                    </strong>
                  </span>
                </div>

                <div className="space-y-2">
                  {result.recommendations.map((rec) => {
                    const selected = activeRec?.id === rec.id;
                    return (
                      <div
                        key={rec.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => setSelectedRecId(rec.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setSelectedRecId(rec.id);
                          }
                        }}
                        className="rounded-xl border p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 cursor-pointer transition-colors"
                        style={
                          selected
                            ? {
                                background: "var(--accent-gold-bg)",
                                borderColor: "var(--accent-gold-border)",
                                boxShadow:
                                  "inset 0 0 0 0.75px var(--accent-gold-border)",
                              }
                            : {
                                background: "var(--bg-card)",
                                borderColor: "var(--border-subtle)",
                              }
                        }
                      >
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-bold"
                              style={tierBadgeStyle(rec.tierTone)}
                            >
                              {selected && <Check className="w-3 h-3" />}
                              {rec.tierLabel}
                            </span>
                            <span
                              className="text-[11px]"
                              style={{ color: "var(--text-muted)" }}
                            >
                              {rec.tierHint}
                            </span>
                          </div>

                          {/* Support CE pills */}
                          <div className="flex flex-wrap items-center gap-2">
                            {rec.supportCe1 ? (
                              <div
                                className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border text-xs"
                                style={{
                                  background: "var(--bg-panel-solid)",
                                  borderColor: "var(--border-subtle)",
                                }}
                              >
                                {rec.supportCe1.face && (
                                  <img
                                    src={resolveFgoImageUrl(rec.supportCe1.face)}
                                    alt={rec.supportCe1.name}
                                    className="w-6 h-6 rounded object-cover shrink-0"
                                  />
                                )}
                                <span
                                  className="font-semibold"
                                  style={{ color: "var(--text-primary)" }}
                                >
                                  {rec.supportCe1.name}
                                </span>
                                <span
                                  className="text-[10px] font-medium"
                                  style={{ color: "var(--accent-cyan)" }}
                                >
                                  {formatSupportCeShortBonus(rec.supportCe1)}
                                </span>
                              </div>
                            ) : (
                              <span
                                className="text-xs"
                                style={{ color: "var(--text-muted)" }}
                              >
                                无助战礼装
                              </span>
                            )}

                            {rec.supportCe2 && (
                              <>
                                <span
                                  className="text-xs font-bold"
                                  style={{ color: "var(--text-muted)" }}
                                >
                                  +
                                </span>
                                <div
                                  className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border text-xs"
                                  style={{
                                    background: "var(--bg-panel-solid)",
                                    borderColor: "var(--border-subtle)",
                                  }}
                                >
                                  {rec.supportCe2.face && (
                                    <img
                                      src={resolveFgoImageUrl(
                                        rec.supportCe2.face
                                      )}
                                      alt={rec.supportCe2.name}
                                      className="w-6 h-6 rounded object-cover shrink-0"
                                    />
                                  )}
                                  <span
                                    className="font-semibold"
                                    style={{ color: "var(--text-primary)" }}
                                  >
                                    {rec.supportCe2.name}
                                  </span>
                                  <span
                                    className="text-[10px] font-medium"
                                    style={{ color: "var(--accent-gold)" }}
                                  >
                                    {formatSupportCeShortBonus(rec.supportCe2)}
                                  </span>
                                </div>
                              </>
                            )}
                          </div>
                        </div>

                        {/* Right Metrics */}
                        {(() => {
                          const useEffDisplay =
                            avoidOverflow && rec.overflowBondPoints > 0;
                          const mainPts = useEffDisplay
                            ? rec.effectiveOwnBondPoints
                            : rec.totalOwnBondPoints;
                          const diffBest = useEffDisplay
                            ? rec.effectiveDiffFromBest
                            : rec.diffFromBest;
                          const delta =
                            avoidOverflow &&
                            (rec.overflowBondPoints > 0 ||
                              result.currentOverflowBondPoints > 0)
                              ? rec.effectiveDiffFromCurrent
                              : rec.diffFromCurrent;
                          return (
                            <div className="flex sm:flex-col items-baseline sm:items-end justify-between gap-1 shrink-0 tabular-nums">
                              <div className="flex items-baseline gap-1.5">
                                <span
                                  className="text-[11px]"
                                  style={{ color: "var(--text-muted)" }}
                                >
                                  {useEffDisplay ? "实际有效羁绊" : "自出总羁绊"}
                                </span>
                                <span
                                  className="text-lg font-bold leading-none"
                                  style={{ color: "var(--accent-gold)" }}
                                >
                                  {mainPts.toLocaleString()}
                                </span>
                              </div>
                              {rec.overflowBondPoints > 0 && (
                                <div
                                  className="text-[10px]"
                                  style={{ color: "var(--text-muted)" }}
                                >
                                  {useEffDisplay
                                    ? `理论 ${rec.totalOwnBondPoints.toLocaleString()}（本把溢出 ${rec.overflowBondPoints.toLocaleString()}）`
                                    : `本把预计溢出 ${rec.overflowBondPoints.toLocaleString()}（实际有效 ${rec.effectiveOwnBondPoints.toLocaleString()}）`}
                                </div>
                              )}
                              <div className="flex items-center gap-1.5 text-[11px]">
                                {diffBest === 0 ? (
                                  <span
                                    className="px-1.5 py-0.2 rounded font-semibold"
                                    style={{
                                      background: "var(--accent-gold-bg)",
                                      color: "var(--accent-gold)",
                                    }}
                                  >
                                    最优基准
                                  </span>
                                ) : (
                                  <span
                                    className="px-1.5 py-0.2 rounded font-semibold"
                                    style={{
                                      background: "var(--status-warn-bg)",
                                      color: "var(--status-warn)",
                                    }}
                                  >
                                    距最优 {diffBest.toLocaleString()}
                                  </span>
                                )}
                                <span
                                  className="font-semibold"
                                  style={{
                                    color:
                                      delta > 0
                                        ? "var(--status-safe)"
                                        : delta < 0
                                        ? "var(--status-danger)"
                                        : "var(--text-muted)",
                                  }}
                                >
                                  {delta > 0
                                    ? `较当前 +${delta.toLocaleString()}`
                                    : delta < 0
                                    ? `较当前 ${delta.toLocaleString()}`
                                    : "与当前持平"}
                                </span>
                              </div>
                            </div>
                          );
                        })()}
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* 3. Full 6-Slot Preview & Cost / Reposition Breakdown */}
              <section className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span
                      className="font-bold"
                      style={{ color: "var(--text-primary)" }}
                    >
                      自出配装与站位预览
                    </span>
                    <span
                      className="px-2 py-0.5 rounded-md border text-[11px] font-semibold tabular-nums"
                      style={
                        previewEval.costUsed > costMax
                          ? {
                              background: "var(--status-danger-bg)",
                              borderColor: "var(--status-danger)",
                              color: "var(--status-danger)",
                            }
                          : {
                              background: "var(--bg-control)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--accent-cyan)",
                            }
                      }
                    >
                      Cost {previewEval.costUsed} / {costMax}
                    </span>
                  </div>
                  {result.positionMoves.length > 0 && (
                    <span
                      className="text-[11px] font-medium"
                      style={{ color: "var(--accent-gold)" }}
                    >
                      已优化站位：
                      {result.positionMoves
                        .map(
                          (m) =>
                            `${m.svtName}(${m.fromPos < 3 ? "前" : "后"}#${
                              m.fromPos + 1
                            }→${m.toPos < 3 ? "前" : "后"}#${m.toPos + 1})`
                        )
                        .join("、")}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-1.5">
                  {previewSlots.map((slot, idx) => {
                    const sid = normalizeServantId(slot.svtId);
                    const svt = sid ? servantMap.get(sid) : undefined;
                    const ev = previewEval.slots[idx];
                    const ce1 = slot.ceId ? equipMap.get(slot.ceId) : undefined;
                    const ce2 =
                      slot.isGrand && slot.secondCeId
                        ? equipMap.get(slot.secondCeId)
                        : undefined;
                    const ce1Preserved =
                      !slot.isSupport &&
                      keepNonBondCes &&
                      ce1 &&
                      !isBondRelevantCeInContext(
                        ce1,
                        selectedEvent,
                        questContext
                      );
                    return (
                      <div
                        key={idx}
                        className="rounded-xl border p-2 space-y-1.5 flex flex-col justify-between"
                        style={{
                          background: slot.isSupport
                            ? "var(--accent-cyan-bg)"
                            : "var(--bg-control)",
                          borderColor: slot.isSupport
                            ? "var(--accent-cyan-border)"
                            : idx < 3
                            ? "var(--accent-gold-border)"
                            : "var(--border-subtle)",
                        }}
                      >
                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-[10px]">
                            <span
                              className="font-semibold"
                              style={{
                                color: slot.isSupport
                                  ? "var(--accent-cyan)"
                                  : idx < 3
                                  ? "var(--accent-gold)"
                                  : "var(--text-muted)",
                              }}
                            >
                              {slot.isSupport
                                ? `助战 · ${idx < 3 ? "前" : "后"}#${idx + 1}`
                                : `${idx < 3 ? "前排" : "后排"} #${idx + 1}`}
                            </span>
                            {slot.isGrand && (
                              <Crown
                                className="w-3 h-3"
                                style={{ color: "var(--accent-gold)" }}
                              />
                            )}
                          </div>

                          <div className="flex items-center gap-1.5 min-w-0">
                            {svt?.master.face && (
                              <img
                                src={resolveFgoImageUrl(svt.master.face)}
                                alt={svt.master.name}
                                className="w-7 h-7 rounded-md object-cover shrink-0"
                              />
                            )}
                            <div className="min-w-0">
                              <div
                                className="text-[11px] font-semibold truncate"
                                style={{ color: "var(--text-primary)" }}
                              >
                                {svt?.master.name ??
                                  (slot.isSupport ? "任意助战" : "空位")}
                              </div>
                              {!slot.isSupport && svt && (
                                <div
                                  className="text-[10px] tabular-nums font-semibold"
                                  style={{
                                    color:
                                      ev.bondPoints > 0
                                        ? "var(--status-safe)"
                                        : "var(--text-muted)",
                                  }}
                                >
                                  {ev.bondPoints > 0
                                    ? `+${ev.bondPoints.toLocaleString()}`
                                    : "满上限(0)"}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Assigned CEs */}
                        <div className="space-y-1 pt-1 border-t chaldea-divider">
                          {ce1 ? (
                            <div
                              className="flex items-center gap-1 text-[10px] min-w-0"
                              title={ce1.name}
                            >
                              {ce1.face && (
                                <img
                                  src={resolveFgoImageUrl(ce1.face)}
                                  alt={ce1.name}
                                  className="w-5 h-5 rounded object-cover shrink-0"
                                />
                              )}
                              <span
                                className="truncate flex-1 font-medium"
                                style={{ color: "var(--text-primary)" }}
                              >
                                {ce1.name}
                              </span>
                              {ce1Preserved ? (
                                <span
                                  className="shrink-0 px-1 rounded text-[9px]"
                                  style={{
                                    background: "var(--bg-panel-solid)",
                                    color: "var(--text-muted)",
                                  }}
                                >
                                  保留
                                </span>
                              ) : slot.ceMlb === false ? (
                                <span
                                  className="shrink-0 px-1 rounded text-[9px]"
                                  style={{
                                    background: "var(--status-warn-bg)",
                                    color: "var(--status-warn)",
                                  }}
                                >
                                  未满
                                </span>
                              ) : null}
                            </div>
                          ) : (
                            <div
                              className="text-[10px]"
                              style={{ color: "var(--text-muted)" }}
                            >
                              无礼装
                            </div>
                          )}

                          {slot.isGrand && (
                            <div className="flex items-center gap-1 text-[10px] min-w-0">
                              <span
                                className="px-1 rounded text-[9px] font-bold shrink-0"
                                style={{
                                  background: "var(--accent-gold-bg)",
                                  color: "var(--accent-gold)",
                                }}
                              >
                                0C
                              </span>
                              {ce2 ? (
                                <>
                                  {ce2.face && (
                                    <img
                                      src={resolveFgoImageUrl(ce2.face)}
                                      alt={ce2.name}
                                      className="w-4 h-4 rounded object-cover shrink-0"
                                    />
                                  )}
                                  <span
                                    className="truncate flex-1"
                                    style={{ color: "var(--text-primary)" }}
                                    title={ce2.name}
                                  >
                                    {ce2.name}
                                  </span>
                                </>
                              ) : (
                                <span style={{ color: "var(--text-muted)" }}>
                                  副槽空
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            </>
          )}
        </div>

        {/* Footer */}
        <div
          className="px-4 py-2.5 border-t chaldea-divider flex items-center justify-between gap-3 shrink-0"
          style={{ background: "var(--bg-header)" }}
        >
          <span
            className="text-[11px] truncate"
            style={{ color: "var(--text-muted)" }}
          >
            应用后如不满意，可在配队栏顶部点击「撤回」一键恢复原阵容。
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg border text-xs font-medium hover:bg-[var(--bg-subtle)] cursor-pointer"
              style={{
                background: "var(--bg-control)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              取消
            </button>
            <button
              type="button"
              disabled={!activeRec || result.activeOwnServantCount === 0}
              onClick={() => {
                if (!activeRec) return;
                onApplySlots(activeRec.slots, activeRec.tierLabel);
                onClose();
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              style={{
                background: "var(--accent-gold)",
                color: "var(--accent-gold-ink)",
              }}
            >
              应用「{activeRec?.tierLabel ?? "方案"}」到配队栏
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
