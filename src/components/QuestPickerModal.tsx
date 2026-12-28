import React, { useEffect, useMemo, useState } from "react";
import { Search, X, MapPin, CheckCircle2, Flame, Layers, Eye } from "lucide-react";
import { MasterQuest } from "../types";
import { getClassFullLabel } from "../utils/bondCalc";
import { FgoClassIcon } from "./FgoIcons";
import { LoadMoreBar } from "./LoadMoreBar";

interface QuestPickerModalProps {
  isOpen: boolean;
  quests: MasterQuest[];
  clearedQuestIds: Set<number>;
  currentBond: number;
  onSelect: (
    bond: number,
    label: string,
    questId: number | null,
    questCategory: string
  ) => void;
  onClose: () => void;
}

const EVENT_PRESETS: MasterQuest[] = [
  {
    id: -1,
    name: "常见活动 90++ 周回（基准档）",
    warId: 0,
    warName: "活动周回参考",
    spotName: "90++",
    category: "event",
    ap: 40,
    bond: 1318,
    recommendLv: "90++",
    classes: [],
    isRepeatable: true,
  },
  {
    id: -2,
    name: "常见活动 90+ 周回（基准档）",
    warId: 0,
    warName: "活动周回参考",
    spotName: "90+",
    category: "event",
    ap: 40,
    bond: 1098,
    recommendLv: "90+",
    classes: [],
    isRepeatable: true,
  },
  {
    id: -3,
    name: "高羁绊活动 90++（1.2倍档）",
    warId: 0,
    warName: "活动周回参考",
    spotName: "90++",
    category: "event",
    ap: 40,
    bond: 1582,
    recommendLv: "90++",
    classes: [],
    isRepeatable: true,
  },
  {
    id: -4,
    name: "白纸化地球 90★★ 常见高羁绊参考",
    warId: 0,
    warName: "白纸化高难参考",
    spotName: "90★★",
    category: "event",
    ap: 40,
    bond: 3164,
    recommendLv: "90★★",
    classes: [],
    isRepeatable: true,
  },
  {
    id: -5,
    name: "白纸化地球 90★ 常见参考",
    warId: 0,
    warName: "白纸化高难参考",
    spotName: "90★",
    category: "event",
    ap: 40,
    bond: 2636,
    recommendLv: "90★",
    classes: [],
    isRepeatable: true,
  },
];

interface QuestGroup {
  groupKey: string;
  baseName: string;
  warName: string;
  spotName: string;
  category: string;
  isRepeatable: boolean;
  isEnded: boolean;
  tiers: { quest: MasterQuest; tierLabel: string }[];
}

function extractQuestBaseAndTier(q: MasterQuest): {
  baseName: string;
  tierLabel: string;
  groupKey: string;
} {
  const name = q.name.trim();

  // 1. Grand battle Roman numerals: 冠位钻研战〔剑士〕 Ⅶ / 火Ⅶ / 地Ⅵ
  const romanMatch = name.match(/^(.*?)[\s]*([ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]+)$/);
  if (romanMatch && q.category === "grand") {
    const base = romanMatch[1].trim();
    const tier = romanMatch[2].trim();
    return {
      baseName: base,
      tierLabel: q.recommendLv ? `${tier} (${q.recommendLv})` : tier,
      groupKey: `grand|${q.warId}|${base}`,
    };
  }

  // 2. Final chapter recollection tiers: 大蛇·冻土 追忆战α / β / γ
  const greekMatch = name.match(/^(.*?追忆战)\s*([αβγδεζηθ]+)$/);
  if (greekMatch) {
    const base = greekMatch[1].trim();
    const tier = greekMatch[2].trim();
    return {
      baseName: base,
      tierLabel: q.recommendLv ? `${tier} (${q.recommendLv})` : tier,
      groupKey: `recollect|${q.warId}|${q.spotName}|${base}`,
    };
  }

  // 3. Daily quest difficulty tiers: 极级 / 超级 / 上级 / 中级 / 初级
  const dailyMatch = name.match(/^(.*?)\s*(极级|超级|上级|中级|初级)$/);
  if (dailyMatch && q.category === "daily") {
    const base = dailyMatch[1].replace(/^每日替换\s*/, "").trim();
    const tier = dailyMatch[2].trim();
    return {
      baseName: base,
      tierLabel: tier,
      groupKey: `daily|${base}`,
    };
  }

  // 4. Olga Marie difficulty variants: 奥尔加玛丽关卡_３·非常认真 / 稍稍认真
  const olgaMatch = name.match(/^(奥尔加玛丽关卡_[１２３４1-4])(?:·(.+))?$/);
  if (olgaMatch) {
    const base = olgaMatch[1];
    const tier = olgaMatch[2] || "普通";
    return {
      baseName: base,
      tierLabel: q.recommendLv ? `${tier} (${q.recommendLv})` : tier,
      groupKey: `olga|${base}`,
    };
  }

  return {
    baseName: name,
    tierLabel: q.recommendLv || `Lv.${q.recommendLv || "-"}`,
    groupKey: `single|${q.id}`,
  };
}

