import test from "node:test";
import assert from "node:assert/strict";
import { hasJapaneseKana, translateFgoJpEffect } from "./fgoJpTranslate.ts";
import { optimizeTeamBondCes } from "./bondOptimizer.ts";
import {
  OFFICIAL_CLASS_ORDER,
  applyCeSelectionToSlots,
  applyServantDropToSlots,
  collapseCommemorativeCes,
  computeMaxSingleStageCeCount,
  countOwnedUniqueServants,
  estimateCandidateServantBond,
  evaluateServantStageConstraints,
  evaluateServantTraitMatch,
  evaluateTeamBond,
  filterEquipsForProgressMode,
  filterServantsForProgressMode,
  formatCeDetailText,
  getClassFullLabel,
  getGrandQuestClasses,
  hydrateCustomTeamSlots,
  isNearHarvest,
  matchesNpCardAndType,
  matchesNpFilters,
  normalizeTeamOwnCesToInventory,
  projectServantForProgressMode,
  reconcileOwnSlotsAfterSupportChange,
  stepBaseBondTier,
  swapTeamServantsOnly,
  toggleServantInTeamSlots,
} from "./bondCalc.ts";
import { matchesCeSearch, matchesServantSearch } from "./fgoAliases.ts";
import { calcNpDamage } from "./damageCalc.ts";

function mkSvt(
  id,
  cost = 16,
  bondCategory = "active",
  needNextLv = 5000,
  nextLevelSqReward = 30
) {
  return {
    master: {
      id,
      collectionNo: id,
      name: `S${id}`,
      cnName: `S${id}`,
      className: "saber",
      rarity: 5,
      cost,
      face: "",
      bondGrowth: [],
      traits: [],
      hasCostume: false,
      buffTags: [],
      bondAuraBonus: 0,
      bondEquipId: null,
      bondEquipName: "",
      bondEquipDetail: "",
      bondEquipFace: "",
    },
    owned: true,
    inStorageOnly: false,
    isInGameGrand: false,
    bestOwned: null,
    bondPoints: 0,
    bondRank: 10,
    bondExceed: 1,
    bondCap: 11,
    bondCategory,
    needNextLv,
    needCurrentCap: needNextLv,
    needMax15: 100000,
    rankProgress: 0.5,
    nextLevelSqReward,
  };
}

function mkSlot(pos, patch = {}) {
  return {
    position: pos,
    svtId: null,
    ceId: null,
    secondCeId: null,
    isGrand: false,
    grandBondCeMode: "none",
    isSupport: false,
    personalBonus: 0,
    auraBonus: 0,
    ...patch,
  };
}

const svtMap = new Map([
  [1, mkSvt(1, 16)],
  [2, mkSvt(2, 12)],
  [3, mkSvt(3, 16, "capped")],
]);

const ceMap = new Map([
  [
    9407110,
    {
      id: 9407110,
      collectionNo: 1,
      name: "匠之心魂",
      rarity: 5,
      cost: 12,
      face: "",
      detail: "",
      isEventLimited: true,
      isServantBondCe: false,
      isBondCe: true,
      bonusType: "universal",
      bonusValue: 2.0,
      supportBonus: 0,
      flatBonus: 0,
      bondTarget: "self",
      bondEventId: 80432,
      bondSupportInvalid: true,
      triggerTraitGroups: [],
      effectTags: [],
      initialNp: 50,
    },
  ],
  [
    9400001,
    {
      id: 9400001,
      collectionNo: 2,
      name: "迦勒底午餐时光",
      rarity: 5,
      cost: 12,
      face: "",
      detail: "",
      isEventLimited: false,
      isServantBondCe: false,
      isBondCe: true,
      bonusType: "universal",
      bonusValue: 0.1,
      supportBonus: 0,
      flatBonus: 0,
      bondTarget: "pt_all",
      bondEventId: null,
      bondSupportInvalid: false,
      triggerTraitGroups: [],
      effectTags: [],
      initialNp: 0,
    },
  ],
]);

test("Review #01: Event-limited self-only CE must not inflate non-event or teammate bond", () => {
  // Without matching event: 1200 / 1200
  let r = evaluateTeamBond(
    [
      mkSlot(0, { svtId: 1, ceId: 9407110 }),
      mkSlot(1, { svtId: 2 }),
      mkSlot(2),
      mkSlot(3),
      mkSlot(4),
      mkSlot(5),
    ],
    1000,
    0,
    svtMap,
    ceMap,
    null
  );
  assert.equal(r.slots[0].bondPoints, 1200);
  assert.equal(r.slots[1].bondPoints, 1200);

  // With matching event 80432: wearer gets 3600, teammate stays 1200
  r = evaluateTeamBond(
    [
      mkSlot(0, { svtId: 1, ceId: 9407110 }),
      mkSlot(1, { svtId: 2 }),
      mkSlot(2),
      mkSlot(3),
      mkSlot(4),
      mkSlot(5),
    ],
    1000,
    0,
    svtMap,
    ceMap,
    { eventId: 80432, name: "魔眼·交响曲", bonuses: [] }
  );
  assert.equal(r.slots[0].bondPoints, 3600);
  assert.equal(r.slots[1].bondPoints, 1200);

  // Support wearing support-invalid event CE still grants +4% frontline support -> 1240 / 1240
  r = evaluateTeamBond(
    [
      mkSlot(0, { svtId: 1 }),
      mkSlot(1, { svtId: 2 }),
      mkSlot(2, { isSupport: true, ceId: 9407110 }),
      mkSlot(3),
      mkSlot(4),
      mkSlot(5),
    ],
    1000,
    0,
    svtMap,
    ceMap,
    { eventId: 80432, name: "魔眼·交响曲", bonuses: [] }
  );
  assert.equal(r.slots[0].bondPoints, 1240);
  assert.equal(r.slots[1].bondPoints, 1240);
});

test("Review #03: Empty own slot CE must not contribute bond bonus or Cost", () => {
  const r = evaluateTeamBond(
    [
      mkSlot(0, { svtId: 1 }),
      mkSlot(1, { svtId: 2 }),
      mkSlot(2, { ceId: 9400001 }),
      mkSlot(3),
      mkSlot(4),
      mkSlot(5),
    ],
    1000,
    0,
    svtMap,
    ceMap,
    null
  );
  assert.equal(r.slots[0].bondPoints, 1200);
  assert.equal(r.costUsed, 28);
});

test("Review #10 & #11: Frontline support placeholder grants +4% and 0 active servants yields avgOwnBondPoints=0", () => {
  const r = evaluateTeamBond(
    [
      mkSlot(0, { svtId: 3 }),
      mkSlot(1),
      mkSlot(2, { isSupport: true }),
      mkSlot(3),
      mkSlot(4),
      mkSlot(5),
    ],
    1000,
    0,
    svtMap,
    ceMap,
    null
  );
  assert.equal(r.supportInFront, true);
  assert.equal(r.totalBondPoints, 0);
  assert.equal(r.avgOwnBondPoints, 0);
});

test("Review #09: Shared isNearHarvest boundary checks", () => {
  assert.equal(isNearHarvest(mkSvt(1, 16, "active", 8999, 30), 3000, 1), true);
  assert.equal(isNearHarvest(mkSvt(1, 16, "active", 9000, 30), 3000, 1), true);
  assert.equal(isNearHarvest(mkSvt(1, 16, "active", 9001, 30), 3000, 1), false);
  assert.equal(isNearHarvest(mkSvt(1, 16, "active", 5000, 0), 3000, 1), false);
  assert.equal(isNearHarvest(mkSvt(1, 16, "capped", 0, 30), 3000, 1), false);
  assert.equal(isNearHarvest(mkSvt(1, 16, "active", 5000, 30), 0, 1), false);
});

test("Stage-conditional traits: prevent impossible cross-stage match and report stageHint", () => {
  const multiFormSvt = {
    ...mkSvt(1100900).master,
    traits: ["alignmentLawful", "alignmentChaotic", "alignmentGood", "alignmentEvil"],
    stageTraits: [
      { label: "初始/一破", traits: ["alignmentLawful", "alignmentGood"] },
      { label: "二破", traits: ["alignmentChaotic", "alignmentGood"] },
      { label: "三破", traits: ["alignmentLawful", "alignmentEvil"] },
    ],
  };

  // Lawful + Good -> matches ONLY 初始/一破 (conditional!)
  const r1 = evaluateServantTraitMatch(multiFormSvt, [["alignmentLawful", "alignmentGood"]]);
  assert.equal(r1.matched, true);
  assert.equal(r1.isConditionalStage, true);
  assert.equal(r1.stageHint, "初始/一破");

  // Chaotic + Evil -> NO single form has both! Must NOT match!
  const r2 = evaluateServantTraitMatch(multiFormSvt, [["alignmentChaotic", "alignmentEvil"]]);
  assert.equal(r2.matched, false);
});

test("NP Card & Target Type filter matches per real form (Melusine Arts-ST + Buster-AOE)", () => {
  const melusine = {
    ...mkSvt(304800).master,
    npForms: [
      { id: 304801, name: "湖光", card: "arts", targetType: "single", specialTargets: [], npDamageValues: [9000], specialOcValues: [] },
      { id: 304802, name: "搏动", card: "buster", targetType: "aoe", specialTargets: [], npDamageValues: [3000], specialOcValues: [] },
    ],
  };

  assert.equal(matchesNpCardAndType(melusine, ["arts"], ["single"]), true);
  assert.equal(matchesNpCardAndType(melusine, ["buster"], ["aoe"]), true);
  // Must NOT falsely match Buster + Single!
  assert.equal(matchesNpCardAndType(melusine, ["buster"], ["single"]), false);
  assert.equal(matchesNpCardAndType(melusine, ["quick"], []), false);
});

test("Grand Servant Cost rule: 2nd CE and exclusive 10-bond CE both consume 0 Cost", () => {
  const r = evaluateTeamBond(
    [
      mkSlot(0, {
        svtId: 1, // Cost 16
        ceId: 9400001, // Cost 12 (counts)
        isGrand: true,
        secondCeId: 9400001, // Cost 12 (Grand 2nd CE -> 0 Cost!)
        grandBondCeMode: "np50", // 0 Cost!
      }),
      mkSlot(1, { svtId: 2, ceId: 9400001 }), // Cost 12 + 12 = 24
      mkSlot(2, { isSupport: true, ceId: 9400001 }), // Support -> 0 Cost
      mkSlot(3),
      mkSlot(4),
      mkSlot(5),
    ],
    1000,
    0,
    svtMap,
    ceMap,
    null
  );
  // Expected: 16 + 12 (Grand ce1 only) + 12 + 12 = 52 (NOT 64!)
  assert.equal(r.costUsed, 52);
});

test("Heroic Spirit Portrait (+50 flat bond, including Darius 9401060 with raw bondTarget=self) applies +50 to whole party", () => {
  const portraitCeMap = new Map(ceMap);
  portraitCeMap.set(9401060, {
    id: 9401060,
    collectionNo: 108,
    name: "英灵肖像：大流士三世",
    rarity: 4,
    cost: 9,
    face: "",
    detail: "关卡通关时获得的牵绊点数增加50",
    isEventLimited: false,
    isServantBondCe: false,
    isBondCe: true,
    bonusType: "universal",
    bonusValue: 0,
    supportBonus: 0,
    flatBonus: 50,
    bondTarget: "self", // Simulates raw Atlas quirk on col=108 Darius Portrait
    bondEventId: null,
    bondSupportInvalid: false,
    triggerTraitGroups: [],
    effectTags: ["bond_up"],
    initialNp: 0,
  });

  // Equipped on own slot 0 -> both slot 0 (front +20%) and slot 3 (back) receive +50 flat bond
  const rOwn = evaluateTeamBond(
    [
      mkSlot(0, { svtId: 1, ceId: 9401060 }),
      mkSlot(1),
      mkSlot(2),
      mkSlot(3, { svtId: 2 }),
      mkSlot(4),
      mkSlot(5),
    ],
    1000,
    0,
    svtMap,
    portraitCeMap,
    null
  );
  assert.equal(rOwn.slots[0].bondPoints, 1250);
  assert.equal(rOwn.slots[3].bondPoints, 1050);

  // Equipped on frontline support slot -> own slot 0 gets 1000 * 1.24 + 50 = 1290
  const rSup = evaluateTeamBond(
    [
      mkSlot(0, { svtId: 1 }),
      mkSlot(1),
      mkSlot(2, { isSupport: true, ceId: 9401060 }),
      mkSlot(3),
      mkSlot(4),
      mkSlot(5),
    ],
    1000,
    0,
    svtMap,
    portraitCeMap,
    null
  );
  assert.equal(rSup.slots[0].bondPoints, 1290);
});

