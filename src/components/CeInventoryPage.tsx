import React, { useEffect, useMemo, useState } from "react";
import {
  Search,
  Package,
  Gift,
  Heart,
  Sparkles,
  AlertTriangle,
  Archive,
  Box,
  Lock,
  Award,
} from "lucide-react";
import {
  CeHolding,
  EnrichedServant,
  MasterEquip,
  ParsedAccount,
} from "../types";
import { FgoClassIcon } from "./FgoIcons";
import { LoadMoreBar } from "./LoadMoreBar";
import {
  formatCeDetailText,
  getClassFullLabel,
} from "../utils/bondCalc";
import { matchesCeSearch, matchesServantSearch } from "../utils/fgoAliases";
import { resolveFgoImageUrl } from "../utils/imageUrl";

export type CeInventorySubTab =
  | "event"
  | "exp"
  | "valentine"
  | "bond10"
  | "campaign";
export type EventSourceFilter = "all" | "reward" | "gacha";
export type EventDupFilter =
  | "owned"
  | "dup_extra"
  | "can_mlb"
  | "has_loose"
  | "all";
export type EventSortKey = "total" | "loose" | "collectionNo";
export type ExpFilter = "all" | "missing" | "only_one" | "multi";
export type ExpSortKey = "total" | "collectionNo";
export type ValFilter = "all" | "owned" | "owned_svt_missing_val" | "missing";
export type ValSortKey = "owned" | "svtNo" | "collectionNo";
export type Bond10Filter = "all" | "owned" | "owned_svt_missing_ce" | "missing";
export type Bond10SortKey = "owned" | "svtNo" | "collectionNo";
export type CampaignFilter = "all" | "owned" | "missing";
export type CampaignKindFilter = "all" | "bond" | "fp_exp" | "other";
export type CampaignSortKey = "collectionNo" | "total" | "rarity";
export type InventorySortDir = "asc" | "desc";

export interface CeInventoryPageProps {
  equips: MasterEquip[];
  account: ParsedAccount | null;
  servantMap: Map<number, EnrichedServant>;
  onOpenImport: () => void;
  controlledSubTab?: CeInventorySubTab;
  externalSearch?: string;
  onInspectCe?: (ce: MasterEquip) => void;
  // Controlled filter & sort states when embedded in CeCodexPage
  eventSourceFilter?: EventSourceFilter;
  eventDupFilter?: EventDupFilter;
  eventSortKey?: EventSortKey;
  eventSortDir?: InventorySortDir;
  expFilter?: ExpFilter;
  expSortKey?: ExpSortKey;
  expSortDir?: InventorySortDir;
  valFilter?: ValFilter;
  valSortKey?: ValSortKey;
  valSortDir?: InventorySortDir;
  bond10Filter?: Bond10Filter;
  bond10SortKey?: Bond10SortKey;
  bond10SortDir?: InventorySortDir;
  campaignFilter?: CampaignFilter;
  campaignKindFilter?: CampaignKindFilter;
  campaignSortKey?: CampaignSortKey;
  campaignSortDir?: InventorySortDir;
}

function rarityBorderVar(rarity: number): string {
  if (rarity >= 5) return "var(--rarity-5)";
  if (rarity === 4) return "var(--rarity-4)";
  if (rarity === 3) return "var(--rarity-3)";
  return "var(--rarity-low)";
}

const EMPTY_HOLDING: CeHolding = {
  ceId: 0,
  warehouseTotal: 0,
  warehouseMlb: 0,
  warehouseLoose: 0,
  warehouseLocked: 0,
  storageTotal: 0,
  storageMlb: 0,
  storageLoose: 0,
  storageLocked: 0,
  presentBox: 0,
};

export function classifyCampaignKind(
  ce: MasterEquip
): "bond" | "fp_exp" | "other" {
  if (ce.isBondCe) return "bond";
  const d = ce.detail || "";
  if (
    d.includes("友情点") ||
    d.includes("フレンドポイント") ||
    d.includes("御主经验") ||
    d.includes("魔术礼装经验") ||
    d.includes("マスターEXP") ||
    d.includes("魔術礼装EXP") ||
    d.includes("量子") ||
    d.includes("QP")
  ) {
    return "fp_exp";
  }
  return "other";
}

export function resolveBond10Owner(
  ce: MasterEquip,
  bondCeOwnerMap: Map<number, EnrichedServant>,
  servantMap: Map<number, EnrichedServant>
): EnrichedServant | undefined {
  const direct = bondCeOwnerMap.get(ce.id);
  if (direct) return direct;
  const m = (ce.detail || "").match(/\[servantName\s+(\d+)\]/);
  if (m) {
    return servantMap.get(Number(m[1]));
  }
  return undefined;
}