export const QuestPickerModal: React.FC<QuestPickerModalProps> = ({
  isOpen,
  quests,
  clearedQuestIds,
  currentBond,
  onSelect,
  onClose,
}) => {
  const [cat, setCat] = useState<
    "all" | "bleached" | "grand" | "daily" | "free" | "event"
  >("all");
  const [showSpecialQuests, setShowSpecialQuests] = useState(false);
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<"bond" | "eff">("bond");
  const [selectedTierIdx, setSelectedTierIdx] = useState<Record<string, number>>(
    {}
  );
  const [displayLimit, setDisplayLimit] = useState(120);

  useEffect(() => {
    setDisplayLimit(120);
  }, [cat, showSpecialQuests, search, sortBy]);

  const combined = useMemo(() => [...quests, ...EVENT_PRESETS], [quests]);

  const { oneTimeCount, endedGroupCount } = useMemo(() => {
    let oneTime = 0;
    const endedGroups = new Set<string>();
    for (const q of combined) {
      if (q.isEnded) {
        endedGroups.add(extractQuestBaseAndTier(q).groupKey);
      } else if (q.isRepeatable === false) {
        oneTime++;
      }
    }
    return { oneTimeCount: oneTime, endedGroupCount: endedGroups.size };
  }, [combined]);

  const grouped = useMemo(() => {
    const qLower = search.trim().toLowerCase();
    const map = new Map<string, QuestGroup>();

    for (const item of combined) {
      const isRep = item.isRepeatable !== false;
      const isEnded = Boolean(item.isEnded);
      if (!showSpecialQuests && (!isRep || isEnded)) continue;
      if (cat !== "all" && item.category !== cat) continue;

      if (qLower) {
        const hay = `${item.name} ${item.warName} ${item.spotName} ${item.bond} ${item.recommendLv}`.toLowerCase();
        if (!hay.includes(qLower)) continue;
      }

      const { baseName, tierLabel, groupKey } = extractQuestBaseAndTier(item);
      let g = map.get(groupKey);
      if (!g) {
        g = {
          groupKey,
          baseName,
          warName: item.warName,
          spotName: item.spotName,
          category: item.category,
          isRepeatable: isRep,
          isEnded,
          tiers: [],
        };
        map.set(groupKey, g);
      }
      g.tiers.push({ quest: item, tierLabel });
    }

    const groups = [...map.values()];
    for (const g of groups) {
      // Highest bond tier first by default
      g.tiers.sort((a, b) => b.quest.bond - a.quest.bond || b.quest.id - a.quest.id);
    }

    groups.sort((a, b) => {
      const qa = a.tiers[0].quest;
      const qb = b.tiers[0].quest;
      if (sortBy === "eff") {
        const ea = qa.ap > 0 ? qa.bond / qa.ap : 0;
        const eb = qb.ap > 0 ? qb.bond / qb.ap : 0;
        return eb - ea || qb.bond - qa.bond;
      }
      return qb.bond - qa.bond;
    });

    return groups;
  }, [combined, cat, showSpecialQuests, search, sortBy]);

  if (!isOpen) return null;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4 anim-backdrop"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl rounded-2xl chaldea-panel shadow-2xl overflow-hidden flex flex-col h-[min(700px,84vh)] anim-modal-pop"
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b chaldea-divider flex items-center justify-between">
          <div
            className="flex items-center gap-2 text-[14px] font-semibold"
            style={{ color: "var(--accent-gold)" }}
          >
            <MapPin className="w-4 h-4" />
            选择游戏关卡基础羁绊（当前：{currentBond.toLocaleString()}）
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-[var(--bg-subtle)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Filter bar */}
        <div
          className="px-4 py-2.5 border-b chaldea-divider flex flex-wrap items-center justify-between gap-2"
          style={{ background: "var(--bg-control)" }}
        >
          <div className="flex flex-wrap items-center gap-1 text-xs">
            {(
              [
                ["all", "全部"],
                ["grand", "冠位戴冠战"],
                ["bleached", "白纸化/奏章"],
                ["daily", "日常周回"],
                ["free", "常驻自由本"],
                ["event", "活动参考档"],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                onClick={() => setCat(k)}
                className="px-2.5 py-1 rounded-lg transition-colors duration-150 font-medium"
                style={
                  cat === k
                    ? {
                        background: "var(--accent-gold-bg)",
                        color: "var(--accent-gold)",
                        border: "1px solid var(--accent-gold-border)",
                      }
                    : {
                        color: "var(--text-secondary)",
                        border: "1px solid transparent",
                      }
                }
              >
                {lbl}
              </button>
            ))}

            <button
              onClick={() => setShowSpecialQuests(!showSpecialQuests)}
              title="默认仅显示当前常驻可重复周回的关卡；开启后包含已结束的终章追忆战及奥尔加玛丽/冠位认定战等一次性高难关卡"
              className="ml-1 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border transition-colors duration-150 font-medium cursor-pointer"
              style={
                showSpecialQuests
                  ? {
                      background: "var(--status-warn-bg)",
                      borderColor: "var(--status-warn)",
                      color: "var(--status-warn)",
                    }
                  : {
                      background: "var(--bg-panel-solid)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }
              }
            >
              <Eye className="w-3.5 h-3.5" />
              {showSpecialQuests
                ? `含一次性/已结束 (${oneTimeCount + endedGroupCount})`
                : endedGroupCount > 0
                ? `仅当前可刷 (隐藏 ${oneTimeCount} 一次性 · ${endedGroupCount} 已结束)`
                : `仅可重复本 (隐藏 ${oneTimeCount} 个一次性)`}
            </button>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative w-44">
              <Search
                className="w-3.5 h-3.5 absolute left-2.5 top-2"
                style={{ color: "var(--text-muted)" }}
              />
              <input
                type="text"
                autoFocus
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜关卡/章节/地点..."
                className="w-full rounded-lg chaldea-input pl-8 pr-2.5 py-1 text-xs"
              />
            </div>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as "bond" | "eff")}
              className="rounded-lg chaldea-input px-2 py-1 text-xs"
            >
              <option value="bond">基础羁绊 ↓</option>
              <option value="eff">单 AP 效率 ↓</option>
            </select>
          </div>
        </div>

        {/* Hint bar */}
        <div
          className="px-4 py-1.5 border-b chaldea-divider text-[11px] flex items-center justify-between"
          style={{ color: "var(--text-muted)" }}
        >
          <span className="inline-flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5" style={{ color: "var(--accent-cyan)" }} />
            同关卡多难度已自动折叠（默认最高档），点击卡片底部档位胶囊可切换低难度
          </span>
          <span>共 {grouped.length} 组关卡</span>
        </div>

        {/* Grouped Quest Cards */}
        <div className="p-3 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-2.5 flex-1 content-start">
          {grouped.slice(0, displayLimit).map((group) => {
            const activeIdx = Math.min(
              selectedTierIdx[group.groupKey] ?? 0,
              group.tiers.length - 1
            );
            const activeTier = group.tiers[activeIdx];
            const q = activeTier.quest;
            const eff = q.ap > 0 ? (q.bond / q.ap).toFixed(1) : "-";
            const cleared = q.id > 0 && clearedQuestIds.has(q.id);
            const hasMultiTiers = group.tiers.length > 1;

            return (
              <div
                key={group.groupKey}
                onClick={() => {
                  onSelect(
                    q.bond,
                    `${q.spotName || q.warName} · ${q.name}`,
                    q.id > 0 ? q.id : null,
                    q.category
                  );
                  onClose();
                }}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelect(
                      q.bond,
                      `${q.spotName || q.warName} · ${q.name}`,
                      q.id > 0 ? q.id : null,
                      q.category
                    );
                    onClose();
                  }
                }}
                className="text-left rounded-xl chaldea-card p-2.5 flex flex-col gap-2 cursor-pointer transition-colors duration-150"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-1.5">
                      <span
                        className="text-xs font-semibold truncate"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {hasMultiTiers ? group.baseName : q.name}
                      </span>
                      {group.isEnded && (
                        <span
                          className="px-1.5 py-0.2 rounded text-[9px] font-medium shrink-0 border"
                          style={{
                            background: "var(--bg-control)",
                            borderColor: "var(--border-subtle)",
                            color: "var(--text-muted)",
                          }}
                        >
                          已结束
                        </span>
                      )}
                      {!group.isRepeatable && !group.isEnded && (
                        <span
                          className="px-1.5 py-0.2 rounded text-[9px] font-medium shrink-0"
                          style={{
                            background: "var(--status-warn-bg)",
                            color: "var(--status-warn)",
                          }}
                        >
                          一次性
                        </span>
                      )}
                      {cleared && (
                        <span title="抓包记录已通关">
                          <CheckCircle2
                            className="w-3.5 h-3.5 shrink-0"
                            style={{ color: "var(--status-safe)" }}
                          />
                        </span>
                      )}
                    </div>
                    <div
                      className="text-[11px] truncate"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {q.warName}
                      {q.spotName && q.spotName !== q.warName
                        ? ` · ${q.spotName}`
                        : ""}
                    </div>
                    <div
                      className="flex items-center gap-2 text-[10px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      <span>AP {q.ap}</span>
                      <span>效率 {eff}/AP</span>
                      {q.recommendLv && <span>推荐 {q.recommendLv}</span>}
                      {q.classes.length > 0 && (
                        <span className="inline-flex items-center gap-0.5">
                          {q.classes.slice(0, 4).map((c, idx) => {
                            const label = getClassFullLabel(c);
                            return (
                              <FgoClassIcon
                                key={idx}
                                classNameName={c}
                                size="w-3.5 h-3.5"
                                alt={label}
                                title={label}
                              />
                            );
                          })}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div
                      className="text-sm font-bold flex items-center justify-end gap-0.5 tabular-nums"
                      style={{ color: "var(--accent-gold)" }}
                    >
                      <Flame className="w-3.5 h-3.5" />
                      {q.bond.toLocaleString()}
                    </div>
                    <div
                      className="text-[10px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      基础羁绊
                    </div>
                  </div>
                </div>

                {/* Inline Tier Switcher Pills (collapsed multi-tier quests) */}
                {hasMultiTiers && (
                  <div
                    className="flex flex-wrap items-center gap-1 pt-1.5 border-t chaldea-divider"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span
                      className="text-[10px] mr-0.5"
                      style={{ color: "var(--text-muted)" }}
                    >
                      档位:
                    </span>
                    {group.tiers.map((t, idx) => {
                      const isActive = idx === activeIdx;
                      return (
                        <button
                          key={t.quest.id}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedTierIdx((prev) => ({
                              ...prev,
                              [group.groupKey]: idx,
                            }));
                          }}
                          title={`${t.quest.name} · 基础羁绊 ${t.quest.bond.toLocaleString()} · AP ${t.quest.ap}`}
                          className="px-1.5 py-0.5 rounded-md text-[10px] border transition-colors duration-150 tabular-nums"
                          style={
                            isActive
                              ? {
                                  background: "var(--accent-gold-bg)",
                                  borderColor: "var(--accent-gold-border)",
                                  color: "var(--accent-gold)",
                                  fontWeight: 600,
                                }
                              : {
                                  background: "var(--bg-control)",
                                  borderColor: "var(--border-subtle)",
                                  color: "var(--text-secondary)",
                                }
                          }
                        >
                          {t.tierLabel}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
          <LoadMoreBar
            shown={Math.min(displayLimit, grouped.length)}
            total={grouped.length}
            step={120}
            onShowMore={setDisplayLimit}
            unit="组关卡"
          />
        </div>
      </div>
    </div>
  );
};