test("FGO slang / alias search works for CEs and Servants", () => {
  const blackGrail = {
    id: 9400010,
    collectionNo: 48,
    name: "黑之圣杯",
    rarity: 5,
    cost: 12,
    face: "",
    detail: "自身的宝具威力提升80%",
    isEventLimited: false,
    isServantBondCe: false,
    isBondCe: false,
    bonusType: "none",
    bonusValue: 0,
    supportBonus: 0,
    flatBonus: 0,
    triggerTraitGroups: [],
    effectTags: [],
    initialNp: 0,
  };
  assert.equal(matchesCeSearch(blackGrail, "黑杯"), true);
  assert.equal(matchesCeSearch(blackGrail, "bg"), true);
  assert.equal(matchesCeSearch(blackGrail, "宝石翁"), false);

  const castoria = {
    ...mkSvt(504500).master,
    name: "阿尔托莉雅·卡斯特",
    cnName: "阿尔托莉雅·卡斯特",
  };
  assert.equal(matchesServantSearch(castoria, "c呆"), true);
  assert.equal(matchesServantSearch(castoria, "术呆"), true);
  assert.equal(matchesServantSearch(castoria, "杀狐"), false);
});

test("Tier-A FGO NP Damage Formula: Oberon doubles NP Dmg Up but NOT Special Power Mod", () => {
  // Morgan Lv90 12193 + 1000 Fou + 2400 BG = 15593 ATK, Berserker 1.1x, Buster 1.5x, NP1 300%, class 1.5x, attr 1.0x
  // Atk +50%, Card +100%, NP Dmg +80% (Black Grail), PowerMod +50% (Fae)
  const base = calcNpDamage({
    servantAtk: 12193,
    fouAtk: 1000,
    ceAtk: 2400,
    className: "berserker",
    card: "buster",
    npMultiplierPct: 300,
    classAffinity: 1.5,
    attributeAffinity: 1.0,
    atkModPct: 50,
    cardModPct: 100,
    npDmgUpPct: 80,
    powerModPct: 50,
    oberonDouble: false,
    npSpecialMultPct: 150,
    flatDamage: 0,
    enemyHp: 500000,
  });

  const withOberon = calcNpDamage({
    servantAtk: 12193,
    fouAtk: 1000,
    ceAtk: 2400,
    className: "berserker",
    card: "buster",
    npMultiplierPct: 300,
    classAffinity: 1.5,
    attributeAffinity: 1.0,
    atkModPct: 50,
    cardModPct: 100,
    npDmgUpPct: 80,
    powerModPct: 50,
    oberonDouble: true,
    npSpecialMultPct: 150,
    flatDamage: 0,
    enemyHp: 500000,
  });

  assert.equal(base.totalAtk, 15593);
  assert.equal(base.effectiveNpDmgUpPct, 80);
  assert.equal(withOberon.effectiveNpDmgUpPct, 160);
  // Ratio of C-class: (1 + 1.6 + 0.5) / (1 + 0.8 + 0.5) = 3.1 / 2.3 ≈ 1.3478
  const ratio = withOberon.avg / base.avg;
  assert.ok(ratio > 1.34 && ratio < 1.36, `Unexpected Oberon boost ratio: ${ratio}`);
  assert.ok(withOberon.min > 0 && withOberon.min < withOberon.avg && withOberon.avg < withOberon.max);
});

test("R03: Mutually exclusive ascension forms never stack trait CEs or pass simultaneous filter", () => {
  const miyu = mkSvt(306000, 12);
  miyu.master.name = "美游·艾德费尔特";
  miyu.master.traits = ["alignmentLawful", "alignmentGood", "attributeStar", "alignmentEvil"];
  miyu.master.stageTraits = [
    { label: "初始/一破/二破", traits: ["alignmentLawful", "alignmentGood"] },
    { label: "三破", traits: ["attributeStar", "alignmentEvil"] },
  ];
  const artoria = mkSvt(100100, 16);
  const sMap = new Map([
    [306000, miyu],
    [100100, artoria],
  ]);

  const checkReport = {
    id: 9408001,
    collectionNo: 1,
    name: "检查报告",
    rarity: 5,
    cost: 12,
    face: "",
    detail: "",
    isEventLimited: false,
    isServantBondCe: false,
    isBondCe: true,
    bonusType: "trait",
    baseBonusValue: 0.04,
    bonusValue: 0.2,
    supportBonus: 0,
    flatBonus: 0,
    triggerTraitGroups: [["alignmentLawful", "alignmentGood"]],
    effectTags: ["bond_up"],
    initialNp: 0,
  };
  const alienGod = {
    ...checkReport,
    id: 9408002,
    name: "异星之神",
    triggerTraitGroups: [["attributeStar", "alignmentEvil"]],
  };
  const cMap = new Map([
    [9408001, checkReport],
    [9408002, alienGod],
  ]);

  // Filter: dual locked OR optional min 2 must NOT match Miyu
  const fLocked = evaluateServantStageConstraints(
    miyu.master,
    [checkReport, alienGod],
    [],
    1,
    [],
    "AND",
    []
  );
  assert.equal(fLocked.matched, false);
  const fOpt2 = evaluateServantStageConstraints(
    miyu.master,
    [],
    [checkReport, alienGod],
    2,
    [],
    "AND",
    []
  );
  assert.equal(fOpt2.matched, false);

  // Team bond: base 1000, frontline Miyu + Artoria carrying both MLB CEs -> max achievable for Miyu is 1440 (NOT 1680)
  const r = evaluateTeamBond(
    [
      mkSlot(0, { svtId: 306000, ceId: 9408001, ceMlb: true }),
      mkSlot(1, { svtId: 100100, ceId: 9408002, ceMlb: true }),
      mkSlot(2),
      mkSlot(3),
      mkSlot(4),
      mkSlot(5),
    ],
    1000,
    0,
    sMap,
    cMap,
    null
  );
  assert.equal(r.slots[0].bondPoints, 1440);
  assert.equal(r.slots[0].traitCeBonus, 0.2);
});

test("R04: Un-MLB vs MLB Lunchtime calculates 1224 vs 1320 accurately", () => {
  const lunchtime = {
    id: 9401970,
    collectionNo: 330,
    name: "迦勒底午餐时光",
    rarity: 5,
    cost: 12,
    face: "",
    detail: "关卡通关时获得的牵绊点数增加10%[最大解放]",
    isEventLimited: false,
    isServantBondCe: false,
    isBondCe: true,
    bonusType: "universal",
    baseBonusValue: 0.02,
    bonusValue: 0.1,
    baseSupportBonus: 0,
    supportBonus: 0,
    baseFlatBonus: 0,
    flatBonus: 0,
    triggerTraitGroups: [],
    effectTags: ["bond_up"],
    initialNp: 0,
  };
  const cMap = new Map([[9401970, lunchtime]]);

  const rUnMlb = evaluateTeamBond(
    [mkSlot(0, { svtId: 1, ceId: 9401970, ceMlb: false }), mkSlot(1), mkSlot(2), mkSlot(3), mkSlot(4), mkSlot(5)],
    1000,
    0,
    svtMap,
    cMap,
    null
  );
  assert.equal(rUnMlb.slots[0].bondPoints, 1224);

  const rMlb = evaluateTeamBond(
    [mkSlot(0, { svtId: 1, ceId: 9401970, ceMlb: true }), mkSlot(1), mkSlot(2), mkSlot(3), mkSlot(4), mkSlot(5)],
    1000,
    0,
    svtMap,
    cMap,
    null
  );
  assert.equal(rMlb.slots[0].bondPoints, 1320);
});

test("R05: Servant alias search matches exact targets and rejects former mismatched IDs", () => {
  const arash = { ...mkSvt(201300).master, name: "阿拉什", cnName: "阿拉什" };
  const tristan = { ...mkSvt(200800).master, name: "崔斯坦", cnName: "崔斯坦" };
  assert.equal(matchesServantSearch(arash, "大英雄"), true);
  assert.equal(matchesServantSearch(tristan, "大英雄"), false);

  const chenGong = { ...mkSvt(504400).master, name: "陈宫", cnName: "陈宫" };
  const miyuCaster = { ...mkSvt(504100).master, name: "美游·艾德费尔特", cnName: "美游·艾德费尔特" };
  assert.equal(matchesServantSearch(chenGong, "核弹陈宫"), true);
  assert.equal(matchesServantSearch(chenGong, "陈宫"), true);
  assert.equal(matchesServantSearch(miyuCaster, "核弹陈宫"), false);
  assert.equal(matchesServantSearch(miyuCaster, "陈宫"), false);

  const ozy = { ...mkSvt(401200).master, name: "奥斯曼狄斯", cnName: "奥斯曼狄斯" };
  const martha = { ...mkSvt(401900).master, name: "玛尔达", cnName: "玛尔达" };
  assert.equal(matchesServantSearch(ozy, "拉二"), true);
  assert.equal(matchesServantSearch(martha, "拉二"), false);

  const siegfried = { ...mkSvt(100800).master, name: "齐格飞", cnName: "齐格飞" };
  const neroBride = { ...mkSvt(100600).master, name: "尼禄·克劳狄乌斯〔新娘〕", cnName: "尼禄·克劳狄乌斯〔新娘〕" };
  assert.equal(matchesServantSearch(siegfried, "飞哥"), true);
  assert.equal(matchesServantSearch(neroBride, "飞哥"), false);
});

test("R06: Multi-rule event CE grants Mash-only +40% party aura to teammates and ignores when support or event inactive", () => {
  const mash = mkSvt(800100, 0);
  mash.master.traits = ["svt:800100"];
  const teammate = mkSvt(100100, 16);
  teammate.master.traits = ["svt:100100"];
  const sMap = new Map([
    [800100, mash],
    [100100, teammate],
  ]);

  const akibaCe = {
    id: 9405110,
    collectionNo: 1378,
    name: "无法操纵之物",
    rarity: 5,
    cost: 12,
    face: "",
    detail: "",
    isEventLimited: true,
    isServantBondCe: false,
    isBondCe: true,
    bonusType: "universal",
    baseBonusValue: 1.0,
    bonusValue: 2.0,
    supportBonus: 0,
    flatBonus: 0,
    bondTarget: "self",
    bondEventId: 80318,
    bondSupportInvalid: true,
    bondRules: [
      {
        baseValue: 1.0,
        mlbValue: 2.0,
        supportBaseValue: 0,
        supportMlbValue: 0,
        baseFlatBonus: 0,
        mlbFlatBonus: 0,
        target: "self",
        eventId: 80318,
        isEventLimited: true,
        supportInvalid: true,
        equipperTraits: [],
        triggerTraitGroups: [],
      },
      {
        baseValue: 0.2,
        mlbValue: 0.4,
        supportBaseValue: 0,
        supportMlbValue: 0,
        baseFlatBonus: 0,
        mlbFlatBonus: 0,
        target: "pt_all",
        eventId: 80318,
        isEventLimited: true,
        supportInvalid: true,
        equipperTraits: ["svt:800100"],
        triggerTraitGroups: [],
      },
    ],
    triggerTraitGroups: [],
    effectTags: ["bond_up"],
    initialNp: 0,
  };
  const cMap = new Map([[9405110, akibaCe]]);
  const ev80318 = { eventId: 80318, name: "秋叶原·爆裂！", bonuses: [] };

  // Own Mash equips MLB -> teammate gets 1000 * 1.2 * 1.4 = 1680
  const rActive = evaluateTeamBond(
    [
      mkSlot(0, { svtId: 800100, ceId: 9405110, ceMlb: true }),
      mkSlot(1, { svtId: 100100 }),
      mkSlot(2),
      mkSlot(3),
      mkSlot(4),
      mkSlot(5),
    ],
    1000,
    0,
    sMap,
    cMap,
    ev80318
  );
  assert.equal(rActive.slots[1].bondPoints, 1680);

  // Event deselected -> teammate gets 1200
  const rNoEv = evaluateTeamBond(
    [
      mkSlot(0, { svtId: 800100, ceId: 9405110, ceMlb: true }),
      mkSlot(1, { svtId: 100100 }),
      mkSlot(2),
      mkSlot(3),
      mkSlot(4),
      mkSlot(5),
    ],
    1000,
    0,
    sMap,
    cMap,
    null
  );
  assert.equal(rNoEv.slots[1].bondPoints, 1200);

  // Equipped on frontline support Mash -> supportInvalid blocks +40% -> teammate gets 1000 * 1.24 = 1240
  const rSup = evaluateTeamBond(
    [
      mkSlot(0, { svtId: 100100 }),
      mkSlot(1, { svtId: 800100, ceId: 9405110, ceMlb: true, isSupport: true }),
      mkSlot(2),
      mkSlot(3),
      mkSlot(4),
      mkSlot(5),
    ],
    1000,
    0,
    sMap,
    cMap,
    ev80318
  );
  assert.equal(rSup.slots[0].bondPoints, 1240);
});

