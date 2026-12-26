import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  CheckCircle2,
  Crosshair,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import {
  EnrichedServant,
  MasterEquip,
  NpCardType,
  NpTargetType,
} from "../types";
import {
  CLASS_CN_MAP,
  NP_CARD_LABELS,
  NP_TARGET_LABELS,
  getClassDisplayLabel,
  getClassFilterKey,
  matchesNpFilters,
} from "../utils/bondCalc";
import { FgoClassIcon } from "./FgoIcons";
import { npCardStyle, npTargetShort } from "./ServantCard";
import { ServantDetailPanel } from "./ServantDetailPanel";
import { matchesServantSearch } from "../utils/fgoAliases";
import { resolveFgoImageUrl } from "../utils/imageUrl";

export interface CodexInitialFilter {
  selectedSvtId?: number | null;
  nonce?: number;
}

interface ServantCodexPageProps {
  servants: EnrichedServant[];
  hasAccount: boolean;
  masterRevision?: string;
  traitBondCes: MasterEquip[];
  ownedCeIds: Set<number>;
  formatTraitLabel: (t: string) => string;
  teamSvtIds: Set<number>;
  onAddToTeam: (svtId: number) => void;
  onFilterByTrait: (traitKey: string) => void;
  onFilterBySpecialTarget: (targetKey: string) => void;
  initialFilter?: CodexInitialFilter | null;
  teamDrawerSlot?: React.ReactNode;
  savedScrollTop?: number;
  onSaveScrollTop?: (scrollTop: number) => void;
}

