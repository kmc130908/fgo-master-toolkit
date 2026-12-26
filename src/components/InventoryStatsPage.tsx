import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Archive,
  Box,
  Coins,
  Gem,
  Gift,
  Layers,
  Search,
  Sparkles,
  Swords,
} from "lucide-react";
import {
  EnrichedServant,
  MasterCommandCode,
  MasterEquip,
  MasterItem,
  ParsedAccount,
} from "../types";
import { CLASS_CN_MAP, getClassFilterKey } from "../utils/bondCalc";
import { resolveFgoImageUrl } from "../utils/imageUrl";
import { FgoClassIcon } from "./FgoIcons";
import { LoadMoreBar } from "./LoadMoreBar";

interface InventoryStatsPageProps {
  account: ParsedAccount | null;
  servantMap: Map<number, EnrichedServant>;
  equips: MasterEquip[];
  items: MasterItem[];
  commandCodes: MasterCommandCode[];
  onOpenImport: () => void;
}

type StatsSubTab = "warehouse" | "materials" | "coins_cc";

const CLASS_ORDER = [
  "saber",
  "archer",
  "lancer",
  "rider",
  "caster",
  "assassin",
  "berserker",
  "ruler",
  "avenger",
  "alterEgo",
  "moonCancer",
  "foreigner",
  "pretender",
  "shielder",
  "beast",
];

const EXP_CLASS_MAP: Record<number, string> = {
  1: "剑",
  2: "弓",
  3: "枪",
  4: "骑",
  5: "术",
  6: "杀",
  7: "狂",
  70: "全职阶",
};