test("R07: Unrecognized own servant ID earns 0 bond & does not pollute avg, while legacy 600710 migrates to 600700", () => {
  const jekyll = mkSvt(600700, 7);
  const sMap = new Map([[600700, jekyll]]);

  // Unrecognized ID 999999 -> 0 cost, 0 total, 0 avg, flagged unknownServant
  const rUnknown = evaluateTeamBond(
    [mkSlot(0, { svtId: 999999 }), mkSlot(1), mkSlot(2), mkSlot(3), mkSlot(4), mkSlot(5)],
    1000,
    0,
    sMap,
    ceMap,
    null
  );
  assert.equal(rUnknown.costUsed, 0);
  assert.equal(rUnknown.totalBondPoints, 0);
  assert.equal(rUnknown.avgOwnBondPoints, 0);
  assert.equal(rUnknown.slots[0].unknownServant, true);

  // Legacy Hyde ID 600710 migrates cleanly to Jekyll 600700
  const rMigrated = evaluateTeamBond(
    [mkSlot(0, { svtId: 600710 }), mkSlot(1), mkSlot(2), mkSlot(3), mkSlot(4), mkSlot(5)],
    1000,
    0,
    sMap,
    ceMap,
    null
  );
  assert.equal(rMigrated.costUsed, 7);
  assert.equal(rMigrated.slots[0].svtId, 600700);
  assert.equal(rMigrated.slots[0].bondPoints, 1200);
});

test("R08: NP card, target type, and special attack are evaluated on the SAME single NP form", () => {
  const mash = {
    ...mkSvt(800100).master,
    npForms: [
      { id: 800197, name: "蓝辅盾", card: "arts", targetType: "support", specialTargets: [], npDamageValues: [], specialOcValues: [] },
      {
        id: 800108,
        name: "红群剑",
        card: "buster",
        targetType: "aoe",
        specialTargets: [{ key: "threatToHumanity", label: "人类威胁", kind: "np_damage" }],
        npDamageValues: [3000],
        specialOcValues: [1500],
      },
    ],
    skillSpecialTargets: [],
  };

  assert.equal(
    matchesNpFilters(mash, {
      selectedCards: ["arts"],
      selectedTypes: ["support"],
      selectedSpecialKeys: ["threatToHumanity"],
      includeSkillSpecial: false,
    }),
    false
  );
  assert.equal(
    matchesNpFilters(mash, {
      selectedCards: ["buster"],
      selectedTypes: ["aoe"],
      selectedSpecialKeys: ["threatToHumanity"],
      includeSkillSpecial: false,
    }),
    true
  );
  assert.equal(
    matchesNpFilters(mash, {
      selectedCards: ["arts"],
      selectedTypes: ["support"],
      specialAtkMode: "none",
      includeSkillSpecial: false,
    }),
    true
  );
});

test("User Issue #1: Unique permanent bond CE cannot be equipped twice on own slots, but support slot can still wear it", () => {
  const uniqueCe = {
    id: 9409001,
    collectionNo: 2000,
    name: "迦勒底之人",
    rarity: 5,
    cost: 12,
    face: "",
    detail: "",
    isEventLimited: false,
    isServantBondCe: false,
    isBondCe: true,
    bonusType: "trait",
    bonusValue: 0.2,
    supportBonus: 0,
    flatBonus: 0,
    triggerTraitGroups: [["alignmentChaotic"]],
    effectTags: ["bond_up"],
    initialNp: 0,
  };
  const cMap = new Map([[9409001, uniqueCe]]);
  let slots = [
    mkSlot(0, { svtId: 1 }),
    mkSlot(1, { svtId: 2 }),
    mkSlot(2, { isSupport: true }),
    mkSlot(3),
    mkSlot(4),
    mkSlot(5),
  ];

  // Equip on Front 1
  slots = applyCeSelectionToSlots(slots, 0, "ce1", 9409001, cMap);
  assert.equal(slots[0].ceId, 9409001);

  // Equip SAME unique CE on Front 2 -> automatically moves from Front 1 to Front 2 (never duplicated on own slots!)
  slots = applyCeSelectionToSlots(slots, 1, "ce1", 9409001, cMap);
  assert.equal(slots[0].ceId, null);
  assert.equal(slots[1].ceId, 9409001);

  // Equip SAME unique CE on Support (Front 3) -> allowed alongside own Front 2!
  slots = applyCeSelectionToSlots(slots, 2, "ce1", 9409001, cMap);
  assert.equal(slots[1].ceId, 9409001);
  assert.equal(slots[2].ceId, 9409001);
});

test("v0.7.2-R03: Legacy duplicate unique CEs are capped in calculation and simulated MLB beyond stock is flagged/clamped", () => {
  const lunchtime = {
    id: 9401970,
    collectionNo: 330,
    name: "迦勒底午餐时光",
    rarity: 5,
    cost: 12,
    face: "",
    detail: "",
    isEventLimited: false,
    isServantBondCe: false,
    isBondCe: true,
    bonusType: "universal",
    baseBonusValue: 0.02,
    bonusValue: 0.1,
    baseSupportBonus: 0,
    supportBonus: 0,
    baseFlatBonus: 0,
    flatBonus: 0,
    triggerTraitGroups: [],
    effectTags: ["bond_up"],
    initialNp: 0,
  };
  const cMap = new Map([[9401970, lunchtime]]);

  // Case 1: Legacy saved team with 2 Lunchtimes and missing ceMlb (no holdings -> max 1 copy) -> 1320 (NOT 1440!)
  const legacySlots = [
    mkSlot(0, { svtId: 1, ceId: 9401970 }),
    mkSlot(1, { svtId: 2, ceId: 9401970 }),
    mkSlot(2),
    mkSlot(3),
    mkSlot(4),
    mkSlot(5),
  ];
  const rLegacy = evaluateTeamBond(legacySlots, 1000, 0, svtMap, cMap, null);
  assert.equal(rLegacy.hasDuplicateCeConflict, true);
  assert.equal(rLegacy.slots[0].bondPoints, 1320);
  assert.equal(rLegacy.slots[1].bondPoints, 1320);
  assert.equal(rLegacy.slots[1].ceEvaluations.ce1?.duplicateIgnored, true);

  // Case 2: Player owns 2 loose Lunchtimes (0 MLB), toggles both to MLB -> flagged simulatedMlb; strict mode clamps to 1248
  const holdings = new Map([
    [
      9401970,
      {
        ceId: 9401970,
        warehouseTotal: 2,
        warehouseMlb: 0,
        warehouseLoose: 2,
        warehouseLocked: 0,
        storageTotal: 0,
        storageMlb: 0,
        storageLoose: 0,
        storageLocked: 0,
        presentBox: 0,
      },
    ],
  ]);
  const toggledSlots = [
    mkSlot(0, { svtId: 1, ceId: 9401970, ceMlb: true }),
    mkSlot(1, { svtId: 2, ceId: 9401970, ceMlb: true }),
    mkSlot(2),
    mkSlot(3),
    mkSlot(4),
    mkSlot(5),
  ];
  const rSim = evaluateTeamBond(toggledSlots, 1000, 0, svtMap, cMap, null, {
    ceHoldingMap: holdings,
  });
  assert.equal(rSim.hasDuplicateCeConflict, false);
  assert.equal(rSim.hasSimulatedMlb, true);
  assert.equal(rSim.slots[0].ceEvaluations.ce1?.simulatedMlb, true);

  const rStrict = evaluateTeamBond(toggledSlots, 1000, 0, svtMap, cMap, null, {
    ceHoldingMap: holdings,
    strictInventoryMlb: true,
  });
  assert.equal(rStrict.slots[0].bondPoints, 1248);
  assert.equal(rStrict.slots[1].bondPoints, 1248);

  const normalized = normalizeTeamOwnCesToInventory(toggledSlots, cMap, holdings);
  assert.equal(normalized[0].ceMlb, false);
  assert.equal(normalized[1].ceMlb, false);
});

test("v0.7.2-R04: Switching support slot never lets empty former-support slot evict backline own servant's CE", () => {
  const lunchtime = {
    id: 9401970,
    collectionNo: 330,
    name: "迦勒底午餐时光",
    rarity: 5,
    cost: 12,
    face: "",
    detail: "",
    isEventLimited: false,
    isServantBondCe: false,
    isBondCe: true,
    bonusType: "universal",
    baseBonusValue: 0.02,
    bonusValue: 0.1,
    supportBonus: 0,
    flatBonus: 0,
    triggerTraitGroups: [],
    effectTags: ["bond_up"],
    initialNp: 0,
  };
  const cMap = new Map([[9401970, lunchtime]]);
  const holdings = new Map([
    [
      9401970,
      {
        ceId: 9401970,
        warehouseTotal: 1,
        warehouseMlb: 0,
        warehouseLoose: 1,
        warehouseLocked: 0,
        storageTotal: 0,
        storageMlb: 0,
        storageLoose: 0,
        storageLocked: 0,
        presentBox: 0,
      },
    ],
  ]);

  const prev = [
    mkSlot(0, { isSupport: true, svtId: null, ceId: 9401970, ceMlb: true }),
    mkSlot(1),
    mkSlot(2),
    mkSlot(3, { isSupport: false, svtId: 1, ceId: 9401970, ceMlb: false }),
    mkSlot(4),
    mkSlot(5),
  ];
  const rawNext = prev.map((s) =>
    s.position === 2
      ? { ...s, isSupport: true }
      : s.position === 0
      ? { ...s, isSupport: false }
      : { ...s }
  );
  const reconciled = reconcileOwnSlotsAfterSupportChange(prev, rawNext, cMap, holdings);
  // Empty former-support slot 0 must give up its duplicate CE; backline own slot 3 keeps its real un-MLB Lunchtime!
  assert.equal(reconciled[0].ceId, null);
  assert.equal(reconciled[3].ceId, 9401970);
  assert.equal(reconciled[3].ceMlb, false);
});

test("v0.7.2-R07: Event main/raid-scoped CE does NOT apply to permanent quest 4000801, applies on event_main_or_raid", () => {
  const mash = mkSvt(800100, 0);
  const sMap = new Map([[800100, mash]]);
  const floodCe = {
    id: 9408810,
    collectionNo: 2100,
    name: "越过大洪水",
    rarity: 5,
    cost: 12,
    face: "",
    detail: "",
    isEventLimited: true,
    isServantBondCe: false,
    isBondCe: true,
    bonusType: "universal",
    baseBonusValue: 0.3,
    bonusValue: 0.35,
    supportBonus: 0,
    flatBonus: 0,
    bondTarget: "pt_all",
    bondEventId: 80559,
    bondSupportInvalid: false,
    bondRules: [
      {
        baseValue: 0.3,
        mlbValue: 0.35,
        supportBaseValue: 0,
        supportMlbValue: 0,
        baseFlatBonus: 0,
        mlbFlatBonus: 0,
        target: "pt_all",
        eventId: 80559,
        isEventLimited: true,
        supportInvalid: false,
        equipperTraits: [],
        triggerTraitGroups: [],
        questScope: "event_main_or_raid",
      },
    ],
    triggerTraitGroups: [],
    effectTags: ["bond_up"],
    initialNp: 0,
  };
  const cMap = new Map([[9408810, floodCe]]);
  const ev80559 = { eventId: 80559, name: "失落的创世", bonuses: [] };
  const team = [
    mkSlot(0, { svtId: 800100, ceId: 9408810, ceMlb: true }),
    mkSlot(1),
    mkSlot(2),
    mkSlot(3),
    mkSlot(4),
    mkSlot(5),
  ];

  // Permanent free quest 4000801 (base 3164) -> must NOT trigger event CE -> 3796
  const rPerm = evaluateTeamBond(team, 3164, 0, sMap, cMap, ev80559, {
    questContext: { questId: 4000801, questCategory: "free", eventQuestScope: "event_free" },
  });
  assert.equal(rPerm.slots[0].bondPoints, 3796);
  assert.equal(rPerm.slots[0].ceEvaluations.ce1?.inactiveReason, "非活动关卡·未计入");

  // Event main/raid scenario (same base 3164) -> triggers +35% -> 5124
  const rMainRaid = evaluateTeamBond(team, 3164, 0, sMap, cMap, ev80559, {
    questContext: { questId: null, questCategory: "event", eventQuestScope: "event_main_or_raid" },
  });
  assert.equal(rMainRaid.slots[0].bondPoints, 5124);
});

