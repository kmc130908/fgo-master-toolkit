import type {
  CeHolding,
  CustomTeamSlot,
  EnrichedServant,
  EventBondPreset,
  MasterEquip,
} from "../types";
import type {
  CommemorativeFamily,
  EvaluateTeamBondOptions,
  QuestBondContext,
  TeamBondEvaluation,
} from "./bondCalc.ts";
import {
  collapseCommemorativeCes,
  evaluateServantTraitMatch,
  evaluateTeamBond,
  getCommemorativeFamily,
  getEquipBondRules,
  isUniqueBondCe,
  normalizeServantId,
} from "./bondCalc.ts";

export interface BondOptimizeOptions {
  slots: CustomTeamSlot[];
  baseBond: number;
  activityBonus: number;
  servantMap: Map<number, EnrichedServant>;
  equips: MasterEquip[];
  ceHoldingMap?: Map<number, CeHolding> | null;
  selectedEvent?: EventBondPreset | null;
  questContext?: QuestBondContext | null;
  costMax: number;
  /** Allow swapping unlocked own servants between front (0..2) and back (3..5). Support slot is ALWAYS fixed. */
  allowReposition: boolean;
  /** Own slot positions (0..5) locked in-place when allowReposition is enabled. */
  lockedPositions?: number[];
  /** Preserve currently equipped non-bond combat CEs (e.g. Black Grail, Kaleidoscope) and their Cost. */
  keepNonBondCes: boolean;
  /** Restrict own CEs strictly to owned inventory & actual MLB/un-MLB states (when account holdings exist). */
  useOwnedOnly: boolean;
  /** Optimize by real single-run effective bond (capping near-cap overflow). Defaults to true. */
  avoidOverflow?: boolean;
  /** Preferred commemorative cover art IDs (from user's CE picker preference). */
  preferredCommemorativeIds?: Partial<Record<CommemorativeFamily, number>>;
}

export interface PositionMoveSummary {
  svtId: number;
  svtName: string;
  fromPos: number;
  toPos: number;
  direction: "to_front" | "to_back" | "same_row";
}

export interface OverflowRepositionNote {
  svtId: number;
  svtName: string;
  fromPos: number;
  toPos: number;
  remainingCap: number;
  frontPts: number;
  backPts: number;
  effectiveGainSaved: number;
  overflowReduced: number;
}

export interface SupportRecommendation {
  id: string;
  tierLabel: string;
  tierTone: "gold" | "cyan" | "safe" | "neutral";
  tierHint: string;
  supportCe1: MasterEquip | null;
  supportCe2: MasterEquip | null;
  /** Complete ready-to-apply 6-slot team (optimized own slots + this support CE recommendation). */
  slots: CustomTeamSlot[];
  evaluation: TeamBondEvaluation;
  totalOwnBondPoints: number;
  /** Real single-run own bond after capping each servant at remaining bond cap (excludes overflow waste). */
  effectiveOwnBondPoints: number;
  /** Single-run bond points wasted due to hitting current bond cap. */
  overflowBondPoints: number;
  diffFromBest: number;
  diffFromCurrent: number;
  effectiveDiffFromBest: number;
  effectiveDiffFromCurrent: number;
  supportGainPoints: number;
}

export interface BondOptimizeResult {
  currentEvaluation: TeamBondEvaluation;
  currentEffectiveBondPoints: number;
  currentOverflowBondPoints: number;
  /** Optimized own slots (support CE cleared to baseline before picking a support recommendation). */
  optimizedOwnSlots: CustomTeamSlot[];
  ownOnlyEvaluation: TeamBondEvaluation;
  supportMode: "none" | "normal" | "grand";
  supportPosition: number;
  recommendations: SupportRecommendation[];
  positionMoves: PositionMoveSummary[];
  /** Servants moved from front -> back specifically because front-line bond would overflow and reducing overflow yields higher effective team bond. */
  overflowRepositionNotes: OverflowRepositionNote[];
  /** True if servants + preserved combat CEs already exceed costMax even with zero added bond CEs. */
  baseOverCost: boolean;
  fixedCostUsed: number;
  costMax: number;
  activeOwnServantCount: number;
  earningOwnServantCount: number;
  openOwnCeSlotCount: number;
  elapsedMs: number;
}

interface OwnCeCandidate {
  key: string;
  ce: MasterEquip;
  isMlb: boolean;
  cost: number;
  /** Per-active-rule equipper trait groups (`[]` means unconditional rule). A slot is eligible if ANY group matches (R09). */
  activeRuleEquipperGroups: string[][];
  /** Non-empty equipper trait sets from active rules (used to prefer ideal equippers like Mash when present). */
  preferredEquipperTraitSets: string[][];
  /** True if ANY active rule targets "self" (wearer choice affects effective bond, R10). */
  hasSelfRule: boolean;
  /** True if ALL active rules target "self" (no party-wide bonus). */
  isSelfOnly: boolean;
  /** Fast heuristic score used purely for search ordering & pruning. */
  heuristicGain: number;
  /** True for universal staples (preferred on tie-breaks). */
  isStaple: boolean;
}

function isConfirmedNonEventQuest(questContext?: QuestBondContext | null): boolean {
  return Boolean(
    questContext?.questId &&
      questContext.questId > 0 &&
      questContext.questCategory &&
      questContext.questCategory !== "event"
  );
}

/**
 * Compute real single-run effective bond (capping each own servant at remaining bond cap)
 * and overflow waste. Always enabled by default so near-cap servants who would waste
 * frontline +20% bond are naturally swapped to backline when doing so increases real team gain.
 */
function computeEffectiveBondStats(
  slots: CustomTeamSlot[],
  ev: TeamBondEvaluation,
  servantMap: Map<number, EnrichedServant>
): { effectiveBondPoints: number; overflowBondPoints: number } {
  let effectiveBondPoints = 0;
  let overflowBondPoints = 0;
  for (const sr of ev.slots) {
    const slot = slots[sr.position];
    if (!slot || slot.isSupport || sr.bondPoints <= 0) continue;
    const sid = normalizeServantId(slot.svtId);
    const svt = sid ? servantMap.get(sid) : undefined;
    if (!svt) continue;
    const remCap = sr.simulatedDreamfire
      ? sr.simulatedNeedNextCap ?? 0
      : svt.needCurrentCap;
    const eff = Math.min(sr.bondPoints, remCap);
    const ovf = Math.max(0, sr.bondPoints - remCap);
    effectiveBondPoints += eff;
    overflowBondPoints += ovf;
  }
  return { effectiveBondPoints, overflowBondPoints };
}

function getSlotRemainingToCap(
  slot: CustomTeamSlot,
  svt: EnrichedServant
): number {
  if (Boolean(slot.simulateDreamfire) && svt.bondCategory === "capped") {
    return svt.needCurrentCap > 0 ? svt.needCurrentCap : 1_000_000;
  }
  return Math.max(0, svt.needCurrentCap);
}

/** Check whether a CE grants any active bond bonus in the current quest/event context (for an own slot). */
export function isBondRelevantCeInContext(
  ce: MasterEquip | undefined,
  selectedEvent?: EventBondPreset | null,
  questContext?: QuestBondContext | null
): boolean {
  if (!ce) return false;
  const rules = getEquipBondRules(ce);
  if (rules.length === 0) return false;
  const nonEvent = isConfirmedNonEventQuest(questContext);
  for (const r of rules) {
    if (r.isEventLimited) {
      if (!selectedEvent || !r.eventId || r.eventId !== selectedEvent.eventId) {
        continue;
      }
      if (nonEvent) continue;
      if (
        r.questScope === "event_main_or_raid" &&
        questContext?.eventQuestScope !== "event_main_or_raid"
      ) {
        continue;
      }
    }
    if (
      r.mlbValue > 0 ||
      r.baseValue > 0 ||
      r.mlbFlatBonus > 0 ||
      r.baseFlatBonus > 0 ||
      r.supportMlbValue > 0 ||
      r.supportBaseValue > 0
    ) {
      return true;
    }
  }
  return false;
}

function isOwnServantEarningBond(
  slot: CustomTeamSlot,
  svt: EnrichedServant | undefined
): boolean {
  if (!svt) return false;
  const isSimDreamfire =
    Boolean(slot.simulateDreamfire) && svt.bondCategory === "capped";
  return !(
    svt.bondCategory === "max15" ||
    (svt.bondCategory === "capped" && !isSimDreamfire)
  );
}

