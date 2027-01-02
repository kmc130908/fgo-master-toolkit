import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  Archive,
  Box,
  Coins,
  Compass,
  Copy,
  Crown,
  Download,
  Gem,
  Gift,
  Layers,
  Search,
  Shield,
  Sparkles,
  Swords,
  X,
} from "lucide-react";
import {
  CommandCodeEngraving,
  EnrichedServant,
  MasterCommandCode,
  MasterEquip,
  MasterItem,
  ParsedAccount,
  ServerProgressMode,
} from "../types";
import {
  CLASS_CN_FULL_MAP,
  OFFICIAL_CLASS_ORDER,
  getClassFilterKey,
  sqRewardForNextRank,
} from "../utils/bondCalc";
import { ClassScorePanel } from "./ClassScorePanel";
import { translateFgoJpEffect } from "../utils/fgoJpTranslate";
import { resolveFgoImageUrl } from "../utils/imageUrl";
import { FgoClassIcon } from "./FgoIcons";
import { AppCheckbox } from "./AppCheckbox";
import { LoadMoreBar } from "./LoadMoreBar";
import {
  copyImageUrlToClipboard,
  isGlobalContextMenuOpen,
  saveImageUrlToDisk,
  useContextMenu,
} from "./GlobalContextMenu";

interface InventoryStatsPageProps {
  account: ParsedAccount | null;
  servantMap: Map<number, EnrichedServant>;
  equips: MasterEquip[];
  items: MasterItem[];
  commandCodes: MasterCommandCode[];
  serverMode?: ServerProgressMode;
  onOpenImport: () => void;
  onOpenServantDetail?: (svtId: number) => void;
  onResetScroll?: () => void;
}

type StatsSubTab = "warehouse" | "materials" | "coins" | "cc" | "class_score";

const PERMANENT_ITEM_TS = 2_000_000_000;