test("v0.7.2-R08: Alias fixes for Andersen/Nursery Rhyme, Koyan Light/Dark, and Jalter vs Jeanne", () => {
  const nursery = { ...mkSvt(500400).master, name: "童谣", cnName: "童谣" };
  const andersen = { ...mkSvt(500500).master, name: "汉斯·克里斯蒂安·安徒生", cnName: "汉斯·克里斯蒂安·安徒生" };
  assert.equal(matchesServantSearch(andersen, "安日天"), true);
  assert.equal(matchesServantSearch(nursery, "安日天"), false);
  assert.equal(matchesServantSearch(nursery, "安徒生"), false);

  const koyanLight = { ...mkSvt(604200).master, name: "光之高扬斯卡娅", cnName: "光之高扬斯卡娅" };
  const koyanDark = { ...mkSvt(2500900).master, name: "暗之高扬斯卡娅", cnName: "暗之高扬斯卡娅" };
  assert.equal(matchesServantSearch(koyanLight, "杀狐"), true);
  assert.equal(matchesServantSearch(koyanDark, "杀狐"), false);
  assert.equal(matchesServantSearch(koyanDark, "暗狐"), true);
  assert.equal(matchesServantSearch(koyanLight, "暗狐"), false);

  const jeanne = { ...mkSvt(900100).master, name: "贞德", cnName: "贞德" };
  const jalter = { ...mkSvt(1100300).master, name: "贞德〔Alter〕", cnName: "贞德〔Alter〕" };
  assert.equal(matchesServantSearch(jalter, "黑贞德"), true);
  assert.equal(matchesServantSearch(jeanne, "黑贞德"), false);
});

test("v0.7.2-R11 & R12: Slot CE labels reflect actual slot effect and 20% badge counts max single-stage overlap", () => {
  // R11 case 1: Own MLB Teatime shows "+5%" (NOT "助战+15%"); Support MLB Teatime shows "助战+15%"
  const teatime = {
    id: 9403580,
    collectionNo: 912,
    name: "迦勒底午茶时光",
    rarity: 5,
    cost: 12,
    face: "",
    detail: "",
    isEventLimited: false,
    isServantBondCe: false,
    isBondCe: true,
    bonusType: "universal",
    baseBonusValue: 0.01,
    bonusValue: 0.05,
    baseSupportBonus: 0.03,
    supportBonus: 0.15,
    flatBonus: 0,
    triggerTraitGroups: [],
    effectTags: ["bond_up"],
    initialNp: 0,
  };
  const cMap = new Map([[9403580, teatime]]);
  const rOwnTea = evaluateTeamBond(
    [mkSlot(0, { svtId: 1, ceId: 9403580, ceMlb: true }), mkSlot(1), mkSlot(2), mkSlot(3), mkSlot(4), mkSlot(5)],
    1000,
    0,
    svtMap,
    cMap,
    null
  );
  assert.equal(rOwnTea.slots[0].bondPoints, 1260);
  assert.equal(rOwnTea.slots[0].ceEvaluations.ce1?.effectiveBonusText, "+5%");

  const rSupTea = evaluateTeamBond(
    [mkSlot(0, { svtId: 1 }), mkSlot(1), mkSlot(2, { isSupport: true, ceId: 9403580, ceMlb: true }), mkSlot(3), mkSlot(4), mkSlot(5)],
    1000,
    0,
    svtMap,
    cMap,
    null
  );
  assert.equal(rSupTea.slots[2].ceEvaluations.ce1?.effectiveBonusText, "助战+15%");

  // R12: Servant with 4 matching CEs across mutually exclusive stages, max 3 on a single stage
  const multiStageSvt = {
    ...mkSvt(306000).master,
    stageTraits: [
      { label: "初始~二破", traits: ["a", "b", "c"] },
      { label: "三破", traits: ["a", "b", "d"] },
    ],
  };
  const ces4 = ["a", "b", "c", "d"].map((t, i) => ({
    ...teatime,
    id: 9408100 + i,
    bonusType: "trait",
    bonusValue: 0.2,
    supportBonus: 0,
    triggerTraitGroups: [[t]],
  }));
  assert.equal(computeMaxSingleStageCeCount(multiStageSvt, ces4), 3);
});

test("Batch 2: Support-slot servant (including double-support duplicate & max15) excludes own Cost, max15 aura, and bond totals", () => {
  const castoria = mkSvt(504500, 16, "active", 1000, 30);
  const max15Friend = mkSvt(604200, 16, "max15", 0, 0);
  const backSvt = mkSvt(2, 12, "active", 5000, 30);
  const sMap = new Map([
    [504500, castoria],
    [604200, max15Friend],
    [2, backSvt],
  ]);

  const teatime = {
    id: 9403580,
    collectionNo: 912,
    name: "迦勒底午茶时光",
    rarity: 5,
    cost: 12,
    face: "",
    detail: "",
    isEventLimited: false,
    isServantBondCe: false,
    isBondCe: true,
    bonusType: "universal",
    baseBonusValue: 0.01,
    bonusValue: 0.05,
    baseSupportBonus: 0.03,
    supportBonus: 0.15,
    flatBonus: 0,
    triggerTraitGroups: [],
    effectTags: ["bond_up"],
    initialNp: 0,
  };
  const cMap = new Map([
    [9400001, ceMap.get(9400001)],
    [9403580, teatime],
  ]);

  // Double-Castoria combo: Own slot 0 = Castoria (16C) + Lunchtime (12C),
  // Support slot 2 = Castoria (16C, MUST BE 0C) + Teatime (12C, MUST BE 0C),
  // Own slot 3 (back) = backSvt (12C)
  const rDouble = evaluateTeamBond(
    [
      mkSlot(0, { svtId: 504500, ceId: 9400001, ceMlb: true }),
      mkSlot(1),
      mkSlot(2, { isSupport: true, svtId: 504500, ceId: 9403580, ceMlb: true }),
      mkSlot(3, { svtId: 2 }),
      mkSlot(4),
      mkSlot(5),
    ],
    1000,
    0,
    sMap,
    cMap,
    null
  );

  // Cost: ONLY own slots count -> 16 + 12 + 12 = 40 (NOT 68!)
  assert.equal(rDouble.costUsed, 40);
  // Support slot earns 0 own bond and does not enter totalBondPoints / avgOwnBondPoints
  assert.equal(rDouble.slots[2].isSupport, true);
  assert.equal(rDouble.slots[2].svtId, 504500);
  assert.equal(rDouble.slots[2].bondPoints, 0);
  assert.equal(rDouble.slots[2].totalMultiplier, 0);
  // Front own Castoria: floor(1000 * 1.24) = 1240, inner = 1 + 0.10 + 0.15 = 1.25 -> 1550
  assert.equal(rDouble.slots[0].bondPoints, 1550);
  // Back own svt: floor(1000 * 1.04) = 1040, inner = 1.25 -> 1300
  assert.equal(rDouble.slots[3].bondPoints, 1300);
  assert.equal(rDouble.totalBondPoints, 1550 + 1300);
  assert.equal(rDouble.avgOwnBondPoints, Math.round((1550 + 1300) / 2));

  // Placing a servant that is max15 in the player's own box into the Support slot
  // MUST NOT add Cost or grant +25% maxBond15Count
  const rMax15Sup = evaluateTeamBond(
    [
      mkSlot(0, { svtId: 504500 }),
      mkSlot(1),
      mkSlot(2, { isSupport: true, svtId: 604200 }),
      mkSlot(3),
      mkSlot(4),
      mkSlot(5),
    ],
    1000,
    0,
    sMap,
    cMap,
    null
  );
  assert.equal(rMax15Sup.costUsed, 16);
  assert.equal(rMax15Sup.maxBond15Count, 0);
  assert.equal(rMax15Sup.slots[0].bondPoints, 1240);
  assert.equal(rMax15Sup.slots[2].bondPoints, 0);
  assert.equal(rMax15Sup.totalBondPoints, 1240);
  assert.equal(rMax15Sup.avgOwnBondPoints, 1240);
});

test("Batch 2: applyServantDropToSlots enforces own uniqueness, allows support duplicate, and preserves CEs/isGrand", () => {
  const initial = [
    mkSlot(0, { svtId: 1, ceId: 9400001, isGrand: true, secondCeId: 9407110, grandBondCeMode: "np50" }),
    mkSlot(1, { svtId: 2, ceId: 9407110 }),
    mkSlot(2, { isSupport: true, svtId: null, ceId: 9400001 }),
    mkSlot(3),
    mkSlot(4),
    mkSlot(5),
  ];

  // Drop svt 1 onto Support slot 2 -> allowed alongside own slot 0 (double support!), preserves support CE
  const withSupDup = applyServantDropToSlots(initial, 1, 2);
  assert.equal(withSupDup[0].svtId, 1);
  assert.equal(withSupDup[2].svtId, 1);
  assert.equal(withSupDup[2].ceId, 9400001);
  assert.equal(withSupDup[2].isSupport, true);

  // Drop svt 1 onto own slot 1 -> clears own slot 0 svtId, keeps slot 0's CEs & isGrand untouched, and keeps support slot 2 untouched!
  const movedOwn = applyServantDropToSlots(withSupDup, 1, 1);
  assert.equal(movedOwn[0].svtId, null);
  assert.equal(movedOwn[0].ceId, 9400001);
  assert.equal(movedOwn[0].secondCeId, 9407110);
  assert.equal(movedOwn[0].isGrand, true);
  assert.equal(movedOwn[0].grandBondCeMode, "np50");
  assert.equal(movedOwn[1].svtId, 1);
  assert.equal(movedOwn[1].ceId, 9407110);
  assert.equal(movedOwn[2].svtId, 1);
});

test("Batch 2: swapTeamServantsOnly swaps ONLY svtId while keeping CEs, isGrand, isSupport, and bonuses on original slots", () => {
  const initial = [
    mkSlot(0, {
      svtId: 1,
      ceId: 9400001,
      ceMlb: true,
      secondCeId: 9407110,
      secondCeMlb: false,
      isGrand: true,
      grandBondCeMode: "original",
      personalBonus: 0.2,
      auraBonus: 0.1,
    }),
    mkSlot(1, {
      svtId: 2,
      ceId: 9407110,
      ceMlb: false,
      isGrand: false,
      grandBondCeMode: "none",
      personalBonus: 0.5,
      auraBonus: 0,
    }),
    mkSlot(2, { isSupport: true, svtId: 1, ceId: 9400001, ceMlb: true }),
    mkSlot(3),
    mkSlot(4),
    mkSlot(5),
  ];

  // Own <-> Own swap: ONLY svtId swaps; all other fields stay on slot 0 and slot 1!
  const swappedOwn = swapTeamServantsOnly(initial, 0, 1);
  assert.equal(swappedOwn[0].svtId, 2);
  assert.equal(swappedOwn[1].svtId, 1);
  assert.equal(swappedOwn[0].isGrand, true);
  assert.equal(swappedOwn[0].ceId, 9400001);
  assert.equal(swappedOwn[0].secondCeId, 9407110);
  assert.equal(swappedOwn[0].grandBondCeMode, "original");
  assert.equal(swappedOwn[0].personalBonus, 0.2);
  assert.equal(swappedOwn[0].auraBonus, 0.1);
  assert.equal(swappedOwn[1].isGrand, false);
  assert.equal(swappedOwn[1].ceId, 9407110);
  assert.equal(swappedOwn[1].personalBonus, 0.5);

  // Support (svt 1) <-> Own slot 1 (svt 2) while Own slot 0 already has svt 1:
  // Slot 1 receives svt 1, Support receives svt 2, and Own slot 0's duplicate svt 1 is cleared cleanly
  // while keeping slot 0's isGrand/CEs and slot 2's isSupport/CE untouched!
  const swappedSup = swapTeamServantsOnly(initial, 2, 1);
  assert.equal(swappedSup[2].isSupport, true);
  assert.equal(swappedSup[2].svtId, 2);
  assert.equal(swappedSup[2].ceId, 9400001);
  assert.equal(swappedSup[1].isSupport, false);
  assert.equal(swappedSup[1].svtId, 1);
  assert.equal(swappedSup[1].ceId, 9407110);
  assert.equal(swappedSup[0].svtId, null);
  assert.equal(swappedSup[0].isGrand, true);
  assert.equal(swappedSup[0].ceId, 9400001);
});