function getSlotServantCost(
  slot: CustomTeamSlot,
  svt: EnrichedServant | undefined
): number {
  if (!svt) return 0;
  return typeof slot.costOverride === "number" && slot.costOverride >= 0
    ? slot.costOverride
    : svt.master.cost;
}

/** Generate valid position layouts keeping support slot & locked own slots fixed. */
function generatePositionLayouts(
  baseSlots: CustomTeamSlot[],
  allowReposition: boolean,
  lockedPositions: Set<number>
): { slots: CustomTeamSlot[]; movedCount: number }[] {
  const normalized = baseSlots.map((s, idx) => ({ ...s, position: idx }));
  if (!allowReposition) {
    return [{ slots: normalized, movedCount: 0 }];
  }

  const freeFrontIdx: number[] = [];
  const freeBackIdx: number[] = [];
  const unlockedServantSlots: CustomTeamSlot[] = [];

  for (let i = 0; i < normalized.length; i++) {
    const s = normalized[i];
    if (s.isSupport || lockedPositions.has(i)) continue;
    if (i < 3) freeFrontIdx.push(i);
    else freeBackIdx.push(i);
    if (normalizeServantId(s.svtId)) {
      unlockedServantSlots.push(s);
    }
  }

  const needFront = Math.min(freeFrontIdx.length, unlockedServantSlots.length);
  if (
    needFront === 0 ||
    unlockedServantSlots.length <= freeFrontIdx.length ||
    freeBackIdx.length === 0
  ) {
    // Either all unlocked servants already fit in front, or there's no back slot to swap with.
    // Still make sure unlocked occupied servants fill front before empty slots if any front slot is empty.
    if (
      unlockedServantSlots.length > 0 &&
      unlockedServantSlots.length <= freeFrontIdx.length &&
      unlockedServantSlots.some((s) => s.position >= 3)
    ) {
      const arranged = buildArrangementForFrontSet(
        normalized,
        freeFrontIdx,
        freeBackIdx,
        unlockedServantSlots,
        new Set(unlockedServantSlots.map((s) => s.position))
      );
      return [arranged];
    }
    return [{ slots: normalized, movedCount: 0 }];
  }

  // Enumerate all C(m, needFront) subsets of unlocked occupied servants to occupy front slots (at most C(5,3)=10)
  const results: { slots: CustomTeamSlot[]; movedCount: number }[] = [];
  const chosen: number[] = [];

  const dfs = (start: number) => {
    if (chosen.length === needFront) {
      const frontOrigPosSet = new Set(
        chosen.map((idx) => unlockedServantSlots[idx].position)
      );
      results.push(
        buildArrangementForFrontSet(
          normalized,
          freeFrontIdx,
          freeBackIdx,
          unlockedServantSlots,
          frontOrigPosSet
        )
      );
      return;
    }
    const remainingNeeded = needFront - chosen.length;
    for (let i = start; i <= unlockedServantSlots.length - remainingNeeded; i++) {
      chosen.push(i);
      dfs(i + 1);
      chosen.pop();
    }
  };
  dfs(0);

  return results.length > 0 ? results : [{ slots: normalized, movedCount: 0 }];
}

function makeEmptyOwnSlot(position: number): CustomTeamSlot {
  return {
    position,
    svtId: null,
    ceId: null,
    ceMlb: undefined,
    secondCeId: null,
    secondCeMlb: undefined,
    isGrand: false,
    grandBondCeMode: "none",
    isSupport: false,
    personalBonus: 0,
    auraBonus: 0,
    costOverride: undefined,
    simulateDreamfire: undefined,
  };
}

function buildArrangementForFrontSet(
  normalized: CustomTeamSlot[],
  freeFrontIdx: number[],
  freeBackIdx: number[],
  unlockedServants: CustomTeamSlot[],
  frontOrigPosSet: Set<number>
): { slots: CustomTeamSlot[]; movedCount: number } {
  const out = normalized.map((s) => ({ ...s }));
  // Clear all unlocked free positions first
  for (const idx of freeFrontIdx) out[idx] = makeEmptyOwnSlot(idx);
  for (const idx of freeBackIdx) out[idx] = makeEmptyOwnSlot(idx);

  const goingFront = unlockedServants.filter((s) =>
    frontOrigPosSet.has(s.position)
  );
  const goingBack = unlockedServants.filter(
    (s) => !frontOrigPosSet.has(s.position)
  );

  // Place staying-in-front servants at their original front indices first to minimize visual churn
  const availFront = new Set(freeFrontIdx);
  const unplacedFront: CustomTeamSlot[] = [];
  for (const s of goingFront) {
    if (availFront.has(s.position)) {
      out[s.position] = { ...s, position: s.position };
      availFront.delete(s.position);
    } else {
      unplacedFront.push(s);
    }
  }
  const remFront = Array.from(availFront).sort((a, b) => a - b);
  unplacedFront.forEach((s, i) => {
    const pos = remFront[i];
    out[pos] = { ...s, position: pos };
  });

  // Same for back slots
  const availBack = new Set(freeBackIdx);
  const unplacedBack: CustomTeamSlot[] = [];
  for (const s of goingBack) {
    if (availBack.has(s.position)) {
      out[s.position] = { ...s, position: s.position };
      availBack.delete(s.position);
    } else {
      unplacedBack.push(s);
    }
  }
  const remBack = Array.from(availBack).sort((a, b) => a - b);
  unplacedBack.forEach((s, i) => {
    const pos = remBack[i];
    out[pos] = { ...s, position: pos };
  });

  let movedCount = 0;
  for (const s of unlockedServants) {
    const nowPos = out.findIndex(
      (x) => !x.isSupport && normalizeServantId(x.svtId) === normalizeServantId(s.svtId)
    );
    if (nowPos >= 0 && nowPos !== s.position) {
      movedCount++;
    }
  }

  return { slots: out, movedCount };
}

