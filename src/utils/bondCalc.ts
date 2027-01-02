import type {
  BondCategory,
  BondRecord,
  CeHolding,
  CustomTeamSlot,
  EnrichedServant,
  EquipBondRule,
  EventBondPreset,
  MasterEquip,
  MasterServant,
  NpCardType,
  NpTargetType,
  OwnedServant,
  ParsedAccount,
  ServerProgressMode,
} from "../types";

/** Undo restores every slot field. Compare all of them regardless of property insertion order. */
export function teamSlotsFingerprint(slots: readonly CustomTeamSlot[]): string {
  return JSON.stringify(
    slots.map((slot) => {
      // Legacy null/undefined MLB is distinct from an explicitly non-MLB copy.
      const fields = { ...slot, ceMlb: slot.ceMlb ?? null, secondCeMlb: slot.secondCeMlb ?? null };
      return Object.entries(fields)
        .filter(([, value]) => value !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    })
  );
}

/**
 * Project a MasterServant for the selected server progress mode.
 * - "cn": returns the servant as-is (strictly CN currently-open traits, buffs, NPs, and charge).
 * - "jp": returns a shallow copy substituting populated JP future-sight shadow fields.
 */
export function projectServantForProgressMode(
  svt: MasterServant,
  mode: ServerProgressMode
): MasterServant {
  if (mode === "cn") return svt;

  const traits =
    svt.jpTraits && svt.jpTraits.length > 0 ? svt.jpTraits : svt.traits;
  const stageTraits =
    svt.jpStageTraits && svt.jpStageTraits.length > 0
      ? svt.jpStageTraits
      : svt.stageTraits;
  const buffTags =
    svt.jpBuffTags && svt.jpBuffTags.length > 0 ? svt.jpBuffTags : svt.buffTags;
  const npForms =
    svt.jpNpForms && svt.jpNpForms.length > 0 ? svt.jpNpForms : svt.npForms;
  const skillSpecialTargets =
    svt.jpSkillSpecialTargets && svt.jpSkillSpecialTargets.length > 0
      ? svt.jpSkillSpecialTargets
      : svt.skillSpecialTargets;

  const hasJpDelta = Boolean(
    svt.hasUpcomingCnContent ||
      svt.hasJpUpgrade ||
      svt.serverStatus === "jp_only"
  );

  const hasCostume =
    svt.hasCostume ||
    traits.includes("hasCostume") ||
    Boolean(stageTraits?.some((st) => st.traits.includes("hasCostume")));

  return {
    ...svt,
    traits,
    stageTraits,
    hasCostume,
    buffTags,
    npForms,
    skillSpecialTargets,
    selfNpCharge: hasJpDelta
      ? svt.jpSelfNpCharge ?? svt.selfNpCharge
      : svt.selfNpCharge,
    conditionalSelfNpCharge: hasJpDelta
      ? svt.jpConditionalSelfNpCharge ?? svt.conditionalSelfNpCharge
      : svt.conditionalSelfNpCharge,
    conditionalSelfNpHint: hasJpDelta
      ? svt.jpConditionalChargeHint || svt.conditionalSelfNpHint
      : svt.conditionalSelfNpHint,
  };
}

/**
 * Filter equips for the selected server progress mode.
 * - "cn": excludes JP-only equips (`serverStatus === "jp_only"`).
 * - "jp": includes all equips.
 */
export function filterEquipsForProgressMode(
  equips: MasterEquip[],
  mode: ServerProgressMode
): MasterEquip[] {
  if (mode === "jp") return equips;
  return equips.filter((e) => e.serverStatus !== "jp_only");
}

/**
 * Filter and project servants for the selected server progress mode.
 * - "cn": excludes JP-only servants (`serverStatus === "jp_only"`).
 * - "jp": includes all servants and projects each via `projectServantForProgressMode`.
 */
export function filterServantsForProgressMode(
  servants: MasterServant[],
  mode: ServerProgressMode
): MasterServant[] {
  if (mode === "cn") {
    return servants.filter((s) => s.serverStatus !== "jp_only");
  }
  return servants.map((s) => projectServantForProgressMode(s, "jp"));
}

/** Explicit migration map for legacy merged form servant IDs (e.g. Hyde -> Jekyll, Super Aoko -> Aoko). */
export const LEGACY_SERVANT_ID_MIGRATIONS: Record<number, number> = {
  600710: 600700,
  2501500: 2501400,
};

export function normalizeServantId(svtId: number | null | undefined): number | null {
  if (!svtId) return null;
  return LEGACY_SERVANT_ID_MIGRATIONS[svtId] ?? svtId;
}

/**
 * Hydrate saved custom-team slots cleanly:
 * - Preserves valid `costOverride` (e.g. Mash Paladin 16 Cost) (R08)
 * - Always resets temporary `simulateDreamfire` preview flag (R09)
 */
export function hydrateCustomTeamSlots(
  rawSlots: CustomTeamSlot[]
): CustomTeamSlot[] {
  return rawSlots.map((s, idx) => ({
    position: s.position ?? idx,
    svtId: normalizeServantId(s.svtId ?? null),
    ceId: s.ceId ?? null,
    ceMlb: s.ceMlb,
    secondCeId: s.secondCeId ?? null,
    secondCeMlb: s.secondCeMlb,
    isGrand: Boolean(s.isGrand),
    grandBondCeMode: s.grandBondCeMode ?? "none",
    isSupport: Boolean(s.isSupport),
    personalBonus: s.personalBonus ?? 0,
    auraBonus: s.auraBonus ?? 0,
    costOverride:
      typeof s.costOverride === "number" &&
      Number.isFinite(s.costOverride) &&
      s.costOverride >= 0
        ? s.costOverride
        : undefined,
    simulateDreamfire: undefined,
  }));
}

/**
 * Toggle a servant into/out of team slots via quick-add button (R09).
 * Always clears `simulateDreamfire` whenever a slot's servant is removed or replaced.
 */
export function toggleServantInTeamSlots(
  prev: CustomTeamSlot[],
  svtId: number,
  mashPaladinMode: boolean
): CustomTeamSlot[] {
  const normId = normalizeServantId(svtId);
  if (!normId) return prev;
  const ownIdx = prev.findIndex(
    (s) => !s.isSupport && normalizeServantId(s.svtId) === normId
  );
  if (ownIdx >= 0) {
    return prev.map((s, i) =>
      i === ownIdx
        ? {
            ...s,
            svtId: null,
            costOverride: undefined,
            simulateDreamfire: undefined,
            personalBonus: 0,
            auraBonus: 0,
            grandBondCeMode: "none",
          }
        : s
    );
  }
  const emptyOwnIdx = prev.findIndex(
    (s) => !s.isSupport && s.svtId === null
  );
  if (emptyOwnIdx >= 0) {
    return prev.map((s, i) =>
      i === emptyOwnIdx
        ? {
            ...s,
            svtId: normId,
            costOverride:
              normId === 800100 && mashPaladinMode ? 16 : undefined,
            simulateDreamfire: undefined,
            personalBonus: 0,
            auraBonus: 0,
            grandBondCeMode: "none",
          }
        : s
    );
  }
  // All own slots full: toggle support slot if empty or already holding this servant
  const supIdx = prev.findIndex((s) => s.isSupport);
  if (supIdx >= 0) {
    if (normalizeServantId(prev[supIdx].svtId) === normId) {
      return prev.map((s, i) =>
        i === supIdx
          ? {
              ...s,
              svtId: null,
              costOverride: undefined,
              simulateDreamfire: undefined,
            }
          : s
      );
    }
    if (prev[supIdx].svtId === null) {
      return prev.map((s, i) =>
        i === supIdx
          ? {
              ...s,
              svtId: normId,
              costOverride: undefined,
              simulateDreamfire: undefined,
            }
          : s
      );
    }
  }
  return prev;
}

/**
 * Count distinct owned servants from an account independently of UI filter state (R10).
 */
export function countOwnedUniqueServants(
  account: ParsedAccount | null
): number {
  if (!account) return 0;
  const set = new Set<number>();
  for (const s of account.ownedServants) {
    const nid = normalizeServantId(s.svtId);
    if (nid) set.add(nid);
  }
  return set.size;
}

/**
 * Drop a servant from the pool onto any team slot (own or support).
 * - Own slot: places svtId into target slot; if svtId already exists in another own slot,
 *   clears that other own slot's svtId so own slots never have duplicate servants.
 * - Support slot: places svtId into target slot, explicitly allowing duplicates with own slots
 *   (e.g. double Castoria / double Koyanskaya / double Oberon).
 * - Preserves CEs, isGrand, grandBondCeMode, isSupport, personalBonus, and auraBonus on their original slots.
 */
export function applyServantDropToSlots(
  slots: CustomTeamSlot[],
  svtId: number,
  targetPos: number,
  defaultCostOverride?: number | null
): CustomTeamSlot[] {
  const targetIdx = slots.findIndex((s) => s.position === targetPos);
  if (targetIdx < 0) return slots;
  const normId = normalizeServantId(svtId);
  if (!normId) return slots;

  const target = slots[targetIdx];
  if (normalizeServantId(target.svtId) === normId) return slots;

  const next = slots.map((s) => ({ ...s }));
  if (target.isSupport) {
    next[targetIdx].svtId = normId;
    next[targetIdx].costOverride = undefined;
    next[targetIdx].simulateDreamfire = undefined;
    return next;
  }

  // Own slot: prevent duplicate servant across own slots while leaving CEs & isGrand untouched
  let carriedOverride: number | null | undefined = defaultCostOverride;
  let carriedDreamfire: boolean | undefined = undefined;
  for (let i = 0; i < next.length; i++) {
    if (
      i !== targetIdx &&
      !next[i].isSupport &&
      normalizeServantId(next[i].svtId) === normId
    ) {
      if (carriedOverride === undefined && next[i].costOverride != null) {
        carriedOverride = next[i].costOverride;
      }
      if (next[i].simulateDreamfire) {
        carriedDreamfire = true;
      }
      next[i].svtId = null;
      next[i].costOverride = undefined;
      next[i].simulateDreamfire = undefined;
    }
  }
  next[targetIdx].svtId = normId;
  next[targetIdx].costOverride = carriedOverride ?? undefined;
  next[targetIdx].simulateDreamfire = carriedDreamfire;
  return next;
}

/**
 * Layer A (Servant Row) precision swap: swaps ONLY `svtId` (and servant-specific `costOverride`) between two slots.
 * `isGrand`, `ceId`, `ceMlb`, `secondCeId`, `secondCeMlb`, `grandBondCeMode`,
 * `isSupport`, `personalBonus`, and `auraBonus` ALL remain untouched on their original slots.
 * When swapping between an own slot and the support slot, ensures no duplicate servant remains among own slots.
 */
export function swapTeamServantsOnly(
  slots: CustomTeamSlot[],
  fromPos: number,
  toPos: number
): CustomTeamSlot[] {
  if (fromPos === toPos) return slots;
  const fromIdx = slots.findIndex((s) => s.position === fromPos);
  const toIdx = slots.findIndex((s) => s.position === toPos);
  if (fromIdx < 0 || toIdx < 0) return slots;

  const next = slots.map((s) => ({ ...s }));
  const fromSvt = normalizeServantId(next[fromIdx].svtId);
  const toSvt = normalizeServantId(next[toIdx].svtId);
  const fromCostOv = next[fromIdx].costOverride;
  const toCostOv = next[toIdx].costOverride;
  const fromDreamfire = next[fromIdx].simulateDreamfire;
  const toDreamfire = next[toIdx].simulateDreamfire;

  next[fromIdx].svtId = toSvt;
  next[fromIdx].costOverride = next[fromIdx].isSupport ? undefined : toCostOv;
  next[fromIdx].simulateDreamfire = next[fromIdx].isSupport
    ? undefined
    : toDreamfire;
  next[toIdx].svtId = fromSvt;
  next[toIdx].costOverride = next[toIdx].isSupport ? undefined : fromCostOv;
  next[toIdx].simulateDreamfire = next[toIdx].isSupport
    ? undefined
    : fromDreamfire;

  // If swapping between support and an own slot, ensure the servant entering the own slot
  // does not duplicate another own slot.
  const ownIdx = !next[fromIdx].isSupport
    ? next[toIdx].isSupport
      ? fromIdx
      : -1
    : !next[toIdx].isSupport
    ? toIdx
    : -1;

  if (ownIdx >= 0) {
    const incomingOwnSvt = normalizeServantId(next[ownIdx].svtId);
    if (incomingOwnSvt) {
      for (let i = 0; i < next.length; i++) {
        if (
          i !== ownIdx &&
          !next[i].isSupport &&
          normalizeServantId(next[i].svtId) === incomingOwnSvt
        ) {
          next[i].svtId = null;
        }
      }
    }
  }

  return next;
}

/**
 * Evaluate whether a CE is effectively unique (at most 1 MLB copy in normal FGO gameplay).
 */
export function isUniqueBondCe(ce: MasterEquip): boolean {
  if (ce.isServantBondCe) return true;
  if (ce.isBondCe && !ce.isEventLimited) return true;
  return false;
}

/**
 * Maximum simultaneous copies of a CE allowed across own team slots (excluding friend support).
 */
export function getMaxOwnCeCopies(
  ce: MasterEquip | undefined,
  holding?: CeHolding | null
): number {
  if (!ce) return 6;
  if (holding) {
    const ownedTotal = (holding.warehouseTotal ?? 0) + (holding.storageTotal ?? 0);
    if (ownedTotal > 0) return ownedTotal;
  }
  return isUniqueBondCe(ce) ? 1 : 6;
}

/**
 * Determine default MLB state when equipping a CE onto an own slot.
 */
export function getDefaultCeMlbForOwn(
  holding?: CeHolding | null,
  alreadyEquippedMlbCount = 0
): boolean {
  if (!holding) return true;
  const ownedTotal = (holding.warehouseTotal ?? 0) + (holding.storageTotal ?? 0);
  if (ownedTotal === 0) return true;
  const ownedMlb = (holding.warehouseMlb ?? 0) + (holding.storageMlb ?? 0);
  return ownedMlb > alreadyEquippedMlbCount;
}

/**
 * Safely equip or clear a CE on a team slot while preventing duplicate own-slot usage beyond max copies.
 * When a unique/single-copy CE is already equipped on another own slot, it is moved cleanly to the target slot.
 */
export function applyCeSelectionToSlots(
  slots: CustomTeamSlot[],
  targetPos: number,
  targetWhich: "ce1" | "ce2",
  ceId: number | null,
  ceMap: Map<number, MasterEquip>,
  ceHoldingMap?: Map<number, CeHolding>
): CustomTeamSlot[] {
  const targetSlot = slots.find((s) => s.position === targetPos);
  if (!targetSlot) return slots;
  if (targetWhich === "ce2" && !targetSlot.isGrand) return slots;

  const next = slots.map((s) => ({ ...s }));
  const dst = next.find((s) => s.position === targetPos)!;

  if (ceId === null) {
    if (targetWhich === "ce1") {
      dst.ceId = null;
      dst.ceMlb = undefined;
    } else {
      dst.secondCeId = null;
      dst.secondCeMlb = undefined;
    }
    return next;
  }

  // Friend support slot is independent of player's inventory
  if (dst.isSupport) {
    if (targetWhich === "ce1") {
      dst.ceId = ceId;
      dst.ceMlb = true;
    } else {
      dst.secondCeId = ceId;
      dst.secondCeMlb = true;
    }
    return next;
  }

  const ce = ceMap.get(ceId);
  const holding = ceHoldingMap?.get(ceId);
  const maxCopies = getMaxOwnCeCopies(ce, holding);

  // Locate other own slots currently equipping this same CE
  const otherOwnRefs: { pos: number; which: "ce1" | "ce2"; mlb: boolean }[] = [];
  for (const s of next) {
    if (s.isSupport) continue;
    if (s.ceId === ceId && !(s.position === targetPos && targetWhich === "ce1")) {
      otherOwnRefs.push({ pos: s.position, which: "ce1", mlb: s.ceMlb !== false });
    }
    if (
      s.isGrand &&
      s.secondCeId === ceId &&
      !(s.position === targetPos && targetWhich === "ce2")
    ) {
      otherOwnRefs.push({
        pos: s.position,
        which: "ce2",
        mlb: s.secondCeMlb !== false,
      });
    }
  }

  let movedMlb: boolean | null = null;
  while (otherOwnRefs.length >= maxCopies && otherOwnRefs.length > 0) {
    const evicted = otherOwnRefs.shift()!;
    movedMlb = evicted.mlb;
    const srcSlot = next.find((s) => s.position === evicted.pos);
    if (srcSlot) {
      if (evicted.which === "ce1") {
        srcSlot.ceId = null;
        srcSlot.ceMlb = undefined;
      } else {
        srcSlot.secondCeId = null;
        srcSlot.secondCeMlb = undefined;
      }
    }
  }

  const equippedMlbCount = otherOwnRefs.filter((r) => r.mlb).length;
  const resolvedMlb =
    movedMlb !== null
      ? movedMlb
      : getDefaultCeMlbForOwn(holding, equippedMlbCount);

  if (targetWhich === "ce1") {
    dst.ceId = ceId;
    dst.ceMlb = resolvedMlb;
  } else {
    dst.secondCeId = ceId;
    dst.secondCeMlb = resolvedMlb;
  }

  return next;
}

/**
 * Reconcile own-slot CEs after a support slot toggle (R04).
 * Priority order: existing occupied own slots > existing empty own slots > newly converted former-support slot.
 * Never lets an empty former-support slot evict a real own servant's CE, and resets MLB state on any
 * CE brought back from support so friend MLB never turns into fake own inventory.
 */
export function reconcileOwnSlotsAfterSupportChange(
  prevSlots: CustomTeamSlot[],
  nextSlots: CustomTeamSlot[],
  ceMap: Map<number, MasterEquip>,
  ceHoldingMap?: Map<number, CeHolding>
): CustomTeamSlot[] {
  const prevSupportPos = new Set(
    prevSlots.filter((s) => s.isSupport).map((s) => s.position)
  );
  const out = nextSlots.map((s) => ({ ...s }));

  // Build prioritized slot references: existing occupied own -> existing empty own -> converted former-support
  type Ref = {
    slotIdx: number;
    which: "ce1" | "ce2";
    ceId: number;
    wasSupport: boolean;
    priority: number;
  };
  const refs: Ref[] = [];
  out.forEach((s, idx) => {
    if (s.isSupport) return;
    const wasSup = prevSupportPos.has(s.position);
    const hasSvt = Boolean(normalizeServantId(s.svtId));
    const basePrio = wasSup ? (hasSvt ? 2 : 3) : hasSvt ? 0 : 1;
    if (s.ceId) {
      refs.push({
        slotIdx: idx,
        which: "ce1",
        ceId: s.ceId,
        wasSupport: wasSup,
        priority: basePrio,
      });
    }
    if (s.isGrand && s.secondCeId) {
      refs.push({
        slotIdx: idx,
        which: "ce2",
        ceId: s.secondCeId,
        wasSupport: wasSup,
        priority: basePrio,
      });
    }
  });

  refs.sort((a, b) => a.priority - b.priority || a.slotIdx - b.slotIdx);

  const usedCounts = new Map<number, number>();
  const usedMlbCounts = new Map<number, number>();

  for (const r of refs) {
    const ce = ceMap.get(r.ceId);
    const holding = ceHoldingMap?.get(r.ceId);
    const maxC = getMaxOwnCeCopies(ce, holding);
    const used = usedCounts.get(r.ceId) ?? 0;
    const slot = out[r.slotIdx];

    if (used >= maxC) {
      if (r.which === "ce1") {
        slot.ceId = null;
        slot.ceMlb = undefined;
      } else {
        slot.secondCeId = null;
        slot.secondCeMlb = undefined;
      }
      continue;
    }

    usedCounts.set(r.ceId, used + 1);
    const mlbUsed = usedMlbCounts.get(r.ceId) ?? 0;
    if (r.wasSupport) {
      // Former support CE must adopt actual own inventory MLB state instead of keeping friend MLB
      const ownMlb = getDefaultCeMlbForOwn(holding, mlbUsed);
      if (r.which === "ce1") slot.ceMlb = ownMlb;
      else slot.secondCeMlb = ownMlb;
      if (ownMlb) usedMlbCounts.set(r.ceId, mlbUsed + 1);
    } else {
      const curMlb =
        r.which === "ce1" ? slot.ceMlb !== false : slot.secondCeMlb !== false;
      if (curMlb) usedMlbCounts.set(r.ceId, mlbUsed + 1);
    }
  }

  return out;
}

/**
 * Fix duplicate own CEs and clamp simulated MLB flags back to real owned inventory (R03).
 */
export function normalizeTeamOwnCesToInventory(
  slots: CustomTeamSlot[],
  ceMap: Map<number, MasterEquip>,
  ceHoldingMap?: Map<number, CeHolding>
): CustomTeamSlot[] {
  const out = slots.map((s) => ({ ...s }));
  const refs: {
    slotIdx: number;
    which: "ce1" | "ce2";
    ceId: number;
    hasSvt: boolean;
  }[] = [];

  out.forEach((s, idx) => {
    if (s.isSupport) return;
    const hasSvt = Boolean(normalizeServantId(s.svtId));
    if (s.ceId) refs.push({ slotIdx: idx, which: "ce1", ceId: s.ceId, hasSvt });
    if (s.isGrand && s.secondCeId) {
      refs.push({ slotIdx: idx, which: "ce2", ceId: s.secondCeId, hasSvt });
    }
  });
  refs.sort((a, b) => Number(b.hasSvt) - Number(a.hasSvt) || a.slotIdx - b.slotIdx);

  const usedCounts = new Map<number, number>();
  const usedMlbCounts = new Map<number, number>();

  for (const r of refs) {
    const ce = ceMap.get(r.ceId);
    const holding = ceHoldingMap?.get(r.ceId);
    const maxC = getMaxOwnCeCopies(ce, holding);
    const used = usedCounts.get(r.ceId) ?? 0;
    const slot = out[r.slotIdx];

    if (used >= maxC) {
      if (r.which === "ce1") {
        slot.ceId = null;
        slot.ceMlb = undefined;
      } else {
        slot.secondCeId = null;
        slot.secondCeMlb = undefined;
      }
      continue;
    }

    usedCounts.set(r.ceId, used + 1);
    if (holding) {
      const ownedTotal = (holding.warehouseTotal ?? 0) + (holding.storageTotal ?? 0);
      if (ownedTotal > 0) {
        const ownedMlb = (holding.warehouseMlb ?? 0) + (holding.storageMlb ?? 0);
        const mlbUsed = usedMlbCounts.get(r.ceId) ?? 0;
        const curMlb =
          r.which === "ce1" ? slot.ceMlb !== false : slot.secondCeMlb !== false;
        if (curMlb && mlbUsed >= ownedMlb) {
          if (r.which === "ce1") slot.ceMlb = false;
          else slot.secondCeMlb = false;
        } else if (curMlb) {
          usedMlbCounts.set(r.ceId, mlbUsed + 1);
        }
      }
    }
  }
  return out;
}

/**
 * Maximum number of CEs in `ces` that a servant can simultaneously satisfy on ONE single real stage (R12).
 */
export function computeMaxSingleStageCeCount(
  servant: MasterServant,
  ces: MasterEquip[]
): number {
  if (ces.length === 0) return 0;
  const stages = getServantRealStages(servant);
  let maxCount = 0;
  for (const st of stages) {
    let cnt = 0;
    for (const ce of ces) {
      if (matchesTraitGroups(st.traitSet, ce.triggerTraitGroups)) {
        cnt++;
      }
    }
    if (cnt > maxCount) maxCount = cnt;
  }
  return maxCount;
}

export const NP_CARD_LABELS: Record<NpCardType, string> = {
  buster: "红卡",
  arts: "蓝卡",
  quick: "绿卡",
};

export const NP_TARGET_LABELS: Record<NpTargetType, string> = {
  single: "单体",
  aoe: "群体",
  support: "辅助",
};

export const ATTRIBUTE_CN_MAP: Record<string, string> = {
  sky: "天",
  earth: "地",
  human: "人",
  star: "星",
  beast: "兽",
};

export const GENDER_CN_MAP: Record<string, string> = {
  male: "男性",
  female: "女性",
  unknown: "不明",
};

/**
 * Evaluate whether a servant matches NP card + NP target type filters on at least one single real NP form.
 * Prevents cross-form false positives (e.g. Melusine Arts-ST + Buster-AOE must NOT match Buster-ST).
 */
export function matchesNpCardAndType(
  servant: MasterServant,
  selectedCards: NpCardType[],
  selectedTypes: NpTargetType[]
): boolean {
  if (selectedCards.length === 0 && selectedTypes.length === 0) return true;
  const forms = servant.npForms ?? [];
  if (forms.length === 0) return false;
  return forms.some(
    (f) =>
      (selectedCards.length === 0 || selectedCards.includes(f.card)) &&
      (selectedTypes.length === 0 || selectedTypes.includes(f.targetType))
  );
}

/**
 * Unified per-NP-form filter evaluating NP card, target type, and special attack constraints
 * on the SAME real NP form (preventing cross-form false positives like Mash Arts-Support + Threat-to-Humanity).
 */
export function matchesNpFilters(
  servant: MasterServant,
  opts: {
    selectedCards?: NpCardType[];
    selectedTypes?: NpTargetType[];
    specialAtkMode?: "all" | "has" | "none";
    selectedSpecialKeys?: string[];
    specialTargetMode?: "OR" | "AND";
    includeSkillSpecial?: boolean;
  }
): boolean {
  const selectedCards = opts.selectedCards ?? [];
  const selectedTypes = opts.selectedTypes ?? [];
  const specialAtkMode = opts.specialAtkMode ?? "all";
  const selectedSpecialKeys = opts.selectedSpecialKeys ?? [];
  const specialTargetMode = opts.specialTargetMode ?? "OR";
  const includeSkillSpecial = Boolean(opts.includeSkillSpecial);

  const forms = servant.npForms ?? [];
  const candidateForms = forms.filter(
    (f) =>
      (selectedCards.length === 0 || selectedCards.includes(f.card)) &&
      (selectedTypes.length === 0 || selectedTypes.includes(f.targetType))
  );

  if (
    (selectedCards.length > 0 || selectedTypes.length > 0) &&
    candidateForms.length === 0
  ) {
    return false;
  }

  const hasSpecialConstraint =
    specialAtkMode !== "all" || selectedSpecialKeys.length > 0;
  if (!hasSpecialConstraint) return true;

  const skillKeys = new Set<string>();
  if (includeSkillSpecial) {
    for (const sp of servant.skillSpecialTargets ?? []) {
      skillKeys.add(sp.key);
    }
  }

  const checkKeySet = (keys: Set<string>): boolean => {
    if (specialAtkMode === "has" && keys.size === 0) return false;
    if (specialAtkMode === "none" && keys.size > 0) return false;
    if (selectedSpecialKeys.length > 0) {
      const ok =
        specialTargetMode === "AND"
          ? selectedSpecialKeys.every((k) => keys.has(k))
          : selectedSpecialKeys.some((k) => keys.has(k));
      if (!ok) return false;
    }
    return true;
  };

  if (candidateForms.length === 0) {
    return checkKeySet(skillKeys);
  }

  return candidateForms.some((f) => {
    const keys = new Set<string>(skillKeys);
    for (const sp of f.specialTargets ?? []) {
      keys.add(sp.key);
    }
    return checkKeySet(keys);
  });
}

/**
 * In-game official 5x3 class filter order:
 * Row 1: Saber, Archer, Lancer, Rider, Caster
 * Row 2: Assassin, Berserker, Shielder, Ruler, Avenger
 * Row 3: MoonCancer, AlterEgo, Foreigner, Pretender, Beast
 * (Matches EX1 = Shielder/Ruler/Avenger/MoonCancer, EX2 = AlterEgo/Foreigner/Pretender/Beast)
 */
export const OFFICIAL_CLASS_ORDER = [
  "saber",
  "archer",
  "lancer",
  "rider",
  "caster",
  "assassin",
  "berserker",
  "shielder",
  "ruler",
  "avenger",
  "moonCancer",
  "alterEgo",
  "foreigner",
  "pretender",
  "beast",
] as const;

export const CLASS_CN_MAP: Record<string, string> = {
  saber: "剑",
  archer: "弓",
  lancer: "枪",
  rider: "骑",
  caster: "术",
  assassin: "杀",
  berserker: "狂",
  shielder: "盾",
  ruler: "尺",
  avenger: "仇",
  moonCancer: "月",
  alterEgo: "丑",
  foreigner: "降",
  pretender: "伪",
  beast: "兽",
};

/** Official Simplified Chinese full class names (Bilibili FGO CN). */
export const CLASS_CN_FULL_MAP: Record<string, string> = {
  saber: "剑士",
  archer: "弓兵",
  lancer: "枪兵",
  rider: "骑兵",
  caster: "魔术师",
  assassin: "暗匿者",
  berserker: "狂战士",
  shielder: "盾兵",
  ruler: "裁定者",
  avenger: "复仇者",
  moonCancer: "月之癌",
  alterEgo: "他人格",
  foreigner: "降临者",
  pretender: "伪装者",
  beast: "兽",
};

const CLASS_CN_FULL_LOWER: Record<string, string> = Object.fromEntries(
  Object.entries(CLASS_CN_FULL_MAP).map(([k, v]) => [k.toLowerCase(), v])
);

/** Official full Chinese class name for spacious UI areas & quest enemy tooltips. */
export function getClassFullLabel(className: string): string {
  const raw = (className || "").trim();
  if (!raw) return "未知职阶";
  if (CLASS_CN_FULL_MAP[raw]) return CLASS_CN_FULL_MAP[raw];

  const low = raw.toLowerCase();
  if (low === "unknown" || low === "all") return "未知职阶";
  if (
    low.includes("unbeast") ||
    low.includes("olga") ||
    low.includes("aquafragment")
  ) {
    return "反兽";
  }
  if (low.includes("beast")) return "兽";
  if (CLASS_CN_FULL_LOWER[low]) return CLASS_CN_FULL_LOWER[low];

  const stripped = low.replace(/^grand/, "");
  if (stripped && CLASS_CN_FULL_LOWER[stripped]) {
    return `冠位${CLASS_CN_FULL_LOWER[stripped]}`;
  }
  return raw;
}

/**
 * Resolve eligible servant filter class keys for a Grand Battle (冠位戴冠战) quest.
 * Returns null for non-Grand quests or Salomon/unrestricted quests.
 */
export function getGrandQuestClasses(quest: {
  category?: string;
  warId?: number;
  warName?: string;
  name?: string;
} | null | undefined): string[] | null {
  if (!quest || quest.category !== "grand") return null;
  switch (quest.warId) {
    case 8396:
      return ["saber"];
    case 8406:
      return ["archer"];
    case 8399:
      return ["lancer"];
    case 8404:
      return ["rider"];
    case 8407:
      return ["caster"];
    case 8405:
      return ["assassin"];
    case 8398:
      return ["berserker"];
    case 8402:
      return ["shielder", "ruler", "avenger", "moonCancer"];
    case 8403:
      return ["alterEgo", "foreigner", "pretender", "beast"];
    case 8401:
      return [
        "shielder",
        "ruler",
        "avenger",
        "moonCancer",
        "alterEgo",
        "foreigner",
        "pretender",
        "beast",
      ];
    default:
      break;
  }
  const text = `${quest.warName ?? ""} ${quest.name ?? ""}`;
  if (!text.includes("冠位")) return null;
  if (text.includes("额外职阶Ⅱ") || text.includes("额外职阶2")) {
    return ["alterEgo", "foreigner", "pretender", "beast"];
  }
  if (text.includes("额外职阶Ⅰ") || text.includes("额外职阶1")) {
    return ["shielder", "ruler", "avenger", "moonCancer"];
  }
  if (text.includes("额外职阶")) {
    return [
      "shielder",
      "ruler",
      "avenger",
      "moonCancer",
      "alterEgo",
      "foreigner",
      "pretender",
      "beast",
    ];
  }
  if (text.includes("剑士")) return ["saber"];
  if (text.includes("弓兵")) return ["archer"];
  if (text.includes("枪兵")) return ["lancer"];
  if (text.includes("骑兵")) return ["rider"];
  if (text.includes("魔术师")) return ["caster"];
  if (text.includes("暗匿者")) return ["assassin"];
  if (text.includes("狂战士")) return ["berserker"];
  return null;
}

export interface GrandTeamCleanResult {
  nextSlots: CustomTeamSlot[];
  removedServants: number;
  removedCes: number;
  changed: boolean;
}

/**
 * Automatically remove servants outside the Grand Battle eligible classes and
 * trait-restricted bond CEs that match <= 1 servant in the entire eligible class pool
 * (e.g. off-class +20% CEs across CN/JP, Chaldea's People in EX1 [0] or EX2 [1: Solomon]).
 */
export function cleanTeamSlotsForGrandClasses(
  slots: CustomTeamSlot[],
  grandClasses: string[],
  allServants: MasterServant[],
  ceMap: Map<number, MasterEquip>
): GrandTeamCleanResult {
  if (!grandClasses || grandClasses.length === 0) {
    return { nextSlots: slots, removedServants: 0, removedCes: 0, changed: false };
  }
  const classSet = new Set(grandClasses);
  const svtById = new Map<number, MasterServant>();
  const eligibleServants: MasterServant[] = [];
  for (const s of allServants) {
    svtById.set(s.id, s);
    if (classSet.has(getClassFilterKey(s.className))) {
      eligibleServants.push(s);
    }
  }

  const ceIneffectiveCache = new Map<number, boolean>();
  const isIneffectiveTraitCe = (ceId: number | null | undefined): boolean => {
    if (ceId == null) return false;
    const cached = ceIneffectiveCache.get(ceId);
    if (cached !== undefined) return cached;
    const ce = ceMap.get(ceId);
    if (!ce || !ce.isBondCe || !ce.triggerTraitGroups || ce.triggerTraitGroups.length === 0) {
      ceIneffectiveCache.set(ceId, false);
      return false;
    }
    let hits = 0;
    for (const svt of eligibleServants) {
      if (evaluateServantTraitMatch(svt, ce.triggerTraitGroups).matched) {
        hits += 1;
        if (hits >= 2) break;
      }
    }
    const ineffective = hits <= 1;
    ceIneffectiveCache.set(ceId, ineffective);
    return ineffective;
  };

  let removedServants = 0;
  let removedCes = 0;
  const nextSlots = slots.map((slot) => {
    let next = slot;
    let slotDirty = false;
    if (slot.svtId != null) {
      const svt = svtById.get(normalizeServantId(slot.svtId) ?? slot.svtId);
      if (svt && !classSet.has(getClassFilterKey(svt.className))) {
        next = {
          ...next,
          svtId: null,
          grandBondCeMode: "none",
        };
        removedServants += 1;
        slotDirty = true;
      }
    }
    if (isIneffectiveTraitCe(next.ceId)) {
      next = { ...next, ceId: null, ceMlb: undefined };
      removedCes += 1;
      slotDirty = true;
    }
    if (isIneffectiveTraitCe(next.secondCeId)) {
      next = { ...next, secondCeId: null, secondCeMlb: undefined };
      removedCes += 1;
      slotDirty = true;
    }
    return slotDirty ? next : slot;
  });

  return {
    nextSlots,
    removedServants,
    removedCes,
    changed: removedServants > 0 || removedCes > 0,
  };
}

/** Display badge label for any Atlas Academy className (handles Beast & UnBeast/OlgaMarie). */
export function getClassDisplayLabel(className: string): string {
  const low = (className || "").toLowerCase();
  if (low.includes("unbeast") || low.includes("olga")) return "反兽";
  if (low.includes("beast")) return "兽";
  return CLASS_CN_MAP[className] ?? className;
}

/** Normalized class bucket for class filter chips (merges Beast / UnBeast / Draco / Eresh into "beast"). */
export function getClassFilterKey(className: string): string {
  const low = (className || "").toLowerCase();
  if (low.includes("beast") || low.includes("olga")) return "beast";
  return className;
}

/**
 * Clean Atlas Academy CE detail placeholders like `[servantName 800100]` into real servant names.
 */
export function formatCeDetailText(
  detail: string | undefined | null,
  servantMap?: Map<number, EnrichedServant>
): string {
  if (!detail) return "";
  if (!detail.includes("[servantName")) return detail;
  return detail.replace(/\[servantName\s+(\d+)\]/g, (_, rawId: string) => {
    const id = Number(rawId);
    const svt = servantMap?.get(id);
    return svt?.master.name ?? `从者#${rawId}`;
  });
}

/** Format decimal ratio (e.g. 0.025 -> "2.5%", 0.2 -> "20%") without rounding away .5%. */
export function formatPercent(ratio: number): string {
  const pct = Number((ratio * 100).toFixed(2));
  return `${pct}%`;
}

export type CommemorativeFamily = "polar" | "foma" | "portrait";

export const COMMEMORATIVE_FAMILY_LABELS: Record<CommemorativeFamily, string> = {
  polar: "英灵极点（通用+2% 占位）",
  foma: "英灵逢魔（FSN+10% 占位）",
  portrait: "英灵肖像（固定+50 占位）",
};

export function getCommemorativeFamily(
  ce: Pick<MasterEquip, "name">
): CommemorativeFamily | null {
  if (ce.name.startsWith("英灵极点")) return "polar";
  if (ce.name.startsWith("英灵逢魔")) return "foma";
  if (ce.name.startsWith("英灵肖像")) return "portrait";
  return null;
}

/**
 * Collapse commemorative duplicate bond CEs (英灵极点 / 英灵逢魔 / 英灵肖像)
 * into a single placeholder entry for clean CE picker lists.
 * Picks cover in priority: user preferredId > first owned copy > first family entry.
 */
export function collapseCommemorativeCes(
  equips: MasterEquip[],
  options?: {
    preferredIds?: Partial<Record<CommemorativeFamily, number>>;
    holdingMap?: Map<number, CeHolding>;
  }
): MasterEquip[] {
  const familyGroups = new Map<CommemorativeFamily, MasterEquip[]>();
  for (const ce of equips) {
    const fam = getCommemorativeFamily(ce);
    if (!fam) continue;
    const arr = familyGroups.get(fam);
    if (arr) arr.push(ce);
    else familyGroups.set(fam, [ce]);
  }

  const pickRepresentative = (fam: CommemorativeFamily): MasterEquip => {
    const group = familyGroups.get(fam)!;
    const prefId = options?.preferredIds?.[fam];
    if (prefId) {
      const exact = group.find((c) => c.id === prefId);
      if (exact) return exact;
    }
    if (options?.holdingMap) {
      const owned = group.find((c) => {
        const h = options.holdingMap!.get(c.id);
        return h ? h.warehouseTotal + h.storageTotal + h.presentBox > 0 : false;
      });
      if (owned) return owned;
    }
    return group[0];
  };

  const seenFamily = new Set<CommemorativeFamily>();
  const out: MasterEquip[] = [];
  for (const ce of equips) {
    const family = getCommemorativeFamily(ce);
    if (family) {
      if (seenFamily.has(family)) continue;
      seenFamily.add(family);
      const chosen = pickRepresentative(family);
      out.push({
        ...chosen,
        name: COMMEMORATIVE_FAMILY_LABELS[family],
        // Ensure Heroic Spirit Portrait placeholder is always party-wide even if col=108 Darius had bondTarget="self"
        bondTarget: family === "portrait" ? "pt_all" : chosen.bondTarget,
      });
    } else {
      out.push(ce);
    }
  }
  return out;
}

export const BUFF_CATEGORY_LABELS: Record<string, string> = {
  atk_up: "加攻",
  buster_up: "红魔放",
  arts_up: "蓝魔放",
  quick_up: "绿魔放",
  np_dmg_up: "宝威",
  crit_up: "暴威",
  special_atk: "特攻",
  np_charge: "充能",
  def_down: "降防",
  card_res_down: "降耐性",
  star_gen: "产星",
  bond_aura: "羁绊光环",
};

export const CE_EFFECT_LABELS: Record<string, string> = {
  initial_np: "初始NP",
  initial_np_50: "50%以上NP",
  atk_up: "加攻",
  buster_up: "红魔放",
  arts_up: "蓝魔放",
  quick_up: "绿魔放",
  np_dmg_up: "宝威",
  crit_up: "暴威",
  np_gain_up: "NP获得量",
  special_atk: "特攻",
  star_gen: "每回合产星",
  invul_pierce: "无敌贯通",
  sure_hit: "必中",
  taunt: "嘲讽",
  guts: "毅力",
  defensive: "回避/无敌",
  bond_up: "牵绊加成",
  qp_up: "QP加成",
  exp_up: "经验加成",
};

export const BUFF_SOURCE_LABELS: Record<string, string> = {
  skill: "技能",
  np: "宝具",
  passive: "被动",
  bond_ce: "绊礼装",
};

export const BUFF_TARGET_LABELS: Record<string, string> = {
  self: "仅自身",
  pt_all: "己方全体",
  pt_one: "己方单体",
  pt_other: "除自身外",
  enemy_all: "敌方全体",
  enemy_one: "敌方单体",
};

export function sqRewardForNextRank(rarity: number, currentRank: number): number {
  const nextRank = currentRank + 1;
  if (nextRank >= 11 && nextRank <= 15) return 30;
  if (nextRank >= 6 && nextRank <= 9) {
    if (rarity >= 5) return 3;
    if (rarity === 4 || rarity === 0) return 2;
    if (rarity === 3) return 1;
  }
  return 0;
}

/** Shared near-harvest check used by both filter bar ("快收菜") and ServantCard badge. */
export function isNearHarvest(
  servant: EnrichedServant,
  perRunBond: number,
  plannedRuns: number
): boolean {
  return (
    servant.bondCategory === "active" &&
    servant.nextLevelSqReward > 0 &&
    perRunBond > 0 &&
    servant.needNextLv > 0 &&
    servant.needNextLv <= perRunBond * Math.max(3, Math.max(1, plannedRuns))
  );
}

export function enrichServants(
  masterServants: MasterServant[],
  account: ParsedAccount | null
): EnrichedServant[] {
  const ownedMap = new Map<
    number,
    { best: OwnedServant; copies: OwnedServant[]; hasNonStorage: boolean }
  >();
  const grandSet = new Set<number>(account?.grandSvtIds ?? []);

  const compareOwnedBetter = (a: OwnedServant, b: OwnedServant): boolean => {
    if (a.inStorage !== b.inStorage) return !a.inStorage;
    if (a.lv !== b.lv) return a.lv > b.lv;
    if (a.npLv !== b.npLv) return a.npLv > b.npLv;
    const skA = a.skillLv1 + a.skillLv2 + a.skillLv3;
    const skB = b.skillLv1 + b.skillLv2 + b.skillLv3;
    return skA > skB;
  };

  if (account) {
    for (const o of account.ownedServants) {
      const prev = ownedMap.get(o.svtId);
      if (!prev) {
        ownedMap.set(o.svtId, {
          best: o,
          copies: [o],
          hasNonStorage: !o.inStorage,
        });
      } else {
        const hasNonStorage = prev.hasNonStorage || !o.inStorage;
        const better = compareOwnedBetter(o, prev.best);
        prev.copies.push(o);
        ownedMap.set(o.svtId, {
          best: better ? o : prev.best,
          copies: prev.copies,
          hasNonStorage,
        });
      }
    }
    for (const entry of ownedMap.values()) {
      entry.copies.sort((a, b) =>
        compareOwnedBetter(a, b) ? -1 : compareOwnedBetter(b, a) ? 1 : 0
      );
    }
  }

  return masterServants.map((m) => {
    const ownedInfo = ownedMap.get(m.id);
    const owned = Boolean(ownedInfo);
    const inStorageOnly = Boolean(ownedInfo && !ownedInfo.hasNonStorage);
    const rec: BondRecord | undefined = account?.bondRecords[String(m.id)];

    const bondPoints = rec?.friendship ?? 0;
    const bondRank = rec?.friendshipRank ?? 0;
    const bondExceed = rec?.friendshipExceedCount ?? 0;
    const bondCap = Math.min(15, 10 + bondExceed);

    const growth = m.bondGrowth;
    const capThreshold =
      bondCap >= 1 && bondCap <= growth.length ? growth[bondCap - 1] : 0;
    const max15Threshold = growth.length >= 15 ? growth[14] : capThreshold;

    const needCurrentCap =
      capThreshold > bondPoints ? capThreshold - bondPoints : 0;
    const needMax15 =
      max15Threshold > bondPoints ? max15Threshold - bondPoints : 0;

    let needNextLv = 0;
    let rankProgress = 1;
    if (bondRank < 15 && bondRank < growth.length) {
      const nextThreshold = growth[bondRank];
      const prevThreshold = bondRank > 0 ? growth[bondRank - 1] : 0;
      needNextLv = nextThreshold > bondPoints ? nextThreshold - bondPoints : 0;
      const span = Math.max(1, nextThreshold - prevThreshold);
      rankProgress = Math.min(1, Math.max(0, (bondPoints - prevThreshold) / span));
    }

    let bondCategory: BondCategory = "active";
    if (bondRank >= 15 || (max15Threshold > 0 && bondPoints >= max15Threshold)) {
      bondCategory = "max15";
    } else if (
      bondRank >= bondCap ||
      (capThreshold > 0 && bondPoints >= capThreshold)
    ) {
      bondCategory = "capped";
    }

    return {
      master: m,
      owned,
      inStorageOnly,
      isInGameGrand: grandSet.has(m.id),
      bestOwned: ownedInfo?.best ?? null,
      ownedCopies: ownedInfo?.copies ?? [],
      presentBoxCount: account?.presentBoxServants?.[String(m.id)] ?? 0,
      coinCount: account?.servantCoins?.[String(m.id)] ?? 0,
      bondPoints,
      bondRank,
      bondExceed,
      bondCap,
      bondCategory,
      needNextLv,
      needCurrentCap,
      needMax15,
      rankProgress,
      nextLevelSqReward:
        bondRank < 15 ? sqRewardForNextRank(m.rarity, bondRank) : 0,
    };
  });
}

export function matchesTraitGroups(
  servantTraits: Set<string>,
  groups: string[][]
): boolean {
  if (!groups || groups.length === 0) return false;
  return groups.some(
    (group) => group.length > 0 && group.every((t) => servantTraits.has(t))
  );
}

/**
 * Normalized list of real ascension/costume stages for a servant.
 */
export function getServantRealStages(
  servant: MasterServant
): { label: string; traitSet: Set<string> }[] {
  const stages = servant.stageTraits;
  if (stages && stages.length > 0) {
    return stages.map((st) => ({
      label: st.label,
      traitSet: new Set(st.traits),
    }));
  }
  return [{ label: "", traitSet: new Set(servant.traits) }];
}

/**
 * Evaluate whether a servant matches trait groups on a single real form (ascension / costume),
 * preventing impossible cross-stage combinations and reporting if only specific forms qualify.
 */
export function evaluateServantTraitMatch(
  servant: MasterServant,
  groups: string[][]
): { matched: boolean; isConditionalStage: boolean; stageHint: string } {
  if (!groups || groups.length === 0) {
    return { matched: false, isConditionalStage: false, stageHint: "" };
  }
  const stages = getServantRealStages(servant);
  const matchedLabels: string[] = [];
  for (const st of stages) {
    if (matchesTraitGroups(st.traitSet, groups)) {
      matchedLabels.push(st.label);
    }
  }
  if (matchedLabels.length === 0) {
    return { matched: false, isConditionalStage: false, stageHint: "" };
  }
  if (matchedLabels.length === stages.length) {
    return { matched: true, isConditionalStage: false, stageHint: "" };
  }
  return {
    matched: true,
    isConditionalStage: true,
    stageHint: matchedLabels.filter(Boolean).join(" / "),
  };
}

/**
 * Evaluate ALL trait CE constraints (locked + optional min K) and custom include/exclude traits
 * simultaneously on each single real stage of a servant.
 * Prevents mutually exclusive forms (e.g. Miyu Stage 0-2 vs Stage 3) from stacking across stages.
 */
export function evaluateServantStageConstraints(
  servant: MasterServant,
  lockedCes: MasterEquip[],
  optionalCes: MasterEquip[],
  optionalCeMin: number,
  includeTraits: string[],
  traitMode: "AND" | "OR",
  excludeTraits: string[]
): {
  matched: boolean;
  selectedCeHitCount: number;
  matchedStageLabels: string[];
} {
  const stages = getServantRealStages(servant);
  const needK =
    optionalCes.length > 0 ? Math.min(optionalCeMin, optionalCes.length) : 0;
  let bestHitCount = -1;
  const matchedStageLabels: string[] = [];

  for (const st of stages) {
    let lockedOk = true;
    for (const ce of lockedCes) {
      if (!matchesTraitGroups(st.traitSet, ce.triggerTraitGroups)) {
        lockedOk = false;
        break;
      }
    }
    if (!lockedOk) continue;

    let optHits = 0;
    for (const ce of optionalCes) {
      if (matchesTraitGroups(st.traitSet, ce.triggerTraitGroups)) {
        optHits++;
      }
    }
    if (optHits < needK) continue;

    if (includeTraits.length > 0) {
      const incOk =
        traitMode === "AND"
          ? includeTraits.every((t) => st.traitSet.has(t))
          : includeTraits.some((t) => st.traitSet.has(t));
      if (!incOk) continue;
    }

    if (excludeTraits.length > 0) {
      if (excludeTraits.some((t) => st.traitSet.has(t))) continue;
    }

    const hits = lockedCes.length + optHits;
    if (hits > bestHitCount) bestHitCount = hits;
    if (st.label) matchedStageLabels.push(st.label);
  }

  return {
    matched: bestHitCount >= 0,
    selectedCeHitCount: Math.max(0, bestHitCount),
    matchedStageLabels,
  };
}

/**
 * Determine which candidate 20% trait bond CEs can coexist on AT LEAST ONE single real form
 * alongside ALL active locked/optional CE constraints and custom include/exclude traits (R14).
 * Prevents mutually exclusive ascension forms (e.g. Miyu 306000 Stage 0-2 vs Stage 3) from
 * inflating live filter counts for incompatible CEs.
 */
export function getCoexistingTraitCeIdsForServant(
  servant: MasterServant,
  candidateCes: MasterEquip[],
  lockedCes: MasterEquip[],
  optionalCes: MasterEquip[],
  optionalCeMin: number,
  includeTraits: string[],
  traitMode: "AND" | "OR",
  excludeTraits: string[]
): number[] {
  const compatibleIds: number[] = [];
  for (const ce of candidateCes) {
    const coEval = evaluateServantStageConstraints(
      servant,
      [...lockedCes, ce],
      optionalCes,
      optionalCeMin,
      includeTraits,
      traitMode,
      excludeTraits
    );
    if (coEval.matched) {
      compatibleIds.push(ce.id);
    }
  }
  return compatibleIds;
}

/** Extract normalized bond rules for a CE (falls back cleanly for pre-v10 cached CEs). */
export function getEquipBondRules(ce: MasterEquip): EquipBondRule[] {
  if (ce.bondRules && ce.bondRules.length > 0) {
    return ce.bondRules;
  }
  if (!ce.isBondCe) return [];
  return [
    {
      baseValue: ce.baseBonusValue ?? ce.bonusValue,
      mlbValue: ce.bonusValue,
      supportBaseValue: ce.baseSupportBonus ?? ce.supportBonus,
      supportMlbValue: ce.supportBonus,
      baseFlatBonus: ce.baseFlatBonus ?? ce.flatBonus,
      mlbFlatBonus: ce.flatBonus,
      target: ce.bondTarget || "pt_all",
      eventId: ce.bondEventId ?? null,
      isEventLimited: ce.isEventLimited,
      supportInvalid: Boolean(ce.bondSupportInvalid),
      equipperTraits: [],
      triggerTraitGroups: ce.triggerTraitGroups ?? [],
    },
  ];
}

/** Exact 1:1 in-game FGO bond points formula */
export function calcExactGameBondPoints(
  baseBond: number,
  frontBonus: number,
  innerMultiplier: number,
  flatBonus: number
): number {
  if (baseBond <= 0 && flatBonus <= 0) return 0;
  const step1 = Math.floor(baseBond * (1 + frontBonus) + 1e-9);
  return (
    Math.floor(step1 * innerMultiplier + 1e-9) + Math.floor(flatBonus + 1e-9)
  );
}

export interface QuestBondContext {
  questId?: number | null;
  questCategory?: string | null; // "free" | "grand" | "bleached" | "daily" | "event" | ""
  eventQuestScope?: "event_free" | "event_main_or_raid" | string;
}

export interface EvaluateTeamBondOptions {
  ceHoldingMap?: Map<number, CeHolding>;
  /** When true, CEs exceeding owned MLB stock are clamped to un-MLB values in calculation (R03). */
  strictInventoryMlb?: boolean;
  questContext?: QuestBondContext;
}

export interface SlotCeEvaluation {
  ceId: number | null;
  isMlb: boolean;
  isAssumedMlb: boolean;
  effectiveBonusText: string;
  inactiveReason?: string;
  duplicateIgnored?: boolean;
  simulatedMlb?: boolean;
}

export interface SlotBondEvaluation {
  position: number;
  svtId: number | null;
  isSupport: boolean;
  unknownServant?: boolean;
  frontBonus: number;
  universalBonus: number;
  supportCeBonus: number;
  traitCeBonus: number;
  maxBond15Bonus: number;
  activityBonus: number;
  auraBonus: number;
  personalBonus: number;
  eventAutoPersonalBonus: number;
  flatBonus: number;
  totalMultiplier: number;
  bondPoints: number;
  minStageBondPoints?: number;
  /** True when a capped 10~14 bond servant is temporarily simulating +1 Chaldea Dreamfire */
  simulatedDreamfire?: boolean;
  /** Exact bond points needed to reach bondCap+1 under simulated Dreamfire preview */
  simulatedNeedNextCap?: number;
  matchedTraitCeNames: string[];
  conditionalStageHints: string[];
  ceEvaluations: {
    ce1: SlotCeEvaluation | null;
    ce2: SlotCeEvaluation | null;
  };
}

export interface ActiveTeamTraitRule {
  ceName: string;
  groups: string[][];
  bonusValue: number;
  flatBonus: number;
}

export interface TeamPartyBondEnv {
  universalBonus: number;
  supportCeBonus: number;
  maxBond15Bonus: number;
  totalAuraBonus: number;
  partyFlatBonus: number;
  supportInFront: boolean;
  activeTraitRules: ActiveTeamTraitRule[];
  /** True when current team has any active CE, aura, 15-bond passive, or frontline support bonus */
  hasActiveTeamBonuses: boolean;
}

export interface CandidateBondEstimate {
  frontBond: number;
  backBond: number;
  matchedTraitCeNames: string[];
}

export interface TeamBondEvaluation {
  costUsed: number;
  totalBondPoints: number;
  avgOwnBondPoints: number;
  maxBond15Count: number;
  simulatedDreamfireCount: number;
  supportInFront: boolean;
  hasDuplicateCeConflict: boolean;
  hasSimulatedMlb: boolean;
  slots: SlotBondEvaluation[];
  partyEnv: TeamPartyBondEnv;
}

/**
 * Estimate exact per-run bond points (both front-row +20% and back-row) for any candidate servant
 * NOT currently in the team, based on the exact CEs & auras currently equipped in TeamDrawer.
 * Evaluates per-stage traits so mutually exclusive ascension forms never double-count.
 */
export function estimateCandidateServantBond(
  svt: MasterServant,
  partyEnv: TeamPartyBondEnv,
  baseBond: number,
  activityBonus: number,
  eventPersonalBonus = 0
): CandidateBondEstimate {
  const stages = getServantRealStages(svt);
  let bestTraitBonus = 0;
  let bestTraitFlat = 0;
  let bestMatchedNames: string[] = [];

  for (const st of stages) {
    let tb = 0;
    let tf = 0;
    const names: string[] = [];
    for (const r of partyEnv.activeTraitRules) {
      if (matchesTraitGroups(st.traitSet, r.groups)) {
        tb += r.bonusValue;
        tf += r.flatBonus;
        if (r.ceName && !names.includes(r.ceName)) {
          names.push(r.ceName);
        }
      }
    }
    if (
      tb > bestTraitBonus ||
      (tb === bestTraitBonus && tf > bestTraitFlat)
    ) {
      bestTraitBonus = tb;
      bestTraitFlat = tf;
      bestMatchedNames = names;
    }
  }

  const inner =
    1 +
    partyEnv.universalBonus +
    partyEnv.supportCeBonus +
    bestTraitBonus +
    partyEnv.maxBond15Bonus +
    activityBonus +
    partyEnv.totalAuraBonus +
    eventPersonalBonus;
  const flat = partyEnv.partyFlatBonus + bestTraitFlat;
  const supFront = partyEnv.supportInFront ? 0.04 : 0;

  return {
    frontBond: calcExactGameBondPoints(baseBond, 0.2 + supFront, inner, flat),
    backBond: calcExactGameBondPoints(baseBond, supFront, inner, flat),
    matchedTraitCeNames: bestMatchedNames,
  };
}

export function evaluateTeamBond(
  slots: CustomTeamSlot[],
  baseBond: number,
  activityBonus: number,
  servantMap: Map<number, EnrichedServant>,
  ceMap: Map<number, MasterEquip>,
  selectedEvent?: EventBondPreset | null,
  options?: EvaluateTeamBondOptions
): TeamBondEvaluation {
  const ceHoldingMap = options?.ceHoldingMap;
  const strictInventoryMlb = Boolean(options?.strictInventoryMlb);
  const questContext = options?.questContext;
  const isConfirmedNonEventQuest = Boolean(
    questContext?.questId &&
      questContext.questId > 0 &&
      questContext.questCategory &&
      questContext.questCategory !== "event"
  );

  let costUsed = 0;
  let maxBond15Count = 0;
  let supportInFront = false;
  let hasDuplicateCeConflict = false;
  let hasSimulatedMlb = false;

  interface ActiveTraitRule {
    ceName: string;
    groups: string[][];
    bonusValue: number;
    flatBonus: number;
  }

  let universalBonus = 0;
  let supportCeBonus = 0;
  let partyFlatBonus = 0;
  const activeTraitRules: ActiveTraitRule[] = [];
  const slotSelfCeBonus = new Map<number, number>();
  const slotSelfFlatBonus = new Map<number, number>();
  let totalAuraBonus = 0;

  // Step 1: Audit own-slot CE uniqueness & MLB inventory limits across ALL own slots (occupied slots first!) (R03)
  type OwnCeAudit = {
    duplicateIgnored: boolean;
    simulatedMlb: boolean;
    effectiveMlb: boolean;
  };
  const ownCeAuditMap = new Map<string, OwnCeAudit>();
  {
    const refs: {
      key: string;
      ceId: number;
      requestedMlb: boolean;
      hasSvt: boolean;
      pos: number;
    }[] = [];
    for (const s of slots) {
      if (s.isSupport) continue;
      const normId = normalizeServantId(s.svtId);
      const hasSvt = Boolean(normId && servantMap.has(normId));
      if (s.ceId) {
        refs.push({
          key: `${s.position}:ce1`,
          ceId: s.ceId,
          requestedMlb: s.ceMlb !== false,
          hasSvt,
          pos: s.position,
        });
      }
      if (s.isGrand && s.secondCeId) {
        refs.push({
          key: `${s.position}:ce2`,
          ceId: s.secondCeId,
          requestedMlb: s.secondCeMlb !== false,
          hasSvt,
          pos: s.position,
        });
      }
    }
    refs.sort((a, b) => Number(b.hasSvt) - Number(a.hasSvt) || a.pos - b.pos);

    const usedCopies = new Map<number, number>();
    const usedMlbCopies = new Map<number, number>();
    for (const r of refs) {
      const ce = ceMap.get(r.ceId);
      const holding = ceHoldingMap?.get(r.ceId);
      const maxC = getMaxOwnCeCopies(ce, holding);
      const used = usedCopies.get(r.ceId) ?? 0;

      if (used >= maxC) {
        hasDuplicateCeConflict = true;
        ownCeAuditMap.set(r.key, {
          duplicateIgnored: true,
          simulatedMlb: false,
          effectiveMlb: r.requestedMlb,
        });
        continue;
      }
      usedCopies.set(r.ceId, used + 1);

      let simulatedMlb = false;
      let effectiveMlb = r.requestedMlb;
      if (r.requestedMlb && holding) {
        const ownedTotal =
          (holding.warehouseTotal ?? 0) + (holding.storageTotal ?? 0);
        if (ownedTotal > 0) {
          const ownedMlb =
            (holding.warehouseMlb ?? 0) + (holding.storageMlb ?? 0);
          const mlbUsed = usedMlbCopies.get(r.ceId) ?? 0;
          if (mlbUsed >= ownedMlb) {
            simulatedMlb = true;
            if (strictInventoryMlb) {
              effectiveMlb = false;
            } else {
              hasSimulatedMlb = true;
            }
          } else {
            usedMlbCopies.set(r.ceId, mlbUsed + 1);
          }
        }
      }
      ownCeAuditMap.set(r.key, {
        duplicateIgnored: false,
        simulatedMlb: !strictInventoryMlb && simulatedMlb,
        effectiveMlb,
      });
    }
  }

  const checkRuleStatus = (
    rule: EquipBondRule,
    isSupportSlot: boolean,
    equipper: EnrichedServant | undefined
  ): { active: boolean; reason?: string } => {
    if (rule.isEventLimited) {
      if (!selectedEvent || !rule.eventId || rule.eventId !== selectedEvent.eventId) {
        return { active: false, reason: "活动限定·未计入" };
      }
      if (isSupportSlot && rule.supportInvalid) {
        return { active: false, reason: "助战无效" };
      }
      if (isConfirmedNonEventQuest) {
        return { active: false, reason: "非活动关卡·未计入" };
      }
      if (
        rule.questScope === "event_main_or_raid" &&
        questContext?.eventQuestScope !== "event_main_or_raid"
      ) {
        return { active: false, reason: "仅限主线/团体战" };
      }
    }
    if (rule.equipperTraits && rule.equipperTraits.length > 0) {
      if (!equipper) return { active: false, reason: "需指定从者装备" };
      const eqTraits = new Set(equipper.master.traits);
      if (!rule.equipperTraits.every((t) => eqTraits.has(t))) {
        return { active: false, reason: "装备者不符" };
      }
    }
    return { active: true };
  };

  const evaluateAndApplyCe = (
    ce: MasterEquip,
    rawMlb: boolean | null | undefined,
    isSupportSlot: boolean,
    slotPos: number,
    which: "ce1" | "ce2",
    equipper: EnrichedServant | undefined,
    canContribute: boolean
  ): SlotCeEvaluation => {
    const isAssumedMlb = rawMlb === null || rawMlb === undefined;
    const audit = !isSupportSlot
      ? ownCeAuditMap.get(`${slotPos}:${which}`)
      : undefined;
    const effectiveMlb = audit ? audit.effectiveMlb : rawMlb !== false;

    if (audit?.duplicateIgnored) {
      return {
        ceId: ce.id,
        isMlb: effectiveMlb,
        isAssumedMlb,
        effectiveBonusText: "",
        inactiveReason: "重复·超上限未计入",
        duplicateIgnored: true,
        simulatedMlb: false,
      };
    }

    const rules = getEquipBondRules(ce);
    const activeParts: string[] = [];
    const inactiveReasons: string[] = [];

    for (const rule of rules) {
      const st = checkRuleStatus(rule, isSupportSlot, equipper);
      if (!st.active) {
        if (st.reason && !inactiveReasons.includes(st.reason)) {
          inactiveReasons.push(st.reason);
        }
        continue;
      }

      const rate = effectiveMlb ? rule.mlbValue : rule.baseValue;
      const supRate = effectiveMlb ? rule.supportMlbValue : rule.supportBaseValue;
      const flat = effectiveMlb ? rule.mlbFlatBonus : rule.baseFlatBonus;
      const isPermPartyFlat = !rule.isEventLimited && flat > 0;
      const target = isPermPartyFlat ? "pt_all" : rule.target;

      if (target === "self") {
        if (isSupportSlot) {
          if (!inactiveReasons.includes("助战无效")) {
            inactiveReasons.push("助战无效");
          }
          continue;
        }
        if (canContribute) {
          if (rate > 0) {
            slotSelfCeBonus.set(slotPos, (slotSelfCeBonus.get(slotPos) ?? 0) + rate);
          }
          if (flat > 0) {
            slotSelfFlatBonus.set(
              slotPos,
              (slotSelfFlatBonus.get(slotPos) ?? 0) + flat
            );
          }
        }
        if (rate > 0) activeParts.push(`自身+${formatPercent(rate)}`);
        if (flat > 0) activeParts.push(`自身+${flat}`);
        continue;
      }

      // Party-wide rule
      if (isSupportSlot && supRate > 0) {
        if (canContribute) {
          supportCeBonus += supRate;
          partyFlatBonus += flat;
        }
        activeParts.push(`助战+${formatPercent(supRate)}`);
        if (flat > 0) activeParts.push(`+${flat}`);
        continue;
      }

      const groups = rule.triggerTraitGroups ?? [];
      if (groups.length > 0) {
        if (rate > 0 || flat > 0) {
          if (canContribute) {
            activeTraitRules.push({
              ceName: ce.name,
              groups,
              bonusValue: rate,
              flatBonus: flat,
            });
          }
          if (rate > 0) activeParts.push(`特性+${formatPercent(rate)}`);
          if (flat > 0) activeParts.push(`+${flat}`);
        }
      } else {
        if (canContribute) {
          universalBonus += rate;
          partyFlatBonus += flat;
        }
        if (rate > 0) {
          activeParts.push(
            rule.isEventLimited
              ? `当期+${formatPercent(rate)}`
              : `+${formatPercent(rate)}`
          );
        }
        if (flat > 0) activeParts.push(`+${flat}`);
      }
    }

    return {
      ceId: ce.id,
      isMlb: effectiveMlb,
      isAssumedMlb,
      effectiveBonusText: activeParts.join(" · "),
      inactiveReason:
        activeParts.length === 0 && rules.length > 0
          ? !canContribute && !isSupportSlot
            ? "空槽未计入"
            : inactiveReasons[0] ?? "未生效"
          : undefined,
      duplicateIgnored: false,
      simulatedMlb: Boolean(audit?.simulatedMlb),
    };
  };

  const eventPersonalMap = new Map<number, number>();
  const eventAuraMap = new Map<number, number>();
  if (selectedEvent && !isConfirmedNonEventQuest) {
    for (const b of selectedEvent.bonuses) {
      if (b.isPartyAura) {
        eventAuraMap.set(b.svtId, Math.max(eventAuraMap.get(b.svtId) ?? 0, b.bonus));
      } else {
        eventPersonalMap.set(b.svtId, Math.max(eventPersonalMap.get(b.svtId) ?? 0, b.bonus));
      }
    }
  }

  const slotCeEvalMap = new Map<
    number,
    { ce1: SlotCeEvaluation | null; ce2: SlotCeEvaluation | null }
  >();

  for (const s of slots) {
    const normSvtId = normalizeServantId(s.svtId);
    const svt = normSvtId ? servantMap.get(normSvtId) : undefined;
    const ce1 = s.ceId ? ceMap.get(s.ceId) : undefined;
    const ce2 = s.isGrand && s.secondCeId ? ceMap.get(s.secondCeId) : undefined;

    if (s.isSupport) {
      // Frontline support slot in FGO always brings a friend servant into battle (+4% front bonus)
      if (s.position < 3) {
        supportInFront = true;
      }
      const ev1 = ce1
        ? evaluateAndApplyCe(ce1, s.ceMlb, true, s.position, "ce1", svt, true)
        : null;
      const ev2 = ce2
        ? evaluateAndApplyCe(ce2, s.secondCeMlb, true, s.position, "ce2", svt, true)
        : null;
      slotCeEvalMap.set(s.position, { ce1: ev1, ce2: ev2 });
      if (normSvtId && eventAuraMap.has(normSvtId)) {
        totalAuraBonus += eventAuraMap.get(normSvtId)!;
      }
    } else {
      const canContribute = Boolean(svt);
      if (svt) {
        costUsed +=
          typeof s.costOverride === "number" && s.costOverride >= 0
            ? s.costOverride
            : svt.master.cost;
        if (svt.bondCategory === "max15") {
          maxBond15Count += 1;
        }
        totalAuraBonus += svt.master.bondAuraBonus;
        if (eventAuraMap.has(svt.master.id)) {
          totalAuraBonus += eventAuraMap.get(svt.master.id)!;
        }
        // Own Grand Servant rule: ONLY primary CE (ce1) consumes Cost;
        // Grand 2nd CE (ce2) and exclusive 10-bond CE both consume 0 Cost!
        if (ce1) {
          costUsed += ce1.cost;
        }
        totalAuraBonus += s.auraBonus || 0;
      }
      const ev1 = ce1
        ? evaluateAndApplyCe(
            ce1,
            s.ceMlb,
            false,
            s.position,
            "ce1",
            svt,
            canContribute
          )
        : null;
      const ev2 = ce2
        ? evaluateAndApplyCe(
            ce2,
            s.secondCeMlb,
            false,
            s.position,
            "ce2",
            svt,
            canContribute
          )
        : null;
      slotCeEvalMap.set(s.position, { ce1: ev1, ce2: ev2 });
    }
  }

  const maxBond15Bonus = maxBond15Count * 0.25;

  let totalBondPoints = 0;
  let activeOwnCount = 0;
  let simulatedDreamfireCount = 0;

  const slotEvals: SlotBondEvaluation[] = slots.map((s) => {
    const normSvtId = normalizeServantId(s.svtId);
    const svt = normSvtId ? servantMap.get(normSvtId) : undefined;
    const ceEvals = slotCeEvalMap.get(s.position) ?? { ce1: null, ce2: null };

    if (s.isSupport || !normSvtId || !svt) {
      return {
        position: s.position,
        svtId: normSvtId,
        isSupport: s.isSupport,
        unknownServant: !s.isSupport && Boolean(normSvtId) && !svt,
        frontBonus: 0,
        universalBonus: 0,
        supportCeBonus: 0,
        traitCeBonus: 0,
        maxBond15Bonus: 0,
        activityBonus: 0,
        auraBonus: 0,
        personalBonus: 0,
        eventAutoPersonalBonus: 0,
        flatBonus: 0,
        totalMultiplier: 0,
        bondPoints: 0,
        matchedTraitCeNames: [],
        conditionalStageHints: [],
        ceEvaluations: ceEvals,
      };
    }

    const frontBonus = (s.position < 3 ? 0.2 : 0) + (supportInFront ? 0.04 : 0);
    const eventAutoPersonalBonus =
      (eventPersonalMap.get(svt.master.id) ?? 0) +
      (slotSelfCeBonus.get(s.position) ?? 0);
    const personalBonus = (s.personalBonus || 0) + eventAutoPersonalBonus;
    const baseFlat = (slotSelfFlatBonus.get(s.position) ?? 0) + partyFlatBonus;
    const baseInner =
      1 +
      universalBonus +
      supportCeBonus +
      maxBond15Bonus +
      activityBonus +
      totalAuraBonus +
      personalBonus;

    const simulatedDreamfire =
      svt.bondCategory === "capped" &&
      svt.bondCap < 15 &&
      Boolean(s.simulateDreamfire);
    const isMaxed =
      svt.bondCategory === "max15" ||
      (svt.bondCategory === "capped" && !simulatedDreamfire);

    let simulatedNeedNextCap: number | undefined;
    if (simulatedDreamfire) {
      const nextCap = Math.min(15, svt.bondCap + 1);
      const growth = svt.master.bondGrowth;
      const nextThreshold =
        nextCap >= 1 && nextCap <= growth.length ? growth[nextCap - 1] : 0;
      simulatedNeedNextCap =
        nextThreshold > svt.bondPoints ? nextThreshold - svt.bondPoints : 0;
    }

    // Evaluate trait CEs strictly per single real stage so mutually exclusive forms NEVER stack!
    const stages = getServantRealStages(svt.master);
    const stageResults = stages.map((st) => {
      let stageTraitBonus = 0;
      let stageFlat = baseFlat;
      const matchedNames: string[] = [];
      for (const r of activeTraitRules) {
        if (matchesTraitGroups(st.traitSet, r.groups)) {
          stageTraitBonus += r.bonusValue;
          stageFlat += r.flatBonus;
          matchedNames.push(r.ceName);
        }
      }
      const inner = baseInner + stageTraitBonus;
      const pts = isMaxed
        ? 0
        : calcExactGameBondPoints(baseBond, frontBonus, inner, stageFlat);
      return {
        label: st.label,
        traitBonus: stageTraitBonus,
        flat: stageFlat,
        inner,
        pts,
        matchedNames,
      };
    });

    // Pick best achievable single stage (prefer highest bond points, then highest traitBonus)
    let best = stageResults[0];
    let minPts = stageResults[0].pts;
    for (const r of stageResults) {
      if (r.pts < minPts) minPts = r.pts;
      if (
        r.pts > best.pts ||
        (r.pts === best.pts && r.traitBonus > best.traitBonus)
      ) {
        best = r;
      }
    }

    const optimalStages = stageResults.filter(
      (r) => r.pts === best.pts && r.traitBonus === best.traitBonus
    );
    const optimalStageLabels = optimalStages
      .map((r) => r.label)
      .filter(Boolean);
    const conditionalStageHints =
      best.traitBonus > 0 &&
      optimalStages.length < stages.length &&
      optimalStageLabels.length > 0
        ? [optimalStageLabels.join(" / ")]
        : [];

    if (!isMaxed) {
      totalBondPoints += best.pts;
      activeOwnCount += 1;
      if (simulatedDreamfire) {
        simulatedDreamfireCount += 1;
      }
    }

    return {
      position: s.position,
      svtId: svt.master.id,
      isSupport: false,
      unknownServant: false,
      frontBonus,
      universalBonus,
      supportCeBonus,
      traitCeBonus: best.traitBonus,
      maxBond15Bonus,
      activityBonus,
      auraBonus: totalAuraBonus,
      personalBonus,
      eventAutoPersonalBonus,
      flatBonus: best.flat,
      totalMultiplier: isMaxed ? 0 : (1 + frontBonus) * best.inner,
      bondPoints: best.pts,
      minStageBondPoints: minPts < best.pts ? minPts : undefined,
      simulatedDreamfire: simulatedDreamfire || undefined,
      simulatedNeedNextCap,
      matchedTraitCeNames: best.matchedNames,
      conditionalStageHints,
      ceEvaluations: ceEvals,
    };
  });

  const hasActiveTeamBonuses =
    universalBonus > 0 ||
    supportCeBonus > 0 ||
    maxBond15Bonus > 0 ||
    totalAuraBonus > 0 ||
    partyFlatBonus > 0 ||
    activeTraitRules.length > 0 ||
    supportInFront;

  return {
    costUsed,
    totalBondPoints,
    avgOwnBondPoints:
      activeOwnCount > 0 ? Math.round(totalBondPoints / activeOwnCount) : 0,
    maxBond15Count,
    simulatedDreamfireCount,
    supportInFront,
    hasDuplicateCeConflict,
    hasSimulatedMlb,
    slots: slotEvals,
    partyEnv: {
      universalBonus,
      supportCeBonus,
      maxBond15Bonus,
      totalAuraBonus,
      partyFlatBonus,
      supportInFront,
      activeTraitRules,
      hasActiveTeamBonuses,
    },
  };
}

export interface BaseBondTier {
  bond: number;
  label: string;
}

/**
 * Canonical FGO quest base bond tiers (verified from CN/JP master quests & standard event presets),
 * ordered strictly ascending so the base-bond stepper jumps cleanly between real farming tiers.
 */
export const FGO_BASE_BOND_TIERS: readonly BaseBondTier[] = [
  { bond: 115, label: "Lv.10 / 日常初级" },
  { bond: 215, label: "Lv.20 / 冬木低 AP 本" },
  { bond: 265, label: "Lv.25 / 日常中级" },
  { bond: 315, label: "Lv.30 / 活动・剧情标准档" },
  { bond: 415, label: "Lv.40 / 日常高级" },
  { bond: 515, label: "Lv.50 / 活动・剧情标准档" },
  { bond: 615, label: "Lv.60 / 日常超级" },
  { bond: 715, label: "Lv.70 / 第一部后期・活动本" },
  { bond: 755, label: "常规 Free 本" },
  { bond: 815, label: "Lv.80 / 主流 Free・极级日常" },
  { bond: 855, label: "2.5~2.7 高级 Free 本" },
  { bond: 915, label: "Lv.90 / 活动 90 级・极级高档" },
  { bond: 1098, label: "活动 90+ 基准档" },
  { bond: 1318, label: "活动 90++ 基准档" },
  { bond: 1582, label: "高羁绊活动 90++ (1.2×)" },
  { bond: 1830, label: "白纸化地球常规 Free" },
  { bond: 2636, label: "白纸化 90★ 参考档" },
  { bond: 3164, label: "白纸化 90★★ / 冠位战 Ⅰ" },
  { bond: 3385, label: "冠位钻研战 Ⅱ" },
  { bond: 3622, label: "冠位钻研战 Ⅲ" },
  { bond: 3876, label: "冠位钻研战 Ⅳ" },
  { bond: 4147, label: "冠位钻研战 Ⅴ" },
  { bond: 4438, label: "冠位钻研战 Ⅵ" },
  { bond: 4748, label: "冠位钻研战 Ⅶ" },
  { bond: 5081, label: "终章 / 极高羁绊档" },
  { bond: 5436, label: "终章 / 顶配羁绊档" },
];

/**
 * Step a base bond value up (+1) or down (-1) along canonical FGO quest tiers.
 * Values above the highest preset tier fall back to +/-100 steps so custom high values still step smoothly.
 */
export function stepBaseBondTier(
  current: number,
  direction: 1 | -1
): { bond: number; label: string | null } {
  const val = Math.max(0, Math.floor(Number.isFinite(current) ? current : 0));
  const maxTier = FGO_BASE_BOND_TIERS[FGO_BASE_BOND_TIERS.length - 1];
  if (direction === 1) {
    const next = FGO_BASE_BOND_TIERS.find((t) => t.bond > val);
    if (next) return { bond: next.bond, label: next.label };
    return { bond: val + 100, label: null };
  } else {
    if (val > maxTier.bond) {
      return {
        bond: Math.max(maxTier.bond, val - 100),
        label: val - 100 <= maxTier.bond ? maxTier.label : null,
      };
    }
    for (let i = FGO_BASE_BOND_TIERS.length - 1; i >= 0; i--) {
      if (FGO_BASE_BOND_TIERS[i].bond < val) {
        return {
          bond: FGO_BASE_BOND_TIERS[i].bond,
          label: FGO_BASE_BOND_TIERS[i].label,
        };
      }
    }
    return { bond: 0, label: null };
  }
}
