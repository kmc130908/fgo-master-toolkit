import type {
  BuffTag,
  CustomTeamSlot,
  EnrichedServant,
  MasterEquip,
  NpCardType,
  NpFormSummary,
} from "../types";

export const CLASS_ATK_MULTIPLIER: Record<string, number> = {
  saber: 1.0,
  archer: 0.95,
  lancer: 1.05,
  rider: 1.0,
  caster: 0.9,
  assassin: 0.9,
  berserker: 1.1,
  shielder: 1.0,
  ruler: 1.1,
  avenger: 1.1,
  alterEgo: 1.0,
  moonCancer: 1.0,
  foreigner: 1.0,
  pretender: 1.0,
  beast: 1.0,
  unBeast: 1.0,
};

export const CARD_BASE_MULTIPLIER: Record<NpCardType, number> = {
  buster: 1.5,
  arts: 1.0,
  quick: 0.8,
};

export function getClassAtkMultiplier(className: string): number {
  const low = (className || "").toLowerCase();
  if (low.includes("beast") || low.includes("olga")) return 1.0;
  return CLASS_ATK_MULTIPLIER[className] ?? 1.0;
}

export interface NpDamageInput {
  servantAtk: number;       // Base/level ATK of attacker
  fouAtk: number;           // e.g. 1000 or 2000
  ceAtk: number;            // Equipped CE ATK (e.g. 2400 Black Grail, 0/500/etc.)
  className: string;
  card: NpCardType;
  npMultiplierPct: number;  // e.g. 400 for 400%, 1200 for 1200%
  classAffinity: number;    // 2.0 | 1.5 | 1.0 | 0.5
  attributeAffinity: number;// 1.1 | 1.0 | 0.9
  atkModPct: number;        // A-class: Atk Up + Enemy Def Down (e.g. 40 -> +40%)
  cardModPct: number;       // B-class: Card Up + Enemy Card Res Down (e.g. 100 -> +100%)
  npDmgUpPct: number;       // C-class part 1: NP Damage Up (doubled by Oberon S3!)
  powerModPct: number;      // C-class part 2: Special Attack Buff / Event Power Mod
  oberonDouble: boolean;    // Oberon S3: doubles npDmgUpPct
  npSpecialMultPct: number; // Direct NP Special Damage Multiplier (100 = none, 150 = 150%, 200 = 200%)
  flatDamage: number;       // Fixed bonus damage
  enemyHp: number;          // Optional target HP line
}

export interface NpDamageResult {
  totalAtk: number;
  effectiveNpDmgUpPct: number;
  min: number;
  avg: number;
  max: number;
  killRatePct: number | null; // 0..100 or null if enemyHp <= 0
  shortfallAvg: number;       // enemyHp - avg (>0 means short)
  shortfallMin: number;       // enemyHp - min (>0 means may miss on low roll)
}

/** Official 1:1 FGO Noble Phantasm damage formula */
export function calcNpDamage(input: NpDamageInput): NpDamageResult {
  const totalAtk = Math.max(0, input.servantAtk + input.fouAtk + input.ceAtk);
  const npMult = Math.max(0, input.npMultiplierPct / 100);
  const cardBase = CARD_BASE_MULTIPLIER[input.card] ?? 1.0;
  const classMult = getClassAtkMultiplier(input.className);
  const atkFactor = Math.max(0, 1 + input.atkModPct / 100);
  const cardFactor = Math.max(0, 1 + input.cardModPct / 100);
  const effectiveNpDmgUpPct = input.npDmgUpPct * (input.oberonDouble ? 2 : 1);
  const cFactor = Math.max(0, 1 + (effectiveNpDmgUpPct + input.powerModPct) / 100);
  const npSpMult = Math.max(1, input.npSpecialMultPct / 100);

  const raw =
    totalAtk *
    npMult *
    0.23 *
    cardBase *
    cardFactor *
    classMult *
    input.classAffinity *
    input.attributeAffinity *
    atkFactor *
    cFactor *
    npSpMult;

  const flat = Math.max(0, Math.floor(input.flatDamage));
  const min = Math.floor(raw * 0.9) + flat;
  const avg = Math.floor(raw * 1.0) + flat;
  const max = Math.floor(raw * 1.1) + flat;

  let killRatePct: number | null = null;
  if (input.enemyHp > 0) {
    if (min >= input.enemyHp) {
      killRatePct = 100;
    } else if (max < input.enemyHp) {
      killRatePct = 0;
    } else {
      const span = Math.max(1, max - min);
      killRatePct = Math.round(((max - input.enemyHp) / span) * 100);
    }
  }

  return {
    totalAtk,
    effectiveNpDmgUpPct,
    min,
    avg,
    max,
    killRatePct,
    shortfallAvg: input.enemyHp > 0 ? Math.max(0, input.enemyHp - avg) : 0,
    shortfallMin: input.enemyHp > 0 ? Math.max(0, input.enemyHp - min) : 0,
  };
}

export type DamageBuffBucket = "atk" | "card" | "npDmg" | "powerMod" | "charge";

export interface TeamBuffContribution {
  id: string;
  slotPos: number;
  servantName: string;
  sourceLabel: string;
  skillName: string;
  label: string;
  bucket: DamageBuffBucket;
  valuePct: number; // e.g. 30 for +30% or +30NP
  conditionText?: string;
  defaultEnabled: boolean;
}

