import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Award,
  Ban,
  BookOpen,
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
  ServerProgressMode,
} from "../types";
import {
  BUFF_CATEGORY_LABELS,
  BUFF_SOURCE_LABELS,
  BUFF_TARGET_LABELS,
  CLASS_CN_MAP,
  NP_CARD_LABELS,
  NP_TARGET_LABELS,
  OFFICIAL_CLASS_ORDER,
} from "../utils/bondCalc";
import { BuffCategoryIcon, FgoClassIcon } from "./FgoIcons";
import { AppCheckbox } from "./AppCheckbox";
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
}) => {
  const contentRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (contentRef.current) {
      contentRef.current.inert = !open;
    }
  }, [open]);

  return (
    <div className="border-b chaldea-divider">
      <div
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onToggle();
          }
        }}
        className="chaldea-accordion-trigger w-full h-9 px-3 flex items-center justify-between gap-1.5 cursor-pointer select-none hover:bg-[var(--bg-subtle)] transition-colors"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <ChevronRight
            className={`w-3.5 h-3.5 shrink-0 transition-transform duration-200 ease-out ${
              open ? "rotate-90" : ""
            }`}
            style={{ color: "var(--text-muted)" }}
          />
          {icon && (
            <span className="chaldea-accordion-icon inline-flex items-center shrink-0">
              {icon}
            </span>
          )}
          <span
            className="text-[0.8125rem] font-semibold truncate"
            style={{ color: accentColor }}
          >
            {title}
          </span>
          {badgeCount > 0 && (
            <span
              className="px-1.5 py-0 rounded-full text-[0.6875rem] font-bold leading-tight tabular-nums shrink-0"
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
      <div
        ref={contentRef}
        className="chaldea-accordion-grid"
        data-open={open ? "true" : "false"}
        aria-hidden={!open}
      >
        <div className="chaldea-accordion-inner">
          <div className="px-3 pb-3 pt-1 space-y-2">{children}</div>
        </div>
      </div>
    </div>
  );
};

export type ServantPageMode = "bond" | "codex";
export type OwnFilterMode = "all" | "owned" | "unowned";

export interface ServantFilterSidebarProps {
  hasAccount: boolean;
  masterLoading: boolean;
  onCollapse: () => void;
  onResetAll: () => void;
  totalActiveFilters: number;

  // Dual-mode preset switcher (independent filter/sort/view/scroll memory)
  servantMode: ServantPageMode;
  onSwitchServantMode: (mode: ServantPageMode) => void;

  // Server mode & JP diff shortcut
  serverMode: ServerProgressMode;
  onlyJpDiff: boolean;
  onToggleOnlyJpDiff: () => void;
  jpDiffCount: number;

  // Search
  searchText: string;
  setSearchText: (v: string) => void;

  // Ownership & Bond status
  bondStats: { active: number; capped: number; max15: number };
  showActive: boolean;
  setShowActive: (v: boolean) => void;
  showCapped: boolean;
  setShowCapped: (v: boolean) => void;
  showMax15: boolean;
  setShowMax15: (v: boolean) => void;
  ownFilter: OwnFilterMode;
  setOwnFilter: (v: OwnFilterMode) => void;
  includeStorage: boolean;
  setIncludeStorage: (v: boolean) => void;

  // 20% Trait Bond CEs
  traitBondCes: MasterEquip[];
  traitCeCounts: Record<number, number>;
  noTraitCeCount: number;
  noTraitCeOnly: boolean;
  toggleNoTraitCeOnly: () => void;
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
  const [showAllSpecialTargets, setShowAllSpecialTargets] = useState(false);
  const [traitQuery, setTraitQuery] = useState("");

  const toggleItem = <T,>(arr: T[], item: T, setter: (v: T[]) => void) => {
    setter(arr.includes(item) ? arr.filter((x) => x !== item) : [...arr, item]);
  };