test("Batch 3: Server progress mode CN vs JP projection & filtering (Olga Marie hasCostume, JP upgrades, jp_only filtering)", () => {
  const olgaMarie = {
    ...mkSvt(4000100).master,
    name: "Ｕ－奥尔加玛丽",
    cnName: "Ｕ－奥尔加玛丽",
    serverStatus: "cn",
    hasUpcomingCnContent: true,
    hasCostume: false,
    traits: ["female", "humanoid", "alignmentLawful"],
    stageTraits: [
      { label: "初始/一破/二破/三破", traits: ["female", "humanoid", "alignmentLawful"] },
    ],
    selfNpCharge: 50,
    conditionalSelfNpCharge: 50,
    conditionalSelfNpHint: "",
    jpTraits: ["female", "humanoid", "alignmentLawful", "hasCostume"],
    jpStageTraits: [
      { label: "初始/一破/二破/三破", traits: ["female", "humanoid", "alignmentLawful"] },
      { label: "简易灵衣：地球总统", traits: ["female", "humanoid", "alignmentLawful", "hasCostume"] },
    ],
    jpSelfNpCharge: 50,
    jpConditionalSelfNpCharge: 100,
    jpConditionalChargeHint: "3破强化后自充100%",
    jpBuffTags: [
      {
        category: "np_charge",
        label: "自充100%",
        source: "skill",
        target: "self",
        skillNum: 1,
        skillName: "强化技能",
        valueText: "100%",
      },
    ],
    jpNpForms: [
      {
        id: 4000102,
        name: "日服强化宝具",
        card: "buster",
        targetType: "aoe",
        isStrengthened: true,
        specialTargets: [{ key: "threatToHumanity", label: "人类威胁", kind: "np_damage" }],
        npDamageValues: [4000],
        specialOcValues: [1500],
      },
    ],
    jpSkillSpecialTargets: [{ key: "divine", label: "神性", kind: "skill_buff" }],
  };

  const jpOnlySvt = {
    ...mkSvt(106500).master,
    name: "罗格里斯卿",
    cnName: "罗格里斯卿",
    serverStatus: "jp_only",
    traits: ["male", "saber"],
    selfNpCharge: 30,
    jpSelfNpCharge: 50,
  };

  const plainCnSvt = {
    ...mkSvt(100100).master,
    name: "阿尔托莉雅",
    cnName: "阿尔托莉雅",
    serverStatus: "cn",
    traits: ["female", "king"],
    selfNpCharge: 30,
  };

  // CN mode: Olga Marie does NOT match hasCostume, returns original reference, hides jp_only servant
  assert.equal(projectServantForProgressMode(olgaMarie, "cn"), olgaMarie);
  assert.equal(
    evaluateServantTraitMatch(projectServantForProgressMode(olgaMarie, "cn"), [["hasCostume"]]).matched,
    false
  );
  const cnServants = filterServantsForProgressMode([olgaMarie, jpOnlySvt, plainCnSvt], "cn");
  assert.deepEqual(
    cnServants.map((s) => s.id),
    [4000100, 100100]
  );

  // JP mode: includes jp_only servant and projects Olga Marie with hasCostume + JP shadow fields
  const jpServants = filterServantsForProgressMode([olgaMarie, jpOnlySvt, plainCnSvt], "jp");
  assert.deepEqual(
    jpServants.map((s) => s.id),
    [4000100, 106500, 100100]
  );
  const olgaJp = jpServants[0];
  assert.equal(olgaJp.hasCostume, true);
  assert.equal(
    evaluateServantTraitMatch(olgaJp, [["hasCostume"]]).matched,
    true
  );
  assert.equal(
    evaluateServantTraitMatch(olgaJp, [["hasCostume"]]).isConditionalStage,
    true
  );
  assert.equal(olgaJp.conditionalSelfNpCharge, 100);
  assert.equal(olgaJp.conditionalSelfNpHint, "3破强化后自充100%");
  assert.equal(olgaJp.buffTags.length, 1);
  assert.equal(olgaJp.npForms?.[0].id, 4000102);
  assert.equal(olgaJp.skillSpecialTargets?.[0].key, "divine");
  // JP-only servant picks up jpSelfNpCharge
  assert.equal(jpServants[1].selfNpCharge, 50);
  // Plain CN servant without JP upgrades keeps its CN fields intact
  assert.equal(jpServants[2].selfNpCharge, 30);
  assert.deepEqual(jpServants[2].traits, ["female", "king"]);

  // Equip filtering: hides jp_only in CN mode, shows all in JP mode
  const cnCe = { ...ceMap.get(9400001), serverStatus: "cn" };
  const jpCe = {
    ...ceMap.get(9400001),
    id: 9409210,
    name: "记忆的大图书馆",
    serverStatus: "jp_only",
  };
  assert.deepEqual(
    filterEquipsForProgressMode([cnCe, jpCe], "cn").map((e) => e.id),
    [9400001]
  );
  assert.deepEqual(
    filterEquipsForProgressMode([cnCe, jpCe], "jp").map((e) => e.id),
    [9400001, 9409210]
  );
});

test("OFFICIAL_CLASS_ORDER matches in-game 5x3 order and getGrandQuestClasses maps EX1/EX2 accurately", () => {
  assert.deepEqual([...OFFICIAL_CLASS_ORDER], [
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
  ]);
  assert.deepEqual(
    getGrandQuestClasses({ category: "grand", warId: 8396, warName: "冠位戴冠战 剑士" }),
    ["saber"]
  );
  assert.deepEqual(
    getGrandQuestClasses({ category: "grand", warId: 8402, warName: "冠位戴冠战 额外职阶Ⅰ" }),
    ["shielder", "ruler", "avenger", "moonCancer"]
  );
  assert.deepEqual(
    getGrandQuestClasses({ category: "grand", warId: 8403, warName: "冠位戴冠战 额外职阶Ⅱ" }),
    ["alterEgo", "foreigner", "pretender", "beast"]
  );
  assert.equal(
    getGrandQuestClasses({ category: "grand", warId: 108, warName: "终局特异点 冠位时间神殿 所罗门" }),
    null
  );
  assert.equal(
    getGrandQuestClasses({ category: "bleached", warId: 400, warName: "白纸化地球" }),
    null
  );
});

test("v0.8.2: Mash Paladin costOverride (0C <-> 16C) affects costUsed and moves with servant swap", () => {
  const mash = mkSvt(800100, 0);
  const saber = mkSvt(100100, 16);
  const map = new Map([
    [800100, mash],
    [100100, saber],
  ]);

  const baseSlots = [
    mkSlot(0, { svtId: 800100 }),
    mkSlot(1, { svtId: 100100 }),
    mkSlot(2, { isSupport: true }),
    mkSlot(3),
    mkSlot(4),
    mkSlot(5),
  ];
  assert.equal(evaluateTeamBond(baseSlots, 1000, 0, map, ceMap, null).costUsed, 16);

  // Switch Mash to Paladin (16 Cost)
  const paladinSlots = baseSlots.map((s) =>
    s.position === 0 ? { ...s, costOverride: 16 } : s
  );
  assert.equal(evaluateTeamBond(paladinSlots, 1000, 0, map, ceMap, null).costUsed, 32);

  // Swapping servant rows moves costOverride together with Mash
  const swapped = swapTeamServantsOnly(paladinSlots, 0, 1);
  assert.equal(swapped[0].svtId, 100100);
  assert.equal(swapped[0].costOverride, undefined);
  assert.equal(swapped[1].svtId, 800100);
  assert.equal(swapped[1].costOverride, 16);
  assert.equal(evaluateTeamBond(swapped, 1000, 0, map, ceMap, null).costUsed, 32);
});

test("v0.8.2 feedback batch: commemorative CE cover priority, official class labels, and servantName placeholder cleanup", () => {
  const portraits = [
    { id: 9401060, collectionNo: 108, name: "英灵肖像：大流士三世", face: "darius.png", bondTarget: "self" },
    { id: 9401070, collectionNo: 109, name: "英灵肖像：阿尔托莉雅", face: "artoria.png", bondTarget: "pt_all" },
    { id: 9401080, collectionNo: 110, name: "英灵肖像：贞德", face: "jeanne.png", bondTarget: "pt_all" },
  ];
  const holdings = new Map([
    [9401070, { ceId: 9401070, warehouseTotal: 1, warehouseMlb: 1, warehouseLoose: 0, warehouseLocked: 1, storageTotal: 0, storageMlb: 0, storageLoose: 0, storageLocked: 0, presentBox: 0 }],
  ]);

  // 1. Default owned-first selection picks Artoria (owned) over Darius (first)
  const ownedFirst = collapseCommemorativeCes(portraits, { holdingMap: holdings });
  assert.equal(ownedFirst.length, 1);
  assert.equal(ownedFirst[0].id, 9401070);
  assert.equal(ownedFirst[0].face, "artoria.png");
  assert.equal(ownedFirst[0].name, "英灵肖像（固定+50 占位）");

  // 2. Explicit user preferredId overrides owned-first
  const customCover = collapseCommemorativeCes(portraits, {
    preferredIds: { portrait: 9401080 },
    holdingMap: holdings,
  });
  assert.equal(customCover.length, 1);
  assert.equal(customCover[0].id, 9401080);
  assert.equal(customCover[0].face, "jeanne.png");

  // 3. Official Chinese full class labels & Grand enemy class prefixes
  assert.equal(getClassFullLabel("caster"), "魔术师");
  assert.equal(getClassFullLabel("grandCaster"), "冠位魔术师");
  assert.equal(getClassFullLabel("moonCancer"), "月之癌");
  assert.equal(getClassFullLabel("alterEgo"), "他人格");
  assert.equal(getClassFullLabel("aquaFragment"), "反兽");
  assert.equal(getClassFullLabel("unknown"), "未知职阶");

  // 4. CE detail [servantName ID] placeholder cleanup
  const mashMap = new Map([
    [800100, { master: { id: 800100, name: "玛修·基列莱特" } }],
  ]);
  assert.equal(
    formatCeDetailText("[servantName 800100](盾兵)装备时", mashMap),
    "玛修·基列莱特(盾兵)装备时"
  );
});

