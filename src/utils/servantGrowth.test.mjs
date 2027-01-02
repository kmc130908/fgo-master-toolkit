import test from "node:test";
import assert from "node:assert/strict";
import {
  APPEND_UNLOCK_COINS,
  EMBER_4_MATCH_EXP,
  EMBER_5_MATCH_EXP,
  ITEM_ID_LORE,
  SERVANT_CUMULATIVE_EXP,
  aggregateAscensionCosts,
  aggregateSkillTrackCosts,
  calcPalingenesisCost,
  estimateServantLevelUp,
  evaluateAccountExpCards,
  formatQpCompact,
  getCombineQpPerCard,
  getCumulativeExp,
  getExpBetweenLevels,
  getLevelCapForExceedCount,
  getMaterialSortRank,
  getNaturalMaxLv,
} from "./servantGrowth.ts";

test("FGO Lv.1..120 cumulative EXP matches official Atlas Academy mstSvtExp", () => {
  assert.equal(SERVANT_CUMULATIVE_EXP.length, 120);
  assert.equal(getCumulativeExp(1), 0);
  assert.equal(getCumulativeExp(2), 100);
  assert.equal(getCumulativeExp(3), 400);
  assert.equal(getCumulativeExp(60), 3_599_000);
  assert.equal(getCumulativeExp(65), 4_576_000);
  assert.equal(getCumulativeExp(70), 5_715_500);
  assert.equal(getCumulativeExp(80), 8_532_000);
  assert.equal(getCumulativeExp(90), 12_148_500);
  assert.equal(getCumulativeExp(99), 18_855_000);
  assert.equal(getCumulativeExp(100), 20_311_500);
  assert.equal(getCumulativeExp(101), 40_623_000);
  assert.equal(getCumulativeExp(110), 223_426_500);
  assert.equal(getCumulativeExp(120), 426_541_500);

  // Lv.1..90 follows exact polynomial 50 * lv * (lv - 1) * (lv + 1) / 3
  for (let lv = 1; lv <= 90; lv++) {
    assert.equal(
      getCumulativeExp(lv),
      (50 * lv * (lv - 1) * (lv + 1)) / 3,
      `Lv.${lv} formula mismatch`
    );
  }

  // Lv.100->120 is flat +20,311,500 per level (406,230,000 total)
  for (let lv = 101; lv <= 120; lv++) {
    assert.equal(
      getExpBetweenLevels(lv - 1, lv),
      20_311_500,
      `Lv.${lv - 1}->${lv} delta mismatch`
    );
  }
  assert.equal(getExpBetweenLevels(100, 120), 406_230_000);
  assert.equal(getExpBetweenLevels(90, 90), 0);
  assert.equal(getExpBetweenLevels(100, 90), 0);
});

test("Natural max levels and Palingenesis Grail/Coin/QP costs match FGO Wiki for all rarities 0..5", () => {
  assert.equal(getNaturalMaxLv(5), 90);
  assert.equal(getNaturalMaxLv(4), 80);
  assert.equal(getNaturalMaxLv(3), 70);
  assert.equal(getNaturalMaxLv(2), 65);
  assert.equal(getNaturalMaxLv(1), 60);
  assert.equal(getNaturalMaxLv(0), 65);

  // To Lv.100 from natural max
  const expectedTo100 = [
    { r: 5, grails: 5, qp: 55_000_000 },
    { r: 4, grails: 7, qp: 49_000_000 },
    { r: 3, grails: 9, qp: 45_000_000 },
    { r: 2, grails: 10, qp: 37_400_000 },
    { r: 1, grails: 10, qp: 29_800_000 },
    { r: 0, grails: 10, qp: 37_400_000 },
  ];
  for (const c of expectedTo100) {
    const res = calcPalingenesisCost(c.r, 1, 100, 0);
    assert.equal(res.grails, c.grails, `★${c.r} grails to 100`);
    assert.equal(res.coins, 0, `★${c.r} coins to 100`);
    assert.equal(res.qp, c.qp, `★${c.r} QP to 100`);
  }

  // To Lv.120 from natural max
  const expectedTo120 = [
    { r: 5, grails: 15, coins: 300, qp: 205_000_000 },
    { r: 4, grails: 17, coins: 300, qp: 169_000_000 },
    { r: 3, grails: 19, coins: 300, qp: 145_000_000 },
    { r: 2, grails: 20, coins: 300, qp: 127_400_000 },
    { r: 1, grails: 20, coins: 300, qp: 109_800_000 },
    { r: 0, grails: 20, coins: 300, qp: 127_400_000 },
  ];
  for (const c of expectedTo120) {
    const res = calcPalingenesisCost(c.r, 1, 120, 0);
    assert.equal(res.grails, c.grails, `★${c.r} grails to 120`);
    assert.equal(res.coins, c.coins, `★${c.r} coins to 120`);
    assert.equal(res.qp, c.qp, `★${c.r} QP to 120`);
  }

  // Already grailed servant (5★ Lv.92 with exceedCount=1 -> cap 92)
  assert.equal(getLevelCapForExceedCount(5, 1), 92);
  const partial100 = calcPalingenesisCost(5, 92, 100, 1);
  assert.equal(partial100.grails, 4);
  assert.equal(partial100.qp, 46_000_000); // 10+11+12+13M

  // Odd target level above cap (5★ Lv.100 exceedCount=5 -> target Lv.101 needs 1 grail + 30 coins)
  const to101 = calcPalingenesisCost(5, 100, 101, 5);
  assert.equal(to101.grails, 1);
  assert.equal(to101.coins, 30);
  assert.equal(to101.qp, 15_000_000);
  assert.equal(to101.targetCap, 102);

  // Owned Lv.90 servant with 2 grails already fed (cap 94) leveling to Lv.94 needs 0 additional grails
  const alreadyUnlocked = calcPalingenesisCost(5, 90, 94, 2);
  assert.equal(alreadyUnlocked.grails, 0);
  assert.equal(alreadyUnlocked.qp, 0);
});