function buildOwnCandidatePool(
  equips: MasterEquip[],
  ownServants: { slot: CustomTeamSlot; svt: EnrichedServant; earning: boolean }[],
  openSlotCount: number,
  options: {
    baseBond: number;
    ceHoldingMap?: Map<number, CeHolding> | null;
    selectedEvent?: EventBondPreset | null;
    questContext?: QuestBondContext | null;
    allowReposition: boolean;
    useOwnedOnly: boolean;
    preservedCeIds: Set<number>;
    preferredCommemorativeIds?: Partial<Record<CommemorativeFamily, number>>;
  }
): OwnCeCandidate[] {
  if (openSlotCount <= 0 || ownServants.length === 0) return [];

  const nonEvent = isConfirmedNonEventQuest(options.questContext);
  const earningServants = ownServants.filter((x) => x.earning);
  const earningCount = earningServants.length;
  if (earningCount === 0) return [];

  // Collapse commemorative families first so e.g. 10 identical Heroic Spirit Portraits become 1 best representative
  const bondEquips = equips.filter((ce) =>
    isBondRelevantCeInContext(ce, options.selectedEvent, options.questContext)
  );
  const collapsed = collapseCommemorativeCes(bondEquips, {
    preferredIds: options.preferredCommemorativeIds,
    holdingMap: options.ceHoldingMap ?? undefined,
  });

  // For commemorative families in owned-only mode, check whether user owns ANY member of the family
  const ownedCommemorativeFamily = new Set<CommemorativeFamily>();
  if (options.ceHoldingMap) {
    for (const ce of bondEquips) {
      const fam = getCommemorativeFamily(ce);
      if (!fam) continue;
      const h = options.ceHoldingMap.get(ce.id);
      if (h && (h.warehouseTotal ?? 0) + (h.storageTotal ?? 0) > 0) {
        ownedCommemorativeFamily.add(fam);
      }
    }
  }

  const candidates: OwnCeCandidate[] = [];

  for (const ce of collapsed) {
    // Skip servant 10-bond exclusive CEs (they have dedicated Grand bond10 slot / aren't general bond CEs)
    if (ce.isServantBondCe) continue;
    // Skip unique bond CEs already preserved on a locked/non-optimizable own slot
    if (isUniqueBondCe(ce) && options.preservedCeIds.has(ce.id)) continue;

    const rules = getEquipBondRules(ce).filter((r) => {
      if (r.isEventLimited) {
        if (
          !options.selectedEvent ||
          !r.eventId ||
          r.eventId !== options.selectedEvent.eventId
        ) {
          return false;
        }
        if (nonEvent) return false;
        if (
          r.questScope === "event_main_or_raid" &&
          options.questContext?.eventQuestScope !== "event_main_or_raid"
        ) {
          return false;
        }
      }
      return true;
    });
    if (rules.length === 0) continue;

    // Determine available MLB/un-MLB copies on own slots
    const family = getCommemorativeFamily(ce);
    const copiesMlb: boolean[] = [];

    if (options.useOwnedOnly && options.ceHoldingMap) {
      if (family) {
        if (!ownedCommemorativeFamily.has(family)) continue;
        copiesMlb.push(true);
      } else {
        const h = options.ceHoldingMap.get(ce.id);
        const ownedMlb = (h?.warehouseMlb ?? 0) + (h?.storageMlb ?? 0);
        const ownedLoose = (h?.warehouseLoose ?? 0) + (h?.storageLoose ?? 0);
        const maxCopies = isUniqueBondCe(ce)
          ? 1
          : Math.min(ownedMlb + ownedLoose, openSlotCount);
        if (ownedMlb + ownedLoose <= 0) continue;
        for (let i = 0; i < Math.min(ownedMlb, maxCopies); i++) {
          copiesMlb.push(true);
        }
        // R08: compute remaining loose copy cap ONCE before pushing (do not shrink upper bound inside loop)
        const looseLimit = Math.min(
          ownedLoose,
          Math.max(0, maxCopies - copiesMlb.length)
        );
        for (let i = 0; i < looseLimit; i++) {
          copiesMlb.push(false);
        }
      }
    } else {
      const maxCopies = isUniqueBondCe(ce) ? 1 : Math.min(openSlotCount, 6);
      for (let i = 0; i < maxCopies; i++) {
        copiesMlb.push(true);
      }
    }

    if (copiesMlb.length === 0) continue;

    // R09: Evaluate equipper constraints PER RULE (matching `evaluateTeamBond`), so a CE with
    // a Mash-only party aura + an unconditional self bonus still remains usable without Mash.
    const activeRules = rules.filter((r) => {
      if (r.equipperTraits && r.equipperTraits.length > 0) {
        return ownServants.some(({ svt }) =>
          r.equipperTraits!.every((t) => svt.master.traits.includes(t))
        );
      }
      return true;
    });
    if (activeRules.length === 0) continue;

    const activeRuleEquipperGroups: string[][] = [];
    const preferredEquipperTraitSets: string[][] = [];
    const seenPrefKeys = new Set<string>();
    let hasPartyRule = false;
    let hasSelfRule = false;
    for (const r of activeRules) {
      const flat = r.mlbFlatBonus;
      const isPermPartyFlat = !r.isEventLimited && flat > 0;
      const target = isPermPartyFlat ? "pt_all" : r.target;
      if (target === "self") hasSelfRule = true;
      else hasPartyRule = true;
      const reqTraits = r.equipperTraits ? [...r.equipperTraits] : [];
      activeRuleEquipperGroups.push(reqTraits);
      if (reqTraits.length > 0) {
        const prefKey = [...reqTraits].sort().join("|");
        if (!seenPrefKeys.has(prefKey)) {
          seenPrefKeys.add(prefKey);
          preferredEquipperTraitSets.push(reqTraits);
        }
      }
    }

    // Estimate marginal bond value for each copy using ONLY activatable rules & skip zero-gain CEs
    copiesMlb.forEach((isMlb, copyIdx) => {
      let estGain = 0;
      for (const r of activeRules) {
        const rate = isMlb ? r.mlbValue : r.baseValue;
        const flat = isMlb ? r.mlbFlatBonus : r.baseFlatBonus;
        if (rate <= 0 && flat <= 0) continue;
        const isPermPartyFlat = !r.isEventLimited && flat > 0;
        const target = isPermPartyFlat ? "pt_all" : r.target;
        if (target === "self") {
          // Best single earning servant gain
          estGain += options.baseBond * 1.2 * rate + flat;
        } else if (r.triggerTraitGroups && r.triggerTraitGroups.length > 0) {
          let weightedHits = 0;
          let hitCount = 0;
          for (const { slot, svt } of earningServants) {
            if (evaluateServantTraitMatch(svt.master, r.triggerTraitGroups).matched) {
              hitCount++;
              const posWeight = options.allowReposition
                ? 1.2
                : slot.position < 3
                ? 1.2
                : 1.0;
              weightedHits += posWeight;
            }
          }
          estGain += weightedHits * options.baseBond * rate + hitCount * flat;
        } else {
          let totalWeight = 0;
          for (const { slot } of earningServants) {
            totalWeight += options.allowReposition
              ? 1.12
              : slot.position < 3
              ? 1.2
              : 1.0;
          }
          estGain += totalWeight * options.baseBond * rate + earningCount * flat;
        }
      }

      if (estGain <= 0.001) return;

      const isStaple =
        !ce.isEventLimited &&
        (!ce.triggerTraitGroups || ce.triggerTraitGroups.length === 0) &&
        (ce.bonusValue >= 0.05 || ce.flatBonus >= 50);

      candidates.push({
        key: `${ce.id}:${isMlb ? "mlb" : "base"}:${copyIdx}`,
        ce,
        isMlb,
        cost: ce.cost,
        activeRuleEquipperGroups,
        preferredEquipperTraitSets,
        hasSelfRule,
        isSelfOnly: hasSelfRule && !hasPartyRule,
        heuristicGain: estGain,
        isStaple,
      });
    });
  }

  // Sort by heuristic gain descending, then lower cost, then staple preference
  candidates.sort(
    (a, b) =>
      b.heuristicGain - a.heuristicGain ||
      a.cost - b.cost ||
      (b.isStaple ? 1 : 0) - (a.isStaple ? 1 : 0) ||
      a.ce.id - b.ce.id
  );

  // Lossless dominance pruning: among pure universal party % CEs (no traits, no flat, no equipper restriction, not self-targeting)
  // of the same cost, we never need more than `openSlotCount` copies total!
  const kept: OwnCeCandidate[] = [];
  const universalByCost = new Map<number, number>();
  for (const c of candidates) {
    const isPureUniversal =
      !c.hasSelfRule &&
      !c.isSelfOnly &&
      c.preferredEquipperTraitSets.length === 0 &&
      (c.ce.triggerTraitGroups?.length ?? 0) === 0 &&
      c.ce.flatBonus === 0 &&
      c.ce.baseFlatBonus === 0;
    if (isPureUniversal) {
      const cnt = universalByCost.get(c.cost) ?? 0;
      if (cnt >= openSlotCount) continue;
      universalByCost.set(c.cost, cnt + 1);
    }
    kept.push(c);
  }

  // Cap total search pool at 24 highest-value candidates so even 5~6 disjoint-trait teams stay complete & fast
  return kept.slice(0, 24);
}

interface OpenSlotDescriptor {
  slotPos: number;
  which: "ce1" | "ce2";
  isFreeCost: boolean;
  svt: EnrichedServant;
  earning: boolean;
  remainingCap: number;
}

/**
 * Generate valid placements of `chosen` into open own CE slots (R09 + R10):
 * - For wearer-sensitive CEs (self-bonus or equipper-trait-restricted rules), explores distinct eligible
 *   wearers prioritized by trait match, earning status, and remaining bond headroom so near-cap servants
 *   do not steal self-bonus CEs from servants with ample headroom (even without servant repositioning).
 * - For generic party CEs, assigns highest-cost CEs to remaining 0-Cost Grand `ce2` slots first.
 */
