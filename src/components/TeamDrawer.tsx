import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  X,
  Save,
  Trash2,
  Copy,
  Users,
  Sparkles,
  AlertTriangle,
  RotateCcw,
  Crown,
  ImagePlus,
  MapPin,
  GripHorizontal,
  CalendarHeart,
  Search,
  BookOpen,
  ChevronDown,
  ChevronUp,
  UserMinus,
  Flame,
  Wand2,
  Undo2,
} from "lucide-react";
import {
  CeHolding,
  CustomTeam,
  CustomTeamSlot,
  EnrichedServant,
  EventBondPreset,
  GrandBondCeMode,
  InGameDeck,
  MasterEquip,
  MasterQuest,
} from "../types";
import {
  applyCeSelectionToSlots,
  applyServantDropToSlots,
  evaluateTeamBond,
  formatPercent,
  getClassDisplayLabel,
  normalizeServantId,
  normalizeTeamOwnCesToInventory,
  reconcileOwnSlotsAfterSupportChange,
  stepBaseBondTier,
  swapTeamServantsOnly,
  teamSlotsFingerprint,
} from "../utils/bondCalc";
import { CePickerModal } from "./CePickerModal";
import { QuestPickerModal } from "./QuestPickerModal";
import { BondOptimizerModal } from "./BondOptimizerModal";
import {
  ServantQuickPicker,
  ServantQuickPickerAnchor,
} from "./ServantQuickPicker";
import { LoadMoreBar } from "./LoadMoreBar";
import { useAppDrag } from "../utils/dragContext";
import { npCardStyle, npTargetShort } from "./ServantCard";
import { resolveFgoImageUrl } from "../utils/imageUrl";

interface TeamDrawerProps {
  accountKey?: string;
  isOpen: boolean;
  onClose: () => void;
  slots: CustomTeamSlot[];
  onChangeSlots: (slots: CustomTeamSlot[]) => void;
  baseBond: number;
  onChangeBaseBond: (v: number) => void;
  onFlushBaseBond?: () => void;
  selectedQuestLabel: string;
  selectedQuestId?: number | null;
  selectedQuestCategory?: string;
  eventQuestScope?: "event_free" | "event_main_or_raid";
  onSelectQuest: (
    bond: number,
    label: string,
    questId: number | null,
    questCategory: string
  ) => void;
  onClearQuest?: () => void;
  onChangeEventQuestScope?: (scope: "event_free" | "event_main_or_raid") => void;
  onSwitchToEventSimulation?: (scope?: "event_free" | "event_main_or_raid") => void;
  activityBonus: number;
  onChangeActivityBonus: (v: number) => void;
  selectedEventId: number | null;
  onChangeSelectedEventId: (id: number | null) => void;
  eventBonuses: EventBondPreset[];
  costMax: number;
  servantMap: Map<number, EnrichedServant>;
  equips: MasterEquip[];
  ceHoldings?: CeHolding[];
  quests: MasterQuest[];
  clearedQuestIds: Set<number>;
  favoriteCeIds: number[];
  onToggleFavoriteCe?: (ceId: number) => void;
  traitNames: Record<string, string>;
  formatTraitLabel: (t: string) => string;
  customTeams: CustomTeam[];
  inGameDecks: InGameDeck[];
  onSaveCustomTeam: (name: string, note: string) => Promise<void>;
  onLoadCustomTeam: (team: CustomTeam) => void;
  onDeleteCustomTeam: (id: string) => Promise<void>;
  onCopyInGameDeckToDraft: (deck: InGameDeck) => void;
  onOpenServantDetail?: (svtId: number) => void;
  mashPaladinMode?: boolean;
  onToggleMashPaladin?: () => void;
  embedded?: boolean;
}