  const filteredSpecialOptions = useMemo(() => {
    const q = specialQuery.trim().toLowerCase();
    if (!q) {
      return showAllSpecialTargets
        ? props.allSpecialTargetOptions
        : props.allSpecialTargetOptions.slice(0, 15);
    }
    return props.allSpecialTargetOptions.filter(
      (o) =>
        o.label.toLowerCase().includes(q) || o.key.toLowerCase().includes(q)
    );
  }, [props.allSpecialTargetOptions, specialQuery, showAllSpecialTargets]);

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
    props.lockedCeIds.length +
    props.optionalCeIds.length +
    (props.noTraitCeOnly ? 1 : 0);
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
      className="w-full md:w-[var(--sidebar-w)] md:max-w-[38vw] shrink-0 h-full border-r chaldea-divider flex flex-col overflow-clip"
      style={{ background: "var(--bg-panel)" }}
    >
      {/* Top Sticky Search + Collapse Header */}
      <div
        className="p-2.5 border-b chaldea-divider space-y-2 shrink-0"
        style={{ background: "var(--bg-header)" }}
      >
        <div className="h-7 flex items-center justify-between gap-1.5">
          <div
            className="icon-anim-pop flex items-center gap-1.5 text-[0.8125rem] font-bold"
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
                className="icon-anim-spin active:scale-[0.96] inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md border text-xs cursor-pointer hover:bg-[var(--bg-subtle)] transition-transform"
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
              className="icon-anim-pop active:scale-[0.95] p-1 rounded-md border hover:bg-[var(--bg-subtle)] cursor-pointer transition-transform"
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

