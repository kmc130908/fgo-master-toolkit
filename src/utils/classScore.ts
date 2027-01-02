import type {
  ClassBoardCostItem,
  ClassBoardData,
  ClassBoardSquare,
  EnrichedServant,
  ParsedAccount,
} from "../types";
import { getClassFilterKey } from "./bondCalc.ts";
import { hasJapaneseKana, translateFgoJpEffect } from "./fgoJpTranslate.ts";

export interface ClassBoardMetaDef {
  boardId: number;
  grandBoardId: number;
  key: string;
  label: string;
  shortLabel: string;
  iconClass: string;
  matchClasses: string[];
}

export const CLASS_BOARD_DEFS: ClassBoardMetaDef[] = [
  {
    boardId: 1,
    grandBoardId: 10001,
    key: "saber",
    label: "剑士",
    shortLabel: "剑",
    iconClass: "saber",
    matchClasses: ["saber"],
  },
  {
    boardId: 2,
    grandBoardId: 10002,
    key: "archer",
    label: "弓兵",
    shortLabel: "弓",
    iconClass: "archer",
    matchClasses: ["archer"],
  },
  {
    boardId: 3,
    grandBoardId: 10003,
    key: "lancer",
    label: "枪兵",
    shortLabel: "枪",
    iconClass: "lancer",
    matchClasses: ["lancer"],
  },
  {
    boardId: 4,
    grandBoardId: 10004,
    key: "rider",
    label: "骑兵",
    shortLabel: "骑",
    iconClass: "rider",
    matchClasses: ["rider"],
  },
  {
    boardId: 5,
    grandBoardId: 10005,
    key: "caster",
    label: "魔术师",
    shortLabel: "术",
    iconClass: "caster",
    matchClasses: ["caster"],
  },
  {
    boardId: 6,
    grandBoardId: 10006,
    key: "assassin",
    label: "暗匿者",
    shortLabel: "杀",
    iconClass: "assassin",
    matchClasses: ["assassin"],
  },
  {
    boardId: 7,
    grandBoardId: 10007,
    key: "berserker",
    label: "狂战士",
    shortLabel: "狂",
    iconClass: "berserker",
    matchClasses: ["berserker"],
  },
  {
    boardId: 8,
    grandBoardId: 10008,
    key: "extra1",
    label: "额外职阶Ⅰ",
    shortLabel: "EXⅠ",
    iconClass: "ruler",
    matchClasses: ["shielder", "ruler", "avenger", "moonCancer"],
  },
  {
    boardId: 9,
    grandBoardId: 10009,
    key: "extra2",
    label: "额外职阶Ⅱ",
    shortLabel: "EXⅡ",
    iconClass: "alterEgo",
    matchClasses: ["alterEgo", "foreigner", "pretender", "beast"],
  },
];

export interface AggregatedBuffItem {
  key: string;
  label: string;
  totalPct: number;
  count: number;
  sampleDetail: string;
  category: "card" | "crit" | "np" | "extra" | "command" | "grand" | "other";
  /** True when the buff scales dynamically (e.g. Grand Score `{x0}% <最大50%>`) rather than a fixed static % */
  isDynamicCap?: boolean;
  /** Formatted right-side display string (e.g. "+20%", "上限 +50%", "×1") */
  displayValue?: string;
}

export interface ClassScoreBuffSummary {
  items: AggregatedBuffItem[];
  /** Structured numeric hooks reserved for future DamageEstimatorPanel integration */
  busterUpPct: number;
  artsUpPct: number;
  quickUpPct: number;
  npDamageUpPct: number;
  busterCritUpPct: number;
  artsCritUpPct: number;
  quickCritUpPct: number;
  allCritUpPct: number;
  extraAtkUpPct: number;
  unlockedSkillCount: number;
  totalSkillCount: number;
  unlockedLockCount: number;
  totalLockCount: number;
}