function formatItemExpiry(endedAt?: number): string | null {
  if (!endedAt || endedAt <= 0 || endedAt >= PERMANENT_ITEM_TS) return null;
  const d = new Date(endedAt * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

const CLASS_ORDER: readonly string[] = OFFICIAL_CLASS_ORDER;

const EXP_CLASS_MAP: Record<number, string> = {
  1: "剑士",
  2: "弓兵",
  3: "枪兵",
  4: "骑兵",
  5: "魔术师",
  6: "暗匿者",
  7: "狂战士",
  70: "全职阶",
};

const CE_FLAG_LABELS: Record<string, string> = {
  normal: "常驻卡池礼装",
  svtEquipEvent: "活动卡池限定",
  svtEquipEventReward: "活动赠送礼装",
  svtEquipFriendShip: "从者10绊礼装",
  svtEquipChocolate: "情人节礼装",
  svtEquipExp: "经验礼装",
  svtEquipCampaign: "纪念赠送礼装",
  svtEquipManaExchange: "达芬奇商店",
  unknown: "掉落率 / 特殊礼装",
  other: "其他礼装",
};

const ITEM_CAT_LABELS: Record<string, string> = {
  all: "全部材料与道具",
  mat_gold: "金素材",
  mat_silver: "银素材",
  mat_bronze: "铜素材",
  gem: "辉/魔/秘石",
  piece: "职阶棋子",
  class_score: "星盘/冠位",
  rare: "梦火/结晶/圣杯",
  apple: "苹果",
  currency: "特殊货币/呼符",
  other: "兑换券/其他",
  present_only: "礼物箱内道具",
};

function formatQp(qp: number): string {
  if (qp >= 100_000_000) return `${(qp / 100_000_000).toFixed(2)} 亿`;
  if (qp >= 10_000) return `${(qp / 10_000).toFixed(1)} 万`;
  return qp.toLocaleString();
}

export const InventoryStatsPage: React.FC<InventoryStatsPageProps> = ({
  account,
  servantMap,
  equips,
  items,
  commandCodes,
  serverMode = "cn",
  onOpenImport,
  onOpenServantDetail,
  onResetScroll,
}) => {
  const [subTab, setSubTab] = useState<StatsSubTab>("warehouse");

  const handleSelectSubTab = (next: StatsSubTab) => {
    if (next === subTab) return;
    setSubTab(next);
    onResetScroll?.();
  };

  // Material tab controls
  const [itemCat, setItemCat] = useState<string>("all");
  const [itemSearch, setItemSearch] = useState("");
  const [itemSort, setItemSort] = useState<"default" | "count_desc" | "count_asc">(
    "default"
  );
  const [hideZeroItems, setHideZeroItems] = useState(false);

  // Coin & CC controls
  const [coinSearch, setCoinSearch] = useState("");
  const [ccSearch, setCcSearch] = useState("");
  const [ccOnlyEngraved, setCcOnlyEngraved] = useState(false);
  const [detailCc, setDetailCc] = useState<MasterCommandCode | null>(null);
  const [coinLimit, setCoinLimit] = useState(120);
  const [ccLimit, setCcLimit] = useState(120);
  const { openContextMenu, showMenuToast } = useContextMenu();

  // Bond SQ Mine Dashboard + Realistic Dreamfire-Capped SQ + Bond 15 Hall of Fame + Histogram (#10, #B11, #B12)
  const bondAnalytics = useMemo(() => {
    const ownedList = Array.from(servantMap.values()).filter((s) => s.owned);
    const rankCounts = Array.from({ length: 16 }, () => 0);
    let remainingSqTotal = 0;
    let remainingSqPre10 = 0;
    let openedUnminedDreamfireSlots = 0;
    let unopenedDreamfireSlotsTotal = 0;
    let harvestedSq10to15 = 0;
    const max15List: EnrichedServant[] = [];
    const near30SqList: EnrichedServant[] = [];

    for (const s of ownedList) {
      const rk = Math.max(0, Math.min(15, s.bondRank));
      const cap = Math.max(10, Math.min(15, s.bondCap));
      rankCounts[rk] += 1;
      if (rk >= 15) {
        max15List.push(s);
      }
      if (rk > 10) {
        harvestedSq10to15 += (rk - 10) * 30;
      }
      if (cap > Math.max(10, rk)) {
        openedUnminedDreamfireSlots += cap - Math.max(10, rk);
      }
      if (cap < 15) {
        unopenedDreamfireSlotsTotal += 15 - cap;
      }
      for (let next = rk + 1; next <= 15; next++) {
        const reward = sqRewardForNextRank(s.master.rarity, next - 1);
        remainingSqTotal += reward;
        if (next <= 10) remainingSqPre10 += reward;
      }
      if (rk >= 10 && rk < 15 && s.needNextLv > 0) {
        near30SqList.push(s);
      }
    }

    // Inventory Dreamfire count (itemId 1000: warehouse + storage + presentBox)
    const dfItem = account?.items?.find((it) => it.id === 1000);
    const inventoryDreamfire = dfItem
      ? (dfItem.warehouse ?? 0) + (dfItem.storage ?? 0) + (dfItem.presentBox ?? 0)
      : 0;
    const usableInventoryDreamfire = Math.min(
      inventoryDreamfire,
      unopenedDreamfireSlotsTotal
    );
    const openedUnminedSq = openedUnminedDreamfireSlots * 30;
    const inventoryDreamfireSq = usableInventoryDreamfire * 30;
    const realisticMineableSq =
      remainingSqPre10 + openedUnminedSq + inventoryDreamfireSq;

    max15List.sort(
      (a, b) =>
        b.master.rarity - a.master.rarity ||
        a.master.collectionNo - b.master.collectionNo
    );
    near30SqList.sort((a, b) => a.needNextLv - b.needNextLv);

    return {
      ownedCount: ownedList.length,
      rankCounts,
      maxRankCount: Math.max(1, ...rankCounts),
      remainingSqTotal,
      remainingSqPre10,
      openedUnminedDreamfireSlots,
      openedUnminedSq,
      inventoryDreamfire,
      inventoryDreamfireSq,
      realisticMineableSq,
      harvestedSq10to15,
      max15List,
      near30SqTop: near30SqList.slice(0, 8),
    };
  }, [servantMap, account?.items]);

  useEffect(() => {
    setCoinLimit(120);
  }, [coinSearch]);

  useEffect(() => {
    setCcLimit(120);
  }, [ccSearch, ccOnlyEngraved]);

  useEffect(() => {
    if (!detailCc) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (isGlobalContextMenuOpen()) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        setDetailCc(null);
      }
    };
    const onAndroidBack = (e: Event) => {
      e.preventDefault();
      setDetailCc(null);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("fgo-android-back", onAndroidBack);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("fgo-android-back", onAndroidBack);
    };
  }, [detailCc]);

  const equipMap = useMemo(() => {
    const m = new Map<number, MasterEquip>();
    for (const e of equips) m.set(e.id, e);
    return m;
  }, [equips]);

  const itemCountMap = useMemo(() => {
    const m = new Map<number, { warehouse: number; presentBox: number }>();
    for (const x of account?.items ?? []) {
      m.set(x.id, { warehouse: x.warehouse, presentBox: x.presentBox });
    }
    return m;
  }, [account]);

  // 1. Servants Statistics (Warehouse / Storage / PresentBox, by Rarity & Class)
  const servantStats = useMemo(() => {
    const byRarity: Record<
      number,
      { warehouse: number; storage: number; presentBox: number; unique: Set<number> }
    > = {};
    const byClass: Record<
      string,
      { warehouse: number; storage: number; presentBox: number; unique: Set<number> }
    > = {};

    let totalWh = 0;
    let totalSt = 0;
    let totalPb = 0;
    const uniqueAll = new Set<number>();

    const ensureR = (r: number) => {
      if (!byRarity[r]) {
        byRarity[r] = { warehouse: 0, storage: 0, presentBox: 0, unique: new Set() };
      }
      return byRarity[r];
    };
    const ensureC = (c: string) => {
      if (!byClass[c]) {
        byClass[c] = { warehouse: 0, storage: 0, presentBox: 0, unique: new Set() };
      }
      return byClass[c];
    };

    for (const o of account?.ownedServants ?? []) {
      const m = servantMap.get(o.svtId)?.master;
      const r = m?.rarity ?? 0;
      const cls = m ? getClassFilterKey(m.className) : "other";
      uniqueAll.add(o.svtId);
      const rb = ensureR(r);
      const cb = ensureC(cls);
      rb.unique.add(o.svtId);
      cb.unique.add(o.svtId);
      if (o.inStorage) {
        totalSt++;
        rb.storage++;
        cb.storage++;
      } else {
        totalWh++;
        rb.warehouse++;
        cb.warehouse++;
      }
    }

    for (const [sidStr, count] of Object.entries(account?.presentBoxServants ?? {})) {
      const sid = Number(sidStr);
      const m = servantMap.get(sid)?.master;
      const r = m?.rarity ?? 0;
      const cls = m ? getClassFilterKey(m.className) : "other";
      totalPb += count;
      ensureR(r).presentBox += count;
      ensureC(cls).presentBox += count;
    }

    return {
      totalWh,
      totalSt,
      totalPb,
      uniqueTotal: uniqueAll.size,
      byRarity,
      byClass,
    };
  }, [account, servantMap]);

  // 2. CE Statistics (Warehouse / Storage / PresentBox, by Rarity & Flag)
  const ceStats = useMemo(() => {
    const byRarity: Record<
      number,
      { warehouse: number; storage: number; presentBox: number }
    > = {};
    const byFlag: Record<
      string,
      { warehouse: number; storage: number; presentBox: number }
    > = {};
    let totalWh = 0;
    let totalSt = 0;
    let totalPb = 0;

    for (const h of account?.ceHoldings ?? []) {
      const m = equipMap.get(h.ceId);
      const r = m?.rarity ?? 0;
      const flag = m?.flag || "other";
      if (!byRarity[r]) byRarity[r] = { warehouse: 0, storage: 0, presentBox: 0 };
      if (!byFlag[flag]) byFlag[flag] = { warehouse: 0, storage: 0, presentBox: 0 };
      byRarity[r].warehouse += h.warehouseTotal;
      byRarity[r].storage += h.storageTotal;
      byRarity[r].presentBox += h.presentBox;
      byFlag[flag].warehouse += h.warehouseTotal;
      byFlag[flag].storage += h.storageTotal;
      byFlag[flag].presentBox += h.presentBox;
      totalWh += h.warehouseTotal;
      totalSt += h.storageTotal;
      totalPb += h.presentBox;
    }

    return { totalWh, totalSt, totalPb, byRarity, byFlag };
  }, [account, equipMap]);

  // 3. EXP Cards (种火) Statistics (97xxxxx -> rarity=(id/100)%10, cls=(id/1000)%100)
  const expStats = useMemo(() => {
    const byRarity: Record<
      number,
      { warehouse: number; storage: number; presentBox: number }
    > = {};
    const byClass: Record<
      string,
      { warehouse: number; storage: number; presentBox: number }
    > = {};
    let totalWh = 0;
    let totalSt = 0;
    let totalPb = 0;

    for (const x of account?.expCards ?? []) {
      const rarity = Math.floor(x.id / 100) % 10;
      const clsCode = Math.floor(x.id / 1000) % 100;
      const clsLabel = EXP_CLASS_MAP[clsCode] ?? `职阶${clsCode}`;
      if (!byRarity[rarity])
        byRarity[rarity] = { warehouse: 0, storage: 0, presentBox: 0 };
      if (!byClass[clsLabel])
        byClass[clsLabel] = { warehouse: 0, storage: 0, presentBox: 0 };

      byRarity[rarity].warehouse += x.warehouse;
      byRarity[rarity].storage += x.storage;
      byRarity[rarity].presentBox += x.presentBox;
      byClass[clsLabel].warehouse += x.warehouse;
      byClass[clsLabel].storage += x.storage;
      byClass[clsLabel].presentBox += x.presentBox;
      totalWh += x.warehouse;
      totalSt += x.storage;
      totalPb += x.presentBox;
    }

    return { totalWh, totalSt, totalPb, byRarity, byClass };
  }, [account]);

  // 4. Fou Cards (芙芙) Statistics (95xxxxx=HP, 96xxxxx=ATK, rarity=(id/100)%10)
  const fouStats = useMemo(() => {
    const rows: {
      key: string;
      label: string;
      rarity: number;
      stat: "HP" | "ATK";
      warehouse: number;
      storage: number;
      presentBox: number;
    }[] = [];
    const map = new Map<string, (typeof rows)[number]>();
    let totalWh = 0;
    let totalSt = 0;
    let totalPb = 0;

    for (const x of account?.fouCards ?? []) {
      const isHp = x.id < 9_600_000;
      const stat: "HP" | "ATK" = isHp ? "HP" : "ATK";
      const rarity = Math.floor(x.id / 100) % 10;
      const tierName =
        rarity === 5
          ? "★5 金芙芙 (+100)"
          : rarity === 4
          ? "★4 金芙芙 (+20)"
          : rarity === 3
          ? "★3 银芙芙 (+50)"
          : `★${rarity} 芙芙`;
      const key = `${rarity}-${stat}`;
      let row = map.get(key);
      if (!row) {
        row = {
          key,
          label: `${tierName} · ${stat}`,
          rarity,
          stat,
          warehouse: 0,
          storage: 0,
          presentBox: 0,
        };
        map.set(key, row);
        rows.push(row);
      }
      row.warehouse += x.warehouse;
      row.storage += x.storage;
      row.presentBox += x.presentBox;
      totalWh += x.warehouse;
      totalSt += x.storage;
      totalPb += x.presentBox;
    }
    rows.sort((a, b) => b.rarity - a.rarity || a.stat.localeCompare(b.stat));
    return { totalWh, totalSt, totalPb, rows };
  }, [account]);

  // 5. Key Resources Quick Bar (with official FGO item icons resolved from master items)
  const itemIconMap = useMemo(() => {
    const m = new Map<number, string>();
    for (const it of items) {
      if (it.icon) m.set(it.id, it.icon);
    }
    return m;
  }, [items]);

  const RARE_PRISM_ICON_FALLBACK =
    "https://static.atlasacademy.io/CN/Items/18.png";

  const keyResources = useMemo(() => {
    const ug = account?.userInfo;
    const cnt = (id: number) => itemCountMap.get(id)?.warehouse ?? 0;
    const iconOf = (id: number, fallbackUrl = "") => {
      const raw = itemIconMap.get(id) || fallbackUrl;
      return raw ? resolveFgoImageUrl(raw) : "";
    };
    return [
      {
        label: "QP",
        value: formatQp(ug?.qp ?? 0),
        sub: (ug?.qp ?? 0).toLocaleString(),
        accent: "var(--accent-gold)",
        iconUrl: iconOf(1),
      },
      {
        label: "圣晶石",
        value: (ug?.stone ?? 0).toLocaleString(),
        sub: `免费 ${ug?.freeStone ?? 0} · 付费 ${ug?.chargeStone ?? 0}`,
        accent: "var(--accent-cyan)",
        iconUrl: iconOf(2),
      },
      {
        label: "呼符",
        value: cnt(4001).toLocaleString(),
        sub: "单抽召唤券",
        accent: "var(--accent-gold)",
        iconUrl: iconOf(4001),
      },
      {
        label: "绿方块",
        value: (ug?.mana ?? 0).toLocaleString(),
        sub: "魔力棱镜",
        accent: "var(--status-safe)",
        iconUrl: iconOf(3),
      },
      {
        label: "金方块",
        value: (ug?.rarePri ?? 0).toLocaleString(),
        sub: "稀有魔力棱镜",
        accent: "var(--accent-gold)",
        iconUrl: iconOf(18, RARE_PRISM_ICON_FALLBACK),
      },
      {
        label: "白方块",
        value: cnt(46).toLocaleString(),
        sub: "纯净棱镜",
        accent: "var(--text-primary)",
        iconUrl: iconOf(46),
      },
      {
        label: "迦勒底梦火",
        value: cnt(1000).toLocaleString(),
        sub: "羁绊上限解放",
        accent: "var(--status-bond)",
        iconUrl: iconOf(1000),
      },
      {
        label: "圣杯",
        value: cnt(7999).toLocaleString(),
        sub: "等级上限解放",
        accent: "var(--accent-gold)",
        iconUrl: iconOf(7999),
      },
      {
        label: "传承结晶",
        value: cnt(6999).toLocaleString(),
        sub: "技能满级强化",
        accent: "var(--accent-cyan)",
        iconUrl: iconOf(6999),
      },
      {
        label: "金苹果",
        value: cnt(100).toLocaleString(),
        sub: `银 ${cnt(101)} · 铜 ${cnt(102)} · 蓝 ${cnt(104)}`,
        accent: "var(--status-warn)",
        iconUrl: iconOf(100),
      },
      {
        label: "巡灵之叶",
        value: cnt(48).toLocaleString(),
        sub: "活动从者兑换",
        accent: "var(--status-safe)",
        iconUrl: iconOf(48),
      },
      {
        label: "星光之砂",
        value: cnt(50).toLocaleString(),
        sub: "职阶星盘强化",
        accent: "var(--accent-cyan)",
        iconUrl: iconOf(50),
      },
    ];
  }, [account, itemCountMap, itemIconMap]);

  // 6. Filtered Material & Item Grid (syncs userGame currencies QP / Stone / Mana / RarePri & hides duplicate/obsolete internal entries)
  const effectiveItems = useMemo(() => {
    const hasRarePrism = items.some((it) => it.id === 18);
    if (hasRarePrism) return items;
    const syntheticRarePrism: MasterItem = {
      id: 18,
      name: "稀有魔力棱镜",
      itemType: "rarePri",
      category: "currency",
      icon: RARE_PRISM_ICON_FALLBACK,
      background: "gold",
    };
    return [syntheticRarePrism, ...items].sort((a, b) => a.id - b.id);
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    const ug = account?.userInfo;
    const nowSec = Math.floor(Date.now() / 1000);
    const list = effectiveItems
      .map((it) => {
        const c = itemCountMap.get(it.id) ?? { warehouse: 0, presentBox: 0 };
        // FGO stores QP (1), Saint Quartz (2), Mana Prism (3), and Rare Prism (18) in userGame instead of userItem
        let warehouse = c.warehouse;
        if (ug) {
          if (it.id === 1) warehouse = ug.qp ?? 0;
          else if (it.id === 2) warehouse = ug.stone ?? 0;
          else if (it.id === 3) warehouse = ug.mana ?? 0;
          else if (it.id === 18) warehouse = ug.rarePri ?? 0;
        }
        const endedAt = it.endedAt ?? 0;
        const isExpired =
          (it.itemType === "friendshipUpItem" || it.itemType === "itemSelect") &&
          endedAt > 0 &&
          endedAt < nowSec;
        return {
          item: it,
          warehouse,
          presentBox: c.presentBox,
          total: warehouse + c.presentBox,
          isExpired,
          expiryLabel:
            it.itemType === "friendshipUpItem" || it.itemType === "itemSelect"
              ? formatItemExpiry(endedAt)
              : null,
        };
      })
      .filter((r) => {
        // Filter out internal split-stone entries (id 6/7), expired timed teapot/ticket batches, and zero-count legacy entries
        if (r.item.id === 6 || r.item.id === 7) return false;
        if (r.isExpired) return false;
        if (r.item.itemType === "rpAdd" && r.total === 0) return false;
        if (
          r.item.itemType === "stoneFragments" &&
          r.item.id !== 16 &&
          r.total === 0
        ) {
          return false;
        }
        if (itemCat === "present_only") {
          if (r.presentBox === 0) return false;
        } else if (itemCat !== "all" && r.item.category !== itemCat) {
          return false;
        }
        if (hideZeroItems && r.total === 0) return false;
        // Skip noisy unowned old ticket/select items when viewing "all"
        if (itemCat === "all" && r.item.category === "other" && r.total === 0) {
          return false;
        }
        if (q && !r.item.name.toLowerCase().includes(q)) return false;
        return true;
      });

    if (itemSort === "count_desc") {
      list.sort((a, b) => b.total - a.total || a.item.id - b.item.id);
    } else if (itemSort === "count_asc") {
      list.sort((a, b) => a.total - b.total || a.item.id - b.item.id);
    }
    return list;
  }, [
    effectiveItems,
    account,
    itemCountMap,
    itemCat,
    itemSearch,
    itemSort,
    hideZeroItems,
  ]);

  // 7. Servant Coins & Command Codes
  const coinRows = useMemo(() => {
    const q = coinSearch.trim().toLowerCase();
    const rows = Object.entries(account?.servantCoins ?? [])
      .map(([sidStr, num]) => {
        const sid = Number(sidStr);
        const svt = servantMap.get(sid);
        return { sid, num, svt };
      })
      .filter((r) => {
        if (!q) return true;
        const name = `${r.svt?.master.name ?? ""} ${r.svt?.master.cnName ?? ""} ${r.sid}`.toLowerCase();
        return name.includes(q);
      })
      .sort((a, b) => b.num - a.num);
    return rows;
  }, [account, servantMap, coinSearch]);

  const totalCoins = useMemo(
    () => Object.values(account?.servantCoins ?? {}).reduce((a, b) => a + b, 0),
    [account]
  );

  const ccStats = useMemo(() => {
    const heldMap = account?.commandCodes ?? {};
    const engMap = account?.commandCodeEngravings ?? {};
    const byRarity: Record<number, { ownedKinds: number; totalCopies: number; masterTotal: number }> = {};
    let totalOwnedKinds = 0;
    let totalCopies = 0;
    let totalEngravedCount = 0;
    for (const cc of commandCodes) {
      if (!byRarity[cc.rarity]) {
        byRarity[cc.rarity] = { ownedKinds: 0, totalCopies: 0, masterTotal: 0 };
      }
      byRarity[cc.rarity].masterTotal++;
      const c = heldMap[String(cc.id)] ?? 0;
      if (c > 0) {
        byRarity[cc.rarity].ownedKinds++;
        byRarity[cc.rarity].totalCopies += c;
        totalOwnedKinds++;
        totalCopies += c;
      }
      const engs = engMap[String(cc.id)] ?? [];
      totalEngravedCount += engs.length;
    }
    const q = ccSearch.trim().toLowerCase();
    const list = commandCodes
      .map((cc) => {
        const count = heldMap[String(cc.id)] ?? 0;
        const engravings: CommandCodeEngraving[] = engMap[String(cc.id)] ?? [];
        return { cc, count, engravings };
      })
      .filter((r) => {
        if (ccOnlyEngraved && r.engravings.length === 0) return false;
        if (!q) return true;
        const effectText = translateFgoJpEffect(r.cc.detail ?? "").toLowerCase();
        const engNames = r.engravings
          .map((e) => servantMap.get(e.svtId)?.master.name ?? "")
          .join(" ")
          .toLowerCase();
        return (
          r.cc.name.toLowerCase().includes(q) ||
          effectText.includes(q) ||
          engNames.includes(q)
        );
      })
      .sort(
        (a, b) =>
          (b.count > 0 ? 1 : 0) - (a.count > 0 ? 1 : 0) ||
          b.cc.rarity - a.cc.rarity ||
          b.cc.collectionNo - a.cc.collectionNo
      );

    return { byRarity, totalOwnedKinds, totalCopies, totalEngravedCount, list };
  }, [account, commandCodes, ccSearch, ccOnlyEngraved, servantMap]);

  if (!account) {
    return (
      <div className="rounded-2xl chaldea-panel p-10 text-center space-y-3">
        <div className="text-sm font-medium" style={{ color: "var(--text-primary)" }}>
          尚未导入账号数据
        </div>
        <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
          导入 FGO 登录抓包（ac.php）后，即可查看仓库、灵基保管室、礼物箱全量资产与材料库存统计。
        </div>
        <button
          onClick={onOpenImport}
          className="px-4 py-1.5 rounded-xl text-xs font-semibold"
          style={{
            background: "var(--accent-gold)",
            color: "var(--accent-gold-ink)",
          }}
        >
          立即导入数据
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {!account.hasFullInventory && (
        <div
          className="rounded-xl border px-4 py-3 flex items-center justify-between gap-3 text-sm"
          style={{
            background: "var(--status-warn-bg)",
            borderColor: "var(--status-warn)",
            color: "var(--status-warn)",
          }}
        >
          <span className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            检测到旧版缓存账号，缺少种火/芙芙/礼物箱/材料/硬币/纹章数据，请重新导入一次抓包以完整显示。
          </span>
          <button
            onClick={onOpenImport}
            className="px-3.5 py-1.5 rounded-lg font-semibold shrink-0 cursor-pointer"
            style={{
              background: "var(--accent-gold)",
              color: "var(--accent-gold-ink)",
            }}
          >
            立即重新导入
          </button>
        </div>
      )}

      {/* Key Currencies & Rare Resources Overview (I03 / I04: spacious typography + balanced right icon anchor) */}
      <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-3">
        {keyResources.map((r) => (
          <div
            key={r.label}
            className="rounded-2xl chaldea-panel chaldea-lift px-4 py-3 flex items-center justify-between gap-2.5"
          >
            <div className="min-w-0 flex-1 flex flex-col justify-between">
              <span
                className="text-[13px] font-semibold leading-tight"
                style={{ color: "var(--text-secondary)" }}
              >
                {r.label}
              </span>
              <span
                className="text-[22px] font-bold tabular-nums leading-tight mt-1 tracking-tight"
                style={{ color: r.accent }}
              >
                {r.value}
              </span>
              <span
                className="text-xs truncate tabular-nums mt-1"
                style={{ color: "var(--text-muted)" }}
                title={r.sub}
              >
                {r.sub}
              </span>
            </div>
            <div
              className="w-11 h-11 rounded-xl border flex items-center justify-center shrink-0"
              style={{
                background: "var(--bg-control)",
                borderColor: "var(--border-subtle)",
              }}
            >
              {r.iconUrl ? (
                <img
                  src={r.iconUrl}
                  alt={r.label}
                  loading="lazy"
                  draggable={false}
                  className="w-9 h-9 object-contain"
                />
              ) : (
                <Gem
                  className="w-6 h-6"
                  style={{ color: r.accent }}
                />
              )}
            </div>
          </div>
        ))}
      </section>

      {/* Sub-Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="inline-flex rounded-xl border chaldea-divider p-1 text-sm"
          style={{ background: "var(--bg-control)" }}
        >
          <button
            onClick={() => handleSelectSubTab("warehouse")}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg font-medium transition-colors duration-150 cursor-pointer"
            style={
              subTab === "warehouse"
                ? {
                    background: "var(--accent-gold-bg)",
                    color: "var(--accent-gold)",
                    fontWeight: 600,
                  }
                : { color: "var(--text-secondary)" }
            }
          >
            <Layers className="w-4 h-4" />
            仓库 / 保管室 / 礼物箱总览
          </button>
          <button
            onClick={() => handleSelectSubTab("materials")}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg font-medium transition-colors duration-150 cursor-pointer"
            style={
              subTab === "materials"
                ? {
                    background: "var(--accent-cyan-bg)",
                    color: "var(--accent-cyan)",
                    fontWeight: 600,
                  }
                : { color: "var(--text-secondary)" }
            }
          >
            <Gem className="w-4 h-4" />
            材料与道具库存 ({items.length})
          </button>
          <button
            onClick={() => handleSelectSubTab("coins")}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg font-medium transition-colors duration-150 cursor-pointer"
            style={
              subTab === "coins"
                ? {
                    background: "var(--accent-gold-bg)",
                    color: "var(--accent-gold)",
                    fontWeight: 600,
                  }
                : { color: "var(--text-secondary)" }
            }
          >
            <Coins className="w-4 h-4" />
            从者硬币 ({coinRows.length})
          </button>
          <button
            onClick={() => handleSelectSubTab("cc")}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg font-medium transition-colors duration-150 cursor-pointer"
            style={
              subTab === "cc"
                ? {
                    background: "var(--status-bond-bg)",
                    color: "var(--status-bond)",
                    fontWeight: 600,
                  }
                : { color: "var(--text-secondary)" }
            }
          >
            <Shield className="w-4 h-4" />
            指令纹章 ({ccStats.totalOwnedKinds}/{commandCodes.length})
          </button>
          <button
            onClick={() => handleSelectSubTab("class_score")}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg font-medium transition-colors duration-150 cursor-pointer"
            style={
              subTab === "class_score"
                ? {
                    background: "var(--accent-cyan-bg)",
                    color: "var(--accent-cyan)",
                    fontWeight: 600,
                  }
                : { color: "var(--text-secondary)" }
            }
          >
            <Compass className="w-4 h-4" />
            星图进度
          </button>
        </div>

        <span className="text-xs" style={{ color: "var(--text-muted)" }}>
          数据时间：{account.importedAt}（礼物箱均已单列展示）
        </span>
      </div>

      {/* TAB 1: Warehouse / Second Archive / Present Box Overview */}
      {subTab === "warehouse" && (
        <div className="space-y-4">
          {/* Bond SQ Mine Dashboard + Bond 0..15 SVG Histogram + Hall of Fame (#10) */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            {/* Left 7 cols: Bond SQ Mine + SVG Bond 0..15 Histogram */}
            <section className="xl:col-span-7 rounded-2xl chaldea-panel p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3
                  className="text-[15px] font-bold flex items-center gap-2"
                  style={{ color: "var(--accent-gold)" }}
                >
                  <Sparkles className="w-4 h-4" />
                  羁绊圣晶石矿藏 & 羁绊金字塔
                </h3>
                <div className="flex flex-wrap items-center gap-1.5 text-xs tabular-nums">
                  <span
                    title={`按当前进度与现有梦火实际可挖圣晶石：\n• 10绊前免费矿：${bondAnalytics.remainingSqPre10.toLocaleString()} 石\n• 已喂梦火未挖满（${bondAnalytics.openedUnminedDreamfireSlots} 格）：${bondAnalytics.openedUnminedSq.toLocaleString()} 石\n• 背包/礼物箱库存梦火（${bondAnalytics.inventoryDreamfire} 个）：${bondAnalytics.inventoryDreamfireSq.toLocaleString()} 石`}
                    className="px-2.5 py-1 rounded-lg font-bold cursor-help border"
                    style={{
                      background: "var(--accent-gold-bg)",
                      borderColor: "var(--accent-gold-border)",
                      color: "var(--accent-gold)",
                    }}
                  >
                    当前实可挖 {bondAnalytics.realisticMineableSq.toLocaleString()} 石
                  </span>
                  <span
                    title="假设当前持有全部从者未来都喂满至 15 绊的理论上限"
                    className="px-2 py-1 rounded-lg"
                    style={{
                      background: "var(--bg-control)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    理论满15绊 {bondAnalytics.remainingSqTotal.toLocaleString()} 石
                  </span>
                  <span
                    className="px-2 py-1 rounded-lg"
                    style={{
                      background: "var(--bg-control)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    梦火区已收割 {bondAnalytics.harvestedSq10to15.toLocaleString()} 石
                  </span>
                </div>
              </div>

              {/* Responsive 16-Column Bond 0..15 Distribution Bar Chart */}
              <div className="rounded-xl border p-3.5 sm:p-4" style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)" }}>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs mb-3" style={{ color: "var(--text-muted)" }}>
                  <span className="font-medium" style={{ color: "var(--text-secondary)" }}>
                    持有从者羁绊等级分布（共 {bondAnalytics.ownedCount} 位）
                  </span>
                  <div className="flex items-center gap-3">
                    <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ background: "var(--text-muted)" }} />0-5</span>
                    <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ background: "var(--accent-cyan)" }} />6-9</span>
                    <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ background: "var(--status-bond)" }} />10-14</span>
                    <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ background: "var(--accent-gold)" }} />15满</span>
                  </div>
                </div>
                <div className="w-full grid grid-cols-[repeat(16,minmax(0,1fr))] gap-1 sm:gap-1.5 items-end pt-1">
                  {bondAnalytics.rankCounts.map((cnt, rk) => {
                    const pct =
                      bondAnalytics.ownedCount > 0
                        ? (cnt / bondAnalytics.ownedCount) * 100
                        : 0;
                    const barHeightPct =
                      cnt > 0
                        ? Math.max(6, Math.round((cnt / bondAnalytics.maxRankCount) * 100))
                        : 0;
                    const fill =
                      rk === 15
                        ? "var(--accent-gold)"
                        : rk >= 10
                        ? "var(--status-bond)"
                        : rk >= 6
                        ? "var(--accent-cyan)"
                        : "var(--text-muted)";
                    const tierLabel =
                      rk === 15
                        ? "满绊殿堂"
                        : rk >= 10
                        ? "梦火推进区 (10-14绊)"
                        : rk >= 6
                        ? "圣晶石成长区 (6-9绊)"
                        : "基础羁绊区 (0-5绊)";
                    const tooltipText = `羁绊 Lv.${rk} · ${tierLabel}\n从者数量：${cnt} 位\n占持有比例：${pct.toFixed(1)}%（${cnt} / ${bondAnalytics.ownedCount}）`;

                    return (
                      <div
                        key={rk}
                        data-tooltip={tooltipText}
                        className="group flex flex-col items-center justify-end min-w-0 rounded-lg py-1 transition-colors hover:bg-[var(--bg-subtle)] cursor-default select-none"
                      >
                        <div className="w-full h-40 sm:h-48 flex flex-col items-center justify-end px-0.5">
                          <span
                            className="text-[11px] sm:text-xs font-semibold tabular-nums leading-none mb-1 transition-transform duration-150 group-hover:-translate-y-0.5 shrink-0"
                            style={{
                              color:
                                cnt > 0
                                  ? rk === 15
                                    ? "var(--accent-gold)"
                                    : "var(--text-secondary)"
                                  : "transparent",
                            }}
                          >
                            {cnt > 0 ? cnt : "0"}
                          </span>
                          <div
                            className="w-full max-w-[36px] rounded-t-md transition-all duration-200 group-hover:brightness-115 shrink-0"
                            style={{
                              height:
                                cnt > 0
                                  ? `${Math.max(5, Math.round(barHeightPct * 0.85))}%`
                                  : "4px",
                              minHeight: cnt > 0 ? "8px" : "4px",
                              background: fill,
                              opacity: cnt > 0 ? 0.92 : 0.22,
                              boxShadow:
                                cnt > 0 && rk === 15
                                  ? "0 0 10px -2px var(--accent-gold)"
                                  : undefined,
                            }}
                          />
                        </div>
                        <div
                          className="w-full border-t pt-1.5 mt-0.5 text-center text-[11px] sm:text-xs tabular-nums leading-none"
                          style={{
                            borderColor: "var(--border-subtle)",
                            color: rk === 15 ? "var(--accent-gold)" : "var(--text-secondary)",
                            fontWeight: rk === 15 ? 700 : 500,
                          }}
                        >
                          {rk}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Bond 15 Hall of Fame Wall */}
              {bondAnalytics.max15List.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold flex items-center gap-1.5" style={{ color: "var(--accent-gold)" }}>
                      <Crown className="w-3.5 h-3.5" />
                      满 15 绊真爱殿堂 ({bondAnalytics.max15List.length} 位)
                    </span>
                    <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                      点击头像查看从者详情
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
                    {bondAnalytics.max15List.map((s) => (
                      <button
                        key={s.master.id}
                        type="button"
                        onClick={() => onOpenServantDetail?.(s.master.id)}
                        title={`${s.master.name}（绊15 满 · 点击查看详情）`}
                        className="group w-full flex items-center gap-2.5 p-2 rounded-xl border chaldea-lift cursor-pointer hover:brightness-105"
                        style={{
                          background: "var(--bg-card-in-team)",
                          borderColor: "var(--accent-gold-border)",
                        }}
                      >
                        <img
                          src={resolveFgoImageUrl(s.master.face)}
                          alt={s.master.name}
                          className="w-11 h-11 rounded-lg object-cover border shrink-0"
                          style={{ borderColor: "var(--accent-gold)" }}
                        />
                        <div className="text-left min-w-0 flex-1">
                          <div className="text-xs font-bold truncate" style={{ color: "var(--text-primary)" }}>
                            {s.master.name}
                          </div>
                          <div className="text-[11px] font-semibold mt-0.5 flex items-center gap-1" style={{ color: "var(--accent-gold)" }}>
                            <span>绊 15</span>
                            <span>★{s.master.rarity}</span>
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </section>

            {/* Right 5 cols: Nearest +30 SQ Harvest Leaderboard */}
            <section className="xl:col-span-5 rounded-2xl chaldea-panel p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[15px] font-bold flex items-center gap-2" style={{ color: "var(--status-bond)" }}>
                  <Gem className="w-4 h-4" />
                  临门一脚 · 即将出 30 石
                </h3>
                <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                  绊 10~14 距下级最近 TOP 8
                </span>
              </div>
              {bondAnalytics.near30SqTop.length === 0 ? (
                <div className="text-xs py-8 text-center" style={{ color: "var(--text-muted)" }}>
                  当前暂无处于绊 10~14 推进中的从者
                </div>
              ) : (
                <div className="space-y-2">
                  {bondAnalytics.near30SqTop.map((s) => {
                    const pct = Math.round(s.rankProgress * 100);
                    return (
                      <button
                        key={s.master.id}
                        type="button"
                        onClick={() => onOpenServantDetail?.(s.master.id)}
                        className="w-full flex items-center gap-2.5 p-2 rounded-xl border chaldea-lift text-left cursor-pointer hover:bg-[var(--bg-subtle)]"
                        style={{
                          background: "var(--bg-control)",
                          borderColor: "var(--border-subtle)",
                        }}
                      >
                        <img
                          src={resolveFgoImageUrl(s.master.face)}
                          alt={s.master.name}
                          className="w-9 h-9 rounded-lg object-cover border shrink-0"
                          style={{ borderColor: "var(--rarity-5)" }}
                        />
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-semibold truncate" style={{ color: "var(--text-primary)" }}>
                              {s.master.name}
                            </span>
                            <span className="font-bold tabular-nums shrink-0" style={{ color: "var(--accent-gold)" }}>
                              差 {s.needNextLv.toLocaleString()}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <div className="flex-1 h-1.5 rounded-full overflow-hidden" style={{ background: "var(--bg-card)" }}>
                              <div
                                className="h-full rounded-full"
                                style={{
                                  width: `${pct}%`,
                                  background:
                                    s.bondCategory === "capped"
                                      ? "var(--status-danger)"
                                      : "var(--status-bond)",
                                }}
                              />
                            </div>
                            <span className="text-[10px] tabular-nums shrink-0" style={{ color: "var(--text-secondary)" }}>
                              绊{s.bondRank}→{s.bondRank + 1} ({pct}%)
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          </div>

          {/* 4-Category Summary Table */}
          <section className="rounded-2xl chaldea-panel overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr
                  className="border-b chaldea-divider text-xs"
                  style={{ background: "var(--bg-control)", color: "var(--text-secondary)" }}
                >
                  <th className="py-3 px-5">资产大类</th>
                  <th className="py-3 px-4 text-right">
                    <span className="inline-flex items-center gap-1.5">
                      <Box className="w-4 h-4" /> 普通仓库
                    </span>
                  </th>
                  <th className="py-3 px-4 text-right">
                    <span className="inline-flex items-center gap-1.5">
                      <Archive className="w-4 h-4" /> 灵基保管室
                    </span>
                  </th>
                  <th className="py-3 px-4 text-right">
                    <span className="inline-flex items-center gap-1.5" style={{ color: "var(--accent-gold)" }}>
                      <Gift className="w-4 h-4" /> 礼物箱（单列）
                    </span>
                  </th>
                  <th className="py-3 px-5 text-right">总计</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {[
                  {
                    name: `从者（去重 ${servantStats.uniqueTotal} 位）`,
                    wh: servantStats.totalWh,
                    st: servantStats.totalSt,
                    pb: servantStats.totalPb,
                  },
                  {
                    name: "概念礼装（含活动 / 经验 / 情人节 / 绊礼装）",
                    wh: ceStats.totalWh,
                    st: ceStats.totalSt,
                    pb: ceStats.totalPb,
                  },
                  {
                    name: "种火（睿智业火 / 猛火 / 大火）",
                    wh: expStats.totalWh,
                    st: expStats.totalSt,
                    pb: expStats.totalPb,
                  },
                  {
                    name: "芙芙（HP / ATK 强化卡）",
                    wh: fouStats.totalWh,
                    st: fouStats.totalSt,
                    pb: fouStats.totalPb,
                  },
                ].map((row) => (
                  <tr key={row.name} className="border-b chaldea-divider last:border-b-0">
                    <td className="py-3.5 px-5 font-semibold" style={{ color: "var(--text-primary)" }}>
                      {row.name}
                    </td>
                    <td className="py-3.5 px-4 text-right font-medium text-[15px]" style={{ color: "var(--text-primary)" }}>
                      {row.wh.toLocaleString()}
                    </td>
                    <td className="py-3.5 px-4 text-right font-medium text-[15px]" style={{ color: "var(--accent-cyan)" }}>
                      {row.st.toLocaleString()}
                    </td>
                    <td className="py-3.5 px-4 text-right font-semibold text-[15px]" style={{ color: "var(--accent-gold)" }}>
                      {row.pb.toLocaleString()}
                    </td>
                    <td className="py-3.5 px-5 text-right font-bold text-base" style={{ color: "var(--status-safe)" }}>
                      {(row.wh + row.st + row.pb).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {/* Grid: Servants by Rarity & Class */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Servants by Rarity & Class */}
            <section className="rounded-2xl chaldea-panel p-5 space-y-3.5">
              <h3 className="text-[15px] font-bold flex items-center gap-2" style={{ color: "var(--accent-gold)" }}>
                <Swords className="w-4.5 h-4.5" />
                从者分布 · 按稀有度与职阶
              </h3>
              {/* Lightweight SVG Donut Chart for Servant Rarity Breakdown */}
              {(() => {
                const palette: Record<number, string> = {
                  5: "#f0c264",
                  4: "#d99b38",
                  3: "#7ca2d6",
                  2: "#b47246",
                  1: "#8a6d56",
                  0: "#64748b",
                };
                const segs = [5, 4, 3, 2, 1, 0]
                  .map((r) => ({ r, count: servantStats.byRarity[r]?.unique.size ?? 0, color: palette[r] }))
                  .filter((x) => x.count > 0);
                const total = segs.reduce((s, x) => s + x.count, 0) || 1;
                const radius = 26;
                const circ = 2 * Math.PI * radius;
                let offset = 0;
                return (
                  <div className="flex items-center gap-4 p-2.5 rounded-xl border" style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)" }}>
                    <svg width="68" height="68" viewBox="0 0 68 68" className="shrink-0 -rotate-90">
                      {segs.map((seg) => {
                        const len = (seg.count / total) * circ;
                        const el = (
                          <circle
                            key={seg.r}
                            cx="34"
                            cy="34"
                            r={radius}
                            fill="none"
                            stroke={seg.color}
                            strokeWidth="9"
                            strokeDasharray={`${len} ${circ}`}
                            strokeDashoffset={-offset}
                          >
                            <title>★{seg.r}：{seg.count} 位 ({Math.round((seg.count / total) * 100)}%)</title>
                          </circle>
                        );
                        offset += len;
                        return el;
                      })}
                    </svg>
                    <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs tabular-nums">
                      {segs.map((seg) => (
                        <span key={seg.r} className="inline-flex items-center gap-1">
                          <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ background: seg.color }} />
                          <span style={{ color: "var(--text-secondary)" }}>★{seg.r}</span>
                          <strong style={{ color: "var(--text-primary)" }}>{seg.count}</strong>
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })()}
              <table className="w-full text-sm border-collapse tabular-nums">
                <thead>
                  <tr className="border-b chaldea-divider text-xs" style={{ color: "var(--text-secondary)" }}>
                    <th className="py-2 text-left">星级</th>
                    <th className="py-2 text-right">去重人数</th>
                    <th className="py-2 text-right">普通仓库</th>
                    <th className="py-2 text-right">灵基保管室</th>
                    <th className="py-2 text-right">礼物箱</th>
                  </tr>
                </thead>
                <tbody>
                  {[5, 4, 3, 2, 1, 0].map((r) => {
                    const b = servantStats.byRarity[r];
                    if (!b) return null;
                    return (
                      <tr key={r} className="border-b chaldea-divider last:border-b-0">
                        <td className="py-2.5 font-semibold" style={{ color: "var(--accent-gold)" }}>
                          ★{r}
                        </td>
                        <td className="py-2.5 text-right font-bold" style={{ color: "var(--text-primary)" }}>
                          {b.unique.size}
                        </td>
                        <td className="py-2.5 text-right" style={{ color: "var(--text-primary)" }}>
                          {b.warehouse}
                        </td>
                        <td className="py-2.5 text-right" style={{ color: "var(--accent-cyan)" }}>
                          {b.storage}
                        </td>
                        <td className="py-2.5 text-right" style={{ color: "var(--accent-gold)" }}>
                          {b.presentBox}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              {/* Servants by Class (3x5 spacious grid with full official class names & full labels) */}
              <h4 className="text-[13px] font-semibold pt-2" style={{ color: "var(--text-secondary)" }}>
                按职阶统计（去重人数 · 仓库 / 保管室 / 礼物箱）
              </h4>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {CLASS_ORDER.map((cls) => {
                  const b = servantStats.byClass[cls];
                  if (!b) return null;
                  return (
                    <div
                      key={cls}
                      className="rounded-xl border chaldea-lift px-3 py-2.5 tabular-nums"
                      style={{
                        background: "var(--bg-control)",
                        borderColor: "var(--border-subtle)",
                      }}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="inline-flex items-center gap-1.5 text-sm font-semibold whitespace-nowrap" style={{ color: "var(--text-primary)" }}>
                          <FgoClassIcon classNameName={cls} size="w-4.5 h-4.5" />
                          {CLASS_CN_FULL_MAP[cls] ?? cls}
                        </span>
                        <span className="text-sm font-bold" style={{ color: "var(--accent-gold)" }}>
                          {b.unique.size} 位
                        </span>
                      </div>
                      <div className="text-xs mt-1 flex flex-wrap items-center gap-x-2" style={{ color: "var(--text-secondary)" }}>
                        <span>仓库 <strong style={{ color: "var(--text-primary)" }}>{b.warehouse}</strong></span>
                        <span>保管室 <strong style={{ color: "var(--accent-cyan)" }}>{b.storage}</strong></span>
                        {b.presentBox > 0 && (
                          <span>礼物箱 <strong style={{ color: "var(--accent-gold)" }}>{b.presentBox}</strong></span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* CEs by Rarity & Category */}
            <section className="rounded-2xl chaldea-panel p-5 space-y-3.5">
              <h3 className="text-[15px] font-bold flex items-center gap-2" style={{ color: "var(--accent-cyan)" }}>
                <Sparkles className="w-4.5 h-4.5" />
                礼装分布 · 按稀有度与分类
              </h3>
              <table className="w-full text-sm border-collapse tabular-nums">
                <thead>
                  <tr className="border-b chaldea-divider text-xs" style={{ color: "var(--text-secondary)" }}>
                    <th className="py-2 text-left">稀有度</th>
                    <th className="py-2 text-right">普通仓库</th>
                    <th className="py-2 text-right">灵基保管室</th>
                    <th className="py-2 text-right">礼物箱</th>
                    <th className="py-2 text-right">小计</th>
                  </tr>
                </thead>
                <tbody>
                  {[5, 4, 3, 2, 1].map((r) => {
                    const b = ceStats.byRarity[r];
                    if (!b) return null;
                    return (
                      <tr key={r} className="border-b chaldea-divider last:border-b-0">
                        <td className="py-2.5 font-semibold" style={{ color: "var(--accent-gold)" }}>
                          ★{r}
                        </td>
                        <td className="py-2.5 text-right" style={{ color: "var(--text-primary)" }}>
                          {b.warehouse.toLocaleString()}
                        </td>
                        <td className="py-2.5 text-right" style={{ color: "var(--accent-cyan)" }}>
                          {b.storage.toLocaleString()}
                        </td>
                        <td className="py-2.5 text-right" style={{ color: "var(--accent-gold)" }}>
                          {b.presentBox.toLocaleString()}
                        </td>
                        <td className="py-2.5 text-right font-bold" style={{ color: "var(--status-safe)" }}>
                          {(b.warehouse + b.storage + b.presentBox).toLocaleString()}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              <h4 className="text-[13px] font-semibold pt-2" style={{ color: "var(--text-secondary)" }}>
                按官方分类统计
              </h4>
              <table className="w-full text-sm border-collapse tabular-nums">
                <thead>
                  <tr className="border-b chaldea-divider text-xs" style={{ color: "var(--text-secondary)" }}>
                    <th className="py-2 text-left">官方分类</th>
                    <th className="py-2 text-right">普通仓库</th>
                    <th className="py-2 text-right">灵基保管室</th>
                    <th className="py-2 text-right">礼物箱</th>
                    <th className="py-2 text-right">小计</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(ceStats.byFlag)
                    .sort(
                      (a, b) =>
                        b[1].warehouse +
                        b[1].storage +
                        b[1].presentBox -
                        (a[1].warehouse + a[1].storage + a[1].presentBox)
                    )
                    .map(([flag, b]) => (
                      <tr key={flag} className="border-b chaldea-divider last:border-b-0">
                        <td className="py-2.5 font-medium" style={{ color: "var(--text-primary)" }}>
                          {CE_FLAG_LABELS[flag] ?? flag}
                        </td>
                        <td className="py-2.5 text-right font-medium" style={{ color: "var(--text-primary)" }}>
                          {b.warehouse.toLocaleString()}
                        </td>
                        <td className="py-2.5 text-right font-medium" style={{ color: "var(--accent-cyan)" }}>
                          {b.storage.toLocaleString()}
                        </td>
                        <td className="py-2.5 text-right font-medium" style={{ color: "var(--accent-gold)" }}>
                          {b.presentBox.toLocaleString()}
                        </td>
                        <td className="py-2.5 text-right font-bold" style={{ color: "var(--status-safe)" }}>
                          {(b.warehouse + b.storage + b.presentBox).toLocaleString()}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </section>
          </div>

          {/* Grid: EXP Cards & Fou Cards */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* EXP Cards */}
            <section className="rounded-2xl chaldea-panel p-5 space-y-3.5">
              <h3 className="text-[15px] font-bold" style={{ color: "var(--accent-gold)" }}>
                种火分布 · 按星级与职阶
              </h3>
              <table className="w-full text-sm border-collapse tabular-nums">
                <thead>
                  <tr className="border-b chaldea-divider text-xs" style={{ color: "var(--text-secondary)" }}>
                    <th className="py-2 text-left">稀有度</th>
                    <th className="py-2 text-right">普通仓库</th>
                    <th className="py-2 text-right">灵基保管室</th>
                    <th className="py-2 text-right">礼物箱</th>
                    <th className="py-2 text-right">合计</th>
                  </tr>
                </thead>
                <tbody>
                  {[5, 4, 3, 2, 1].map((r) => {
                    const b = expStats.byRarity[r];
                    if (!b) return null;
                    const lbl =
                      r === 5
                        ? "★5 睿智的业火"
                        : r === 4
                        ? "★4 睿智的猛火"
                        : r === 3
                        ? "★3 睿智的大火"
                        : `★${r} 种火`;
                    return (
                      <tr key={r} className="border-b chaldea-divider last:border-b-0">
                        <td className="py-2.5 font-medium" style={{ color: "var(--text-primary)" }}>
                          {lbl}
                        </td>
                        <td className="py-2.5 text-right">{b.warehouse.toLocaleString()}</td>
                        <td className="py-2.5 text-right" style={{ color: "var(--accent-cyan)" }}>
                          {b.storage.toLocaleString()}
                        </td>
                        <td className="py-2.5 text-right font-semibold" style={{ color: "var(--accent-gold)" }}>
                          {b.presentBox.toLocaleString()}
                        </td>
                        <td className="py-2.5 text-right font-bold" style={{ color: "var(--status-safe)" }}>
                          {(b.warehouse + b.storage + b.presentBox).toLocaleString()}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              <div className="flex flex-wrap gap-2 pt-1 text-xs tabular-nums">
                {Object.entries(expStats.byClass).map(([cls, b]) => (
                  <span
                    key={cls}
                    className="px-3 py-1.5 rounded-xl border"
                    style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)" }}
                  >
                    <strong style={{ color: "var(--text-primary)" }}>{cls}</strong>：仓库{" "}
                    <strong style={{ color: "var(--text-primary)" }}>{b.warehouse.toLocaleString()}</strong> · 保管室{" "}
                    <strong style={{ color: "var(--accent-cyan)" }}>{b.storage.toLocaleString()}</strong> · 礼物箱{" "}
                    <strong style={{ color: "var(--accent-gold)" }}>{b.presentBox.toLocaleString()}</strong>
                  </span>
                ))}
              </div>
            </section>

            {/* Fou Cards */}
            <section className="rounded-2xl chaldea-panel p-5 space-y-3.5">
              <h3 className="text-[15px] font-bold" style={{ color: "var(--status-bond)" }}>
                芙芙分布 · 按星级与 HP / ATK
              </h3>
              <table className="w-full text-sm border-collapse tabular-nums">
                <thead>
                  <tr className="border-b chaldea-divider text-xs" style={{ color: "var(--text-secondary)" }}>
                    <th className="py-2 text-left">种类</th>
                    <th className="py-2 text-right">普通仓库</th>
                    <th className="py-2 text-right">灵基保管室</th>
                    <th className="py-2 text-right">礼物箱</th>
                    <th className="py-2 text-right">合计</th>
                  </tr>
                </thead>
                <tbody>
                  {fouStats.rows.map((row) => (
                    <tr key={row.key} className="border-b chaldea-divider last:border-b-0">
                      <td className="py-2.5 font-medium" style={{ color: "var(--text-primary)" }}>
                        {row.label}
                      </td>
                      <td className="py-2.5 text-right">{row.warehouse.toLocaleString()}</td>
                      <td className="py-2.5 text-right" style={{ color: "var(--accent-cyan)" }}>
                        {row.storage.toLocaleString()}
                      </td>
                      <td className="py-2.5 text-right font-semibold" style={{ color: "var(--accent-gold)" }}>
                        {row.presentBox.toLocaleString()}
                      </td>
                      <td className="py-2.5 text-right font-bold" style={{ color: "var(--status-safe)" }}>
                        {(row.warehouse + row.storage + row.presentBox).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </div>
        </div>
      )}

      {/* TAB 5: Class Score & Grand Score Interactive Star Chart (#8 & #8.1) */}
      {subTab === "class_score" && (
        <ClassScorePanel
          account={account}
          servantMap={servantMap}
          serverMode={serverMode}
          onOpenServantDetail={onOpenServantDetail}
        />
      )}

      {/* TAB 2: Materials & Items Inventory */}
      {subTab === "materials" && (
        <div className="space-y-4">
          <section className="rounded-2xl chaldea-panel p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {Object.entries(ITEM_CAT_LABELS).map(([k, lbl]) => (
                <button
                  key={k}
                  onClick={() => setItemCat(k)}
                  className="px-3 py-1.5 rounded-lg border transition-colors duration-150 font-medium cursor-pointer"
                  style={
                    itemCat === k
                      ? {
                          background: "var(--accent-cyan-bg)",
                          borderColor: "var(--accent-cyan-border)",
                          boxShadow: "inset 0 0 0 0.75px var(--accent-cyan-border)",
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

            <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2.5 border-t chaldea-divider text-xs">
              <div className="relative w-72">
                <Search
                  className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2"
                  style={{ color: "var(--text-muted)" }}
                />
                <input
                  type="text"
                  value={itemSearch}
                  onChange={(e) => setItemSearch(e.target.value)}
                  placeholder="搜材料或道具名（如：黑灰 / 羽毛 / 心脏）..."
                  className="w-full rounded-xl chaldea-input pl-9 pr-3 py-2 text-sm"
                />
              </div>

              <div className="flex items-center gap-3">
                <AppCheckbox
                  checked={hideZeroItems}
                  onChange={setHideZeroItems}
                  tone="cyan"
                  size="md"
                  label="隐藏数量为 0"
                />
                <select
                  value={itemSort}
                  onChange={(e) =>
                    setItemSort(e.target.value as "default" | "count_desc" | "count_asc")
                  }
                  className="rounded-lg chaldea-input px-3 py-1.5 text-xs cursor-pointer"
                >
                  <option value="default">默认编号序</option>
                  <option value="count_desc">持有数量 ↓</option>
                  <option value="count_asc">持有数量 ↑（看缺口）</option>
                </select>
              </div>
            </div>
          </section>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-2.5">
            {filteredItems.map(({ item, warehouse, presentBox, total, expiryLabel }) => {
              const borderVar =
                item.background === "gold"
                  ? "var(--rarity-5)"
                  : item.background === "silver"
                  ? "var(--rarity-3)"
                  : item.background === "bronze"
                  ? "var(--rarity-low)"
                  : "var(--border-subtle)";

              return (
                <div
                  key={item.id}
                  className={`rounded-xl chaldea-card chaldea-lift p-2.5 flex items-center gap-2.5 border ${
                    total === 0 ? "opacity-50" : ""
                  }`}
                  style={{ borderColor: borderVar }}
                  title={`${item.name} (#${item.id})\n持有：${warehouse.toLocaleString()}${
                    presentBox > 0 ? `\n礼物箱：${presentBox.toLocaleString()}` : ""
                  }${expiryLabel ? `\n批次有效期至：${expiryLabel}` : ""}`}
                >
                  {item.icon && (
                    <img
                      src={resolveFgoImageUrl(item.icon)}
                      alt={item.name}
                      loading="lazy"
                      className="w-11 h-11 rounded-lg object-contain shrink-0 bg-black/20 p-0.5"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div
                      className="text-xs font-medium truncate"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {item.name}
                    </div>
                    <div
                      className="text-base font-bold tabular-nums leading-tight mt-0.5"
                      style={{
                        color:
                          total === 0
                            ? "var(--text-muted)"
                            : total < 20 &&
                              (item.category === "mat_gold" ||
                                item.category === "mat_silver" ||
                                item.category === "mat_bronze")
                            ? "var(--status-warn)"
                            : "var(--accent-gold)",
                      }}
                    >
                      {item.id === 1 ? formatQp(warehouse) : warehouse.toLocaleString()}
                    </div>
                    {expiryLabel && (
                      <div
                        className="text-[10px] tabular-nums truncate mt-0.5"
                        style={{ color: "var(--text-muted)" }}
                      >
                        至 {expiryLabel}
                      </div>
                    )}
                    {!expiryLabel && item.itemType === "friendshipUpItem" && (
                      <div
                        className="text-[10px] tabular-nums truncate mt-0.5"
                        style={{ color: "var(--text-muted)" }}
                      >
                        批次 #{item.id}
                      </div>
                    )}
                    {presentBox > 0 && (
                      <div
                        className="text-[11px] font-semibold tabular-nums"
                        style={{ color: "var(--accent-cyan)" }}
                      >
                        礼物箱 +{presentBox.toLocaleString()}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 3: Servant Coins (Dedicated full-width tab so outer page scroll & FloatingBackToTop work seamlessly) */}
      {subTab === "coins" && (
        <section className="rounded-2xl chaldea-panel p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-[15px] font-bold flex items-center gap-2" style={{ color: "var(--accent-gold)" }}>
                <Coins className="w-4.5 h-4.5" />
                从者硬币库存 ({coinRows.length} 位从者 · 共 {totalCoins.toLocaleString()} 枚)
              </h3>
            </div>
            <div className="relative w-64">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: "var(--text-muted)" }} />
              <input
                type="text"
                value={coinSearch}
                onChange={(e) => setCoinSearch(e.target.value)}
                placeholder="搜从者名或编号..."
                className="w-full rounded-lg chaldea-input pl-8 pr-7 py-1.5 text-xs"
              />
              {coinSearch && (
                <button
                  type="button"
                  onClick={() => setCoinSearch("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
                  style={{ color: "var(--text-muted)" }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-2.5">
            {coinRows.slice(0, coinLimit).map(({ sid, num, svt }) => (
              <div
                key={sid}
                className="rounded-xl border chaldea-lift px-3 py-2 flex items-center justify-between gap-2 text-sm"
                style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)" }}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {svt?.master.face && (
                    <img
                      src={resolveFgoImageUrl(svt.master.face)}
                      alt={svt.master.name}
                      loading="lazy"
                      className="w-10 h-10 rounded-lg object-cover shrink-0"
                    />
                  )}
                  <div className="min-w-0">
                    <div className="font-semibold truncate text-[13px]" style={{ color: "var(--text-primary)" }}>
                      {svt?.master.name ?? `#${sid}`}
                    </div>
                    <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                      ★{svt?.master.rarity ?? "?"}
                    </div>
                  </div>
                </div>
                <span
                  className="font-bold tabular-nums shrink-0 text-sm"
                  style={{ color: num >= 120 ? "var(--accent-gold)" : "var(--text-primary)" }}
                >
                  {num.toLocaleString()} 枚
                </span>
              </div>
            ))}
          </div>
          <LoadMoreBar
            shown={Math.min(coinLimit, coinRows.length)}
            total={coinRows.length}
            step={150}
            onShowMore={setCoinLimit}
            unit="位从者"
          />
        </section>
      )}

      {/* TAB 4: Command Codes (Dedicated full-width tab so outer page scroll & FloatingBackToTop work seamlessly) */}
      {subTab === "cc" && (
        <section className="rounded-2xl chaldea-panel p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-[15px] font-bold flex items-center gap-2" style={{ color: "var(--accent-cyan)" }}>
                <Shield className="w-4.5 h-4.5" />
                指令纹章统计 ({ccStats.totalOwnedKinds}/{commandCodes.length} 种 · 共 {ccStats.totalCopies} 枚
                {ccStats.totalEngravedCount > 0 && ` · 已刻印 ${ccStats.totalEngravedCount} 枚`})
              </h3>
              <p className="text-xs mt-0.5" style={{ color: "var(--text-muted)" }}>
                点击任意纹章可查看高清卡面、刻印效果与当前刻印从者
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <AppCheckbox
                checked={ccOnlyEngraved}
                onChange={setCcOnlyEngraved}
                tone="cyan"
                size="sm"
                className="h-8 px-2.5"
                label={`仅看已刻印 (${ccStats.totalEngravedCount})`}
              />
              <div className="relative w-64">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: "var(--text-muted)" }} />
                <input
                  type="text"
                  value={ccSearch}
                  onChange={(e) => setCcSearch(e.target.value)}
                  placeholder="搜纹章名 / 效果 / 已刻印从者..."
                  className="w-full rounded-lg chaldea-input pl-8 pr-7 py-1.5 text-xs"
                />
                {ccSearch && (
                  <button
                    type="button"
                    onClick={() => setCcSearch("")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
                    style={{ color: "var(--text-muted)" }}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 text-xs tabular-nums">
            {[5, 4, 3, 2, 1].map((r) => {
              const b = ccStats.byRarity[r];
              if (!b) return null;
              return (
                <span
                  key={r}
                  className="px-3 py-1.5 rounded-lg border"
                  style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)" }}
                >
                  <strong style={{ color: "var(--accent-gold)" }}>★{r}</strong>{" "}
                  {b.ownedKinds}/{b.masterTotal} 种（{b.totalCopies} 枚）
                </span>
              );
            })}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-2.5">
            {ccStats.list.slice(0, ccLimit).map(({ cc, count, engravings }) => {
              const firstEngSvt =
                engravings.length > 0 ? servantMap.get(engravings[0].svtId) : null;
              return (
                <div
                  key={cc.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setDetailCc(cc)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setDetailCc(cc);
                    }
                  }}
                  title={`${cc.name}${
                    cc.detail ? `\n${translateFgoJpEffect(cc.detail)}` : ""
                  }${
                    engravings.length > 0
                      ? `\n已刻印：${engravings
                          .map(
                            (e) =>
                              `${
                                servantMap.get(e.svtId)?.master.name ?? `#${e.svtId}`
                              }(第${e.cardIndex + 1}卡)`
                          )
                          .join("、")}`
                      : ""
                  }`}
                  className={`rounded-xl border chaldea-lift px-3 py-2 flex items-center justify-between gap-2 text-sm cursor-pointer hover:border-[var(--accent-cyan-border)] hover:bg-[var(--bg-control-hover)] ${
                    count === 0 ? "opacity-45" : ""
                  }`}
                  style={{
                    background: "var(--bg-control)",
                    borderColor:
                      engravings.length > 0
                        ? "var(--accent-cyan-border)"
                        : "var(--border-subtle)",
                  }}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {cc.face && (
                      <img
                        src={resolveFgoImageUrl(cc.face)}
                        alt={cc.name}
                        loading="lazy"
                        className="w-10 h-10 rounded-lg object-cover shrink-0"
                      />
                    )}
                    <div className="min-w-0">
                      <div className="font-semibold truncate text-[13px]" style={{ color: "var(--text-primary)" }}>
                        {cc.name}
                      </div>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span className="text-[11px]" style={{ color: "var(--accent-gold)" }}>
                          {"★".repeat(cc.rarity)}
                        </span>
                        {engravings.length > 0 && (
                          <span
                            className="inline-flex items-center gap-1 px-1.5 py-0 rounded text-[10px] font-semibold truncate max-w-[110px]"
                            style={{
                              background: "var(--accent-cyan-bg)",
                              color: "var(--accent-cyan)",
                            }}
                          >
                            {firstEngSvt?.master.face && (
                              <img
                                src={resolveFgoImageUrl(firstEngSvt.master.face)}
                                alt=""
                                className="w-3.5 h-3.5 rounded-full object-cover shrink-0"
                              />
                            )}
                            <span className="truncate">
                              {firstEngSvt?.master.name ?? `#${engravings[0].svtId}`}
                              {engravings.length > 1 ? ` +${engravings.length - 1}` : ""}
                            </span>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <span
                    className="font-bold tabular-nums shrink-0 text-sm"
                    style={{ color: count > 0 ? "var(--accent-cyan)" : "var(--text-muted)" }}
                  >
                    {count > 0 ? `×${count}` : "未持有"}
                  </span>
                </div>
              );
            })}
          </div>
          <LoadMoreBar
            shown={Math.min(ccLimit, ccStats.list.length)}
            total={ccStats.list.length}
            step={150}
            onShowMore={setCcLimit}
            unit="种纹章"
          />
        </section>
      )}

      {/* Command Code Detail Modal */}
      {detailCc &&
        typeof document !== "undefined" &&
        createPortal(
          (() => {
            const heldCount = account.commandCodes?.[String(detailCc.id)] ?? 0;
            const engravings =
              account.commandCodeEngravings?.[String(detailCc.id)] ?? [];
            const hasEngravingTable =
              account.commandCodeEngravings !== undefined &&
              Object.keys(account.commandCodeEngravings).length > 0;
            const artUrl = resolveFgoImageUrl(
              detailCc.charaGraph || detailCc.face
            );
            const effectText = detailCc.detail
              ? translateFgoJpEffect(detailCc.detail)
              : "";
            const rarityBorder =
              detailCc.rarity >= 5
                ? "var(--rarity-5)"
                : detailCc.rarity === 4
                ? "var(--rarity-4)"
                : detailCc.rarity === 3
                ? "var(--rarity-3)"
                : "var(--rarity-low)";

            const cardMeta = (card?: string) => {
              if (card === "buster")
                return { label: "红卡 Buster", bg: "rgba(239,68,68,0.16)", color: "#ef4444" };
              if (card === "arts")
                return { label: "蓝卡 Arts", bg: "rgba(59,130,246,0.16)", color: "#3b82f6" };
              if (card === "quick")
                return { label: "绿卡 Quick", bg: "rgba(16,185,129,0.16)", color: "#10b981" };
              return { label: "指令卡", bg: "var(--bg-subtle)", color: "var(--text-secondary)" };
            };

            return (
              <div
                className="fixed inset-0 z-[105] bg-black/65 backdrop-blur-sm flex items-center justify-center p-4 anim-backdrop"
                onClick={() => setDetailCc(null)}
              >
                <div
                  className="w-full max-w-2xl max-h-[88vh] rounded-2xl chaldea-panel border shadow-2xl flex flex-col overflow-hidden anim-modal-pop"
                  onClick={(e) => e.stopPropagation()}
                >
                  {/* Header */}
                  <div
                    className="px-4 py-3 border-b chaldea-divider flex items-center justify-between gap-2 shrink-0"
                    style={{ background: "var(--bg-header)" }}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="text-xs font-mono shrink-0"
                        style={{ color: "var(--text-muted)" }}
                      >
                        No.{detailCc.collectionNo}
                      </span>
                      <h3
                        className="text-base font-bold truncate"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {detailCc.name}
                      </h3>
                      <span
                        className="text-xs shrink-0"
                        style={{ color: "var(--accent-gold)" }}
                      >
                        {"★".repeat(detailCc.rarity)}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setDetailCc(null)}
                      className="p-1 rounded-lg hover:bg-[var(--bg-subtle)] cursor-pointer"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Body */}
                  <div className="p-4 overflow-y-auto grid grid-cols-1 sm:grid-cols-[190px_1fr] gap-4">
                    {/* Left Artwork */}
                    <div className="space-y-2">
                      <div
                        onContextMenu={(e) => {
                          openContextMenu(
                            e,
                            [
                              {
                                id: "copy-cc-img",
                                label: "复制纹章图片",
                                icon: <Copy className="w-3.5 h-3.5" />,
                                onSelect: async () => {
                                  try {
                                    await copyImageUrlToClipboard(artUrl);
                                    showMenuToast("已复制指令纹章图片到剪贴板");
                                  } catch (err) {
                                    showMenuToast(`复制图片失败：${String(err)}`);
                                  }
                                },
                              },
                              {
                                id: "save-cc-img",
                                label: "保存纹章到本地...",
                                icon: <Download className="w-3.5 h-3.5" />,
                                tone: "cyan",
                                onSelect: async () => {
                                  try {
                                    const saved = await saveImageUrlToDisk(
                                      artUrl,
                                      detailCc.name
                                    );
                                    if (saved)
                                      showMenuToast(`已保存纹章：${detailCc.name}.png`);
                                  } catch (err) {
                                    showMenuToast(`保存图片失败：${String(err)}`);
                                  }
                                },
                              },
                            ],
                            detailCc.name
                          );
                        }}
                        title="右键可复制或保存指令纹章图片"
                        className="w-full aspect-[512/724] max-h-[280px] rounded-xl overflow-hidden border flex items-center justify-center select-none"
                        style={{
                          borderColor: rarityBorder,
                          background: "var(--bg-control)",
                        }}
                      >
                        <img
                          src={artUrl}
                          alt={detailCc.name}
                          draggable={false}
                          className="w-full h-full object-contain"
                        />
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-1 text-xs px-0.5">
                        <span
                          className="font-semibold"
                          style={{
                            color:
                              heldCount > 0
                                ? "var(--accent-cyan)"
                                : "var(--text-muted)",
                          }}
                        >
                          {heldCount > 0 ? `已持有 ×${heldCount}` : "未持有"}
                        </span>
                        {detailCc.illustrator && (
                          <span
                            className="truncate max-w-[120px]"
                            style={{ color: "var(--text-muted)" }}
                            title={`画师：${detailCc.illustrator}`}
                          >
                            画师：{detailCc.illustrator}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Right Effect & Engravings */}
                    <div className="space-y-3.5 text-[0.8125rem]">
                      <div className="space-y-1">
                        <div
                          className="font-semibold text-xs"
                          style={{ color: "var(--accent-gold)" }}
                        >
                          刻印效果
                        </div>
                        <p
                          className="leading-relaxed whitespace-pre-line rounded-xl p-3 border"
                          style={{
                            background: "var(--bg-control)",
                            borderColor: "var(--border-subtle)",
                            color: effectText
                              ? "var(--text-primary)"
                              : "var(--text-muted)",
                          }}
                        >
                          {effectText ||
                            "暂无效果文案，请在右上角「资源/离线」刷新一次主数据以加载完整指令纹章效果。"}
                        </p>
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span
                            className="font-semibold text-xs"
                            style={{ color: "var(--accent-cyan)" }}
                          >
                            当前刻印状态（{engravings.length} 处）
                          </span>
                        </div>
                        {engravings.length > 0 ? (
                          <div className="space-y-1.5">
                            {engravings.map((eng, idx) => {
                              const svt = servantMap.get(eng.svtId);
                              const cardType = svt?.master.cards?.[eng.cardIndex];
                              const cm = cardMeta(cardType);
                              return (
                                <div
                                  key={`${eng.svtId}-${eng.cardIndex}-${idx}`}
                                  className="rounded-xl border px-3 py-2 flex items-center justify-between gap-2"
                                  style={{
                                    background: "var(--bg-control)",
                                    borderColor: "var(--accent-cyan-border)",
                                  }}
                                >
                                  <div className="flex items-center gap-2.5 min-w-0">
                                    {svt?.master.face && (
                                      <img
                                        src={resolveFgoImageUrl(svt.master.face)}
                                        alt={svt.master.name}
                                        className="w-9 h-9 rounded-lg object-cover shrink-0"
                                      />
                                    )}
                                    <div className="min-w-0">
                                      <div
                                        className="font-semibold truncate text-[13px]"
                                        style={{ color: "var(--text-primary)" }}
                                      >
                                        {svt?.master.name ?? `从者 #${eng.svtId}`}
                                      </div>
                                      <div
                                        className="text-[11px]"
                                        style={{ color: "var(--text-muted)" }}
                                      >
                                        第 {eng.cardIndex + 1} 张指令卡
                                      </div>
                                    </div>
                                  </div>
                                  <span
                                    className="px-2 py-0.5 rounded-md text-[11px] font-semibold shrink-0"
                                    style={{
                                      background: cm.bg,
                                      color: cm.color,
                                    }}
                                  >
                                    {cm.label}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        ) : (
                          <div
                            className="rounded-xl border px-3 py-2.5 text-xs"
                            style={{
                              background: "var(--bg-control)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--text-muted)",
                            }}
                          >
                            {heldCount === 0
                              ? "尚未持有该指令纹章"
                              : hasEngravingTable
                              ? "当前未刻印在任何从者身上"
                              : "当前未检测到刻印记录（若游戏内已刻印，重新导入一次抓包即可同步刻印归属）"}
                          </div>
                        )}
                      </div>

                      {detailCc.comment && (
                        <div className="space-y-1">
                          <div
                            className="font-semibold text-xs"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            纹章简介
                          </div>
                          <p
                            className="text-xs leading-relaxed whitespace-pre-line rounded-xl p-3 border italic"
                            style={{
                              background: "var(--bg-control)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {detailCc.comment}
                          </p>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })(),
          document.body
        )}
    </div>
  );
};
