import type {
  IdCountLocations,
  MasterItem,
  MaterialCostItem,
  MaterialStageCost,
} from "../types";

/**
 * Exact FGO Servant cumulative EXP table for Lv.1..120 (index = lv - 1).
 * Verified directly against Atlas Academy `mstSvtExp` / `expGrowth`:
 * - Lv.1..90:  50 * lv * (lv - 1) * (lv + 1) / 3
 * - Lv.91..100: steeper official curve ending at 20,311,500 at Lv.100
 * - Lv.101..120: flat +20,311,500 per level ending at 426,541,500 at Lv.120
 */
export const SERVANT_CUMULATIVE_EXP: readonly number[] = [
  // Lv.1..10
  0, 100, 400, 1000, 2000, 3500, 5600, 8400, 12000, 16500,
  // Lv.11..20
  22000, 28600, 36400, 45500, 56000, 68000, 81600, 96900, 114000, 133000,
  // Lv.21..30
  154000, 177100, 202400, 230000, 260000, 292500, 327600, 365400, 406000, 449500,
  // Lv.31..40
  496000, 545600, 598400, 654500, 714000, 777000, 843600, 913900, 988000, 1066000,
  // Lv.41..50
  1148000, 1234100, 1324400, 1419000, 1518000, 1621500, 1729600, 1842400, 1960000, 2082500,
  // Lv.51..60
  2210000, 2342600, 2480400, 2623500, 2772000, 2926000, 3085600, 3250900, 3422000, 3599000,
  // Lv.61..70
  3782000, 3971100, 4166400, 4368000, 4576000, 4790500, 5011600, 5239400, 5474000, 5715500,
  // Lv.71..80
  5964000, 6219600, 6482400, 6752500, 7030000, 7315000, 7607600, 7907900, 8216000, 8532000,
  // Lv.81..90
  8856000, 9188100, 9528400, 9877000, 10234000, 10599500, 10973600, 11356400, 11748000, 12148500,
  // Lv.91..100
  12567000, 13021900, 13532000, 14116500, 14795000, 15587500, 16514400, 17596500, 18855000, 20311500,
  // Lv.101..110
  40623000, 60934500, 81246000, 101557500, 121869000, 142180500, 162492000, 182803500, 203115000, 223426500,
  // Lv.111..120
  243738000, 264049500, 284361000, 304672500, 324984000, 345295500, 365607000, 385918500, 406230000, 426541500,
];

/** Base EXP granted by FGO Wisdom Embers (non-matching class; multiply by 1.2 for matching class or ALL). */
export const EMBER_BASE_EXP: Record<number, number> = {
  1: 1000,
  2: 3000,
  3: 9000,
  4: 27000,
  5: 81000,
};

export const EMBER_CLASS_MATCH_MULT = 1.2;
export const EMBER_5_MATCH_EXP = 97_200; // 81,000 * 1.2 (official Atlas Academy 9770500)
export const EMBER_4_MATCH_EXP = 32_400; // 27,000 * 1.2 (official Atlas Academy 9770400)

export const APPEND_UNLOCK_COINS = 120;
export const GRAIL_POST100_COINS_PER_STEP = 30;
export const ITEM_ID_LORE = 6999;
export const ITEM_ID_GRAIL = 7999;

export interface GrailStep {
  fromLv: number;
  toLv: number;
  qp: number;
  coins: number;
}

/**
 * Natural max level after 4th Ascension by Servant rarity.
 * (0★ Angra Mainyu shares 2★'s Lv.65 natural max.)
 */
export function getNaturalMaxLv(rarity: number): number {
  switch (rarity) {
    case 5:
      return 90;
    case 4:
      return 80;
    case 3:
      return 70;
    case 2:
    case 0:
      return 65;
    case 1:
    default:
      return 60;
  }
}

function buildPost100Steps(qpPerStep: number): GrailStep[] {
  const out: GrailStep[] = [];
  for (let lv = 100; lv < 120; lv += 2) {
    out.push({
      fromLv: lv,
      toLv: lv + 2,
      qp: qpPerStep,
      coins: GRAIL_POST100_COINS_PER_STEP,
    });
  }
  return out;
}