const CE_FLAG_LABELS: Record<string, string> = {
  normal: "常驻卡池礼装",
  svtEquipEvent: "活动卡池限定",
  svtEquipEventReward: "活动赠送礼装",
  svtEquipFriendShip: "从者10绊礼装",
  svtEquipChocolate: "情人节礼装",
  svtEquipExp: "经验礼装",
  svtEquipCampaign: "纪念/活动赠送",
  svtEquipManaExchange: "达芬奇商店",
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
  onOpenImport,
}) => {
  const [subTab, setSubTab] = useState<StatsSubTab>("warehouse");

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
  const [coinLimit, setCoinLimit] = useState(120);
  const [ccLimit, setCcLimit] = useState(120);

  useEffect(() => {
    setCoinLimit(120);
  }, [coinSearch]);

  useEffect(() => {
    setCcLimit(120);
  }, [ccSearch]);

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

  // 5. Key Resources Quick Bar
  const keyResources = useMemo(() => {
    const ug = account?.userInfo;
    const cnt = (id: number) => itemCountMap.get(id)?.warehouse ?? 0;
    return [
      { label: "QP", value: formatQp(ug?.qp ?? 0), sub: (ug?.qp ?? 0).toLocaleString(), accent: "var(--accent-gold)" },
      {
        label: "圣晶石",
        value: (ug?.stone ?? 0).toLocaleString(),
        sub: `免 ${ug?.freeStone ?? 0} / 付 ${ug?.chargeStone ?? 0}`,
        accent: "var(--accent-cyan)",
      },
      { label: "呼符", value: cnt(4001).toLocaleString(), sub: "抽卡券", accent: "var(--accent-gold)" },
      { label: "绿方块", value: (ug?.mana ?? 0).toLocaleString(), sub: "魔力棱镜", accent: "var(--status-safe)" },
      { label: "金方块", value: (ug?.rarePri ?? 0).toLocaleString(), sub: "稀有棱镜", accent: "var(--accent-gold)" },
      { label: "白方块", value: cnt(46).toLocaleString(), sub: "纯净棱镜", accent: "var(--text-primary)" },
      { label: "迦勒底梦火", value: cnt(1000).toLocaleString(), sub: "绊上限解放", accent: "var(--status-bond)" },
      { label: "圣杯", value: cnt(7999).toLocaleString(), sub: "等级上限", accent: "var(--accent-gold)" },
      { label: "传承结晶", value: cnt(6999).toLocaleString(), sub: "技能10级", accent: "var(--accent-cyan)" },
      { label: "金苹果", value: cnt(100).toLocaleString(), sub: `银${cnt(101)} / 铜${cnt(102)} / 蓝${cnt(104)}`, accent: "var(--status-warn)" },
      { label: "巡灵之叶", value: cnt(48).toLocaleString(), sub: "活动从者兑换", accent: "var(--status-safe)" },
      { label: "星光之砂", value: cnt(50).toLocaleString(), sub: "星盘强化", accent: "var(--accent-cyan)" },
    ];
  }, [account, itemCountMap]);

  // 6. Filtered Material & Item Grid
  const filteredItems = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    const list = items
      .map((it) => {
        const c = itemCountMap.get(it.id) ?? { warehouse: 0, presentBox: 0 };
        return { item: it, warehouse: c.warehouse, presentBox: c.presentBox, total: c.warehouse + c.presentBox };
      })
      .filter((r) => {
        if (itemCat === "present_only") {
          if (r.presentBox === 0) return false;
        } else if (itemCat !== "all" && r.item.category !== itemCat) {
          return false;
        }
        if (hideZeroItems && r.total === 0) return false;
        // Skip noisy unowned old ticket/select items when viewing "all"
        if (itemCat === "all" && r.item.category === "other" && r.total === 0) return false;
        if (q && !r.item.name.toLowerCase().includes(q)) return false;
        return true;
      });

    if (itemSort === "count_desc") {
      list.sort((a, b) => b.total - a.total || a.item.id - b.item.id);
    } else if (itemSort === "count_asc") {
      list.sort((a, b) => a.total - b.total || a.item.id - b.item.id);
    }
    return list;
  }, [items, itemCountMap, itemCat, itemSearch, itemSort, hideZeroItems]);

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
    const byRarity: Record<number, { ownedKinds: number; totalCopies: number; masterTotal: number }> = {};
    let totalOwnedKinds = 0;
    let totalCopies = 0;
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
    }
    const q = ccSearch.trim().toLowerCase();
    const list = commandCodes
      .map((cc) => ({ cc, count: heldMap[String(cc.id)] ?? 0 }))
      .filter((r) => !q || r.cc.name.toLowerCase().includes(q))
      .sort((a, b) => (b.count > 0 ? 1 : 0) - (a.count > 0 ? 1 : 0) || b.cc.rarity - a.cc.rarity || b.cc.collectionNo - a.cc.collectionNo);

    return { byRarity, totalOwnedKinds, totalCopies, list };
  }, [account, commandCodes, ccSearch]);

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
    <div className="space-y-3">
      {!account.hasFullInventory && (
        <div
          className="rounded-xl border px-4 py-2.5 flex items-center justify-between gap-3 text-xs"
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
            className="px-3 py-1 rounded-lg font-semibold shrink-0"
            style={{
              background: "var(--accent-gold)",
              color: "var(--accent-gold-ink)",
            }}
          >
            立即重新导入
          </button>
        </div>
      )}

      {/* Key Currencies & Rare Resources Overview */}
      <section className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2">
        {keyResources.map((r) => (
          <div
            key={r.label}
            className="rounded-xl chaldea-panel px-3 py-2 flex flex-col justify-between"
          >
            <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
              {r.label}
            </span>
            <span
              className="text-base font-bold tabular-nums leading-snug mt-0.5"
              style={{ color: r.accent }}
            >
              {r.value}
            </span>
            <span
              className="text-[10px] truncate tabular-nums"
              style={{ color: "var(--text-muted)" }}
              title={r.sub}
            >
              {r.sub}
            </span>
          </div>
        ))}
      </section>

      {/* Sub-Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className="inline-flex rounded-xl border chaldea-divider p-0.5 text-xs"
          style={{ background: "var(--bg-control)" }}
        >
          <button
            onClick={() => setSubTab("warehouse")}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium transition-colors duration-150"
            style={
              subTab === "warehouse"
                ? { background: "var(--accent-gold-bg)", color: "var(--accent-gold)" }
                : { color: "var(--text-secondary)" }
            }
          >
            <Layers className="w-3.5 h-3.5" />
            仓库 / 保管室 / 礼物箱总览
          </button>
          <button
            onClick={() => setSubTab("materials")}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium transition-colors duration-150"
            style={
              subTab === "materials"
                ? { background: "var(--accent-cyan-bg)", color: "var(--accent-cyan)" }
                : { color: "var(--text-secondary)" }
            }
          >
            <Gem className="w-3.5 h-3.5" />
            材料与道具库存 ({items.length})
          </button>
          <button
            onClick={() => setSubTab("coins_cc")}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium transition-colors duration-150"
            style={
              subTab === "coins_cc"
                ? { background: "var(--status-bond-bg)", color: "var(--status-bond)" }
                : { color: "var(--text-secondary)" }
            }
          >
            <Coins className="w-3.5 h-3.5" />
            从者硬币 & 指令纹章
          </button>
        </div>

        <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
          数据时间：{account.importedAt}（礼物箱均已单列展示）
        </span>
      </div>

      {/* TAB 1: Warehouse / Second Archive / Present Box Overview */}
      {subTab === "warehouse" && (
        <div className="space-y-3">
          {/* 4-Category Summary Table */}
          <section className="rounded-2xl chaldea-panel overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr
                  className="border-b chaldea-divider text-[11px]"
                  style={{ background: "var(--bg-control)", color: "var(--text-secondary)" }}
                >
                  <th className="py-2.5 px-4">资产大类</th>
                  <th className="py-2.5 px-3 text-right">
                    <span className="inline-flex items-center gap-1">
                      <Box className="w-3.5 h-3.5" /> 普通仓库
                    </span>
                  </th>
                  <th className="py-2.5 px-3 text-right">
                    <span className="inline-flex items-center gap-1">
                      <Archive className="w-3.5 h-3.5" /> 灵基保管室
                    </span>
                  </th>
                  <th className="py-2.5 px-3 text-right">
                    <span className="inline-flex items-center gap-1" style={{ color: "var(--accent-gold)" }}>
                      <Gift className="w-3.5 h-3.5" /> 礼物箱（单列）
                    </span>
                  </th>
                  <th className="py-2.5 px-4 text-right">总计</th>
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
                    name: "概念礼装（含活动/经验/情人节/绊礼装）",
                    wh: ceStats.totalWh,
                    st: ceStats.totalSt,
                    pb: ceStats.totalPb,
                  },
                  {
                    name: "种火（睿智业火/猛火/大火）",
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
                    <td className="py-2.5 px-4 font-semibold" style={{ color: "var(--text-primary)" }}>
                      {row.name}
                    </td>
                    <td className="py-2.5 px-3 text-right font-medium" style={{ color: "var(--text-primary)" }}>
                      {row.wh.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-3 text-right font-medium" style={{ color: "var(--accent-cyan)" }}>
                      {row.st.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-3 text-right font-semibold" style={{ color: "var(--accent-gold)" }}>
                      {row.pb.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-4 text-right font-bold" style={{ color: "var(--status-safe)" }}>
                      {(row.wh + row.st + row.pb).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {/* Grid: Servants by Rarity & Class */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {/* Servants by Rarity */}
            <section className="rounded-2xl chaldea-panel p-4 space-y-2.5">
              <h3 className="text-[13px] font-semibold flex items-center gap-1.5" style={{ color: "var(--accent-gold)" }}>
                <Swords className="w-4 h-4" />
                从者分布 · 按稀有度
              </h3>
              <table className="w-full text-xs border-collapse tabular-nums">
                <thead>
                  <tr className="border-b chaldea-divider text-[11px]" style={{ color: "var(--text-secondary)" }}>
                    <th className="py-1.5 text-left">星级</th>
                    <th className="py-1.5 text-right">去重位</th>
                    <th className="py-1.5 text-right">仓库</th>
                    <th className="py-1.5 text-right">保管室</th>
                    <th className="py-1.5 text-right">礼物箱</th>
                  </tr>
                </thead>
                <tbody>
                  {[5, 4, 3, 2, 1, 0].map((r) => {
                    const b = servantStats.byRarity[r];
                    if (!b) return null;
                    return (
                      <tr key={r} className="border-b chaldea-divider last:border-b-0">
                        <td className="py-1.5 font-semibold" style={{ color: "var(--accent-gold)" }}>
                          ★{r}
                        </td>
                        <td className="py-1.5 text-right font-semibold" style={{ color: "var(--text-primary)" }}>
                          {b.unique.size}
                        </td>
                        <td className="py-1.5 text-right" style={{ color: "var(--text-primary)" }}>
                          {b.warehouse}
                        </td>
                        <td className="py-1.5 text-right" style={{ color: "var(--accent-cyan)" }}>
                          {b.storage}
                        </td>
                        <td className="py-1.5 text-right" style={{ color: "var(--accent-gold)" }}>
                          {b.presentBox}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              {/* Servants by Class */}
              <h4 className="text-xs font-semibold pt-2" style={{ color: "var(--text-secondary)" }}>
                按职阶统计（仓库 / 保管室 / 礼物箱）
              </h4>
              <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5">
                {CLASS_ORDER.map((cls) => {
                  const b = servantStats.byClass[cls];
                  if (!b) return null;
                  return (
                    <div
                      key={cls}
                      className="rounded-lg border px-2 py-1.5 text-[11px] tabular-nums"
                      style={{
                        background: "var(--bg-control)",
                        borderColor: "var(--border-subtle)",
                      }}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="inline-flex items-center gap-1 font-medium" style={{ color: "var(--text-primary)" }}>
                          <FgoClassIcon classNameName={cls} size="w-3.5 h-3.5" />
                          {cls === "beast" ? "兽" : CLASS_CN_MAP[cls]}
                        </span>
                        <span className="font-bold" style={{ color: "var(--accent-gold)" }}>
                          {b.unique.size}
                        </span>
                      </div>
                      <div className="text-[10px] mt-0.5" style={{ color: "var(--text-muted)" }}>
                        仓{b.warehouse} 保{b.storage}
                        {b.presentBox > 0 ? ` 礼${b.presentBox}` : ""}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* CEs by Rarity & Category */}
            <section className="rounded-2xl chaldea-panel p-4 space-y-2.5">
              <h3 className="text-[13px] font-semibold flex items-center gap-1.5" style={{ color: "var(--accent-cyan)" }}>
                <Sparkles className="w-4 h-4" />
                礼装分布 · 按稀有度与分类
              </h3>
              <table className="w-full text-xs border-collapse tabular-nums">
                <thead>
                  <tr className="border-b chaldea-divider text-[11px]" style={{ color: "var(--text-secondary)" }}>
                    <th className="py-1.5 text-left">稀有度</th>
                    <th className="py-1.5 text-right">仓库</th>
                    <th className="py-1.5 text-right">保管室</th>
                    <th className="py-1.5 text-right">礼物箱</th>
                    <th className="py-1.5 text-right">小计</th>
                  </tr>
                </thead>
                <tbody>
                  {[5, 4, 3, 2, 1].map((r) => {
                    const b = ceStats.byRarity[r];
                    if (!b) return null;
                    return (
                      <tr key={r} className="border-b chaldea-divider last:border-b-0">
                        <td className="py-1.5 font-semibold" style={{ color: "var(--accent-gold)" }}>
                          ★{r}
                        </td>
                        <td className="py-1.5 text-right" style={{ color: "var(--text-primary)" }}>
                          {b.warehouse}
                        </td>
                        <td className="py-1.5 text-right" style={{ color: "var(--accent-cyan)" }}>
                          {b.storage}
                        </td>
                        <td className="py-1.5 text-right" style={{ color: "var(--accent-gold)" }}>
                          {b.presentBox}
                        </td>
                        <td className="py-1.5 text-right font-semibold" style={{ color: "var(--status-safe)" }}>
                          {b.warehouse + b.storage + b.presentBox}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              <h4 className="text-xs font-semibold pt-2" style={{ color: "var(--text-secondary)" }}>
                按官方分类（仓库 / 保管室 / 礼物箱）
              </h4>
              <div className="space-y-1 text-xs tabular-nums">
                {Object.entries(ceStats.byFlag)
                  .sort(
                    (a, b) =>
                      b[1].warehouse +
                      b[1].storage +
                      b[1].presentBox -
                      (a[1].warehouse + a[1].storage + a[1].presentBox)
                  )
                  .map(([flag, b]) => (
                    <div
                      key={flag}
                      className="flex items-center justify-between px-2.5 py-1 rounded-lg"
                      style={{ background: "var(--bg-control)" }}
                    >
                      <span style={{ color: "var(--text-primary)" }}>
                        {CE_FLAG_LABELS[flag] ?? flag}
                      </span>
                      <span style={{ color: "var(--text-secondary)" }}>
                        仓 <strong style={{ color: "var(--text-primary)" }}>{b.warehouse}</strong> · 保{" "}
                        <strong style={{ color: "var(--accent-cyan)" }}>{b.storage}</strong> · 礼箱{" "}
                        <strong style={{ color: "var(--accent-gold)" }}>{b.presentBox}</strong>
                      </span>
                    </div>
                  ))}
              </div>
            </section>
          </div>

          {/* Grid: EXP Cards & Fou Cards */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {/* EXP Cards */}
            <section className="rounded-2xl chaldea-panel p-4 space-y-2.5">
              <h3 className="text-[13px] font-semibold" style={{ color: "var(--accent-gold)" }}>
                种火分布 · 按星级与职阶
              </h3>
              <table className="w-full text-xs border-collapse tabular-nums">
                <thead>
                  <tr className="border-b chaldea-divider text-[11px]" style={{ color: "var(--text-secondary)" }}>
                    <th className="py-1.5 text-left">稀有度</th>
                    <th className="py-1.5 text-right">仓库</th>
                    <th className="py-1.5 text-right">保管室</th>
                    <th className="py-1.5 text-right">礼物箱</th>
                    <th className="py-1.5 text-right">合计</th>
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
                        <td className="py-1.5 font-medium" style={{ color: "var(--text-primary)" }}>
                          {lbl}
                        </td>
                        <td className="py-1.5 text-right">{b.warehouse.toLocaleString()}</td>
                        <td className="py-1.5 text-right" style={{ color: "var(--accent-cyan)" }}>
                          {b.storage.toLocaleString()}
                        </td>
                        <td className="py-1.5 text-right font-semibold" style={{ color: "var(--accent-gold)" }}>
                          {b.presentBox.toLocaleString()}
                        </td>
                        <td className="py-1.5 text-right font-bold" style={{ color: "var(--status-safe)" }}>
                          {(b.warehouse + b.storage + b.presentBox).toLocaleString()}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              <div className="flex flex-wrap gap-1.5 pt-1 text-[11px] tabular-nums">
                {Object.entries(expStats.byClass).map(([cls, b]) => (
                  <span
                    key={cls}
                    className="px-2 py-1 rounded-lg border"
                    style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)" }}
                  >
                    <strong style={{ color: "var(--text-primary)" }}>{cls}</strong>：仓{b.warehouse} / 保{b.storage} / 礼箱{b.presentBox}
                  </span>
                ))}
              </div>
            </section>

            {/* Fou Cards */}
            <section className="rounded-2xl chaldea-panel p-4 space-y-2.5">
              <h3 className="text-[13px] font-semibold" style={{ color: "var(--status-bond)" }}>
                芙芙分布 · 按星级与 HP / ATK
              </h3>
              <table className="w-full text-xs border-collapse tabular-nums">
                <thead>
                  <tr className="border-b chaldea-divider text-[11px]" style={{ color: "var(--text-secondary)" }}>
                    <th className="py-1.5 text-left">种类</th>
                    <th className="py-1.5 text-right">仓库</th>
                    <th className="py-1.5 text-right">保管室</th>
                    <th className="py-1.5 text-right">礼物箱</th>
                    <th className="py-1.5 text-right">合计</th>
                  </tr>
                </thead>
                <tbody>
                  {fouStats.rows.map((row) => (
                    <tr key={row.key} className="border-b chaldea-divider last:border-b-0">
                      <td className="py-1.5 font-medium" style={{ color: "var(--text-primary)" }}>
                        {row.label}
                      </td>
                      <td className="py-1.5 text-right">{row.warehouse.toLocaleString()}</td>
                      <td className="py-1.5 text-right" style={{ color: "var(--accent-cyan)" }}>
                        {row.storage.toLocaleString()}
                      </td>
                      <td className="py-1.5 text-right font-semibold" style={{ color: "var(--accent-gold)" }}>
                        {row.presentBox.toLocaleString()}
                      </td>
                      <td className="py-1.5 text-right font-bold" style={{ color: "var(--status-safe)" }}>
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

      {/* TAB 2: Materials & Items Inventory */}
      {subTab === "materials" && (
        <div className="space-y-3">
          <section className="rounded-2xl chaldea-panel p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {Object.entries(ITEM_CAT_LABELS).map(([k, lbl]) => (
                <button
                  key={k}
                  onClick={() => setItemCat(k)}
                  className="px-2.5 py-1 rounded-lg border transition-colors duration-150 font-medium"
                  style={
                    itemCat === k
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
                  {lbl}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t chaldea-divider text-xs">
              <div className="relative w-64">
                <Search
                  className="w-3.5 h-3.5 absolute left-2.5 top-2"
                  style={{ color: "var(--text-muted)" }}
                />
                <input
                  type="text"
                  value={itemSearch}
                  onChange={(e) => setItemSearch(e.target.value)}
                  placeholder="搜材料或道具名（如：黑灰 / 羽毛 / 心脏）..."
                  className="w-full rounded-xl chaldea-input pl-8 pr-3 py-1.5 text-xs"
                />
              </div>

              <div className="flex items-center gap-3">
                <label className="inline-flex items-center gap-1.5 cursor-pointer" style={{ color: "var(--text-secondary)" }}>
                  <input
                    type="checkbox"
                    checked={hideZeroItems}
                    onChange={(e) => setHideZeroItems(e.target.checked)}
                  />
                  隐藏数量为 0
                </label>
                <select
                  value={itemSort}
                  onChange={(e) =>
                    setItemSort(e.target.value as "default" | "count_desc" | "count_asc")
                  }
                  className="rounded-lg chaldea-input px-2.5 py-1 text-xs"
                >
                  <option value="default">默认编号序</option>
                  <option value="count_desc">持有数量 ↓</option>
                  <option value="count_asc">持有数量 ↑（看缺口）</option>
                </select>
              </div>
            </div>
          </section>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-2">
            {filteredItems.map(({ item, warehouse, presentBox, total }) => {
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
                  className={`rounded-xl chaldea-card p-2 flex items-center gap-2 border ${
                    total === 0 ? "opacity-50" : ""
                  }`}
                  style={{ borderColor: borderVar }}
                  title={`${item.name}\n持有：${warehouse.toLocaleString()}${
                    presentBox > 0 ? `\n礼物箱：${presentBox.toLocaleString()}` : ""
                  }`}
                >
                  {item.icon && (
                    <img
                      src={resolveFgoImageUrl(item.icon)}
                      alt={item.name}
                      loading="lazy"
                      className="w-10 h-10 rounded-lg object-contain shrink-0 bg-black/20 p-0.5"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div
                      className="text-[11px] font-medium truncate"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {item.name}
                    </div>
                    <div
                      className="text-sm font-bold tabular-nums leading-tight mt-0.5"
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
                      {warehouse.toLocaleString()}
                    </div>
                    {presentBox > 0 && (
                      <div
                        className="text-[10px] font-semibold tabular-nums"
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

      {/* TAB 3: Servant Coins & Command Codes */}
      {subTab === "coins_cc" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {/* Servant Coins */}
          <section className="rounded-2xl chaldea-panel p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-[13px] font-semibold" style={{ color: "var(--accent-gold)" }}>
                  从者硬币库存 ({coinRows.length} 位从者 · 共 {totalCoins.toLocaleString()} 枚)
                </h3>
              </div>
              <div className="relative w-44">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-2" style={{ color: "var(--text-muted)" }} />
                <input
                  type="text"
                  value={coinSearch}
                  onChange={(e) => setCoinSearch(e.target.value)}
                  placeholder="搜从者名..."
                  className="w-full rounded-lg chaldea-input pl-8 pr-2.5 py-1 text-xs"
                />
              </div>
            </div>

            <div className="max-h-[520px] overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5 pr-1">
              {coinRows.slice(0, coinLimit).map(({ sid, num, svt }) => (
                <div
                  key={sid}
                  className="rounded-lg border px-2 py-1.5 flex items-center justify-between gap-2 text-xs"
                  style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)" }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {svt?.master.face && (
                      <img
                        src={resolveFgoImageUrl(svt.master.face)}
                        alt={svt.master.name}
                        loading="lazy"
                        className="w-8 h-8 rounded object-cover shrink-0"
                      />
                    )}
                    <div className="min-w-0">
                      <div className="font-medium truncate" style={{ color: "var(--text-primary)" }}>
                        {svt?.master.name ?? `#${sid}`}
                      </div>
                      <div className="text-[10px]" style={{ color: "var(--text-muted)" }}>
                        ★{svt?.master.rarity ?? "?"}
                      </div>
                    </div>
                  </div>
                  <span
                    className="font-bold tabular-nums shrink-0"
                    style={{ color: num >= 120 ? "var(--accent-gold)" : "var(--text-primary)" }}
                  >
                    {num.toLocaleString()} 枚
                  </span>
                </div>
              ))}
              <LoadMoreBar
                shown={Math.min(coinLimit, coinRows.length)}
                total={coinRows.length}
                step={150}
                onShowMore={setCoinLimit}
                unit="位从者"
              />
            </div>
          </section>

          {/* Command Codes */}
          <section className="rounded-2xl chaldea-panel p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-[13px] font-semibold" style={{ color: "var(--accent-cyan)" }}>
                  指令纹章统计 ({ccStats.totalOwnedKinds}/{commandCodes.length} 种 · 共 {ccStats.totalCopies} 枚)
                </h3>
              </div>
              <div className="relative w-44">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-2" style={{ color: "var(--text-muted)" }} />
                <input
                  type="text"
                  value={ccSearch}
                  onChange={(e) => setCcSearch(e.target.value)}
                  placeholder="搜纹章名..."
                  className="w-full rounded-lg chaldea-input pl-8 pr-2.5 py-1 text-xs"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-2 text-xs tabular-nums">
              {[5, 4, 3, 2, 1].map((r) => {
                const b = ccStats.byRarity[r];
                if (!b) return null;
                return (
                  <span
                    key={r}
                    className="px-2.5 py-1 rounded-lg border"
                    style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)" }}
                  >
                    <strong style={{ color: "var(--accent-gold)" }}>★{r}</strong>{" "}
                    {b.ownedKinds}/{b.masterTotal} 种 ({b.totalCopies}枚)
                  </span>
                );
              })}
            </div>

            <div className="max-h-[470px] overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5 pr-1">
              {ccStats.list.slice(0, ccLimit).map(({ cc, count }) => (
                <div
                  key={cc.id}
                  className={`rounded-lg border px-2 py-1.5 flex items-center justify-between gap-2 text-xs ${
                    count === 0 ? "opacity-45" : ""
                  }`}
                  style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)" }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {cc.face && (
                      <img
                        src={resolveFgoImageUrl(cc.face)}
                        alt={cc.name}
                        loading="lazy"
                        className="w-8 h-8 rounded object-cover shrink-0"
                      />
                    )}
                    <div className="min-w-0">
                      <div className="font-medium truncate" style={{ color: "var(--text-primary)" }}>
                        {cc.name}
                      </div>
                      <div className="text-[10px]" style={{ color: "var(--accent-gold)" }}>
                        {"★".repeat(cc.rarity)}
                      </div>
                    </div>
                  </div>
                  <span
                    className="font-bold tabular-nums shrink-0"
                    style={{ color: count > 0 ? "var(--accent-cyan)" : "var(--text-muted)" }}
                  >
                    {count > 0 ? `×${count}` : "未持有"}
                  </span>
                </div>
              ))}
              <LoadMoreBar
                shown={Math.min(ccLimit, ccStats.list.length)}
                total={ccStats.list.length}
                step={150}
                onShowMore={setCcLimit}
                unit="种纹章"
              />
            </div>
          </section>
        </div>
      )}
    </div>
  );
};