export function isBlankSquare(sq: ClassBoardSquare): boolean {
  return Boolean(sq.isBlank) || (sq.skillType === "none" && !sq.isLock) || (sq.isLock && sq.items.length === 0 && !sq.detail);
}

/**
 * Resolve player's unlocked square IDs for a given ClassBoardData.
 */
export function getUnlockedSquareSet(
  account: ParsedAccount | null,
  boardId: number
): Set<number> {
  const arr = account?.classBoardSquares?.[String(boardId)] ?? [];
  return new Set(arr);
}

/**
 * Resolve the player's chosen Grand Servant for a given Class Board definition (1..9).
 */
export function findGrandServantForBoard(
  def: ClassBoardMetaDef,
  account: ParsedAccount | null,
  servantMap: Map<number, EnrichedServant>
): EnrichedServant | null {
  if (!account) return null;
  const byGraph = account.grandByGraph ?? {};
  // FGO grandGraphId typically maps 1..9 or matches class directly
  const directId = byGraph[String(def.boardId)] ?? byGraph[String(def.grandBoardId)];
  if (directId && servantMap.has(directId)) {
    return servantMap.get(directId)!;
  }
  const classSet = new Set(def.matchClasses);
  for (const sid of account.grandSvtIds ?? []) {
    const svt = servantMap.get(sid);
    if (svt && classSet.has(getClassFilterKey(svt.master.className))) {
      return svt;
    }
  }
  return null;
}

function detectCardColor(name: string, detail: string): "buster" | "arts" | "quick" | null {
  // Strip "威力" / "耐性" etc. so "暴击威力" or "宝具威力" NEVER false-matches Buster ("力") (R10)
  const cleanName = (name || "").replace(/威力/g, "").trim();
  const cleanDetail = (detail || "").replace(/威力/g, "").trim();
  const combined = `${cleanName} ${cleanDetail}`;

  if (
    /^(?:力|红|Buster|バスター)/i.test(cleanName) ||
    /(?:力指令卡|力暴击|红卡|Buster|バスター)/i.test(combined)
  ) {
    return "buster";
  }
  if (
    /^(?:技|蓝|Arts|アーツ)/i.test(cleanName) ||
    /(?:技指令卡|技暴击|蓝卡|Arts|アーツ)/i.test(combined)
  ) {
    return "arts";
  }
  if (
    /^(?:迅|绿|Quick|クイック)/i.test(cleanName) ||
    /(?:迅指令卡|迅暴击|绿卡|Quick|クイック)/i.test(combined)
  ) {
    return "quick";
  }
  return null;
}