export const ServantCodexPage: React.FC<ServantCodexPageProps> = ({
  servants,
  hasAccount,
  masterRevision = "",
  traitBondCes,
  ownedCeIds,
  formatTraitLabel,
  teamSvtIds,
  onAddToTeam,
  onFilterByTrait,
  onFilterBySpecialTarget,
  initialFilter,
  teamDrawerSlot,
  savedScrollTop = 0,
  onSaveScrollTop,
}) => {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [searchText, setSearchText] = useState("");
  const [ownFilter, setOwnFilter] = useState<"all" | "owned" | "unowned">("all");
  const [selectedClasses, setSelectedClasses] = useState<string[]>([]);
  const [selectedRarities, setSelectedRarities] = useState<number[]>([]);
  const [selectedNpCards, setSelectedNpCards] = useState<NpCardType[]>([]);
  const [selectedNpTypes, setSelectedNpTypes] = useState<NpTargetType[]>([]);
  const [onlySpecialAtk, setOnlySpecialAtk] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [selectedSvtId, setSelectedSvtId] = useState<number | null>(
    servants[0]?.master.id ?? null
  );

  const listRef = useRef<HTMLDivElement | null>(null);
  const lastAppliedNonceRef = useRef<number | undefined>(undefined);

  // Restore scroll position when mounting / returning to Codex
  useEffect(() => {
    if (listRef.current && savedScrollTop > 0) {
      requestAnimationFrame(() => {
        if (listRef.current) listRef.current.scrollTop = savedScrollTop;
      });
    }
  }, []);

  // Jump to specific servant when opened via "在图鉴页打开" (never locks the full codex list)
  useEffect(() => {
    if (!initialFilter) return;
    if (
      initialFilter.nonce !== undefined &&
      initialFilter.nonce === lastAppliedNonceRef.current
    ) {
      return;
    }
    lastAppliedNonceRef.current = initialFilter.nonce;
    if (initialFilter.selectedSvtId) {
      setSelectedSvtId(initialFilter.selectedSvtId);
    }
  }, [initialFilter]);

  const filteredList = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return servants.filter((s) => {
      if (hasAccount) {
        if (ownFilter === "owned" && !s.owned) return false;
        if (ownFilter === "unowned" && s.owned) return false;
      }
      if (q && !matchesServantSearch(s.master, q)) return false;
      if (
        selectedClasses.length > 0 &&
        !selectedClasses.includes(getClassFilterKey(s.master.className))
      ) {
        return false;
      }
      if (
        selectedRarities.length > 0 &&
        !selectedRarities.includes(s.master.rarity)
      ) {
        return false;
      }
      if (
        !matchesNpFilters(s.master, {
          selectedCards: selectedNpCards,
          selectedTypes: selectedNpTypes,
          specialAtkMode: onlySpecialAtk ? "has" : "all",
        })
      ) {
        return false;
      }
      return true;
    });
  }, [
    servants,
    hasAccount,
    ownFilter,
    searchText,
    selectedClasses,
    selectedRarities,
    selectedNpCards,
    selectedNpTypes,
    onlySpecialAtk,
  ]);

  const activeServant = useMemo(() => {
    if (selectedSvtId) {
      const found = servants.find((s) => s.master.id === selectedSvtId);
      if (found) return found;
    }
    return filteredList[0] ?? servants[0] ?? null;
  }, [selectedSvtId, servants, filteredList]);

  const toggleItem = <T,>(arr: T[], item: T, setter: (v: T[]) => void) => {
    setter(arr.includes(item) ? arr.filter((x) => x !== item) : [...arr, item]);
  };

  const activeFilterCount =
    selectedClasses.length +
    selectedRarities.length +
    selectedNpCards.length +
    selectedNpTypes.length +
    (onlySpecialAtk ? 1 : 0);

  return (
    <div className="h-[calc(100vh-54px)] flex overflow-hidden anim-page-enter">
      {/* Left Collapsible Master List Column */}
      {sidebarOpen && (
        <aside
          className="w-[320px] shrink-0 h-full border-r chaldea-divider flex flex-col overflow-hidden"
          style={{ background: "var(--bg-panel)" }}
        >
          <div className="p-3 border-b chaldea-divider space-y-2 shrink-0">
            <div className="flex items-center justify-between gap-1.5">
              <div
                className="flex items-center gap-1.5 text-xs font-bold"
                style={{ color: "var(--accent-gold)" }}
              >
                <BookOpen className="w-4 h-4" />
                从者图鉴 ({filteredList.length}/{servants.length})
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setShowFilters(!showFilters)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[11px] cursor-pointer"
                  style={
                    showFilters || activeFilterCount > 0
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
                  <SlidersHorizontal className="w-3 h-3" />
                  筛选{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
                </button>
                <button
                  type="button"
                  onClick={() => setSidebarOpen(false)}
                  title="收起从者列表栏，全宽查看图鉴详情"
                  className="p-1 rounded-md border hover:bg-[var(--bg-subtle)] cursor-pointer"
                  style={{
                    background: "var(--bg-control)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <PanelLeftClose className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

          <div className="relative">
            <Search
              className="w-3.5 h-3.5 absolute left-2.5 top-2"
              style={{ color: "var(--text-muted)" }}
            />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="搜真名 / 黑话(C呆、狂呆、杀狐) / 编号..."
              className="w-full rounded-lg chaldea-input pl-8 pr-7 py-1.5 text-xs"
            />
            {searchText && (
              <button
                type="button"
                onClick={() => setSearchText("")}
                className="absolute right-2 top-2 cursor-pointer"
                style={{ color: "var(--text-muted)" }}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {hasAccount && (
            <div
              className="grid grid-cols-3 rounded-lg border chaldea-divider overflow-hidden text-[11px]"
              style={{ background: "var(--bg-control)" }}
            >
              {(
                [
                  ["all", "全部"],
                  ["owned", "已持有"],
                  ["unowned", "未持有"],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setOwnFilter(k)}
                  className="py-1 font-medium cursor-pointer"
                  style={
                    ownFilter === k
                      ? {
                          background: "var(--accent-gold-bg)",
                          color: "var(--accent-gold)",
                        }
                      : { color: "var(--text-secondary)" }
                  }
                >
                  {lbl}
                </button>
              ))}
            </div>
          )}

          {showFilters && (
            <div className="pt-2 border-t chaldea-divider space-y-2 text-[11px]">
              {/* NP Card + Target */}
              <div className="flex flex-wrap gap-1">
                {(["buster", "arts", "quick"] as NpCardType[]).map((c) => {
                  const active = selectedNpCards.includes(c);
                  const st = npCardStyle(c);
                  return (
                    <button
                      key={c}
                      type="button"
                      onClick={() =>
                        toggleItem(selectedNpCards, c, setSelectedNpCards)
                      }
                      className="px-2 py-0.5 rounded border font-medium cursor-pointer"
                      style={
                        active
                          ? {
                              background: st.bg,
                              borderColor: st.border,
                              color: st.text,
                            }
                          : {
                              background: "var(--bg-control)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--text-secondary)",
                            }
                      }
                    >
                      {NP_CARD_LABELS[c]}
                    </button>
                  );
                })}
                {(["single", "aoe", "support"] as NpTargetType[]).map((t) => {
                  const active = selectedNpTypes.includes(t);
                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() =>
                        toggleItem(selectedNpTypes, t, setSelectedNpTypes)
                      }
                      className="px-2 py-0.5 rounded border font-medium cursor-pointer"
                      style={
                        active
                          ? {
                              background: "var(--accent-gold-bg)",
                              borderColor: "var(--accent-gold-border)",
                              color: "var(--accent-gold)",
                            }
                          : {
                              background: "var(--bg-control)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--text-secondary)",
                            }
                      }
                    >
                      {NP_TARGET_LABELS[t]}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setOnlySpecialAtk(!onlySpecialAtk)}
                  className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded border font-medium cursor-pointer"
                  style={
                    onlySpecialAtk
                      ? {
                          background: "var(--status-np-bg)",
                          borderColor: "var(--status-np)",
                          color: "var(--status-np)",
                        }
                      : {
                          background: "var(--bg-control)",
                          borderColor: "var(--border-subtle)",
                          color: "var(--text-secondary)",
                        }
                  }
                >
                  <Crosshair className="w-3 h-3" />
                  宝具特攻
                </button>
              </div>

              {/* Rarity */}
              <div className="flex items-center gap-1">
                {[5, 4, 3, 2, 1].map((r) => {
                  const active = selectedRarities.includes(r);
                  return (
                    <button
                      key={r}
                      type="button"
                      onClick={() =>
                        toggleItem(selectedRarities, r, setSelectedRarities)
                      }
                      className="flex-1 py-0.5 rounded border cursor-pointer"
                      style={
                        active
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
                      ★{r}
                    </button>
                  );
                })}
              </div>

              {/* Classes */}
              <div className="grid grid-cols-5 gap-1">
                {[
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
                ].map((cls) => {
                  const active = selectedClasses.includes(cls);
                  return (
                    <button
                      key={cls}
                      type="button"
                      onClick={() =>
                        toggleItem(selectedClasses, cls, setSelectedClasses)
                      }
                      className="flex items-center justify-center gap-0.5 py-0.5 rounded border cursor-pointer"
                      style={
                        active
                          ? {
                              background: "var(--accent-gold-bg)",
                              borderColor: "var(--accent-gold-border)",
                              color: "var(--accent-gold)",
                            }
                          : {
                              background: "var(--bg-control)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--text-secondary)",
                            }
                      }
                    >
                      <FgoClassIcon
                        classNameName={cls}
                        size="w-3.5 h-3.5"
                        alt={CLASS_CN_MAP[cls]}
                      />
                      <span>{cls === "beast" ? "兽" : CLASS_CN_MAP[cls]}</span>
                    </button>
                  );
                })}
              </div>

              {activeFilterCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedClasses([]);
                    setSelectedRarities([]);
                    setSelectedNpCards([]);
                    setSelectedNpTypes([]);
                    setOnlySpecialAtk(false);
                  }}
                  className="text-[11px] hover:underline cursor-pointer"
                  style={{ color: "var(--accent-cyan)" }}
                >
                  清空图鉴筛选
                </button>
              )}
            </div>
          )}
        </div>

        {/* Scrollable Servant List */}
        <div
          ref={listRef}
          onScroll={(e) => onSaveScrollTop?.(e.currentTarget.scrollTop)}
          className="flex-1 overflow-y-auto p-2 space-y-1"
        >
          {filteredList.length === 0 ? (
            <div
              className="py-12 text-center text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              没有匹配的从者
            </div>
          ) : (
            filteredList.map((s) => {
              const isSel = activeServant?.master.id === s.master.id;
              const inTeam = teamSvtIds.has(s.master.id);
              const npForms = s.master.npForms ?? [];
              const npLv = s.bestOwned?.npLv ?? 0;
              return (
                <div
                  key={s.master.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedSvtId(s.master.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelectedSvtId(s.master.id);
                    }
                  }}
                  className="perf-card flex items-center gap-2 p-1.5 rounded-xl border cursor-pointer transition-colors"
                  style={
                    isSel
                      ? {
                          background: "var(--accent-gold-bg)",
                          borderColor: "var(--accent-gold-border)",
                        }
                      : {
                          background: "var(--bg-card)",
                          borderColor: "var(--border-subtle)",
                          opacity: hasAccount && !s.owned ? 0.65 : 1,
                        }
                  }
                >
                  <img
                    src={resolveFgoImageUrl(s.master.face)}
                    alt={s.master.name}
                    loading="lazy"
                    className="w-10 h-10 rounded-lg border object-cover shrink-0"
                    style={{
                      borderColor: isSel
                        ? "var(--accent-gold-border)"
                        : "var(--border-subtle)",
                    }}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1">
                      <FgoClassIcon
                        classNameName={s.master.className}
                        size="w-3.5 h-3.5"
                        alt={getClassDisplayLabel(s.master.className)}
                      />
                      <span
                        className="text-xs font-semibold truncate"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {s.master.name}
                      </span>
                      <span
                        className="text-[10px] shrink-0"
                        style={{ color: "var(--text-muted)" }}
                      >
                        ★{s.master.rarity}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 mt-0.5 flex-wrap">
                      {npForms.slice(0, 2).map((f) => {
                        const st = npCardStyle(f.card);
                        return (
                          <span
                            key={f.id}
                            style={{
                              background: st.bg,
                              color: st.text,
                              borderColor: st.border,
                            }}
                            className="px-1 py-0 rounded border text-[9px] font-semibold leading-tight"
                          >
                            {st.short}·{npTargetShort(f.targetType)}
                          </span>
                        );
                      })}
                      {npLv > 0 && (
                        <span
                          className="text-[10px] font-bold"
                          style={{ color: "var(--accent-gold)" }}
                        >
                          宝{npLv}
                        </span>
                      )}
                      {hasAccount && s.owned && (
                        <span
                          className="text-[10px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          绊{s.bondRank}/{s.bondCap}
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onAddToTeam(s.master.id);
                    }}
                    title={inTeam ? "移出配队" : "加入配队"}
                    className="p-1 rounded-lg border shrink-0 cursor-pointer"
                    style={
                      inTeam
                        ? {
                            background: "var(--accent-gold-bg)",
                            borderColor: "var(--accent-gold-border)",
                            color: "var(--accent-gold)",
                          }
                        : {
                            background: "var(--bg-control)",
                            borderColor: "var(--border-subtle)",
                            color: "var(--text-secondary)",
                          }
                    }
                  >
                    {inTeam ? (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    ) : (
                      <Plus className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              );
            })
          )}
        </div>
      </aside>
      )}

      {/* Right Full Detail Pane (TeamDrawer pinned on top, matching Servant Bond & CE Codex pages) */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {teamDrawerSlot}
        <div className="flex-1 min-h-0 overflow-hidden">
          {activeServant ? (
            <ServantDetailPanel
              key={`${masterRevision}:${activeServant.master.id}`}
              servant={activeServant}
              hasAccount={hasAccount}
              masterRevision={masterRevision}
              traitBondCes={traitBondCes}
              ownedCeIds={ownedCeIds}
              formatTraitLabel={formatTraitLabel}
              inTeam={teamSvtIds.has(activeServant.master.id)}
              onAddToTeam={onAddToTeam}
              onFilterByTrait={onFilterByTrait}
              onFilterBySpecialTarget={onFilterBySpecialTarget}
              mode="embedded"
              leftAction={
                !sidebarOpen ? (
                  <button
                    type="button"
                    onClick={() => setSidebarOpen(true)}
                    title="展开从者图鉴列表"
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-xs font-medium cursor-pointer shrink-0"
                    style={{
                      background: "var(--accent-gold-bg)",
                      borderColor: "var(--accent-gold-border)",
                      color: "var(--accent-gold)",
                    }}
                  >
                    <PanelLeftOpen className="w-3.5 h-3.5" />
                    列表
                  </button>
                ) : undefined
              }
            />
          ) : (
            <div
              className="h-full flex items-center justify-center text-sm"
              style={{ color: "var(--text-muted)" }}
            >
              请选择一位从者查看详细图鉴
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