test("v0.8.2 I19: Temporary Dreamfire preview unlocks bond calculation for capped 10~14 servants only", () => {
  const growth15 = [
    1000, 3000, 6000, 10000, 15000,
    50000, 150000, 350000, 700000, 1500000,
    2590000, 3820000, 5180000, 6680000, 8320000,
  ];
  const capped10 = {
    ...mkSvt(100100, 16, "capped", 0, 30),
    bondRank: 10,
    bondCap: 10,
    bondPoints: 1500000,
    needCurrentCap: 0,
    master: { ...mkSvt(100100, 16).master, bondGrowth: growth15 },
  };
  const active5 = {
    ...mkSvt(200100, 16, "active", 5000, 3),
    bondRank: 5,
    bondCap: 10,
    bondPoints: 15000,
    needCurrentCap: 1485000,
    master: { ...mkSvt(200100, 16).master, bondGrowth: growth15 },
  };
  const max15 = {
    ...mkSvt(300100, 16, "max15", 0, 0),
    bondRank: 15,
    bondCap: 15,
    bondPoints: 8320000,
    needCurrentCap: 0,
    master: { ...mkSvt(300100, 16).master, bondGrowth: growth15 },
  };
  const svtMap = new Map([
    [100100, capped10],
    [200100, active5],
    [300100, max15],
  ]);

  // Without simulateDreamfire: capped10 gets 0, active5 gets 1000 * 1.2 (front) * 1.25 (max15 aura) = 1500
  const baseSlots = [
    mkSlot(0, { svtId: 100100 }),
    mkSlot(1, { svtId: 200100 }),
    mkSlot(2, { isSupport: true }),
    mkSlot(3, { svtId: 300100 }),
    mkSlot(4),
    mkSlot(5),
  ];
  const rOff = evaluateTeamBond(baseSlots, 1000, 0, svtMap, ceMap, null);
  assert.equal(rOff.slots[0].bondPoints, 0);
  assert.equal(rOff.slots[0].simulatedDreamfire, undefined);
  assert.equal(rOff.simulatedDreamfireCount, 0);
  // Frontline support gives +0.04 -> frontBonus=0.24; max15 gives +0.25 -> 1000 * 1.24 = 1240 -> 1240 * 1.25 = 1550
  assert.equal(rOff.slots[1].bondPoints, 1550);
  assert.equal(rOff.totalBondPoints, 1550);
  assert.equal(rOff.avgOwnBondPoints, 1550);

  // Enable simulateDreamfire on capped10 (and try passing it on max15 too -> max15 must stay 0!)
  const simSlots = baseSlots.map((s) =>
    s.position === 0 || s.position === 3 ? { ...s, simulateDreamfire: true } : s
  );
  const rOn = evaluateTeamBond(simSlots, 1000, 0, svtMap, ceMap, null);
  assert.equal(rOn.slots[0].bondPoints, 1550);
  assert.equal(rOn.slots[0].simulatedDreamfire, true);
  assert.equal(rOn.slots[0].simulatedNeedNextCap, 1090000);
  assert.equal(rOn.slots[3].bondPoints, 0);
  assert.equal(rOn.slots[3].simulatedDreamfire, undefined);
  assert.equal(rOn.simulatedDreamfireCount, 1);
  assert.equal(rOn.totalBondPoints, 3100);
  assert.equal(rOn.avgOwnBondPoints, 1550);

  // Swapping servant rows moves simulateDreamfire together with the capped servant
  const swapped = swapTeamServantsOnly(simSlots, 0, 1);
  assert.equal(swapped[0].svtId, 200100);
  assert.equal(swapped[0].simulateDreamfire, undefined);
  assert.equal(swapped[1].svtId, 100100);
  assert.equal(swapped[1].simulateDreamfire, true);
});

test("v0.8.4 R08/R09/R10: custom team preserves costOverride, quick toggle clears simulateDreamfire, and owned count ignores filters", () => {
  const mash = mkSvt(800100, 0);
  const cappedA = {
    ...mkSvt(100100, 16, "capped", 0, 30),
    bondRank: 10,
    bondCap: 10,
  };
  const cappedB = {
    ...mkSvt(200100, 16, "capped", 0, 30),
    bondRank: 11,
    bondCap: 11,
  };
  const svtMap = new Map([
    [800100, mash],
    [100100, cappedA],
    [200100, cappedB],
  ]);

  // R08: Loading a saved custom team preserves Mash Paladin costOverride (16) and resets simulateDreamfire
  const savedSlots = [
    mkSlot(0, { svtId: 800100, costOverride: 16 }),
    mkSlot(1, { svtId: 100100, simulateDreamfire: true }),
    mkSlot(2, { isSupport: true }),
    mkSlot(3),
    mkSlot(4),
    mkSlot(5),
  ];
  const hydrated = hydrateCustomTeamSlots(savedSlots);
  assert.equal(hydrated[0].costOverride, 16);
  assert.equal(hydrated[1].simulateDreamfire, undefined);
  assert.equal(evaluateTeamBond(hydrated, 1000, 0, svtMap, ceMap, null).costUsed, 32);

  // R09: Removing cappedA via quick toggle clears simulateDreamfire so adding cappedB does NOT inherit it
  const withDreamfire = [
    mkSlot(0, { svtId: 100100, simulateDreamfire: true }),
    mkSlot(1),
    mkSlot(2, { isSupport: true }),
    mkSlot(3),
    mkSlot(4),
    mkSlot(5),
  ];
  const afterRemove = toggleServantInTeamSlots(withDreamfire, 100100, false);
  assert.equal(afterRemove[0].svtId, null);
  assert.equal(afterRemove[0].simulateDreamfire, undefined);
  const afterAddB = toggleServantInTeamSlots(afterRemove, 200100, false);
  assert.equal(afterAddB[0].svtId, 200100);
  assert.equal(afterAddB[0].simulateDreamfire, undefined);

  // R10: countOwnedUniqueServants deduplicates multiple copies and migrates legacy form IDs
  const mockAccount = {
    ownedServants: [
      { svtId: 100100 },
      { svtId: 100100 }, // duplicate copy
      { svtId: 600700 },
      { svtId: 600710 }, // legacy Hyde -> Jekyll 600700
      { svtId: 800100 },
    ],
  };
  assert.equal(countOwnedUniqueServants(mockAccount), 3);
  assert.equal(countOwnedUniqueServants(null), 0);
});

test("Offline FGO JP -> CN effect translator handles skills, NPs, and CEs while leaving CN untouched", () => {
  // CN text untouched
  const cnText = "自身的Arts指令卡性能提升10% & 以NP已达50%的状态开始战斗[最大解放]";
  assert.equal(hasJapaneseKana(cnText), false);
  assert.equal(translateFgoJpEffect(cnText), cnText);

  // JP CE effect
  const jpCe =
    "自身のArtsカード性能を10%アップ＆NPを50%チャージした状態でバトルを開始する[最大解放]";
  assert.equal(hasJapaneseKana(jpCe), true);
  const translatedCe = translateFgoJpEffect(jpCe);
  assert.ok(translatedCe.includes("蓝卡性能提升10%"), translatedCe);
  assert.ok(translatedCe.includes("以NP已达50%的状态开始战斗"), translatedCe);

  // JP Bond CE & Drop CE effects (must reorder value + verb cleanly with ZERO leftover kana!)
  const jpBondCe =
    "クエストクリア時に得られる絆ポイントを20%増やす＆〔人類の脅威〕特攻状態を付与";
  const translatedBond = translateFgoJpEffect(jpBondCe);
  assert.ok(translatedBond.includes("关卡通关时获得的羁绊点数增加20%"), translatedBond);
  assert.ok(translatedBond.includes("〔人类威胁〕"), translatedBond);
  assert.equal(hasJapaneseKana(translatedBond), false, `Leftover kana: ${translatedBond}`);

  const jpDropCe = "イベントアイテムのドロップ獲得数を2個増やす＆〔シャドウサーヴァント〕特攻";
  const translatedDrop = translateFgoJpEffect(jpDropCe);
  assert.ok(translatedDrop.includes("掉落获得数增加2个"), translatedDrop);
  assert.ok(translatedDrop.includes("〔影从者〕"), translatedDrop);
  assert.equal(hasJapaneseKana(translatedDrop), false, `Leftover kana: ${translatedDrop}`);

  // JP NP description
  const jpNp =
    "敵全体に強力な〔神性〕特攻攻撃＜オーバーチャージで特攻威力アップ＞＆味方全体の攻撃力をアップ(3ターン)";
  const translatedNp = translateFgoJpEffect(jpNp);
  assert.ok(translatedNp.includes("敌方全体"), translatedNp);
  assert.ok(translatedNp.includes("特攻攻击"), translatedNp);
  assert.ok(translatedNp.includes("<OC时特攻威力提升>"), translatedNp);
  assert.ok(translatedNp.includes("3回合"), translatedNp);
  assert.equal(hasJapaneseKana(translatedNp), false, `Leftover kana: ${translatedNp}`);
});

test("Bond Optimizer: Cost cap with Heroic Spirit Portrait (+50/5C), Grand 0C slot, combat CE preservation, reposition & position lock", () => {
  const mkEnriched = (id, name, cost, traits, bondCategory = "active") => ({
    master: {
      id,
      collectionNo: id,
      name,
      cnName: name,
      className: "saber",
      rarity: cost >= 16 ? 5 : 4,
      cost,
      face: "",
      bondGrowth: [],
      traits,
      hasCostume: false,
      buffTags: [],
      bondAuraBonus: 0,
      bondEquipId: null,
      bondEquipName: "",
      bondEquipDetail: "",
      bondEquipFace: "",
    },
    owned: true,
    bondCategory,
    bondRank: bondCategory === "max15" ? 15 : 5,
    bondMaxRank: bondCategory === "max15" ? 15 : 10,
    currentBond: 0,
    needNextLv: 1000,
    needCurrentCap: 10000,
    needBond15: 100000,
    nextLevelSqReward: 0,
    isInGameGrand: false,
  });

  const svtMap = new Map([
    [1, mkEnriched(1, "主手A", 16, ["lawful", "good"], "active")],
    [2, mkEnriched(2, "满绊拐B", 16, ["chaotic"], "max15")],
    [3, mkEnriched(3, "副手C", 16, ["lawful", "good"], "active")],
    [4, mkEnriched(4, "挂件D", 16, ["lawful"], "active")],
    [5, mkEnriched(5, "蹭绊E", 16, ["good"], "active")],
  ]);

  const blackGrail = {
    id: 9400010,
    collectionNo: 1,
    name: "黑之圣杯",
    rarity: 5,
    cost: 12,
    face: "",
    detail: "宝具威力提升80%",
    isEventLimited: false,
    isServantBondCe: false,
    isBondCe: false,
    bonusType: "none",
    bonusValue: 0,
    supportBonus: 0,
    flatBonus: 0,
    bondTarget: "self",
    triggerTraitGroups: [],
    effectTags: [],
    initialNp: 0,
  };
  const lunchtime = {
    id: 9402000,
    collectionNo: 200,
    name: "迦勒底午餐时光",
    rarity: 5,
    cost: 12,
    face: "",
    detail: "",
    isEventLimited: false,
    isServantBondCe: false,
    isBondCe: true,
    bonusType: "universal",
    baseBonusValue: 0.02,
    bonusValue: 0.1,
    baseSupportBonus: 0,
    supportBonus: 0,
    flatBonus: 0,
    bondTarget: "pt_all",
    triggerTraitGroups: [],
    effectTags: [],
    initialNp: 0,
  };
  const teatime = {
    id: 9403000,
    collectionNo: 300,
    name: "迦勒底下午茶时光",
    rarity: 5,
    cost: 12,
    face: "",
    detail: "",
    isEventLimited: false,
    isServantBondCe: false,
    isBondCe: true,
    bonusType: "support_only",
    baseBonusValue: 0.01,
    bonusValue: 0.05,
    baseSupportBonus: 0.05,
    supportBonus: 0.15,
    flatBonus: 0,
    bondTarget: "pt_all",
    triggerTraitGroups: [],
    effectTags: [],
    initialNp: 0,
  };
  const traitLawful = {
    id: 9404001,
    collectionNo: 401,
    name: "秩序20礼装",
    rarity: 5,
    cost: 12,
    face: "",
    detail: "",
    isEventLimited: false,
    isServantBondCe: false,
    isBondCe: true,
    bonusType: "trait",
    baseBonusValue: 0.05,
    bonusValue: 0.2,
    supportBonus: 0,
    flatBonus: 0,
    bondTarget: "pt_all",
    triggerTraitGroups: [["lawful"]],
    effectTags: [],
    initialNp: 0,
  };
  const traitGood = {
    id: 9404002,
    collectionNo: 402,
    name: "善20礼装",
    rarity: 5,
    cost: 12,
    face: "",
    detail: "",
    isEventLimited: false,
    isServantBondCe: false,
    isBondCe: true,
    bonusType: "trait",
    baseBonusValue: 0.05,
    bonusValue: 0.2,
    supportBonus: 0,
    flatBonus: 0,
    bondTarget: "pt_all",
    triggerTraitGroups: [["good"]],
    effectTags: [],
    initialNp: 0,
  };
  const portrait = {
    id: 9401060,
    collectionNo: 108,
    name: "英灵肖像：大流士三世",
    rarity: 4,
    cost: 5,
    face: "",
    detail: "",
    isEventLimited: false,
    isServantBondCe: false,
    isBondCe: true,
    bonusType: "universal",
    bonusValue: 0,
    supportBonus: 0,
    flatBonus: 50,
    baseFlatBonus: 50,
    bondTarget: "self",
    triggerTraitGroups: [],
    effectTags: [],
    initialNp: 0,
  };
  const equips = [blackGrail, lunchtime, teatime, traitLawful, traitGood, portrait];

  // Tight Cost: 5*16=80 + Black Grail (12) = 92; costMax=110 -> remaining budget = 18C!
  // Slot 0 is Grand (so ce2 is 0 Cost!), plus 18C fits 1x C12 + 1x C5 Portrait = 17C <= 18C!
  const slots = [
    mkSlot(0, { svtId: 1, isGrand: true, ceId: blackGrail.id, ceMlb: true }),
    mkSlot(1, { svtId: 2 }), // max15 in front!
    mkSlot(2, { isSupport: true, isGrand: true }), // Grand support fixed at pos 2!
    mkSlot(3, { svtId: 3 }), // active lawful+good in back
    mkSlot(4, { svtId: 4 }),
    mkSlot(5, { svtId: 5 }),
  ];

  // 1) Without reposition: keeps Black Grail, uses Grand 0C slot + 1x C12 + 1x C5 Portrait, total Cost <= 110
  const resNoMove = optimizeTeamBondCes({
    slots,
    baseBond: 1000,
    activityBonus: 0,
    servantMap: svtMap,
    equips,
    costMax: 110,
    allowReposition: false,
    keepNonBondCes: true,
    useOwnedOnly: false,
  });
  assert.equal(resNoMove.supportMode, "grand");
  assert.equal(resNoMove.optimizedOwnSlots[0].ceId, blackGrail.id, "Black Grail must be preserved");
  assert.ok(resNoMove.optimizedOwnSlots[0].secondCeId, "Grand 0C slot must be filled");
  assert.ok(resNoMove.ownOnlyEvaluation.costUsed <= 110, `Cost exceeded: ${resNoMove.ownOnlyEvaluation.costUsed}`);
  const ownCeIds = resNoMove.optimizedOwnSlots
    .filter((s) => !s.isSupport)
    .flatMap((s) => [s.ceId, s.isGrand ? s.secondCeId : null])
    .filter(Boolean);
  assert.ok(ownCeIds.includes(portrait.id), "Should use 5C Heroic Spirit Portrait to fill tight remaining Cost");
  // Grand support recommendations: 3 stratified tiers (best double-20%, Teatime + 20%, Teatime + Lunchtime)
  assert.equal(resNoMove.recommendations.length, 3);
  assert.equal(resNoMove.recommendations[0].diffFromBest, 0);
  assert.ok(
    resNoMove.recommendations.some(
      (r) =>
        (r.supportCe1?.id === teatime.id && r.supportCe2?.id === lunchtime.id) ||
        (r.supportCe1?.id === lunchtime.id && r.supportCe2?.id === teatime.id)
    ),
    "Grand support must include practical Teatime + Lunchtime staple tier"
  );
  // Never label Portrait as easy-to-find
  for (const r of resNoMove.recommendations) {
    if (r.supportCe1?.id === portrait.id || r.supportCe2?.id === portrait.id) {
      assert.ok(!r.tierLabel.includes("易刷"));
    }
  }

  // 2) With reposition enabled: max15 servant 2 moves to back, earning servant 3 moves to front; support stays at pos 2!
  const resMove = optimizeTeamBondCes({
    slots,
    baseBond: 1000,
    activityBonus: 0,
    servantMap: svtMap,
    equips,
    costMax: 110,
    allowReposition: true,
    lockedPositions: [],
    keepNonBondCes: true,
    useOwnedOnly: false,
  });
  assert.equal(resMove.optimizedOwnSlots[2].isSupport, true, "Support slot must never move");
  assert.ok(
    resMove.ownOnlyEvaluation.totalBondPoints > resNoMove.ownOnlyEvaluation.totalBondPoints,
    "Moving active servant to front instead of max15 must strictly increase bond"
  );
  const posOfMax15 = resMove.optimizedOwnSlots.findIndex((s) => s.svtId === 2);
  assert.ok(posOfMax15 >= 3, "max15 servant should move to back row");

  // 3) With position 1 (max15) explicitly LOCKED: max15 must stay at pos 1!
  const resLocked = optimizeTeamBondCes({
    slots,
    baseBond: 1000,
    activityBonus: 0,
    servantMap: svtMap,
    equips,
    costMax: 110,
    allowReposition: true,
    lockedPositions: [1],
    keepNonBondCes: true,
    useOwnedOnly: false,
  });
  assert.equal(resLocked.optimizedOwnSlots[1].svtId, 2, "Locked slot 1 must stay in place");
});