function classifyBuffEntry(
  name: string,
  detail: string,
  skillType?: string
): {
  key: string;
  label: string;
  category: AggregatedBuffItem["category"];
} {
  const normName = hasJapaneseKana(name) ? translateFgoJpEffect(name) : name;
  const normDetail = hasJapaneseKana(detail) ? translateFgoJpEffect(detail) : detail;
  const n = `${name} ${detail} ${normName} ${normDetail}`;
  if (
    skillType === "commandSpell" ||
    n.includes("令咒") ||
    n.includes("令呪") ||
    n.includes("コマンドスペル")
  ) {
    return { key: "commandSpell", label: "令咒激发强化", category: "command" };
  }
  if (
    n.includes("连携") ||
    n.includes("連携") ||
    n.includes("冠位") ||
    n.includes("グランド") ||
    n.includes("御主技能") ||
    n.includes("マスタースキル") ||
    n.includes("チェイン")
  ) {
    return { key: `grand:${normName}`, label: normName || "冠位特效", category: "grand" };
  }
  if (n.includes("宝具威力") || n.includes("宝具の威力")) {
    return { key: "npDmg", label: "宝具威力提升", category: "np" };
  }
  if (
    /extra/i.test(n) ||
    n.includes("EX") ||
    n.includes("エクストラ") ||
    n.includes("额外攻击")
  ) {
    return { key: "extraAtk", label: "Extra 攻击性能提升", category: "extra" };
  }
  if (
    n.includes("暴击威力") ||
    n.includes("クリティカル威力") ||
    n.includes("クリティカルの威力")
  ) {
    const color = detectCardColor(`${name} ${normName}`, `${detail} ${normDetail}`);
    if (color === "buster") {
      return { key: "critBuster", label: "红卡暴击威力提升", category: "crit" };
    }
    if (color === "arts") {
      return { key: "critArts", label: "蓝卡暴击威力提升", category: "crit" };
    }
    if (color === "quick") {
      return { key: "critQuick", label: "绿卡暴击威力提升", category: "crit" };
    }
    return { key: "critAll", label: "通用暴击威力提升", category: "crit" };
  }
  if (/(?:指令卡|コマンドカード|カード|[红蓝绿]卡)[的の]?(?:性能|威力)/.test(n)) {
    const color = detectCardColor(`${name} ${normName}`, `${detail} ${normDetail}`);
    if (color === "buster") {
      return { key: "cardBuster", label: "红卡威力/性能提升", category: "card" };
    }
    if (color === "arts") {
      return { key: "cardArts", label: "蓝卡威力/性能提升", category: "card" };
    }
    if (color === "quick") {
      return { key: "cardQuick", label: "绿卡威力/性能提升", category: "card" };
    }
  }
  if (
    n.includes("暴击星掉落") ||
    n.includes("暴击星发生") ||
    n.includes("スター発生率")
  ) {
    return { key: "starDrop", label: "暴击星掉落率提升", category: "other" };
  }
  if (n.includes("暴击星集中") || n.includes("スター集中度")) {
    return { key: "starWeight", label: "暴击星集中度提升", category: "other" };
  }
  return {
    key: `other:${normName}`,
    label: normName || "星图效果",
    category: "other",
  };
}

function parseBuffValueFromDetail(detail: string): {
  pct: number;
  isDynamicCap: boolean;
} {
  const isDynamic =
    /\{[^}]+\}/.test(detail) ||
    detail.includes("相应提升") ||
    detail.includes("に応じて") ||
    detail.includes("最大");
  if (isDynamic) {
    const capMatch = detail.match(/最大\s*(\d+(?:\.\d+)?)\s*[%％]/);
    return {
      pct: capMatch ? Number(capMatch[1]) || 0 : 0,
      isDynamicCap: true,
    };
  }
  const m = detail.match(/(\d+(?:\.\d+)?)\s*[%％]/);
  return {
    pct: m ? Number(m[1]) || 0 : 0,
    isDynamicCap: false,
  };
}

/**
 * Pure aggregator for unlocked Class Score / Grand Score buffs.
 * Also provides numeric fields ready for future DamageEstimatorPanel integration.
 */
