import React, { useEffect, useMemo, useState } from "react";
import { Calculator, Crosshair, RotateCcw, Sparkles, Zap } from "lucide-react";
import {
  CustomTeamSlot,
  EnrichedServant,
  MasterEquip,
  ServantDetail,
} from "../types";
import { NP_CARD_LABELS, NP_TARGET_LABELS } from "../utils/bondCalc";
import {
  TeamBuffContribution,
  calcNpDamage,
  extractTeamBuffContributions,
} from "../utils/damageCalc";
import { fetchServantDetailCached } from "./ServantDetailPanel";
import { npCardStyle } from "./ServantCard";

interface DamageEstimatorPanelProps {
  slots: CustomTeamSlot[];
  servantMap: Map<number, EnrichedServant>;
  ceMap: Map<number, MasterEquip>;
}

const HP_PRESETS = [
  { label: "15万", value: 150000 },
  { label: "30万", value: 300000 },
  { label: "50万", value: 500000 },
  { label: "100万", value: 1000000 },
  { label: "150万", value: 1500000 },
];

export const DamageEstimatorPanel: React.FC<DamageEstimatorPanelProps> = ({
  slots,
  servantMap,
  ceMap,
}) => {
  const occupiedSlots = useMemo(
    () =>
      slots
        .filter((s) => s.svtId !== null && servantMap.has(s.svtId))
        .map((s) => ({
          slot: s,
          svt: servantMap.get(s.svtId!)!,
        })),
    [slots, servantMap]
  );

  const [attackerPos, setAttackerPos] = useState<number>(() => {
    const offensive = occupiedSlots.find(({ svt }) =>
      (svt.master.npForms ?? []).some((f) => f.targetType !== "support")
    );
    return offensive?.slot.position ?? occupiedSlots[0]?.slot.position ?? 0;
  });

  // Auto-reselect attacker if current slot becomes empty
  useEffect(() => {
    if (occupiedSlots.length === 0) return;
    if (!occupiedSlots.some((x) => x.slot.position === attackerPos)) {
      const offensive = occupiedSlots.find(({ svt }) =>
        (svt.master.npForms ?? []).some((f) => f.targetType !== "support")
      );
      setAttackerPos(
        offensive?.slot.position ?? occupiedSlots[0].slot.position
      );
    }
  }, [occupiedSlots, attackerPos]);

  const activeEntry = occupiedSlots.find((x) => x.slot.position === attackerPos);
  const attackerSvt = activeEntry?.svt ?? null;
  const attackerSlot = activeEntry?.slot ?? null;

  const [detail, setDetail] = useState<ServantDetail | null>(null);
  const [formIdx, setFormIdx] = useState(0);
  const [lvMode, setLvMode] = useState<"mine" | "max" | "90" | "100" | "120">("mine");
  const [npLvOverride, setNpLvOverride] = useState<number | null>(null);
  const [fouAtk, setFouAtk] = useState(1000);
  const [ceAtkOverride, setCeAtkOverride] = useState<number | null>(null);

  const [classAffinity, setClassAffinity] = useState(2.0);
  const [attrAffinity, setAttrAffinity] = useState(1.0);
  const [npSpecialActive, setNpSpecialActive] = useState(false);
  const [ocLevel, setOcLevel] = useState(1);
  const [oberonDouble, setOberonDouble] = useState(false);

  // Extra manual adjustments (Mystic Code / Event Power Mod / extra buffs)
  const [extraAtkPct, setExtraAtkPct] = useState(0);
  const [extraCardPct, setExtraCardPct] = useState(0);
  const [extraNpDmgPct, setExtraNpDmgPct] = useState(0);
  const [extraPowerModPct, setExtraPowerModPct] = useState(0);
  const [enemyHp, setEnemyHp] = useState(1000000);

  // Per-buff toggle map
  const [disabledIds, setDisabledIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!attackerSvt) {
      setDetail(null);
      return;
    }
    let alive = true;
    setFormIdx(0);
    setNpLvOverride(null);
    setCeAtkOverride(null);
    setNpSpecialActive(false);
    setOcLevel(1);
    fetchServantDetailCached(attackerSvt.master.id).then((d) => {
      if (alive) setDetail(d);
    });
    return () => {
      alive = false;
    };
  }, [attackerSvt?.master.id]);

  // Detect if Oberon (id 2800100) is in team to highlight Oberon toggle
  const hasOberonInTeam = useMemo(
    () =>
      occupiedSlots.some(
        ({ svt }) =>
          svt.master.id === 2800100 || svt.master.name.includes("奥伯龙")
      ),
    [occupiedSlots]
  );

  const npForms = attackerSvt?.master.npForms ?? [];
  const activeForm = npForms[formIdx] ?? npForms[0] ?? null;

  const teamBuffs: TeamBuffContribution[] = useMemo(() => {
    if (!attackerSvt) return [];
    return extractTeamBuffContributions(
      slots,
      attackerPos,
      activeForm,
      servantMap,
      ceMap
    );
  }, [slots, attackerPos, activeForm, servantMap, ceMap, attackerSvt]);

  const isBuffEnabled = (b: TeamBuffContribution) => {
    if (b.id in disabledIds) return !disabledIds[b.id];
    return b.defaultEnabled;
  };

  const toggleBuff = (b: TeamBuffContribution) => {
    const cur = isBuffEnabled(b);
    setDisabledIds((prev) => ({ ...prev, [b.id]: cur }));
  };

  // Compute attacker ATK based on chosen Lv mode
  const servantAtk = useMemo(() => {
    if (!attackerSvt) return 0;
    const myLv = attackerSvt.bestOwned?.lv ?? 0;
    if (lvMode === "mine" && myLv > 0 && detail && detail.atkGrowth.length >= myLv) {
      return detail.atkGrowth[myLv - 1];
    }
    if (lvMode === "90") return detail?.atkLv90 ?? attackerSvt.master.atkMax ?? 10000;
    if (lvMode === "100") return detail?.atkLv100 ?? attackerSvt.master.atkMax ?? 10000;
    if (lvMode === "120") return detail?.atkLv120 ?? attackerSvt.master.atkMax ?? 10000;
    return detail?.atkMax ?? attackerSvt.master.atkMax ?? 10000;
  }, [attackerSvt, detail, lvMode]);

  const autoCeAtk = useMemo(() => {
    if (!attackerSlot) return 0;
    let sum = 0;
    for (const cid of [
      attackerSlot.ceId,
      attackerSlot.isGrand ? attackerSlot.secondCeId : null,
    ]) {
      if (!cid) continue;
      const ce = ceMap.get(cid);
      if (ce) sum += ce.atkMax ?? ce.atkBase ?? 0;
    }
    return sum;
  }, [attackerSlot, ceMap]);

  const effectiveCeAtk = ceAtkOverride ?? autoCeAtk;
  const effectiveNpLv = npLvOverride ?? attackerSvt?.bestOwned?.npLv ?? 1;

  const npMultPct = useMemo(() => {
    if (!activeForm || activeForm.npDamageValues.length === 0) return 0;
    const idx = Math.min(
      Math.max(0, effectiveNpLv - 1),
      activeForm.npDamageValues.length - 1
    );
    return activeForm.npDamageValues[idx] / 10;
  }, [activeForm, effectiveNpLv]);

  const specialOcValues = activeForm?.specialOcValues ?? [];
  const npSpecialMultPct = useMemo(() => {
    if (!npSpecialActive || specialOcValues.length === 0) return 100;
    const idx = Math.min(
      Math.max(0, ocLevel - 1),
      specialOcValues.length - 1
    );
    return specialOcValues[idx] / 10;
  }, [npSpecialActive, specialOcValues, ocLevel]);

  const aggregated = useMemo(() => {
    let atk = 0;
    let card = 0;
    let npDmg = 0;
    let powerMod = 0;
    let charge = 0;
    for (const b of teamBuffs) {
      if (!isBuffEnabled(b)) continue;
      if (b.bucket === "atk") atk += b.valuePct;
      else if (b.bucket === "card") card += b.valuePct;
      else if (b.bucket === "npDmg") npDmg += b.valuePct;
      else if (b.bucket === "powerMod") powerMod += b.valuePct;
      else if (b.bucket === "charge") charge += b.valuePct;
    }
    return {
      atk: atk + extraAtkPct,
      card: card + extraCardPct,
      npDmg: npDmg + extraNpDmgPct,
      powerMod: powerMod + extraPowerModPct,
      charge,
    };
  }, [
    teamBuffs,
    disabledIds,
    extraAtkPct,
    extraCardPct,
    extraNpDmgPct,
    extraPowerModPct,
  ]);

  const dmgResult = useMemo(() => {
    if (!attackerSvt || !activeForm || activeForm.targetType === "support") {
      return null;
    }
    return calcNpDamage({
      servantAtk,
      fouAtk,
      ceAtk: effectiveCeAtk,
      className: attackerSvt.master.className,
      card: activeForm.card,
      npMultiplierPct: npMultPct,
      classAffinity,
      attributeAffinity: attrAffinity,
      atkModPct: aggregated.atk,
      cardModPct: aggregated.card,
      npDmgUpPct: aggregated.npDmg,
      powerModPct: aggregated.powerMod,
      oberonDouble,
      npSpecialMultPct,
      flatDamage: 0,
      enemyHp,
    });
  }, [
    attackerSvt,
    activeForm,
    servantAtk,
    fouAtk,
    effectiveCeAtk,
    npMultPct,
    classAffinity,
    attrAffinity,
    aggregated,
    oberonDouble,
    npSpecialMultPct,
    enemyHp,
  ]);

  if (occupiedSlots.length === 0) {
    return (
      <div
        className="px-4 py-3 border-t chaldea-divider text-xs text-center"
        style={{ background: "var(--bg-control)", color: "var(--text-muted)" }}
      >
        请先向配队中加入至少 1 位从者，即可实时估算单发宝具伤害与队伍乘区。
      </div>
    );
  }

  return (
    <div
      className="px-4 py-3 border-t chaldea-divider space-y-2.5 text-xs"
      style={{ background: "var(--bg-control)" }}
    >
      {/* Row 1: Attacker Selector + NP Form + Lv/NP/Fou/CE ATK + Enemy Config */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="inline-flex items-center gap-1 font-bold"
            style={{ color: "var(--accent-gold)" }}
          >
            <Calculator className="w-3.5 h-3.5" />
            单发宝具伤害估算
          </span>

          {/* Attacker Slot Tabs */}
          <div className="flex flex-wrap items-center gap-1">
            {occupiedSlots.map(({ slot, svt }) => {
              const active = slot.position === attackerPos;
              return (
                <button
                  key={slot.position}
                  type="button"
                  onClick={() => setAttackerPos(slot.position)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[11px] cursor-pointer"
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
                  <img
                    src={svt.master.face}
                    alt=""
                    className="w-4 h-4 rounded object-cover"
                  />
                  <span className="max-w-[85px] truncate">
                    {svt.master.name}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Multi-form NP switcher */}
          {npForms.length > 1 && (
            <div className="inline-flex items-center gap-1">
              {npForms.map((f, i) => {
                const st = npCardStyle(f.card);
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setFormIdx(i)}
                    className="px-1.5 py-0.5 rounded border text-[10px] font-semibold cursor-pointer"
                    style={
                      formIdx === i
                        ? {
                            background: st.bg,
                            borderColor: st.border,
                            color: st.text,
                          }
                        : {
                            background: "var(--bg-card)",
                            borderColor: "var(--border-subtle)",
                            color: "var(--text-muted)",
                          }
                    }
                  >
                    {NP_CARD_LABELS[f.card]}·{NP_TARGET_LABELS[f.targetType]}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            setDisabledIds({});
            setExtraAtkPct(0);
            setExtraCardPct(0);
            setExtraNpDmgPct(0);
            setExtraPowerModPct(0);
            setOberonDouble(false);
            setNpLvOverride(null);
            setCeAtkOverride(null);
          }}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[11px] cursor-pointer"
          style={{
            background: "var(--bg-card)",
            borderColor: "var(--border-subtle)",
            color: "var(--text-secondary)",
          }}
        >
          <RotateCcw className="w-3 h-3" />
          重置微调
        </button>
      </div>

      {/* Row 2: Attacker Stats + Target Modifiers */}
      <div className="grid grid-cols-1 xl:grid-cols-[1.25fr_1fr] gap-2.5">
        {/* Left: Controls & Buff Checklist */}
        <div
          className="rounded-xl border p-2.5 space-y-2"
          style={{
            background: "var(--bg-card)",
            borderColor: "var(--border-subtle)",
          }}
        >
          {/* Attacker Lv / NP Lv / Fou / CE ATK */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px]">
            <div className="inline-flex items-center gap-1">
              <span style={{ color: "var(--text-secondary)" }}>等级</span>
              {(
                [
                  ["mine", attackerSvt?.bestOwned ? `实际Lv.${attackerSvt.bestOwned.lv}` : "满级"],
                  ["90", "90"],
                  ["100", "100"],
                  ["120", "120"],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setLvMode(k)}
                  className="px-1.5 py-0.2 rounded border cursor-pointer"
                  style={
                    lvMode === k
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
                  {lbl}
                </button>
              ))}
            </div>

            <div className="inline-flex items-center gap-1">
              <span style={{ color: "var(--text-secondary)" }}>宝具</span>
              {[1, 2, 3, 4, 5].map((lv) => (
                <button
                  key={lv}
                  type="button"
                  onClick={() => setNpLvOverride(lv)}
                  className="px-1.5 py-0.2 rounded border cursor-pointer tabular-nums"
                  style={
                    effectiveNpLv === lv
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
                  {lv}
                </button>
              ))}
            </div>

            <div className="inline-flex items-center gap-1">
              <span style={{ color: "var(--text-secondary)" }}>芙芙</span>
              {[0, 1000, 2000].map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setFouAtk(v)}
                  className="px-1.5 py-0.2 rounded border cursor-pointer tabular-nums"
                  style={
                    fouAtk === v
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
                  +{v}
                </button>
              ))}
            </div>

            <div className="inline-flex items-center gap-1">
              <span style={{ color: "var(--text-secondary)" }}>礼装ATK</span>
              <input
                type="number"
                min={0}
                step={100}
                value={effectiveCeAtk}
                onChange={(e) =>
                  setCeAtkOverride(Math.max(0, Number(e.target.value) || 0))
                }
                className="w-16 rounded chaldea-input px-1.5 py-0.2 text-right tabular-nums"
              />
            </div>
          </div>

          {/* Enemy Affinity + Special Attack + Oberon */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] pt-1.5 border-t chaldea-divider">
            <div className="inline-flex items-center gap-1">
              <span style={{ color: "var(--text-secondary)" }}>职阶克制</span>
              {[2.0, 1.5, 1.0, 0.5].map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setClassAffinity(v)}
                  className="px-1.5 py-0.2 rounded border cursor-pointer tabular-nums"
                  style={
                    classAffinity === v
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
                  {v}×
                </button>
              ))}
            </div>

            <div className="inline-flex items-center gap-1">
              <span style={{ color: "var(--text-secondary)" }}>阵营</span>
              {(
                [
                  [1.1, "克制1.1"],
                  [1.0, "等倍1.0"],
                  [0.9, "被克0.9"],
                ] as const
              ).map(([v, lbl]) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setAttrAffinity(v)}
                  className="px-1.5 py-0.2 rounded border cursor-pointer"
                  style={
                    attrAffinity === v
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
                  {lbl}
                </button>
              ))}
            </div>

            {specialOcValues.length > 0 && (
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setNpSpecialActive(!npSpecialActive)}
                  className="inline-flex items-center gap-1 px-2 py-0.2 rounded border font-medium cursor-pointer"
                  style={
                    npSpecialActive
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
                  <Crosshair className="w-3 h-3" />
                  宝具特攻 {npSpecialActive ? `${npSpecialMultPct}%` : "关"}
                </button>
                {npSpecialActive && specialOcValues.length > 1 && (
                  <select
                    value={ocLevel}
                    onChange={(e) => setOcLevel(Number(e.target.value))}
                    className="rounded chaldea-input px-1 py-0.2 text-[10px]"
                  >
                    {[1, 2, 3, 4, 5].map((oc) => (
                      <option key={oc} value={oc}>
                        OC{oc} (
                        {(
                          (specialOcValues[
                            Math.min(oc - 1, specialOcValues.length - 1)
                          ] ?? 1500) / 10
                        ).toFixed(0)}
                        %)
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => setOberonDouble(!oberonDouble)}
              title="开启奥伯龙 3 技能：宝具威力提升乘区 ×2（不翻倍特攻状态与活动倍卡）"
              className="inline-flex items-center gap-1 px-2 py-0.2 rounded border font-medium cursor-pointer"
              style={
                oberonDouble
                  ? {
                      background: "var(--status-np-bg)",
                      borderColor: "var(--status-np)",
                      color: "var(--status-np)",
                    }
                  : {
                      background: "var(--bg-control)",
                      borderColor: hasOberonInTeam
                        ? "var(--status-np)"
                        : "var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }
              }
            >
              <Sparkles className="w-3 h-3" />
              奥伯龙宝威×2 {oberonDouble ? "开" : "关"}
            </button>
          </div>

          {/* Manual Extra Modifiers (Mystic Code / Event Power Mod) */}
          <div className="flex flex-wrap items-center gap-2 text-[11px] pt-1.5 border-t chaldea-divider">
            <span style={{ color: "var(--text-muted)" }}>额外补正(衣服/倍卡)</span>
            <label className="inline-flex items-center gap-1">
              <span style={{ color: "var(--text-secondary)" }}>加攻+</span>
              <input
                type="number"
                step={10}
                value={extraAtkPct}
                onChange={(e) => setExtraAtkPct(Number(e.target.value) || 0)}
                className="w-12 rounded chaldea-input px-1 py-0.2 text-right tabular-nums"
              />
              %
            </label>
            <label className="inline-flex items-center gap-1">
              <span style={{ color: "var(--text-secondary)" }}>魔放+</span>
              <input
                type="number"
                step={10}
                value={extraCardPct}
                onChange={(e) => setExtraCardPct(Number(e.target.value) || 0)}
                className="w-12 rounded chaldea-input px-1 py-0.2 text-right tabular-nums"
              />
              %
            </label>
            <label className="inline-flex items-center gap-1">
              <span style={{ color: "var(--text-secondary)" }}>宝威+</span>
              <input
                type="number"
                step={10}
                value={extraNpDmgPct}
                onChange={(e) => setExtraNpDmgPct(Number(e.target.value) || 0)}
                className="w-12 rounded chaldea-input px-1 py-0.2 text-right tabular-nums"
              />
              %
            </label>
            <label className="inline-flex items-center gap-1">
              <span style={{ color: "var(--text-secondary)" }}>特攻/倍卡+</span>
              <input
                type="number"
                step={50}
                value={extraPowerModPct}
                onChange={(e) =>
                  setExtraPowerModPct(Number(e.target.value) || 0)
                }
                className="w-14 rounded chaldea-input px-1 py-0.2 text-right tabular-nums"
              />
              %
            </label>
          </div>

          {/* Auto-detected Team Buffs Checklist */}
          {teamBuffs.length > 0 && (
            <div className="pt-1.5 border-t chaldea-divider space-y-1">
              <div
                className="text-[10px]"
                style={{ color: "var(--text-muted)" }}
              >
                队内自动识别 Buff（点击勾选/取消计入本次伤害与充能）：
              </div>
              <div className="flex flex-wrap gap-1 max-h-20 overflow-y-auto">
                {teamBuffs.map((b) => {
                  const on = isBuffEnabled(b);
                  return (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => toggleBuff(b)}
                      title={`${b.servantName} · ${b.sourceLabel}「${b.skillName}」${
                        b.conditionText ? ` [限定:${b.conditionText}]` : ""
                      }`}
                      className="px-1.5 py-0.5 rounded border text-[10px] cursor-pointer transition-opacity"
                      style={
                        on
                          ? {
                              background:
                                b.bucket === "charge"
                                  ? "var(--accent-cyan-bg)"
                                  : "var(--status-safe-bg)",
                              borderColor:
                                b.bucket === "charge"
                                  ? "var(--accent-cyan-border)"
                                  : "var(--status-safe)",
                              color:
                                b.bucket === "charge"
                                  ? "var(--accent-cyan)"
                                  : "var(--status-safe)",
                            }
                          : {
                              background: "var(--bg-control)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--text-muted)",
                              opacity: 0.65,
                              textDecoration: "line-through",
                            }
                      }
                    >
                      {b.servantName.slice(0, 5)}·{b.label}+
                      {b.valuePct}
                      {b.bucket === "charge" ? "NP" : "%"}
                      {b.conditionText ? `[${b.conditionText}]` : ""}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Right: Aggregated Multipliers + Final Damage Output */}
        <div
          className="rounded-xl border p-2.5 flex flex-col justify-between gap-2"
          style={{
            background: "var(--bg-card)",
            borderColor: "var(--accent-gold-border)",
          }}
        >
          {/* Multipliers Summary Bar */}
          <div className="grid grid-cols-5 gap-1 text-center text-[10px]">
            <div
              className="rounded-lg p-1 border"
              style={{
                background: "var(--bg-control)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <div style={{ color: "var(--text-muted)" }}>A·加攻</div>
              <div
                className="font-bold tabular-nums"
                style={{ color: "var(--text-primary)" }}
              >
                +{aggregated.atk.toFixed(0)}%
              </div>
            </div>
            <div
              className="rounded-lg p-1 border"
              style={{
                background: "var(--bg-control)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <div style={{ color: "var(--text-muted)" }}>B·魔放</div>
              <div
                className="font-bold tabular-nums"
                style={{ color: "var(--text-primary)" }}
              >
                +{aggregated.card.toFixed(0)}%
              </div>
            </div>
            <div
              className="rounded-lg p-1 border"
              style={{
                background: "var(--bg-control)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <div style={{ color: "var(--text-muted)" }}>
                C·宝威{oberonDouble ? "×2" : ""}
              </div>
              <div
                className="font-bold tabular-nums"
                style={{ color: "var(--status-np)" }}
              >
                +{(aggregated.npDmg * (oberonDouble ? 2 : 1)).toFixed(0)}%
              </div>
            </div>
            <div
              className="rounded-lg p-1 border"
              style={{
                background: "var(--bg-control)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <div style={{ color: "var(--text-muted)" }}>C·特攻/倍</div>
              <div
                className="font-bold tabular-nums"
                style={{ color: "var(--accent-gold)" }}
              >
                +{aggregated.powerMod.toFixed(0)}%
              </div>
            </div>
            <div
              className="rounded-lg p-1 border"
              style={{
                background: "var(--bg-control)",
                borderColor: "var(--accent-cyan-border)",
              }}
            >
              <div
                className="inline-flex items-center gap-0.5"
                style={{ color: "var(--accent-cyan)" }}
              >
                <Zap className="w-2.5 h-2.5" />
                充能
              </div>
              <div
                className="font-bold tabular-nums"
                style={{ color: "var(--accent-cyan)" }}
              >
                {aggregated.charge.toFixed(0)}%
              </div>
            </div>
          </div>

          {/* Damage Result Numbers */}
          {!dmgResult ? (
            <div
              className="py-4 text-center text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              当前选中从者为辅助型宝具或无伤害倍率
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex items-baseline justify-between gap-2">
                <div>
                  <div
                    className="text-[10px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    总ATK {dmgResult.totalAtk.toLocaleString()} · 宝{effectiveNpLv}{" "}
                    ({npMultPct.toFixed(0)}%)
                  </div>
                  <div className="flex items-baseline gap-2 mt-0.5">
                    <span
                      className="text-lg font-extrabold tabular-nums"
                      style={{ color: "var(--accent-gold)" }}
                    >
                      {dmgResult.avg.toLocaleString()}
                    </span>
                    <span
                      className="text-[11px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      均伤
                    </span>
                  </div>
                </div>
                <div className="text-right text-[11px] tabular-nums">
                  <div style={{ color: "var(--status-warn)" }}>
                    0.9× 下限：{dmgResult.min.toLocaleString()}
                  </div>
                  <div style={{ color: "var(--status-safe)" }}>
                    1.1× 上限：{dmgResult.max.toLocaleString()}
                  </div>
                </div>
              </div>

              {/* Enemy HP Line Check */}
              <div className="pt-1.5 border-t chaldea-divider space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-1 text-[11px]">
                  <div className="inline-flex items-center gap-1">
                    <span style={{ color: "var(--text-secondary)" }}>目标血量</span>
                    <input
                      type="number"
                      min={0}
                      step={50000}
                      value={enemyHp}
                      onChange={(e) =>
                        setEnemyHp(Math.max(0, Number(e.target.value) || 0))
                      }
                      className="w-24 rounded chaldea-input px-1.5 py-0.2 text-right font-semibold tabular-nums"
                    />
                  </div>
                  <div className="inline-flex items-center gap-1">
                    {HP_PRESETS.map((p) => (
                      <button
                        key={p.value}
                        type="button"
                        onClick={() => setEnemyHp(p.value)}
                        className="px-1.5 py-0.2 rounded border text-[10px] cursor-pointer"
                        style={
                          enemyHp === p.value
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
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>

                {dmgResult.killRatePct !== null && (
                  <div
                    className="rounded-lg px-2.5 py-1.5 text-xs font-semibold flex items-center justify-between"
                    style={
                      dmgResult.killRatePct >= 100
                        ? {
                            background: "var(--status-safe-bg)",
                            color: "var(--status-safe)",
                          }
                        : dmgResult.killRatePct > 0
                        ? {
                            background: "var(--status-warn-bg)",
                            color: "var(--status-warn)",
                          }
                        : {
                            background: "var(--status-danger-bg)",
                            color: "var(--status-danger)",
                          }
                    }
                  >
                    <span>
                      {dmgResult.killRatePct >= 100
                        ? "100% 稳杀（0.9× 下限溢出斩杀）"
                        : dmgResult.killRatePct > 0
                        ? `乱数斩杀率约 ${dmgResult.killRatePct}%`
                        : "伤害不足（需补刀或加拐/换礼装）"}
                    </span>
                    <span className="tabular-nums text-[11px]">
                      {dmgResult.shortfallMin > 0
                        ? `距稳杀差 ${dmgResult.shortfallMin.toLocaleString()}`
                        : `富余 +${(dmgResult.min - enemyHp).toLocaleString()}`}
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