test("Bond Optimizer Special Cases: 5 disjoint traits, 6 own servants (no support), and incomplete team with empty slots", () => {
  const mkSvt = (id, trait) => ({
    master: {
      id,
      collectionNo: id,
      name: `从者${id}`,
      cnName: `从者${id}`,
      className: "archer",
      rarity: 4,
      cost: 12,
      face: "",
      bondGrowth: [],
      traits: [trait],
      hasCostume: false,
      buffTags: [],
      bondAuraBonus: 0,
      bondEquipId: null,
      bondEquipName: "",
      bondEquipDetail: "",
      bondEquipFace: "",
    },
    owned: true,
    bondCategory: "active",
    bondRank: 5,
    bondMaxRank: 10,
    currentBond: 0,
    needNextLv: 1000,
    needCurrentCap: 10000,
    needBond15: 100000,
    nextLevelSqReward: 0,
    isInGameGrand: false,
  });

  const svtMap = new Map([
    [11, mkSvt(11, "t1")],
    [12, mkSvt(12, "t2")],
    [13, mkSvt(13, "t3")],
    [14, mkSvt(14, "t4")],
    [15, mkSvt(15, "t5")],
    [16, mkSvt(16, "t6")],
  ]);

  const mkTraitCe = (id, trait) => ({
    id,
    collectionNo: id,
    name: `特性${trait}`,
    rarity: 5,
    cost: 12,
    face: "",
    detail: "",
    isEventLimited: false,
    isServantBondCe: false,
    isBondCe: true,
    bonusType: "trait",
    bonusValue: 0.2,
    supportBonus: 0,
    flatBonus: 0,
    bondTarget: "pt_all",
    triggerTraitGroups: [[trait]],
    effectTags: [],
    initialNp: 0,
  });

  const lunchtime = {
    id: 9402000,
    collectionNo: 200,
    name: "迦勒底午餐时光",
    rarity: 5,
    cost: 12,
    face: "",
    detail: "",
    isEventLimited: false,
    isServantBondCe: false,
    isBondCe: true,
    bonusType: "universal",
    bonusValue: 0.1,
    supportBonus: 0,
    flatBonus: 0,
    bondTarget: "pt_all",
    triggerTraitGroups: [],
    effectTags: [],
    initialNp: 0,
  };
  const survey = {
    id: 9402005,
    collectionNo: 205,
    name: "迦勒底调查团",
    rarity: 4,
    cost: 9,
    face: "",
    detail: "",
    isEventLimited: false,
    isServantBondCe: false,
    isBondCe: true,
    bonusType: "universal",
    bonusValue: 0.05,
    supportBonus: 0,
    flatBonus: 0,
    bondTarget: "pt_all",
    triggerTraitGroups: [],
    effectTags: [],
    initialNp: 0,
  };
  const teatime = {
    id: 9403000,
    collectionNo: 300,
    name: "迦勒底下午茶时光",
    rarity: 5,
    cost: 12,
    face: "",
    detail: "",
    isEventLimited: false,
    isServantBondCe: false,
    isBondCe: true,
    bonusType: "support_only",
    bonusValue: 0.05,
    supportBonus: 0.15,
    flatBonus: 0,
    bondTarget: "pt_all",
    triggerTraitGroups: [],
    effectTags: [],
    initialNp: 0,
  };

  const equips = [
    lunchtime,
    survey,
    teatime,
    mkTraitCe(9405001, "t1"),
    mkTraitCe(9405002, "t2"),
    mkTraitCe(9405003, "t3"),
    mkTraitCe(9405004, "t4"),
    mkTraitCe(9405005, "t5"),
    mkTraitCe(9405006, "t6"),
  ];

  // Case 1: 5 disjoint-trait servants + 1 normal support -> universal Lunchtime (+10%*5=50%) + Survey (+5%*5=25%) + Teatime (+5%*5=25%) beat 1-hit 20%,
  // and remaining 2 slots pick the 2 front-row servants' 20% trait CEs (t1, t2) for +24% each instead of back-row +20%!
  const disjointSlots = [
    mkSlot(0, { svtId: 11 }), // front t1
    mkSlot(1, { svtId: 12 }), // front t2
    mkSlot(2, { isSupport: true }),
    mkSlot(3, { svtId: 13 }), // back t3
    mkSlot(4, { svtId: 14 }), // back t4
    mkSlot(5, { svtId: 15 }), // back t5
  ];
  const resDisjoint = optimizeTeamBondCes({
    slots: disjointSlots,
    baseBond: 1000,
    activityBonus: 0,
    servantMap: svtMap,
    equips,
    costMax: 130,
    allowReposition: false,
    keepNonBondCes: true,
    useOwnedOnly: false,
  });
  const pickedDisjoint = resDisjoint.optimizedOwnSlots
    .filter((s) => !s.isSupport)
    .map((s) => s.ceId);
  assert.ok(pickedDisjoint.includes(lunchtime.id), "Lunchtime must be picked for 5 disjoint servants");
  assert.ok(pickedDisjoint.includes(survey.id), "Universal +5% must beat 1-hit back 20%");
  assert.ok(pickedDisjoint.includes(teatime.id), "Self Teatime +5% must beat 1-hit back 20%");
  assert.ok(pickedDisjoint.includes(9405001), "Front servant t1 20% CE (+240) beats back 20% (+200)");
  assert.ok(pickedDisjoint.includes(9405002), "Front servant t2 20% CE (+240) beats back 20% (+200)");
  assert.equal(resDisjoint.recommendations[0].supportCe1?.id, teatime.id, "Teatime +15%*5 beats any 1-hit 20% on support");

  // Case 2: 6 own servants, NO support slot!
  const sixOwnSlots = [
    mkSlot(0, { svtId: 11 }),
    mkSlot(1, { svtId: 12 }),
    mkSlot(2, { svtId: 13 }),
    mkSlot(3, { svtId: 14 }),
    mkSlot(4, { svtId: 15 }),
    mkSlot(5, { svtId: 16 }),
  ];
  const resSixOwn = optimizeTeamBondCes({
    slots: sixOwnSlots,
    baseBond: 1000,
    activityBonus: 0,
    servantMap: svtMap,
    equips,
    costMax: 150,
    allowReposition: false,
    keepNonBondCes: true,
    useOwnedOnly: false,
  });
  assert.equal(resSixOwn.supportMode, "none");
  assert.equal(resSixOwn.activeOwnServantCount, 6);
  assert.equal(resSixOwn.recommendations.length, 1);
  assert.ok(resSixOwn.ownOnlyEvaluation.costUsed <= 150);
  assert.equal(
    resSixOwn.optimizedOwnSlots.filter((s) => s.ceId !== null).length,
    6,
    "All 6 own slots should receive CEs when Cost allows"
  );

  // Case 3: Incomplete team with 3 empty slots (2 own servants sitting in back row + 1 support in pos 2)
  const sparseSlots = [
    mkSlot(0), // empty front
    mkSlot(1), // empty front
    mkSlot(2, { isSupport: true }),
    mkSlot(3, { svtId: 11 }), // back
    mkSlot(4, { svtId: 12 }), // back
    mkSlot(5), // empty back
  ];
  const resSparseNoMove = optimizeTeamBondCes({
    slots: sparseSlots,
    baseBond: 1000,
    activityBonus: 0,
    servantMap: svtMap,
    equips,
    costMax: 114,
    allowReposition: false,
    keepNonBondCes: true,
    useOwnedOnly: false,
  });
  // Empty slots must NEVER be assigned CEs
  for (const s of resSparseNoMove.optimizedOwnSlots) {
    if (!s.isSupport && !s.svtId) {
      assert.equal(s.ceId, null, "Empty own slot must remain without CE");
    }
  }
  assert.equal(
    resSparseNoMove.optimizedOwnSlots.filter((s) => !s.isSupport && s.ceId !== null).length,
    2
  );

  // With allowReposition: true, both back-row own servants move to front row (0, 1) for +20% outer multiplier!
  const resSparseMove = optimizeTeamBondCes({
    slots: sparseSlots,
    baseBond: 1000,
    activityBonus: 0,
    servantMap: svtMap,
    equips,
    costMax: 114,
    allowReposition: true,
    keepNonBondCes: true,
    useOwnedOnly: false,
  });
  assert.ok(
    resSparseMove.ownOnlyEvaluation.totalBondPoints >
      resSparseNoMove.ownOnlyEvaluation.totalBondPoints,
    "Moving sparse own servants from back to empty front slots must boost bond"
  );
  assert.equal(resSparseMove.optimizedOwnSlots[2].isSupport, true);
  assert.ok(resSparseMove.optimizedOwnSlots[0].svtId !== null);
  assert.ok(resSparseMove.optimizedOwnSlots[1].svtId !== null);
});