        {/* Dual Mode Preset Switcher: Bond Farming vs Full Codex (each remembers filters, sort, view & scroll) */}
        <div
          className="grid grid-cols-2 gap-1 p-0.5 rounded-lg border chaldea-divider text-xs"
          style={{ background: "var(--bg-control)" }}
          title="羁绊模式与图鉴模式独立记忆各自的筛选条件、排序、视图与滚动位置，切换互不干扰"
        >
          <button
            type="button"
            onClick={() => props.onSwitchServantMode("bond")}
            className="icon-anim-sparkles active:scale-[0.98] inline-flex items-center justify-center gap-1 py-1 rounded-md font-medium transition-[color,background-color,transform] cursor-pointer"
            style={
              props.servantMode === "bond"
                ? {
                    background: "var(--accent-gold-bg)",
                    color: "var(--accent-gold)",
                    boxShadow: "inset 0 0 0 1px var(--accent-gold-border)",
                    fontWeight: 600,
                  }
                : { color: "var(--text-secondary)" }
            }
          >
            <Sparkles className="w-3.5 h-3.5" />
            羁绊模式
          </button>
          <button
            type="button"
            onClick={() => props.onSwitchServantMode("codex")}
            className="icon-anim-pop active:scale-[0.98] inline-flex items-center justify-center gap-1 py-1 rounded-md font-medium transition-[color,background-color,transform] cursor-pointer"
            style={
              props.servantMode === "codex"
                ? {
                    background: "var(--accent-cyan-bg)",
                    color: "var(--accent-cyan)",
                    boxShadow: "inset 0 0 0 1px var(--accent-cyan-border)",
                    fontWeight: 600,
                  }
                : { color: "var(--text-secondary)" }
            }
          >
            <BookOpen className="w-3.5 h-3.5" />
            图鉴模式
          </button>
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
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
        {/* 1. Ownership & Bond Status */}
        <AccordionSection
          title="持有与羁绊状态"
          icon={
            <Sparkles
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--accent-cyan)" }}
            />
          }
          accentColor="var(--accent-cyan)"
          open={openBond}
          onToggle={() => setOpenBond(!openBond)}
        >
          {props.hasAccount && (
            <div className="space-y-1.5">
              <div
                className="grid grid-cols-3 rounded-lg border chaldea-divider overflow-hidden text-xs"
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
                    onClick={() => props.setOwnFilter(k)}
                    className="py-1 font-medium cursor-pointer border-r chaldea-divider last:border-r-0 transition-[color,background-color,transform] duration-150 hover:bg-[var(--bg-subtle)] active:scale-[0.96]"
                    style={
                      props.ownFilter === k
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
            </div>
          )}

          {props.ownFilter !== "unowned" ? (
            <div className="grid grid-cols-2 gap-1.5">
              <AppCheckbox
                checked={props.showActive}
                onChange={props.setShowActive}
                tone="cyan"
                className="w-full !px-1.5 py-1"
                label={`未满绊 (${props.bondStats.active})`}
              />
              <AppCheckbox
                checked={props.showCapped}
                onChange={props.setShowCapped}
                tone="danger"
                className="w-full !px-1.5 py-1"
                label={`可喂梦火 (${props.bondStats.capped})`}
              />
              <AppCheckbox
                checked={props.showMax15}
                onChange={props.setShowMax15}
                tone="gold"
                className="w-full !px-1.5 py-1"
                label={`满15绊 (${props.bondStats.max15})`}
              />
              {props.hasAccount && (
                <AppCheckbox
                  checked={props.includeStorage}
                  onChange={props.setIncludeStorage}
                  tone="cyan"
                  className="w-full !px-1.5 py-1"
                  label="含灵基保管室"
                />
              )}
            </div>
          ) : (
            <div
              className="text-[11px] px-2 py-1 rounded-md text-center"
              style={{
                background: "var(--bg-control)",
                color: "var(--text-muted)",
              }}
            >
              当前仅看未持有从者（自动忽略羁绊上限筛选）
            </div>
          )}

          {props.serverMode === "jp" && (
            <button
              type="button"
              onClick={props.onToggleOnlyJpDiff}
              title="仅显示日服未实装从者及含日服新强化/灵衣的国服从者"
              className="chaldea-lift-sm active:scale-[0.98] w-full py-1 px-2 rounded-lg border text-xs font-semibold cursor-pointer"
              style={
                props.onlyJpDiff
                  ? {
                      background: "var(--status-np-bg)",
                      borderColor: "var(--status-np)",
                      boxShadow: "inset 0 0 0 0.75px var(--status-np)",
                      color: "var(--status-np)",
                    }
                  : {
                      background: "var(--bg-control)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }
              }
            >
              仅看日服/新强化 ({props.jpDiffCount})
            </button>
          )}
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
          {/* Fixed-height slot prevents vertical layout shift when toggling locked/optional CEs */}
          <div className="h-7 flex items-center gap-1.5 flex-nowrap overflow-hidden">
            {props.noTraitCeOnly ? (
              <span
                className="inline-flex items-center gap-1 h-7 px-2 rounded-lg text-[11px] font-medium border whitespace-nowrap shrink-0"
                style={{
                  background: "var(--accent-gold-bg)",
                  borderColor: "var(--accent-gold-border)",
                  color: "var(--accent-gold)",
                }}
              >
                <Ban className="w-3 h-3" />
                仅看无 20% 特性从者（{props.noTraitCeCount} 人）
              </span>
            ) : props.lockedCeIds.length === 0 &&
              props.optionalCeIds.length === 0 ? (
              <span
                className="text-[0.6875rem] truncate"
                style={{ color: "var(--text-muted)" }}
                title="左键加入备选池 · 右键或点锁设为必选"
              >
                左键加入备选池 · 右键或点锁设为必选
              </span>
            ) : (
              <>
                {props.lockedCeIds.length > 0 && (
                  <span
                    className="inline-flex items-center gap-0.5 h-7 px-1.5 rounded-lg text-[11px] font-medium border whitespace-nowrap shrink-0"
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
                    label="备选至少"
                  />
                )}
              </>
            )}
          </div>

          {props.traitBondCes.length === 0 ? (
            <div className="text-xs" style={{ color: "var(--text-muted)" }}>
              {props.masterLoading ? "正在加载礼装..." : "暂无数据"}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-1.5">
              {props.traitBondCes.map((ce) => {
                  const isLocked = props.lockedCeIds.includes(ce.id);
                  const isOpt = props.optionalCeIds.includes(ce.id);
                  const matchCount = props.traitCeCounts[ce.id] ?? 0;
                  const traitHint = ce.triggerTraitGroups
                    .map((g) => g.map(props.formatTraitLabel).join("且"))
                    .join(" / ");
                  // Compact display label strips redundant "属性:" / "副属性:" / "性别:" / "职阶:" prefixes (#B3)
                  const compactTraitHint = ce.triggerTraitGroups
                    .map((g) =>
                      g
                        .map((t) =>
                          props
                            .formatTraitLabel(t)
                            .replace(/^(?:副属性|属性|性别|职阶)\s*[:：]\s*/, "")
                        )
                        .join("且")
                    )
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
                      title={`${ce.name}（当前筛选下符合：${matchCount} 人）\n适用：${traitHint}\n左键备选｜右键/点锁必选`}
                      className={`chaldea-lift-sm active:scale-[0.985] relative flex items-center gap-1.5 p-1 rounded-lg border text-left cursor-pointer select-none ${
                        matchCount === 0 && !isLocked && !isOpt
                          ? "opacity-55 hover:opacity-85"
                          : ""
                      }`}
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
                      <div className="min-w-0 flex-1">
                        <div
                          className="text-xs font-medium truncate leading-tight pr-4"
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
                        <div className="flex items-center justify-between gap-1 mt-0.5 leading-tight">
                          <span
                            className="text-[0.6875rem] truncate min-w-0"
                            style={{ color: "var(--status-safe)" }}
                          >
                            {compactTraitHint}
                          </span>
                          <span
                            className="text-[0.625rem] font-semibold tabular-nums shrink-0 px-1 rounded"
                            style={
                              matchCount > 0
                                ? {
                                    background: isLocked
                                      ? "var(--accent-gold-bg)"
                                      : isOpt
                                      ? "var(--accent-cyan-bg)"
                                      : "var(--bg-subtle)",
                                    color: isLocked
                                      ? "var(--accent-gold)"
                                      : isOpt
                                      ? "var(--accent-cyan)"
                                      : "var(--text-secondary)",
                                  }
                                : { color: "var(--text-muted)" }
                            }
                          >
                            {matchCount}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          props.toggleCeLocked(ce.id);
                        }}
                        title={isLocked ? "取消必选" : "锁定为必选"}
                        className="chaldea-lock-btn absolute top-0.5 right-0.5 p-0.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
                        style={{
                          color: isLocked
                            ? "var(--accent-gold)"
                            : "var(--text-muted)",
                          opacity: isLocked ? 1 : 0.55,
                        }}
                      >
                        {isLocked ? (
                          <span key="locked" className="chaldea-lock-snap">
                            <Lock className="w-2.5 h-2.5" />
                          </span>
                        ) : (
                          <Unlock className="w-2.5 h-2.5" />
                        )}
                      </button>
                    </div>
                  );
                })}

              {/* 10th placeholder card: servants matching ZERO 20% trait bond CEs */}
              <div
                onClick={props.toggleNoTraitCeOnly}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    props.toggleNoTraitCeOnly();
                  }
                }}
                title={`仅筛选不符合任何 20% 特性羁绊礼装的从者（当前筛选下：${props.noTraitCeCount} 人）\n与具体 20% 礼装筛选互斥`}
                className={`chaldea-lift-sm active:scale-[0.985] relative flex items-center gap-1.5 p-1 rounded-lg border text-left cursor-pointer select-none ${
                  props.noTraitCeCount === 0 && !props.noTraitCeOnly
                    ? "opacity-55 hover:opacity-85"
                    : ""
                }`}
                style={
                  props.noTraitCeOnly
                    ? {
                        background: "var(--accent-gold-bg)",
                        borderColor: "var(--accent-gold-border)",
                      }
                    : {
                        background: "var(--bg-control)",
                        borderColor: "var(--border-subtle)",
                        borderStyle: "dashed",
                      }
                }
              >
                <div
                  className="w-8 h-8 rounded border border-dashed flex items-center justify-center shrink-0"
                  style={{
                    borderColor: props.noTraitCeOnly
                      ? "var(--accent-gold-border)"
                      : "var(--border-strong)",
                    background: props.noTraitCeOnly
                      ? "var(--accent-gold-bg)"
                      : "var(--bg-subtle)",
                    color: props.noTraitCeOnly
                      ? "var(--accent-gold)"
                      : "var(--text-muted)",
                  }}
                >
                  <Ban className="w-4 h-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div
                    className="text-xs font-medium truncate leading-tight"
                    style={{
                      color: props.noTraitCeOnly
                        ? "var(--accent-gold)"
                        : "var(--text-primary)",
                    }}
                  >
                    无 20% 特性
                  </div>
                  <div className="flex items-center justify-between gap-1 mt-0.5 leading-tight">
                    <span
                      className="text-[0.6875rem] truncate min-w-0"
                      style={{ color: "var(--text-muted)" }}
                    >
                      不命中任何20%
                    </span>
                    <span
                      className="text-[0.625rem] font-semibold tabular-nums shrink-0 px-1 rounded"
                      style={
                        props.noTraitCeCount > 0
                          ? {
                              background: props.noTraitCeOnly
                                ? "var(--accent-gold-bg)"
                                : "var(--bg-subtle)",
                              color: props.noTraitCeOnly
                                ? "var(--accent-gold)"
                                : "var(--text-secondary)",
                            }
                          : { color: "var(--text-muted)" }
                      }
                    >
                      {props.noTraitCeCount}
                    </span>
                  </div>
                </div>
              </div>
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
                  className="py-1 border-r chaldea-divider last:border-r-0 cursor-pointer transition-[color,background-color,transform] duration-150 hover:bg-[var(--bg-subtle)] active:scale-[0.95]"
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

          {/* 5x3 Compact Class Icon Grid (Official In-Game Order) */}
          <div className="grid grid-cols-5 gap-1">
            {OFFICIAL_CLASS_ORDER.map((cls) => {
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
                  className="group chaldea-lift-sm active:scale-[0.96] inline-flex items-center justify-center gap-0.5 py-1 rounded-lg text-xs border cursor-pointer"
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
                  <span className="inline-flex transition-transform duration-150 group-hover:scale-110">
                    <FgoClassIcon
                      classNameName={cls}
                      size="w-4 h-4"
                      alt={CLASS_CN_MAP[cls]}
                    />
                  </span>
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
          {/* Fixed-height slot prevents vertical layout shift when toggling locked/optional buffs */}
          <div className="h-7 flex items-center gap-1.5 flex-nowrap overflow-hidden">
            {props.lockedBuffCats.length === 0 &&
            props.optionalBuffCats.length === 0 ? (
              <span
                className="text-[0.6875rem] truncate"
                style={{ color: "var(--text-muted)" }}
                title="左键加入备选池 · 右键/点锁设为必选"
              >
                左键备选 · 右键/点锁设为必选
              </span>
            ) : (
              <>
                {props.lockedBuffCats.length > 0 && (
                  <span
                    className="inline-flex items-center gap-0.5 h-7 px-1.5 rounded-lg text-[11px] font-medium border whitespace-nowrap shrink-0"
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
                    label="备选至少"
                  />
                )}
              </>
            )}
          </div>

          <div className="grid grid-cols-3 gap-1">
            {Object.entries(BUFF_CATEGORY_LABELS).map(([cat, label]) => {
              const isLocked = props.lockedBuffCats.includes(cat);
              const isOpt = props.optionalBuffCats.includes(cat);
              const shortLabel = cat === "bond_aura" ? "绊光环" : label;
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
                  title={`${label}\n左键备选｜右键/点锁必选`}
                  className="chaldea-lift-sm active:scale-[0.97] flex items-center gap-1 pl-1.5 pr-1 py-1 rounded-lg text-[11px] border cursor-pointer select-none min-w-0"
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
                  <BuffCategoryIcon category={cat} className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate flex-1">{shortLabel}</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      props.toggleBuffLocked(cat);
                    }}
                    title={isLocked ? "取消必选" : "锁定为必选"}
                    className="chaldea-lock-btn p-0.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer shrink-0"
                    style={{
                      color: isLocked
                        ? "var(--accent-gold)"
                        : "var(--text-muted)",
                      opacity: isLocked ? 1 : 0.45,
                    }}
                  >
                    {isLocked ? (
                      <span key="locked" className="chaldea-lock-snap">
                        <Lock className="w-2.5 h-2.5" />
                      </span>
                    ) : (
                      <Unlock className="w-2.5 h-2.5" />
                    )}
                  </button>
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
                      className="chaldea-lift-sm active:scale-[0.96] px-1.5 py-0.5 rounded border cursor-pointer"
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
                  ["pt_all", "全队"],
                  ["pt_one", "己单"],
                  ["pt_other", "除己外"],
                  ["enemy_all", "敌全"],
                  ["enemy_one", "敌单"],
                  ["self", "自身"],
                ] as [BuffTarget, string][]
              ).map(([tgt, shortLbl]) => {
                const active = props.allowedTargets.includes(tgt);
                return (
                  <button
                    key={tgt}
                    type="button"
                    title={BUFF_TARGET_LABELS[tgt]}
                    onClick={() =>
                      toggleItem(
                        props.allowedTargets,
                        tgt,
                        props.setAllowedTargets
                      )
                    }
                    className="chaldea-lift-sm active:scale-[0.96] px-1.5 py-0.5 rounded border cursor-pointer whitespace-nowrap"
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
                    {shortLbl}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <AppCheckbox
                checked={props.includeConditionalBuffs}
                onChange={props.setIncludeConditionalBuffs}
                tone="warn"
                size="xs"
                label="含特性限定拐"
              />

              {props.includeConditionalBuffs && (
                <AppCheckbox
                  checked={props.excludeExternalFieldBuffs}
                  onChange={props.setExcludeExternalFieldBuffs}
                  tone="cyan"
                  size="xs"
                  title="排除需要外部提供场地才能触发的增伤（保留自带场地与普通特性限定）"
                  label="排除非自带场地限定"
                />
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
                    className="chaldea-lift-sm active:scale-[0.97] py-1 rounded-lg border text-xs font-semibold cursor-pointer"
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
                    className="chaldea-lift-sm active:scale-[0.97] py-1 rounded-lg border text-xs font-medium cursor-pointer"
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
                      className="chaldea-lift-sm active:scale-[0.96] py-1 rounded-lg border text-xs cursor-pointer"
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
                      {lv}宝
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
              <div className="flex items-center gap-1">
                <AppCheckbox
                  checked={props.chargeIncludeConditional}
                  onChange={props.setChargeIncludeConditional}
                  tone="cyan"
                  size="xs"
                  title="计入特定阶段/形态分支可达的自充（如妖兰 1~2 破三技能 100% 充能）"
                  label="含阶段分支"
                />
                <AppCheckbox
                  checked={props.chargeIncludeAppend2}
                  onChange={props.setChargeIncludeAppend2}
                  tone="gold"
                  size="xs"
                  title="计入附加技能2满级 +20% 初始NP"
                  label="含被动2"
                />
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
                    className="chaldea-lift-sm active:scale-[0.96] py-0.5 rounded border cursor-pointer tabular-nums"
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
          {/* Unified 3-way segmented control: 不限 / 有特攻 / 无特攻 */}
          <div
            className="grid grid-cols-3 rounded-lg border chaldea-divider overflow-hidden text-xs"
            style={{ background: "var(--bg-control)" }}
          >
            {(
              [
                ["all", "不限"],
                ["has", "有特攻"],
                ["none", "无特攻"],
              ] as const
            ).map(([m, lbl]) => {
              const active = props.specialAtkMode === m;
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => props.setSpecialAtkMode(m)}
                  className="py-1.5 border-r chaldea-divider last:border-r-0 cursor-pointer transition-[color,background-color,transform] duration-150 hover:bg-[var(--bg-subtle)] active:scale-[0.96]"
                  style={
                    active
                      ? m === "has"
                        ? {
                            background: "var(--status-np-bg)",
                            color: "var(--status-np)",
                            fontWeight: 700,
                          }
                        : m === "none"
                        ? {
                            background: "var(--bg-control-hover)",
                            color: "var(--text-primary)",
                            fontWeight: 700,
                          }
                        : {
                            background: "var(--bg-panel-solid)",
                            color: "var(--text-primary)",
                            fontWeight: 600,
                          }
                      : { color: "var(--text-secondary)" }
                  }
                >
                  {lbl}
                </button>
              );
            })}
          </div>

          {/* Balanced option row: Skill special toggle + Multi-target logic */}
          <div className="flex items-center justify-between gap-2 text-xs">
            <AppCheckbox
              checked={props.includeSkillSpecial}
              onChange={props.setIncludeSkillSpecial}
              tone="np"
              size="sm"
              className="h-7 px-2.5"
              title="开启后，技能付与的特攻状态（如狂周那、超人熊）也计入特攻筛选"
              label="含技能特攻"
            />

            <div className="inline-flex items-center gap-1.5 shrink-0">
              <span
                className="text-[0.6875rem]"
                style={{ color: "var(--text-muted)" }}
              >
                多选
              </span>
              <div
                className="inline-flex h-7 rounded-lg border chaldea-divider overflow-hidden text-[0.6875rem]"
                style={{ background: "var(--bg-control)" }}
              >
                {(
                  [
                    ["OR", "或", "满足任一所选特攻即可"],
                    ["AND", "且", "需同时具备全部所选特攻"],
                  ] as const
                ).map(([m, lbl, tip]) => {
                  const active = props.specialTargetMode === m;
                  return (
                    <button
                      key={m}
                      type="button"
                      title={tip}
                      onClick={() => props.setSpecialTargetMode(m)}
                      className="px-2.5 border-r chaldea-divider last:border-r-0 cursor-pointer transition-[color,background-color,transform] duration-150 hover:bg-[var(--bg-subtle)] active:scale-[0.95]"
                      style={
                        active
                          ? {
                              background: "var(--status-np-bg)",
                              color: "var(--status-np)",
                              fontWeight: 700,
                            }
                          : { color: "var(--text-secondary)" }
                      }
                    >
                      {lbl}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Search special attack targets (unified with sidebar search box) */}
          <div className="relative">
            <Search
              className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: "var(--text-muted)" }}
            />
            <input
              type="text"
              value={specialQuery}
              onChange={(e) => setSpecialQuery(e.target.value)}
              placeholder="搜特攻目标（人之力 / 神性 / 龙 / 魔性 / 毒...）"
              className="w-full rounded-lg chaldea-input pl-8 pr-7 py-1.5 text-xs"
            />
            {specialQuery && (
              <button
                type="button"
                onClick={() => setSpecialQuery("")}
                title="清空搜索"
                className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded hover:bg-[var(--bg-subtle)] cursor-pointer"
                style={{ color: "var(--text-muted)" }}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Selected special target chips */}
          {props.selectedSpecialKeys.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 pt-0.5">
              {props.selectedSpecialKeys.map((k) => {
                const opt = props.allSpecialTargetOptions.find(
                  (o) => o.key === k
                );
                return (
                  <span
                    key={k}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[0.6875rem] font-semibold"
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
                      className="cursor-pointer opacity-75 hover:opacity-100"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                );
              })}
            </div>
          )}

          {/* Uniform 3-column Special Target Grid (5 full rows = 15 items by default, expandable) */}
          {filteredSpecialOptions.length === 0 ? (
            <div
              className="py-3 text-center text-xs rounded-lg border border-dashed"
              style={{
                borderColor: "var(--border-subtle)",
                color: "var(--text-muted)",
              }}
            >
              未找到匹配「{specialQuery.trim()}」的特攻目标
            </div>
          ) : (
            <div
              className={`space-y-1.5 transition-opacity ${
                props.specialAtkMode === "none" ? "opacity-55" : ""
              }`}
            >
              <div className="grid grid-cols-3 gap-1.5 max-h-56 overflow-y-auto overscroll-contain pr-0.5">
                {filteredSpecialOptions.map((o) => {
                  const active = props.selectedSpecialKeys.includes(o.key);
                  return (
                    <button
                      key={o.key}
                      type="button"
                      title={`${o.label}（${o.count} 名从者）`}
                      onClick={() => {
                        if (props.specialAtkMode === "none") {
                          props.setSpecialAtkMode("all");
                        }
                        toggleItem(
                          props.selectedSpecialKeys,
                          o.key,
                          props.setSelectedSpecialKeys
                        );
                      }}
                      className="chaldea-lift-sm active:scale-[0.97] flex items-center justify-between gap-1 px-2 py-1.5 rounded-lg border text-[11px] cursor-pointer min-w-0 hover:bg-[var(--bg-control-hover)]"
                      style={
                        active
                          ? {
                              background: "var(--status-np-bg)",
                              borderColor: "var(--status-np)",
                              color: "var(--status-np)",
                              fontWeight: 700,
                              boxShadow: "inset 0 0 0 0.5px var(--status-np)",
                            }
                          : {
                              background: "var(--bg-control)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--text-secondary)",
                            }
                      }
                    >
                      <span className="truncate">{o.label}</span>
                      <span
                        className="text-[10px] tabular-nums shrink-0"
                        style={{ opacity: active ? 0.9 : 0.6 }}
                      >
                        {o.count}
                      </span>
                    </button>
                  );
                })}
              </div>

              {!specialQuery.trim() &&
                props.allSpecialTargetOptions.length > 15 && (
                  <button
                    type="button"
                    onClick={() => setShowAllSpecialTargets((v) => !v)}
                    className="chaldea-lift-sm active:scale-[0.98] w-full py-1 rounded-lg border border-dashed text-[11px] font-medium cursor-pointer hover:bg-[var(--bg-subtle)]"
                    style={{
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-muted)",
                    }}
                  >
                    {showAllSpecialTargets
                      ? "收起，仅显示高频 15 项"
                      : `展开全部特攻目标（共 ${props.allSpecialTargetOptions.length} 项）`}
                  </button>
                )}
            </div>
          )}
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
                  className="px-1.5 py-1 cursor-pointer transition-[color,background-color,transform] duration-150 hover:bg-[var(--bg-subtle)] active:scale-[0.95]"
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