function parsePercentText(text: string): number {
  if (!text) return 0;
  const m = text.match(/(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : 0;
}

function mapBuffToBucket(
  b: BuffTag,
  attackerCard: NpCardType
): DamageBuffBucket | null {
  switch (b.category) {
    case "atk_up":
    case "def_down":
      return "atk";
    case "buster_up":
      return attackerCard === "buster" ? "card" : null;
    case "arts_up":
      return attackerCard === "arts" ? "card" : null;
    case "quick_up":
      return attackerCard === "quick" ? "card" : null;
    case "card_res_down":
      return "card";
    case "np_dmg_up":
      return "npDmg";
    case "special_atk":
      return "powerMod";
    case "np_charge":
      return "charge";
    default:
      return null;
  }
}

/**
 * Extract toggleable damage & NP-charge buff items from the current 6-slot team
 * for a selected attacker slot and NP form.
 */
export function extractTeamBuffContributions(
  slots: CustomTeamSlot[],
  attackerSlotPos: number,
  attackerForm: NpFormSummary | null,
  servantMap: Map<number, EnrichedServant>,
  ceMap: Map<number, MasterEquip>
): TeamBuffContribution[] {
  const out: TeamBuffContribution[] = [];
  const attackerCard: NpCardType = attackerForm?.card ?? "buster";

  for (const slot of slots) {
    if (!slot.svtId) continue;
    const svt = servantMap.get(slot.svtId);
    if (!svt) continue;
    const isAttacker = slot.position === attackerSlotPos;

    svt.master.buffTags.forEach((b, idx) => {
      if (b.source === "bond_ce") {
        // Only include bond CE buffs if Grand slot has original bond CE active
        if (!(slot.isGrand && slot.grandBondCeMode === "original")) return;
      }
      // Applicability check
      if (isAttacker) {
        if (b.target === "pt_other") return;
      } else {
        if (b.target === "self") return;
      }

      const bucket = mapBuffToBucket(b, attackerCard);
      if (!bucket) return;

      const val = parsePercentText(b.valueText);
      if (val <= 0) return;

      // Default enable: self/party skills & passives without restrictive conditions (special_atk off by default unless user ticks)
      const isConditional = Boolean(b.conditionText);
      const isNpSource = b.source === "np";
      const defaultEnabled =
        !isConditional &&
        !isNpSource &&
        bucket !== "powerMod" &&
        (isAttacker || slot.position < 3);

      const srcLbl =
        b.source === "skill"
          ? `技能${b.skillNum ?? ""}`
          : b.source === "passive"
          ? "被动"
          : b.source === "np"
          ? "宝具"
          : "绊礼装";

      out.push({
        id: `s${slot.position}-${b.source}-${b.category}-${idx}`,
        slotPos: slot.position,
        servantName: svt.master.name,
        sourceLabel: srcLbl,
        skillName: b.skillName,
        label: b.label,
        bucket,
        valuePct: val,
        conditionText: b.conditionText || undefined,
        defaultEnabled,
      });
    });

    // Extract key CE combat stats on the attacker (Black Grail 80% NP dmg, etc.)
    if (isAttacker) {
      const ceIds = [slot.ceId, slot.isGrand ? slot.secondCeId : null].filter(
        (x): x is number => x !== null
      );
      for (const cid of ceIds) {
        const ce = ceMap.get(cid);
        if (!ce) continue;
        // Parse common permanent CE effects from detail text (e.g. 宝具威力提升60%/80%, 魔放10%/15%)
        const det = ce.detail || "";
        const npDmgMatch = det.match(/宝具威力提升(\d+)%/);
        if (npDmgMatch) {
          out.push({
            id: `ce-${slot.position}-${cid}-npdmg`,
            slotPos: slot.position,
            servantName: ce.name,
            sourceLabel: "礼装",
            skillName: ce.name,
            label: "礼装宝威",
            bucket: "npDmg",
            valuePct: Number(npDmgMatch[1]),
            defaultEnabled: true,
          });
        }
        const cardPattern =
          attackerCard === "buster"
            ? /(?:红|力|Buster)指令卡性能提升(\d+)%/
            : attackerCard === "arts"
            ? /(?:蓝|技|Arts)指令卡性能提升(\d+)%/
            : /(?:绿|迅|Quick)指令卡性能提升(\d+)%/;
        const cardMatch = det.match(cardPattern);
        if (cardMatch) {
          out.push({
            id: `ce-${slot.position}-${cid}-card`,
            slotPos: slot.position,
            servantName: ce.name,
            sourceLabel: "礼装",
            skillName: ce.name,
            label: "礼装魔放",
            bucket: "card",
            valuePct: Number(cardMatch[1]),
            defaultEnabled: true,
          });
        }
        if (ce.initialNp > 0) {
          out.push({
            id: `ce-${slot.position}-${cid}-initnp`,
            slotPos: slot.position,
            servantName: ce.name,
            sourceLabel: "礼装",
            skillName: ce.name,
            label: "初始NP",
            bucket: "charge",
            valuePct: ce.initialNp,
            defaultEnabled: true,
          });
        }
      }
      if (slot.isGrand && slot.grandBondCeMode === "np50") {
        out.push({
          id: `grand-bond-np50-${slot.position}`,
          slotPos: slot.position,
          servantName: svt.master.name,
          sourceLabel: "冠位",
          skillName: "专属绊礼装(50%NP)",
          label: "初始NP",
          bucket: "charge",
          valuePct: 50,
          defaultEnabled: true,
        });
      }
    }
  }

  return out;
}