test("estimateCandidateServantBond computes exact front & back bond from live team CEs and traits", () => {
  const mkSvt = (id, traits) => ({
    master: {
      id,
      collectionNo: id,
      name: `S${id}`,
      cnName: `S${id}`,
      className: "saber",
      rarity: 5,
      cost: 16,
      face: "",
      bondGrowth: [],
      traits,
      hasCostume: false,
      buffTags: [],
      bondAuraBonus: 0,
      bondEquipId: null,
      bondEquipName: "",
      bondEquipDetail: "",
      bondEquipFace: "",
    },
    owned: true,
    bondCategory: "active",
    bondRank: 5,
    bondMaxRank: 10,
    currentBond: 0,
    needNextLv: 1000,
    needCurrentCap: 10000,
    needBond15: 100000,
    nextLevelSqReward: 0,
    isInGameGrand: false,
  });

  const svtInTeam = mkSvt(1, ["lawful"]);
  const svtMatching = mkSvt(2, ["lawful"]);
  const svtNonMatching = mkSvt(3, ["chaotic"]);
  const svtMap = new Map([
    [1, svtInTeam],
    [2, svtMatching],
    [3, svtNonMatching],
  ]);

  const traitCe = {
    id: 9404001,
    collectionNo: 401,
    name: "秩序20",
    rarity: 5,
    cost: 12,
    face: "",
    detail: "",
    isEventLimited: false,
    isServantBondCe: false,
    isBondCe: true,
    bonusType: "trait",
    bonusValue: 0.2,
    supportBonus: 0,
    flatBonus: 0,
    bondTarget: "pt_all",
    triggerTraitGroups: [["lawful"]],
    effectTags: [],
    initialNp: 0,
  };
  const teatime = {
    id: 9403000,
    collectionNo: 300,
    name: "下午茶",
    rarity: 5,
    cost: 12,
    face: "",
    detail: "",
    isEventLimited: false,
    isServantBondCe: false,
    isBondCe: true,
    bonusType: "support_only",
    bonusValue: 0.05,
    supportBonus: 0.15,
    flatBonus: 0,
    bondTarget: "pt_all",
    triggerTraitGroups: [],
    effectTags: [],
    initialNp: 0,
  };
  const ceMap = new Map([
    [traitCe.id, traitCe],
    [teatime.id, teatime],
  ]);

  const slots = [
    mkSlot(0, { svtId: 1, ceId: traitCe.id, ceMlb: true }),
    mkSlot(1),
    mkSlot(2, { isSupport: true, ceId: teatime.id, ceMlb: true }), // frontline support (+4%)
    mkSlot(3),
    mkSlot(4),
    mkSlot(5),
  ];

  const ev = evaluateTeamBond(slots, 1000, 0, svtMap, ceMap, null);
  assert.equal(ev.partyEnv.hasActiveTeamBonuses, true);

  // Matching candidate: inner = 1 + 0.15(support) + 0.20(trait) = 1.35
  // Front = floor(1000 * 1.24) * 1.35 = 1240 * 1.35 = 1674
  // Back  = floor(1000 * 1.04) * 1.35 = 1040 * 1.35 = 1404
  const estMatch = estimateCandidateServantBond(svtMatching.master, ev.partyEnv, 1000, 0);
  assert.equal(estMatch.frontBond, 1674);
  assert.equal(estMatch.backBond, 1404);
  assert.deepEqual(estMatch.matchedTraitCeNames, ["秩序20"]);

  // Non-matching candidate: inner = 1 + 0.15 = 1.15
  // Front = 1240 * 1.15 = 1426, Back = 1040 * 1.15 = 1196
  const estNoMatch = estimateCandidateServantBond(svtNonMatching.master, ev.partyEnv, 1000, 0);
  assert.equal(estNoMatch.frontBond, 1426);
  assert.equal(estNoMatch.backBond, 1196);
  assert.deepEqual(estNoMatch.matchedTraitCeNames, []);
});

test("Bond Optimizer overflow-aware auto-reposition moves near-cap frontline servant to backline with explanation", () => {
  const mkEnriched = (id, name, needCurrentCap, traits) => ({
    master: {
      id,
      collectionNo: id,
      name,
      className: "caster",
      rarity: 5,
      cost: 16,
      face: "",
      traits,
      bondAuraBonus: 0,
      bondGrowth: [10000, 20000, 30000, 40000, 50000, 60000, 70000, 80000, 90000, 100000],
      stageTraitVariants: [],
    },
    owned: true,
    inStorageOnly: false,
    isInGameGrand: false,
    bestOwned: null,
    bondPoints: 100000 - needCurrentCap,
    bondRank: 9,
    bondExceed: 0,
    bondCap: 10,
    bondCategory: "active",
    needNextLv: needCurrentCap,
    needCurrentCap,
    needMax15: needCurrentCap,
    rankProgress: 0.99,
    nextLevelSqReward: 0,
  });

  // Near-cap servant in front (#0): only needs 400 bond (will overflow heavily in front OR back on baseBond=2000!)
  // Backline servant (#3): needs 50,000 bond (gets +400 real extra bond if moved to front!)
  const nearCapSvt = mkEnriched(101, "玉藻前", 400, ["good", "chaotic"]);
  const frontSafeA = mkEnriched(102, "酒吞童子", 40000, ["evil"]);
  const backFarSvt = mkEnriched(103, "女王梅芙", 50000, ["evil"]);

  const svtMap = new Map([
    [101, nearCapSvt],
    [102, frontSafeA],
    [103, backFarSvt],
  ]);

  const lunchtime = {
    id: 9402000,
    collectionNo: 200,
    name: "迦勒底午餐时光",
    rarity: 5,
    cost: 12,
    face: "",
    detail: "",
    isEventLimited: false,
    isServantBondCe: false,
    isBondCe: true,
    bonusType: "universal",
    bonusValue: 0.1,
    supportBonus: 0,
    flatBonus: 0,
    bondTarget: "pt_all",
    triggerTraitGroups: [],
    effectTags: [],
    initialNp: 0,
  };
  const teatime = {
    id: 9403000,
    collectionNo: 300,
    name: "迦勒底午茶时光",
    rarity: 5,
    cost: 12,
    face: "",
    detail: "",
    isEventLimited: false,
    isServantBondCe: false,
    isBondCe: true,
    bonusType: "support_only",
    bonusValue: 0.05,
    supportBonus: 0.15,
    flatBonus: 0,
    bondTarget: "pt_all",
    triggerTraitGroups: [],
    effectTags: [],
    initialNp: 0,
  };

  const slots = [
    mkSlot(0, { svtId: 101 }), // Front #1: near-cap (400 left)
    mkSlot(1, { svtId: 102 }), // Front #2: 40,000 left
    mkSlot(2, { isSupport: true }), // Front #3: fixed support
    mkSlot(3, { svtId: 103 }), // Back #4: 50,000 left
    mkSlot(4),
    mkSlot(5),
  ];

  const res = optimizeTeamBondCes({
    slots,
    baseBond: 2000,
    activityBonus: 0,
    servantMap: svtMap,
    equips: [lunchtime, teatime],
    costMax: 114,
    allowReposition: true,
    lockedPositions: [],
    keepNonBondCes: true,
    useOwnedOnly: false,
  });

  // Near-cap servant 101 MUST be automatically moved to backline (pos >= 3)
  const topSlots = res.recommendations[0].slots;
  const pos101 = topSlots.findIndex((s) => !s.isSupport && s.svtId === 101);
  const pos103 = topSlots.findIndex((s) => !s.isSupport && s.svtId === 103);
  assert.ok(pos101 >= 3, `Expected near-cap servant 101 moved to backline, got pos ${pos101}`);
  assert.ok(pos103 >= 0 && pos103 < 3, `Expected far-from-cap servant 103 moved to frontline, got pos ${pos103}`);

  // Must produce a clear overflowRepositionNote explaining the move and effective gain saved
  assert.equal(res.overflowRepositionNotes.length, 1);
  assert.equal(res.overflowRepositionNotes[0].svtId, 101);
  assert.equal(res.overflowRepositionNotes[0].remainingCap, 400);
  assert.ok(res.overflowRepositionNotes[0].effectiveGainSaved > 0);
  assert.ok(res.recommendations[0].effectiveOwnBondPoints > res.currentEffectiveBondPoints);

  // Turning off avoidOverflow reverts to pure theoretical totalBondPoints (keeps original layout since theoretical sum ties with 0 moves)
  const resRaw = optimizeTeamBondCes({
    slots,
    baseBond: 2000,
    activityBonus: 0,
    servantMap: svtMap,
    equips: [lunchtime, teatime],
    costMax: 114,
    allowReposition: true,
    lockedPositions: [],
    keepNonBondCes: true,
    useOwnedOnly: false,
    avoidOverflow: false,
  });
  const pos101Raw = resRaw.recommendations[0].slots.findIndex((s) => !s.isSupport && s.svtId === 101);
  assert.equal(pos101Raw, 0);
  assert.equal(resRaw.overflowRepositionNotes.length, 0);

  // Support-inclusive overflow boundary: servant 201 only overflows AFTER adding support Teatime (+15%)
  // baseBond=1100, own Lunchtime (+10%) + frontline support (+4%):
  //   Own-only front = floor(1100*1.24)*1.10 = 1364*1.10 = 1500 (<= 1520, no overflow without support!)
  //   With support Teatime (+15%): front = 1364*1.25 = 1705 (> 1520 -> overflows 185!), back = 1144*1.25 = 1430 (no overflow!)
  const borderSvt = mkEnriched(201, "临界从者", 1520, []);
  const borderMap = new Map([
    [201, borderSvt],
    [102, frontSafeA],
    [103, backFarSvt],
  ]);
  const borderSlots = [
    mkSlot(0, { svtId: 201 }),
    mkSlot(1, { svtId: 102 }),
    mkSlot(2, { isSupport: true }),
    mkSlot(3, { svtId: 103 }),
    mkSlot(4),
    mkSlot(5),
  ];
  const resBorder = optimizeTeamBondCes({
    slots: borderSlots,
    baseBond: 1100,
    activityBonus: 0,
    servantMap: borderMap,
    equips: [lunchtime, teatime],
    costMax: 114,
    allowReposition: true,
    lockedPositions: [],
    keepNonBondCes: true,
    useOwnedOnly: false,
    avoidOverflow: true,
  });
  const pos201 = resBorder.recommendations[0].slots.findIndex((s) => !s.isSupport && s.svtId === 201);
  assert.ok(pos201 >= 3, `Expected support-triggered borderline servant 201 moved to backline, got pos ${pos201}`);
  assert.equal(resBorder.overflowRepositionNotes.length, 1);
});

test("stepBaseBondTier steps cleanly across canonical FGO quest base bond tiers", () => {
  assert.equal(stepBaseBondTier(215, 1).bond, 265);
  assert.equal(stepBaseBondTier(265, 1).bond, 315);
  assert.equal(stepBaseBondTier(415, 1).bond, 515);
  assert.equal(stepBaseBondTier(700, 1).bond, 715);
  assert.equal(stepBaseBondTier(700, -1).bond, 615);
  assert.equal(stepBaseBondTier(915, 1).bond, 1098);
  assert.equal(stepBaseBondTier(1098, 1).bond, 1318);
  assert.equal(stepBaseBondTier(1318, 1).bond, 1582);
  assert.equal(stepBaseBondTier(1582, 1).bond, 1830);
  assert.equal(stepBaseBondTier(1000, 1).bond, 1098);
  assert.equal(stepBaseBondTier(1000, -1).bond, 915);
  assert.equal(stepBaseBondTier(115, -1).bond, 0);
  assert.equal(stepBaseBondTier(5436, 1).bond, 5536);
  assert.equal(stepBaseBondTier(5536, -1).bond, 5436);
});