test("Ember counts and Enhancement QP estimation for 5★ Lv.100->120", () => {
  assert.equal(getCombineQpPerCard(5, 1), 600);
  assert.equal(getCombineQpPerCard(5, 100), 18_420);
  assert.equal(getCombineQpPerCard(4, 1), 400);
  assert.equal(getCombineQpPerCard(1, 1), 100);

  const est = estimateServantLevelUp({
    rarity: 5,
    currentLv: 100,
    targetLv: 120,
    currentExceedCount: 5,
    currentLimitCount: 4,
    emberRarity: 5,
    classMatch: true,
  });

  assert.equal(est.expNeeded, 406_230_000);
  assert.equal(est.emberExpEach, EMBER_5_MATCH_EXP); // 97,200
  assert.equal(est.emberCount, Math.ceil(406_230_000 / 97_200)); // 4,180
  assert.equal(est.altStar4Count, Math.ceil(406_230_000 / EMBER_4_MATCH_EXP)); // 12,538
  assert.equal(est.palingenesis.grails, 10);
  assert.equal(est.palingenesis.coins, 300);
  assert.equal(est.palingenesis.qp, 150_000_000);
  assert.equal(est.remainingAscensionQp, 0);
  // Official 5★ 100->120 with class-match 5★ embers: ~84M ember QP + 150M grail QP ≈ 234M QP
  assert.ok(
    est.enhancementQp > 83_000_000 && est.enhancementQp < 85_000_000,
    `Unexpected enhancementQp: ${est.enhancementQp}`
  );
  assert.ok(
    est.totalQp > 233_000_000 && est.totalQp < 235_000_000,
    `Unexpected totalQp: ${est.totalQp}`
  );
});

test("Account EXP card evaluator distinguishes class-match, ALL (70), and off-class embers", () => {
  const cards = [
    { id: 9701500, warehouse: 10, storage: 5, presentBox: 5 }, // 5★ Saber (20 cards)
    { id: 9770500, warehouse: 10, storage: 0, presentBox: 0 }, // 5★ ALL (10 cards)
    { id: 9702400, warehouse: 10, storage: 0, presentBox: 0 }, // 4★ Archer (10 cards)
  ];

  // For a Saber: Saber 5★ (match) + ALL 5★ (match) + Archer 4★ (off-class)
  const saberEval = evaluateAccountExpCards(cards, "saber");
  assert.equal(
    saberEval.totalExp,
    20 * 97_200 + 10 * 97_200 + 10 * 27_000
  );
  assert.equal(saberEval.star5Total, 30);
  assert.equal(saberEval.star5Matched, 30);
  assert.equal(saberEval.star4Total, 10);
  assert.equal(saberEval.star4Matched, 0);

  // For an Extra class (Ruler): only ALL (70) gets 1.2x; Saber & Archer are off-class 1.0x
  const rulerEval = evaluateAccountExpCards(cards, "ruler");
  assert.equal(
    rulerEval.totalExp,
    20 * 81_000 + 10 * 97_200 + 10 * 27_000
  );
  assert.equal(rulerEval.star5Matched, 10);
});

