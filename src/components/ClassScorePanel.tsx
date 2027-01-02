import React, { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  CheckCircle2,
  Compass,
  Crown,
  LocateFixed,
  Lock,
  RefreshCw,
  RotateCcw,
  Route,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  ClassBoardBundle,
  ClassBoardData,
  ClassBoardSquare,
  EnrichedServant,
  ParsedAccount,
  ServerProgressMode,
} from "../types";
import {
  CLASS_BOARD_DEFS,
  computeClassScoreBuffs,
  computeSquaresCostSummary,
  computeUnlockPath,
  findGrandServantForBoard,
  getUnlockedSquareSet,
  isBlankSquare,
} from "../utils/classScore";
import { resolveFgoImageUrl } from "../utils/imageUrl";
import { FgoClassIcon } from "./FgoIcons";

interface ClassScorePanelProps {
  account: ParsedAccount | null;
  servantMap: Map<number, EnrichedServant>;
  serverMode?: ServerProgressMode;
  onOpenServantDetail?: (svtId: number) => void;
}

// Module-level memory cache so switching back to Class Score tab opens instantaneously (0ms)
const classBoardBundleCache = new Map<string, ClassBoardBundle>();

// Deterministic starfield coordinates for the celestial backdrop (zero jitter across renders)
const STARFIELD_POINTS: { x: number; y: number; r: number; o: number }[] = Array.from(
  { length: 96 },
  (_, i) => {
    const a = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
    const b = Math.sin(i * 39.3468 + 11.135) * 24634.6345;
    const c = Math.sin(i * 73.156 + 4.912) * 19283.1234;
    const rx = a - Math.floor(a);
    const ry = b - Math.floor(b);
    const rc = c - Math.floor(c);
    return {
      x: (rx - 0.5) * 2400,
      y: (ry - 0.5) * 1400,
      r: rc > 0.86 ? 3.2 : rc > 0.55 ? 2.0 : 1.2,
      o: 0.28 + rc * 0.62,
    };
  }
);

// 72 compass ticks (every 5°) for the classic FGO astrolabe ring
const ASTROLABE_TICKS = Array.from({ length: 72 }, (_, i) => (i * 5 * Math.PI) / 180);
// 4 cardinal fan bursts (12/3/6/9 o'clock)
const CARDINAL_FAN_ANGLES = [0, 90, 180, 270].flatMap((base) =>
  [-18, -14, -10, -6, -2, 2, 6, 10, 14, 18].map((off) => ((base + off) * Math.PI) / 180)
);

// 36 bundled ClassBoard/Icon/*.png files (439 KB total) for 0ms offline star-chart rendering
const BUNDLED_CB_NODE_ICONS = new Set([
  "cs_03861.png",
  "skill_00301.png",
  "skill_00302.png",
  "skill_00310.png",
  "skill_00312.png",
  "skill_00313.png",
  "skill_00314.png",
  "skill_00319.png",
  "skill_00321.png",
  "skill_00324.png",
  "skill_00328.png",
  "skill_00331.png",
  "skill_00333.png",
  "skill_00340.png",
  "skill_00343.png",
  "skill_00348.png",
  "skill_00356.png",
  "skill_00357.png",
  "skill_00358.png",
  "skill_00365.png",
  "skill_00376.png",
  "skill_00385.png",
  "skill_00388.png",
  "skill_00390.png",
  "skill_00391.png",
  "skill_00392.png",
  "skill_00394.png",
  "skill_00396.png",
  "skill_00404.png",
  "skill_00420.png",
  "skill_00421.png",
  "skill_00422.png",
  "skill_00423.png",
  "skill_00424.png",
  "skill_00436.png",
  "skill_00528.png",
]);

function resolveClassBoardSquareIcon(url?: string | null): string {
  if (!url) return "";
  if (url.endsWith("/Items/51.png")) return "/fgo-icons/torch_nova.png";
  if (url.endsWith("/Items/52.png")) return "/fgo-icons/torch_bright.png";
  if (url.endsWith("/Items/53.png")) return "/fgo-icons/torch_polar.png";
  const marker = "/ClassBoard/Icon/";
  const idx = url.indexOf(marker);
  if (idx >= 0) {
    const fname = url.slice(idx + marker.length);
    if (BUNDLED_CB_NODE_ICONS.has(fname)) {
      return `/fgo-icons/cb_nodes/${fname}`;
    }
  }
  return resolveFgoImageUrl(url);
}