/**
 * Exact Palingenesis (Grail Ascension) brackets & QP costs by rarity,
 * verified against official FGO Wiki / Mooncell Palingenesis tables.
 */
const GRAIL_STEPS_BY_RARITY: Record<number, readonly GrailStep[]> = {
  5: [
    { fromLv: 90, toLv: 92, qp: 9_000_000, coins: 0 },
    { fromLv: 92, toLv: 94, qp: 10_000_000, coins: 0 },
    { fromLv: 94, toLv: 96, qp: 11_000_000, coins: 0 },
    { fromLv: 96, toLv: 98, qp: 12_000_000, coins: 0 },
    { fromLv: 98, toLv: 100, qp: 13_000_000, coins: 0 },
    ...buildPost100Steps(15_000_000),
  ],
  4: [
    { fromLv: 80, toLv: 85, qp: 4_000_000, coins: 0 },
    { fromLv: 85, toLv: 90, qp: 5_000_000, coins: 0 },
    { fromLv: 90, toLv: 92, qp: 6_000_000, coins: 0 },
    { fromLv: 92, toLv: 94, qp: 7_000_000, coins: 0 },
    { fromLv: 94, toLv: 96, qp: 8_000_000, coins: 0 },
    { fromLv: 96, toLv: 98, qp: 9_000_000, coins: 0 },
    { fromLv: 98, toLv: 100, qp: 10_000_000, coins: 0 },
    ...buildPost100Steps(12_000_000),
  ],
  3: [
    { fromLv: 70, toLv: 75, qp: 1_000_000, coins: 0 },
    { fromLv: 75, toLv: 80, qp: 2_000_000, coins: 0 },
    { fromLv: 80, toLv: 85, qp: 3_000_000, coins: 0 },
    { fromLv: 85, toLv: 90, qp: 4_000_000, coins: 0 },
    { fromLv: 90, toLv: 92, qp: 5_000_000, coins: 0 },
    { fromLv: 92, toLv: 94, qp: 6_000_000, coins: 0 },
    { fromLv: 94, toLv: 96, qp: 7_000_000, coins: 0 },
    { fromLv: 96, toLv: 98, qp: 8_000_000, coins: 0 },
    { fromLv: 98, toLv: 100, qp: 9_000_000, coins: 0 },
    ...buildPost100Steps(10_000_000),
  ],
  2: [
    { fromLv: 65, toLv: 70, qp: 600_000, coins: 0 },
    { fromLv: 70, toLv: 75, qp: 800_000, coins: 0 },
    { fromLv: 75, toLv: 80, qp: 1_000_000, coins: 0 },
    { fromLv: 80, toLv: 85, qp: 2_000_000, coins: 0 },
    { fromLv: 85, toLv: 90, qp: 3_000_000, coins: 0 },
    { fromLv: 90, toLv: 92, qp: 4_000_000, coins: 0 },
    { fromLv: 92, toLv: 94, qp: 5_000_000, coins: 0 },
    { fromLv: 94, toLv: 96, qp: 6_000_000, coins: 0 },
    { fromLv: 96, toLv: 98, qp: 7_000_000, coins: 0 },
    { fromLv: 98, toLv: 100, qp: 8_000_000, coins: 0 },
    ...buildPost100Steps(9_000_000),
  ],
  1: [
    { fromLv: 60, toLv: 70, qp: 400_000, coins: 0 },
    { fromLv: 70, toLv: 75, qp: 600_000, coins: 0 },
    { fromLv: 75, toLv: 80, qp: 800_000, coins: 0 },
    { fromLv: 80, toLv: 85, qp: 1_000_000, coins: 0 },
    { fromLv: 85, toLv: 90, qp: 2_000_000, coins: 0 },
    { fromLv: 90, toLv: 92, qp: 3_000_000, coins: 0 },
    { fromLv: 92, toLv: 94, qp: 4_000_000, coins: 0 },
    { fromLv: 94, toLv: 96, qp: 5_000_000, coins: 0 },
    { fromLv: 96, toLv: 98, qp: 6_000_000, coins: 0 },
    { fromLv: 98, toLv: 100, qp: 7_000_000, coins: 0 },
    ...buildPost100Steps(8_000_000),
  ],
};