test("Skill, Append, and Ascension material aggregation & sorting", () => {
  const stages = Array.from({ length: 9 }, (_, i) => ({
    qp: (i + 1) * 100_000,
    items:
      i === 8
        ? [{ id: ITEM_ID_LORE, amount: 1 }]
        : [
            { id: 6001, amount: 5 }, // gem
            { id: 6501, amount: 2 }, // mat
          ],
  }));

  const itemMap = new Map([
    [ITEM_ID_LORE, { id: ITEM_ID_LORE, name: "传承结晶", itemType: "tdPlayed", category: "rare", icon: "", background: "gold" }],
    [6501, { id: 6501, name: "心脏", itemType: "skillLvUp", category: "mat_gold", icon: "", background: "gold" }],
    [6001, { id: 6001, name: "剑之辉石", itemType: "skillLvUp", category: "gem", icon: "", background: "bronze" }],
  ]);

  // Single skill currently Lv.8 -> remaining is Lv.8->9 (idx 7) and Lv.9->10 (idx 8)
  const singleRem = aggregateSkillTrackCosts({
    stages,
    currentLvs: [8],
    onlyRemaining: true,
    itemMap,
  });
  assert.equal(singleRem.totalStagesCount, 2);
  assert.equal(singleRem.qp, 800_000 + 900_000);
  // Lore must sort first, then gold mat, then gem
  assert.deepEqual(singleRem.items, [
    { id: ITEM_ID_LORE, amount: 1 },
    { id: 6501, amount: 2 },
    { id: 6001, amount: 5 },
  ]);

  // All 3 skills [10, 9, 8] -> 0 + 1 + 2 = 3 remaining stages
  const all3Rem = aggregateSkillTrackCosts({
    stages,
    currentLvs: [10, 9, 8],
    onlyRemaining: true,
    itemMap,
  });
  assert.equal(all3Rem.totalStagesCount, 3);
  assert.equal(all3Rem.items.find((x) => x.id === ITEM_ID_LORE)?.amount, 2);

  // Append skills [0, 10] -> 1 locked (120 coins + 9 stages) + 1 max (0 coins + 0 stages)
  const appendRem = aggregateSkillTrackCosts({
    stages,
    currentLvs: [0, 10],
    onlyRemaining: true,
    isAppend: true,
    itemMap,
  });
  assert.equal(appendRem.coins, APPEND_UNLOCK_COINS);
  assert.equal(appendRem.totalStagesCount, 9);

  // Append full mode ignores current levels -> 2 * 120 = 240 coins, 18 stages
  const appendFull = aggregateSkillTrackCosts({
    stages,
    currentLvs: [0, 10],
    onlyRemaining: false,
    isAppend: true,
    itemMap,
  });
  assert.equal(appendFull.coins, APPEND_UNLOCK_COINS * 2);
  assert.equal(appendFull.totalStagesCount, 18);

  // Ascension 0->4 with currentLimitCount=2 -> only stages 2->3 and 3->4
  const ascStages = [
    { qp: 100_000, items: [{ id: 7001, amount: 5 }] },
    { qp: 300_000, items: [{ id: 7001, amount: 12 }] },
    { qp: 1_000_000, items: [{ id: 7101, amount: 5 }] },
    { qp: 3_000_000, items: [{ id: 7101, amount: 12 }] },
  ];
  const ascRem = aggregateAscensionCosts({
    stages: ascStages,
    currentLimitCount: 2,
    onlyRemaining: true,
  });
  assert.equal(ascRem.qp, 4_000_000);
  assert.deepEqual(ascRem.items, [{ id: 7101, amount: 17 }]);

  // Sort rank ordering sanity check
  assert.ok(
    getMaterialSortRank(ITEM_ID_LORE, itemMap.get(ITEM_ID_LORE)) <
      getMaterialSortRank(6501, itemMap.get(6501))
  );
  assert.ok(
    getMaterialSortRank(6501, itemMap.get(6501)) <
      getMaterialSortRank(6001, itemMap.get(6001))
  );

  // QP compact formatting
  assert.equal(formatQpCompact(234_140_000), "2.34 亿");
  assert.equal(formatQpCompact(54_400_000), "5,440 万");
  assert.equal(formatQpCompact(9_500), "9,500");
});