function formatCompactQp(n: number): string {
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(2)}亿`;
  if (n >= 10_000) return `${Math.round(n / 10_000)}万`;
  return n.toLocaleString();
}

function torchPalette(sq: ClassBoardSquare): {
  iconUrl: string;
  stroke: string;
  glow: string;
  glowFilter: string;
} {
  const names = sq.items.map((i) => i.name).join(" ");
  if (
    sq.items.some((i) => i.itemId === 53) ||
    names.includes("极星") ||
    names.includes("極星")
  ) {
    // 极星火炬：官方素材 + 冰蓝星辉
    return {
      iconUrl: "/fgo-icons/torch_polar.png",
      stroke: "#bae6fd",
      glow: "rgba(56, 189, 248, 0.85)",
      glowFilter: "url(#starGlowCyan)",
    };
  }
  if (sq.items.some((i) => i.itemId === 52) || names.includes("明星")) {
    // 明星火炬：官方素材 + 金黄星辉
    return {
      iconUrl: "/fgo-icons/torch_bright.png",
      stroke: "#fef08a",
      glow: "rgba(251, 191, 36, 0.85)",
      glowFilter: "url(#starGlowGold)",
    };
  }
  if (sq.items.some((i) => i.itemId === 51) || names.includes("新星")) {
    // 新星火炬：官方素材 + 炽橙红星辉
    return {
      iconUrl: "/fgo-icons/torch_nova.png",
      stroke: "#fed7aa",
      glow: "rgba(249, 115, 22, 0.85)",
      glowFilter: "url(#starGlowGold)",
    };
  }
  // 默认新星火炬：官方素材 + 炽橙红星辉
  return {
    iconUrl: "/fgo-icons/torch_nova.png",
    stroke: "#fed7aa",
    glow: "rgba(249, 115, 22, 0.85)",
    glowFilter: "url(#starGlowGold)",
  };
}

/** Crisp 4-quadrant golden emblem for EXⅠ / EXⅡ on the 9-Class Grand Servant Wall */
const ExtraClassWallIcon: React.FC<{ variant: "extra1" | "extra2" }> = ({ variant }) => (
  <svg viewBox="0 0 20 20" className="w-3.5 h-3.5 shrink-0" aria-label={variant === "extra1" ? "额外职阶Ⅰ" : "额外职阶Ⅱ"}>
    <rect x="2" y="2" width="6.5" height="6.5" rx="1" fill="var(--accent-gold)" opacity="0.92" />
    <rect x="10.5" y="2" width="6.5" height="6.5" rx="1" fill="var(--accent-gold)" opacity="0.92" />
    <rect x="2" y="10.5" width="6.5" height="6.5" rx="1" fill="var(--accent-gold)" opacity="0.92" />
    {variant === "extra1" ? (
      <rect x="12.5" y="10.5" width="2.6" height="7" rx="0.6" fill="var(--accent-gold)" />
    ) : (
      <>
        <rect x="10.8" y="10.5" width="2.2" height="7" rx="0.5" fill="var(--accent-gold)" />
        <rect x="14.5" y="10.5" width="2.2" height="7" rx="0.5" fill="var(--accent-gold)" />
      </>
    )}
  </svg>
);

/** Dual concentric SVG progress ring: outer = Class Score %, inner = Grand Score % */
const DualClassRing: React.FC<{
  classPct: number;
  grandPct: number;
  size?: number;
}> = ({ classPct, grandPct, size = 74 }) => {
  const c = size / 2;
  const rOut = c - 3;
  const rIn = c - 8.5;
  const circOut = 2 * Math.PI * rOut;
  const circIn = 2 * Math.PI * rIn;
  const dashOut = circOut * Math.max(0, Math.min(1, classPct));
  const dashIn = circIn * Math.max(0, Math.min(1, grandPct));
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0 -rotate-90">
      <circle
        cx={c}
        cy={c}
        r={rOut}
        fill="none"
        stroke="var(--border-subtle)"
        strokeWidth={3.5}
      />
      <circle
        cx={c}
        cy={c}
        r={rOut}
        fill="none"
        stroke="var(--accent-cyan)"
        strokeWidth={3.5}
        strokeLinecap="round"
        strokeDasharray={`${dashOut} ${circOut}`}
      />
      <circle
        cx={c}
        cy={c}
        r={rIn}
        fill="none"
        stroke="var(--border-subtle)"
        strokeWidth={2.8}
      />
      <circle
        cx={c}
        cy={c}
        r={rIn}
        fill="none"
        stroke="var(--accent-gold)"
        strokeWidth={2.8}
        strokeLinecap="round"
        strokeDasharray={`${dashIn} ${circIn}`}
      />
    </svg>
  );
};

export const ClassScorePanel: React.FC<ClassScorePanelProps> = ({
  account,
  servantMap,
  serverMode = "cn",
  onOpenServantDetail,
}) => {
  const regionKey = serverMode === "jp" ? "jp" : "cn";
  const [bundle, setBundle] = useState<ClassBoardBundle | null>(
    () => classBoardBundleCache.get(regionKey) ?? null
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedClassIdx, setSelectedClassIdx] = useState(0);
  const [boardKind, setBoardKind] = useState<"class" | "grand">("class");
  // Left-click modal inspection (#C4)
  const [detailModalSquareId, setDetailModalSquareId] = useState<number | null>(null);
  // Right-click simulated path target (#C4)
  const [pathTargetSquareId, setPathTargetSquareId] = useState<number | null>(null);
  const [costScope, setCostScope] = useState<"current" | "all" | "path">("current");
  const [includePathInBuffs, setIncludePathInBuffs] = useState(true);

  // Lightweight hover tooltip inside canvas (shows full effect % without re-rendering SVG)
  const [hoverTip, setHoverTip] = useState<{
    sq: ClassBoardSquare;
    x: number;
    y: number;
  } | null>(null);

  // Smooth rAF-driven camera (zero React re-renders during drag/zoom + CAD cursor-centered zoom)
  const camRef = useRef<{ zoom: number; panX: number; panY: number }>({
    zoom: 1,
    panX: 0,
    panY: 0,
  });
  const targetCamRef = useRef<{ zoom: number; panX: number; panY: number }>({
    zoom: 1,
    panX: 0,
    panY: 0,
  });
  const rafIdRef = useRef<number | null>(null);
  const viewportGroupRef = useRef<SVGGElement | null>(null);
  const zoomLabelRef = useRef<HTMLSpanElement | null>(null);
  const dragRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    origPanX: number;
    origPanY: number;
    unitsPerPx: number;
    moved: boolean;
  }>({ active: false, startX: 0, startY: 0, origPanX: 0, origPanY: 0, unitsPerPx: 1, moved: false });
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const applyCameraDom = (cam: { zoom: number; panX: number; panY: number }) => {
    if (viewportGroupRef.current) {
      viewportGroupRef.current.setAttribute(
        "transform",
        `translate(${cam.panX.toFixed(2)} ${cam.panY.toFixed(2)}) scale(${cam.zoom.toFixed(4)})`
      );
    }
    if (zoomLabelRef.current) {
      zoomLabelRef.current.textContent = `${Math.round(cam.zoom * 100)}%`;
    }
  };

  const startCameraAnim = () => {
    if (rafIdRef.current != null) return;
    const step = () => {
      const cur = camRef.current;
      const tgt = targetCamRef.current;
      const ease = 0.28;
      cur.zoom += (tgt.zoom - cur.zoom) * ease;
      cur.panX += (tgt.panX - cur.panX) * ease;
      cur.panY += (tgt.panY - cur.panY) * ease;
      const done =
        Math.abs(tgt.zoom - cur.zoom) < 0.0008 &&
        Math.abs(tgt.panX - cur.panX) < 0.25 &&
        Math.abs(tgt.panY - cur.panY) < 0.25;
      if (done) {
        cur.zoom = tgt.zoom;
        cur.panX = tgt.panX;
        cur.panY = tgt.panY;
        applyCameraDom(cur);
        rafIdRef.current = null;
        return;
      }
      applyCameraDom(cur);
      rafIdRef.current = requestAnimationFrame(step);
    };
    rafIdRef.current = requestAnimationFrame(step);
  };

  const cancelCameraAnim = () => {
    if (rafIdRef.current != null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  };

  const zoomAroundSvgPoint = (anchorX: number, anchorY: number, factor: number) => {
    const tgt = targetCamRef.current;
    const nextZoom = Math.max(0.45, Math.min(3.0, tgt.zoom * factor));
    const worldX = (anchorX - tgt.panX) / tgt.zoom;
    const worldY = (anchorY - tgt.panY) / tgt.zoom;
    tgt.zoom = nextZoom;
    tgt.panX = anchorX - worldX * nextZoom;
    tgt.panY = anchorY - worldY * nextZoom;
    startCameraAnim();
  };

  const clientToSvgPoint = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const ctm = svg.getScreenCTM();
    if (!ctm) return null;
    const pt = svg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const res = pt.matrixTransform(ctm.inverse());
    return { x: res.x, y: res.y };
  };

  useEffect(() => {
    return () => cancelCameraAnim();
  }, []);

  const boardReqSeqRef = useRef(0);

  const loadBoards = async (forceRefresh = false) => {
    const seq = ++boardReqSeqRef.current;
    const targetRegion = regionKey;
    if (!forceRefresh && classBoardBundleCache.has(targetRegion)) {
      setBundle(classBoardBundleCache.get(targetRegion)!);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await invoke<ClassBoardBundle>("get_class_boards", {
        region: targetRegion,
        forceRefresh,
      });
      classBoardBundleCache.set(targetRegion, res);
      if (seq !== boardReqSeqRef.current) return;
      setBundle(res);
    } catch (e) {
      if (seq !== boardReqSeqRef.current) return;
      setError(String(e));
    } finally {
      if (seq === boardReqSeqRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    void loadBoards(false);
  }, [regionKey]);

  // Close node detail modal on Escape
  useEffect(() => {
    if (detailModalSquareId == null) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setDetailModalSquareId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [detailModalSquareId]);

  // Native non-passive wheel listener: CAD-style zoom anchored strictly at mouse cursor position
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onNativeWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      const pt = clientToSvgPoint(ev.clientX, ev.clientY);
      if (!pt) return;
      // Smooth proportional step for both discrete wheel notches and trackpad pinch/scroll
      const delta = Math.max(-180, Math.min(180, ev.deltaY));
      const factor = Math.exp(-delta * 0.00145);
      zoomAroundSvgPoint(pt.x, pt.y, factor);
    };
    el.addEventListener("wheel", onNativeWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onNativeWheel);
    };
  }, []);

  const boardById = useMemo(() => {
    const m = new Map<number, ClassBoardData>();
    for (const b of bundle?.boards ?? []) {
      m.set(b.id, b);
    }
    return m;
  }, [bundle]);

  const activeDef = CLASS_BOARD_DEFS[selectedClassIdx] ?? CLASS_BOARD_DEFS[0];
  const activeBoard = useMemo(() => {
    const id = boardKind === "grand" ? activeDef.grandBoardId : activeDef.boardId;
    return boardById.get(id) ?? null;
  }, [boardById, activeDef, boardKind]);

  // Reset pan/zoom/selection when switching board
  useEffect(() => {
    cancelCameraAnim();
    camRef.current = { zoom: 1, panX: 0, panY: 0 };
    targetCamRef.current = { zoom: 1, panX: 0, panY: 0 };
    applyCameraDom(camRef.current);
    setHoverTip(null);
    setDetailModalSquareId(null);
    setPathTargetSquareId(null);
    if (costScope === "path") setCostScope("current");
  }, [selectedClassIdx, boardKind]);

  // Player inventory item count map (warehouse + storage + present box)
  const itemCountMap = useMemo(() => {
    const m = new Map<number, number>();
    for (const row of account?.items ?? []) {
      m.set(row.id, (row.warehouse ?? 0) + (row.storage ?? 0) + (row.presentBox ?? 0));
    }
    return m;
  }, [account]);
  const userQp = account?.userInfo?.qp ?? 0;

  const unlockedSet = useMemo(
    () => (activeBoard ? getUnlockedSquareSet(account, activeBoard.id) : new Set<number>()),
    [account, activeBoard]
  );

  // Simulated prerequisite path when right-clicking a locked square
  const simulatedPathIds = useMemo(() => {
    if (!activeBoard || pathTargetSquareId == null) return [];
    if (unlockedSet.has(pathTargetSquareId)) return [];
    return computeUnlockPath(activeBoard, unlockedSet, pathTargetSquareId);
  }, [activeBoard, unlockedSet, pathTargetSquareId]);

  const simulatedPathSet = useMemo(() => new Set(simulatedPathIds), [simulatedPathIds]);

  const effectiveUnlockedForBuffs = useMemo(() => {
    if (!includePathInBuffs || simulatedPathIds.length === 0) return unlockedSet;
    const next = new Set(unlockedSet);
    for (const id of simulatedPathIds) next.add(id);
    return next;
  }, [unlockedSet, simulatedPathIds, includePathInBuffs]);

  const buffSummary = useMemo(
    () => computeClassScoreBuffs(activeBoard, effectiveUnlockedForBuffs),
    [activeBoard, effectiveUnlockedForBuffs]
  );

  const realBuffSummary = useMemo(
    () => computeClassScoreBuffs(activeBoard, unlockedSet),
    [activeBoard, unlockedSet]
  );

  const squareById = useMemo(() => {
    const m = new Map<number, ClassBoardSquare>();
    for (const sq of activeBoard?.squares ?? []) m.set(sq.id, sq);
    return m;
  }, [activeBoard]);

  // Precompute adjacency & continuous line-lit states across blank bend waypoints (#C1)
  const { litEdgeIds, pathEdgeIds, litBlankIds } = useMemo(() => {
    const litEdges = new Set<number>();
    const pathEdges = new Set<number>();
    const litBlanks = new Set<number>();
    if (!activeBoard) return { litEdgeIds: litEdges, pathEdgeIds: pathEdges, litBlankIds: litBlanks };

    const adj = new Map<number, number[]>();
    for (const ln of activeBoard.lines) {
      const a = adj.get(ln.prevSquareId) ?? [];
      a.push(ln.nextSquareId);
      adj.set(ln.prevSquareId, a);
      const b = adj.get(ln.nextSquareId) ?? [];
      b.push(ln.prevSquareId);
      adj.set(ln.nextSquareId, b);
    }

    // Walk away from `forbidden` starting at `start` across blank waypoints until reaching real non-blank nodes
    const findRealEndpoints = (start: number, forbidden: number): number[] => {
      const sq0 = squareById.get(start);
      if (!sq0 || !isBlankSquare(sq0)) return [start];
      const visited = new Set<number>([forbidden, start]);
      const queue = [start];
      const reals: number[] = [];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        for (const nxt of adj.get(cur) ?? []) {
          if (visited.has(nxt)) continue;
          visited.add(nxt);
          const sq = squareById.get(nxt);
          if (!sq || !isBlankSquare(sq)) {
            reals.push(nxt);
          } else {
            queue.push(nxt);
          }
        }
      }
      return reals;
    };

    const isUnlockedOrPath = (id: number) => unlockedSet.has(id) || simulatedPathSet.has(id);

    for (const ln of activeBoard.lines) {
      const endsA = findRealEndpoints(ln.prevSquareId, ln.nextSquareId);
      const endsB = findRealEndpoints(ln.nextSquareId, ln.prevSquareId);
      const aUnlocked = endsA.some((id) => unlockedSet.has(id));
      const bUnlocked = endsB.some((id) => unlockedSet.has(id));
      if (aUnlocked && bUnlocked) {
        litEdges.add(ln.id);
        const sqA = squareById.get(ln.prevSquareId);
        const sqB = squareById.get(ln.nextSquareId);
        if (sqA && isBlankSquare(sqA)) litBlanks.add(sqA.id);
        if (sqB && isBlankSquare(sqB)) litBlanks.add(sqB.id);
      } else if (
        endsA.some(isUnlockedOrPath) &&
        endsB.some(isUnlockedOrPath) &&
        (endsA.some((id) => simulatedPathSet.has(id)) || endsB.some((id) => simulatedPathSet.has(id)))
      ) {
        pathEdges.add(ln.id);
      }
    }

    return { litEdgeIds: litEdges, pathEdgeIds: pathEdges, litBlankIds: litBlanks };
  }, [activeBoard, squareById, unlockedSet, simulatedPathSet]);

  // Cost rows for current board remaining / all 9 boards remaining / simulated path
  const costRows = useMemo(() => {
    if (!bundle) return [];
    if (costScope === "path" && activeBoard && simulatedPathIds.length > 0) {
      const sqs = activeBoard.squares.filter(
        (s) => !isBlankSquare(s) && simulatedPathSet.has(s.id)
      );
      return computeSquaresCostSummary(sqs, itemCountMap, userQp);
    }
    if (costScope === "all") {
      const allLocked: ClassBoardSquare[] = [];
      for (const def of CLASS_BOARD_DEFS) {
        const b = boardById.get(boardKind === "grand" ? def.grandBoardId : def.boardId);
        if (!b) continue;
        const uSet = getUnlockedSquareSet(account, b.id);
        for (const sq of b.squares) {
          if (!isBlankSquare(sq) && !uSet.has(sq.id)) allLocked.push(sq);
        }
      }
      return computeSquaresCostSummary(allLocked, itemCountMap, userQp);
    }
    if (!activeBoard) return [];
    const remaining = activeBoard.squares.filter(
      (s) => !isBlankSquare(s) && !unlockedSet.has(s.id)
    );
    return computeSquaresCostSummary(remaining, itemCountMap, userQp);
  }, [
    bundle,
    costScope,
    activeBoard,
    simulatedPathIds,
    simulatedPathSet,
    boardById,
    boardKind,
    account,
    unlockedSet,
    itemCountMap,
    userQp,
  ]);

  // Compute SVG viewBox & true orbital symmetry origin from native game coordinates (invert Y so +Y is UP)
  const boardGeometry = useMemo(() => {
    if (!activeBoard || activeBoard.squares.length === 0) {
      return {
        minX: -500,
        minY: -300,
        width: 1000,
        height: 600,
        cx: 0,
        cy: 0,
        originX: 0,
        originY: 0,
        nodeRadius: 24,
      };
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let startSumX = 0;
    let startSumY = 0;
    let startCount = 0;
    for (const sq of activeBoard.squares) {
      const sx = sq.posX;
      const sy = -sq.posY;
      if (sx < minX) minX = sx;
      if (sx > maxX) maxX = sx;
      if (sy < minY) minY = sy;
      if (sy > maxY) maxY = sy;
      if (sq.isStart) {
        startSumX += sx;
        startSumY += sy;
        startCount += 1;
      }
    }
    const spanX = Math.max(200, maxX - minX);
    const spanY = Math.max(200, maxY - minY);
    const padX = activeBoard.isGrand ? Math.max(95, spanX * 0.28) : Math.max(115, spanX * 0.08);
    const padY = activeBoard.isGrand ? Math.max(85, spanY * 0.24) : Math.max(95, spanY * 0.11);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    // True orbital symmetry axis is the exact midpoint of isStart nodes (not bounding-box midpoint!)
    const originX = startCount >= 2 ? startSumX / startCount : activeBoard.isGrand ? cx : 0;
    const originY = startCount >= 2 ? startSumY / startCount : activeBoard.isGrand ? cy : 0;
    const nodeRadius = activeBoard.isGrand ? 28 : 24;
    return {
      minX: minX - padX,
      minY: minY - padY,
      width: spanX + padX * 2,
      height: spanY + padY * 2,
      cx,
      cy,
      originX,
      originY,
      nodeRadius,
    };
  }, [activeBoard]);

  const detailModalSquare = useMemo(() => {
    return detailModalSquareId != null ? squareById.get(detailModalSquareId) ?? null : null;
  }, [detailModalSquareId, squareById]);

  // Overall progress across all 9 classes
  const overallProgress = useMemo(() => {
    let clsUnlocked = 0;
    let clsTotal = 0;
    let grdUnlocked = 0;
    let grdTotal = 0;
    for (const def of CLASS_BOARD_DEFS) {
      const cb = boardById.get(def.boardId);
      if (cb) {
        const u = getUnlockedSquareSet(account, cb.id);
        for (const sq of cb.squares) {
          if (isBlankSquare(sq) || sq.isLock) continue;
          clsTotal += 1;
          if (u.has(sq.id)) clsUnlocked += 1;
        }
      }
      const gb = boardById.get(def.grandBoardId);
      if (gb) {
        const u = getUnlockedSquareSet(account, gb.id);
        for (const sq of gb.squares) {
          if (isBlankSquare(sq) || sq.isLock) continue;
          grdTotal += 1;
          if (u.has(sq.id)) grdUnlocked += 1;
        }
      }
    }
    return { clsUnlocked, clsTotal, grdUnlocked, grdTotal };
  }, [boardById, account]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("[data-board-node]")) return;
    cancelCameraAnim();
    // Sync target camera to current live camera so interrupting mid-zoom doesn't snap forward on next scroll (R17)
    targetCamRef.current = { ...camRef.current };
    setHoverTip(null);
    const ctm = svgRef.current?.getScreenCTM();
    const unitsPerPx =
      ctm && ctm.a > 0
        ? 1 / ctm.a
        : (() => {
            const rect = (svgRef.current ?? canvasRef.current)?.getBoundingClientRect();
            return rect && rect.width > 0 && rect.height > 0
              ? Math.max(boardGeometry.width / rect.width, boardGeometry.height / rect.height)
              : 1;
          })();
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      origPanX: camRef.current.panX,
      origPanY: camRef.current.panY,
      unitsPerPx,
      moved: false,
    };
    (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    const dxPx = e.clientX - dragRef.current.startX;
    const dyPx = e.clientY - dragRef.current.startY;
    if (Math.abs(dxPx) > 3 || Math.abs(dyPx) > 3) {
      dragRef.current.moved = true;
    }
    // 1:1 instant drag in SVG viewBox space (no React re-render!)
    const nextPanX = dragRef.current.origPanX + dxPx * dragRef.current.unitsPerPx;
    const nextPanY = dragRef.current.origPanY + dyPx * dragRef.current.unitsPerPx;
    camRef.current.panX = nextPanX;
    camRef.current.panY = nextPanY;
    targetCamRef.current.panX = nextPanX;
    targetCamRef.current.panY = nextPanY;
    applyCameraDom(camRef.current);
  };

  const handlePointerUp = () => {
    dragRef.current.active = false;
  };

  const handleNodeMouseMove = (sq: ClassBoardSquare, e: React.MouseEvent) => {
    if (dragRef.current.active) return;
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    setHoverTip({
      sq,
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    });
  };

  const handleRightClickNode = (sq: ClassBoardSquare, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (unlockedSet.has(sq.id)) return;
    if (pathTargetSquareId === sq.id) {
      setPathTargetSquareId(null);
      if (costScope === "path") setCostScope("current");
    } else {
      setPathTargetSquareId(sq.id);
      setCostScope("path");
    }
  };

  const sandCount = itemCountMap.get(50) ?? 0;
  const officialBoardCrestUrl = `/fgo-icons/class_board_${activeDef.boardId}.png`;

  // Memoize heavy SVG layers so hover tooltip updates never reconcile 90+ SVG nodes
  const starChartInnerLayers = useMemo(() => {
    if (!activeBoard) return null;
    const ox = boardGeometry.originX;
    const oy = boardGeometry.originY;
    const isExtraBoard = activeDef.key === "extra1" || activeDef.key === "extra2";
    // Official ClassIcon PNGs have ~20% outer glow padding: 256px makes single-class emblems ~66% of R=156 Earth (matches in-game!)
    const crestSize = isExtraBoard ? 182 : 256;
    const crestHalf = crestSize / 2;

    return (
      <>
        {/* Starfield Background Speckles */}
        <g pointerEvents="none">
          {STARFIELD_POINTS.map((st, idx) => (
            <circle
              key={idx}
              cx={ox + st.x}
              cy={oy + st.y}
              r={boardKind === "grand" ? st.r * 0.45 : st.r}
              fill={idx % 3 === 0 ? "#bae6fd" : "#ffffff"}
              opacity={st.o}
            />
          ))}
        </g>

        {/* In-Game Celestial Astrolabe & Centerpiece anchored strictly on true symmetry axis (ox, oy) */}
        {boardKind === "grand" ? (
          <g pointerEvents="none">
            <circle cx={ox} cy={oy} r={275} fill="url(#grandCoreGlow)" />
            {/* Outer Golden Zodiac Rim */}
            <circle
              cx={ox}
              cy={oy}
              r={268}
              fill="none"
              stroke="#eab95c"
              strokeOpacity={0.72}
              strokeWidth={4}
            />
            <circle
              cx={ox}
              cy={oy}
              r={254}
              fill="none"
              stroke="#f6d586"
              strokeOpacity={0.45}
              strokeWidth={1.6}
            />
            <circle
              cx={ox}
              cy={oy}
              r={220}
              fill="none"
              stroke="#60a5fa"
              strokeOpacity={0.42}
              strokeWidth={2}
            />
            <circle
              cx={ox}
              cy={oy}
              r={165}
              fill="none"
              stroke="#93c5fd"
              strokeOpacity={0.35}
              strokeWidth={1.4}
              strokeDasharray="6 6"
            />
            <circle
              cx={ox}
              cy={oy}
              r={112}
              fill="none"
              stroke="#7dd3fc"
              strokeOpacity={0.55}
              strokeWidth={2}
            />
            {/* Perimeter Compass Ticks */}
            {ASTROLABE_TICKS.filter((_, i) => i % 2 === 0).map((rad, i) => (
              <line
                key={i}
                x1={ox + Math.cos(rad) * 255}
                y1={oy + Math.sin(rad) * 255}
                x2={ox + Math.cos(rad) * 267}
                y2={oy + Math.sin(rad) * 267}
                stroke="#fde68a"
                strokeOpacity={0.45}
                strokeWidth={1.2}
              />
            ))}
            {/* Radiant 4-Way Starburst Cross Beams */}
            <line
              x1={ox - 245}
              y1={oy}
              x2={ox + 245}
              y2={oy}
              stroke="#bae6fd"
              strokeOpacity="0.45"
              strokeWidth="6"
            />
            <line
              x1={ox}
              y1={oy - 245}
              x2={ox}
              y2={oy + 245}
              stroke="#bae6fd"
              strokeOpacity="0.45"
              strokeWidth="6"
            />
            <line
              x1={ox - 245}
              y1={oy}
              x2={ox + 245}
              y2={oy}
              stroke="#ffffff"
              strokeOpacity="0.72"
              strokeWidth="2"
            />
            <line
              x1={ox}
              y1={oy - 245}
              x2={ox}
              y2={oy + 245}
              stroke="#ffffff"
              strokeOpacity="0.72"
              strokeWidth="2"
            />
            {/* Enlarged Radiant Official Class Crest */}
            <image
              href={officialBoardCrestUrl}
              x={ox - 62}
              y={oy - 62}
              width={124}
              height={124}
              filter="url(#grandCrestGlow)"
            />
          </g>
        ) : (
          <g pointerEvents="none">
            {/* Sweeping Intersecting Orbital Arcs (Left & Right Wings) */}
            <ellipse
              cx={ox - 580}
              cy={oy - 80}
              rx={540}
              ry={360}
              fill="none"
              stroke="#7aa2ff"
              strokeOpacity={0.18}
              strokeWidth={1.6}
            />
            <ellipse
              cx={ox + 580}
              cy={oy + 80}
              rx={540}
              ry={360}
              fill="none"
              stroke="#7aa2ff"
              strokeOpacity={0.18}
              strokeWidth={1.6}
            />
            <circle
              cx={ox - 880}
              cy={oy + 20}
              r={420}
              fill="none"
              stroke="#93c5fd"
              strokeOpacity={0.14}
              strokeWidth={1.4}
            />
            <circle
              cx={ox + 880}
              cy={oy - 20}
              r={420}
              fill="none"
              stroke="#93c5fd"
              strokeOpacity={0.14}
              strokeWidth={1.4}
            />

            {/* Classic FGO Outer Double Astrolabe Band with 72 Degree Ticks */}
            <circle
              cx={ox}
              cy={oy}
              r={562}
              fill="none"
              stroke="#60a5fa"
              strokeOpacity={0.55}
              strokeWidth={4}
            />
            <circle
              cx={ox}
              cy={oy}
              r={534}
              fill="none"
              stroke="#93c5fd"
              strokeOpacity={0.42}
              strokeWidth={2}
            />
            {ASTROLABE_TICKS.map((rad, i) => (
              <line
                key={i}
                x1={ox + Math.cos(rad) * 534}
                y1={oy + Math.sin(rad) * 534}
                x2={ox + Math.cos(rad) * 562}
                y2={oy + Math.sin(rad) * 562}
                stroke="#93c5fd"
                strokeOpacity={i % 6 === 0 ? 0.55 : 0.25}
                strokeWidth={i % 6 === 0 ? 2 : 1.1}
              />
            ))}

            {/* Mid Concentric Star-Track Rings */}
            {[475, 415, 350, 260, 198].map((r, i) => (
              <circle
                key={r}
                cx={ox}
                cy={oy}
                r={r}
                fill="none"
                stroke="#60a5fa"
                strokeOpacity={i === 0 ? 0.34 : 0.22}
                strokeWidth={i === 0 ? 2.2 : 1.4}
                strokeDasharray={i === 2 ? "10 8" : undefined}
              />
            ))}

            {/* 4 Cardinal Fan-Burst Rays Radiating from Center */}
            {CARDINAL_FAN_ANGLES.map((rad, i) => (
              <line
                key={i}
                x1={ox + Math.cos(rad) * 162}
                y1={oy + Math.sin(rad) * 162}
                x2={ox + Math.cos(rad) * 345}
                y2={oy + Math.sin(rad) * 345}
                stroke="#60a5fa"
                strokeOpacity={0.28}
                strokeWidth={2}
              />
            ))}

            {/* Bleached Earth Atmospheric Halo + 3D Sphere (R=156 grazes start nodes at r=173 like in-game) */}
            <circle cx={ox} cy={oy} r={208} fill="url(#earthAuraGlow)" />
            <circle
              cx={ox}
              cy={oy}
              r={156}
              fill="url(#bleachedEarthGrad)"
              stroke="#e2e8f0"
              strokeOpacity="0.68"
              strokeWidth="2.6"
            />
            {/* Subtle Bleached-Earth Continental Silhouette */}
            <path
              d={`M ${ox - 102} ${oy - 62} Q ${ox - 45} ${oy - 96} ${ox + 15} ${oy - 74} Q ${ox + 82} ${oy - 60} ${ox + 106} ${oy - 14} Q ${ox + 60} ${oy + 22} ${ox + 8} ${oy + 10} Q ${ox - 38} ${oy + 48} ${ox - 90} ${oy + 18} Z`}
              fill="#7c759c"
              fillOpacity="0.22"
            />
            <path
              d={`M ${ox - 28} ${oy + 38} Q ${ox + 36} ${oy + 26} ${ox + 82} ${oy + 68} Q ${ox + 30} ${oy + 108} ${ox - 34} ${oy + 96} Z`}
              fill="#7c759c"
              fillOpacity="0.2"
            />

            {/* EXⅠ & EXⅡ Satellite 4-Class Lilac-White Embossed Emblems (enlarged 68x68, no gold!) */}
            {isExtraBoard &&
              (() => {
                const sats =
                  activeDef.key === "extra1"
                    ? [
                        { cls: "shielder", dx: 0, dy: -114 },
                        { cls: "ruler", dx: -114, dy: 0 },
                        { cls: "avenger", dx: 114, dy: 0 },
                        { cls: "moonCancer", dx: 0, dy: 114 },
                      ]
                    : [
                        { cls: "alterEgo", dx: 0, dy: -114 },
                        { cls: "foreigner", dx: -114, dy: 0 },
                        { cls: "pretender", dx: 114, dy: 0 },
                        { cls: "beast", dx: 0, dy: 114 },
                      ];
                return sats.map((s) => (
                  <image
                    key={s.cls}
                    href={`/fgo-icons/class_${s.cls}.png`}
                    x={ox + s.dx - 34}
                    y={oy + s.dy - 34}
                    width={68}
                    height={68}
                    filter="url(#earthSubClassEmboss)"
                  />
                ));
              })()}

            {/* Official Embossed ClassIcon1..9 on Bleached Earth (in-game proportion, strictly centered on symmetry axis) */}
            <image
              href={officialBoardCrestUrl}
              x={ox - crestHalf}
              y={oy - crestHalf}
              width={crestSize}
              height={crestSize}
              opacity={0.98}
              filter="url(#earthCrestEmboss)"
            />
          </g>
        )}

        {/* Constellation Connection Lines (Continuous Glow Across Blank Bend Waypoints #C1) */}
        <g>
          {activeBoard.lines.map((ln) => {
            const a = squareById.get(ln.prevSquareId);
            const b = squareById.get(ln.nextSquareId);
            if (!a || !b) return null;
            const isLit = litEdgeIds.has(ln.id);
            const isPath = pathEdgeIds.has(ln.id);
            return (
              <g key={ln.id}>
                {isLit && (
                  <line
                    x1={a.posX}
                    y1={-a.posY}
                    x2={b.posX}
                    y2={-b.posY}
                    stroke={boardKind === "grand" ? "#fbbf24" : "#3b82f6"}
                    strokeOpacity={0.5}
                    strokeWidth={boardKind === "grand" ? 13 : 12}
                    strokeLinecap="round"
                  />
                )}
                <line
                  x1={a.posX}
                  y1={-a.posY}
                  x2={b.posX}
                  y2={-b.posY}
                  stroke={
                    isLit
                      ? boardKind === "grand"
                        ? "#fef08a"
                        : "#e0f2fe"
                      : isPath
                      ? "#fbbf24"
                      : "#475569"
                  }
                  strokeOpacity={isLit ? 0.98 : isPath ? 0.92 : 0.4}
                  strokeWidth={isLit ? 4.8 : isPath ? 4.2 : 2.5}
                  strokeDasharray={isPath && !isLit ? "10 6" : undefined}
                  strokeLinecap="round"
                />
              </g>
            );
          })}
        </g>

        {/* Constellation Nodes */}
        <g>
          {activeBoard.squares.map((sq) => {
            const sx = sq.posX;
            const sy = -sq.posY;
            if (isBlankSquare(sq)) {
              const lit = litBlankIds.has(sq.id);
              return (
                <circle
                  key={sq.id}
                  cx={sx}
                  cy={sy}
                  r={lit ? 4.5 : 2.4}
                  fill={lit ? "#e0f2fe" : "#475569"}
                  opacity={lit ? 0.95 : 0.45}
                  pointerEvents="none"
                />
              );
            }

            const isUnlocked = unlockedSet.has(sq.id);
            const isOnPath = simulatedPathSet.has(sq.id);
            const isModalTarget = detailModalSquareId === sq.id;
            const isPathTarget = pathTargetSquareId === sq.id;
            const r = boardGeometry.nodeRadius;

            if (sq.isLock) {
              const tc = torchPalette(sq);
              const iconSize = r * 2.55;
              const iconHalf = iconSize / 2;
              return (
                <g
                  key={sq.id}
                  data-board-node="1"
                  className="cursor-pointer"
                  onMouseEnter={(e) => handleNodeMouseMove(sq, e)}
                  onMouseMove={(e) => handleNodeMouseMove(sq, e)}
                  onMouseLeave={() => setHoverTip(null)}
                  onClick={(e) => {
                    e.stopPropagation();
                    setHoverTip(null);
                    setDetailModalSquareId(sq.id);
                  }}
                  onContextMenu={(e) => handleRightClickNode(sq, e)}
                >
                  {/* Soft torch halo */}
                  <circle
                    cx={sx}
                    cy={sy}
                    r={isUnlocked || isModalTarget || isPathTarget ? r * 1.48 : r * 1.12}
                    fill={isOnPath ? "rgba(251, 191, 36, 0.45)" : tc.glow}
                    opacity={isUnlocked ? 0.5 : isOnPath ? 0.48 : 0.2}
                  />
                  {/* Selection/path highlight ring */}
                  {(isModalTarget || isPathTarget || isOnPath) && (
                    <circle
                      cx={sx}
                      cy={sy}
                      r={r * 1.25}
                      fill="none"
                      stroke={isModalTarget || isPathTarget ? "#ffffff" : "#fbbf24"}
                      strokeWidth={3}
                      strokeDasharray={isOnPath && !isModalTarget && !isPathTarget ? "6 4" : undefined}
                    />
                  )}
                  {/* Official in-game Torch icon */}
                  <image
                    href={tc.iconUrl}
                    x={sx - iconHalf}
                    y={sy - iconHalf}
                    width={iconSize}
                    height={iconSize}
                    opacity={isUnlocked ? 1 : isOnPath ? 0.9 : 0.52}
                    filter={isUnlocked ? tc.glowFilter : undefined}
                  />
                </g>
              );
            }

            const clipId = `sq-clip-${activeBoard.id}-${sq.id}`;
            const ringColor =
              isModalTarget || isPathTarget
                ? "#ffffff"
                : isUnlocked
                ? boardKind === "grand"
                  ? "#fbbf24"
                  : "#7dd3fc"
                : isOnPath
                ? "#f59e0b"
                : "#475569";

            return (
              <g
                key={sq.id}
                data-board-node="1"
                className="cursor-pointer"
                onMouseEnter={(e) => handleNodeMouseMove(sq, e)}
                onMouseMove={(e) => handleNodeMouseMove(sq, e)}
                onMouseLeave={() => setHoverTip(null)}
                onClick={(e) => {
                  e.stopPropagation();
                  setHoverTip(null);
                  setDetailModalSquareId(sq.id);
                }}
                onContextMenu={(e) => handleRightClickNode(sq, e)}
              >
                <defs>
                  <clipPath id={clipId}>
                    <circle cx={sx} cy={sy} r={r - 3} />
                  </clipPath>
                </defs>
                {(isUnlocked || isOnPath || isModalTarget) && (
                  <circle
                    cx={sx}
                    cy={sy}
                    r={r + 7}
                    fill={
                      isOnPath
                        ? "rgba(251, 191, 36, 0.36)"
                        : boardKind === "grand"
                        ? "rgba(251, 191, 36, 0.35)"
                        : "rgba(56, 189, 248, 0.36)"
                    }
                  />
                )}
                <circle
                  cx={sx}
                  cy={sy}
                  r={r}
                  fill={isUnlocked ? "#0f172a" : "#0b1224"}
                  stroke={ringColor}
                  strokeWidth={isModalTarget || isPathTarget ? 4.2 : isUnlocked ? 3.4 : 2}
                  filter={
                    isUnlocked
                      ? boardKind === "grand"
                        ? "url(#starGlowGold)"
                        : "url(#starGlowCyan)"
                      : undefined
                  }
                />
                {sq.icon && (
                  <image
                    href={resolveClassBoardSquareIcon(sq.icon)}
                    x={sx - (r - 3)}
                    y={sy - (r - 3)}
                    width={(r - 3) * 2}
                    height={(r - 3) * 2}
                    clipPath={`url(#${clipId})`}
                    opacity={isUnlocked ? 1 : isOnPath ? 0.88 : 0.44}
                  />
                )}
                {sq.isStart && (
                  <circle
                    cx={sx}
                    cy={sy}
                    r={r + 3.2}
                    fill="none"
                    stroke="#fde047"
                    strokeWidth={1.6}
                    strokeDasharray="4 3"
                  />
                )}
              </g>
            );
          })}
        </g>
      </>
    );
  }, [
    activeBoard,
    boardGeometry,
    activeDef.key,
    boardKind,
    officialBoardCrestUrl,
    squareById,
    litEdgeIds,
    pathEdgeIds,
    litBlankIds,
    unlockedSet,
    simulatedPathSet,
    detailModalSquareId,
    pathTargetSquareId,
  ]);

  return (
    <div className="space-y-4">
      {/* 1. 9-Class Grand Servant Wall + Dual Concentric SVG Progress Rings */}
      <section className="rounded-2xl chaldea-panel p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Crown className="w-4 h-4" style={{ color: "var(--accent-gold)" }} />
            <h3 className="text-sm font-bold" style={{ color: "var(--text-primary)" }}>
              9 职阶冠位英灵墙 & 星图总览
            </h3>
            <span
              className="text-xs px-2 py-0.5 rounded-full tabular-nums"
              style={{
                background: "var(--accent-cyan-bg)",
                color: "var(--accent-cyan)",
              }}
            >
              职阶星图 {overallProgress.clsUnlocked}/{overallProgress.clsTotal}
            </span>
            <span
              className="text-xs px-2 py-0.5 rounded-full tabular-nums"
              style={{
                background: "var(--accent-gold-bg)",
                color: "var(--accent-gold)",
              }}
            >
              冠位星图 {overallProgress.grdUnlocked}/{overallProgress.grdTotal}
            </span>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span style={{ color: "var(--text-secondary)" }}>
              星光之砂：<strong style={{ color: "var(--accent-cyan)" }}>{sandCount.toLocaleString()}</strong>
            </span>
            <button
              type="button"
              disabled={loading}
              onClick={() => loadBoards(true)}
              title="从 Atlas Academy 重新同步最新星图数据"
              className="icon-anim-spin active:scale-[0.97] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer hover:bg-[var(--bg-control-hover)] disabled:opacity-50 transition-transform"
              style={{
                background: "var(--bg-control)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              {loading ? "同步星图..." : "刷新星图"}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-9 gap-2">
          {CLASS_BOARD_DEFS.map((def, idx) => {
            const isSelected = idx === selectedClassIdx;
            const grandSvt = findGrandServantForBoard(def, account, servantMap);
            const cb = boardById.get(def.boardId);
            const gb = boardById.get(def.grandBoardId);
            const cbUnlocked = cb ? getUnlockedSquareSet(account, cb.id) : new Set<number>();
            const gbUnlocked = gb ? getUnlockedSquareSet(account, gb.id) : new Set<number>();
            const cbTotal = cb
              ? cb.squares.filter((s) => !isBlankSquare(s) && !s.isLock).length
              : 0;
            const cbDone = cb
              ? cb.squares.filter((s) => !isBlankSquare(s) && !s.isLock && cbUnlocked.has(s.id)).length
              : 0;
            const gbTotal = gb
              ? gb.squares.filter((s) => !isBlankSquare(s) && !s.isLock).length
              : 0;
            const gbDone = gb
              ? gb.squares.filter((s) => !isBlankSquare(s) && !s.isLock && gbUnlocked.has(s.id)).length
              : 0;
            const clsPct = cbTotal > 0 ? cbDone / cbTotal : 0;
            const grdPct = gbTotal > 0 ? gbDone / gbTotal : 0;

            return (
              <button
                key={def.boardId}
                type="button"
                onClick={() => setSelectedClassIdx(idx)}
                className="group chaldea-lift relative rounded-xl border p-2 flex flex-col items-center gap-1.5 cursor-pointer text-center"
                style={
                  isSelected
                    ? {
                        background: "var(--bg-card-in-team)",
                        borderColor: "var(--accent-gold)",
                        boxShadow: "0 0 0 1px var(--accent-gold-border)",
                      }
                    : {
                        background: "var(--bg-control)",
                        borderColor: "var(--border-subtle)",
                      }
                }
              >
                <div className="flex items-center gap-1 w-full justify-center">
                  {def.key === "extra1" || def.key === "extra2" ? (
                    <ExtraClassWallIcon variant={def.key} />
                  ) : (
                    <FgoClassIcon classNameName={def.iconClass} size="w-3.5 h-3.5" alt={def.label} />
                  )}
                  <span
                    className="text-xs font-bold truncate"
                    style={{
                      color: isSelected ? "var(--accent-gold)" : "var(--text-primary)",
                    }}
                  >
                    {def.shortLabel}
                  </span>
                </div>

                {/* Grand Servant Avatar nested inside enlarged Dual Concentric SVG Progress Ring */}
                <div className="relative w-[74px] h-[74px] flex items-center justify-center my-0.5 transition-transform duration-200 ease-out group-hover:scale-[1.04]">
                  <DualClassRing classPct={clsPct} grandPct={grdPct} size={74} />
                  {grandSvt ? (
                    <img
                      src={resolveFgoImageUrl(grandSvt.master.face)}
                      alt={grandSvt.master.name}
                      title={`冠位${def.label}：${grandSvt.master.name}（双击查看详情）`}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        onOpenServantDetail?.(grandSvt.master.id);
                      }}
                      className="absolute w-[50px] h-[50px] rounded-full object-cover border-2 shadow-sm"
                      style={{ borderColor: "var(--accent-gold)" }}
                    />
                  ) : (
                    <span
                      className="absolute w-[50px] h-[50px] rounded-full flex items-center justify-center opacity-40"
                      style={{ background: "var(--bg-subtle)" }}
                      title={`尚未钦定冠位${def.label}`}
                    >
                      <Crown className="w-5 h-5" style={{ color: "var(--text-muted)" }} />
                    </span>
                  )}
                </div>

                <div className="w-full space-y-0.5 text-[11px] leading-tight tabular-nums">
                  <div className="truncate font-medium" style={{ color: "var(--text-secondary)" }}>
                    {grandSvt ? grandSvt.master.name : "未选冠位"}
                  </div>
                  <div className="flex items-center justify-center gap-1.5">
                    <span style={{ color: "var(--accent-cyan)" }} title="职阶星图进度">
                      {cbDone}/{cbTotal || "—"}
                    </span>
                    <span style={{ color: "var(--border-strong)" }}>·</span>
                    <span style={{ color: "var(--accent-gold)" }} title="冠位星图进度">
                      {gbDone}/{gbTotal || "—"}
                    </span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {error && (
        <div
          className="rounded-xl border px-4 py-3 text-xs flex items-center justify-between gap-2"
          style={{
            background: "var(--status-danger-bg)",
            borderColor: "var(--status-danger)",
            color: "var(--status-danger)",
          }}
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => loadBoards(true)}
            className="px-2.5 py-1 rounded-lg border font-medium cursor-pointer"
            style={{ borderColor: "var(--status-danger)" }}
          >
            重试
          </button>
        </div>
      )}

      {/* 2. Interactive Star Chart Canvas + Clean Non-Jumping Analytics Sidebar */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* Left/Main: In-Game Style Celestial SVG Star Chart Canvas (8 cols) */}
        <section className="xl:col-span-8 rounded-2xl chaldea-panel overflow-hidden flex flex-col">
          {/* Canvas Header Bar */}
          <div
            className="px-4 py-2.5 border-b chaldea-divider flex flex-wrap items-center justify-between gap-2"
            style={{ background: "var(--bg-control)" }}
          >
            <div className="flex items-center gap-2">
              <div
                className="inline-flex rounded-lg border p-0.5 text-xs"
                style={{
                  background: "var(--bg-panel-solid)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                <button
                  type="button"
                  onClick={() => setBoardKind("class")}
                  className="px-2.5 py-1 rounded-md font-semibold transition-colors cursor-pointer inline-flex items-center gap-1"
                  style={
                    boardKind === "class"
                      ? {
                          background: "var(--accent-cyan-bg)",
                          color: "var(--accent-cyan)",
                        }
                      : { color: "var(--text-secondary)" }
                  }
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  {activeDef.label} · 职阶星图
                </button>
                <button
                  type="button"
                  onClick={() => setBoardKind("grand")}
                  className="px-2.5 py-1 rounded-md font-semibold transition-colors cursor-pointer inline-flex items-center gap-1"
                  style={
                    boardKind === "grand"
                      ? {
                          background: "var(--accent-gold-bg)",
                          color: "var(--accent-gold)",
                        }
                      : { color: "var(--text-secondary)" }
                  }
                >
                  <Crown className="w-3.5 h-3.5" />
                  冠位{activeDef.label} · 冠位星图
                </button>
              </div>
              <span className="text-xs tabular-nums" style={{ color: "var(--text-secondary)" }}>
                已开放{" "}
                <strong style={{ color: boardKind === "grand" ? "var(--accent-gold)" : "var(--accent-cyan)" }}>
                  {realBuffSummary.unlockedSkillCount}
                </strong>{" "}
                / {realBuffSummary.totalSkillCount} 节点
                {realBuffSummary.totalLockCount > 0 && (
                  <span className="ml-1.5 opacity-80">
                    (旅程锁 {realBuffSummary.unlockedLockCount}/{realBuffSummary.totalLockCount})
                  </span>
                )}
              </span>
            </div>

            {/* Canvas Controls */}
            <div className="flex items-center gap-1 text-xs">
              {simulatedPathIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setPathTargetSquareId(null);
                    if (costScope === "path") setCostScope("current");
                  }}
                  className="px-2 py-1 rounded-lg border text-[11px] font-medium cursor-pointer mr-1"
                  style={{
                    background: "var(--accent-gold-bg)",
                    borderColor: "var(--accent-gold-border)",
                    color: "var(--accent-gold)",
                  }}
                >
                  清除模拟路径 ({simulatedPathIds.length})
                </button>
              )}
              <button
                type="button"
                onClick={() => zoomAroundSvgPoint(boardGeometry.cx, boardGeometry.cy, 0.82)}
                title="缩小"
                className="p-1.5 rounded-lg border cursor-pointer hover:bg-[var(--bg-subtle)]"
                style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span
                ref={zoomLabelRef}
                className="w-11 text-center text-[11px] tabular-nums"
                style={{ color: "var(--text-muted)" }}
              >
                {Math.round(camRef.current.zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => zoomAroundSvgPoint(boardGeometry.cx, boardGeometry.cy, 1.22)}
                title="放大"
                className="p-1.5 rounded-lg border cursor-pointer hover:bg-[var(--bg-subtle)]"
                style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  targetCamRef.current = { zoom: 1, panX: 0, panY: 0 };
                  startCameraAnim();
                }}
                title="居中并重置缩放比例为 100%"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border cursor-pointer hover:bg-[var(--bg-subtle)] text-[11px] font-medium"
                style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
              >
                <LocateFixed className="w-3.5 h-3.5" />
                <span>居中</span>
              </button>
            </div>
          </div>

          {/* Interactive In-Game Celestial SVG Viewport */}
          <div
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onMouseLeave={() => setHoverTip(null)}
            onContextMenu={(e) => e.preventDefault()}
            className="relative h-[560px] w-full overflow-hidden select-none cursor-grab active:cursor-grabbing"
            style={{
              touchAction: "none",
              overscrollBehavior: "contain",
              background:
                boardKind === "grand"
                  ? "radial-gradient(circle at 50% 50%, #1d3c85 0%, #0d1d4f 45%, #060d29 100%)"
                  : "radial-gradient(ellipse 68% 60% at 30% 25%, rgba(88, 64, 178, 0.42), transparent 65%), radial-gradient(ellipse 65% 58% at 75% 75%, rgba(36, 98, 205, 0.45), transparent 65%), radial-gradient(circle at 50% 50%, #172d78 0%, #0c1747 55%, #060a24 100%)",
            }}
          >
            {!activeBoard ? (
              <div className="h-full flex flex-col items-center justify-center gap-2 text-xs text-slate-300">
                <Compass className={`w-7 h-7 text-sky-400 ${loading ? "animate-spin" : ""}`} />
                <span>{loading ? "正在加载星图星轨数据..." : "暂无星图数据，请点击上方「刷新星图」"}</span>
              </div>
            ) : (
              <svg
                ref={svgRef}
                className="w-full h-full"
                viewBox={`${boardGeometry.minX} ${boardGeometry.minY} ${boardGeometry.width} ${boardGeometry.height}`}
                preserveAspectRatio="xMidYMid meet"
              >
                <defs>
                  <filter id="starGlowCyan" x="-40%" y="-40%" width="180%" height="180%">
                    <feGaussianBlur stdDeviation="4" result="blur" />
                    <feMerge>
                      <feMergeNode in="blur" />
                      <feMergeNode in="SourceGraphic" />
                    </feMerge>
                  </filter>
                  <filter id="starGlowGold" x="-40%" y="-40%" width="180%" height="180%">
                    <feGaussianBlur stdDeviation="4.5" result="blur" />
                    <feMerge>
                      <feMergeNode in="blur" />
                      <feMergeNode in="SourceGraphic" />
                    </feMerge>
                  </filter>
                  {/* High-contrast embossed drop-shadow for official white-lilac ClassIcon on Bleached Earth */}
                  <filter id="earthCrestEmboss" x="-25%" y="-25%" width="150%" height="150%">
                    <feDropShadow dx="0" dy="2.5" stdDeviation="2.5" floodColor="#1e1b4b" floodOpacity="0.82" />
                    <feDropShadow dx="0" dy="0" stdDeviation="1.4" floodColor="#312e81" floodOpacity="0.7" />
                  </filter>
                  {/* Converts local gold EX sub-class icons into Bleached Earth pale lilac-white ceramic relief */}
                  <filter id="earthSubClassEmboss" x="-25%" y="-25%" width="150%" height="150%">
                    <feColorMatrix
                      type="matrix"
                      values="0.16 0.32 0.06 0 0.42  0.15 0.30 0.06 0 0.40  0.20 0.40 0.08 0 0.48  0 0 0 0.9 0"
                      result="lilac"
                    />
                    <feDropShadow in="lilac" dx="0" dy="2" stdDeviation="2.2" floodColor="#231c4f" floodOpacity="0.72" />
                  </filter>
                  <filter id="grandCrestGlow" x="-35%" y="-35%" width="170%" height="170%">
                    <feDropShadow dx="0" dy="0" stdDeviation="5" floodColor="#38bdf8" floodOpacity="0.95" />
                    <feDropShadow dx="0" dy="0" stdDeviation="2" floodColor="#ffffff" floodOpacity="0.9" />
                  </filter>
                  <radialGradient id="bleachedEarthGrad" cx="38%" cy="32%" r="68%">
                    <stop offset="0%" stopColor="#f1effa" />
                    <stop offset="52%" stopColor="#c9c3dc" />
                    <stop offset="84%" stopColor="#8c86a8" />
                    <stop offset="100%" stopColor="#5b5578" />
                  </radialGradient>
                  <radialGradient id="earthAuraGlow" cx="50%" cy="50%" r="50%">
                    <stop offset="48%" stopColor="#60a5fa" stopOpacity="0.48" />
                    <stop offset="76%" stopColor="#3b82f6" stopOpacity="0.18" />
                    <stop offset="100%" stopColor="#1e3a8a" stopOpacity="0" />
                  </radialGradient>
                  <radialGradient id="grandCoreGlow" cx="50%" cy="50%" r="50%">
                    <stop offset="0%" stopColor="#bae6fd" stopOpacity="0.72" />
                    <stop offset="38%" stopColor="#38bdf8" stopOpacity="0.34" />
                    <stop offset="72%" stopColor="#1d4ed8" stopOpacity="0.15" />
                    <stop offset="100%" stopColor="#0f172a" stopOpacity="0" />
                  </radialGradient>
                  {/* 新星火炬：炽橙红 */}
                  <radialGradient id="torchGradNova" cx="50%" cy="50%" r="55%">
                    <stop offset="0%" stopColor="#fff7ed" />
                    <stop offset="45%" stopColor="#fb7185" />
                    <stop offset="100%" stopColor="#dc2626" />
                  </radialGradient>
                  {/* 明星火炬：金黄 */}
                  <radialGradient id="torchGradBright" cx="50%" cy="50%" r="55%">
                    <stop offset="0%" stopColor="#fefce8" />
                    <stop offset="50%" stopColor="#fbbf24" />
                    <stop offset="100%" stopColor="#d97706" />
                  </radialGradient>
                  {/* 极星火炬：冰蓝 */}
                  <radialGradient id="torchGradPolar" cx="50%" cy="50%" r="55%">
                    <stop offset="0%" stopColor="#f0f9ff" />
                    <stop offset="48%" stopColor="#38bdf8" />
                    <stop offset="100%" stopColor="#0284c7" />
                  </radialGradient>
                </defs>

                <g
                  ref={(el) => {
                    viewportGroupRef.current = el;
                    if (el) applyCameraDom(camRef.current);
                  }}
                >
                  {starChartInnerLayers}
                </g>
              </svg>
            )}

            {/* Instant Glass Hover Tooltip with Full Skill Effect % (zero SVG re-render) */}
            {hoverTip &&
              (() => {
                const sq = hoverTip.sq;
                const isUnlocked = unlockedSet.has(sq.id);
                const canvasW = canvasRef.current?.clientWidth ?? 700;
                const flipLeft = hoverTip.x > canvasW - 280;
                const flipBelow = hoverTip.y < 120;
                const lockItemsText =
                  sq.isLock && sq.items.length > 0
                    ? sq.items.map((it) => `${it.name} ×${it.amount}`).join("、")
                    : "";
                return (
                  <div
                    className="pointer-events-none absolute z-20 max-w-[270px] rounded-xl border px-3 py-2 shadow-xl backdrop-blur-md text-xs"
                    style={{
                      left: flipLeft ? Math.max(10, hoverTip.x - 14) : hoverTip.x + 14,
                      top: flipBelow ? hoverTip.y + 16 : hoverTip.y - 12,
                      transform: `${flipLeft ? "translateX(-100%)" : ""} ${flipBelow ? "" : "translateY(-100%)"}`.trim() || undefined,
                      background: "rgba(10, 18, 42, 0.92)",
                      borderColor: isUnlocked ? "rgba(125, 211, 252, 0.55)" : "rgba(148, 163, 184, 0.45)",
                      color: "#f1f5f9",
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-50 truncate">
                        {sq.name || `节点 #${sq.id}`}
                      </span>
                      <span
                        className="shrink-0 text-[10px] px-1.5 py-0.5 rounded-full font-semibold"
                        style={
                          isUnlocked
                            ? { background: "rgba(34, 197, 94, 0.22)", color: "#86efac" }
                            : { background: "rgba(148, 163, 184, 0.2)", color: "#cbd5e1" }
                        }
                      >
                        {isUnlocked ? "已开放" : "未开放"}
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] leading-snug text-sky-200 font-medium">
                      {sq.detail || (lockItemsText ? `解锁消耗：${lockItemsText}` : "解锁通往后续星轨的航路")}
                    </div>
                    {!sq.isLock && sq.items.length > 0 && (
                      <div className="mt-1 text-[10px] text-slate-300/85 tabular-nums">
                        耗材：
                        {sq.items
                          .slice(0, 3)
                          .map((it) => `${it.name}×${it.itemId === 1 ? formatCompactQp(it.amount) : it.amount}`)
                          .join(" · ")}
                        {sq.items.length > 3 ? " …" : ""}
                      </div>
                    )}
                    <div className="mt-1 pt-1 border-t border-slate-700/60 text-[10px] text-slate-400">
                      左键看完整耗材{!isUnlocked ? " · 右键算路径" : ""}
                    </div>
                  </div>
                );
              })()}

            {/* Bottom Canvas Legend & Interaction Guide Overlay (#C4) */}
            <div className="absolute bottom-2.5 left-3 right-3 flex flex-wrap items-center justify-between gap-2 pointer-events-none text-[11px] text-slate-200/90">
              <div className="flex items-center gap-3 bg-slate-950/70 backdrop-blur-sm px-2.5 py-1 rounded-lg border border-slate-700/60">
                <span className="inline-flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-full bg-sky-400 inline-block" />
                  已点亮
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-full bg-amber-400 inline-block" />
                  模拟路径
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-full bg-slate-600 inline-block" />
                  未开放
                </span>
              </div>
              <div className="bg-slate-950/70 backdrop-blur-sm px-2.5 py-1 rounded-lg border border-slate-700/60">
                <strong>左键</strong>点节点看详情 · <strong>右键</strong>未开放节点算路径耗材 · 滚轮缩放 · 拖拽平移
              </div>
            </div>
          </div>
        </section>

        {/* Right Analytics Sidebar (4 cols — stable, zero hover-jump! #C4) */}
        <div className="xl:col-span-4 space-y-3">
          {/* A. Aggregated Buff Totals */}
          <section className="rounded-2xl chaldea-panel p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-bold" style={{ color: "var(--text-primary)" }}>
                已获得星图属性汇总
              </h4>
              {simulatedPathIds.length > 0 && (
                <label className="inline-flex items-center gap-1 text-[11px] cursor-pointer" style={{ color: "var(--accent-gold)" }}>
                  <input
                    type="checkbox"
                    checked={includePathInBuffs}
                    onChange={(e) => setIncludePathInBuffs(e.target.checked)}
                    className="accent-[var(--accent-gold)]"
                  />
                  含模拟路径
                </label>
              )}
            </div>

            {buffSummary.items.length === 0 ? (
              <div className="text-xs py-2" style={{ color: "var(--text-muted)" }}>
                当前职阶暂无已开放的加成节点（可右键星图节点模拟预览）。
              </div>
            ) : (
              <div
                className={`space-y-1.5 pr-1 ${
                  costRows.length === 0 ? "max-h-[480px] overflow-y-auto" : "max-h-[340px] overflow-y-auto"
                }`}
              >
                {buffSummary.items.map((b) => (
                  <div
                    key={b.key}
                    title={b.sampleDetail}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs"
                    style={{ background: "var(--bg-control)" }}
                  >
                    <span className="truncate font-medium" style={{ color: "var(--text-primary)" }}>
                      {b.label}
                    </span>
                    <span
                      className="font-bold tabular-nums shrink-0"
                      style={{
                        color:
                          b.category === "np" || b.category === "grand"
                            ? "var(--accent-gold)"
                            : b.category === "card" || b.category === "extra"
                            ? "var(--accent-cyan)"
                            : "var(--status-safe)",
                      }}
                    >
                      {b.displayValue ?? (b.totalPct > 0 ? `+${b.totalPct}%` : `×${b.count}`)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* B. Remaining Materials & Shortage Calculator */}
          <section className="rounded-2xl chaldea-panel p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <h4 className="text-xs font-bold" style={{ color: "var(--text-primary)" }}>
                耗材与库存缺口
              </h4>
              <div
                className="inline-flex rounded-lg border p-0.5 text-[11px]"
                style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)" }}
              >
                {(
                  [
                    ["current", "本职阶剩余"],
                    ["all", "全9职阶"],
                    ...(simulatedPathIds.length > 0 ? [["path", `模拟(${simulatedPathIds.length})`]] : []),
                  ] as [typeof costScope, string][]
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setCostScope(k)}
                    className="px-2 py-0.5 rounded-md font-medium cursor-pointer transition-colors"
                    style={
                      costScope === k
                        ? { background: "var(--accent-gold-bg)", color: "var(--accent-gold)" }
                        : { color: "var(--text-secondary)" }
                    }
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            {costRows.length === 0 ? (
              <div className="text-xs py-2 flex items-center gap-1.5" style={{ color: "var(--status-safe)" }}>
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>当前范围星图已全部点满，无需额外耗材！</span>
              </div>
            ) : (
              <div className="space-y-1.5 max-h-[290px] overflow-y-auto pr-1">
                {costRows.map((row) => (
                  <div
                    key={row.itemId}
                    className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-xs border"
                    style={{
                      background: "var(--bg-control)",
                      borderColor: row.shortage > 0 ? "var(--status-danger)" : "var(--border-subtle)",
                    }}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      {row.icon && (
                        <img
                          src={resolveFgoImageUrl(row.icon)}
                          alt={row.name}
                          className="w-5 h-5 object-contain shrink-0"
                        />
                      )}
                      <span className="truncate font-medium" style={{ color: "var(--text-primary)" }}>
                        {row.name}
                      </span>
                    </div>
                    <div className="text-right tabular-nums shrink-0 leading-tight">
                      <div className="font-semibold" style={{ color: "var(--text-primary)" }}>
                        {row.itemId === 1 ? formatCompactQp(row.need) : row.need.toLocaleString()}
                      </div>
                      <div
                        className="text-[10px]"
                        style={{
                          color: row.shortage > 0 ? "var(--status-danger)" : "var(--status-safe)",
                        }}
                      >
                        {row.shortage > 0
                          ? `缺 ${row.itemId === 1 ? formatCompactQp(row.shortage) : row.shortage.toLocaleString()}`
                          : `存 ${row.itemId === 1 ? formatCompactQp(row.have) : row.have.toLocaleString()}`}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Left-Click Node Detail Modal (click backdrop / X / Esc to close) (#C4) */}
      {detailModalSquare && (
        <div
          onClick={() => setDetailModalSquareId(null)}
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-4 anim-backdrop"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl chaldea-panel border p-5 space-y-4 shadow-2xl anim-modal-pop"
            style={{ borderColor: "var(--accent-gold-border)" }}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                {detailModalSquare.icon ? (
                  <img
                    src={resolveClassBoardSquareIcon(detailModalSquare.icon)}
                    alt={detailModalSquare.name}
                    className="w-12 h-12 rounded-xl border object-contain p-1 shrink-0"
                    style={{
                      borderColor: unlockedSet.has(detailModalSquare.id)
                        ? "var(--accent-cyan-border)"
                        : "var(--border-strong)",
                      background: "var(--bg-control)",
                    }}
                  />
                ) : (
                  <div
                    className="w-12 h-12 rounded-xl border flex items-center justify-center shrink-0"
                    style={{
                      borderColor: "var(--accent-gold-border)",
                      background: "var(--accent-gold-bg)",
                      color: "var(--accent-gold)",
                    }}
                  >
                    <Sparkles className="w-6 h-6" />
                  </div>
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h4 className="text-base font-bold truncate" style={{ color: "var(--text-primary)" }}>
                      {detailModalSquare.name || `节点 #${detailModalSquare.id}`}
                    </h4>
                    <span
                      className="text-[11px] px-2 py-0.5 rounded-full font-semibold inline-flex items-center gap-1 shrink-0"
                      style={
                        unlockedSet.has(detailModalSquare.id)
                          ? {
                              background: "var(--status-safe-bg)",
                              color: "var(--status-safe)",
                            }
                          : {
                              background: "var(--bg-subtle)",
                              color: "var(--text-secondary)",
                            }
                      }
                    >
                      {unlockedSet.has(detailModalSquare.id) ? (
                        <>
                          <CheckCircle2 className="w-3 h-3" /> 已开放
                        </>
                      ) : (
                        <>
                          <Lock className="w-3 h-3" /> 未开放
                        </>
                      )}
                    </span>
                  </div>
                  <div className="text-xs mt-1 leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                    {detailModalSquare.detail ||
                      (detailModalSquare.isLock ? "解锁后可开放通往后续星轨的航路" : "—")}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDetailModalSquareId(null)}
                aria-label="关闭节点详情"
                className="p-1.5 rounded-lg hover:bg-[var(--bg-subtle)] cursor-pointer shrink-0"
                style={{ color: "var(--text-muted)" }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {detailModalSquare.items.length > 0 && (
              <div className="pt-3 border-t chaldea-divider space-y-2">
                <div className="text-xs font-semibold" style={{ color: "var(--text-secondary)" }}>
                  该节点解锁所需材料
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {detailModalSquare.items.map((it) => {
                    const have = it.itemId === 1 ? userQp : itemCountMap.get(it.itemId) ?? 0;
                    const enough = have >= it.amount;
                    return (
                      <div
                        key={it.itemId}
                        className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border text-xs tabular-nums"
                        style={{
                          background: "var(--bg-control)",
                          borderColor: enough ? "var(--border-subtle)" : "var(--status-danger)",
                        }}
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          {it.icon && (
                            <img
                              src={resolveFgoImageUrl(it.icon)}
                              alt={it.name}
                              className="w-5 h-5 object-contain shrink-0"
                            />
                          )}
                          <span className="truncate font-medium" style={{ color: "var(--text-primary)" }}>
                            {it.name}
                          </span>
                        </div>
                        <div className="text-right shrink-0 leading-tight">
                          <div className="font-bold" style={{ color: enough ? "var(--text-primary)" : "var(--status-danger)" }}>
                            {it.itemId === 1 ? formatCompactQp(it.amount) : it.amount.toLocaleString()}
                          </div>
                          <div className="text-[10px]" style={{ color: enough ? "var(--status-safe)" : "var(--status-danger)" }}>
                            存 {it.itemId === 1 ? formatCompactQp(have) : have.toLocaleString()}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex items-center justify-between gap-2 pt-2 border-t chaldea-divider">
              {!unlockedSet.has(detailModalSquare.id) ? (
                <button
                  type="button"
                  onClick={() => {
                    setPathTargetSquareId(detailModalSquare.id);
                    setCostScope("path");
                    setDetailModalSquareId(null);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer hover:brightness-110"
                  style={{
                    background: "var(--accent-gold-bg)",
                    border: "1px solid var(--accent-gold-border)",
                    color: "var(--accent-gold)",
                  }}
                >
                  <Route className="w-3.5 h-3.5" />
                  计算到达此节点路径耗材（右键快捷）
                </button>
              ) : (
                <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                  点击空白区域或按 Esc 关闭
                </span>
              )}
              <button
                type="button"
                onClick={() => setDetailModalSquareId(null)}
                className="px-3.5 py-1.5 rounded-lg text-xs font-medium border cursor-pointer hover:bg-[var(--bg-subtle)]"
                style={{
                  background: "var(--bg-control)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Sync hint when account has no classBoardSquares yet */}
      {account && Object.keys(account.classBoardSquares ?? {}).length === 0 && (
        <div
          className="rounded-xl border px-3.5 py-2.5 text-xs flex items-center gap-2"
          style={{
            background: "var(--bg-control)",
            borderColor: "var(--border-subtle)",
            color: "var(--text-secondary)",
          }}
        >
          <RotateCcw className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--accent-gold)" }} />
          <span>
            当前缓存账号未检测到星图进度（如尚未开放星图，或为较早导入的无原始包存档）；重新登录抓包同步一次即可自动载入全部职阶与冠位星图点亮状态。
          </span>
        </div>
      )}
    </div>
  );
};