export function getGrailStepsForRarity(rarity: number): readonly GrailStep[] {
  if (rarity === 0) return GRAIL_STEPS_BY_RARITY[2];
  return GRAIL_STEPS_BY_RARITY[rarity] ?? GRAIL_STEPS_BY_RARITY[5];
}

export function getLevelCapForExceedCount(
  rarity: number,
  exceedCount: number
): number {
  const natMax = getNaturalMaxLv(rarity);
  const count = Math.max(0, Math.floor(exceedCount));
  if (count === 0) return natMax;
  const steps = getGrailStepsForRarity(rarity);
  const idx = Math.min(count, steps.length) - 1;
  return steps[idx]?.toLv ?? natMax;
}

export function getCumulativeExp(lv: number): number {
  const clamped = Math.max(1, Math.min(120, Math.floor(lv)));
  return SERVANT_CUMULATIVE_EXP[clamped - 1];
}

export function getExpBetweenLevels(fromLv: number, toLv: number): number {
  const f = Math.max(1, Math.min(120, Math.floor(fromLv)));
  const t = Math.max(1, Math.min(120, Math.floor(toLv)));
  if (t <= f) return 0;
  return SERVANT_CUMULATIVE_EXP[t - 1] - SERVANT_CUMULATIVE_EXP[f - 1];
}

export interface PalingenesisEstimate {
  currentCap: number;
  targetCap: number;
  grails: number;
  coins: number;
  qp: number;
  steps: GrailStep[];
}

/**
 * Compute remaining Palingenesis (Holy Grail) count, Servant Coins (100->120),
 * and Grail QP needed to raise a Servant's level cap enough to reach `targetLv`.
 */
export function calcPalingenesisCost(
  rarity: number,
  currentLv: number,
  targetLv: number,
  currentExceedCount = 0
): PalingenesisEstimate {
  const steps = getGrailStepsForRarity(rarity);
  const capFromExceed = getLevelCapForExceedCount(rarity, currentExceedCount);
  const currentCap = Math.max(capFromExceed, Math.min(120, Math.floor(currentLv)));
  const target = Math.max(1, Math.min(120, Math.floor(targetLv)));

  if (target <= currentCap) {
    return {
      currentCap,
      targetCap: currentCap,
      grails: 0,
      coins: 0,
      qp: 0,
      steps: [],
    };
  }

  const neededSteps: GrailStep[] = [];
  let reachedCap = currentCap;
  for (const step of steps) {
    if (step.toLv <= currentCap) continue;
    neededSteps.push(step);
    reachedCap = step.toLv;
    if (reachedCap >= target) break;
  }

  let qp = 0;
  let coins = 0;
  for (const st of neededSteps) {
    qp += st.qp;
    coins += st.coins;
  }

  return {
    currentCap,
    targetCap: reachedCap,
    grails: neededSteps.length,
    coins,
    qp,
    steps: neededSteps,
  };
}

/**
 * Official FGO `mstCombineQp` QP cost per single Ember card fed at a given Servant level.
 * 1★: 100 + 30*(lv-1)
 * 2★/0★: 150 + 45*(lv-1)
 * 3★: 200 + 60*(lv-1)
 * 4★: 400 + 120*(lv-1)
 * 5★: 600 + 180*(lv-1)
 */
export function getCombineQpPerCard(rarity: number, lv: number): number {
  const level = Math.max(1, Math.min(120, Math.floor(lv)));
  let base: number;
  let step: number;
  switch (rarity) {
    case 5:
      base = 600;
      step = 180;
      break;
    case 4:
      base = 400;
      step = 120;
      break;
    case 3:
      base = 200;
      step = 60;
      break;
    case 2:
    case 0:
      base = 150;
      step = 45;
      break;
    case 1:
    default:
      base = 100;
      step = 30;
      break;
  }
  return base + step * (level - 1);
}

export interface LevelUpEstimate {
  fromLv: number;
  toLv: number;
  expNeeded: number;
  emberRarity: 5 | 4;
  classMatch: boolean;
  emberExpEach: number;
  emberCount: number;
  altStar4Count: number;
  altStar5Count: number;
  enhancementQp: number;
  palingenesis: PalingenesisEstimate;
  remainingAscensionQp: number;
  totalQp: number;
}