export const TeamDrawer: React.FC<TeamDrawerProps> = ({
  accountKey = "",
  isOpen,
  onClose,
  slots,
  onChangeSlots,
  baseBond,
  onChangeBaseBond,
  onFlushBaseBond,
  selectedQuestLabel,
  selectedQuestId = null,
  selectedQuestCategory = "",
  eventQuestScope = "event_free",
  onSelectQuest,
  onClearQuest,
  onChangeEventQuestScope,
  onSwitchToEventSimulation,
  activityBonus,
  onChangeActivityBonus,
  selectedEventId,
  onChangeSelectedEventId,
  eventBonuses,
  costMax,
  servantMap,
  equips,
  ceHoldings,
  quests,
  clearedQuestIds,
  favoriteCeIds,
  onToggleFavoriteCe,
  traitNames,
  formatTraitLabel,
  customTeams,
  inGameDecks,
  onSaveCustomTeam,
  onLoadCustomTeam,
  onDeleteCustomTeam,
  onCopyInGameDeckToDraft,
  onOpenServantDetail,
  mashPaladinMode = false,
  onToggleMashPaladin,
  embedded = false,
}) => {
  const { activeDrag, hoverTarget, beginPointerDrag, registerHandlers } =
    useAppDrag();

  const [presetTab, setPresetTab] = useState<"custom" | "ingame">("custom");
  const [showPresets, setShowPresets] = useState(false);
  const [clearMenuOpen, setClearMenuOpen] = useState(false);
  const clearMenuRef = useRef<HTMLDivElement | null>(null);
  const [teamName, setTeamName] = useState("");
  const [saving, setSaving] = useState(false);
  const [questPickerOpen, setQuestPickerOpen] = useState(false);
  const [optimizerOpen, setOptimizerOpen] = useState(false);
  const [optimizerUndoState, setOptimizerUndoState] = useState<{
    accountKey: string;
    prevSlots: CustomTeamSlot[];
    appliedFingerprint: string;
    appliedLabel: string;
  } | null>(null);

  const slotsFingerprint = useMemo(() => teamSlotsFingerprint(slots), [slots]);

  // Auto-invalidate optimizer undo on account switch, manual team edit, preset load, or external slot replacement (R04)
  useEffect(() => {
    if (!optimizerUndoState) return;
    if (
      optimizerUndoState.accountKey !== accountKey ||
      optimizerUndoState.appliedFingerprint !== slotsFingerprint
    ) {
      setOptimizerUndoState(null);
    }
  }, [accountKey, slotsFingerprint, optimizerUndoState]);
  const [eventPickerOpen, setEventPickerOpen] = useState(false);
  const [eventSearch, setEventSearch] = useState("");
  const [eventLimit, setEventLimit] = useState(60);

  useEffect(() => {
    setEventLimit(60);
  }, [eventSearch, eventPickerOpen]);

  const [cePicker, setCePicker] = useState<{
    pos: number;
    which: "ce1" | "ce2";
  } | null>(null);

  const [quickPickerAnchor, setQuickPickerAnchor] =
    useState<ServantQuickPickerAnchor | null>(null);
  const [editingPersonalSlot, setEditingPersonalSlot] = useState<number | null>(
    null
  );
  const [confirmDeleteTeamId, setConfirmDeleteTeamId] = useState<string | null>(
    null
  );
  const confirmDeleteTimerRef = useRef<number | null>(null);

  const armDeleteCustomTeam = (teamId: string) => {
    if (confirmDeleteTeamId === teamId) {
      if (confirmDeleteTimerRef.current) {
        window.clearTimeout(confirmDeleteTimerRef.current);
        confirmDeleteTimerRef.current = null;
      }
      setConfirmDeleteTeamId(null);
      onDeleteCustomTeam(teamId);
      return;
    }
    setConfirmDeleteTeamId(teamId);
    if (confirmDeleteTimerRef.current) {
      window.clearTimeout(confirmDeleteTimerRef.current);
    }
    confirmDeleteTimerRef.current = window.setTimeout(() => {
      confirmDeleteTimerRef.current = null;
      setConfirmDeleteTeamId(null);
    }, 3200);
  };

  const ownSlotPosBySvtId = useMemo(() => {
    const m = new Map<number, number>();
    slots.forEach((s, i) => {
      if (!s.isSupport && s.svtId) {
        const norm = normalizeServantId(s.svtId);
        if (norm !== null) m.set(norm, i);
      }
    });
    return m;
  }, [slots]);

  // Capped own servants (bond 10~14 at cap) eligible for temporary Dreamfire (+1 cap) preview
  const cappedOwnSlotIndices = useMemo(() => {
    const idxs: number[] = [];
    slots.forEach((s, i) => {
      if (s.isSupport || !s.svtId) return;
      const norm = normalizeServantId(s.svtId);
      const svt = norm ? servantMap.get(norm) : undefined;
      if (svt && svt.bondCategory === "capped" && svt.bondCap < 15) {
        idxs.push(i);
      }
    });
    return idxs;
  }, [slots, servantMap]);

  const allCappedSimulating =
    cappedOwnSlotIndices.length > 0 &&
    cappedOwnSlotIndices.every((i) => Boolean(slots[i]?.simulateDreamfire));

  const toggleAllCappedDreamfire = () => {
    const nextVal = !allCappedSimulating;
    const cappedSet = new Set(cappedOwnSlotIndices);
    onChangeSlots(
      slots.map((s, i) =>
        cappedSet.has(i)
          ? { ...s, simulateDreamfire: nextVal ? true : undefined }
          : s
      )
    );
  };

  const [slotMenu, setSlotMenu] = useState<{
    x: number;
    y: number;
    pos: number;
  } | null>(null);
  const slotMenuRef = useRef<HTMLDivElement | null>(null);
  const [slotMenuPos, setSlotMenuPos] = useState<{ left: number; top: number }>({
    left: 0,
    top: 0,
  });

  useLayoutEffect(() => {
    if (!slotMenu || !slotMenuRef.current) return;
    const rect = slotMenuRef.current.getBoundingClientRect();
    const pad = 8;
    const maxX = Math.max(pad, window.innerWidth - rect.width - pad);
    const maxY = Math.max(pad, window.innerHeight - rect.height - pad);
    setSlotMenuPos({
      left: Math.max(pad, Math.min(slotMenu.x, maxX)),
      top: Math.max(pad, Math.min(slotMenu.y, maxY)),
    });
  }, [slotMenu]);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      setSlotMenu(null);
      if (
        clearMenuRef.current &&
        !clearMenuRef.current.contains(e.target as Node)
      ) {
        setClearMenuOpen(false);
      }
    };
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, []);

  useEffect(() => {
    if (!slotMenu) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setSlotMenu(null);
      }
    };
    const onDismiss = () => setSlotMenu(null);
    const onContextMenu = (e: MouseEvent) => {
      if (slotMenuRef.current?.contains(e.target as Node)) return;
      setSlotMenu(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onDismiss, true);
    window.addEventListener("resize", onDismiss);
    window.addEventListener("blur", onDismiss);
    window.addEventListener("contextmenu", onContextMenu, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onDismiss, true);
      window.removeEventListener("resize", onDismiss);
      window.removeEventListener("blur", onDismiss);
      window.removeEventListener("contextmenu", onContextMenu, true);
    };
  }, [slotMenu]);

  const ceMap = useMemo(() => {
    const m = new Map<number, MasterEquip>();
    for (const c of equips) m.set(c.id, c);
    return m;
  }, [equips]);

  const ceHoldingMap = useMemo(() => {
    const m = new Map<number, CeHolding>();
    for (const h of ceHoldings ?? []) m.set(h.ceId, h);
    return m;
  }, [ceHoldings]);

  const otherOwnSlotLabelsForPicker = useMemo(() => {
    const map = new Map<number, string[]>();
    if (!cePicker) return map;
    for (const s of slots) {
      if (s.isSupport) continue;
      const lbl = `${s.position + 1}号位`;
      if (s.ceId && !(s.position === cePicker.pos && cePicker.which === "ce1")) {
        const arr = map.get(s.ceId) ?? [];
        arr.push(lbl);
        map.set(s.ceId, arr);
      }
      if (
        s.isGrand &&
        s.secondCeId &&
        !(s.position === cePicker.pos && cePicker.which === "ce2")
      ) {
        const arr = map.get(s.secondCeId) ?? [];
        arr.push(`${lbl}·冠2`);
        map.set(s.secondCeId, arr);
      }
    }
    return map;
  }, [slots, cePicker]);

  const selectedEvent = useMemo(() => {
    if (!selectedEventId) return null;
    return eventBonuses.find((e) => e.eventId === selectedEventId) ?? null;
  }, [selectedEventId, eventBonuses]);

  const filteredEvents = useMemo(() => {
    const q = eventSearch.trim().toLowerCase();
    if (!q) return eventBonuses;
    return eventBonuses.filter((e) => e.name.toLowerCase().includes(q));
  }, [eventBonuses, eventSearch]);

  // Register custom pointer-event drag drop handlers
  useEffect(() => {
    registerHandlers({
      onDropCeToTeam: (ceId, targetPos, targetWhich) => {
        const next = applyCeSelectionToSlots(
          slots,
          targetPos,
          targetWhich,
          ceId,
          ceMap,
          ceHoldingMap
        );
        onChangeSlots(next);
      },
      onDropServantToTeam: (svtId, targetPos) => {
        const defaultCostOv =
          svtId === 800100 && mashPaladinMode ? 16 : undefined;
        const next = applyServantDropToSlots(
          slots,
          svtId,
          targetPos,
          defaultCostOv
        );
        onChangeSlots(next);
      },
      onSwapTeamSlots: (fromPos, toPos) => {
        const next = [...slots];
        const a = next[fromPos];
        const b = next[toPos];
        if (!a || !b) return;
        next[fromPos] = { ...b, position: fromPos };
        next[toPos] = { ...a, position: toPos };
        onChangeSlots(next);
      },
      onSwapTeamServant: (fromPos, toPos) => {
        const next = swapTeamServantsOnly(slots, fromPos, toPos);
        onChangeSlots(next);
      },
      onSwapTeamCe: (fromPos, fromWhich, toPos, toWhich) => {
        const src = slots[fromPos];
        const dst = slots[toPos];
        if (!src || !dst) return;
        // Support CE cannot move to or from own servants; allow Grand Support CE1 <-> CE2 swap within same slot
        if (src.isSupport !== dst.isSupport) return;
        if (src.isSupport && fromPos !== toPos) return;
        const srcCe = fromWhich === "ce1" ? src.ceId : src.secondCeId;
        const srcMlb = fromWhich === "ce1" ? src.ceMlb : src.secondCeMlb;
        const dstCe = toWhich === "ce1" ? dst.ceId : dst.secondCeId;
        const dstMlb = toWhich === "ce1" ? dst.ceMlb : dst.secondCeMlb;
        const next = slots.map((s) => ({ ...s }));
        if (fromPos === toPos) {
          // Swapping CE1 <-> CE2 on same Grand servant
          next[fromPos].ceId = fromWhich === "ce1" ? dstCe : srcCe;
          next[fromPos].ceMlb = fromWhich === "ce1" ? dstMlb : srcMlb;
          next[fromPos].secondCeId = fromWhich === "ce1" ? srcCe : dstCe;
          next[fromPos].secondCeMlb = fromWhich === "ce1" ? srcMlb : dstMlb;
        } else {
          if (fromWhich === "ce1") {
            next[fromPos].ceId = dstCe;
            next[fromPos].ceMlb = dstMlb;
          } else {
            next[fromPos].secondCeId = dstCe;
            next[fromPos].secondCeMlb = dstMlb;
          }
          if (toWhich === "ce1") {
            next[toPos].ceId = srcCe;
            next[toPos].ceMlb = srcMlb;
          } else {
            next[toPos].secondCeId = srcCe;
            next[toPos].secondCeMlb = srcMlb;
          }
        }
        onChangeSlots(next);
      },
    });
  }, [registerHandlers, slots, onChangeSlots, ceMap, ceHoldingMap]);

  const isConfirmedNonEventQuest = Boolean(
    selectedQuestId &&
      selectedQuestId > 0 &&
      selectedQuestCategory &&
      selectedQuestCategory !== "event"
  );

  const evalResult = useMemo(
    () =>
      evaluateTeamBond(
        slots,
        baseBond,
        activityBonus,
        servantMap,
        ceMap,
        selectedEvent,
        {
          ceHoldingMap,
          questContext: {
            questId: selectedQuestId,
            questCategory: selectedQuestCategory,
            eventQuestScope,
          },
        }
      ),
    [
      slots,
      baseBond,
      activityBonus,
      servantMap,
      ceMap,
      selectedEvent,
      ceHoldingMap,
      selectedQuestId,
      selectedQuestCategory,
      eventQuestScope,
    ]
  );

  if (!isOpen) return null;

  const updateSlot = (pos: number, patch: Partial<CustomTeamSlot>) => {
    let next = slots.map((s) => {
      if (s.position === pos) {
        const merged = { ...s, ...patch };
        // Clear temporary dreamfire preview whenever servant is removed or slot becomes support (R09)
        if (patch.svtId === null || merged.isSupport) {
          merged.simulateDreamfire = undefined;
        }
        return merged;
      }
      if (patch.isSupport === true && s.isSupport) {
        return { ...s, isSupport: false };
      }
      return s;
    });
    // Reconcile own-slot CEs and duplicate own servants cleanly when support slot changes:
    // keep existing occupied own servants' CEs first, never let empty former-support slot evict real CEs (R04),
    // and clear duplicate svtId on a former-support slot if it duplicates an existing own servant.
    if (patch.isSupport !== undefined) {
      const prevSupportPos = new Set(
        slots.filter((s) => s.isSupport).map((s) => s.position)
      );
      const existingOwnSvts = new Set<number>();
      for (const s of next) {
        if (!s.isSupport && !prevSupportPos.has(s.position)) {
          const nid = normalizeServantId(s.svtId);
          if (nid) existingOwnSvts.add(nid);
        }
      }
      next = next.map((s) => {
        if (!s.isSupport && prevSupportPos.has(s.position)) {
          const nid = normalizeServantId(s.svtId);
          if (nid && existingOwnSvts.has(nid)) {
            return { ...s, svtId: null, simulateDreamfire: undefined };
          }
        }
        return s;
      });
      next = reconcileOwnSlotsAfterSupportChange(
        slots,
        next,
        ceMap,
        ceHoldingMap
      );
    }
    onChangeSlots(next);
  };

  const clearServantsOnly = () => {
    onChangeSlots(
      slots.map((s) => ({
        ...s,
        svtId: null,
        costOverride: undefined,
        simulateDreamfire: undefined,
        grandBondCeMode: "none",
        personalBonus: 0,
        auraBonus: 0,
      }))
    );
    setClearMenuOpen(false);
  };

  const clearCesOnly = () => {
    onChangeSlots(
      slots.map((s) => ({
        ...s,
        ceId: null,
        ceMlb: undefined,
        secondCeId: null,
        secondCeMlb: undefined,
        grandBondCeMode: "none",
      }))
    );
    setClearMenuOpen(false);
  };

  const clearTeam = () => {
    onChangeSlots(
      Array.from({ length: 6 }, (_, i) => ({
        position: i,
        svtId: null,
        ceId: null,
        secondCeId: null,
        isGrand: false,
        grandBondCeMode: "none",
        isSupport: i === 2,
        personalBonus: 0,
        auraBonus: 0,
      }))
    );
    setClearMenuOpen(false);
  };

  const handleSave = async () => {
    const name = teamName.trim() || `编队方案 ${customTeams.length + 1}`;
    setSaving(true);
    try {
      await onSaveCustomTeam(name, "");
      setTeamName("");
      setShowPresets(true);
      setPresetTab("custom");
    } finally {
      setSaving(false);
    }
  };

  const costOver = evalResult.costUsed > costMax;

  const renderCeButton = (
    pos: number,
    which: "ce1" | "ce2",
    ceId: number | null,
    ceMlb: boolean | null | undefined,
    isSupport: boolean,
    placeholder: string,
    compact = false
  ) => {
    const ce = ceId ? ceMap.get(ceId) : undefined;
    const isDropTarget =
      hoverTarget?.kind === "team-ce" &&
      hoverTarget.pos === pos &&
      hoverTarget.which === which;
    const isForbidden = isDropTarget && hoverTarget.forbidden;
    const isAccepting = isDropTarget && !hoverTarget.forbidden;
    const canDragCeOut =
      (!isSupport || Boolean(slots[pos]?.isGrand)) && Boolean(ce);

    const isGrandFreeCe = which === "ce2" && !isSupport;
    const ceEval = evalResult.slots[pos]?.ceEvaluations?.[which] ?? null;
    const effectiveMlb = ceEval ? ceEval.isMlb : ceMlb !== false;
    const isAssumedMlb = ceEval
      ? ceEval.isAssumedMlb
      : ceMlb === null || ceMlb === undefined;
    const isSimulatedMlb = Boolean(ceEval?.simulatedMlb);
    const isDuplicateIgnored = Boolean(ceEval?.duplicateIgnored);
    const hasMlbDiff = Boolean(
      ce &&
        ce.isBondCe &&
        ((ce.baseBonusValue !== undefined &&
          Math.abs(ce.bonusValue - ce.baseBonusValue) > 1e-6) ||
          (ce.baseSupportBonus !== undefined &&
            Math.abs(ce.supportBonus - ce.baseSupportBonus) > 1e-6))
    );

    const mlbBtnStyle = !effectiveMlb
      ? {
          background: "var(--status-warn-bg)",
          borderColor: "var(--status-warn)",
          color: "var(--status-warn)",
        }
      : isSimulatedMlb
      ? {
          background: "var(--status-np-bg)",
          borderColor: "var(--status-np)",
          color: "var(--status-np)",
        }
      : isAssumedMlb
      ? {
          background: "var(--bg-card)",
          borderColor: "var(--border-strong)",
          color: "var(--text-muted)",
        }
      : {
          background: "var(--accent-gold-bg)",
          borderColor: "var(--accent-gold-border)",
          color: "var(--accent-gold)",
        };

    const mlbBtnTitle = isSimulatedMlb
      ? "超出仓库满破库存，当前按假设满破模拟计算；点击可切回未满破"
      : isAssumedMlb
      ? "旧方案未记录突破状态，默认按满破计算；点击切换满破/未满破"
      : "点击切换此礼装为满破或未满破";

    const tooltipText = ce
      ? `${ce.name} (${isGrandFreeCe ? "0C · 冠位第2礼装免Cost" : `C${ce.cost}`})\n${ce.detail}\n${
          isSupport
            ? slots[pos]?.isGrand
              ? "（助战冠位礼装：可点击更换或在本槽内互换位置，不可与自有从者礼装互换）"
              : "（助战礼装：可点击更换或从礼装页拖入，不可与自有从者礼装互换）"
            : "（点击更换｜按住可拖到其他自有从者互换礼装｜点右侧 × 单独卸下）"
        }`
      : `${placeholder}（点击选择或从礼装页直接拖入）`;

    const handleCePointerDown = (e: React.PointerEvent) => {
      e.stopPropagation();
      if ((e.target as HTMLElement).closest("button")) return;
      if (!canDragCeOut || !ce) return;
      beginPointerDrag(
        {
          kind: "team-ce",
          fromPos: pos,
          fromWhich: which,
          fromSupport: isSupport,
          ceId: ce.id,
          name: ce.name,
          face: resolveFgoImageUrl(ce.face),
        },
        e
      );
    };

    const cellSurfaceStyle: React.CSSProperties = {
      background: isForbidden
        ? "var(--status-danger-bg)"
        : isAccepting
        ? "var(--accent-gold-bg)"
        : "var(--bg-control)",
      borderColor: isForbidden
        ? "var(--status-danger)"
        : isAccepting
        ? "var(--accent-gold-border)"
        : "var(--border-subtle)",
      borderStyle: isDropTarget ? "dashed" : "solid",
    };

    const compactBonusLabel = (raw?: string): string => {
      if (!raw) return "";
      return raw
        .replace(/^特性/, "✧")
        .replace(/^助战/, "")
        .replace(/（[^）]*）/g, "")
        .trim();
    };
    const compactInactiveLabel = (raw?: string): string => {
      if (!raw) return "";
      if (raw.includes("重复")) return "重复";
      if (raw.includes("助战")) return "助无效";
      if (raw.includes("活动")) return "活动限";
      return raw.slice(0, 4);
    };

    if (compact) {
      const shortVal = compactBonusLabel(ceEval?.effectiveBonusText);
      const shortInactive = compactInactiveLabel(ceEval?.inactiveReason);
      return (
        <div
          role="button"
          tabIndex={0}
          data-drop-kind="team-ce"
          data-drop-pos={pos}
          data-drop-which={which}
          data-drop-support={String(isSupport)}
          onClick={() => setCePicker({ pos, which })}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setCePicker({ pos, which });
            }
          }}
          onPointerDown={handleCePointerDown}
          title={tooltipText}
          className={`group/ce relative min-w-0 w-full overflow-hidden rounded-lg px-1 py-1 flex flex-col justify-center gap-0.5 text-left transition-[border-color,background-color,box-shadow] duration-150 hover:border-[var(--border-strong)] hover:shadow-xs border ${
            canDragCeOut ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"
          }`}
          style={cellSurfaceStyle}
        >
          {ce ? (
            <>
              {/* Row 1: Fixed 24px CE Avatar + inline MLB pill (ample horizontal room, zero collision with X) */}
              <div className="flex items-center justify-between gap-1 min-w-0">
                <div className="flex items-center gap-1 min-w-0 flex-1">
                  <div className="relative w-[24px] h-[24px] shrink-0">
                    <img
                      src={resolveFgoImageUrl(ce.face)}
                      alt={ce.name}
                      draggable={false}
                      className="w-[24px] h-[24px] rounded border object-cover transition-transform duration-150 ease-out group-hover/ce:scale-[1.06]"
                      style={{ borderColor: "var(--rarity-5)" }}
                    />
                    <span
                      className={`absolute -bottom-0.5 -left-0.5 px-0.5 rounded text-[8px] font-bold leading-none border ${
                        isGrandFreeCe
                          ? "bg-emerald-950/95 border-emerald-400/70 text-emerald-200"
                          : isSupport
                          ? "bg-sky-950/95 border-sky-400/70 text-sky-200"
                          : "bg-slate-900/90 border-slate-400/50 text-slate-100"
                      }`}
                    >
                      {isGrandFreeCe ? "0C" : isSupport ? "助" : `C${ce.cost}`}
                    </span>
                  </div>
                  <span
                    className="text-[10px] font-medium truncate leading-tight hidden @[210px]:inline min-w-0 flex-1"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {ce.name}
                  </span>
                </div>
                {hasMlbDiff && !isDuplicateIgnored && (
                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      const nextMlb = !effectiveMlb;
                      if (which === "ce1") updateSlot(pos, { ceMlb: nextMlb });
                      else updateSlot(pos, { secondCeMlb: nextMlb });
                    }}
                    title={mlbBtnTitle}
                    className="shrink-0 whitespace-nowrap px-1 py-0.2 rounded border text-[9px] font-semibold cursor-pointer leading-tight transition-transform duration-100 active:scale-90"
                    style={mlbBtnStyle}
                  >
                    {!effectiveMlb
                      ? "未"
                      : isSimulatedMlb
                      ? "拟"
                      : isAssumedMlb
                      ? "默"
                      : "满"}
                  </button>
                )}
              </div>
              {/* Row 2: Full-width bonus label (+20% / +5%) with hover X tucked into bottom-right whitespace */}
              <div
                className="text-[10px] leading-tight font-semibold tabular-nums truncate min-w-0 pr-3"
                style={{ color: "var(--text-secondary)" }}
              >
                {shortVal ? (
                  <span style={{ color: "var(--status-bond)" }}>{shortVal}</span>
                ) : shortInactive ? (
                  <span style={{ color: "var(--status-danger)" }}>
                    {shortInactive}
                  </span>
                ) : isGrandFreeCe ? (
                  <span style={{ color: "var(--status-safe)" }}>0C免</span>
                ) : (
                  <span>C{ce.cost}</span>
                )}
              </div>
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  if (which === "ce1")
                    updateSlot(pos, { ceId: null, ceMlb: undefined });
                  else
                    updateSlot(pos, { secondCeId: null, secondCeMlb: undefined });
                }}
                title="单独卸下此礼装"
                className="absolute bottom-0.5 right-0.5 w-3.5 h-3.5 inline-flex items-center justify-center rounded opacity-0 group-hover/ce:opacity-100 focus:opacity-100 hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger)] cursor-pointer transition-[opacity,background-color,color,transform] active:scale-90"
                style={{
                  background: "var(--bg-control)",
                  color: "var(--text-muted)",
                }}
              >
                <X className="w-2.5 h-2.5" />
              </button>
            </>
          ) : (
            <div
              className="flex items-center justify-center gap-0.5 text-[10px] py-1 min-w-0"
              style={{
                color: isForbidden
                  ? "var(--status-danger)"
                  : isAccepting
                  ? "var(--accent-gold)"
                  : "var(--text-muted)",
              }}
            >
              <ImagePlus className="w-3 h-3 shrink-0" />
              <span className="truncate">
                {isForbidden
                  ? "禁换"
                  : isAccepting
                  ? "装备"
                  : which === "ce2"
                  ? "0C礼"
                  : "礼装1"}
              </span>
            </div>
          )}
        </div>
      );
    }

    return (
      <div
        role="button"
        tabIndex={0}
        data-drop-kind="team-ce"
        data-drop-pos={pos}
        data-drop-which={which}
        data-drop-support={String(isSupport)}
        onClick={() => setCePicker({ pos, which })}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setCePicker({ pos, which });
          }
        }}
        onPointerDown={handleCePointerDown}
        title={tooltipText}
        className={`group/ce w-full rounded-lg pl-1.5 pr-[3px] py-1 flex items-center gap-1.5 text-left transition-[border-color,background-color,box-shadow] duration-150 hover:border-[var(--border-strong)] hover:shadow-xs border ${
          canDragCeOut ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"
        }`}
        style={cellSurfaceStyle}
      >
        {ce ? (
          <>
            <div className="relative w-6 h-6 shrink-0">
              <img
                src={resolveFgoImageUrl(ce.face)}
                alt={ce.name}
                draggable={false}
                className="w-6 h-6 rounded border object-cover transition-transform duration-150 ease-out group-hover/ce:scale-[1.06]"
                style={{ borderColor: "var(--rarity-5)" }}
              />
              <span
                className={`absolute -bottom-0.5 -left-0.5 px-0.5 rounded text-[8px] font-bold leading-none border ${
                  isGrandFreeCe
                    ? "bg-emerald-950/95 border-emerald-400/70 text-emerald-200"
                    : isSupport
                    ? "bg-sky-950/95 border-sky-400/70 text-sky-200"
                    : "bg-slate-900/90 border-slate-400/50 text-slate-100"
                }`}
              >
                {isGrandFreeCe ? "0C" : isSupport ? "助" : `C${ce.cost}`}
              </span>
            </div>
            <div className="min-w-0 flex-1">
              <div
                className="text-[11px] font-medium truncate leading-tight"
                style={{ color: "var(--text-primary)" }}
              >
                {ce.name}
              </div>
              <div
                className="text-[10px] leading-tight flex items-center gap-1 min-w-0 mt-0.5"
                style={{ color: "var(--text-secondary)" }}
              >
                <span className="truncate min-w-0 font-semibold tabular-nums">
                  {ceEval?.effectiveBonusText ? (
                    <span style={{ color: "var(--status-bond)" }}>
                      <span className="hidden @[175px]:inline">
                        {ceEval.effectiveBonusText}
                      </span>
                      <span className="@[175px]:hidden">
                        {compactBonusLabel(ceEval.effectiveBonusText)}
                      </span>
                    </span>
                  ) : ceEval?.inactiveReason ? (
                    <span style={{ color: "var(--status-danger)" }}>
                      [{compactInactiveLabel(ceEval.inactiveReason)}]
                    </span>
                  ) : (
                    <span>{isGrandFreeCe ? "0C免" : `C${ce.cost}`}</span>
                  )}
                </span>
                {hasMlbDiff && !isDuplicateIgnored && (
                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      const nextMlb = !effectiveMlb;
                      if (which === "ce1") updateSlot(pos, { ceMlb: nextMlb });
                      else updateSlot(pos, { secondCeMlb: nextMlb });
                    }}
                    title={mlbBtnTitle}
                    className="shrink-0 whitespace-nowrap px-1 rounded border text-[9px] font-semibold cursor-pointer leading-tight transition-transform duration-100 active:scale-90"
                    style={mlbBtnStyle}
                  >
                    <span className="hidden @[175px]:inline">
                      {!effectiveMlb
                        ? "未满破"
                        : isSimulatedMlb
                        ? "模拟"
                        : isAssumedMlb
                        ? "默认满"
                        : "满破"}
                    </span>
                    <span className="@[175px]:hidden">
                      {!effectiveMlb
                        ? "未"
                        : isSimulatedMlb
                        ? "拟"
                        : isAssumedMlb
                        ? "默"
                        : "满"}
                    </span>
                  </button>
                )}
              </div>
            </div>
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                if (which === "ce1") updateSlot(pos, { ceId: null, ceMlb: undefined });
                else updateSlot(pos, { secondCeId: null, secondCeMlb: undefined });
              }}
              title="单独卸下此礼装"
              className="w-4 h-4 inline-flex items-center justify-center rounded opacity-0 group-hover/ce:opacity-100 focus:opacity-100 hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger)] shrink-0 cursor-pointer transition-opacity"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="w-3 h-3" />
            </button>
          </>
        ) : (
          <div
            className="flex items-center gap-1 text-[10px] py-0.5"
            style={{
              color: isForbidden
                ? "var(--status-danger)"
                : isAccepting
                ? "var(--accent-gold)"
                : "var(--text-muted)",
            }}
          >
            <ImagePlus className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              {isForbidden
                ? "助战礼装不可互换"
                : isAccepting
                ? "松手装备礼装"
                : placeholder}
            </span>
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      <div
        className={
          embedded
            ? "anim-drawer-top shrink-0 z-20 border-b backdrop-blur-md shadow-lg max-h-[56vh] overflow-y-auto"
            : "anim-drawer-top sticky top-[var(--app-header-h)] z-20 border-b backdrop-blur-md shadow-xl max-h-[56vh] overflow-y-auto"
        }
        style={{
          background: "var(--bg-panel)",
          borderColor: "var(--accent-gold-border)",
        }}
      >
        {/* Summary & Controls Bar — unified rem height (h-[1.875rem]) scales cleanly with UI scale */}
        <div className="px-3 py-2 border-b chaldea-divider flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {/* Quest Picker (fixed rem width + inline clear X prevents layout shift) + Base Bond (#B2) */}
            <div className="flex items-center gap-1 text-xs">
              <div
                className="w-[12.5rem] h-[1.875rem] inline-flex items-center rounded-lg border transition-colors duration-150 overflow-hidden"
                style={
                  selectedQuestLabel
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
                <button
                  type="button"
                  onClick={() => setQuestPickerOpen(true)}
                  title={selectedQuestLabel || "从国服关卡表选择基础羁绊"}
                  className="icon-anim-bounce-y active:scale-[0.98] flex-1 min-w-0 h-full inline-flex items-center gap-1.5 pl-2 pr-1 font-medium cursor-pointer text-left hover:brightness-105 transition-transform"
                >
                  <MapPin className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--accent-gold)" }} />
                  <span className="truncate flex-1 min-w-0">
                    {selectedQuestLabel || "选择关卡..."}
                  </span>
                </button>
                {selectedQuestLabel && onClearQuest && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onClearQuest();
                    }}
                    title="取消选定关卡（如为戴冠战将同时取消自动职阶筛选）"
                    aria-label="取消选定关卡"
                    className="h-full px-1.5 inline-flex items-center justify-center hover:bg-black/10 cursor-pointer shrink-0 transition-colors"
                    style={{ color: "var(--accent-gold)" }}
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
              {(() => {
                const nextUp = stepBaseBondTier(baseBond, 1);
                const nextDown = stepBaseBondTier(baseBond, -1);
                const applyStep = (dir: 1 | -1) => {
                  const stepped = stepBaseBondTier(baseBond, dir);
                  onChangeBaseBond(stepped.bond);
                  // Flush after stepping so persisted setting stays in sync
                  setTimeout(() => onFlushBaseBond?.(), 0);
                };
                return (
                  <div
                    className="h-[1.875rem] inline-flex items-stretch rounded-lg chaldea-input overflow-hidden focus-within:border-[var(--accent-gold-border)]"
                    title="关卡基础羁绊值（可直接手动输入，右侧上下箭头按 FGO 常见关卡档位切换）"
                  >
                    <input
                      type="number"
                      min={0}
                      value={baseBond}
                      onChange={(e) => {
                        onChangeBaseBond(Math.max(0, Number(e.target.value) || 0));
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "ArrowUp") {
                          e.preventDefault();
                          applyStep(1);
                        } else if (e.key === "ArrowDown") {
                          e.preventDefault();
                          applyStep(-1);
                        }
                      }}
                      onBlur={() => onFlushBaseBond?.()}
                      className="no-native-spinner w-13 bg-transparent px-1.5 font-semibold text-xs tabular-nums focus:outline-none"
                      style={{ color: "var(--accent-gold)" }}
                    />
                    <div
                      className="flex flex-col border-l shrink-0"
                      style={{ borderColor: "var(--border-subtle)" }}
                    >
                      <button
                        type="button"
                        onClick={() => applyStep(1)}
                        title={
                          nextUp.label
                            ? `升至下一档：${nextUp.bond}（${nextUp.label}）`
                            : `增加至：${nextUp.bond}`
                        }
                        aria-label="升高基础羁绊档位"
                        className="flex-1 px-1 flex items-center justify-center hover:bg-[var(--bg-subtle)] cursor-pointer leading-none transition-colors"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <ChevronUp className="w-2.5 h-2.5" />
                      </button>
                      <button
                        type="button"
                        disabled={baseBond <= 0}
                        onClick={() => applyStep(-1)}
                        title={
                          nextDown.label
                            ? `降至上一档：${nextDown.bond}（${nextDown.label}）`
                            : `降低至：${nextDown.bond}`
                        }
                        aria-label="降低基础羁绊档位"
                        className="flex-1 px-1 flex items-center justify-center border-t hover:bg-[var(--bg-subtle)] cursor-pointer leading-none transition-colors disabled:opacity-35 disabled:cursor-not-allowed"
                        style={{
                          color: "var(--text-secondary)",
                          borderColor: "var(--border-subtle)",
                        }}
                      >
                        <ChevronDown className="w-2.5 h-2.5" />
                      </button>
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* Event Servant Bond Bonus Auto-Import Picker */}
            <div className="flex items-center gap-1 text-xs">
              <button
                type="button"
                onClick={() => setEventPickerOpen(true)}
                title={
                  selectedEvent
                    ? `当前已套用活动从者羁绊加成：${selectedEvent.name}（${selectedEvent.bonuses.length} 名特攻加成从者）`
                    : "选择当期国服活动，自动套用活动从者个人/全队羁绊加成"
                }
                className="icon-anim-pop active:scale-[0.97] h-[1.875rem] inline-flex items-center gap-1 px-2 rounded-lg border font-medium transition-[color,background-color,border-color,transform] duration-150 cursor-pointer hover:bg-[var(--bg-control-hover)]"
                style={
                  selectedEvent
                    ? {
                        background: "var(--status-bond-bg)",
                        borderColor: "var(--status-bond)",
                        color: "var(--status-bond)",
                      }
                    : {
                        background: "var(--bg-control)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-secondary)",
                      }
                }
              >
                <CalendarHeart className="w-3.5 h-3.5 shrink-0" />
                {selectedEvent ? (
                  <span className="max-w-[7rem] truncate">
                    {selectedEvent.name}
                  </span>
                ) : (
                  <span className="whitespace-nowrap">当期活动加成</span>
                )}
              </button>
              {selectedEvent && isConfirmedNonEventQuest && (
                <button
                  type="button"
                  onClick={() => onSwitchToEventSimulation?.("event_free")}
                  title="当前所选为常驻关卡，活动限定礼装与加成不会计入；点击切为活动本模拟（保留当前基础羁绊值）"
                  className="h-[1.875rem] px-1.5 rounded-lg border text-[10px] font-medium cursor-pointer"
                  style={{
                    background: "var(--status-warn-bg)",
                    borderColor: "var(--status-warn)",
                    color: "var(--status-warn)",
                  }}
                >
                  常驻本·切活动模拟
                </button>
              )}
              {selectedEvent && !isConfirmedNonEventQuest && (
                <button
                  type="button"
                  onClick={() =>
                    onChangeEventQuestScope?.(
                      eventQuestScope === "event_main_or_raid"
                        ? "event_free"
                        : "event_main_or_raid"
                    )
                  }
                  title="切换活动关卡场景：部分活动礼装（如越过大洪水/空荡庭园）仅限活动主线与团体战生效"
                  className="h-[1.875rem] px-1.5 rounded-lg border text-[10px] font-medium cursor-pointer"
                  style={
                    eventQuestScope === "event_main_or_raid"
                      ? {
                          background: "var(--status-safe-bg)",
                          borderColor: "var(--status-safe)",
                          color: "var(--status-safe)",
                        }
                      : {
                          background: "var(--bg-control)",
                          borderColor: "var(--border-subtle)",
                          color: "var(--text-secondary)",
                        }
                  }
                >
                  {eventQuestScope === "event_main_or_raid"
                    ? "主线/团体战"
                    : "活动自由本"}
                </button>
              )}
              {selectedEvent && (
                <button
                  type="button"
                  onClick={() => onChangeSelectedEventId(null)}
                  title="清除当期活动从者加成"
                  className="h-[1.875rem] w-[1.875rem] inline-flex items-center justify-center rounded-lg hover:bg-[var(--bg-subtle)] cursor-pointer"
                  style={{ color: "var(--text-muted)" }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {(evalResult.hasDuplicateCeConflict || evalResult.hasSimulatedMlb) && (
              <button
                type="button"
                onClick={() =>
                  onChangeSlots(
                    normalizeTeamOwnCesToInventory(slots, ceMap, ceHoldingMap)
                  )
                }
                title="检测到超出持有/唯一上限的重复礼装或模拟满破；点击一键按实际仓库库存修正"
                className="h-[1.875rem] inline-flex items-center gap-1 px-2 rounded-lg border text-[11px] font-semibold cursor-pointer"
                style={{
                  background: "var(--status-warn-bg)",
                  borderColor: "var(--status-warn)",
                  color: "var(--status-warn)",
                }}
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                {evalResult.hasDuplicateCeConflict ? "重复礼装未计入" : "含模拟满破"} · 按库存修正
              </button>
            )}

            <div
              className="h-[1.875rem] inline-flex items-center gap-0.5 rounded-lg chaldea-input px-1.5 text-xs"
              title="全队通用额外羁绊加成%（如全局活动加成/灵脉等）"
            >
              <span className="text-[11px] shrink-0" style={{ color: "var(--text-muted)" }}>
                全局
              </span>
              <input
                type="number"
                min={0}
                step={10}
                value={Math.round(activityBonus * 100)}
                onChange={(e) =>
                  onChangeActivityBonus(
                    Math.max(0, (Number(e.target.value) || 0) / 100)
                  )
                }
                className="no-native-spinner w-7 bg-transparent text-xs font-semibold tabular-nums text-right focus:outline-none"
                style={{ color: "var(--text-primary)" }}
              />
              <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>%</span>
            </div>

            {cappedOwnSlotIndices.length > 0 && (
              <button
                type="button"
                onClick={toggleAllCappedDreamfire}
                title={
                  allCappedSimulating
                    ? "点击关闭全队模拟喂梦火预览，恢复真实羁绊上限"
                    : `当前编队中有 ${cappedOwnSlotIndices.length} 名已满当前羁绊上限的从者，点击一键临时模拟喂 1 个梦火并预览获取羁绊`
                }
                className="icon-anim-pop active:scale-[0.97] h-[1.875rem] inline-flex items-center gap-1 px-2 rounded-lg text-xs font-medium border transition-[color,background-color,border-color,transform] cursor-pointer whitespace-nowrap"
                style={
                  allCappedSimulating
                    ? {
                        background: "var(--status-bond-bg)",
                        borderColor: "var(--status-bond)",
                        color: "var(--status-bond)",
                        fontWeight: 600,
                      }
                    : {
                        background: "var(--bg-control)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--status-bond)",
                      }
                }
              >
                <Flame className="w-3.5 h-3.5" />
                <span>
                  {allCappedSimulating
                    ? `已拟梦火 (${evalResult.simulatedDreamfireCount})`
                    : `全队拟梦火 (${cappedOwnSlotIndices.length})`}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setOptimizerOpen(true)}
              title="根据当前自出从者、Cost 上限与库存自动求解羁绊最大化的自出礼装、可选站位优化及 2~3 套实用助战推荐"
              className="chaldea-lift-sm icon-anim-swing active:scale-[0.97] h-[1.875rem] inline-flex items-center gap-1 px-2.5 rounded-lg text-xs font-semibold border cursor-pointer hover:brightness-110 whitespace-nowrap"
              style={{
                background: "var(--accent-cyan-bg)",
                borderColor: "var(--accent-cyan-border)",
                color: "var(--accent-cyan)",
              }}
            >
              <Wand2 className="w-3.5 h-3.5" />
              <span>智能配礼装</span>
            </button>

            {optimizerUndoState &&
              optimizerUndoState.accountKey === accountKey &&
              optimizerUndoState.appliedFingerprint === slotsFingerprint && (
              <button
                type="button"
                onClick={() => {
                  if (
                    optimizerUndoState.accountKey !== accountKey ||
                    optimizerUndoState.appliedFingerprint !== slotsFingerprint
                  ) {
                    setOptimizerUndoState(null);
                    return;
                  }
                  onChangeSlots(optimizerUndoState.prevSlots);
                  setOptimizerUndoState(null);
                }}
                title={`点击撤销刚刚应用的「${optimizerUndoState.appliedLabel}」，恢复应用前的配队`}
                className="h-[1.875rem] inline-flex items-center gap-1 px-2 rounded-lg text-xs font-medium border transition-colors cursor-pointer hover:bg-[var(--bg-control-hover)] whitespace-nowrap"
                style={{
                  background: "var(--bg-control)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                <Undo2 className="w-3.5 h-3.5" style={{ color: "var(--accent-gold)" }} />
                <span>撤回配装</span>
              </button>
            )}
          </div>

          {/* Row 2 / Right Group: Read-Only Cost+Bond Metrics Strip + Preset Actions (#B5) */}
          <div className="flex flex-wrap items-center gap-1.5">
            <div
              className="h-[1.875rem] inline-flex items-center gap-2 px-2.5 rounded-lg text-xs tabular-nums"
              style={{
                background: costOver
                  ? "var(--status-danger-bg)"
                  : "var(--bg-subtle)",
              }}
            >
              <span
                className="font-medium whitespace-nowrap"
                style={{
                  color: costOver
                    ? "var(--status-danger)"
                    : "var(--text-secondary)",
                }}
              >
                Cost{" "}
                <strong
                  style={{
                    color: costOver
                      ? "var(--status-danger)"
                      : "var(--text-primary)",
                  }}
                >
                  {evalResult.costUsed}/{costMax}
                </strong>
              </span>
              <span
                className="w-px h-3.5 shrink-0"
                style={{ background: "var(--border-strong)" }}
              />
              <span
                className="font-semibold whitespace-nowrap"
                style={{ color: "var(--accent-gold)" }}
              >
                总羁绊 {evalResult.totalBondPoints.toLocaleString()}
                {evalResult.avgOwnBondPoints > 0 && (
                  <span
                    className="ml-1 font-normal"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    (均 {evalResult.avgOwnBondPoints.toLocaleString()})
                  </span>
                )}
                {evalResult.maxBond15Count > 0 && (
                  <span className="ml-1 opacity-85">
                    · 15绊×{evalResult.maxBond15Count}
                  </span>
                )}
                {evalResult.simulatedDreamfireCount > 0 && (
                  <span
                    className="ml-1"
                    style={{ color: "var(--status-bond)" }}
                  >
                    · 拟梦火×{evalResult.simulatedDreamfireCount}
                  </span>
                )}
              </span>
            </div>

            <input
              type="text"
              value={teamName}
              onChange={(e) => setTeamName(e.target.value)}
              placeholder="方案名..."
              className="h-[1.875rem] w-28 rounded-lg chaldea-input px-2 text-xs"
            />
            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="chaldea-lift-sm icon-anim-pop active:scale-[0.97] h-[1.875rem] inline-flex items-center gap-1 px-2.5 rounded-lg font-semibold text-xs disabled:opacity-50 cursor-pointer hover:opacity-90 whitespace-nowrap"
              style={{
                background: "var(--accent-gold)",
                color: "var(--accent-gold-ink)",
              }}
            >
              <Save className="w-3.5 h-3.5" />
              保存
            </button>
            <button
              type="button"
              onClick={() => setShowPresets(!showPresets)}
              className="chaldea-lift-sm active:scale-[0.97] h-[1.875rem] inline-flex items-center px-2.5 rounded-lg text-xs font-medium border cursor-pointer hover:bg-[var(--bg-control-hover)] whitespace-nowrap"
              style={
                showPresets
                  ? {
                      background: "var(--accent-gold-bg)",
                      borderColor: "var(--accent-gold-border)",
                      color: "var(--accent-gold)",
                    }
                  : {
                      background: "var(--bg-control)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }
              }
            >
              方案 ({customTeams.length}/{inGameDecks.length})
            </button>
            <div ref={clearMenuRef} className="relative">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setClearMenuOpen((prev) => !prev);
                }}
                title="清空从者 / 清空礼装 / 清空全部"
                className="icon-anim-spin active:scale-[0.97] h-[1.875rem] inline-flex items-center gap-1 px-2 rounded-lg text-xs font-medium border transition-[color,background-color,border-color,transform] duration-150 cursor-pointer hover:bg-[var(--bg-control-hover)] whitespace-nowrap"
                style={
                  clearMenuOpen
                    ? {
                        background: "var(--status-danger-bg)",
                        borderColor: "var(--status-danger)",
                        color: "var(--status-danger)",
                      }
                    : {
                        background: "var(--bg-control)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-secondary)",
                      }
                }
              >
                <RotateCcw className="w-3.5 h-3.5" />
                清空
                <ChevronDown
                  className={`w-3 h-3 opacity-75 transition-transform duration-150 ${
                    clearMenuOpen ? "rotate-180" : ""
                  }`}
                />
              </button>
              {clearMenuOpen && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="anim-modal-pop absolute right-0 top-full mt-1 z-40 w-36 rounded-xl border shadow-xl p-1 flex flex-col gap-0.5 text-xs"
                  style={{
                    background: "var(--bg-panel-solid)",
                    borderColor: "var(--border-strong)",
                  }}
                >
                  <button
                    type="button"
                    onClick={clearServantsOnly}
                    className="w-full px-2.5 py-1.5 rounded-lg text-left flex items-center gap-2 hover:bg-[var(--bg-subtle)] cursor-pointer transition-colors"
                    style={{ color: "var(--text-primary)" }}
                    title="仅卸下全部从者，保留礼装、冠位与助战位设置"
                  >
                    <UserMinus className="w-3.5 h-3.5 shrink-0 opacity-80" />
                    清空从者
                  </button>
                  <button
                    type="button"
                    onClick={clearCesOnly}
                    className="w-full px-2.5 py-1.5 rounded-lg text-left flex items-center gap-2 hover:bg-[var(--bg-subtle)] cursor-pointer transition-colors"
                    style={{ color: "var(--text-primary)" }}
                    title="仅卸下全部礼装（含冠位副礼装），保留从者与冠位设置"
                  >
                    <ImagePlus className="w-3.5 h-3.5 shrink-0 opacity-80" />
                    清空礼装
                  </button>
                  <div className="my-0.5 border-t chaldea-divider" />
                  <button
                    type="button"
                    onClick={clearTeam}
                    className="w-full px-2.5 py-1.5 rounded-lg text-left flex items-center gap-2 hover:bg-[var(--status-danger-bg)] cursor-pointer transition-colors font-medium"
                    style={{ color: "var(--status-danger)" }}
                    title="清空整支队伍（从者、礼装、冠位与加成全部重置）"
                  >
                    <Trash2 className="w-3.5 h-3.5 shrink-0" />
                    清空全部
                  </button>
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              title="收起配队栏"
              className="group/close h-[1.875rem] w-[1.875rem] inline-flex items-center justify-center rounded-lg hover:bg-[var(--bg-subtle)] active:scale-90 cursor-pointer transition-[background-color,transform] duration-150"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="w-4 h-4 transition-transform duration-200 ease-out group-hover/close:rotate-90" />
            </button>
          </div>
        </div>

        {/* 6 Team Slots with Custom Pointer Drag-to-Swap */}
        <div className="p-2 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-1.5">
          {slots.map((slot, idx) => {
            const normSvtId = normalizeServantId(slot.svtId);
            const svt = normSvtId ? servantMap.get(normSvtId) : undefined;
            const ev = evalResult.slots[idx];
            const isFront = idx < 3;
            const willOverflow =
              svt &&
              !slot.isSupport &&
              svt.bondCategory === "active" &&
              ev.bondPoints > 0 &&
              svt.needCurrentCap < ev.bondPoints;
            const canUseBondCe = !svt || svt.bondRank >= 10;

            const isSlotDropHover =
              hoverTarget?.kind === "team-slot" &&
              hoverTarget.pos === idx &&
              activeDrag?.kind === "team-slot" &&
              activeDrag.fromPos !== idx;

            const isServantSwapHover =
              activeDrag?.kind === "team-servant" &&
              hoverTarget?.kind === "team-servant" &&
              hoverTarget.pos === idx &&
              activeDrag.fromPos !== idx;

            const isServantPoolHover =
              activeDrag?.kind === "servant-from-pool" &&
              (hoverTarget?.kind === "team-servant" ||
                hoverTarget?.kind === "team-slot") &&
              hoverTarget.pos === idx;

            const isServantRowHighlight =
              isServantSwapHover || isServantPoolHover;

            const isBeingDragged =
              activeDrag?.kind === "team-slot" && activeDrag.fromPos === idx;

            const isServantBeingDragged =
              activeDrag?.kind === "team-servant" && activeDrag.fromPos === idx;

            const startSlotDrag = (e: React.PointerEvent) => {
              const el = e.target as HTMLElement;
              if (el.closest("button, input, select")) return;
              beginPointerDrag(
                {
                  kind: "team-slot",
                  fromPos: idx,
                  label: svt
                    ? `${idx + 1}号位 · ${svt.master.name}`
                    : slot.isSupport
                    ? `${idx + 1}号位 · 助战位`
                    : `${idx + 1}号位`,
                  face: svt ? resolveFgoImageUrl(svt.master.face) : undefined,
                },
                e
              );
            };

            return (
              <div
                key={idx}
                data-drop-kind="team-slot"
                data-drop-pos={idx}
                data-drop-support={String(slot.isSupport)}
                onDragStart={(e) => e.preventDefault()}
                onPointerDown={(e) => {
                  const el = e.target as HTMLElement;
                  if (el.closest("button, input, select")) return;
                  if (el.closest("[data-drop-kind='team-ce']")) return;
                  if (svt && el.closest("[data-drop-kind='team-servant']")) return;
                  startSlotDrag(e);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  const pad = 8;
                  setSlotMenuPos({
                    left: Math.max(pad, Math.min(e.clientX, window.innerWidth - 198)),
                    top: Math.max(pad, Math.min(e.clientY, window.innerHeight - 228)),
                  });
                  setSlotMenu({ x: e.clientX, y: e.clientY, pos: idx });
                }}
                style={{
                  background: isSlotDropHover
                    ? "var(--accent-gold-bg)"
                    : slot.isGrand
                    ? "var(--accent-gold-bg)"
                    : slot.isSupport
                    ? "var(--accent-cyan-bg)"
                    : "var(--bg-card)",
                  borderColor: isSlotDropHover
                    ? "var(--accent-gold-border)"
                    : isServantPoolHover
                    ? slot.isSupport
                      ? "var(--accent-cyan-border)"
                      : "var(--accent-gold-border)"
                    : slot.isGrand
                    ? "var(--accent-gold-border)"
                    : slot.isSupport
                    ? "var(--accent-cyan-border)"
                    : "var(--border-subtle)",
                  borderStyle:
                    isSlotDropHover ||
                    (!svt &&
                      !slot.ceId &&
                      !slot.secondCeId &&
                      !slot.isGrand &&
                      !slot.isSupport)
                      ? "dashed"
                      : "solid",
                  opacity: isBeingDragged ? 0.55 : 1,
                }}
                className="group/slot @container h-full rounded-xl border p-1.5 flex flex-col gap-1.5 text-xs select-none transition-[border-color,background-color,box-shadow,opacity] duration-150 hover:shadow-md"
              >
                {/* Layer C — Compact Single-Line Draggable Slot Header */}
                <div
                  title="按住拖动整列槽位换位（含从者、礼装、冠位与助战身份）"
                  className="flex items-center justify-between gap-1 flex-nowrap min-w-0 cursor-grab active:cursor-grabbing"
                >
                  <span
                    className="text-[11px] font-bold flex items-center gap-0.5 whitespace-nowrap shrink-0 tabular-nums"
                    style={{
                      color: isFront
                        ? "var(--text-primary)"
                        : "var(--text-secondary)",
                    }}
                    title={
                      isFront
                        ? `前排 ${idx + 1} 号位（按住拖动整列换位）`
                        : `后排 ${idx + 1} 号位（按住拖动整列换位）`
                    }
                  >
                    <GripHorizontal className="w-3 h-3 opacity-55 shrink-0" />
                    {idx + 1}
                  </span>
                  <div
                    className={`flex items-center gap-1 pr-0.5 shrink-0 flex-nowrap transition-opacity ${
                      !svt && !slot.ceId && !slot.secondCeId && !slot.isGrand && !slot.isSupport
                        ? "opacity-65 group-hover/slot:opacity-100"
                        : ""
                    }`}
                  >
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() =>
                        updateSlot(idx, {
                          isGrand: !slot.isGrand,
                          secondCeId: !slot.isGrand ? slot.secondCeId : null,
                          grandBondCeMode: !slot.isGrand
                            ? slot.grandBondCeMode
                            : "none",
                        })
                      }
                      title="切换冠位模式（2张自选礼装并排 + 专属10绊礼装）"
                      className={`icon-anim-swing active:scale-90 inline-flex items-center gap-0.5 rounded border text-[10px] leading-none whitespace-nowrap shrink-0 cursor-pointer transition-[color,background-color,border-color,transform] duration-150 ${
                        slot.isGrand
                          ? "p-0.5 @[172px]:px-1.5 font-semibold"
                          : "p-0.5"
                      }`}
                      style={
                        slot.isGrand
                          ? {
                              background: "var(--accent-gold-bg)",
                              borderColor: "var(--accent-gold-border)",
                              color: "var(--accent-gold)",
                            }
                          : {
                              background: "var(--bg-control)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--text-muted)",
                            }
                      }
                    >
                      <span
                        key={slot.isGrand ? "grand-on" : "grand-off"}
                        className={slot.isGrand ? "chaldea-lock-snap" : "inline-flex"}
                      >
                        <Crown className="w-3 h-3 shrink-0" />
                      </span>
                      {slot.isGrand && (
                        <span className="hidden @[172px]:inline">冠位</span>
                      )}
                    </button>
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() =>
                        updateSlot(idx, { isSupport: !slot.isSupport })
                      }
                      title={
                        slot.isSupport
                          ? "当前为助战位（点击取消助战）"
                          : "点击设为助战位"
                      }
                      className="active:scale-90 px-1 py-0.5 rounded text-[10px] leading-none border whitespace-nowrap shrink-0 cursor-pointer transition-[color,background-color,border-color,transform] duration-150"
                      style={
                        slot.isSupport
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
                      <span className="hidden @[172px]:inline">
                        {slot.isSupport ? "助战" : "设助"}
                      </span>
                      <span className="@[172px]:hidden">助</span>
                    </button>
                    {(slot.svtId || slot.ceId || slot.secondCeId) && (
                      <button
                        type="button"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() =>
                          updateSlot(idx, {
                            svtId: null,
                            costOverride: undefined,
                            simulateDreamfire: undefined,
                            ceId: null,
                            secondCeId: null,
                            grandBondCeMode: "none",
                            personalBonus: 0,
                            auraBonus: 0,
                          })
                        }
                        title="清空整槽（从者与礼装）"
                        className="w-4 h-4 inline-flex items-center justify-center rounded opacity-0 group-hover/slot:opacity-100 focus:opacity-100 hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger)] transition-opacity cursor-pointer shrink-0"
                        style={{ color: "var(--text-muted)" }}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Layer A — Precision Servant Row (Click -> Quick Search Picker; Drag -> Swap ONLY svtId) */}
                <div
                  data-drop-kind="team-servant"
                  data-drop-pos={idx}
                  data-drop-support={String(slot.isSupport)}
                  onPointerDown={(e) => {
                    if ((e.target as HTMLElement).closest("button")) return;
                    if (!svt) return;
                    e.stopPropagation();
                    beginPointerDrag(
                      {
                        kind: "team-servant",
                        fromPos: idx,
                        svtId: svt.master.id,
                        name: svt.master.name,
                        face: resolveFgoImageUrl(svt.master.face),
                      },
                      e
                    );
                  }}
                  onClick={(e) => {
                    if ((e.target as HTMLElement).closest("button")) return;
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    setQuickPickerAnchor((prev) =>
                      prev && prev.pos === idx
                        ? null
                        : {
                            pos: idx,
                            isSupport: slot.isSupport,
                            currentSvtId: svt ? svt.master.id : null,
                            rect: {
                              left: rect.left,
                              top: rect.top,
                              bottom: rect.bottom,
                              width: rect.width,
                            },
                          }
                    );
                  }}
                  title={
                    svt
                      ? "单击快搜替换从者 · 按住拖动仅交换从者（保留两槽礼装与冠位）· 右键更多操作"
                      : slot.isSupport
                      ? "单击快搜任意助战从者（含15绊/未持有），或直接从列表拖入"
                      : "单击快搜任意从者，或直接从列表拖入此位"
                  }
                  style={{
                    background: isServantRowHighlight
                      ? slot.isSupport
                        ? "var(--accent-cyan-bg)"
                        : "var(--accent-gold-bg)"
                      : undefined,
                    borderColor: isServantRowHighlight
                      ? slot.isSupport
                        ? "var(--accent-cyan-border)"
                        : "var(--accent-gold-border)"
                      : quickPickerAnchor?.pos === idx
                      ? slot.isSupport
                        ? "var(--accent-cyan-border)"
                        : "var(--accent-gold-border)"
                      : "transparent",
                    borderStyle: isServantRowHighlight ? "dashed" : "solid",
                    opacity: isServantBeingDragged ? 0.45 : 1,
                  }}
                  className={`group/svt rounded-lg border transition-[border-color,background-color,opacity] duration-150 ${
                    svt
                      ? "pl-0.5 pr-[3px] pt-0.5 pb-1.5 cursor-pointer hover:bg-[var(--bg-subtle)]"
                      : "cursor-pointer hover:bg-[var(--bg-subtle)]"
                  }`}
                >
                  {svt ? (
                    <div className="flex items-center gap-1.5 min-w-0">
                      <div className="relative w-9 h-9 shrink-0">
                        <img
                          src={resolveFgoImageUrl(svt.master.face)}
                          alt={svt.master.name}
                          draggable={false}
                          className="w-9 h-9 rounded border object-cover transition-transform duration-150 ease-out group-hover/svt:scale-[1.05]"
                          style={{
                            borderColor: slot.isSupport
                              ? "var(--accent-cyan-border)"
                              : "var(--rarity-5)",
                          }}
                        />
                        {(() => {
                          const effCost =
                            !slot.isSupport &&
                            typeof slot.costOverride === "number" &&
                            slot.costOverride >= 0
                              ? slot.costOverride
                              : svt.master.cost;
                          const isMashOwn =
                            !slot.isSupport && svt.master.id === 800100;
                          if (isMashOwn) {
                            const isPaladin = effCost >= 16;
                            return (
                              <button
                                type="button"
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const nextCost = isPaladin ? undefined : 16;
                                  updateSlot(idx, { costOverride: nextCost });
                                  if (onToggleMashPaladin && isPaladin === mashPaladinMode) {
                                    onToggleMashPaladin();
                                  }
                                }}
                                className={`absolute -bottom-1.5 -left-0.5 px-0.5 rounded border text-[8px] font-bold leading-none cursor-pointer transition-colors ${
                                  isPaladin
                                    ? "bg-amber-400/95 border-amber-200 text-slate-950"
                                    : "bg-slate-900/90 border-slate-400/50 text-slate-100 hover:border-amber-300"
                                }`}
                                title={`玛修当前：${isPaladin ? "帕拉丁 (16 Cost)" : "常规/奥尔特瑙斯 (0 Cost)"}｜点击切换 0C ↔ 16C`}
                              >
                                C{effCost}
                              </button>
                            );
                          }
                          return (
                            <span
                              className={`absolute -bottom-1.5 -left-0.5 px-0.5 rounded border text-[8px] font-bold leading-none ${
                                slot.isSupport
                                  ? "bg-sky-950/95 border-sky-400/70 text-sky-200"
                                  : "bg-slate-900/90 border-slate-400/50 text-slate-100"
                              }`}
                              title={
                                slot.isSupport
                                  ? "助战不计自费 (0 Cost)"
                                  : `编队 Cost: ${effCost}`
                              }
                            >
                              {slot.isSupport ? "0C" : `C${effCost}`}
                            </span>
                          );
                        })()}
                        {slot.isSupport ? (
                          <span className="absolute -bottom-1.5 -right-0.5 px-0.5 rounded bg-sky-900/95 border border-sky-400/75 text-[8px] font-bold leading-none text-sky-100">
                            助
                          </span>
                        ) : (
                          svt.bestOwned && (
                            <span
                              className={`absolute -bottom-1.5 -right-0.5 px-0.5 rounded border text-[8px] font-bold leading-none ${
                                svt.bestOwned.npLv >= 5
                                  ? "bg-amber-400/95 border-amber-200 text-slate-950"
                                  : "bg-slate-900/90 border-sky-400/70 text-sky-200"
                              }`}
                            >
                              {svt.bestOwned.npLv}宝
                            </span>
                          )
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div
                          className="font-medium truncate text-[11px] leading-tight"
                          style={{ color: "var(--text-primary)" }}
                        >
                          {svt.master.name}
                        </div>
                        <div
                          className="text-[10px] leading-tight flex items-center gap-1 min-w-0 mt-0.5"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          <span className="truncate min-w-0">
                            {slot.isSupport
                              ? `${getClassDisplayLabel(svt.master.className)}`
                              : ev.simulatedDreamfire
                              ? `${getClassDisplayLabel(svt.master.className)} 绊${svt.bondRank}/${Math.min(15, svt.bondCap + 1)}(拟)`
                              : `${getClassDisplayLabel(svt.master.className)} 绊${svt.bondRank}/${svt.bondCap}`}
                          </span>
                          {svt.master.npForms?.[0] && (
                            <span
                              style={{
                                color: npCardStyle(svt.master.npForms[0].card)
                                  .text,
                              }}
                              className="font-semibold shrink-0 whitespace-nowrap"
                            >
                              {npCardStyle(svt.master.npForms[0].card).short}
                              {npTargetShort(svt.master.npForms[0].targetType)}
                            </span>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          updateSlot(
                            idx,
                            slot.isSupport
                              ? {
                                  svtId: null,
                                  costOverride: undefined,
                                  simulateDreamfire: undefined,
                                }
                              : {
                                  svtId: null,
                                  costOverride: undefined,
                                  simulateDreamfire: undefined,
                                  personalBonus: 0,
                                  auraBonus: 0,
                                  grandBondCeMode: "none",
                                }
                          );
                        }}
                        title={
                          slot.isSupport
                            ? "清空助战从者（保留助战礼装）"
                            : "单独卸下此从者（保留礼装）"
                        }
                        className="w-4 h-4 inline-flex items-center justify-center rounded opacity-0 group-hover/svt:opacity-100 focus:opacity-100 hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger)] shrink-0 cursor-pointer transition-opacity"
                        style={{ color: "var(--text-muted)" }}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ) : ev.unknownServant ? (
                    <div
                      className="h-[2.75rem] rounded-lg border flex items-center justify-between gap-1 text-[10px] pl-1.5 pr-[3px]"
                      style={{
                        background: "var(--status-danger-bg)",
                        borderColor: "var(--status-danger)",
                        color: "var(--status-danger)",
                      }}
                      title="无法识别的从者 ID（可能是图鉴尚未同步或历史废弃形态），不计入 Cost 与羁绊收益"
                    >
                      <div className="flex items-center gap-1 min-w-0">
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        <span className="truncate">未知 #{slot.svtId}</span>
                      </div>
                      <button
                        type="button"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          updateSlot(idx, {
                            svtId: null,
                            personalBonus: 0,
                            auraBonus: 0,
                            grandBondCeMode: "none",
                          });
                        }}
                        title="单独卸下此从者（保留礼装）"
                        className="w-4 h-4 inline-flex items-center justify-center rounded hover:bg-[var(--status-danger-bg)] shrink-0 cursor-pointer transition-colors"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ) : (
                    <div
                      className="h-[2.75rem] rounded-lg border border-dashed flex items-center justify-center text-[10px] px-1 text-center transition-colors duration-150 group-hover/svt:border-[var(--border-strong)]"
                      style={{
                        borderColor: isServantRowHighlight
                          ? "transparent"
                          : "var(--border-subtle)",
                        color: isServantRowHighlight
                          ? slot.isSupport
                            ? "var(--accent-cyan)"
                            : "var(--accent-gold)"
                          : "var(--text-muted)",
                      }}
                    >
                      {isServantRowHighlight
                        ? slot.isSupport
                          ? "松手设为助战从者"
                          : isServantSwapHover
                          ? "松手仅交换从者"
                          : "松手放入此位"
                        : slot.isSupport
                        ? "助战位（点击快搜 / 拖入）"
                        : "点击快搜或拖入从者"}
                    </div>
                  )}
                </div>

                {/* Layer B — CE Cells (Grand renders CE1 + CE2 side-by-side in 1 compact row) */}
                {slot.isGrand ? (
                  <div className="space-y-1">
                    <div className="grid grid-cols-2 gap-1.5 items-stretch">
                      {renderCeButton(
                        idx,
                        "ce1",
                        slot.ceId,
                        slot.ceMlb,
                        slot.isSupport,
                        "礼装 1",
                        true
                      )}
                      {renderCeButton(
                        idx,
                        "ce2",
                        slot.secondCeId,
                        slot.secondCeMlb,
                        slot.isSupport,
                        "冠位礼装 2 (0C)",
                        true
                      )}
                    </div>
                    <div
                      className="rounded-lg px-1.5 py-0.5 flex items-center gap-1 border"
                      style={{
                        background: "var(--bg-control)",
                        borderColor: "var(--accent-gold-border)",
                      }}
                      title={[
                        svt?.master.bondEquipName
                          ? `专属10绊礼装 (0C)：${svt.master.bondEquipName}`
                          : "专属10绊礼装 (0C)",
                        svt?.master.bondEquipDetail || "",
                        !slot.isSupport && !canUseBondCe
                          ? "⚠ 当前从者未满10绊，暂不可带专属绊礼装"
                          : "",
                      ]
                        .filter(Boolean)
                        .join("\n")}
                    >
                      <span
                        className="text-[10px] font-semibold whitespace-nowrap shrink-0"
                        style={{
                          color:
                            !slot.isSupport && !canUseBondCe
                              ? "var(--status-danger)"
                              : "var(--accent-gold)",
                        }}
                      >
                        <span className="hidden @[172px]:inline">
                          {!slot.isSupport && !canUseBondCe ? "未10绊" : "绊装"}
                        </span>
                        <span className="@[172px]:hidden">
                          {!slot.isSupport && !canUseBondCe ? "未10" : "绊"}
                        </span>
                      </span>
                      <div className="flex-1 min-w-0 grid grid-cols-3 gap-0.5 text-[10px]">
                        {(
                          [
                            ["none", "不带", "无"],
                            ["original", "原效", "原"],
                            ["np50", "50NP", "50"],
                          ] as [GrandBondCeMode, string, string][]
                        ).map(([mode, fullLbl, shortLbl]) => (
                          <button
                            key={mode}
                            type="button"
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={() =>
                              updateSlot(idx, { grandBondCeMode: mode })
                            }
                            className="active:scale-95 py-0.5 rounded border transition-[color,background-color,border-color,transform] duration-150 whitespace-nowrap cursor-pointer leading-none"
                            style={
                              slot.grandBondCeMode === mode
                                ? mode === "np50"
                                  ? {
                                      background: "var(--accent-cyan-bg)",
                                      borderColor: "var(--accent-cyan-border)",
                                      color: "var(--accent-cyan)",
                                      fontWeight: 600,
                                    }
                                  : {
                                      background: "var(--accent-gold-bg)",
                                      borderColor: "var(--accent-gold-border)",
                                      color: "var(--accent-gold)",
                                      fontWeight: 600,
                                    }
                                : {
                                    background: "transparent",
                                    borderColor: "var(--border-subtle)",
                                    color: "var(--text-muted)",
                                  }
                            }
                          >
                            <span className="hidden @[172px]:inline">
                              {fullLbl}
                            </span>
                            <span className="@[172px]:hidden">{shortLbl}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : (
                  renderCeButton(
                    idx,
                    "ce1",
                    slot.ceId,
                    slot.ceMlb,
                    slot.isSupport,
                    "选择/拖入礼装 1",
                    false
                  )
                )}

                {!slot.isSupport && svt && (
                  <div className="mt-auto pt-1.5 border-t chaldea-divider space-y-0.5">
                    <div className="flex items-center justify-between gap-1 text-[10px]">
                      {(slot.personalBonus || 0) > 0 ||
                      editingPersonalSlot === idx ? (
                        <span
                          className="inline-flex items-center shrink-0 rounded px-1 py-0.2 border"
                          style={{
                            background: "var(--accent-gold-bg)",
                            borderColor: "var(--accent-gold-border)",
                            color: "var(--accent-gold)",
                          }}
                          title="手动个人羁绊加成%（自动叠加当期活动加成）"
                        >
                          <span className="hidden @[172px]:inline">个人</span>
                          <span className="@[172px]:hidden">个</span>
                          <input
                            type="number"
                            min={0}
                            step={10}
                            autoFocus={editingPersonalSlot === idx}
                            onBlur={() => setEditingPersonalSlot(null)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === "Escape") {
                                setEditingPersonalSlot(null);
                              }
                            }}
                            title="手动个人羁绊加成%（自动叠加当期活动加成）"
                            value={Math.round((slot.personalBonus || 0) * 100)}
                            onChange={(e) =>
                              updateSlot(idx, {
                                personalBonus: Math.max(
                                  0,
                                  (Number(e.target.value) || 0) / 100
                                ),
                              })
                            }
                            className="no-native-spinner w-7 mx-0.5 bg-transparent text-[10px] font-semibold text-right focus:outline-none tabular-nums"
                          />
                          %
                        </span>
                      ) : (
                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingPersonalSlot(idx);
                          }}
                          title="点击设置此从者的手动个人羁绊加成%（如活动倍卡/灵脉）"
                          className="inline-flex items-center px-1 py-0.2 rounded text-[10px] cursor-pointer hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors whitespace-nowrap"
                          style={{ color: "var(--text-muted)" }}
                        >
                          +个人%
                        </button>
                      )}
                      <span
                        className="font-bold tabular-nums whitespace-nowrap shrink-0 text-[11px]"
                        style={{
                          color: ev.simulatedDreamfire
                            ? "var(--status-bond)"
                            : "var(--accent-gold)",
                        }}
                        title={
                          ev.simulatedDreamfire
                            ? `模拟喂 1 个迦勒底梦火后的单局羁绊获取`
                            : undefined
                        }
                      >
                        +{ev.bondPoints.toLocaleString()}
                      </span>
                    </div>
                    {ev.eventAutoPersonalBonus > 0 && (
                      <div
                        className="text-[10px] font-medium truncate"
                        style={{ color: "var(--status-bond)" }}
                      >
                        活动自动 +{formatPercent(ev.eventAutoPersonalBonus)}
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-1 text-[10px]">
                      {ev.matchedTraitCeNames.length > 0 ? (
                        <div
                          className="truncate min-w-0 font-medium tabular-nums"
                          style={{ color: "var(--status-safe)" }}
                          title={`特性羁绊 +${formatPercent(ev.traitCeBonus)}：${ev.matchedTraitCeNames.join(" / ")}`}
                        >
                          <Sparkles className="w-2.5 h-2.5 inline mr-0.5" />
                          +{formatPercent(ev.traitCeBonus)}
                        </div>
                      ) : (
                        <span />
                      )}
                      {svt.bondCategory === "max15" ? (
                        <span
                          className="shrink-0 font-medium whitespace-nowrap"
                          style={{ color: "var(--accent-gold)" }}
                        >
                          15绊满
                        </span>
                      ) : svt.bondCategory === "capped" ? (
                        ev.simulatedDreamfire ? (
                          (() => {
                            const simNeed = ev.simulatedNeedNextCap ?? 0;
                            const simRuns =
                              ev.bondPoints > 0
                                ? Math.ceil(simNeed / ev.bondPoints)
                                : 0;
                            return (
                              <button
                                type="button"
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  updateSlot(idx, {
                                    simulateDreamfire: undefined,
                                  });
                                }}
                                title={`已开启临时模拟喂梦火（绊上限 ${svt.bondCap} → ${Math.min(15, svt.bondCap + 1)}）\n距下级差 ${simNeed.toLocaleString()} 点${
                                  simRuns > 0 ? `（约 ${simRuns} 局升级）` : ""
                                }\n点击取消模拟`}
                                className="inline-flex items-center gap-0.5 px-1 py-0 rounded border shrink-0 font-semibold whitespace-nowrap tabular-nums cursor-pointer hover:brightness-110 transition-colors"
                                style={{
                                  background: "var(--status-bond-bg)",
                                  borderColor: "var(--status-bond)",
                                  color: "var(--status-bond)",
                                }}
                              >
                                <Flame className="w-2.5 h-2.5 shrink-0" />
                                <span>拟·差 {simNeed.toLocaleString()}</span>
                              </button>
                            );
                          })()
                        ) : (
                          <button
                            type="button"
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              updateSlot(idx, { simulateDreamfire: true });
                            }}
                            title={`当前已满 ${svt.bondCap} 绊上限，点击临时模拟喂 1 个迦勒底梦火（${svt.bondCap} → ${Math.min(15, svt.bondCap + 1)}），预览单人及整队羁绊获取（不改真实存档）`}
                            className="inline-flex items-center gap-0.5 px-1 py-0 rounded border shrink-0 font-medium whitespace-nowrap cursor-pointer hover:brightness-110 transition-colors"
                            style={{
                              background: "var(--status-danger-bg)",
                              borderColor: "var(--status-danger)",
                              color: "var(--status-danger)",
                            }}
                          >
                            <Flame className="w-2.5 h-2.5 shrink-0" />
                            <span>已满·拟梦火</span>
                          </button>
                        )
                      ) : (
                        (() => {
                          const slotSafeRuns =
                            ev.bondPoints > 0
                              ? Math.floor(svt.needCurrentCap / ev.bondPoints)
                              : 0;
                          const nearCap =
                            willOverflow ||
                            (ev.bondPoints > 0 && slotSafeRuns <= 3);
                          return (
                            <span
                              className="shrink-0 tabular-nums whitespace-nowrap font-medium"
                              style={{
                                color: nearCap
                                  ? "var(--status-warn)"
                                  : "var(--text-secondary)",
                              }}
                              title={`距上限 ${svt.needCurrentCap.toLocaleString()}｜距下级 ${svt.needNextLv.toLocaleString()}${
                                ev.bondPoints > 0
                                  ? `｜按本队单次 +${ev.bondPoints.toLocaleString()} 可安全蹭 ${slotSafeRuns} 次`
                                  : ""
                              }`}
                            >
                              差 {svt.needCurrentCap.toLocaleString()}
                            </span>
                          );
                        })()
                      )}
                    </div>
                    {ev.conditionalStageHints.length > 0 && (
                      <div
                        className="text-[0.6875rem] truncate font-medium"
                        style={{ color: "var(--status-warn)" }}
                        title={`该从者需切换至【${ev.conditionalStageHints.join(" / ")}】形态才可触发 +${formatPercent(ev.traitCeBonus)} 特性羁绊`}
                      >
                        ⚠ 需切:{ev.conditionalStageHints.join("/")}
                      </div>
                    )}
                    {willOverflow && (
                      <div
                        className="text-[0.6875rem] flex items-center gap-0.5 font-medium"
                        style={{ color: "var(--status-warn)" }}
                      >
                        <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                        溢出 {(ev.bondPoints - svt.needCurrentCap).toLocaleString()}
                      </div>
                    )}
                  </div>
                )}
                {slot.isSupport && (
                  <div
                    className="mt-auto pt-1.5 border-t chaldea-divider text-[0.6875rem] font-medium"
                    style={{ color: "var(--accent-cyan)" }}
                  >
                    {idx < 3 ? "前排助战：全队+4%" : "后排助战"}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Presets Panel (I08: direct collapse icon, I09: clear tabs, I10: show servant names in custom teams) */}
        {showPresets && (
          <div
            className="px-4 py-2.5 border-t chaldea-divider space-y-2 max-h-56 overflow-y-auto"
            style={{ background: "var(--bg-control)" }}
          >
            <div className="flex items-center justify-between gap-2 text-xs">
              <div
                className="inline-flex items-center gap-1 p-0.5 rounded-xl border chaldea-divider"
                style={{ background: "var(--bg-card)" }}
              >
                <button
                  type="button"
                  onClick={() => setPresetTab("custom")}
                  className="px-3 py-1 rounded-lg font-medium border transition-colors cursor-pointer"
                  style={
                    presetTab === "custom"
                      ? {
                          background: "var(--accent-gold-bg)",
                          borderColor: "var(--accent-gold-border)",
                          boxShadow:
                            "inset 0 0 0 0.75px var(--accent-gold-border)",
                          color: "var(--accent-gold)",
                          fontWeight: 600,
                        }
                      : {
                          borderColor: "transparent",
                          color: "var(--text-secondary)",
                        }
                  }
                >
                  我的手动方案 ({customTeams.length})
                </button>
                <button
                  type="button"
                  onClick={() => setPresetTab("ingame")}
                  className="px-3 py-1 rounded-lg font-medium border transition-colors cursor-pointer"
                  style={
                    presetTab === "ingame"
                      ? {
                          background: "var(--accent-cyan-bg)",
                          borderColor: "var(--accent-cyan-border)",
                          boxShadow:
                            "inset 0 0 0 0.75px var(--accent-cyan-border)",
                          color: "var(--accent-cyan)",
                          fontWeight: 600,
                        }
                      : {
                          borderColor: "transparent",
                          color: "var(--text-secondary)",
                        }
                  }
                >
                  游戏内编队 ({inGameDecks.length})
                </button>
              </div>

              <button
                type="button"
                onClick={() => setShowPresets(false)}
                title="收起方案面板"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-xs font-medium cursor-pointer hover:bg-[var(--bg-subtle)] transition-colors"
                style={{
                  background: "var(--bg-card)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-secondary)",
                }}
              >
                <ChevronUp className="w-3.5 h-3.5" />
                <span>收起</span>
              </button>
            </div>

            {presetTab === "custom" ? (
              customTeams.length === 0 ? (
                <div
                  className="text-xs py-1"
                  style={{ color: "var(--text-muted)" }}
                >
                  暂无手动方案，输入方案名点「保存」即可。
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                  {customTeams.map((t) => {
                    const memberNames = t.slots
                      .map((s) => {
                        const normId = s.svtId
                          ? normalizeServantId(s.svtId)
                          : null;
                        const nm = normId
                          ? servantMap.get(normId)?.master.name ?? `#${normId}`
                          : "";
                        if (s.isSupport) return nm ? `[助]${nm}` : "[助战]";
                        return nm;
                      })
                      .filter(Boolean);
                    const isConfirmingDel = confirmDeleteTeamId === t.id;
                    return (
                      <div
                        key={t.id}
                        className="group/preset relative rounded-xl chaldea-card p-2.5 flex items-end justify-between gap-2 text-xs"
                      >
                        {/* Top-right hover-reveal delete with in-place 2nd click confirmation (#B1) */}
                        <button
                          type="button"
                          onClick={() => armDeleteCustomTeam(t.id)}
                          title={
                            isConfirmingDel
                              ? "再次点击以确认永久删除该方案"
                              : "删除此方案（需再次点击确认）"
                          }
                          className={`absolute top-1.5 right-1.5 inline-flex items-center gap-0.5 rounded-md transition-all cursor-pointer ${
                            isConfirmingDel
                              ? "opacity-100 px-1.5 py-0.5 text-[10px] font-semibold border"
                              : "opacity-0 group-hover/preset:opacity-100 focus:opacity-100 p-1 hover:bg-[var(--status-danger-bg)]"
                          }`}
                          style={
                            isConfirmingDel
                              ? {
                                  background: "var(--status-danger-bg)",
                                  borderColor: "var(--status-danger)",
                                  color: "var(--status-danger)",
                                }
                              : { color: "var(--text-muted)" }
                          }
                        >
                          {isConfirmingDel ? (
                            <>
                              <Trash2 className="w-3 h-3" />
                              <span>确认删?</span>
                            </>
                          ) : (
                            <X className="w-3.5 h-3.5 hover:text-[var(--status-danger)]" />
                          )}
                        </button>

                        <div className="min-w-0 flex-1 space-y-0.5 pr-5">
                          <div
                            className="font-semibold truncate"
                            style={{ color: "var(--text-primary)" }}
                          >
                            {t.name}
                          </div>
                          <div
                            className="text-[11px] truncate"
                            style={{ color: "var(--text-secondary)" }}
                            title={memberNames.join(" / ")}
                          >
                            {memberNames.length > 0
                              ? memberNames.join(" / ")
                              : "空编队"}
                          </div>
                          <div
                            className="text-[10px] tabular-nums"
                            style={{ color: "var(--text-muted)" }}
                          >
                            基础 {t.baseBond} · {t.updatedAt}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onLoadCustomTeam(t)}
                          className="px-2.5 py-1 rounded-md font-semibold cursor-pointer shrink-0 hover:brightness-105 transition-colors"
                          style={{
                            background: "var(--accent-gold-bg)",
                            color: "var(--accent-gold)",
                            border: "1px solid var(--accent-gold-border)",
                          }}
                        >
                          载入
                        </button>
                      </div>
                    );
                  })}
                </div>
              )
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                {inGameDecks.map((d) => {
                  const names = d.slots
                    .map((s) =>
                      s.isSupport
                        ? "[助战]"
                        : s.svtId
                        ? servantMap.get(s.svtId)?.master.name ?? `#${s.svtId}`
                        : ""
                    )
                    .filter(Boolean);
                  return (
                    <div
                      key={d.deckNo}
                      className="rounded-xl chaldea-card p-2 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div
                          className="font-medium truncate"
                          style={{ color: "var(--accent-cyan)" }}
                        >
                          #{d.deckNo} {d.name}
                        </div>
                        <div
                          className="text-[10px] truncate"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {names.length > 0 ? names.join(" / ") : "空编队"}
                        </div>
                      </div>
                      <button
                        onClick={() => onCopyInGameDeckToDraft(d)}
                        className="flex items-center gap-1 px-2 py-0.5 rounded-md shrink-0 font-medium"
                        style={{
                          background: "var(--accent-cyan-bg)",
                          color: "var(--accent-cyan)",
                        }}
                      >
                        <Copy className="w-3 h-3" />
                        载入草稿
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Right-click context menu for Team Slot */}
      {slotMenu && (
        <div
          ref={slotMenuRef}
          onContextMenu={(e) => e.preventDefault()}
          style={{
            left: slotMenuPos.left,
            top: slotMenuPos.top,
            background: "var(--bg-panel-solid)",
            borderColor: "var(--border-strong)",
          }}
          className="fixed z-50 min-w-[175px] rounded-xl border shadow-2xl py-1 text-xs"
        >
          {slots[slotMenu.pos]?.svtId && onOpenServantDetail && (
            <button
              onClick={() => {
                const sid = slots[slotMenu.pos]?.svtId;
                if (sid) onOpenServantDetail(sid);
                setSlotMenu(null);
              }}
              className="w-full px-3 py-2 text-left hover:bg-[var(--bg-subtle)] flex items-center gap-2 border-b chaldea-divider"
              style={{ color: "var(--text-primary)" }}
            >
              <BookOpen className="w-3.5 h-3.5" style={{ color: "var(--accent-gold)" }} />
              查看从者图鉴详情
            </button>
          )}
          {(() => {
            const menuSlot = slots[slotMenu.pos];
            if (!menuSlot || menuSlot.isSupport || !menuSlot.svtId) return null;
            const norm = normalizeServantId(menuSlot.svtId);
            const menuSvt = norm ? servantMap.get(norm) : undefined;
            if (!menuSvt || menuSvt.bondCategory !== "capped" || menuSvt.bondCap >= 15) {
              return null;
            }
            const isSim = Boolean(menuSlot.simulateDreamfire);
            return (
              <button
                onClick={() => {
                  updateSlot(slotMenu.pos, {
                    simulateDreamfire: isSim ? undefined : true,
                  });
                  setSlotMenu(null);
                }}
                className="w-full px-3 py-2 text-left hover:bg-[var(--bg-subtle)] flex items-center gap-2 border-b chaldea-divider cursor-pointer"
                style={{ color: "var(--status-bond)" }}
              >
                <Flame className="w-3.5 h-3.5" />
                {isSim
                  ? "取消模拟喂梦火预览"
                  : `模拟喂梦火 (${menuSvt.bondCap}→${Math.min(15, menuSvt.bondCap + 1)}绊预览)`}
              </button>
            );
          })()}
          <button
            onClick={() => {
              const s = slots[slotMenu.pos];
              updateSlot(slotMenu.pos, {
                isGrand: !s.isGrand,
                secondCeId: !s.isGrand ? s.secondCeId : null,
                grandBondCeMode: !s.isGrand ? s.grandBondCeMode : "none",
              });
              setSlotMenu(null);
            }}
            className="w-full px-3 py-2 text-left hover:bg-[var(--bg-subtle)] flex items-center gap-2"
            style={{ color: "var(--accent-gold)" }}
          >
            <Crown className="w-3.5 h-3.5" />
            {slots[slotMenu.pos]?.isGrand ? "取消冠位模式" : "切换为冠位模式"}
          </button>
          <button
            onClick={() => {
              const s = slots[slotMenu.pos];
              updateSlot(slotMenu.pos, { isSupport: !s.isSupport });
              setSlotMenu(null);
            }}
            className="w-full px-3 py-2 text-left hover:bg-[var(--bg-subtle)] flex items-center gap-2"
            style={{ color: "var(--accent-cyan)" }}
          >
            <Users className="w-3.5 h-3.5" />
            {slots[slotMenu.pos]?.isSupport ? "取消助战位" : "设为助战位"}
          </button>
          {slots[slotMenu.pos]?.svtId && (
            <button
              onClick={() => {
                updateSlot(slotMenu.pos, {
                  svtId: null,
                  costOverride: undefined,
                  simulateDreamfire: undefined,
                  personalBonus: 0,
                  auraBonus: 0,
                  grandBondCeMode: "none",
                });
                setSlotMenu(null);
              }}
              className="w-full px-3 py-2 text-left hover:bg-[var(--bg-subtle)] flex items-center gap-2 border-t chaldea-divider"
              style={{ color: "var(--status-warn)" }}
            >
              <X className="w-3.5 h-3.5" />
              仅卸下从者（保留礼装）
            </button>
          )}
          {slots[slotMenu.pos]?.ceId && (
            <button
              onClick={() => {
                updateSlot(slotMenu.pos, { ceId: null });
                setSlotMenu(null);
              }}
              className={`w-full px-3 py-2 text-left hover:bg-[var(--bg-subtle)] flex items-center gap-2 ${
                slots[slotMenu.pos]?.svtId ? "" : "border-t chaldea-divider"
              }`}
              style={{ color: "var(--status-warn)" }}
            >
              <X className="w-3.5 h-3.5" />
              仅卸下礼装 1
            </button>
          )}
          {slots[slotMenu.pos]?.isGrand && slots[slotMenu.pos]?.secondCeId && (
            <button
              onClick={() => {
                updateSlot(slotMenu.pos, { secondCeId: null });
                setSlotMenu(null);
              }}
              className="w-full px-3 py-2 text-left hover:bg-[var(--bg-subtle)] flex items-center gap-2"
              style={{ color: "var(--status-warn)" }}
            >
              <X className="w-3.5 h-3.5" />
              仅卸下冠位礼装 2
            </button>
          )}
          <button
            onClick={() => {
              updateSlot(slotMenu.pos, {
                svtId: null,
                costOverride: undefined,
                simulateDreamfire: undefined,
                ceId: null,
                secondCeId: null,
                grandBondCeMode: "none",
                personalBonus: 0,
                auraBonus: 0,
              });
              setSlotMenu(null);
            }}
            className="w-full px-3 py-2 text-left hover:bg-[var(--bg-subtle)] flex items-center gap-2 border-t chaldea-divider"
            style={{ color: "var(--status-danger)" }}
          >
            <X className="w-3.5 h-3.5" />
            清空此槽位（含从者与礼装）
          </button>
        </div>
      )}

      {/* Event Servant Bond Bonus Picker Modal */}
      {eventPickerOpen && (
        <div
          onClick={() => setEventPickerOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4 anim-backdrop"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl rounded-2xl chaldea-panel shadow-2xl overflow-hidden flex flex-col h-[min(660px,80vh)] anim-modal-pop"
          >
            <div className="px-5 py-3.5 border-b chaldea-divider flex items-center justify-between">
              <div
                className="flex items-center gap-2 text-[14px] font-semibold"
                style={{ color: "var(--status-bond)" }}
              >
                <CalendarHeart className="w-4 h-4" />
                选择国服活动 · 自动套用从者羁绊加成
              </div>
              <button
                onClick={() => setEventPickerOpen(false)}
                className="p-1.5 rounded-lg hover:bg-[var(--bg-subtle)]"
                style={{ color: "var(--text-secondary)" }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div
              className="px-4 py-2.5 border-b chaldea-divider flex items-center justify-between gap-2"
              style={{ background: "var(--bg-control)" }}
            >
              <div className="relative flex-1">
                <Search
                  className="w-3.5 h-3.5 absolute left-2.5 top-2"
                  style={{ color: "var(--text-muted)" }}
                />
                <input
                  type="text"
                  autoFocus
                  value={eventSearch}
                  onChange={(e) => setEventSearch(e.target.value)}
                  placeholder="搜活动名（按最新国服活动倒序，无需重新抓包）..."
                  className="w-full rounded-lg chaldea-input pl-8 pr-3 py-1 text-xs"
                />
              </div>
              {selectedEvent && (
                <button
                  onClick={() => {
                    onChangeSelectedEventId(null);
                    setEventPickerOpen(false);
                  }}
                  className="px-2.5 py-1 rounded-lg text-xs font-medium shrink-0"
                  style={{
                    background: "var(--status-danger-bg)",
                    color: "var(--status-danger)",
                  }}
                >
                  取消活动加成
                </button>
              )}
            </div>

            <div className="p-3 overflow-y-auto space-y-2 flex-1">
              {filteredEvents.length === 0 ? (
                <div
                  className="text-center py-8 text-xs"
                  style={{ color: "var(--text-muted)" }}
                >
                  未找到匹配的活动加成记录（可点右上角「刷新国服库」拉取最新活动）
                </div>
              ) : (
                filteredEvents.slice(0, eventLimit).map((ev) => {
                  const isSel = ev.eventId === selectedEventId;
                  const topSvts = ev.bonuses.slice(0, 6);
                  return (
                    <button
                      key={ev.eventId}
                      onClick={() => {
                        onChangeSelectedEventId(ev.eventId);
                        setEventPickerOpen(false);
                      }}
                      className="w-full text-left rounded-xl chaldea-card p-3 flex flex-col gap-2 transition-colors duration-150"
                      style={{
                        borderColor: isSel
                          ? "var(--status-bond)"
                          : "var(--border-subtle)",
                        background: isSel ? "var(--status-bond-bg)" : undefined,
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className="text-xs font-semibold truncate"
                          style={{ color: "var(--text-primary)" }}
                        >
                          {ev.name}
                        </span>
                        <span
                          className="text-[11px] shrink-0 font-medium"
                          style={{ color: "var(--status-bond)" }}
                        >
                          {ev.bonuses.length} 名加成从者
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {topSvts.map((b) => {
                          const s = servantMap.get(b.svtId);
                          return (
                            <span
                              key={b.svtId}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[10px]"
                              style={{
                                background: "var(--bg-control)",
                                borderColor: "var(--border-subtle)",
                                color: "var(--text-secondary)",
                              }}
                            >
                              {s?.master.face && (
                                <img
                                  src={resolveFgoImageUrl(s.master.face)}
                                  alt=""
                                  className="w-4 h-4 rounded object-cover"
                                />
                              )}
                              <span>{s?.master.name ?? `#${b.svtId}`}</span>
                              <span
                                className="font-semibold"
                                style={{ color: "var(--accent-gold)" }}
                              >
                                {b.isPartyAura ? "全队" : ""}+
                                {formatPercent(b.bonus)}
                              </span>
                            </span>
                          );
                        })}
                        {ev.bonuses.length > 6 && (
                          <span
                            className="text-[10px]"
                            style={{ color: "var(--text-muted)" }}
                          >
                            +{ev.bonuses.length - 6} 人
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
              <LoadMoreBar
                shown={Math.min(eventLimit, filteredEvents.length)}
                total={filteredEvents.length}
                step={60}
                onShowMore={setEventLimit}
                unit="个活动"
              />
            </div>
          </div>
        </div>
      )}

      <ServantQuickPicker
        anchor={quickPickerAnchor}
        servantMap={servantMap}
        ownSlotPosBySvtId={ownSlotPosBySvtId}
        onSelect={(pos, svtId) => {
          const defaultCostOv =
            svtId === 800100 && mashPaladinMode ? 16 : undefined;
          const next = applyServantDropToSlots(
            slots,
            svtId,
            pos,
            defaultCostOv
          );
          onChangeSlots(next);
        }}
        onClear={(pos) => {
          const target = slots[pos];
          if (!target) return;
          updateSlot(
            pos,
            target.isSupport
              ? {
                  svtId: null,
                  costOverride: undefined,
                  simulateDreamfire: undefined,
                }
              : {
                  svtId: null,
                  costOverride: undefined,
                  simulateDreamfire: undefined,
                  personalBonus: 0,
                  auraBonus: 0,
                  grandBondCeMode: "none",
                }
          );
        }}
        onClose={() => setQuickPickerAnchor(null)}
      />

      <CePickerModal
        isOpen={cePicker !== null}
        title={
          cePicker
            ? `为 ${cePicker.pos + 1} 号位选择${
                cePicker.which === "ce2" ? "冠位礼装 2" : "礼装"
              }`
            : ""
        }
        selectedCeId={
          cePicker
            ? cePicker.which === "ce1"
              ? slots[cePicker.pos]?.ceId ?? null
              : slots[cePicker.pos]?.secondCeId ?? null
            : null
        }
        equips={equips}
        favoriteCeIds={favoriteCeIds}
        onToggleFavoriteCe={onToggleFavoriteCe}
        servantMap={servantMap}
        traitNames={traitNames}
        formatTraitLabel={formatTraitLabel}
        targetIsSupport={cePicker ? Boolean(slots[cePicker.pos]?.isSupport) : false}
        otherOwnSlotLabels={otherOwnSlotLabelsForPicker}
        ceHoldingMap={ceHoldingMap}
        onSelect={(ceId) => {
          if (!cePicker) return;
          const next = applyCeSelectionToSlots(
            slots,
            cePicker.pos,
            cePicker.which,
            ceId,
            ceMap,
            ceHoldingMap
          );
          onChangeSlots(next);
        }}
        onClose={() => setCePicker(null)}
      />

      <QuestPickerModal
        isOpen={questPickerOpen}
        quests={quests}
        clearedQuestIds={clearedQuestIds}
        currentBond={baseBond}
        onSelect={(bond, label, questId, questCategory) => {
          onSelectQuest(bond, label, questId, questCategory);
        }}
        onClose={() => setQuestPickerOpen(false)}
      />

      <BondOptimizerModal
        isOpen={optimizerOpen}
        onClose={() => setOptimizerOpen(false)}
        slots={slots}
        baseBond={baseBond}
        activityBonus={activityBonus}
        costMax={costMax}
        servantMap={servantMap}
        equips={equips}
        ceHoldingMap={ceHoldingMap}
        selectedEvent={selectedEvent}
        questContext={{
          questId: selectedQuestId,
          questCategory: selectedQuestCategory,
          eventQuestScope,
        }}
        selectedQuestLabel={selectedQuestLabel}
        onApplySlots={(nextSlots, label) => {
          setOptimizerUndoState({
            accountKey,
            prevSlots: slots.map((s) => ({ ...s })),
            appliedFingerprint: teamSlotsFingerprint(nextSlots),
            appliedLabel: label,
          });
          onChangeSlots(nextSlots);
        }}
      />
    </>
  );
};