function generateCandidatePlacements(
  layoutSlots: CustomTeamSlot[],
  openSlots: OpenSlotDescriptor[],
  chosen: OwnCeCandidate[],
  fixedCost: number,
  costMax: number,
  avoidOverflow: boolean
): CustomTeamSlot[][] {
  if (chosen.length > openSlots.length) return [];

  const isSlotEligibleFor = (os: OpenSlotDescriptor, cand: OwnCeCandidate): boolean => {
    if (cand.isSelfOnly && !os.earning) return false;
    return cand.activeRuleEquipperGroups.some((grp) =>
      grp.every((t) => os.svt.master.traits.includes(t))
    );
  };

  const countPreferredMatches = (os: OpenSlotDescriptor, cand: OwnCeCandidate): number => {
    let hits = 0;
    for (const grp of cand.preferredEquipperTraitSets) {
      if (grp.every((t) => os.svt.master.traits.includes(t))) hits++;
    }
    return hits;
  };

  const wearerSensitive = chosen
    .filter((c) => c.hasSelfRule || c.preferredEquipperTraitSets.length > 0)
    .sort(
      (a, b) =>
        b.preferredEquipperTraitSets.length - a.preferredEquipperTraitSets.length ||
        b.cost - a.cost
    );
  const generic = chosen
    .filter((c) => !c.hasSelfRule && c.preferredEquipperTraitSets.length === 0)
    .sort((a, b) => b.cost - a.cost);

  const MAX_PLACEMENTS = 16;
  const results: CustomTeamSlot[][] = [];
  const assigned = new Map<OpenSlotDescriptor, OwnCeCandidate>();
  const usedSlots = new Set<OpenSlotDescriptor>();

  const finalizeWithGeneric = () => {
    const remainingSlots = openSlots
      .filter((os) => !usedSlots.has(os))
      .sort(
        (a, b) =>
          (b.isFreeCost ? 1 : 0) - (a.isFreeCost ? 1 : 0) ||
          a.slotPos - b.slotPos
      );
    if (generic.length > remainingSlots.length) return;

    let addedPaidCost = 0;
    for (const [os, cand] of assigned.entries()) {
      if (!os.isFreeCost) addedPaidCost += cand.cost;
    }
    for (let i = 0; i < generic.length; i++) {
      if (!remainingSlots[i].isFreeCost) {
        addedPaidCost += generic[i].cost;
      }
    }
    if (fixedCost + addedPaidCost > costMax && addedPaidCost > 0) {
      return;
    }

    const out = layoutSlots.map((s) => ({ ...s }));
    for (const [os, cand] of assigned.entries()) {
      const slot = out[os.slotPos];
      if (os.which === "ce1") {
        slot.ceId = cand.ce.id;
        slot.ceMlb = cand.isMlb;
      } else {
        slot.secondCeId = cand.ce.id;
        slot.secondCeMlb = cand.isMlb;
      }
    }
    for (let i = 0; i < generic.length; i++) {
      const os = remainingSlots[i];
      const cand = generic[i];
      const slot = out[os.slotPos];
      if (os.which === "ce1") {
        slot.ceId = cand.ce.id;
        slot.ceMlb = cand.isMlb;
      } else {
        slot.secondCeId = cand.ce.id;
        slot.secondCeMlb = cand.isMlb;
      }
    }
    results.push(out);
  };

  const assignSensitive = (idx: number) => {
    if (results.length >= MAX_PLACEMENTS) return;
    if (idx >= wearerSensitive.length) {
      finalizeWithGeneric();
      return;
    }
    const cand = wearerSensitive[idx];
    const eligible = openSlots
      .filter((os) => !usedSlots.has(os) && isSlotEligibleFor(os, cand))
      .sort((a, b) => {
        const prefDiff =
          countPreferredMatches(b, cand) - countPreferredMatches(a, cand);
        if (prefDiff !== 0) return prefDiff;
        const earnDiff = (b.earning ? 1 : 0) - (a.earning ? 1 : 0);
        if (earnDiff !== 0) return earnDiff;
        if (avoidOverflow && cand.hasSelfRule) {
          const capDiff = b.remainingCap - a.remainingCap;
          if (capDiff !== 0) return capDiff;
        }
        const freeDiff = (b.isFreeCost ? 1 : 0) - (a.isFreeCost ? 1 : 0);
        if (freeDiff !== 0) return freeDiff;
        const frontDiff = (b.slotPos < 3 ? 1 : 0) - (a.slotPos < 3 ? 1 : 0);
        if (frontDiff !== 0) return frontDiff;
        return a.slotPos - b.slotPos;
      });
    if (eligible.length === 0) return;

    // Deduplicate identical servant positions when both ce1 & ce2 are open on the same Grand servant
    // (the free ce2 slot is already sorted ahead of ce1 for that servant)
    const triedServantPos = new Set<number>();
    for (const os of eligible) {
      if (results.length >= MAX_PLACEMENTS) break;
      if (triedServantPos.has(os.slotPos)) continue;
      triedServantPos.add(os.slotPos);

      usedSlots.add(os);
      assigned.set(os, cand);
      assignSensitive(idx + 1);
      assigned.delete(os);
      usedSlots.delete(os);
    }
  };

  assignSensitive(0);
  return results;
}

/** Build the MLB support CE candidate pool (ignores support servant traits; respects event/quest validity). */
function buildSupportCandidatePool(
  equips: MasterEquip[],
  ownServants: { svt: EnrichedServant; earning: boolean }[],
  options: {
    baseBond: number;
    selectedEvent?: EventBondPreset | null;
    questContext?: QuestBondContext | null;
    preferredCommemorativeIds?: Partial<Record<CommemorativeFamily, number>>;
  }
): {
  pool: MasterEquip[];
  teatimeCe: MasterEquip | null;
  lunchtimeCe: MasterEquip | null;
} {
  const nonEvent = isConfirmedNonEventQuest(options.questContext);
  const earningServants = ownServants.filter((x) => x.earning);
  const earningCount = earningServants.length;

  const bondEquips = equips.filter((ce) =>
    isBondRelevantCeInContext(ce, options.selectedEvent, options.questContext)
  );
  const collapsed = collapseCommemorativeCes(bondEquips, {
    preferredIds: options.preferredCommemorativeIds,
  });

  let teatimeCe: MasterEquip | null = null;
  let lunchtimeCe: MasterEquip | null = null;

  const scored: { ce: MasterEquip; est: number }[] = [];

  for (const ce of collapsed) {
    if (ce.isServantBondCe) continue;
    const rules = getEquipBondRules(ce).filter((r) => {
      if (r.isEventLimited) {
        if (
          !options.selectedEvent ||
          !r.eventId ||
          r.eventId !== options.selectedEvent.eventId
        ) {
          return false;
        }
        if (r.supportInvalid) return false;
        if (nonEvent) return false;
        if (
          r.questScope === "event_main_or_raid" &&
          options.questContext?.eventQuestScope !== "event_main_or_raid"
        ) {
          return false;
        }
      }
      // Support slot ignores support servant's own traits and self-only CEs cannot help own servants
      if (r.equipperTraits && r.equipperTraits.length > 0) return false;
      const isPermPartyFlat = !r.isEventLimited && r.mlbFlatBonus > 0;
      const target = isPermPartyFlat ? "pt_all" : r.target;
      if (target === "self") return false;
      return true;
    });

    if (rules.length === 0) continue;

    // Identify universal friend-list staples (Teatime +15% & Lunchtime +10%)
    if (
      !ce.isEventLimited &&
      (!ce.triggerTraitGroups || ce.triggerTraitGroups.length === 0)
    ) {
      if (
        ce.supportBonus >= 0.149 &&
        (!teatimeCe || ce.supportBonus > teatimeCe.supportBonus)
      ) {
        teatimeCe = ce;
      }
      if (
        ce.bonusValue >= 0.099 &&
        ce.supportBonus < 0.149 &&
        (!lunchtimeCe || ce.bonusValue > lunchtimeCe.bonusValue)
      ) {
        lunchtimeCe = ce;
      }
    }

    let est = 0;
    for (const r of rules) {
      if (r.supportMlbValue > 0) {
        est += earningCount * (options.baseBond * 1.1 * r.supportMlbValue + r.mlbFlatBonus);
      } else if (r.triggerTraitGroups && r.triggerTraitGroups.length > 0) {
        let hits = 0;
        for (const { svt } of earningServants) {
          if (evaluateServantTraitMatch(svt.master, r.triggerTraitGroups).matched) {
            hits++;
          }
        }
        est += hits * (options.baseBond * 1.1 * r.mlbValue + r.mlbFlatBonus);
      } else {
        est += earningCount * (options.baseBond * 1.1 * r.mlbValue + r.mlbFlatBonus);
      }
    }

    if (est > 0.001) {
      scored.push({ ce, est });
    }
  }

  scored.sort((a, b) => b.est - a.est || a.ce.id - b.ce.id);

  // Deduplicate pure universal identical-effect support CEs while always keeping Teatime & Lunchtime
  const pool: MasterEquip[] = [];
  const seenIds = new Set<number>();
  const pushUnique = (ce: MasterEquip | null) => {
    if (ce && !seenIds.has(ce.id)) {
      seenIds.add(ce.id);
      pool.push(ce);
    }
  };
  pushUnique(teatimeCe);
  pushUnique(lunchtimeCe);
  for (const { ce } of scored) {
    if (pool.length >= 16) break;
    pushUnique(ce);
  }

  return { pool, teatimeCe, lunchtimeCe };
}

