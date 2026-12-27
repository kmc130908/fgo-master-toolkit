import React, { useMemo, useState } from "react";
import {
  Award,
  ChevronDown,
  ChevronRight,
  Crosshair,
  Filter,
  Lock,
  PanelLeftClose,
  RotateCcw,
  Search,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Swords,
  Tags,
  Unlock,
  X,
  Zap,
} from "lucide-react";
import {
  BuffSource,
  BuffTarget,
  MasterEquip,
  NpCardType,
  NpTargetType,
} from "../types";
import {
  BUFF_CATEGORY_LABELS,
  BUFF_SOURCE_LABELS,
  BUFF_TARGET_LABELS,
  CLASS_CN_MAP,
  NP_CARD_LABELS,
  NP_TARGET_LABELS,
} from "../utils/bondCalc";
import { BuffCategoryIcon, FgoClassIcon } from "./FgoIcons";
import { FilterStepper } from "./FilterStepper";
import { npCardStyle } from "./ServantCard";
import { resolveFgoImageUrl } from "../utils/imageUrl";

export interface SpecialTargetOption {
  key: string;
  label: string;
  count: number;
}

export interface TraitOption {
  key: string;
  label: string;
  count: number;
}

interface AccordionSectionProps {
  title: string;
  icon?: React.ReactNode;
  accentColor?: string;
  badgeCount?: number;
  open: boolean;
  onToggle: () => void;
  rightSlot?: React.ReactNode;
  children: React.ReactNode;
}

const AccordionSection: React.FC<AccordionSectionProps> = ({
  title,
  icon,
  accentColor = "var(--text-primary)",
  badgeCount = 0,
  open,
  onToggle,
  rightSlot,
  children,
}) => (
  <div className="border-b chaldea-divider">
    <div
      role="button"
      tabIndex={0}
      onClick={onToggle}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onToggle();
        }
      }}
      className="w-full px-3 py-2 flex items-center justify-between gap-1.5 cursor-pointer select-none hover:bg-[var(--bg-subtle)] transition-colors"
    >
      <div className="flex items-center gap-1.5 min-w-0">
        {open ? (
          <ChevronDown
            className="w-3.5 h-3.5 shrink-0"
            style={{ color: "var(--text-muted)" }}
          />
        ) : (
          <ChevronRight
            className="w-3.5 h-3.5 shrink-0"
            style={{ color: "var(--text-muted)" }}
          />
        )}
        {icon}
        <span
          className="text-[0.8125rem] font-semibold truncate"
          style={{ color: accentColor }}
        >
          {title}
        </span>
        {badgeCount > 0 && (
          <span
            className="px-1.5 py-0 rounded-full text-[0.6875rem] font-bold leading-tight tabular-nums"
            style={{
              background: "var(--accent-gold-bg)",
              color: "var(--accent-gold)",
              border: "1px solid var(--accent-gold-border)",
            }}
          >
            {badgeCount}
          </span>
        )}
      </div>
      {rightSlot && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="shrink-0 flex items-center gap-1"
        >
          {rightSlot}
        </div>
      )}
    </div>
    {open && <div className="px-3 pb-3 pt-1 space-y-2">{children}</div>}
  </div>
);

export interface ServantFilterSidebarProps {
  hasAccount: boolean;
  masterLoading: boolean;
  onCollapse: () => void;
  onResetAll: () => void;
  totalActiveFilters: number;

  // Search
  searchText: string;
  setSearchText: (v: string) => void;

  // Bond & Anti-overflow
  bondStats: { active: number; capped: number; max15: number };
  showActive: boolean;
  setShowActive: (v: boolean) => void;
  showCapped: boolean;
  setShowCapped: (v: boolean) => void;
  showMax15: boolean;
  setShowMax15: (v: boolean) => void;
  onlyOwned: boolean;
  setOnlyOwned: (v: boolean) => void;
  includeStorage: boolean;
  setIncludeStorage: (v: boolean) => void;
  perRunBond: number;
  setPerRunBond: (v: number) => void;
  plannedRuns: number;
  setPlannedRuns: (v: number) => void;
  quickMode: "all" | "safe" | "overflow" | "harvest";
  onChangeQuickMode: (m: "all" | "safe" | "overflow" | "harvest") => void;

  // 20% Trait Bond CEs
  traitBondCes: MasterEquip[];
  lockedCeIds: number[];
  optionalCeIds: number[];
  optionalCeMin: number;
  setOptionalCeMin: (v: number) => void;
  toggleCeOptional: (id: number) => void;
  toggleCeLocked: (id: number) => void;
  clearCeFilter: () => void;
  formatTraitLabel: (t: string) => string;

  // Class & Rarity
  selectedClasses: string[];
  setSelectedClasses: (v: string[]) => void;
  selectedRarities: number[];
  setSelectedRarities: (v: number[]) => void;

  // NP Filters (Card, Type, Level, Self Charge)
  selectedNpCards: NpCardType[];
  setSelectedNpCards: (v: NpCardType[]) => void;
  selectedNpTypes: NpTargetType[];
  setSelectedNpTypes: (v: NpTargetType[]) => void;
  selectedNpLevels: number[];
  setSelectedNpLevels: (v: number[]) => void;
  minSelfCharge: number;
  setMinSelfCharge: (v: number) => void;
  chargeIncludeAppend2: boolean;
  setChargeIncludeAppend2: (v: boolean) => void;
  chargeIncludeConditional: boolean;
  setChargeIncludeConditional: (v: boolean) => void;