/**
 * Estimate EXP, equivalent Embers, Grail/Coin requirements, and QP breakdown
 * (Ascension QP + Palingenesis QP + Ember enhancement QP).
 * Simulates feeding in batches of up to 20 embers (FGO's in-game batch size)
 * at normal success rate (excludes Great/Super Success & 1/2 QP campaigns).
 */
export function estimateServantLevelUp(params: {
  rarity: number;
  currentLv: number;
  targetLv: number;
  currentExceedCount?: number;
  currentLimitCount?: number;
  ascensionMaterials?: MaterialStageCost[];
  emberRarity?: 5 | 4;
  classMatch?: boolean;
  batchSize?: number;
}): LevelUpEstimate {
  const {
    rarity,
    currentLv,
    targetLv,
    currentExceedCount = 0,
    currentLimitCount = 0,
    ascensionMaterials = [],
    emberRarity = 5,
    classMatch = true,
    batchSize = 20,
  } = params;

  const fromLv = Math.max(1, Math.min(120, Math.floor(currentLv)));
  const toLv = Math.max(fromLv, Math.min(120, Math.floor(targetLv)));
  const expNeeded = getExpBetweenLevels(fromLv, toLv);

  const mult = classMatch ? EMBER_CLASS_MATCH_MULT : 1;
  const emberExpEach = Math.round(EMBER_BASE_EXP[emberRarity] * mult);
  const star5Each = Math.round(EMBER_BASE_EXP[5] * mult);
  const star4Each = Math.round(EMBER_BASE_EXP[4] * mult);

  const emberCount = expNeeded > 0 ? Math.ceil(expNeeded / emberExpEach) : 0;
  const altStar5Count = expNeeded > 0 ? Math.ceil(expNeeded / star5Each) : 0;
  const altStar4Count = expNeeded > 0 ? Math.ceil(expNeeded / star4Each) : 0;

  // Simulate batched feeding (up to 20 embers per synthesis) for accurate Enhancement QP
  let enhancementQp = 0;
  if (expNeeded > 0) {
    let curExp = getCumulativeExp(fromLv);
    const targetExp = getCumulativeExp(toLv);
    let curLv = fromLv;
    let remainingCards = emberCount;

    while (remainingCards > 0 && curExp < targetExp) {
      // Determine how many embers are needed to hit the next target without over-feeding past target
      const cardsInBatch = Math.min(batchSize, remainingCards);
      enhancementQp += cardsInBatch * getCombineQpPerCard(rarity, curLv);
      curExp += cardsInBatch * emberExpEach;
      remainingCards -= cardsInBatch;

      while (curLv < toLv && curExp >= SERVANT_CUMULATIVE_EXP[curLv]) {
        curLv += 1;
      }
    }
  }

  const palingenesis = calcPalingenesisCost(
    rarity,
    fromLv,
    toLv,
    currentExceedCount
  );

  // Remaining ascension stages required to reach `toLv`
  const ascCapsByRarity: Record<number, readonly number[]> = {
    5: [50, 60, 70, 80],
    4: [40, 50, 60, 70],
    3: [30, 40, 50, 60],
    2: [25, 35, 45, 55],
    1: [20, 30, 40, 50],
    0: [25, 35, 45, 55],
  };
  const ascCaps = ascCapsByRarity[rarity] ?? ascCapsByRarity[5];
  let requiredLimitCount = 0;
  for (let i = 0; i < ascCaps.length; i++) {
    if (toLv > ascCaps[i]) requiredLimitCount = i + 1;
  }

  let remainingAscensionQp = 0;
  const startStage = Math.max(0, Math.min(4, Math.floor(currentLimitCount)));
  for (let i = startStage; i < Math.min(requiredLimitCount, ascensionMaterials.length); i++) {
    remainingAscensionQp += ascensionMaterials[i]?.qp ?? 0;
  }

  return {
    fromLv,
    toLv,
    expNeeded,
    emberRarity,
    classMatch,
    emberExpEach,
    emberCount,
    altStar4Count,
    altStar5Count,
    enhancementQp,
    palingenesis,
    remainingAscensionQp,
    totalQp: remainingAscensionQp + palingenesis.qp + enhancementQp,
  };
}