export function computeClassScoreBuffs(
  board: ClassBoardData | null | undefined,
  unlockedIds: Set<number>
): ClassScoreBuffSummary {
  const empty: ClassScoreBuffSummary = {
    items: [],
    busterUpPct: 0,
    artsUpPct: 0,
    quickUpPct: 0,
    npDamageUpPct: 0,
    busterCritUpPct: 0,
    artsCritUpPct: 0,
    quickCritUpPct: 0,
    allCritUpPct: 0,
    extraAtkUpPct: 0,
    unlockedSkillCount: 0,
    totalSkillCount: 0,
    unlockedLockCount: 0,
    totalLockCount: 0,
  };
  if (!board) return empty;

  const acc = new Map<string, AggregatedBuffItem>();
  let unlockedSkillCount = 0;
  let totalSkillCount = 0;
  let unlockedLockCount = 0;
  let totalLockCount = 0;

  for (const sq of board.squares) {
    if (isBlankSquare(sq)) continue;
    if (sq.isLock) {
      totalLockCount += 1;
      if (unlockedIds.has(sq.id)) unlockedLockCount += 1;
      continue;
    }
    totalSkillCount += 1;
    if (!unlockedIds.has(sq.id)) continue;
    unlockedSkillCount += 1;

    const info = classifyBuffEntry(sq.name, sq.detail, sq.skillType);
    const { pct, isDynamicCap } = parseBuffValueFromDetail(sq.detail);
    // Keep dynamic-scaling Grand nodes distinct from flat Class Score nodes so caps aren't summed as flat stats (R10)
    const entryKey = isDynamicCap ? `${info.key}:cap` : info.key;
    const existing = acc.get(entryKey);
    if (existing) {
      existing.totalPct = Math.round((existing.totalPct + pct) * 10) / 10;
      existing.count += 1;
    } else {
      acc.set(entryKey, {
        key: entryKey,
        label: info.label,
        totalPct: pct,
        count: 1,
        sampleDetail: sq.detail,
        category: isDynamicCap && info.category !== "grand" ? "grand" : info.category,
        isDynamicCap,
      });
    }
  }

  for (const item of acc.values()) {
    if (item.isDynamicCap) {
      item.displayValue =
        item.totalPct > 0 ? `上限 +${item.totalPct}%` : `动态 ×${item.count}`;
    } else {
      item.displayValue = item.totalPct > 0 ? `+${item.totalPct}%` : `×${item.count}`;
    }
  }

  const catOrder: Record<AggregatedBuffItem["category"], number> = {
    card: 0,
    np: 1,
    crit: 2,
    extra: 3,
    grand: 4,
    command: 5,
    other: 6,
  };
  const items = Array.from(acc.values()).sort(
    (a, b) => catOrder[a.category] - catOrder[b.category] || b.totalPct - a.totalPct
  );

  return {
    items,
    busterUpPct: acc.get("cardBuster")?.totalPct ?? 0,
    artsUpPct: acc.get("cardArts")?.totalPct ?? 0,
    quickUpPct: acc.get("cardQuick")?.totalPct ?? 0,
    npDamageUpPct: acc.get("npDmg")?.totalPct ?? 0,
    busterCritUpPct: acc.get("critBuster")?.totalPct ?? 0,
    artsCritUpPct: acc.get("critArts")?.totalPct ?? 0,
    quickCritUpPct: acc.get("critQuick")?.totalPct ?? 0,
    allCritUpPct: acc.get("critAll")?.totalPct ?? 0,
    extraAtkUpPct: acc.get("extraAtk")?.totalPct ?? 0,
    unlockedSkillCount,
    totalSkillCount,
    unlockedLockCount,
    totalLockCount,
  };
}

export interface CostRequirementRow {
  itemId: number;
  name: string;
  icon: string;
  need: number;
  have: number;
  shortage: number;
}

/**
 * Aggregate material & QP requirements for a list of squares against current inventory.
 */
export function computeSquaresCostSummary(
  squares: ClassBoardSquare[],
  itemCountMap: Map<number, number>,
  userQp: number
): CostRequirementRow[] {
  const map = new Map<number, ClassBoardCostItem>();
  for (const sq of squares) {
    for (const it of sq.items) {
      const prev = map.get(it.itemId);
      if (prev) {
        prev.amount += it.amount;
      } else {
        map.set(it.itemId, { ...it });
      }
    }
  }
  const priority = (id: number) => {
    if (id === 50) return 0; // 星光之砂
    if (id >= 51 && id <= 69) return 1; // 火炬 / 星冠结晶
    if (id === 1) return 2; // QP
    return 10;
  };
  return Array.from(map.values())
    .map((it) => {
      const have = it.itemId === 1 ? userQp : itemCountMap.get(it.itemId) ?? 0;
      const shortage = Math.max(0, it.amount - have);
      return {
        itemId: it.itemId,
        name: it.name,
        icon: it.icon,
        need: it.amount,
        have,
        shortage,
      };
    })
    .sort(
      (a, b) =>
        priority(a.itemId) - priority(b.itemId) ||
        (b.shortage > 0 ? 1 : 0) - (a.shortage > 0 ? 1 : 0) ||
        b.need - a.need
    );
}