  // Special Attack Filter (Default Closed!)
  openSpecialSection: boolean;
  setOpenSpecialSection: (v: boolean) => void;
  specialAtkMode: "all" | "has" | "none";
  setSpecialAtkMode: (v: "all" | "has" | "none") => void;
  includeSkillSpecial: boolean;
  setIncludeSkillSpecial: (v: boolean) => void;
  specialTargetMode: "AND" | "OR";
  setSpecialTargetMode: (v: "AND" | "OR") => void;
  selectedSpecialKeys: string[];
  setSelectedSpecialKeys: (v: string[]) => void;
  allSpecialTargetOptions: SpecialTargetOption[];

  // Buff Filter (Default Closed!)
  showBuffFilter: boolean;
  setShowBuffFilter: (v: boolean) => void;
  lockedBuffCats: string[];
  optionalBuffCats: string[];
  optionalBuffMin: number;
  setOptionalBuffMin: (v: number) => void;
  toggleBuffOptional: (cat: string) => void;
  toggleBuffLocked: (cat: string) => void;
  clearBuffFilter: () => void;
  allowedSources: BuffSource[];
  setAllowedSources: (v: BuffSource[]) => void;
  allowedTargets: BuffTarget[];
  setAllowedTargets: (v: BuffTarget[]) => void;
  includeConditionalBuffs: boolean;
  setIncludeConditionalBuffs: (v: boolean) => void;
  excludeExternalFieldBuffs: boolean;
  setExcludeExternalFieldBuffs: (v: boolean) => void;

  // Custom Traits (Default Closed!)
  openTraitSection: boolean;
  setOpenTraitSection: (v: boolean) => void;
  traitMode: "AND" | "OR";
  setTraitMode: (v: "AND" | "OR") => void;
  includeTraits: string[];
  setIncludeTraits: (v: string[]) => void;
  excludeTraits: string[];
  setExcludeTraits: (v: string[]) => void;
  allTraitOptions: TraitOption[];
}