const CLASS_TO_EXP_CODE: Record<string, number> = {
  saber: 1,
  archer: 2,
  lancer: 3,
  rider: 4,
  caster: 5,
  assassin: 6,
  berserker: 7,
};

export interface AccountExpSummary {
  totalExp: number;
  warehouseExp: number;
  storageExp: number;
  presentBoxExp: number;
  totalCards: number;
  star5Total: number;
  star4Total: number;
  star5Matched: number;
  star4Matched: number;
  otherCards: number;
}

/**
 * Evaluate all EXP cards in an imported account for a specific Servant class.
 * Applies 1.2x bonus for matching standard class (1..7) and ALL-class (70) embers.
 */
export function evaluateAccountExpCards(
  expCards: IdCountLocations[] | undefined,
  servantClassName: string
): AccountExpSummary {
  const summary: AccountExpSummary = {
    totalExp: 0,
    warehouseExp: 0,
    storageExp: 0,
    presentBoxExp: 0,
    totalCards: 0,
    star5Total: 0,
    star4Total: 0,
    star5Matched: 0,
    star4Matched: 0,
    otherCards: 0,
  };
  if (!expCards || expCards.length === 0) return summary;

  const svtClassCode = CLASS_TO_EXP_CODE[servantClassName.toLowerCase()] ?? 0;

  for (const card of expCards) {
    const wh = card.warehouse ?? 0;
    const st = card.storage ?? 0;
    const pb = card.presentBox ?? 0;
    const total = wh + st + pb;
    if (total <= 0) continue;

    const rarity = Math.floor(card.id / 100) % 10;
    const clsCode = Math.floor(card.id / 1000) % 100;
    const baseExp = EMBER_BASE_EXP[rarity] ?? 0;
    if (baseExp <= 0) continue;

    const isMatch = clsCode === 70 || (svtClassCode > 0 && clsCode === svtClassCode);
    const expEach = isMatch ? Math.round(baseExp * EMBER_CLASS_MATCH_MULT) : baseExp;

    summary.warehouseExp += wh * expEach;
    summary.storageExp += st * expEach;
    summary.presentBoxExp += pb * expEach;
    summary.totalExp += total * expEach;
    summary.totalCards += total;

    if (rarity === 5) {
      summary.star5Total += total;
      if (isMatch) summary.star5Matched += total;
    } else if (rarity === 4) {
      summary.star4Total += total;
      if (isMatch) summary.star4Matched += total;
    } else {
      summary.otherCards += total;
    }
  }

  return summary;
}

/**
 * Sensible display sort rank for upgrade materials:
 * Lore (6999) -> Gold Mats -> Silver Mats -> Bronze Mats -> Gems (Gold->Silver->Bronze) -> Pieces (Monuments->Pieces) -> Other
 */
export function getMaterialSortRank(itemId: number, item?: MasterItem): number {
  if (itemId === ITEM_ID_LORE) return 0;
  if (itemId === ITEM_ID_GRAIL) return 1;

  const cat = item?.category ?? "";
  const bg = item?.background ?? "";

  if (cat === "rare") return 5;
  if (cat === "mat_gold") return 10;
  if (cat === "mat_silver") return 20;
  if (cat === "mat_bronze") return 30;
  if (cat === "gem") {
    if (bg === "gold") return 40;
    if (bg === "silver") return 41;
    return 42;
  }
  if (cat === "piece") {
    if (bg === "gold") return 50;
    return 51;
  }
  if (cat === "class_score") return 60;
  // Unknown/JP-new item fallback by ID ranges (6500-6998 are ascension/skill mats, 6001-6207 gems, 7001-7107 pieces)
  if (itemId >= 6500 && itemId < 6999) return 25;
  if (itemId >= 6000 && itemId < 6300) return 45;
  if (itemId >= 7000 && itemId < 7200) return 55;
  return 80;
}

export interface AggregatedMaterialSummary {
  qp: number;
  coins: number;
  items: MaterialCostItem[];
  totalStagesCount: number;
}