/**
 * 0-1 BFS shortest unlock path from ANY unlocked node OR ANY `isStart` entry node to `targetSquareId` (R09).
 * - Blank bend waypoints cost 0 unlock steps and are excluded from the returned unlock list.
 * - Real skill nodes and torch locks cost 1 unlock step and ARE included in the returned path.
 * - Always seeds all `isStart` nodes so disconnected branches (2 starts on Class Boards, 4 starts on Grand Boards)
 *   compute full prerequisite chains including entry nodes and torch locks even when another branch is already lit.
 * - Returns `[]` if `targetSquareId` is already unlocked or genuinely unreachable.
 */
export function computeUnlockPath(
  board: ClassBoardData,
  unlockedIds: Set<number>,
  targetSquareId: number
): number[] {
  if (unlockedIds.has(targetSquareId)) return [];
  const squareMap = new Map<number, ClassBoardSquare>();
  for (const sq of board.squares) squareMap.set(sq.id, sq);
  const targetSq = squareMap.get(targetSquareId);
  if (!targetSq || isBlankSquare(targetSq)) return [];

  const adj = new Map<number, number[]>();
  for (const ln of board.lines) {
    const a = adj.get(ln.prevSquareId) ?? [];
    a.push(ln.nextSquareId);
    adj.set(ln.prevSquareId, a);
    const b = adj.get(ln.nextSquareId) ?? [];
    b.push(ln.prevSquareId);
    adj.set(ln.nextSquareId, b);
  }

  const stepCost = (id: number): number => {
    if (unlockedIds.has(id)) return 0;
    const sq = squareMap.get(id);
    if (sq && isBlankSquare(sq)) return 0;
    return 1;
  };

  const dist = new Map<number, number>();
  const parent = new Map<number, number | null>();
  // Deque implemented with array; board graphs have <= 100 nodes so shift/unshift is <0.05ms
  const deque: number[] = [];

  // Seed 1: all currently unlocked squares (0 cost)
  for (const sq of board.squares) {
    if (unlockedIds.has(sq.id)) {
      dist.set(sq.id, 0);
      parent.set(sq.id, null);
      deque.unshift(sq.id);
    }
  }
  // Seed 2: ALWAYS seed all `isStart` entry nodes (0 cost if unlocked, 1 cost if locked)
  // so every independent branch has a valid entry point (R09)
  let hasAnyStart = false;
  for (const sq of board.squares) {
    if (sq.isStart) {
      hasAnyStart = true;
      const c = stepCost(sq.id);
      const prev = dist.get(sq.id);
      if (prev === undefined || c < prev) {
        dist.set(sq.id, c);
        parent.set(sq.id, null);
        if (c === 0) deque.unshift(sq.id);
        else deque.push(sq.id);
      }
    }
  }
  if (!hasAnyStart && deque.length === 0 && board.squares[0]) {
    const s0 = board.squares[0].id;
    const c = stepCost(s0);
    dist.set(s0, c);
    parent.set(s0, null);
    deque.push(s0);
  }

  while (deque.length > 0) {
    const cur = deque.shift()!;
    const curDist = dist.get(cur) ?? Infinity;
    for (const nxt of adj.get(cur) ?? []) {
      const w = stepCost(nxt);
      const cand = curDist + w;
      const prev = dist.get(nxt);
      if (prev === undefined || cand < prev) {
        dist.set(nxt, cand);
        parent.set(nxt, cur);
        if (w === 0) deque.unshift(nxt);
        else deque.push(nxt);
      }
    }
  }

  if (!dist.has(targetSquareId)) return [];

  const path: number[] = [];
  let node: number | null = targetSquareId;
  const guard = new Set<number>();
  while (node != null && !guard.has(node)) {
    guard.add(node);
    const sq = squareMap.get(node);
    if (!unlockedIds.has(node) && (!sq || !isBlankSquare(sq))) {
      path.push(node);
    }
    node = parent.get(node) ?? null;
  }
  path.reverse();
  return path;
}