export const ServantFilterSidebar: React.FC<ServantFilterSidebarProps> = (
  props
) => {
  const [openBond, setOpenBond] = useState(true);
  const [openCe, setOpenCe] = useState(true);
  const [openClass, setOpenClass] = useState(true);
  const [openNp, setOpenNp] = useState(true);
  const [specialQuery, setSpecialQuery] = useState("");
  const [traitQuery, setTraitQuery] = useState("");

  const toggleItem = <T,>(arr: T[], item: T, setter: (v: T[]) => void) => {
    setter(arr.includes(item) ? arr.filter((x) => x !== item) : [...arr, item]);
  };

  const filteredSpecialOptions = useMemo(() => {
    const q = specialQuery.trim().toLowerCase();
    if (!q) return props.allSpecialTargetOptions.slice(0, 16);
    return props.allSpecialTargetOptions
      .filter(
        (o) =>
          o.label.toLowerCase().includes(q) || o.key.toLowerCase().includes(q)
      )
      .slice(0, 24);
  }, [props.allSpecialTargetOptions, specialQuery]);

  const filteredTraitOptions = useMemo(() => {
    const q = traitQuery.trim().toLowerCase();
    if (!q) return props.allTraitOptions.slice(0, 30);
    return props.allTraitOptions
      .filter(
        (t) =>
          t.label.toLowerCase().includes(q) || t.key.toLowerCase().includes(q)
      )
      .slice(0, 30);
  }, [props.allTraitOptions, traitQuery]);

  const totalSelectedCeCount =
    props.lockedCeIds.length + props.optionalCeIds.length;
  const totalSelectedBuffCount =
    props.lockedBuffCats.length + props.optionalBuffCats.length;
  const npBadgeCount =
    props.selectedNpCards.length +
    props.selectedNpTypes.length +
    props.selectedNpLevels.length +
    (props.minSelfCharge > 0 ? 1 : 0);
  const specialBadgeCount =
    (props.specialAtkMode !== "all" ? 1 : 0) + props.selectedSpecialKeys.length;
  const traitBadgeCount =
    props.includeTraits.length + props.excludeTraits.length;

  return (
    <aside
      className="w-[21.25rem] max-w-[38vw] shrink-0 h-full border-r chaldea-divider flex flex-col overflow-hidden"
      style={{ background: "var(--bg-panel)" }}
    >
      {/* Top Sticky Search + Collapse Header */}
      <div
        className="p-2.5 border-b chaldea-divider space-y-2 shrink-0"
        style={{ background: "var(--bg-header)" }}
      >
        <div className="flex items-center justify-between gap-1.5">
          <div
            className="flex items-center gap-1.5 text-[0.8125rem] font-bold"
            style={{ color: "var(--accent-gold)" }}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            筛选条件
            {props.totalActiveFilters > 0 && (
              <span
                className="px-1.5 py-0 rounded-full text-[0.6875rem]"
                style={{
                  background: "var(--accent-gold-bg)",
                  color: "var(--accent-gold)",
                }}
              >
                {props.totalActiveFilters}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1">
            {props.totalActiveFilters > 0 && (
              <button
                type="button"
                onClick={props.onResetAll}
                title="清空全部筛选条件"
                className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md border text-xs cursor-pointer hover:bg-[var(--bg-subtle)]"
                style={{
                  background: "var(--bg-control)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-secondary)",
                }}
              >
                <RotateCcw className="w-3 h-3" />
                重置
              </button>
            )}
            <button
              type="button"
              onClick={props.onCollapse}
              title="收起左侧筛选栏，释放更宽结果区"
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
            value={props.searchText}
            onChange={(e) => props.setSearchText(e.target.value)}
            placeholder="搜真名 / 黑话(C呆、杀狐、妖兰) / 编号"
            className="w-full rounded-lg chaldea-input pl-8 pr-7 py-1.5 text-xs"
          />
          {props.searchText && (
            <button
              type="button"
              onClick={() => props.setSearchText("")}
              className="absolute right-2 top-2 cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Independent Scrollable Accordion Body */}
      <div className="flex-1 overflow-y-auto">
        {/* 1. Bond Status & Anti-Overflow */}
        <AccordionSection
          title="羁绊状态 & 防溢出"
          icon={
            <Sparkles
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--accent-cyan)" }}
            />
          }
          accentColor="var(--accent-cyan)"
          badgeCount={props.quickMode !== "all" ? 1 : 0}
          open={openBond}
          onToggle={() => setOpenBond(!openBond)}
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
            <label
              className="inline-flex items-center gap-1 cursor-pointer font-medium"
              style={{ color: "var(--accent-cyan)" }}
            >
              <input
                type="checkbox"
                checked={props.showActive}
                onChange={(e) => props.setShowActive(e.target.checked)}
              />
              未满 ({props.bondStats.active})
            </label>
            <label
              className="inline-flex items-center gap-1 cursor-pointer font-medium"
              style={{ color: "var(--status-danger)" }}
            >
              <input
                type="checkbox"
                checked={props.showCapped}
                onChange={(e) => props.setShowCapped(e.target.checked)}
              />
              可梦火 ({props.bondStats.capped})
            </label>
            <label
              className="inline-flex items-center gap-1 cursor-pointer font-medium"
              style={{ color: "var(--accent-gold)" }}
            >
              <input
                type="checkbox"
                checked={props.showMax15}
                onChange={(e) => props.setShowMax15(e.target.checked)}
              />
              15绊 ({props.bondStats.max15})
            </label>
          </div>

          {props.hasAccount && (
            <div className="flex items-center gap-3 text-xs">
              <label
                className="inline-flex items-center gap-1 cursor-pointer"
                style={{ color: "var(--text-primary)" }}
              >
                <input
                  type="checkbox"
                  checked={props.onlyOwned}
                  onChange={(e) => props.setOnlyOwned(e.target.checked)}
                />
                只看持有
              </label>
              <label
                className="inline-flex items-center gap-1 cursor-pointer"
                style={{ color: "var(--text-secondary)" }}
              >
                <input
                  type="checkbox"
                  checked={props.includeStorage}
                  onChange={(e) => props.setIncludeStorage(e.target.checked)}
                />
                含保管室
              </label>
            </div>
          )}

          <div
            className="flex items-center gap-1 px-2 py-1 rounded-lg border chaldea-divider text-xs"
            style={{ background: "var(--bg-control)" }}
          >
            <span style={{ color: "var(--text-secondary)" }}>单次</span>
            <input
              type="number"
              min={0}
              step={100}
              value={props.perRunBond}
              onChange={(e) =>
                props.setPerRunBond(Math.max(0, Number(e.target.value) || 0))
              }
              className="w-16 rounded chaldea-input px-1.5 py-0.5 text-right font-semibold"
              style={{ color: "var(--accent-gold)" }}
            />
            <span style={{ color: "var(--text-muted)" }}>×</span>
            <input
              type="number"
              min={1}
              max={999}
              value={props.plannedRuns}
              onChange={(e) =>
                props.setPlannedRuns(Math.max(1, Number(e.target.value) || 1))
              }
              className="w-11 rounded chaldea-input px-1 py-0.5 text-right"
            />
            <span style={{ color: "var(--text-secondary)" }}>次</span>
          </div>

          <div
            className="grid grid-cols-4 rounded-lg border chaldea-divider overflow-hidden text-xs"
            style={{ background: "var(--bg-control)" }}
          >
            {(
              [
                ["all", "全部"],
                ["safe", "不溢出"],
                ["overflow", "将溢出"],
                ["harvest", "快收菜"],
              ] as const
            ).map(([m, label]) => (
              <button
                key={m}
                type="button"
                onClick={() => props.onChangeQuickMode(m)}
                className="py-1 cursor-pointer transition-colors"
                style={
                  props.quickMode === m
                    ? m === "overflow"
                      ? {
                          background: "var(--status-warn-bg)",
                          color: "var(--status-warn)",
                          fontWeight: 600,
                        }
                      : m === "harvest"
                      ? {
                          background: "var(--accent-gold-bg)",
                          color: "var(--accent-gold)",
                          fontWeight: 600,
                        }
                      : {
                          background: "var(--accent-cyan-bg)",
                          color: "var(--accent-cyan)",
                          fontWeight: 600,
                        }
                    : { color: "var(--text-secondary)" }
                }
              >
                {label}
              </button>
            ))}
          </div>
        </AccordionSection>

        {/* 2. 20% Trait Bond CEs (2-Column Compact Grid) */}
        <AccordionSection
          title="20% 特性羁绊礼装"
          icon={
            <Award
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--accent-gold)" }}
            />
          }
          accentColor="var(--accent-gold)"
          badgeCount={totalSelectedCeCount}
          open={openCe}
          onToggle={() => setOpenCe(!openCe)}
          rightSlot={
            totalSelectedCeCount > 0 ? (
              <button
                type="button"
                onClick={props.clearCeFilter}
                className="text-[0.6875rem] px-1.5 py-0.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
                style={{ color: "var(--text-secondary)" }}
              >
                清除
              </button>
            ) : null
          }
        >
          <div className="text-[0.6875rem]" style={{ color: "var(--text-muted)" }}>
            左键加入备选池 · 右键或点锁设为必选
          </div>

          {(props.lockedCeIds.length > 0 || props.optionalCeIds.length > 0) && (
            <div className="flex flex-wrap items-center gap-1.5">
              {props.lockedCeIds.length > 0 && (
                <span
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[0.6875rem] font-medium border"
                  style={{
                    background: "var(--accent-gold-bg)",
                    borderColor: "var(--accent-gold-border)",
                    color: "var(--accent-gold)",
                  }}
                >
                  <Lock className="w-3 h-3" />
                  必选 {props.lockedCeIds.length}
                </span>
              )}
              {props.optionalCeIds.length > 0 && (
                <FilterStepper
                  value={props.optionalCeMin}
                  total={props.optionalCeIds.length}
                  onChange={props.setOptionalCeMin}
                />
              )}
            </div>
          )}

          {props.traitBondCes.length === 0 ? (
            <div className="text-xs" style={{ color: "var(--text-muted)" }}>
              {props.masterLoading ? "正在加载礼装..." : "暂无数据"}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-1.5">
              {props.traitBondCes.map((ce) => {
                  const isLocked = props.lockedCeIds.includes(ce.id);
                  const isOpt = props.optionalCeIds.includes(ce.id);
                  const traitHint = ce.triggerTraitGroups
                    .map((g) => g.map(props.formatTraitLabel).join("且"))
                    .join(" / ");
                  return (
                    <div
                      key={ce.id}
                      onClick={() => props.toggleCeOptional(ce.id)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        props.toggleCeLocked(ce.id);
                      }}
                      role="button"
                      tabIndex={0}
                      title={`${ce.name}\n适用：${traitHint}\n左键备选｜右键/点锁必选`}
                      className="relative flex items-center gap-1.5 p-1 rounded-lg border text-left cursor-pointer select-none transition-colors"
                      style={
                        isLocked
                          ? {
                              background: "var(--accent-gold-bg)",
                              borderColor: "var(--accent-gold-border)",
                            }
                          : isOpt
                          ? {
                              background: "var(--accent-cyan-bg)",
                              borderColor: "var(--accent-cyan-border)",
                            }
                          : {
                              background: "var(--bg-control)",
                              borderColor: "var(--border-subtle)",
                            }
                      }
                    >
                      {ce.face && (
                        <img
                          src={resolveFgoImageUrl(ce.face)}
                          alt={ce.name}
                          className="w-8 h-8 rounded border object-cover shrink-0"
                          style={{ borderColor: "var(--rarity-5)" }}
                        />
                      )}
                      <div className="min-w-0 flex-1 pr-3.5">
                        <div
                          className="text-xs font-medium truncate leading-tight"
                          style={{
                            color: isLocked
                              ? "var(--accent-gold)"
                              : isOpt
                              ? "var(--accent-cyan)"
                              : "var(--text-primary)",
                          }}
                        >
                          {ce.name}
                        </div>
                        <div
                          className="text-[0.6875rem] truncate mt-0.5 leading-tight"
                          style={{ color: "var(--status-safe)" }}
                        >
                          {traitHint}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          props.toggleCeLocked(ce.id);
                        }}
                        title={isLocked ? "取消必选" : "锁定为必选"}
                        className="absolute top-0.5 right-0.5 p-0.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
                        style={{
                          color: isLocked
                            ? "var(--accent-gold)"
                            : "var(--text-muted)",
                          opacity: isLocked ? 1 : 0.55,
                        }}
                      >
                        {isLocked ? (
                          <Lock className="w-2.5 h-2.5" />
                        ) : (
                          <Unlock className="w-2.5 h-2.5" />
                        )}
                      </button>
                    </div>
                  );
                })}
            </div>
          )}
        </AccordionSection>

        {/* 3. Class & Rarity */}
        <AccordionSection
          title="职阶 & 星级"
          icon={
            <Shield
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--accent-gold)" }}
            />
          }
          badgeCount={
            props.selectedClasses.length + props.selectedRarities.length
          }
          open={openClass}
          onToggle={() => setOpenClass(!openClass)}
          rightSlot={
            props.selectedClasses.length + props.selectedRarities.length > 0 ? (
              <button
                type="button"
                onClick={() => {
                  props.setSelectedClasses([]);
                  props.setSelectedRarities([]);
                }}
                className="text-[0.6875rem] px-1.5 py-0.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
                style={{ color: "var(--text-secondary)" }}
              >
                清除
              </button>
            ) : null
          }
        >
          {/* Rarity Row */}
          <div
            className="grid grid-cols-5 rounded-lg border chaldea-divider overflow-hidden text-xs"
            style={{ background: "var(--bg-control)" }}
          >
            {[5, 4, 3, 2, 1].map((r) => {
              const active = props.selectedRarities.includes(r);
              return (
                <button
                  key={r}
                  type="button"
                  onClick={() =>
                    toggleItem(
                      props.selectedRarities,
                      r,
                      props.setSelectedRarities
                    )
                  }
                  className="py-1 border-r chaldea-divider last:border-r-0 cursor-pointer"
                  style={
                    active
                      ? {
                          background: "var(--accent-gold-bg)",
                          color: "var(--accent-gold)",
                          fontWeight: 600,
                        }
                      : { color: "var(--text-secondary)" }
                  }
                >
                  ★{r}
                </button>
              );
            })}
          </div>

          {/* 5x3 Compact Class Icon Grid */}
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
              const active = props.selectedClasses.includes(cls);
              return (
                <button
                  key={cls}
                  type="button"
                  onClick={() =>
                    toggleItem(
                      props.selectedClasses,
                      cls,
                      props.setSelectedClasses
                    )
                  }
                  title={
                    cls === "beast"
                      ? "兽 / 反兽（含奥尔加玛丽、德拉科、兽艾蕾等）"
                      : CLASS_CN_MAP[cls]
                  }
                  className="inline-flex items-center justify-center gap-0.5 py-1 rounded-lg text-xs border cursor-pointer transition-colors"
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
                  <FgoClassIcon
                    classNameName={cls}
                    size="w-4 h-4"
                    alt={CLASS_CN_MAP[cls]}
                  />
                  <span>{cls === "beast" ? "兽" : CLASS_CN_MAP[cls]}</span>
                </button>
              );
            })}
          </div>
        </AccordionSection>

        {/* 4. Support Buffs / Skill Filter (Moved ahead of NP & Special Attack as more frequently used!) */}
        <AccordionSection
          title="挂件技能 / 增伤效果"
          icon={
            <Filter
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--accent-cyan)" }}
            />
          }
          accentColor="var(--accent-cyan)"
          badgeCount={totalSelectedBuffCount}
          open={props.showBuffFilter}
          onToggle={() => props.setShowBuffFilter(!props.showBuffFilter)}
          rightSlot={
            totalSelectedBuffCount > 0 ? (
              <button
                type="button"
                onClick={props.clearBuffFilter}
                className="text-[0.6875rem] px-1.5 py-0.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
                style={{ color: "var(--text-secondary)" }}
              >
                清空
              </button>
            ) : null
          }
        >
          <div className="text-[0.6875rem]" style={{ color: "var(--text-muted)" }}>
            左键备选 · 右键设为必选（展开时卡片同步展示匹配标签）
          </div>

          {(props.lockedBuffCats.length > 0 ||
            props.optionalBuffCats.length > 0) && (
            <div className="flex flex-wrap items-center gap-1.5">
              {props.lockedBuffCats.length > 0 && (
                <span
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[0.6875rem] font-medium border"
                  style={{
                    background: "var(--accent-gold-bg)",
                    borderColor: "var(--accent-gold-border)",
                    color: "var(--accent-gold)",
                  }}
                >
                  <Lock className="w-3 h-3" />
                  必选 {props.lockedBuffCats.length}
                </span>
              )}
              {props.optionalBuffCats.length > 0 && (
                <FilterStepper
                  value={props.optionalBuffMin}
                  total={props.optionalBuffCats.length}
                  onChange={props.setOptionalBuffMin}
                />
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-1.5">
            {Object.entries(BUFF_CATEGORY_LABELS).map(([cat, label]) => {
              const isLocked = props.lockedBuffCats.includes(cat);
              const isOpt = props.optionalBuffCats.includes(cat);
              return (
                <div
                  key={cat}
                  onClick={() => props.toggleBuffOptional(cat)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    props.toggleBuffLocked(cat);
                  }}
                  role="button"
                  tabIndex={0}
                  className="flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs border cursor-pointer select-none"
                  style={
                    isLocked
                      ? {
                          background: "var(--accent-gold-bg)",
                          borderColor: "var(--accent-gold-border)",
                          color: "var(--accent-gold)",
                          fontWeight: 600,
                        }
                      : isOpt
                      ? {
                          background: "var(--accent-cyan-bg)",
                          borderColor: "var(--accent-cyan-border)",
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
                  <BuffCategoryIcon category={cat} className="w-3.5 h-3.5" />
                  <span className="truncate flex-1">{label}</span>
                  {isLocked && <Lock className="w-2.5 h-2.5 shrink-0" />}
                </div>
              );
            })}
          </div>

          <div className="space-y-1.5 pt-1 text-[0.6875rem]">
            <div className="flex flex-wrap items-center gap-1">
              <span style={{ color: "var(--text-muted)" }}>来源</span>
              {(["skill", "passive", "np", "bond_ce"] as BuffSource[]).map(
                (src) => {
                  const active = props.allowedSources.includes(src);
                  return (
                    <button
                      key={src}
                      type="button"
                      onClick={() =>
                        toggleItem(
                          props.allowedSources,
                          src,
                          props.setAllowedSources
                        )
                      }
                      className="px-1.5 py-0.5 rounded border cursor-pointer"
                      style={
                        active
                          ? {
                              background: "var(--bg-control-hover)",
                              borderColor: "var(--border-strong)",
                              color: "var(--text-primary)",
                            }
                          : {
                              borderColor: "var(--border-subtle)",
                              color: "var(--text-muted)",
                              textDecoration: "line-through",
                            }
                      }
                    >
                      {BUFF_SOURCE_LABELS[src]}
                    </button>
                  );
                }
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <span style={{ color: "var(--text-muted)" }}>对象</span>
              {(
                [
                  "pt_all",
                  "pt_one",
                  "pt_other",
                  "enemy_all",
                  "enemy_one",
                  "self",
                ] as BuffTarget[]
              ).map((tgt) => {
                const active = props.allowedTargets.includes(tgt);
                return (
                  <button
                    key={tgt}
                    type="button"
                    onClick={() =>
                      toggleItem(
                        props.allowedTargets,
                        tgt,
                        props.setAllowedTargets
                      )
                    }
                    className="px-1.5 py-0.5 rounded border cursor-pointer"
                    style={
                      active
                        ? {
                            background:
                              tgt === "self"
                                ? "var(--accent-gold-bg)"
                                : "var(--status-safe-bg)",
                            borderColor:
                              tgt === "self"
                                ? "var(--accent-gold-border)"
                                : "var(--status-safe)",
                            color:
                              tgt === "self"
                                ? "var(--accent-gold)"
                                : "var(--status-safe)",
                          }
                        : {
                            borderColor: "var(--border-subtle)",
                            color: "var(--text-muted)",
                            textDecoration: "line-through",
                          }
                    }
                  >
                    {BUFF_TARGET_LABELS[tgt]}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <label
                className="inline-flex items-center gap-1.5 cursor-pointer font-medium"
                style={{
                  color: props.includeConditionalBuffs
                    ? "var(--status-warn)"
                    : "var(--text-muted)",
                }}
              >
                <input
                  type="checkbox"
                  checked={props.includeConditionalBuffs}
                  onChange={(e) =>
                    props.setIncludeConditionalBuffs(e.target.checked)
                  }
                />
                含特性限定拐
              </label>

              {props.includeConditionalBuffs && (
                <label
                  className="inline-flex items-center gap-1.5 cursor-pointer font-medium"
                  style={{
                    color: props.excludeExternalFieldBuffs
                      ? "var(--accent-cyan)"
                      : "var(--text-secondary)",
                  }}
                  title="排除需要外部提供场地才能触发的增伤（保留自带场地与普通特性限定）"
                >
                  <input
                    type="checkbox"
                    checked={props.excludeExternalFieldBuffs}
                    onChange={(e) =>
                      props.setExcludeExternalFieldBuffs(e.target.checked)
                    }
                  />
                  排除非自带场地限定
                </label>
              )}
            </div>
          </div>
        </AccordionSection>

        {/* 5. NP Filter (Card, Target Type, NP Level, Compact Self-Charge) */}
        <AccordionSection
          title="宝具筛选"
          icon={
            <Swords
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--status-np)" }}
            />
          }
          accentColor="var(--text-primary)"
          badgeCount={npBadgeCount}
          open={openNp}
          onToggle={() => setOpenNp(!openNp)}
          rightSlot={
            npBadgeCount > 0 ? (
              <button
                type="button"
                onClick={() => {
                  props.setSelectedNpCards([]);
                  props.setSelectedNpTypes([]);
                  props.setSelectedNpLevels([]);
                  props.setMinSelfCharge(0);
                }}
                className="text-[0.6875rem] px-1.5 py-0.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
                style={{ color: "var(--text-secondary)" }}
              >
                清除
              </button>
            ) : null
          }
        >
          {/* NP Card */}
          <div className="space-y-1">
            <div
              className="text-[0.6875rem]"
              style={{ color: "var(--text-muted)" }}
            >
              宝具色卡
            </div>
            <div className="grid grid-cols-3 gap-1">
              {(["buster", "arts", "quick"] as NpCardType[]).map((c) => {
                const active = props.selectedNpCards.includes(c);
                const st = npCardStyle(c);
                return (
                  <button
                    key={c}
                    type="button"
                    onClick={() =>
                      toggleItem(
                        props.selectedNpCards,
                        c,
                        props.setSelectedNpCards
                      )
                    }
                    className="py-1 rounded-lg border text-xs font-semibold cursor-pointer transition-colors"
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
            </div>
          </div>

          {/* NP Target Type */}
          <div className="space-y-1">
            <div
              className="text-[0.6875rem]"
              style={{ color: "var(--text-muted)" }}
            >
              宝具类型（单/群双形态精准组合匹配）
            </div>
            <div className="grid grid-cols-3 gap-1">
              {(["single", "aoe", "support"] as NpTargetType[]).map((t) => {
                const active = props.selectedNpTypes.includes(t);
                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() =>
                      toggleItem(
                        props.selectedNpTypes,
                        t,
                        props.setSelectedNpTypes
                      )
                    }
                    className="py-1 rounded-lg border text-xs font-medium cursor-pointer transition-colors"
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
                    {NP_TARGET_LABELS[t]}
                  </button>
                );
              })}
            </div>
          </div>

          {/* NP Level Filter (when account is imported) */}
          {props.hasAccount && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[0.6875rem]">
                <span style={{ color: "var(--text-muted)" }}>持有宝具等级</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => props.setSelectedNpLevels([2, 3, 4, 5])}
                    className="px-1 rounded hover:underline cursor-pointer"
                    style={{ color: "var(--accent-cyan)" }}
                  >
                    ≥2宝
                  </button>
                  <button
                    type="button"
                    onClick={() => props.setSelectedNpLevels([5])}
                    className="px-1 rounded hover:underline cursor-pointer"
                    style={{ color: "var(--accent-gold)" }}
                  >
                    5宝
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-5 gap-1">
                {[1, 2, 3, 4, 5].map((lv) => {
                  const active = props.selectedNpLevels.includes(lv);
                  return (
                    <button
                      key={lv}
                      type="button"
                      onClick={() =>
                        toggleItem(
                          props.selectedNpLevels,
                          lv,
                          props.setSelectedNpLevels
                        )
                      }
                      className="py-1 rounded-lg border text-xs cursor-pointer"
                      style={
                        active
                          ? {
                              background: "var(--accent-gold-bg)",
                              borderColor: "var(--accent-gold-border)",
                              color: "var(--accent-gold)",
                              fontWeight: 700,
                            }
                          : {
                              background: "var(--bg-control)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--text-secondary)",
                            }
                      }
                    >
                      宝{lv}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Compact Self NP Charge */}
          <div className="space-y-1 pt-1 border-t chaldea-divider">
            <div className="flex items-center justify-between gap-1 text-[0.6875rem]">
              <span
                className="inline-flex items-center gap-0.5 shrink-0"
                style={{ color: "var(--text-muted)" }}
              >
                <Zap className="w-3 h-3" style={{ color: "var(--accent-cyan)" }} />
                自充幅度
              </span>
              <div className="flex items-center gap-2">
                <label
                  className="inline-flex items-center gap-0.5 cursor-pointer"
                  style={{ color: "var(--text-secondary)" }}
                  title="计入特定阶段/形态分支可达的自充（如妖兰 1~2 破三技能 100% 充能）"
                >
                  <input
                    type="checkbox"
                    checked={props.chargeIncludeConditional}
                    onChange={(e) =>
                      props.setChargeIncludeConditional(e.target.checked)
                    }
                  />
                  含阶段分支
                </label>
                <label
                  className="inline-flex items-center gap-0.5 cursor-pointer"
                  style={{ color: "var(--text-secondary)" }}
                  title="计入附加技能2满级 +20% 初始NP"
                >
                  <input
                    type="checkbox"
                    checked={props.chargeIncludeAppend2}
                    onChange={(e) =>
                      props.setChargeIncludeAppend2(e.target.checked)
                    }
                  />
                  含被动2
                </label>
              </div>
            </div>
            <div className="grid grid-cols-6 gap-1 text-[0.6875rem]">
              {[0, 20, 30, 50, 80, 100].map((v) => {
                const active = props.minSelfCharge === v;
                return (
                  <button
                    key={v}
                    type="button"
                    onClick={() => props.setMinSelfCharge(v)}
                    className="py-0.5 rounded border cursor-pointer tabular-nums"
                    style={
                      active
                        ? {
                            background: "var(--accent-cyan-bg)",
                            borderColor: "var(--accent-cyan-border)",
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
                    {v === 0 ? "不限" : `${v}`}
                  </button>
                );
              })}
            </div>
          </div>
        </AccordionSection>

        {/* 6. Special Attack Filter (Default CLOSED!) */}
        <AccordionSection
          title="宝具特攻筛选"
          icon={
            <Crosshair
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--status-np)" }}
            />
          }
          accentColor="var(--status-np)"
          badgeCount={specialBadgeCount}
          open={props.openSpecialSection}
          onToggle={() =>
            props.setOpenSpecialSection(!props.openSpecialSection)
          }
          rightSlot={
            specialBadgeCount > 0 ? (
              <button
                type="button"
                onClick={() => {
                  props.setSpecialAtkMode("all");
                  props.setSelectedSpecialKeys([]);
                }}
                className="text-[0.6875rem] px-1.5 py-0.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
                style={{ color: "var(--text-secondary)" }}
              >
                清除
              </button>
            ) : null
          }
        >
          <div className="grid grid-cols-3 gap-1 text-xs">
            {(
              [
                ["all", "不限"],
                ["has", "有特攻"],
                ["none", "无特攻"],
              ] as const
            ).map(([m, lbl]) => (
              <button
                key={m}
                type="button"
                onClick={() => props.setSpecialAtkMode(m)}
                className="py-1 rounded-lg border cursor-pointer"
                style={
                  props.specialAtkMode === m
                    ? {
                        background: "var(--status-np-bg)",
                        borderColor: "var(--status-np)",
                        color: "var(--status-np)",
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

          <div className="flex items-center justify-between text-xs">
            <label
              className="inline-flex items-center gap-1.5 cursor-pointer font-medium"
              style={{
                color: props.includeSkillSpecial
                  ? "var(--status-np)"
                  : "var(--text-secondary)",
              }}
              title="勾选后，技能付与的特攻状态（如狂周那、超人熊）也计入特攻筛选"
            >
              <input
                type="checkbox"
                checked={props.includeSkillSpecial}
                onChange={(e) => props.setIncludeSkillSpecial(e.target.checked)}
              />
              含技能特攻
            </label>

            <div className="inline-flex rounded border chaldea-divider overflow-hidden text-[0.6875rem]">
              {(["OR", "AND"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => props.setSpecialTargetMode(m)}
                  className="px-1.5 py-0.5 cursor-pointer"
                  style={
                    props.specialTargetMode === m
                      ? {
                          background: "var(--status-np-bg)",
                          color: "var(--status-np)",
                          fontWeight: 600,
                        }
                      : { color: "var(--text-secondary)" }
                  }
                >
                  {m === "OR" ? "或" : "且"}
                </button>
              ))}
            </div>
          </div>

          {/* Search any special attack target */}
          <input
            type="text"
            value={specialQuery}
            onChange={(e) => setSpecialQuery(e.target.value)}
            placeholder="搜特攻目标（人之力 / 神性 / 龙 / 魔性 / 毒...）"
            className="w-full rounded-lg chaldea-input px-2.5 py-1 text-xs"
          />

          {/* Selected special target tags */}
          {props.selectedSpecialKeys.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {props.selectedSpecialKeys.map((k) => {
                const opt = props.allSpecialTargetOptions.find(
                  (o) => o.key === k
                );
                return (
                  <span
                    key={k}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[0.6875rem] font-medium"
                    style={{
                      background: "var(--status-np-bg)",
                      borderColor: "var(--status-np)",
                      color: "var(--status-np)",
                    }}
                  >
                    {opt?.label ?? k}
                    <button
                      type="button"
                      onClick={() =>
                        props.setSelectedSpecialKeys(
                          props.selectedSpecialKeys.filter((x) => x !== k)
                        )
                      }
                      className="cursor-pointer"
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  </span>
                );
              })}
            </div>
          )}

          {/* Quick / Filtered Special Target Pills */}
          <div className="flex flex-wrap gap-1 max-h-36 overflow-y-auto">
            {filteredSpecialOptions.map((o) => {
              const active = props.selectedSpecialKeys.includes(o.key);
              return (
                <button
                  key={o.key}
                  type="button"
                  onClick={() =>
                    toggleItem(
                      props.selectedSpecialKeys,
                      o.key,
                      props.setSelectedSpecialKeys
                    )
                  }
                  className="px-1.5 py-0.5 rounded border text-[0.6875rem] cursor-pointer transition-colors"
                  style={
                    active
                      ? {
                          background: "var(--status-np-bg)",
                          borderColor: "var(--status-np)",
                          color: "var(--status-np)",
                          fontWeight: 600,
                        }
                      : {
                          background: "var(--bg-control)",
                          borderColor: "var(--border-subtle)",
                          color: "var(--text-secondary)",
                        }
                  }
                >
                  {o.label}
                  <span className="ml-0.5 opacity-65">({o.count})</span>
                </button>
              );
            })}
          </div>
        </AccordionSection>

        {/* 7. Custom Traits (Default CLOSED!) */}
        <AccordionSection
          title="自定义特性"
          icon={
            <Tags
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--text-secondary)" }}
            />
          }
          badgeCount={traitBadgeCount}
          open={props.openTraitSection}
          onToggle={() => props.setOpenTraitSection(!props.openTraitSection)}
          rightSlot={
            traitBadgeCount > 0 ? (
              <button
                type="button"
                onClick={() => {
                  props.setIncludeTraits([]);
                  props.setExcludeTraits([]);
                }}
                className="text-[0.6875rem] px-1.5 py-0.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
                style={{ color: "var(--text-secondary)" }}
              >
                清除
              </button>
            ) : null
          }
        >
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={traitQuery}
              onChange={(e) => setTraitQuery(e.target.value)}
              placeholder="搜特性（兽科 / 灵衣 / 善 / 神性）"
              className="flex-1 rounded-lg chaldea-input px-2 py-1 text-xs"
            />
            <div className="inline-flex rounded border chaldea-divider overflow-hidden text-[0.6875rem] shrink-0">
              {(["AND", "OR"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => props.setTraitMode(m)}
                  className="px-1.5 py-1 cursor-pointer"
                  style={
                    props.traitMode === m
                      ? {
                          background: "var(--accent-gold-bg)",
                          color: "var(--accent-gold)",
                          fontWeight: 600,
                        }
                      : { color: "var(--text-secondary)" }
                  }
                >
                  {m === "AND" ? "且" : "或"}
                </button>
              ))}
            </div>
          </div>

          {(props.includeTraits.length > 0 || props.excludeTraits.length > 0) && (
            <div className="flex flex-wrap gap-1 text-[0.6875rem]">
              {props.includeTraits.map((t) => (
                <span
                  key={`inc-${t}`}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border"
                  style={{
                    background: "var(--status-safe-bg)",
                    borderColor: "var(--status-safe)",
                    color: "var(--status-safe)",
                  }}
                >
                  +{props.formatTraitLabel(t)}
                  <button
                    type="button"
                    onClick={() =>
                      props.setIncludeTraits(
                        props.includeTraits.filter((x) => x !== t)
                      )
                    }
                    className="cursor-pointer"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                </span>
              ))}
              {props.excludeTraits.map((t) => (
                <span
                  key={`exc-${t}`}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border"
                  style={{
                    background: "var(--status-danger-bg)",
                    borderColor: "var(--status-danger)",
                    color: "var(--status-danger)",
                  }}
                >
                  -{props.formatTraitLabel(t)}
                  <button
                    type="button"
                    onClick={() =>
                      props.setExcludeTraits(
                        props.excludeTraits.filter((x) => x !== t)
                      )
                    }
                    className="cursor-pointer"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {traitQuery.trim() && filteredTraitOptions.length > 0 && (
            <div
              className="rounded-lg border max-h-40 overflow-y-auto p-1 space-y-0.5"
              style={{
                background: "var(--bg-control)",
                borderColor: "var(--border-subtle)",
              }}
            >
              {filteredTraitOptions.map((t) => (
                <div
                  key={t.key}
                  className="flex items-center justify-between px-1.5 py-1 text-xs hover:bg-[var(--bg-subtle)] rounded"
                >
                  <span
                    className="truncate pr-1"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {t.label}
                    <span
                      className="text-[0.6875rem] ml-1"
                      style={{ color: "var(--text-muted)" }}
                    >
                      ({t.count})
                    </span>
                  </span>
                  <div className="flex gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        if (!props.includeTraits.includes(t.key)) {
                          props.setIncludeTraits([
                            ...props.includeTraits,
                            t.key,
                          ]);
                        }
                        setTraitQuery("");
                      }}
                      className="px-1.5 py-0.2 rounded text-[0.6875rem] cursor-pointer"
                      style={{
                        background: "var(--status-safe-bg)",
                        color: "var(--status-safe)",
                      }}
                    >
                      +含
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (!props.excludeTraits.includes(t.key)) {
                          props.setExcludeTraits([
                            ...props.excludeTraits,
                            t.key,
                          ]);
                        }
                        setTraitQuery("");
                      }}
                      className="px-1.5 py-0.2 rounded text-[0.6875rem] cursor-pointer"
                      style={{
                        background: "var(--status-danger-bg)",
                        color: "var(--status-danger)",
                      }}
                    >
                      -排
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </AccordionSection>
      </div>
    </aside>
  );
};