/**
 * Compute globally optimal own Bond CEs (respecting Cost, Grand 0-Cost 2nd slot, inventory, MLB,
 * Heroic Spirit Portrait +50, and optional unlocked servant repositioning) plus 2~3 practical
 * friend-list-calibrated support CE recommendations with exact bond deltas.
 */
export function optimizeTeamBondCes(
  options: BondOptimizeOptions
): BondOptimizeResult {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const avoidOverflow = options.avoidOverflow ?? true;
  const ceMap = new Map<number, MasterEquip>();
  for (const e of options.equips) ceMap.set(e.id, e);
  // Also ensure collapsed commemorative representative IDs resolve in ceMap (they share existing IDs)

  const evalOpts: EvaluateTeamBondOptions = {
    ceHoldingMap: options.ceHoldingMap ?? undefined,
    strictInventoryMlb: Boolean(options.useOwnedOnly && options.ceHoldingMap),
    questContext: options.questContext ?? undefined,
  };

  const currentEvaluation = evaluateTeamBond(
    options.slots,
    options.baseBond,
    options.activityBonus,
    options.servantMap,
    ceMap,
    options.selectedEvent,
    evalOpts
  );
  const currentEffStats = computeEffectiveBondStats(
    options.slots,
    currentEvaluation,
    options.servantMap
  );

  const supportPosition = options.slots.findIndex((s) => s.isSupport);
  const supportSlot = supportPosition >= 0 ? options.slots[supportPosition] : null;
  const supportMode: "none" | "normal" | "grand" = !supportSlot
    ? "none"
    : supportSlot.isGrand
    ? "grand"
    : "normal";

  // 1. Prepare base slots: clear optimizable own bond CEs (keeping preserved non-bond combat CEs if requested)
  // and clear support CEs temporarily while optimizing own slots
  const preservedCeIds = new Set<number>();
  const clearedBaseSlots = options.slots.map((s, idx) => {
    const next: CustomTeamSlot = { ...s, position: idx };
    if (s.isSupport) {
      next.ceId = null;
      next.ceMlb = undefined;
      next.secondCeId = null;
      next.secondCeMlb = undefined;
      return next;
    }

    const svtId = normalizeServantId(s.svtId);
    if (!svtId) {
      next.ceId = null;
      next.ceMlb = undefined;
      next.secondCeId = null;
      next.secondCeMlb = undefined;
      return next;
    }

    // Check ce1
    if (s.ceId) {
      const ce1 = ceMap.get(s.ceId);
      const isBond = isBondRelevantCeInContext(
        ce1,
        options.selectedEvent,
        options.questContext
      );
      if (options.keepNonBondCes && ce1 && !isBond) {
        preservedCeIds.add(ce1.id);
      } else {
        next.ceId = null;
        next.ceMlb = undefined;
      }
    }

    // Check Grand ce2
    if (s.isGrand && s.secondCeId) {
      const ce2 = ceMap.get(s.secondCeId);
      const isBond = isBondRelevantCeInContext(
        ce2,
        options.selectedEvent,
        options.questContext
      );
      if (options.keepNonBondCes && ce2 && !isBond) {
        preservedCeIds.add(ce2.id);
      } else {
        next.secondCeId = null;
        next.secondCeMlb = undefined;
      }
    } else if (!s.isGrand) {
      next.secondCeId = null;
      next.secondCeMlb = undefined;
    }

    return next;
  });

  // Compute active own servants & fixed base Cost (servants + preserved combat ce1)
  const ownServantsInfo: {
    slot: CustomTeamSlot;
    svt: EnrichedServant;
    earning: boolean;
  }[] = [];
  let fixedCostUsed = 0;
  let openOwnCeSlotCount = 0;

  for (const s of clearedBaseSlots) {
    if (s.isSupport) continue;
    const sid = normalizeServantId(s.svtId);
    const svt = sid ? options.servantMap.get(sid) : undefined;
    if (!svt) continue;
    ownServantsInfo.push({
      slot: s,
      svt,
      earning: isOwnServantEarningBond(s, svt),
    });
    fixedCostUsed += getSlotServantCost(s, svt);
    if (s.ceId) {
      fixedCostUsed += ceMap.get(s.ceId)?.cost ?? 0;
    } else {
      openOwnCeSlotCount++;
    }
    if (s.isGrand && !s.secondCeId) {
      openOwnCeSlotCount++;
    }
  }

  const activeOwnServantCount = ownServantsInfo.length;
  const earningOwnServantCount = ownServantsInfo.filter((x) => x.earning).length;
  const baseOverCost = fixedCostUsed > options.costMax;
  const lockedPosSet = new Set(options.lockedPositions ?? []);

  // 2. Build own candidate bond CE pool
  const ownCandidates = buildOwnCandidatePool(
    options.equips,
    ownServantsInfo,
    openOwnCeSlotCount,
    {
      baseBond: options.baseBond,
      ceHoldingMap: options.ceHoldingMap,
      selectedEvent: options.selectedEvent,
      questContext: options.questContext,
      allowReposition: options.allowReposition,
      useOwnedOnly: options.useOwnedOnly,
      preservedCeIds,
      preferredCommemorativeIds: options.preferredCommemorativeIds,
    }
  );

  // 3. Build support candidate pool (needed to find realistic baseline & stratified Top 2~3)
  const {
    pool: supportPool,
    teatimeCe,
    lunchtimeCe,
  } = buildSupportCandidatePool(options.equips, ownServantsInfo, {
    baseBond: options.baseBond,
    selectedEvent: options.selectedEvent,
    questContext: options.questContext,
    preferredCommemorativeIds: options.preferredCommemorativeIds,
  });

  // 4. Enumerate position layouts & run exact Branch-and-Bound over own CE subsets
  const layouts = generatePositionLayouts(
    clearedBaseSlots,
    options.allowReposition,
    lockedPosSet
  );

  // When `avoidOverflow` is enabled and a support slot exists, score Step 4 with the standard
  // practical support baseline (Teatime +15% for normal, Teatime + Lunchtime +25% for Grand)
  // so borderline servants who only overflow AFTER adding support CEs are also accurately swapped to backline!
  const baselineSupCe1 =
    avoidOverflow && supportMode !== "none" ? teatimeCe ?? supportPool[0] ?? null : null;
  const baselineSupCe2 =
    avoidOverflow && supportMode === "grand"
      ? lunchtimeCe && lunchtimeCe.id !== baselineSupCe1?.id
        ? lunchtimeCe
        : supportPool.find((c) => c.id !== baselineSupCe1?.id) ?? null
      : null;
  const useBaselineSupportForScoring = Boolean(
    avoidOverflow && supportPosition >= 0 && baselineSupCe1
  );
  const attachBaselineSupport = (candidateSlots: CustomTeamSlot[]): CustomTeamSlot[] => {
    if (!useBaselineSupportForScoring || supportPosition < 0) return candidateSlots;
    const next = candidateSlots.map((s) => ({ ...s }));
    next[supportPosition] = {
      ...next[supportPosition],
      ceId: baselineSupCe1 ? baselineSupCe1.id : null,
      ceMlb: baselineSupCe1 ? true : undefined,
      secondCeId: supportMode === "grand" && baselineSupCe2 ? baselineSupCe2.id : null,
      secondCeMlb: supportMode === "grand" && baselineSupCe2 ? true : undefined,
    };
    return next;
  };

  let bestOwnSlots: CustomTeamSlot[] = layouts[0].slots;
  let bestOwnEval: TeamBondEvaluation = evaluateTeamBond(
    bestOwnSlots,
    options.baseBond,
    options.activityBonus,
    options.servantMap,
    ceMap,
    options.selectedEvent,
    evalOpts
  );
  const initialScoreSlots = attachBaselineSupport(bestOwnSlots);
  const initialScoreEval = useBaselineSupportForScoring
    ? evaluateTeamBond(
        initialScoreSlots,
        options.baseBond,
        options.activityBonus,
        options.servantMap,
        ceMap,
        options.selectedEvent,
        evalOpts
      )
    : bestOwnEval;
  let bestOwnEff = computeEffectiveBondStats(
    initialScoreSlots,
    initialScoreEval,
    options.servantMap
  );
  let bestMovedCount = layouts[0].movedCount;
  let bestCeCount = 0;

  const remainingCostBudget = Math.max(0, options.costMax - fixedCostUsed);

  // Suffix optimistic upper bound for fast branch-and-bound pruning
  const n = ownCandidates.length;
  const pruneScale = useBaselineSupportForScoring ? 1.55 : 1.25;
  const maxRemainingGain = (startIdx: number, slotsLeft: number): number => {
    let sum = 0;
    const end = Math.min(n, startIdx + slotsLeft);
    for (let i = startIdx; i < end; i++) {
      // Over-estimate safely to guarantee we NEVER prune a true optimum due to front +20% / support / rounding
      sum += ownCandidates[i].heuristicGain * pruneScale + 20;
    }
    return sum;
  };

  for (const layout of layouts) {
    const openSlots: OpenSlotDescriptor[] = [];
    for (const s of layout.slots) {
      if (s.isSupport) continue;
      const sid = normalizeServantId(s.svtId);
      const svt = sid ? options.servantMap.get(sid) : undefined;
      if (!svt) continue;
      const earning = isOwnServantEarningBond(s, svt);
      const remainingCap = getSlotRemainingToCap(s, svt);
      if (!s.ceId) {
        openSlots.push({
          slotPos: s.position,
          which: "ce1",
          isFreeCost: false,
          svt,
          earning,
          remainingCap,
        });
      }
      if (s.isGrand && !s.secondCeId) {
        openSlots.push({
          slotPos: s.position,
          which: "ce2",
          isFreeCost: true,
          svt,
          earning,
          remainingCap,
        });
      }
    }

    const freeSlotCount = openSlots.filter((x) => x.isFreeCost).length;
    const maxSlots = openSlots.length;
    const baseScoreSlots = attachBaselineSupport(layout.slots);
    const baseEvalForLayout = evaluateTeamBond(
      baseScoreSlots,
      options.baseBond,
      options.activityBonus,
      options.servantMap,
      ceMap,
      options.selectedEvent,
      evalOpts
    );

    const considerCandidateSlots = (
      candidateSlots: CustomTeamSlot[],
      ceCount: number
    ) => {
      const ev = evaluateTeamBond(
        candidateSlots,
        options.baseBond,
        options.activityBonus,
        options.servantMap,
        ceMap,
        options.selectedEvent,
        evalOpts
      );
      const scoreSlots = attachBaselineSupport(candidateSlots);
      const scoreEv = useBaselineSupportForScoring
        ? evaluateTeamBond(
            scoreSlots,
            options.baseBond,
            options.activityBonus,
            options.servantMap,
            ceMap,
            options.selectedEvent,
            evalOpts
          )
        : ev;
      const eff = computeEffectiveBondStats(
        scoreSlots,
        scoreEv,
        options.servantMap
      );
      const primaryNew = avoidOverflow
        ? eff.effectiveBondPoints
        : ev.totalBondPoints;
      const primaryBest = avoidOverflow
        ? bestOwnEff.effectiveBondPoints
        : bestOwnEval.totalBondPoints;
      const better =
        primaryNew > primaryBest ||
        (primaryNew === primaryBest &&
          (ev.totalBondPoints > bestOwnEval.totalBondPoints ||
            (ev.totalBondPoints === bestOwnEval.totalBondPoints &&
              (layout.movedCount < bestMovedCount ||
                (layout.movedCount === bestMovedCount &&
                  (ev.costUsed < bestOwnEval.costUsed ||
                    (ev.costUsed === bestOwnEval.costUsed &&
                      ceCount < bestCeCount)))))));
      if (better) {
        bestOwnSlots = candidateSlots;
        bestOwnEval = ev;
        bestOwnEff = eff;
        bestMovedCount = layout.movedCount;
        bestCeCount = ceCount;
      }
    };

    // Always consider choosing 0 bond CEs on this layout
    considerCandidateSlots(layout.slots, 0);

    if (maxSlots === 0 || n === 0) continue;

    const chosen: OwnCeCandidate[] = [];
    let visitedNodes = 0;
    const MAX_NODES_PER_LAYOUT = 6000;
    // Compute minimum paid cost of `chosen` assuming the `freeSlotCount` highest-cost items go into 0-Cost Grand slots
    const minPaidCostOf = (list: OwnCeCandidate[]): number => {
      if (list.length <= freeSlotCount) return 0;
      const costs = list.map((x) => x.cost).sort((a, b) => b - a);
      let paid = 0;
      for (let i = freeSlotCount; i < costs.length; i++) {
        paid += costs[i];
      }
      return paid;
    };

    const dfs = (idx: number, accHeuristic: number) => {
      if (++visitedNodes > MAX_NODES_PER_LAYOUT) return;
      const slotsLeft = maxSlots - chosen.length;
      if (slotsLeft === 0 || idx >= n) {
        if (chosen.length > 0) {
          const placements = generateCandidatePlacements(
            layout.slots,
            openSlots,
            chosen,
            fixedCostUsed,
            options.costMax,
            avoidOverflow
          );
          for (const placed of placements) {
            considerCandidateSlots(placed, chosen.length);
          }
        }
        return;
      }

      // Upper-bound prune against global best
      const bestPruneTarget = avoidOverflow
        ? bestOwnEff.effectiveBondPoints
        : bestOwnEval.totalBondPoints;
      if (
        baseEvalForLayout.totalBondPoints +
          accHeuristic +
          maxRemainingGain(idx, slotsLeft) <
        bestPruneTarget - 5
      ) {
        return;
      }

      // Branch 1: take candidate[idx] (if Cost feasible)
      const cand = ownCandidates[idx];
      chosen.push(cand);
      const paidCost = minPaidCostOf(chosen);
      if (paidCost <= remainingCostBudget) {
        // Also evaluate partial subsets at every valid node (in case adding more CEs doesn't fit Cost)
        const placements = generateCandidatePlacements(
          layout.slots,
          openSlots,
          chosen,
          fixedCostUsed,
          options.costMax,
          avoidOverflow
        );
        for (const placed of placements) {
          considerCandidateSlots(placed, chosen.length);
        }
        dfs(idx + 1, accHeuristic + cand.heuristicGain * 1.25 + 15);
      }
      chosen.pop();

      // Branch 2: skip candidate[idx] (skip identical duplicate copies of same ceId+isMlb to avoid redundant work)
      let nextIdx = idx + 1;
      while (
        nextIdx < n &&
        ownCandidates[nextIdx].ce.id === cand.ce.id &&
        ownCandidates[nextIdx].isMlb === cand.isMlb
      ) {
        nextIdx++;
      }
      dfs(nextIdx, accHeuristic);
    };

    dfs(0, 0);
  }

  // 5. Compute human-readable position moves compared to original slots
  const positionMoves: PositionMoveSummary[] = [];
  for (let origPos = 0; origPos < options.slots.length; origPos++) {
    const orig = options.slots[origPos];
    if (orig.isSupport) continue;
    const sid = normalizeServantId(orig.svtId);
    if (!sid) continue;
    const newPos = bestOwnSlots.findIndex(
      (s) => !s.isSupport && normalizeServantId(s.svtId) === sid
    );
    if (newPos >= 0 && newPos !== origPos) {
      const svtName = options.servantMap.get(sid)?.master.name ?? `#${sid}`;
      const wasFront = origPos < 3;
      const nowFront = newPos < 3;
      positionMoves.push({
        svtId: sid,
        svtName,
        fromPos: origPos,
        toPos: newPos,
        direction:
          !wasFront && nowFront
            ? "to_front"
            : wasFront && !nowFront
            ? "to_back"
            : "same_row",
      });
    }
  }

  // 6. Generate 2~3 practical, friend-list-calibrated Support CE recommendations (ranked by real effective bond)
  const ownOnlyEvaluation = bestOwnEval;
  const ownOnlyPoints = ownOnlyEvaluation.totalBondPoints;
  const ownOnlyEff = computeEffectiveBondStats(
    bestOwnSlots,
    ownOnlyEvaluation,
    options.servantMap
  );
  const recommendations: SupportRecommendation[] = [];

  const evalWithSupport = (
    ce1: MasterEquip | null,
    ce2: MasterEquip | null
  ): {
    slots: CustomTeamSlot[];
    ev: TeamBondEvaluation;
    effPts: number;
    ovfPts: number;
  } => {
    const next = bestOwnSlots.map((s) => ({ ...s }));
    if (supportPosition >= 0) {
      next[supportPosition] = {
        ...next[supportPosition],
        ceId: ce1 ? ce1.id : null,
        ceMlb: ce1 ? true : undefined,
        secondCeId: supportMode === "grand" && ce2 ? ce2.id : null,
        secondCeMlb: supportMode === "grand" && ce2 ? true : undefined,
      };
    }
    const ev = evaluateTeamBond(
      next,
      options.baseBond,
      options.activityBonus,
      options.servantMap,
      ceMap,
      options.selectedEvent,
      evalOpts
    );
    const eff = computeEffectiveBondStats(next, ev, options.servantMap);
    return {
      slots: next,
      ev,
      effPts: eff.effectiveBondPoints,
      ovfPts: eff.overflowBondPoints,
    };
  };

  if (supportMode === "none" || supportPool.length === 0) {
    recommendations.push({
      id: "own-only",
      tierLabel: "自出最优",
      tierTone: "gold",
      tierHint:
        supportMode === "none"
          ? "当前编队未设置助战位"
          : "当前无可用助战羁绊礼装",
      supportCe1: null,
      supportCe2: null,
      slots: bestOwnSlots,
      evaluation: ownOnlyEvaluation,
      totalOwnBondPoints: ownOnlyPoints,
      effectiveOwnBondPoints: ownOnlyEff.effectiveBondPoints,
      overflowBondPoints: ownOnlyEff.overflowBondPoints,
      diffFromBest: 0,
      diffFromCurrent: ownOnlyPoints - currentEvaluation.totalBondPoints,
      effectiveDiffFromBest: 0,
      effectiveDiffFromCurrent:
        ownOnlyEff.effectiveBondPoints - currentEffStats.effectiveBondPoints,
      supportGainPoints: 0,
    });
  } else if (supportMode === "normal") {
    const singleResults = supportPool
      .map((ce) => {
        const { slots, ev, effPts, ovfPts } = evalWithSupport(ce, null);
        return { ce, slots, ev, pts: ev.totalBondPoints, effPts, ovfPts };
      })
      .sort(
        (a, b) =>
          (avoidOverflow ? b.effPts - a.effPts : 0) ||
          b.pts - a.pts ||
          (b.ce.id === teatimeCe?.id ? 1 : 0) - (a.ce.id === teatimeCe?.id ? 1 : 0) ||
          (b.ce.id === lunchtimeCe?.id ? 1 : 0) - (a.ce.id === lunchtimeCe?.id ? 1 : 0) ||
          a.ce.id - b.ce.id
      );

    const bestPts = singleResults[0].pts;
    const bestEffPts = singleResults[0].effPts;
    const pickedIds = new Set<number>();

    const pushRec = (
      item: (typeof singleResults)[number],
      tierLabel: string,
      tierTone: SupportRecommendation["tierTone"],
      tierHint: string
    ) => {
      if (pickedIds.has(item.ce.id)) return;
      pickedIds.add(item.ce.id);
      recommendations.push({
        id: `sup-1-${item.ce.id}`,
        tierLabel,
        tierTone,
        tierHint,
        supportCe1: item.ce,
        supportCe2: null,
        slots: item.slots,
        evaluation: item.ev,
        totalOwnBondPoints: item.pts,
        effectiveOwnBondPoints: item.effPts,
        overflowBondPoints: item.ovfPts,
        diffFromBest: item.pts - bestPts,
        diffFromCurrent: item.pts - currentEvaluation.totalBondPoints,
        effectiveDiffFromBest: item.effPts - bestEffPts,
        effectiveDiffFromCurrent:
          item.effPts - currentEffStats.effectiveBondPoints,
        supportGainPoints: item.effPts - ownOnlyEff.effectiveBondPoints,
      });
    };

    // Tier 1: Theoretical Best
    const top1 = singleResults[0];
    const top1IsTeatime = Boolean(teatimeCe && top1.ce.id === teatimeCe.id);
    const top1IsPortrait = getCommemorativeFamily(top1.ce) === "portrait";
    pushRec(
      top1,
      top1IsTeatime ? "理论最优 · 最易刷" : "理论最优",
      "gold",
      top1IsTeatime
        ? "满破下午茶即当前最优，好友列表最常见"
        : top1IsPortrait
        ? "低基础羁绊本数学最高，但好友列表极少挂肖像"
        : "对当前自出阵容收益最高的单张助战礼装"
    );

    // Tier 2: Friend-list staple Teatime (+15%) if not already #1
    if (teatimeCe && !pickedIds.has(teatimeCe.id)) {
      const tt = singleResults.find((x) => x.ce.id === teatimeCe.id);
      if (tt) {
        pushRec(
          tt,
          "推荐 · 最易刷",
          "safe",
          "好友助战最常见，无需反复刷新即可稳定吃到 +15%"
        );
      }
    }

    // Tier 3: Practical runner-up (prefer next highest non-portrait trait CE or Lunchtime +10%)
    for (const cand of singleResults) {
      if (recommendations.length >= 3) break;
      if (pickedIds.has(cand.ce.id)) continue;
      const isLunch = Boolean(lunchtimeCe && cand.ce.id === lunchtimeCe.id);
      const isPortrait = getCommemorativeFamily(cand.ce) === "portrait";
      if (isPortrait && singleResults.some((x) => !pickedIds.has(x.ce.id) && getCommemorativeFamily(x.ce) !== "portrait")) {
        continue;
      }
      pushRec(
        cand,
        isLunch ? "保底 · 易刷" : "次选替代",
        isLunch ? "cyan" : "neutral",
        isLunch
          ? "通用全队 +10%，刷不到下午茶/对应特性时的稳妥备选"
          : "若刷不到首选礼装，可用此高命中礼装替代"
      );
    }
  } else {
    // Grand Support (2 CE slots, 0 Cost!)
    interface PairResult {
      ce1: MasterEquip;
      ce2: MasterEquip | null;
      pairKey: string;
      slots: CustomTeamSlot[];
      ev: TeamBondEvaluation;
      pts: number;
      effPts: number;
      ovfPts: number;
      hasTeatime: boolean;
      hasLunchtime: boolean;
      hasPortrait: boolean;
    }

    const pairResults: PairResult[] = [];
    if (supportPool.length === 1) {
      const ce1 = supportPool[0];
      const { slots, ev, effPts, ovfPts } = evalWithSupport(ce1, null);
      pairResults.push({
        ce1,
        ce2: null,
        pairKey: `${ce1.id}`,
        slots,
        ev,
        pts: ev.totalBondPoints,
        effPts,
        ovfPts,
        hasTeatime: ce1.id === teatimeCe?.id,
        hasLunchtime: ce1.id === lunchtimeCe?.id,
        hasPortrait: getCommemorativeFamily(ce1) === "portrait",
      });
    } else {
      for (let i = 0; i < supportPool.length; i++) {
        for (let j = i + 1; j < supportPool.length; j++) {
          const a = supportPool[i];
          const b = supportPool[j];
          // Put Teatime first for clean visual consistency if present
          const ce1 = b.id === teatimeCe?.id ? b : a;
          const ce2 = b.id === teatimeCe?.id ? a : b;
          const { slots, ev, effPts, ovfPts } = evalWithSupport(ce1, ce2);
          const idLo = Math.min(a.id, b.id);
          const idHi = Math.max(a.id, b.id);
          pairResults.push({
            ce1,
            ce2,
            pairKey: `${idLo}+${idHi}`,
            slots,
            ev,
            pts: ev.totalBondPoints,
            effPts,
            ovfPts,
            hasTeatime: a.id === teatimeCe?.id || b.id === teatimeCe?.id,
            hasLunchtime: a.id === lunchtimeCe?.id || b.id === lunchtimeCe?.id,
            hasPortrait:
              getCommemorativeFamily(a) === "portrait" ||
              getCommemorativeFamily(b) === "portrait",
          });
        }
      }
    }

    pairResults.sort(
      (a, b) =>
        (avoidOverflow ? b.effPts - a.effPts : 0) ||
        b.pts - a.pts ||
        (b.hasTeatime ? 1 : 0) - (a.hasTeatime ? 1 : 0) ||
        (b.hasLunchtime ? 1 : 0) - (a.hasLunchtime ? 1 : 0) ||
        (a.hasPortrait ? 1 : 0) - (b.hasPortrait ? 1 : 0)
    );

    const bestPts = pairResults[0].pts;
    const bestEffPts = pairResults[0].effPts;
    const pickedKeys = new Set<string>();

    const pushPair = (
      item: PairResult,
      tierLabel: string,
      tierTone: SupportRecommendation["tierTone"],
      tierHint: string
    ) => {
      if (pickedKeys.has(item.pairKey)) return;
      pickedKeys.add(item.pairKey);
      recommendations.push({
        id: `sup-2-${item.pairKey}`,
        tierLabel,
        tierTone,
        tierHint,
        supportCe1: item.ce1,
        supportCe2: item.ce2,
        slots: item.slots,
        evaluation: item.ev,
        totalOwnBondPoints: item.pts,
        effectiveOwnBondPoints: item.effPts,
        overflowBondPoints: item.ovfPts,
        diffFromBest: item.pts - bestPts,
        diffFromCurrent: item.pts - currentEvaluation.totalBondPoints,
        effectiveDiffFromBest: item.effPts - bestEffPts,
        effectiveDiffFromCurrent:
          item.effPts - currentEffStats.effectiveBondPoints,
        supportGainPoints: item.effPts - ownOnlyEff.effectiveBondPoints,
      });
    };

    // Tier 1: Theoretical Best Grand Pair
    const top1 = pairResults[0];
    const top1IsTtLunch = top1.hasTeatime && top1.hasLunchtime;
    pushPair(
      top1,
      top1IsTtLunch
        ? "理论最优 · 最易刷"
        : top1.hasTeatime && !top1.hasPortrait
        ? "理论最优 · 较好刷"
        : "理论最优",
      "gold",
      top1IsTtLunch
        ? "下午茶 + 午餐即当前最优，好友冠位最易刷到"
        : top1.hasPortrait
        ? "数学收益最高，但好友冠位极少携带英灵肖像"
        : top1.hasTeatime
        ? "下午茶 + 高命中特性礼装，兼具收益与刷出率"
        : "双高命中礼装叠加，理论羁绊最高但刷新门槛较高"
    );

    // Tier 2: Best practical pair containing Teatime (+15%) and NO Heroic Spirit Portrait
    const bestTeatimePair = pairResults.find(
      (p) => p.hasTeatime && !p.hasPortrait && !pickedKeys.has(p.pairKey)
    );
    if (bestTeatimePair) {
      const isTtLunch = bestTeatimePair.hasTeatime && bestTeatimePair.hasLunchtime;
      pushPair(
        bestTeatimePair,
        isTtLunch ? "保底 · 最易刷" : "推荐 · 较好刷",
        isTtLunch ? "safe" : "cyan",
        isTtLunch
          ? "下午茶 + 午餐通用双绊组合，好友冠位列表最容易刷到"
          : "带满破下午茶 + 单张高命中特性礼装，比双特性好刷得多"
      );
    }

    // Tier 3: Universal staple Teatime + Lunchtime (the genuinely easiest Grand double-bond combo!)
    const ttLunchPair = pairResults.find(
      (p) => p.hasTeatime && p.hasLunchtime && !pickedKeys.has(p.pairKey)
    );
    if (ttLunchPair && recommendations.length < 3) {
      pushPair(
        ttLunchPair,
        "保底 · 最易刷",
        "safe",
        "下午茶 (+15%) + 午餐 (+10%) 通用万金油，好友冠位最容易稳定刷到"
      );
    }

    // If still < 3 recommendations (e.g. Teatime + Lunchtime was already #1 or #2), add next distinct practical pair
    for (const p of pairResults) {
      if (recommendations.length >= 3) break;
      if (pickedKeys.has(p.pairKey)) continue;
      if (
        p.hasPortrait &&
        pairResults.some((x) => !pickedKeys.has(x.pairKey) && !x.hasPortrait)
      ) {
        continue;
      }
      pushPair(
        p,
        "次选替代",
        "neutral",
        "刷不到首选组合时的备选高收益冠位双礼装"
      );
    }
  }

  // 7. Detect servants moved front -> back specifically to avoid bond overflow and explain exact gain
  const overflowRepositionNotes: OverflowRepositionNote[] = [];
  const topFullSlots = recommendations[0]?.slots ?? bestOwnSlots;
  const topFullEval = recommendations[0]?.evaluation ?? ownOnlyEvaluation;
  const topFullEff = computeEffectiveBondStats(
    topFullSlots,
    topFullEval,
    options.servantMap
  );

  if (avoidOverflow) {
    for (const move of positionMoves) {
    if (move.direction !== "to_back") continue;
    const backSlot = topFullSlots[move.toPos];
    const backSr = topFullEval.slots[move.toPos];
    if (!backSlot || !backSr || backSr.bondPoints <= 0) continue;
    const svt = options.servantMap.get(move.svtId);
    if (!svt) continue;
    const remCap = backSr.simulatedDreamfire
      ? backSr.simulatedNeedNextCap ?? 0
      : svt.needCurrentCap;
    if (remCap <= 0) continue;

    // Evaluate counterfactual: keep this servant back at their original front slot (`move.fromPos`)
    const cfSlots = topFullSlots.map((s) => ({ ...s }));
    const a = cfSlots[move.fromPos];
    const b = cfSlots[move.toPos];
    if (!a || !b || a.isSupport || b.isSupport) continue;
    cfSlots[move.fromPos] = {
      ...a,
      svtId: b.svtId,
      costOverride: b.costOverride,
      simulateDreamfire: b.simulateDreamfire,
    };
    cfSlots[move.toPos] = {
      ...b,
      svtId: a.svtId,
      costOverride: a.costOverride,
      simulateDreamfire: a.simulateDreamfire,
    };
    const cfEval = evaluateTeamBond(
      cfSlots,
      options.baseBond,
      options.activityBonus,
      options.servantMap,
      ceMap,
      options.selectedEvent,
      evalOpts
    );
    const cfEff = computeEffectiveBondStats(cfSlots, cfEval, options.servantMap);
    const frontPts = cfEval.slots[move.fromPos]?.bondPoints ?? 0;
    const backPts = backSr.bondPoints;
    const wouldOverflowInFront = frontPts > remCap;
    const effectiveGainSaved = Math.max(
      0,
      topFullEff.effectiveBondPoints - cfEff.effectiveBondPoints
    );
    const overflowReduced = Math.max(
      0,
      cfEff.overflowBondPoints - topFullEff.overflowBondPoints
    );

    if (wouldOverflowInFront && (effectiveGainSaved > 0 || overflowReduced > 0)) {
      overflowRepositionNotes.push({
        svtId: move.svtId,
        svtName: move.svtName,
        fromPos: move.fromPos,
        toPos: move.toPos,
        remainingCap: remCap,
        frontPts,
        backPts,
        effectiveGainSaved,
        overflowReduced,
      });
    }
  }
  }

  const elapsedMs =
    (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;

  return {
    currentEvaluation,
    currentEffectiveBondPoints: currentEffStats.effectiveBondPoints,
    currentOverflowBondPoints: currentEffStats.overflowBondPoints,
    optimizedOwnSlots: bestOwnSlots,
    ownOnlyEvaluation,
    supportMode,
    supportPosition,
    recommendations,
    positionMoves,
    overflowRepositionNotes,
    baseOverCost,
    fixedCostUsed,
    costMax: options.costMax,
    activeOwnServantCount,
    earningOwnServantCount,
    openOwnCeSlotCount,
    elapsedMs,
  };
}