export const CeInventoryPage: React.FC<CeInventoryPageProps> = ({
  equips,
  account,
  servantMap,
  onOpenImport,
  controlledSubTab,
  externalSearch,
  onInspectCe,
  eventSourceFilter: controlledEventSource,
  eventDupFilter: controlledEventDup,
  eventSortKey: controlledEventSortKey,
  eventSortDir: controlledEventSortDir,
  expFilter: controlledExpFilter,
  expSortKey: controlledExpSortKey,
  expSortDir: controlledExpSortDir,
  valFilter: controlledValFilter,
  valSortKey: controlledValSortKey,
  valSortDir: controlledValSortDir,
  bond10Filter: controlledBond10Filter,
  bond10SortKey: controlledBond10SortKey,
  bond10SortDir: controlledBond10SortDir,
  campaignFilter: controlledCampaignFilter,
  campaignKindFilter: controlledCampaignKindFilter,
  campaignSortKey: controlledCampaignSortKey,
  campaignSortDir: controlledCampaignSortDir,
}) => {
  const [innerSubTab, setInnerSubTab] = useState<CeInventorySubTab>("event");
  const [innerSearch, setInnerSearch] = useState("");
  const subTab = controlledSubTab ?? innerSubTab;
  const search = externalSearch !== undefined ? externalSearch : innerSearch;

  // Fallback internal states when not controlled by CeCodexPage
  const [innerEventSource, setInnerEventSource] =
    useState<EventSourceFilter>("all");
  const [innerEventDup, setInnerEventDup] = useState<EventDupFilter>("owned");
  const [innerEventSortKey, setInnerEventSortKey] =
    useState<EventSortKey>("total");
  const [innerEventSortDir, setInnerEventSortDir] =
    useState<InventorySortDir>("desc");

  const [innerExpFilter, setInnerExpFilter] = useState<ExpFilter>("all");
  const [innerValFilter, setInnerValFilter] = useState<ValFilter>("all");

  const eventSourceFilter = controlledEventSource ?? innerEventSource;
  const eventDupFilter = controlledEventDup ?? innerEventDup;
  const eventSortKey = controlledEventSortKey ?? innerEventSortKey;
  const eventSortDir = controlledEventSortDir ?? innerEventSortDir;

  const expFilter = controlledExpFilter ?? innerExpFilter;
  const expSortKey = controlledExpSortKey ?? "total";
  const expSortDir = controlledExpSortDir ?? "asc";

  const valFilter = controlledValFilter ?? innerValFilter;
  const valSortKey = controlledValSortKey ?? "owned";
  const valSortDir = controlledValSortDir ?? "desc";

  const bond10Filter = controlledBond10Filter ?? "all";
  const bond10SortKey = controlledBond10SortKey ?? "owned";
  const bond10SortDir = controlledBond10SortDir ?? "desc";

  const campaignFilter = controlledCampaignFilter ?? "all";
  const campaignKindFilter = controlledCampaignKindFilter ?? "all";
  const campaignSortKey = controlledCampaignSortKey ?? "collectionNo";
  const campaignSortDir = controlledCampaignSortDir ?? "desc";

  const [eventLimit, setEventLimit] = useState(150);
  const [valLimit, setValLimit] = useState(160);
  const [bond10Limit, setBond10Limit] = useState(160);
  const [campaignLimit, setCampaignLimit] = useState(160);

  useEffect(() => {
    setEventLimit(150);
    setValLimit(160);
    setBond10Limit(160);
    setCampaignLimit(160);
  }, [
    subTab,
    search,
    eventSourceFilter,
    eventDupFilter,
    eventSortKey,
    eventSortDir,
    expFilter,
    expSortKey,
    expSortDir,
    valFilter,
    valSortKey,
    valSortDir,
    bond10Filter,
    bond10SortKey,
    bond10SortDir,
    campaignFilter,
    campaignKindFilter,
    campaignSortKey,
    campaignSortDir,
  ]);

  const holdingMap = useMemo(() => {
    const m = new Map<number, CeHolding>();
    for (const h of account?.ceHoldings ?? []) {
      m.set(h.ceId, h);
    }
    return m;
  }, [account]);

  const bondCeOwnerMap = useMemo(() => {
    const m = new Map<number, EnrichedServant>();
    for (const s of servantMap.values()) {
      const bid = s.master.bondEquipId;
      if (bid && bid > 0) {
        m.set(bid, s);
      }
    }
    return m;
  }, [servantMap]);

  const getHolding = (ceId: number): CeHolding =>
    holdingMap.get(ceId) ?? EMPTY_HOLDING;

  // Partition equips by official Atlas flag
  const eventCes = useMemo(
    () =>
      equips.filter(
        (c) => c.flag === "svtEquipEventReward" || c.flag === "svtEquipEvent"
      ),
    [equips]
  );

  const expCes = useMemo(
    () => equips.filter((c) => c.flag === "svtEquipExp"),
    [equips]
  );

  const valentineCes = useMemo(
    () => equips.filter((c) => c.flag === "svtEquipChocolate"),
    [equips]
  );

  const bond10Ces = useMemo(
    () =>
      equips.filter(
        (c) => c.isServantBondCe || c.flag === "svtEquipFriendShip"
      ),
    [equips]
  );

  const campaignCes = useMemo(
    () => equips.filter((c) => c.flag === "svtEquipCampaign"),
    [equips]
  );

  // 1. Event CE list
  const eventRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const rows = eventCes
      .map((ce) => {
        const h = getHolding(ce.id);
        const totalAll = h.warehouseTotal + h.storageTotal + h.presentBox;
        const totalMlb = h.warehouseMlb + h.storageMlb;
        const totalLoose = h.warehouseLoose + h.storageLoose;
        const isReward = ce.flag === "svtEquipEventReward";
        return { ce, h, totalAll, totalMlb, totalLoose, isReward };
      })
      .filter((r) => {
        if (eventSourceFilter === "reward" && !r.isReward) return false;
        if (eventSourceFilter === "gacha" && r.isReward) return false;
        if (eventDupFilter === "owned" && r.totalAll === 0) return false;
        if (eventDupFilter === "has_loose" && r.totalLoose === 0) return false;
        if (eventDupFilter === "can_mlb" && r.totalLoose < 5) return false;
        if (
          eventDupFilter === "dup_extra" &&
          !(
            r.totalAll >= 2 &&
            (r.totalLoose >= 2 || (r.totalMlb >= 1 && r.totalLoose >= 1))
          )
        ) {
          return false;
        }
        if (q && !matchesCeSearch(r.ce, q, r.ce.eventDetail || "")) {
          return false;
        }
        return true;
      });

    const mult = eventSortDir === "asc" ? 1 : -1;
    rows.sort((a, b) => {
      let cmp = 0;
      if (eventSortKey === "total") {
        cmp = (a.totalAll - b.totalAll) * mult;
      } else if (eventSortKey === "loose") {
        cmp = (a.totalLoose - b.totalLoose) * mult;
        if (cmp === 0) cmp = (a.totalAll - b.totalAll) * mult;
      } else {
        cmp = (a.ce.collectionNo - b.ce.collectionNo) * mult;
      }
      if (cmp !== 0) return cmp;
      return b.ce.collectionNo - a.ce.collectionNo;
    });
    return rows;
  }, [
    eventCes,
    holdingMap,
    search,
    eventSourceFilter,
    eventDupFilter,
    eventSortKey,
    eventSortDir,
  ]);

  const eventSummary = useMemo(() => {
    let ownedKinds = 0;
    let totalWarehouse = 0;
    let totalStorage = 0;
    let totalPresent = 0;
    let totalLoose = 0;
    for (const ce of eventCes) {
      const h = getHolding(ce.id);
      const t = h.warehouseTotal + h.storageTotal + h.presentBox;
      if (t > 0) ownedKinds++;
      totalWarehouse += h.warehouseTotal;
      totalStorage += h.storageTotal;
      totalPresent += h.presentBox;
      totalLoose += h.warehouseLoose + h.storageLoose;
    }
    return {
      totalKinds: eventCes.length,
      ownedKinds,
      totalWarehouse,
      totalStorage,
      totalPresent,
      totalLoose,
    };
  }, [eventCes, holdingMap]);

  // 2. EXP CE list
  const expSummary = useMemo(() => {
    let collected = 0;
    let missing = 0;
    let onlyOne = 0;
    let totalCopies = 0;
    for (const ce of expCes) {
      const h = getHolding(ce.id);
      const t = h.warehouseTotal + h.storageTotal + h.presentBox;
      totalCopies += t;
      if (t === 0) missing++;
      else {
        collected++;
        if (t === 1) onlyOne++;
      }
    }
    return {
      totalKinds: expCes.length,
      collected,
      missing,
      onlyOne,
      totalCopies,
    };
  }, [expCes, holdingMap]);

  const expRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const mult = expSortDir === "asc" ? 1 : -1;
    return expCes
      .map((ce) => {
        const h = getHolding(ce.id);
        const total = h.warehouseTotal + h.storageTotal + h.presentBox;
        return { ce, h, total };
      })
      .filter((r) => {
        if (expFilter === "missing" && r.total !== 0) return false;
        if (expFilter === "only_one" && r.total !== 1) return false;
        if (expFilter === "multi" && r.total < 2) return false;
        if (q && !matchesCeSearch(r.ce, q)) return false;
        return true;
      })
      .sort((a, b) => {
        let cmp = 0;
        if (expSortKey === "total") {
          cmp = (a.total - b.total) * mult;
        } else {
          cmp = (a.ce.collectionNo - b.ce.collectionNo) * mult;
        }
        if (cmp !== 0) return cmp;
        return b.ce.collectionNo - a.ce.collectionNo;
      });
  }, [expCes, holdingMap, search, expFilter, expSortKey, expSortDir]);

  // 3. Valentine CE list
  const valentineSummary = useMemo(() => {
    let owned = 0;
    let missing = 0;
    let ownedSvtMissingVal = 0;
    for (const ce of valentineCes) {
      const h = getHolding(ce.id);
      const t = h.warehouseTotal + h.storageTotal + h.presentBox;
      if (t > 0) owned++;
      else {
        missing++;
        if (ce.valentineSvtId && servantMap.get(ce.valentineSvtId)?.owned) {
          ownedSvtMissingVal++;
        }
      }
    }
    return {
      totalKinds: valentineCes.length,
      owned,
      missing,
      ownedSvtMissingVal,
    };
  }, [valentineCes, holdingMap, servantMap]);

  const valentineRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const mult = valSortDir === "asc" ? 1 : -1;
    return valentineCes
      .map((ce) => {
        const h = getHolding(ce.id);
        const total = h.warehouseTotal + h.storageTotal + h.presentBox;
        const svt = ce.valentineSvtId
          ? servantMap.get(ce.valentineSvtId)
          : undefined;
        return { ce, h, total, svt };
      })
      .filter((r) => {
        if (valFilter === "owned" && r.total === 0) return false;
        if (valFilter === "missing" && r.total > 0) return false;
        if (valFilter === "owned_svt_missing_val") {
          if (r.total > 0 || !r.svt?.owned) return false;
        }
        if (q) {
          const ceHit = matchesCeSearch(r.ce, q);
          const svtHit = r.svt ? matchesServantSearch(r.svt.master, q) : false;
          if (!ceHit && !svtHit) return false;
        }
        return true;
      })
      .sort((a, b) => {
        let cmp = 0;
        if (valSortKey === "owned") {
          cmp = ((a.total > 0 ? 1 : 0) - (b.total > 0 ? 1 : 0)) * mult;
          if (cmp === 0) {
            cmp =
              (a.svt?.master.collectionNo ?? 9999) -
              (b.svt?.master.collectionNo ?? 9999);
          }
        } else if (valSortKey === "svtNo") {
          cmp =
            ((a.svt?.master.collectionNo ?? 9999) -
              (b.svt?.master.collectionNo ?? 9999)) *
            mult;
        } else {
          cmp = (a.ce.collectionNo - b.ce.collectionNo) * mult;
        }
        if (cmp !== 0) return cmp;
        return a.ce.collectionNo - b.ce.collectionNo;
      });
  }, [
    valentineCes,
    holdingMap,
    servantMap,
    search,
    valFilter,
    valSortKey,
    valSortDir,
  ]);

  // 4. Servant 10-Bond CE list (I17)
  const bond10Rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const mult = bond10SortDir === "asc" ? 1 : -1;
    return bond10Ces
      .map((ce) => {
        const h = getHolding(ce.id);
        const total = h.warehouseTotal + h.storageTotal + h.presentBox;
        const svt = resolveBond10Owner(ce, bondCeOwnerMap, servantMap);
        return { ce, h, total, svt };
      })
      .filter((r) => {
        if (bond10Filter === "owned" && r.total === 0) return false;
        if (bond10Filter === "missing" && r.total > 0) return false;
        if (bond10Filter === "owned_svt_missing_ce") {
          if (r.total > 0 || !r.svt?.owned) return false;
        }
        if (q) {
          const ceHit = matchesCeSearch(r.ce, q);
          const svtHit = r.svt ? matchesServantSearch(r.svt.master, q) : false;
          if (!ceHit && !svtHit) return false;
        }
        return true;
      })
      .sort((a, b) => {
        let cmp = 0;
        if (bond10SortKey === "owned") {
          cmp = ((a.total > 0 ? 1 : 0) - (b.total > 0 ? 1 : 0)) * mult;
          if (cmp === 0) {
            cmp =
              (a.svt?.master.collectionNo ?? 9999) -
              (b.svt?.master.collectionNo ?? 9999);
          }
        } else if (bond10SortKey === "svtNo") {
          cmp =
            ((a.svt?.master.collectionNo ?? 9999) -
              (b.svt?.master.collectionNo ?? 9999)) *
            mult;
        } else {
          cmp = (a.ce.collectionNo - b.ce.collectionNo) * mult;
        }
        if (cmp !== 0) return cmp;
        return a.ce.collectionNo - b.ce.collectionNo;
      });
  }, [
    bond10Ces,
    holdingMap,
    bondCeOwnerMap,
    servantMap,
    search,
    bond10Filter,
    bond10SortKey,
    bond10SortDir,
  ]);

  // 5. Campaign / Commemorative Gift CE list (I17)
  const campaignRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const mult = campaignSortDir === "asc" ? 1 : -1;
    return campaignCes
      .map((ce) => {
        const h = getHolding(ce.id);
        const total = h.warehouseTotal + h.storageTotal + h.presentBox;
        const kind = classifyCampaignKind(ce);
        return { ce, h, total, kind };
      })
      .filter((r) => {
        if (campaignFilter === "owned" && r.total === 0) return false;
        if (campaignFilter === "missing" && r.total > 0) return false;
        if (campaignKindFilter !== "all" && r.kind !== campaignKindFilter) {
          return false;
        }
        if (q && !matchesCeSearch(r.ce, q)) return false;
        return true;
      })
      .sort((a, b) => {
        let cmp = 0;
        if (campaignSortKey === "total") {
          cmp = (a.total - b.total) * mult;
        } else if (campaignSortKey === "rarity") {
          cmp = (a.ce.rarity - b.ce.rarity) * mult;
        } else {
          cmp = (a.ce.collectionNo - b.ce.collectionNo) * mult;
        }
        if (cmp !== 0) return cmp;
        return b.ce.collectionNo - a.ce.collectionNo;
      });
  }, [
    campaignCes,
    holdingMap,
    search,
    campaignFilter,
    campaignKindFilter,
    campaignSortKey,
    campaignSortDir,
  ]);

  const needsReimport = account && !account.hasFullInventory;

  return (
    <div className="space-y-3">
      {needsReimport && (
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
            当前账号为旧版缓存数据，尚未包含礼装仓库/保管室/礼物箱明细。请重新导入一次抓包即可解锁完整盘点数据。
          </span>
          <button
            onClick={onOpenImport}
            className="px-3 py-1 rounded-lg font-semibold shrink-0 cursor-pointer"
            style={{
              background: "var(--accent-gold)",
              color: "var(--accent-gold-ink)",
            }}
          >
            立即导入
          </button>
        </div>
      )}

      {/* Standalone header + filters (ONLY rendered when NOT controlled by CeCodexPage sidebar) */}
      {!controlledSubTab && (
        <section className="rounded-2xl chaldea-panel p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              className="inline-flex rounded-xl border chaldea-divider p-0.5 text-xs"
              style={{ background: "var(--bg-control)" }}
            >
              <button
                onClick={() => setInnerSubTab("event")}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-colors duration-150 font-medium"
                style={
                  subTab === "event"
                    ? {
                        background: "var(--accent-gold-bg)",
                        color: "var(--accent-gold)",
                      }
                    : { color: "var(--text-secondary)" }
                }
              >
                <Package className="w-3.5 h-3.5" />
                活动礼装整理 ({eventSummary.ownedKinds}/{eventSummary.totalKinds})
              </button>
              <button
                onClick={() => setInnerSubTab("exp")}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-colors duration-150 font-medium"
                style={
                  subTab === "exp"
                    ? {
                        background: "var(--accent-cyan-bg)",
                        color: "var(--accent-cyan)",
                      }
                    : { color: "var(--text-secondary)" }
                }
              >
                <Sparkles className="w-3.5 h-3.5" />
                经验礼装收集 ({expSummary.collected}/{expSummary.totalKinds})
              </button>
              <button
                onClick={() => setInnerSubTab("valentine")}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-colors duration-150 font-medium"
                style={
                  subTab === "valentine"
                    ? {
                        background: "var(--status-bond-bg)",
                        color: "var(--status-bond)",
                      }
                    : { color: "var(--text-secondary)" }
                }
              >
                <Heart className="w-3.5 h-3.5" />
                情人节礼装图鉴 ({valentineSummary.owned}/{valentineSummary.totalKinds})
              </button>
            </div>

            <div className="relative w-64">
              <Search
                className="w-3.5 h-3.5 absolute left-2.5 top-2"
                style={{ color: "var(--text-muted)" }}
              />
              <input
                type="text"
                value={innerSearch}
                onChange={(e) => setInnerSearch(e.target.value)}
                placeholder="搜礼装名称 / 关键词..."
                className="w-full rounded-xl chaldea-input pl-8 pr-3 py-1.5 text-xs"
              />
            </div>
          </div>

          {subTab === "event" && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t chaldea-divider text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <div
                  className="inline-flex rounded-lg border chaldea-divider overflow-hidden"
                  style={{ background: "var(--bg-control)" }}
                >
                  {(
                    [
                      ["all", "全部来源"],
                      ["reward", "活动赠送"],
                      ["gacha", "卡池限定"],
                    ] as const
                  ).map(([k, lbl]) => (
                    <button
                      key={k}
                      onClick={() => setInnerEventSource(k)}
                      className="px-2.5 py-1 border-r chaldea-divider last:border-r-0"
                      style={
                        eventSourceFilter === k
                          ? {
                              background: "var(--accent-gold-bg)",
                              color: "var(--accent-gold)",
                              fontWeight: 600,
                            }
                          : { color: "var(--text-secondary)" }
                      }
                    >
                      {lbl}
                    </button>
                  ))}
                </div>

                <div
                  className="inline-flex rounded-lg border chaldea-divider overflow-hidden"
                  style={{ background: "var(--bg-control)" }}
                >
                  {(
                    [
                      ["owned", "仅看持有"],
                      ["dup_extra", "多张可清理/满破"],
                      ["can_mlb", "散张≥5可满破"],
                      ["has_loose", "含未满破散张"],
                      ["all", "全部活动礼装"],
                    ] as const
                  ).map(([k, lbl]) => (
                    <button
                      key={k}
                      onClick={() => setInnerEventDup(k)}
                      className="px-2.5 py-1 border-r chaldea-divider last:border-r-0"
                      style={
                        eventDupFilter === k
                          ? {
                              background: "var(--accent-cyan-bg)",
                              color: "var(--accent-cyan)",
                              fontWeight: 600,
                            }
                          : { color: "var(--text-secondary)" }
                      }
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <select
                  value={eventSortKey}
                  onChange={(e) =>
                    setInnerEventSortKey(e.target.value as EventSortKey)
                  }
                  className="rounded-lg chaldea-input px-2.5 py-1 text-xs"
                >
                  <option value="total">总持有张数</option>
                  <option value="loose">未满破散张数</option>
                  <option value="collectionNo">实装编号</option>
                </select>
                <button
                  type="button"
                  onClick={() =>
                    setInnerEventSortDir((d) => (d === "asc" ? "desc" : "asc"))
                  }
                  className="px-2 py-1 rounded-lg border text-xs"
                  style={{
                    background: "var(--bg-control)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  {eventSortDir === "asc" ? "正序" : "倒序"}
                </button>
              </div>
            </div>
          )}

          {subTab === "exp" && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t chaldea-divider text-xs">
              <div
                className="inline-flex rounded-lg border chaldea-divider overflow-hidden"
                style={{ background: "var(--bg-control)" }}
              >
                {(
                  [
                    ["all", "全部"],
                    ["missing", "未收集 (0张)"],
                    ["only_one", "仅剩 1 张"],
                    ["multi", "持有 ≥ 2 张"],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    onClick={() => setInnerExpFilter(k)}
                    className="px-2.5 py-1 border-r chaldea-divider last:border-r-0"
                    style={
                      expFilter === k
                        ? {
                            background: "var(--accent-cyan-bg)",
                            color: "var(--accent-cyan)",
                            fontWeight: 600,
                          }
                        : { color: "var(--text-secondary)" }
                    }
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
          )}

          {subTab === "valentine" && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t chaldea-divider text-xs">
              <div
                className="inline-flex rounded-lg border chaldea-divider overflow-hidden"
                style={{ background: "var(--bg-control)" }}
              >
                {(
                  [
                    ["all", "全部"],
                    ["owned", "已持有"],
                    ["owned_svt_missing_val", "已有从者但缺礼装"],
                    ["missing", "全部未持有"],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    onClick={() => setInnerValFilter(k)}
                    className="px-2.5 py-1 border-r chaldea-divider last:border-r-0"
                    style={
                      valFilter === k
                        ? {
                            background: "var(--status-bond-bg)",
                            color: "var(--status-bond)",
                            fontWeight: 600,
                          }
                        : { color: "var(--text-secondary)" }
                    }
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* 1. Event CE Table */}
      {subTab === "event" && (
        <div className="rounded-2xl chaldea-panel overflow-x-auto">
          {eventRows.length === 0 ? (
            <div
              className="py-14 text-center text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              没有符合条件的活动礼装
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr
                  className="border-b chaldea-divider text-[11px]"
                  style={{
                    background: "var(--bg-control)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <th className="py-2.5 px-3">活动礼装与历史活动加成</th>
                  <th className="py-2.5 px-2 whitespace-nowrap">来源</th>
                  <th className="py-2.5 px-2 whitespace-nowrap">
                    <span className="inline-flex items-center gap-1">
                      <Box className="w-3 h-3" /> 普通仓库
                    </span>
                  </th>
                  <th className="py-2.5 px-2 whitespace-nowrap">
                    <span className="inline-flex items-center gap-1">
                      <Archive className="w-3 h-3" /> 灵基保管室
                    </span>
                  </th>
                  <th className="py-2.5 px-2 whitespace-nowrap">
                    <span className="inline-flex items-center gap-1">
                      <Gift className="w-3 h-3" /> 礼物箱
                    </span>
                  </th>
                  <th className="py-2.5 px-3 whitespace-nowrap text-right">
                    合计 / 整理提示
                  </th>
                </tr>
              </thead>
              <tbody>
                {eventRows.slice(0, eventLimit).map((r) => {
                  const hint =
                    r.totalLoose >= 5
                      ? {
                          text: "散张≥5 可满破",
                          color: "var(--accent-gold)",
                          bg: "var(--accent-gold-bg)",
                        }
                      : r.totalMlb >= 1 && r.totalLoose >= 1
                      ? {
                          text: "已有满破 + 多余散张",
                          color: "var(--status-warn)",
                          bg: "var(--status-warn-bg)",
                        }
                      : r.totalMlb >= 2
                      ? {
                          text: `多张满破 (×${r.totalMlb})`,
                          color: "var(--accent-cyan)",
                          bg: "var(--accent-cyan-bg)",
                        }
                      : r.totalAll === 0
                      ? {
                          text: "未持有",
                          color: "var(--text-muted)",
                          bg: "transparent",
                        }
                      : null;

                  return (
                    <tr
                      key={r.ce.id}
                      onClick={() => onInspectCe?.(r.ce)}
                      className={`border-b chaldea-divider hover:bg-[var(--bg-subtle)] text-xs ${
                        onInspectCe ? "cursor-pointer" : ""
                      }`}
                    >
                      <td className="py-2 px-3">
                        <div className="flex items-start gap-2.5">
                          <img
                            src={resolveFgoImageUrl(r.ce.face)}
                            alt={r.ce.name}
                            loading="lazy"
                            className="w-11 h-11 rounded-lg border object-cover shrink-0"
                            style={{
                              borderColor: rarityBorderVar(r.ce.rarity),
                            }}
                          />
                          <div className="min-w-0 max-w-md">
                            <div className="flex items-center gap-1.5">
                              <span
                                className="font-semibold truncate"
                                style={{ color: "var(--text-primary)" }}
                              >
                                {r.ce.name}
                              </span>
                              <span
                                className="text-[10px] shrink-0"
                                style={{ color: "var(--accent-gold)" }}
                              >
                                ★{r.ce.rarity}
                              </span>
                              <span
                                className="text-[10px] shrink-0"
                                style={{ color: "var(--text-muted)" }}
                              >
                                No.{r.ce.collectionNo}
                              </span>
                            </div>
                            {r.ce.eventDetail ? (
                              <div
                                className="text-[11px] line-clamp-2 mt-0.5 leading-snug"
                                style={{ color: "var(--accent-cyan)" }}
                                title={r.ce.eventDetail}
                              >
                                {r.ce.eventDetail}
                              </div>
                            ) : (
                              <div
                                className="text-[11px] line-clamp-1 mt-0.5"
                                style={{ color: "var(--text-muted)" }}
                                title={formatCeDetailText(
                                  r.ce.detail,
                                  servantMap
                                )}
                              >
                                {formatCeDetailText(r.ce.detail, servantMap)}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="py-2 px-2 whitespace-nowrap">
                        <span
                          className="px-2 py-0.5 rounded-md text-[11px] font-medium"
                          style={
                            r.isReward
                              ? {
                                  background: "var(--status-safe-bg)",
                                  color: "var(--status-safe)",
                                }
                              : {
                                  background: "var(--status-np-bg)",
                                  color: "var(--status-np)",
                                }
                          }
                        >
                          {r.isReward ? "活动赠送" : "卡池限定"}
                        </span>
                      </td>
                      <td className="py-2 px-2 whitespace-nowrap tabular-nums">
                        {r.h.warehouseTotal > 0 ? (
                          <div>
                            <div
                              className="font-semibold"
                              style={{ color: "var(--text-primary)" }}
                            >
                              {r.h.warehouseTotal} 张
                              {r.h.warehouseLocked > 0 && (
                                <Lock
                                  className="w-3 h-3 inline ml-1 opacity-60"
                                  style={{ color: "var(--accent-gold)" }}
                                />
                              )}
                            </div>
                            <div
                              className="text-[10px]"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              满破 {r.h.warehouseMlb} · 散 {r.h.warehouseLoose}
                            </div>
                          </div>
                        ) : (
                          <span style={{ color: "var(--text-muted)" }}>0</span>
                        )}
                      </td>
                      <td className="py-2 px-2 whitespace-nowrap tabular-nums">
                        {r.h.storageTotal > 0 ? (
                          <div>
                            <div
                              className="font-semibold"
                              style={{ color: "var(--accent-cyan)" }}
                            >
                              {r.h.storageTotal} 张
                            </div>
                            <div
                              className="text-[10px]"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              满破 {r.h.storageMlb} · 散 {r.h.storageLoose}
                            </div>
                          </div>
                        ) : (
                          <span style={{ color: "var(--text-muted)" }}>0</span>
                        )}
                      </td>
                      <td className="py-2 px-2 whitespace-nowrap tabular-nums">
                        {r.h.presentBox > 0 ? (
                          <span
                            className="font-semibold"
                            style={{ color: "var(--accent-gold)" }}
                          >
                            {r.h.presentBox} 张
                          </span>
                        ) : (
                          <span style={{ color: "var(--text-muted)" }}>0</span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-right whitespace-nowrap tabular-nums">
                        <div
                          className="font-bold text-[13px]"
                          style={{ color: "var(--text-primary)" }}
                        >
                          共 {r.totalAll} 张
                        </div>
                        {hint && (
                          <span
                            className="inline-block mt-0.5 px-1.5 py-0.2 rounded text-[10px] font-medium"
                            style={{ background: hint.bg, color: hint.color }}
                          >
                            {hint.text}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          <LoadMoreBar
            shown={Math.min(eventLimit, eventRows.length)}
            total={eventRows.length}
            step={200}
            onShowMore={setEventLimit}
            unit="张活动礼装"
          />
        </div>
      )}

      {/* 2. EXP CE Collector Grid */}
      {subTab === "exp" && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2.5">
          {expRows.length === 0 ? (
            <div
              className="col-span-full py-14 text-center text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              没有符合条件的经验礼装
            </div>
          ) : (
            expRows.map(({ ce, h, total }) => {
              const isMissing = total === 0;
              const isOnlyOne = total === 1;
              return (
                <div
                  key={ce.id}
                  onClick={() => onInspectCe?.(ce)}
                  className={`rounded-xl chaldea-card p-2.5 flex items-center gap-2.5 border ${
                    isMissing ? "opacity-65" : ""
                  } ${onInspectCe ? "cursor-pointer" : ""}`}
                  style={{
                    borderColor: isMissing
                      ? "var(--status-danger)"
                      : isOnlyOne
                      ? "var(--status-warn)"
                      : rarityBorderVar(ce.rarity),
                  }}
                >
                  <img
                    src={resolveFgoImageUrl(ce.face)}
                    alt={ce.name}
                    loading="lazy"
                    className={`w-12 h-12 rounded-lg border object-cover shrink-0 ${
                      isMissing ? "grayscale" : ""
                    }`}
                    style={{ borderColor: rarityBorderVar(ce.rarity) }}
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div
                      className="text-xs font-semibold truncate"
                      style={{ color: "var(--text-primary)" }}
                      title={ce.name}
                    >
                      {ce.name}
                    </div>
                    <div className="flex items-center gap-1.5 text-[10px] tabular-nums">
                      <span style={{ color: "var(--accent-gold)" }}>
                        {"★".repeat(ce.rarity)}
                      </span>
                      {isMissing ? (
                        <span
                          className="px-1.5 rounded font-semibold"
                          style={{
                            background: "var(--status-danger-bg)",
                            color: "var(--status-danger)",
                          }}
                        >
                          未收集 (0)
                        </span>
                      ) : isOnlyOne ? (
                        <span
                          className="px-1.5 rounded font-semibold"
                          style={{
                            background: "var(--status-warn-bg)",
                            color: "var(--status-warn)",
                          }}
                        >
                          仅剩 1 张 · 别喂掉
                        </span>
                      ) : (
                        <span
                          className="px-1.5 rounded font-semibold"
                          style={{
                            background: "var(--status-safe-bg)",
                            color: "var(--status-safe)",
                          }}
                        >
                          共 {total} 张
                        </span>
                      )}
                    </div>
                    <div
                      className="text-[10px] flex items-center gap-2 tabular-nums"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <span>仓库 {h.warehouseTotal}</span>
                      <span>保管室 {h.storageTotal}</span>
                      {h.presentBox > 0 && <span>礼物箱 {h.presentBox}</span>}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* 3. Valentine CE Gallery */}
      {subTab === "valentine" && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2.5">
          {valentineRows.length === 0 ? (
            <div
              className="col-span-full py-14 text-center text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              没有符合条件的情人节礼装
            </div>
          ) : (
            valentineRows.slice(0, valLimit).map(({ ce, h, total, svt }) => {
              const owned = total > 0;
              return (
                <div
                  key={ce.id}
                  onClick={() => onInspectCe?.(ce)}
                  className={`rounded-xl chaldea-card p-2.5 flex items-center gap-2.5 border ${
                    !owned ? "opacity-60" : ""
                  } ${onInspectCe ? "cursor-pointer" : ""}`}
                  style={{
                    borderColor: owned
                      ? "var(--status-bond)"
                      : "var(--border-subtle)",
                  }}
                >
                  <div className="relative shrink-0">
                    <img
                      src={resolveFgoImageUrl(ce.face)}
                      alt={ce.name}
                      loading="lazy"
                      className={`w-12 h-12 rounded-lg border object-cover ${
                        !owned ? "grayscale" : ""
                      }`}
                      style={{ borderColor: "var(--rarity-4)" }}
                    />
                    {svt?.master.face && (
                      <img
                        src={resolveFgoImageUrl(svt.master.face)}
                        alt={svt.master.name}
                        loading="lazy"
                        title={`出自从者：${svt.master.name}`}
                        className="w-6 h-6 rounded-full border-2 object-cover absolute -bottom-1 -right-1 bg-black"
                        style={{ borderColor: "var(--bg-panel-solid)" }}
                      />
                    )}
                  </div>

                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div
                      className="text-xs font-semibold truncate"
                      style={{ color: "var(--text-primary)" }}
                      title={ce.name}
                    >
                      {ce.name}
                    </div>
                    <div className="flex items-center gap-1 text-[11px] truncate">
                      {svt ? (
                        <>
                          <FgoClassIcon
                            classNameName={svt.master.className}
                            size="w-3.5 h-3.5"
                            alt={getClassFullLabel(svt.master.className)}
                          />
                          <span
                            className="truncate font-medium"
                            style={{ color: "var(--accent-gold)" }}
                          >
                            {svt.master.name}
                          </span>
                          {!svt.owned && account && (
                            <span
                              className="text-[9px] shrink-0"
                              style={{ color: "var(--text-muted)" }}
                            >
                              (未有从者)
                            </span>
                          )}
                        </>
                      ) : (
                        <span style={{ color: "var(--text-muted)" }}>
                          未知关联从者
                        </span>
                      )}
                    </div>
                    <div
                      className="text-[10px] flex items-center gap-2 tabular-nums"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {owned ? (
                        <>
                          <span
                            className="font-semibold"
                            style={{ color: "var(--status-safe)" }}
                          >
                            已持有 ×{total}
                          </span>
                          <span>
                            仓库 {h.warehouseTotal} / 保管室 {h.storageTotal}
                            {h.presentBox > 0 ? ` / 礼物箱 ${h.presentBox}` : ""}
                          </span>
                        </>
                      ) : (
                        <span style={{ color: "var(--text-muted)" }}>未持有</span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
          <LoadMoreBar
            shown={Math.min(valLimit, valentineRows.length)}
            total={valentineRows.length}
            step={200}
            onShowMore={setValLimit}
            unit="张情人节礼装"
          />
        </div>
      )}

      {/* 4. Servant 10-Bond Exclusive CE Gallery (I17) */}
      {subTab === "bond10" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-2.5">
          {bond10Rows.length === 0 ? (
            <div
              className="col-span-full py-14 text-center text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              没有符合条件的从者 10 绊礼装
            </div>
          ) : (
            bond10Rows.slice(0, bond10Limit).map(({ ce, h, total, svt }) => {
              const owned = total > 0;
              const cleanDetail = formatCeDetailText(ce.detail, servantMap);
              return (
                <div
                  key={ce.id}
                  onClick={() => onInspectCe?.(ce)}
                  className={`rounded-xl chaldea-card p-2.5 flex items-start gap-2.5 border ${
                    !owned ? "opacity-70" : ""
                  } ${onInspectCe ? "cursor-pointer" : ""}`}
                  style={{
                    borderColor: owned
                      ? "var(--accent-gold-border)"
                      : "var(--border-subtle)",
                  }}
                >
                  <div className="relative shrink-0">
                    <img
                      src={resolveFgoImageUrl(ce.face)}
                      alt={ce.name}
                      loading="lazy"
                      className={`w-13 h-13 rounded-lg border object-cover ${
                        !owned ? "grayscale" : ""
                      }`}
                      style={{ borderColor: "var(--rarity-4)" }}
                    />
                    {svt?.master.face && (
                      <img
                        src={resolveFgoImageUrl(svt.master.face)}
                        alt={svt.master.name}
                        loading="lazy"
                        title={`专属从者：${svt.master.name}`}
                        className="w-6 h-6 rounded-full border-2 object-cover absolute -bottom-1 -right-1 bg-black"
                        style={{ borderColor: "var(--bg-panel-solid)" }}
                      />
                    )}
                  </div>

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <div
                        className="text-xs font-semibold truncate flex items-center gap-1"
                        style={{ color: "var(--text-primary)" }}
                        title={ce.name}
                      >
                        <Award
                          className="w-3.5 h-3.5 shrink-0"
                          style={{
                            color: owned
                              ? "var(--accent-gold)"
                              : "var(--text-muted)",
                          }}
                        />
                        <span className="truncate">{ce.name}</span>
                      </div>
                      <span
                        className="text-[10px] shrink-0 tabular-nums"
                        style={{ color: "var(--text-muted)" }}
                      >
                        No.{ce.collectionNo}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      {svt ? (
                        <>
                          <span className="inline-flex items-center gap-1 min-w-0">
                            <FgoClassIcon
                              classNameName={svt.master.className}
                              size="w-3.5 h-3.5"
                              alt={getClassFullLabel(svt.master.className)}
                            />
                            <span
                              className="truncate font-medium"
                              style={{ color: "var(--accent-gold)" }}
                            >
                              {svt.master.name}
                            </span>
                          </span>
                          {account && (
                            <span
                              className="px-1.5 py-0 rounded text-[10px] tabular-nums"
                              style={
                                svt.owned
                                  ? {
                                      background: "var(--accent-cyan-bg)",
                                      color: "var(--accent-cyan)",
                                    }
                                  : {
                                      background: "var(--bg-control)",
                                      color: "var(--text-muted)",
                                    }
                              }
                            >
                              {svt.owned
                                ? `绊 ${svt.bondRank}/${svt.bondCap}`
                                : "未持有从者"}
                            </span>
                          )}
                        </>
                      ) : (
                        <span style={{ color: "var(--text-muted)" }}>
                          未知专属从者
                        </span>
                      )}

                      {owned ? (
                        <span
                          className="ml-auto text-[10px] font-semibold tabular-nums"
                          style={{ color: "var(--status-safe)" }}
                        >
                          已持有（仓库 {h.warehouseTotal} / 保管室{" "}
                          {h.storageTotal}
                          {h.presentBox > 0 ? ` / 礼物箱 ${h.presentBox}` : ""}）
                        </span>
                      ) : (
                        <span
                          className="ml-auto text-[10px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          未持有
                        </span>
                      )}
                    </div>

                    <p
                      className="text-[11px] line-clamp-2 leading-snug"
                      style={{ color: "var(--text-secondary)" }}
                      title={cleanDetail}
                    >
                      {cleanDetail || "无效果描述"}
                    </p>
                  </div>
                </div>
              );
            })
          )}
          <LoadMoreBar
            shown={Math.min(bond10Limit, bond10Rows.length)}
            total={bond10Rows.length}
            step={200}
            onShowMore={setBond10Limit}
            unit="张10绊礼装"
          />
        </div>
      )}

      {/* 5. Campaign / Commemorative Gift CE Gallery (I17) */}
      {subTab === "campaign" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-2.5">
          {campaignRows.length === 0 ? (
            <div
              className="col-span-full py-14 text-center text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              没有符合条件的纪念赠送礼装
            </div>
          ) : (
            campaignRows.slice(0, campaignLimit).map(({ ce, h, total }) => {
              const owned = total > 0;
              const cleanDetail = formatCeDetailText(ce.detail, servantMap);
              return (
                <div
                  key={ce.id}
                  onClick={() => onInspectCe?.(ce)}
                  className={`rounded-xl chaldea-card p-2.5 flex items-start gap-2.5 border ${
                    !owned ? "opacity-65" : ""
                  } ${onInspectCe ? "cursor-pointer" : ""}`}
                  style={{
                    borderColor: owned
                      ? rarityBorderVar(ce.rarity)
                      : "var(--border-subtle)",
                  }}
                >
                  <div className="relative shrink-0">
                    <img
                      src={resolveFgoImageUrl(ce.face)}
                      alt={ce.name}
                      loading="lazy"
                      className={`w-12 h-12 rounded-lg border object-cover ${
                        !owned ? "grayscale" : ""
                      }`}
                      style={{ borderColor: rarityBorderVar(ce.rarity) }}
                    />
                    <span className="absolute -bottom-1 -right-1 px-1 rounded bg-black/85 text-[10px] font-semibold text-[#f3cb74]">
                      C{ce.cost}
                    </span>
                  </div>

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span
                        className="text-xs font-semibold truncate"
                        style={{ color: "var(--text-primary)" }}
                        title={ce.name}
                      >
                        {ce.name}
                      </span>
                      <span
                        className="text-[10px] shrink-0 tabular-nums"
                        style={{ color: "var(--text-muted)" }}
                      >
                        No.{ce.collectionNo}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] tabular-nums">
                      <span style={{ color: "var(--accent-gold)" }}>
                        {"★".repeat(ce.rarity)}
                      </span>
                      {ce.isBondCe && (
                        <span
                          className="px-1.5 py-0 rounded font-medium"
                          style={{
                            background: "var(--status-bond-bg)",
                            color: "var(--status-bond)",
                          }}
                        >
                          羁绊纪念
                        </span>
                      )}
                      {owned ? (
                        <span
                          className="ml-auto font-semibold"
                          style={{ color: "var(--status-safe)" }}
                        >
                          ×{total}（仓库 {h.warehouseTotal} / 保管室{" "}
                          {h.storageTotal}
                          {h.presentBox > 0 ? ` / 礼物箱 ${h.presentBox}` : ""}）
                        </span>
                      ) : (
                        <span
                          className="ml-auto"
                          style={{ color: "var(--text-muted)" }}
                        >
                          未持有
                        </span>
                      )}
                    </div>

                    <p
                      className="text-[11px] line-clamp-2 leading-snug"
                      style={{ color: "var(--text-secondary)" }}
                      title={cleanDetail}
                    >
                      {cleanDetail || "无效果描述"}
                    </p>
                  </div>
                </div>
              );
            })
          )}
          <LoadMoreBar
            shown={Math.min(campaignLimit, campaignRows.length)}
            total={campaignRows.length}
            step={200}
            onShowMore={setCampaignLimit}
            unit="张纪念礼装"
          />
        </div>
      )}
    </div>
  );
};