/**
 * Aggregate materials, QP, and (for Append skills) Servant Coins across 1..N skill tracks.
 * - `currentLvs`: array of current levels for each selected track (e.g. `[6]` for single skill, `[10, 8, 1]` for all 3 skills, `[0, 10, 0, 0, 0]` for all 5 appends).
 * - `onlyRemaining`: if true, skips stages already upgraded (`targetLv <= curLv`) and skips Append Lv.1 coin unlock if `curLv >= 1`.
 */
export function aggregateSkillTrackCosts(params: {
  stages: MaterialStageCost[];
  currentLvs: number[];
  onlyRemaining: boolean;
  isAppend?: boolean;
  itemMap?: Map<number, MasterItem>;
}): AggregatedMaterialSummary {
  const { stages, currentLvs, onlyRemaining, isAppend = false, itemMap } = params;
  let qp = 0;
  let coins = 0;
  let totalStagesCount = 0;
  const totals = new Map<number, number>();

  for (const rawLv of currentLvs) {
    const curLv = Math.max(0, Math.min(10, Math.floor(rawLv)));
    if (isAppend) {
      if (!onlyRemaining || curLv === 0) {
        coins += APPEND_UNLOCK_COINS;
      }
    }
    for (let idx = 0; idx < stages.length; idx++) {
      const targetLv = idx + 2; // idx 0 => Lv.1->2, idx 8 => Lv.9->10
      if (onlyRemaining && curLv >= targetLv) continue;
      const st = stages[idx];
      if (!st) continue;
      totalStagesCount += 1;
      qp += st.qp ?? 0;
      for (const it of st.items) {
        if (it.amount > 0) {
          totals.set(it.id, (totals.get(it.id) ?? 0) + it.amount);
        }
      }
    }
  }

  const items = Array.from(totals.entries())
    .map(([id, amount]) => ({ id, amount }))
    .sort((a, b) => {
      const ra = getMaterialSortRank(a.id, itemMap?.get(a.id));
      const rb = getMaterialSortRank(b.id, itemMap?.get(b.id));
      if (ra !== rb) return ra - rb;
      return a.id - b.id;
    });

  return { qp, coins, items, totalStagesCount };
}

/**
 * Aggregate Ascension materials & QP for stages 0->1 .. 3->4.
 */
export function aggregateAscensionCosts(params: {
  stages: MaterialStageCost[];
  currentLimitCount: number;
  onlyRemaining: boolean;
  itemMap?: Map<number, MasterItem>;
}): AggregatedMaterialSummary {
  const { stages, currentLimitCount, onlyRemaining, itemMap } = params;
  const lim = Math.max(0, Math.min(4, Math.floor(currentLimitCount)));
  let qp = 0;
  let totalStagesCount = 0;
  const totals = new Map<number, number>();

  for (let idx = 0; idx < stages.length; idx++) {
    const stageNum = idx + 1; // 1..4
    if (onlyRemaining && lim >= stageNum) continue;
    const st = stages[idx];
    if (!st) continue;
    totalStagesCount += 1;
    qp += st.qp ?? 0;
    for (const it of st.items) {
      if (it.amount > 0) {
        totals.set(it.id, (totals.get(it.id) ?? 0) + it.amount);
      }
    }
  }

  const items = Array.from(totals.entries())
    .map(([id, amount]) => ({ id, amount }))
    .sort((a, b) => {
      const ra = getMaterialSortRank(a.id, itemMap?.get(a.id));
      const rb = getMaterialSortRank(b.id, itemMap?.get(b.id));
      if (ra !== rb) return ra - rb;
      return a.id - b.id;
    });

  return { qp, coins: 0, items, totalStagesCount };
}

export function formatQpCompact(qp: number): string {
  if (qp >= 100_000_000) {
    return `${(qp / 100_000_000).toFixed(2)} 亿`;
  }
  if (qp >= 10_000) {
    const wan = qp / 10_000;
    return Number.isInteger(wan) ? `${wan.toLocaleString()} 万` : `${wan.toFixed(1)} 万`;
  }
  return qp.toLocaleString();
}

export function getMaterialFallbackIconUrl(itemId: number): string {
  return `https://static.atlasacademy.io/JP/Items/${itemId}.png`;
}
