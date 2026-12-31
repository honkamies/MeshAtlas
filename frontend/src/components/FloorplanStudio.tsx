import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Box,
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Flame,
  ImagePlus,
  Layers,
  LayoutDashboard,
  LayoutGrid,
  Lock,
  MapPin,
  PenTool,
  Pencil,
  Search,
  Sparkles,
  Square,
  Trash2,
  Unlock,
  Upload,
  X,
} from 'lucide-react';
import { api, lqiColor, protocolStyle, resolveUrl } from '../api';
import { EmbedCardModal, EmbedQuickDeviceCard } from './EmbedCardModal';
import {
  DEFAULT_SCALE_CONFIG,
  FloorplanBuilderModal,
  parseBlueprintFromSvg,
  type BlueprintScaleConfig,
  type BuilderElement,
} from './FloorplanBuilderModal';
import type {
  FloorplanEmbedConfig,
  FloorplanRecord,
  MeshLink,
  ProtocolFilter,
  TrafficPacket,
  ZigbeeDevice,
} from '../types';

type FloorViewMode = 'single' | 'grid' | 'stack3d';
type SidebarFilter = 'all' | 'unplaced' | 'this_floor';

interface ActiveFloorPulse {
  id: string;
  path: string[];
  color: string;
  protocol: string;
  startedAt: number;
  hopDurationMs: number;
}

interface FloorLayout2D {
  kind: '2d';
  fp: FloorplanRecord;
  levelIdx: number; // 0 = lowest floor
  cardX: number;
  cardY: number;
  cardW: number;
  cardH: number;
  headerH: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface FloorLayout3D {
  kind: '3d';
  fp: FloorplanRecord;
  levelIdx: number;
  cx: number;
  cy: number;
  plateW: number;
  plateH: number;
  rotRad: number;
  pitch: number;
  labelX: number;
  labelY: number;
}

type FloorLayout = FloorLayout2D | FloorLayout3D;

interface PortalChipHitbox {
  x: number;
  y: number;
  w: number;
  h: number;
  targetFloorId: string;
  targetIeee: string;
}

interface FloorHeaderHitbox {
  x: number;
  y: number;
  w: number;
  h: number;
  floorId: string;
}

interface FloorplanStudioProps {
  devices: ZigbeeDevice[];
  links: MeshLink[];
  floorplans: FloorplanRecord[];
  onFloorplansChanged: () => void;
  selectedIeee: string | null;
  onSelectDevice: (ieee: string | null) => void;
  latestPacket: TrafficPacket | null;
  embedConfig?: FloorplanEmbedConfig;
  onNotify?: (msg: string) => void;
}

const FLOOR_PRESETS = ['Basement', 'Ground Floor', '2nd Floor', '3rd Floor', 'Attic', 'Garage / Yard'];

function projectToScreen(layout: FloorLayout, u: number, v: number): { x: number; y: number } {
  if (layout.kind === '2d') {
    return {
      x: layout.x + u * layout.w,
      y: layout.y + v * layout.h,
    };
  }
  const lx = (u - 0.5) * layout.plateW;
  const ly = (v - 0.5) * layout.plateH;
  const cosR = Math.cos(layout.rotRad);
  const sinR = Math.sin(layout.rotRad);
  const rx = lx * cosR - ly * sinR;
  const ry = lx * sinR + ly * cosR;
  return {
    x: layout.cx + rx,
    y: layout.cy + ry * layout.pitch,
  };
}

function unprojectFromScreen(
  layout: FloorLayout,
  sx: number,
  sy: number
): { x: number; y: number } | null {
  if (layout.kind === '2d') {
    const nx = (sx - layout.x) / layout.w;
    const ny = (sy - layout.y) / layout.h;
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return null;
    return { x: nx, y: ny };
  }
  const dx = sx - layout.cx;
  const dy = (sy - layout.cy) / Math.max(0.1, layout.pitch);
  const cosR = Math.cos(-layout.rotRad);
  const sinR = Math.sin(-layout.rotRad);
  const lx = dx * cosR - dy * sinR;
  const ly = dx * sinR + dy * cosR;
  const u = lx / layout.plateW + 0.5;
  const v = ly / layout.plateH + 0.5;
  if (u < 0 || u > 1 || v < 0 || v > 1) return null;
  return { x: u, y: v };
}

function crossFloorCurveControl(pa: { x: number; y: number }, pb: { x: number; y: number }) {
  const mx = (pa.x + pb.x) / 2;
  const my = (pa.y + pb.y) / 2;
  const dx = pb.x - pa.x;
  const dy = pb.y - pa.y;
  const dist = Math.hypot(dx, dy);
  const lift = Math.min(72, Math.max(24, dist * 0.16));
  return { cx: mx, cy: my - lift };
}

function evalQuadBezier(
  p0: { x: number; y: number },
  ctrl: { cx: number; cy: number },
  p1: { x: number; y: number },
  t: number
) {
  const mt = 1 - t;
  return {
    x: mt * mt * p0.x + 2 * mt * t * ctrl.cx + t * t * p1.x,
    y: mt * mt * p0.y + 2 * mt * t * ctrl.cy + t * t * p1.y,
  };
}

export const FloorplanStudio: React.FC<FloorplanStudioProps> = ({
  devices,
  links,
  floorplans,
  onFloorplansChanged,
  selectedIeee,
  onSelectDevice,
  latestPacket,
  embedConfig,
  onNotify,
}) => {
  const isEmbedded = Boolean(embedConfig?.enabled);
  const embedInteractive = embedConfig?.interactive !== false;
  const embedShowControls = embedConfig?.controls !== false;

  // Ordered bottom-to-top (lowest floor_order first = L1, highest = LN)
  const orderedFloors = useMemo(
    () =>
      [...floorplans].sort((a, b) =>
        a.floor_order !== b.floor_order
          ? a.floor_order - b.floor_order
          : a.created_at.localeCompare(b.created_at)
      ),
    [floorplans]
  );

  // Stacked top-to-bottom for architectural elevator lists
  const stackedTopDown = useMemo(() => [...orderedFloors].reverse(), [orderedFloors]);

  const [activeId, setActiveId] = useState<string | null>(
    embedConfig?.floorId || orderedFloors[0]?.id || null
  );
  const [viewMode, setViewMode] = useState<FloorViewMode>(embedConfig?.viewMode || 'single');
  const [focused3dFloorId, setFocused3dFloorId] = useState<string | null>(null);
  const [editMode, setEditMode] = useState(!isEmbedded);
  const [showHeatmap, setShowHeatmap] = useState(embedConfig?.heatmap ?? true);
  const [showLinks, setShowLinks] = useState(embedConfig?.links ?? true);
  const [showCrossFloorLinks, setShowCrossFloorLinks] = useState(embedConfig?.crossFloor ?? true);
  const [showLabels, setShowLabels] = useState(embedConfig?.labels ?? true);
  const [animateTraffic, setAnimateTraffic] = useState(embedConfig?.flow ?? true);
  const [bgBrightness, setBgBrightness] = useState(embedConfig?.dim ?? 74);
  const [nodeScale, setNodeScale] = useState(embedConfig?.pins ?? 1.0);
  const [stackSpacing, setStackSpacing] = useState(1.0);
  const [stackAngleDeg, setStackAngleDeg] = useState(-24);
  const [stackTilt, setStackTilt] = useState(0.48);
  const [protocolFilter, setProtocolFilter] = useState<ProtocolFilter>(
    embedConfig?.protocol ?? 'all'
  );
  const [sidebarFilter, setSidebarFilter] = useState<SidebarFilter>('all');
  const [search, setSearch] = useState('');
  const [placingIeee, setPlacingIeee] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadName, setUploadName] = useState('');
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [showEmbedModal, setShowEmbedModal] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [editingFloorId, setEditingFloorId] = useState<string | null>(null);
  const [editingFloorName, setEditingFloorName] = useState('');
  const [builderModal, setBuilderModal] = useState<{
    open: boolean;
    editingFloorId: string | null;
    initialName: string;
    initialElements: BuilderElement[];
    initialShowGrid: boolean;
    initialScale: BlueprintScaleConfig;
  }>({
    open: false,
    editingFloorId: null,
    initialName: 'Ground Floor',
    initialElements: [],
    initialShowGrid: true,
    initialScale: DEFAULT_SCALE_CONFIG,
  });

  // Optimistic local placements across ALL floors: floorId -> ieee -> {x, y}
  const [placementsByFloor, setPlacementsByFloor] = useState<
    Record<string, Record<string, { x: number; y: number }>>
  >({});
  const placementsRef = useRef<Record<string, Record<string, { x: number; y: number }>>>({});
  placementsRef.current = placementsByFloor;

  const fileInputRef = useRef<HTMLInputElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imagesRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const [loadedImageVersion, setLoadedImageVersion] = useState(0);
  const pulsesRef = useRef<ActiveFloorPulse[]>([]);
  const draggingRef = useRef<{
    ieee: string;
    floorId: string;
    moved: boolean;
  } | null>(null);
  const layoutsRef = useRef<FloorLayout[]>([]);
  const portalHitboxesRef = useRef<PortalChipHitbox[]>([]);
  const headerHitboxesRef = useRef<FloorHeaderHitbox[]>([]);

  useEffect(() => {
    if (embedConfig?.floorId && orderedFloors.some((f) => f.id === embedConfig.floorId)) {
      setActiveId((cur) => cur || embedConfig.floorId || orderedFloors[0].id);
    } else if (!activeId && orderedFloors.length > 0) {
      setActiveId(orderedFloors[0].id);
    } else if (activeId && !orderedFloors.some((f) => f.id === activeId)) {
      setActiveId(orderedFloors[0]?.id ?? null);
    }
    if (orderedFloors.length < 2 && viewMode !== 'single') {
      setViewMode('single');
    }
  }, [orderedFloors, activeId, viewMode, embedConfig?.floorId]);

  // Sync placements map from props
  useEffect(() => {
    const next: Record<string, Record<string, { x: number; y: number }>> = {};
    for (const fp of orderedFloors) {
      next[fp.id] = { ...(fp.placements || {}) };
    }
    setPlacementsByFloor(next);
  }, [orderedFloors]);

  // Preload ALL floorplan images into imagesRef for instant switching + multi-floor rendering
  useEffect(() => {
    const activeIds = new Set(orderedFloors.map((f) => f.id));
    for (const key of Array.from(imagesRef.current.keys())) {
      if (!activeIds.has(key)) imagesRef.current.delete(key);
    }
    for (const fp of orderedFloors) {
      const existing = imagesRef.current.get(fp.id);
      const src = resolveUrl(`${fp.image_url}?v=${encodeURIComponent(fp.filename)}`);
      if (existing && existing.dataset.src === src && existing.complete && existing.naturalWidth > 0) {
        continue;
      }
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.dataset.src = src;
      img.onload = () => {
        imagesRef.current.set(fp.id, img);
        setLoadedImageVersion((v) => v + 1);
      };
      img.src = src;
    }
  }, [orderedFloors]);

  const activeFp = useMemo(
    () => orderedFloors.find((f) => f.id === activeId) || null,
    [orderedFloors, activeId]
  );

  const floorIndexById = useMemo(() => {
    const m = new Map<string, number>();
    orderedFloors.forEach((fp, i) => m.set(fp.id, i));
    return m;
  }, [orderedFloors]);

  const deviceMap = useMemo(() => {
    const m = new Map<string, ZigbeeDevice>();
    devices.forEach((d) => m.set(d.ieee, d));
    return m;
  }, [devices]);

  // Global device -> floor assignment map
  const deviceFloorMap = useMemo(() => {
    const m = new Map<
      string,
      { floorId: string; floorName: string; levelIdx: number; x: number; y: number }
    >();
    orderedFloors.forEach((fp, idx) => {
      const pl = placementsByFloor[fp.id] || {};
      for (const [ieee, pos] of Object.entries(pl)) {
        m.set(ieee, {
          floorId: fp.id,
          floorName: fp.name,
          levelIdx: idx,
          x: pos.x,
          y: pos.y,
        });
      }
    });
    return m;
  }, [orderedFloors, placementsByFloor]);

  const activePlacements = useMemo(
    () => (activeFp ? placementsByFloor[activeFp.id] || {} : {}),
    [activeFp, placementsByFloor]
  );

  // Keyboard shortcuts: [ and ] to switch floors in Single Floor view
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (orderedFloors.length < 2) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === ']' || e.key === 'PageUp') {
        const idx = orderedFloors.findIndex((f) => f.id === activeId);
        if (idx >= 0 && idx < orderedFloors.length - 1) {
          setActiveId(orderedFloors[idx + 1].id);
        }
      } else if (e.key === '[' || e.key === 'PageDown') {
        const idx = orderedFloors.findIndex((f) => f.id === activeId);
        if (idx > 0) {
          setActiveId(orderedFloors[idx - 1].id);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [orderedFloors, activeId]);

  // Spawn animated packet across floorplan(s) whenever live mesh traffic occurs
  useEffect(() => {
    if (!latestPacket || !animateTraffic || latestPacket.path.length < 2) return;
    const proto = latestPacket.protocol || 'zigbee';
    const color =
      latestPacket.direction === 'downlink'
        ? '#c084fc'
        : latestPacket.direction === 'event'
          ? '#fbbf24'
          : latestPacket.direction === 'failure'
            ? '#fb7185'
            : proto === 'thread'
              ? '#2dd4bf'
              : proto === 'matter_wifi'
                ? '#e879f9'
                : '#22d3ee';
    pulsesRef.current.push({
      id: latestPacket.id,
      path: latestPacket.path,
      color,
      protocol: proto,
      startedAt: performance.now(),
      hopDurationMs: 620,
    });
    if (pulsesRef.current.length > 40) {
      pulsesRef.current.splice(0, pulsesRef.current.length - 40);
    }
  }, [latestPacket, animateTraffic]);

  // Compute layouts for the active view mode
  const computeLayouts = (cw: number, ch: number): FloorLayout[] => {
    if (orderedFloors.length === 0) return [];
    const topSafe = isEmbedded ? 10 : 68;
    const bottomSafe = isEmbedded ? 10 : 32;
    const sidePad = isEmbedded ? 10 : 24;

    if (viewMode === 'single') {
      const fp = activeFp || orderedFloors[0];
      const img = imagesRef.current.get(fp.id);
      const iw = img?.naturalWidth || fp.width || 1200;
      const ih = img?.naturalHeight || fp.height || 800;
      const availW = Math.max(120, cw - sidePad * 2);
      const availH = Math.max(120, ch - topSafe - bottomSafe);
      const scale = Math.min(availW / iw, availH / ih);
      const rw = iw * scale;
      const rh = ih * scale;
      const x = (cw - rw) / 2;
      const y = topSafe + (availH - rh) / 2;
      return [
        {
          kind: '2d',
          fp,
          levelIdx: floorIndexById.get(fp.id) ?? 0,
          cardX: x,
          cardY: y,
          cardW: rw,
          cardH: rh,
          headerH: 0,
          x,
          y,
          w: rw,
          h: rh,
        },
      ];
    }

    if (viewMode === 'grid') {
      const n = orderedFloors.length;
      const cols = n === 2 ? 2 : n === 3 ? (cw >= 1020 ? 3 : 2) : Math.ceil(Math.sqrt(n));
      const rows = Math.ceil(n / cols);
      const gap = 18;
      const headerH = 30;
      const availW = Math.max(200, cw - sidePad * 2 - gap * (cols - 1));
      const availH = Math.max(180, ch - topSafe - bottomSafe - gap * (rows - 1));
      const cellW = availW / cols;
      const cellH = availH / rows;

      // Arrange floors in grid so lowest floor starts at left/first, moving up
      return orderedFloors.map((fp, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const cardX = sidePad + col * (cellW + gap);
        const cardY = topSafe + row * (cellH + gap);
        const innerPad = 10;
        const img = imagesRef.current.get(fp.id);
        const iw = img?.naturalWidth || fp.width || 1200;
        const ih = img?.naturalHeight || fp.height || 800;
        const boxW = Math.max(60, cellW - innerPad * 2);
        const boxH = Math.max(60, cellH - headerH - innerPad * 2);
        const scale = Math.min(boxW / iw, boxH / ih);
        const rw = iw * scale;
        const rh = ih * scale;
        return {
          kind: '2d',
          fp,
          levelIdx: idx,
          cardX,
          cardY,
          cardW: cellW,
          cardH: cellH,
          headerH,
          x: cardX + (cellW - rw) / 2,
          y: cardY + headerH + (cellH - headerH - rh) / 2,
          w: rw,
          h: rh,
        };
      });
    }

    // 3D Isometric Architectural Stack (bottom-to-top: idx 0 at bottom, idx n-1 at top)
    const n = orderedFloors.length;
    const rotRad = (stackAngleDeg * Math.PI) / 180;
    const pitch = stackTilt;
    const absCos = Math.abs(Math.cos(rotRad));
    const absSin = Math.abs(Math.sin(rotRad));
    const leftLabelGutter = 156;
    const rightGutter = 44;
    const availW = Math.max(240, cw - leftLabelGutter - rightGutter);
    const availH = Math.max(200, ch - topSafe - bottomSafe - 16);

    // Use average aspect ratio so stacked floors align cleanly as a building
    const avgAspect =
      orderedFloors.reduce((acc, fp) => {
        const img = imagesRef.current.get(fp.id);
        const iw = img?.naturalWidth || fp.width || 1200;
        const ih = img?.naturalHeight || fp.height || 800;
        return acc + iw / Math.max(1, ih);
      }, 0) / n;

    const unitRotW = avgAspect * absCos + 1 * absSin;
    const unitRotH = (avgAspect * absSin + 1 * absCos) * pitch;

    // Target vertical spacing between floors
    const maxStep = n > 1 ? Math.min(185, (availH * 0.62) / (n - 1)) : 0;
    const stepY = n > 1 ? maxStep * (0.45 + 0.55 * stackSpacing) : 0;
    const totalStackSpread = (n - 1) * stepY;
    const maxPlateHByHeight = Math.max(80, (availH - totalStackSpread) / Math.max(0.25, unitRotH));
    const maxPlateHByWidth = Math.max(80, availW / Math.max(0.25, unitRotW));
    const basePlateH = Math.min(maxPlateHByHeight, maxPlateHByWidth, 560);
    const basePlateW = basePlateH * avgAspect;

    const cx = leftLabelGutter + availW / 2;
    const stackCenterY = topSafe + availH / 2 + 8;

    return orderedFloors.map((fp, idx) => {
      const img = imagesRef.current.get(fp.id);
      const iw = img?.naturalWidth || fp.width || 1200;
      const ih = img?.naturalHeight || fp.height || 800;
      const ar = iw / Math.max(1, ih);
      // Fit individual floorplate inside basePlateW x basePlateH preserving aspect
      const fit = Math.min(basePlateW / ar, basePlateH);
      const plateW = fit * ar;
      const plateH = fit;
      const cy = stackCenterY + ((n - 1) / 2 - idx) * stepY;
      return {
        kind: '3d',
        fp,
        levelIdx: idx,
        cx,
        cy,
        plateW,
        plateH,
        rotRad,
        pitch,
        labelX: 20,
        labelY: cy,
      };
    });
  };

  // Main 60fps multi-floor canvas renderer
  useEffect(() => {
    let raf = 0;

    const render = (now: number) => {
      const canvas = canvasRef.current;
      const stage = stageRef.current;
      if (!canvas || !stage) {
        raf = requestAnimationFrame(render);
        return;
      }

      const dpr = window.devicePixelRatio || 1;
      const cw = stage.clientWidth;
      const ch = stage.clientHeight;
      if (canvas.width !== Math.floor(cw * dpr) || canvas.height !== Math.floor(ch * dpr)) {
        canvas.width = Math.floor(cw * dpr);
        canvas.height = Math.floor(ch * dpr);
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        raf = requestAnimationFrame(render);
        return;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, cw, ch);

      const layouts = computeLayouts(cw, ch);
      layoutsRef.current = layouts;
      portalHitboxesRef.current = [];
      headerHitboxesRef.current = [];

      if (layouts.length === 0) {
        ctx.restore();
        raf = requestAnimationFrame(render);
        return;
      }

      const matchesProtocol = (d: ZigbeeDevice) =>
        protocolFilter === 'all' || (d.protocol || 'zigbee') === protocolFilter;

      // Build unified screen-space lookup for all visible placed devices
      const visiblePos = new Map<
        string,
        {
          x: number;
          y: number;
          floorId: string;
          levelIdx: number;
          floorName: string;
          device: ZigbeeDevice;
        }
      >();

      for (const layout of layouts) {
        const pl = placementsRef.current[layout.fp.id] || {};
        for (const [ieee, norm] of Object.entries(pl)) {
          const d = deviceMap.get(ieee);
          if (!d || !matchesProtocol(d)) continue;
          const pt = projectToScreen(layout, norm.x, norm.y);
          visiblePos.set(ieee, {
            x: pt.x,
            y: pt.y,
            floorId: layout.fp.id,
            levelIdx: layout.levelIdx,
            floorName: layout.fp.name,
            device: d,
          });
        }
      }

      // Highlighted selected device route edge set
      const selDev = selectedIeee ? deviceMap.get(selectedIeee) : null;
      const routeEdgeSet = new Set<string>();
      if (selDev && selDev.route_path.length >= 2) {
        for (let i = 0; i < selDev.route_path.length - 1; i++) {
          const a = selDev.route_path[i];
          const b = selDev.route_path[i + 1];
          routeEdgeSet.add(a < b ? `${a}--${b}` : `${b}--${a}`);
        }
      }

      const wave = (Math.sin(now / 360) + 1) / 2;

      // Helper to draw a single device pin at screen coordinates
      const drawDevicePin = (
        d: ZigbeeDevice,
        pos: { x: number; y: number },
        scaleFactor: number,
        dimmed = false
      ) => {
        const proto = d.protocol || 'zigbee';
        const isThread = proto === 'thread';
        const isMatterWifi = proto === 'matter_wifi';
        const isCoord = d.device_type === 'Coordinator';
        const isBorderRouter = d.device_type === 'BorderRouter';
        const isMatterHub = d.device_type === 'MatterHub';
        const isHub = isCoord || isBorderRouter || isMatterHub;
        const isRouter = d.device_type === 'Router';
        const isOffline = !d.available || d.is_missing;
        const isSelected = d.ieee === selectedIeee;
        const r = (isHub ? 15 : isRouter ? 11 : 9) * nodeScale * scaleFactor;

        ctx.save();
        if (dimmed) ctx.globalAlpha = 0.3;

        if (isOffline) {
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, r + 4.5 + wave * 4.5, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(244, 63, 94, ${0.4 + wave * 0.45})`;
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        if (isSelected) {
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, r + 5.5, 0, Math.PI * 2);
          ctx.strokeStyle = '#67e8f9';
          ctx.lineWidth = 2.4;
          ctx.shadowColor = isThread ? '#2dd4bf' : isMatterWifi ? '#e879f9' : '#22d3ee';
          ctx.shadowBlur = 14;
          ctx.stroke();
          ctx.shadowBlur = 0;
        }

        const stroke = isOffline
          ? '#f43f5e'
          : isThread
            ? '#2dd4bf'
            : isMatterWifi
              ? '#e879f9'
              : isCoord
                ? '#22d3ee'
                : isRouter
                  ? lqiColor(d.lqi)
                  : '#a78bfa';

        ctx.fillStyle = isOffline
          ? '#4c0519'
          : isThread
            ? '#062f2b'
            : isMatterWifi
              ? '#310b3a'
              : '#091122';
        ctx.strokeStyle = stroke;
        ctx.lineWidth = isHub ? 2.8 : 2.1;
        ctx.shadowColor = stroke;
        ctx.shadowBlur = 9;

        ctx.beginPath();
        if (isCoord) {
          for (let i = 0; i < 6; i++) {
            const ang = (Math.PI / 3) * i - Math.PI / 6;
            const vx = pos.x + Math.cos(ang) * r;
            const vy = pos.y + Math.sin(ang) * r;
            if (i === 0) ctx.moveTo(vx, vy);
            else ctx.lineTo(vx, vy);
          }
          ctx.closePath();
        } else if (isBorderRouter) {
          for (let i = 0; i < 8; i++) {
            const ang = (Math.PI / 4) * i - Math.PI / 8;
            const vx = pos.x + Math.cos(ang) * r;
            const vy = pos.y + Math.sin(ang) * r;
            if (i === 0) ctx.moveTo(vx, vy);
            else ctx.lineTo(vx, vy);
          }
          ctx.closePath();
        } else if (isMatterHub || isMatterWifi) {
          ctx.moveTo(pos.x, pos.y - r * 1.15);
          ctx.lineTo(pos.x + r * 1.15, pos.y);
          ctx.lineTo(pos.x, pos.y + r * 1.15);
          ctx.lineTo(pos.x - r * 1.15, pos.y);
          ctx.closePath();
        } else if (isRouter) {
          ctx.roundRect(pos.x - r, pos.y - r, r * 2, r * 2, 4);
        } else {
          ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
        }
        ctx.fill();
        ctx.stroke();
        ctx.shadowBlur = 0;

        ctx.fillStyle = '#f8fafc';
        ctx.font = `700 ${Math.max(7, Math.round(8.5 * nodeScale * scaleFactor))}px JetBrains Mono, monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const glyph = isCoord
          ? 'Z'
          : isBorderRouter
            ? 'TB'
            : isMatterHub
              ? 'M'
              : isThread
                ? isRouter
                  ? 'TR'
                  : 'TE'
                : isMatterWifi
                  ? 'MW'
                  : isRouter
                    ? 'R'
                    : 'E';
        ctx.fillText(glyph, pos.x, pos.y + 0.5);

        if ((showLabels && !dimmed) || isSelected) {
          const maxLen = viewMode === 'single' ? 20 : 14;
          const label = d.name.length > maxLen ? d.name.slice(0, maxLen - 1) + '…' : d.name;
          ctx.font = `600 ${viewMode === 'single' ? 10.5 : 9.5}px Inter, sans-serif`;
          const tw = ctx.measureText(label).width;
          const ly = pos.y + r + 10;
          ctx.fillStyle = 'rgba(6, 10, 20, 0.86)';
          ctx.beginPath();
          ctx.roundRect(pos.x - tw / 2 - 4.5, ly - 6.5, tw + 9, 14, 4);
          ctx.fill();
          ctx.fillStyle = isOffline ? '#fda4af' : '#f1f5f9';
          ctx.fillText(label, pos.x, ly + 0.5);
        }
        ctx.restore();
      };

      // Helper to draw RF heatmap inside a floorplate
      const drawFloorHeatmap = (layout: FloorLayout, dimmed = false) => {
        if (!showHeatmap) return;
        const pl = placementsRef.current[layout.fp.id] || {};
        ctx.save();
        if (layout.kind === '2d') {
          ctx.beginPath();
          ctx.roundRect(layout.x, layout.y, layout.w, layout.h, 10);
          ctx.clip();
        } else {
          ctx.translate(layout.cx, layout.cy);
          ctx.scale(1, layout.pitch);
          ctx.rotate(layout.rotRad);
          ctx.beginPath();
          ctx.roundRect(-layout.plateW / 2, -layout.plateH / 2, layout.plateW, layout.plateH, 12);
          ctx.clip();
        }
        ctx.globalCompositeOperation = 'screen';
        if (dimmed) ctx.globalAlpha = 0.28;

        const baseW = layout.kind === '2d' ? layout.w : layout.plateW;
        const baseH = layout.kind === '2d' ? layout.h : layout.plateH;
        const minDim = Math.min(baseW, baseH);

        for (const [ieee, norm] of Object.entries(pl)) {
          const d = deviceMap.get(ieee);
          if (!d || !d.available || !matchesProtocol(d)) continue;
          const px =
            layout.kind === '2d' ? layout.x + norm.x * layout.w : (norm.x - 0.5) * layout.plateW;
          const py =
            layout.kind === '2d' ? layout.y + norm.y * layout.h : (norm.y - 0.5) * layout.plateH;
          const isHubOrRouter =
            d.device_type === 'Coordinator' ||
            d.device_type === 'BorderRouter' ||
            d.device_type === 'MatterHub' ||
            d.device_type === 'Router';
          const lqi = isHubOrRouter && d.device_type !== 'Router' ? 255 : d.lqi || 135;
          const radius =
            (isHubOrRouter ? 0.16 : 0.085) * minDim * (0.65 + (Math.min(255, lqi) / 255) * 0.55);
          const grad = ctx.createRadialGradient(px, py, 3, px, py, radius);
          if (d.protocol === 'thread') {
            grad.addColorStop(0, 'rgba(45, 212, 191, 0.34)');
            grad.addColorStop(0.55, 'rgba(45, 212, 191, 0.12)');
            grad.addColorStop(1, 'rgba(45, 212, 191, 0)');
          } else if (d.protocol === 'matter_wifi') {
            grad.addColorStop(0, 'rgba(232, 121, 249, 0.32)');
            grad.addColorStop(0.55, 'rgba(232, 121, 249, 0.11)');
            grad.addColorStop(1, 'rgba(232, 121, 249, 0)');
          } else if (d.device_type === 'Coordinator') {
            grad.addColorStop(0, 'rgba(34, 211, 238, 0.36)');
            grad.addColorStop(0.55, 'rgba(34, 211, 238, 0.14)');
            grad.addColorStop(1, 'rgba(34, 211, 238, 0)');
          } else if (lqi >= 150) {
            grad.addColorStop(0, 'rgba(16, 185, 129, 0.30)');
            grad.addColorStop(0.6, 'rgba(16, 185, 129, 0.10)');
            grad.addColorStop(1, 'rgba(16, 185, 129, 0)');
          } else if (lqi >= 80) {
            grad.addColorStop(0, 'rgba(245, 158, 11, 0.28)');
            grad.addColorStop(0.6, 'rgba(245, 158, 11, 0.09)');
            grad.addColorStop(1, 'rgba(245, 158, 11, 0)');
          } else {
            grad.addColorStop(0, 'rgba(244, 63, 94, 0.32)');
            grad.addColorStop(0.6, 'rgba(244, 63, 94, 0.10)');
            grad.addColorStop(1, 'rgba(244, 63, 94, 0)');
          }
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(px, py, radius, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      };

      // ============================================================
      // PASS 1: Render Floorplates (Images + Frames + Heatmaps)
      // ============================================================
      if (viewMode === 'stack3d' && layouts.length > 1) {
        // Draw architectural vertical elevation axis on the left
        const first3d = layouts[0] as FloorLayout3D;
        const last3d = layouts[layouts.length - 1] as FloorLayout3D;
        ctx.save();
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(18, last3d.labelY);
        ctx.lineTo(18, first3d.labelY);
        ctx.stroke();
        ctx.restore();
      }

      for (const layout of layouts) {
        const img = imagesRef.current.get(layout.fp.id);
        const isActive = layout.fp.id === activeId;
        const is3dDimmed =
          viewMode === 'stack3d' && focused3dFloorId !== null && focused3dFloorId !== layout.fp.id;

        if (layout.kind === '2d') {
          // Grid card chrome when in multi-floor grid mode
          if (viewMode === 'grid') {
            ctx.save();
            ctx.fillStyle = isActive ? 'rgba(12, 22, 42, 0.88)' : 'rgba(9, 15, 30, 0.82)';
            ctx.strokeStyle = isActive
              ? 'rgba(34, 211, 238, 0.55)'
              : 'rgba(51, 65, 85, 0.75)';
            ctx.lineWidth = isActive ? 1.8 : 1.1;
            ctx.beginPath();
            ctx.roundRect(layout.cardX, layout.cardY, layout.cardW, layout.cardH, 12);
            ctx.fill();
            ctx.stroke();

            // Header bar
            ctx.fillStyle = isActive ? 'rgba(34, 211, 238, 0.12)' : 'rgba(15, 23, 42, 0.85)';
            ctx.beginPath();
            ctx.roundRect(layout.cardX, layout.cardY, layout.cardW, layout.headerH, [12, 12, 0, 0]);
            ctx.fill();

            const floorDevices = Object.keys(placementsRef.current[layout.fp.id] || {});
            const offlineOnFloor = floorDevices.filter((id) => {
              const dev = deviceMap.get(id);
              return dev && !dev.available;
            }).length;

            // Level pill
            const lvlText = `L${layout.levelIdx + 1}`;
            ctx.fillStyle = isActive ? 'rgba(34, 211, 238, 0.25)' : 'rgba(51, 65, 85, 0.7)';
            ctx.beginPath();
            ctx.roundRect(layout.cardX + 8, layout.cardY + 6, 26, 18, 5);
            ctx.fill();
            ctx.fillStyle = isActive ? '#67e8f9' : '#cbd5e1';
            ctx.font = '700 10px JetBrains Mono, monospace';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(lvlText, layout.cardX + 21, layout.cardY + 15.5);

            // Floor name
            ctx.fillStyle = '#f1f5f9';
            ctx.font = '600 11.5px Inter, sans-serif';
            ctx.textAlign = 'left';
            ctx.fillText(layout.fp.name, layout.cardX + 41, layout.cardY + 15.5);

            // Right stats + "Focus ↗"
            const statTxt =
              offlineOnFloor > 0
                ? `${floorDevices.length} dev · ${offlineOnFloor} off`
                : `${floorDevices.length} dev`;
            ctx.fillStyle = offlineOnFloor > 0 ? '#fda4af' : '#94a3b8';
            ctx.font = '500 10px Inter, sans-serif';
            ctx.textAlign = 'right';
            ctx.fillText(statTxt, layout.cardX + layout.cardW - 10, layout.cardY + 15.5);
            ctx.restore();

            headerHitboxesRef.current.push({
              x: layout.cardX,
              y: layout.cardY,
              w: layout.cardW,
              h: layout.headerH,
              floorId: layout.fp.id,
            });
          }

          if (img && img.complete && img.naturalWidth > 0) {
            ctx.save();
            ctx.beginPath();
            ctx.roundRect(layout.x, layout.y, layout.w, layout.h, 10);
            ctx.clip();
            ctx.filter = `brightness(${bgBrightness}%) contrast(106%)`;
            ctx.drawImage(img, layout.x, layout.y, layout.w, layout.h);
            ctx.restore();

            ctx.strokeStyle =
              viewMode === 'single'
                ? 'rgba(56, 189, 248, 0.28)'
                : isActive
                  ? 'rgba(34, 211, 238, 0.35)'
                  : 'rgba(100, 116, 139, 0.25)';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.roundRect(layout.x, layout.y, layout.w, layout.h, 10);
            ctx.stroke();
          }

          drawFloorHeatmap(layout, false);
        } else {
          // 3D Stacked Isometric Plate
          ctx.save();
          if (is3dDimmed) ctx.globalAlpha = 0.26;

          // Extruded 3D slab thickness (bottom shadow + architectural glass rim)
          ctx.save();
          ctx.translate(layout.cx, layout.cy + 8);
          ctx.scale(1, layout.pitch);
          ctx.rotate(layout.rotRad);
          ctx.fillStyle = 'rgba(2, 6, 23, 0.72)';
          ctx.strokeStyle = isActive
            ? 'rgba(34, 211, 238, 0.5)'
            : 'rgba(56, 189, 248, 0.22)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.roundRect(
            -layout.plateW / 2,
            -layout.plateH / 2,
            layout.plateW,
            layout.plateH,
            12
          );
          ctx.fill();
          ctx.stroke();
          ctx.restore();

          // Top plate image (slightly translucent so you can glimpse lower levels through upper glass)
          ctx.save();
          ctx.translate(layout.cx, layout.cy);
          ctx.scale(1, layout.pitch);
          ctx.rotate(layout.rotRad);
          ctx.beginPath();
          ctx.roundRect(
            -layout.plateW / 2,
            -layout.plateH / 2,
            layout.plateW,
            layout.plateH,
            12
          );
          ctx.clip();
          ctx.fillStyle = 'rgba(8, 14, 28, 0.86)';
          ctx.fillRect(-layout.plateW / 2, -layout.plateH / 2, layout.plateW, layout.plateH);
          if (img && img.complete && img.naturalWidth > 0) {
            ctx.globalAlpha = is3dDimmed ? 0.22 : 0.9;
            ctx.filter = `brightness(${bgBrightness}%) contrast(106%)`;
            ctx.drawImage(
              img,
              -layout.plateW / 2,
              -layout.plateH / 2,
              layout.plateW,
              layout.plateH
            );
          }
          ctx.restore();

          // Crisp glowing top plate border
          ctx.save();
          ctx.translate(layout.cx, layout.cy);
          ctx.scale(1, layout.pitch);
          ctx.rotate(layout.rotRad);
          ctx.strokeStyle =
            focused3dFloorId === layout.fp.id
              ? '#22d3ee'
              : isActive
                ? 'rgba(56, 189, 248, 0.7)'
                : 'rgba(100, 116, 139, 0.45)';
          ctx.lineWidth = focused3dFloorId === layout.fp.id ? 3 : 2;
          ctx.beginPath();
          ctx.roundRect(
            -layout.plateW / 2,
            -layout.plateH / 2,
            layout.plateW,
            layout.plateH,
            12
          );
          ctx.stroke();
          ctx.restore();

          ctx.restore();

          drawFloorHeatmap(layout, is3dDimmed);

          // Left Elevation Tag Pill (clickable to solo/focus floor in 3D)
          const floorDevs = Object.keys(placementsRef.current[layout.fp.id] || {});
          const pillW = 128;
          const pillH = 34;
          const px = layout.labelX + 8;
          const py = layout.labelY - pillH / 2;

          ctx.save();
          // Connector tick to axis
          ctx.strokeStyle =
            focused3dFloorId === layout.fp.id ? '#22d3ee' : 'rgba(56, 189, 248, 0.45)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(18, layout.labelY);
          ctx.lineTo(px, layout.labelY);
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(18, layout.labelY, 3.5, 0, Math.PI * 2);
          ctx.fillStyle = focused3dFloorId === layout.fp.id ? '#22d3ee' : '#38bdf8';
          ctx.fill();

          ctx.fillStyle =
            focused3dFloorId === layout.fp.id
              ? 'rgba(8, 51, 68, 0.94)'
              : 'rgba(10, 17, 34, 0.88)';
          ctx.strokeStyle =
            focused3dFloorId === layout.fp.id
              ? 'rgba(34, 211, 238, 0.85)'
              : 'rgba(71, 85, 105, 0.7)';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.roundRect(px, py, pillW, pillH, 9);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = '#38bdf8';
          ctx.font = '700 10px JetBrains Mono, monospace';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(`L${layout.levelIdx + 1}`, px + 9, py + 12);

          ctx.fillStyle = '#f1f5f9';
          ctx.font = '600 11px Inter, sans-serif';
          const shortFloor =
            layout.fp.name.length > 12 ? layout.fp.name.slice(0, 11) + '…' : layout.fp.name;
          ctx.fillText(shortFloor, px + 30, py + 12);

          ctx.fillStyle = '#94a3b8';
          ctx.font = '500 9.5px Inter, sans-serif';
          ctx.fillText(`${floorDevs.length} devices`, px + 9, py + 25);
          ctx.restore();

          headerHitboxesRef.current.push({
            x: px,
            y: py,
            w: pillW,
            h: pillH,
            floorId: layout.fp.id,
          });
        }
      }

      // ============================================================
      // PASS 2: Same-Floor Links & Cross-Floor Mesh Beams / Arcs
      // ============================================================
      if (showLinks) {
        // 2a. Same-floor links first
        for (const lk of links) {
          const pa = visiblePos.get(lk.source);
          const pb = visiblePos.get(lk.target);
          if (!pa || !pb || pa.floorId !== pb.floorId) continue;

          const isRoute = routeEdgeSet.has(lk.id);
          const isDim =
            viewMode === 'stack3d' && focused3dFloorId !== null && focused3dFloorId !== pa.floorId;
          ctx.save();
          if (isDim && !isRoute) ctx.globalAlpha = 0.16;
          ctx.beginPath();
          ctx.moveTo(pa.x, pa.y);
          ctx.lineTo(pb.x, pb.y);
          if (isRoute) {
            ctx.strokeStyle = '#22d3ee';
            ctx.lineWidth = 3.2;
            ctx.shadowColor = '#22d3ee';
            ctx.shadowBlur = 12;
          } else if (lk.is_broken) {
            ctx.strokeStyle = 'rgba(244, 63, 94, 0.5)';
            ctx.lineWidth = 1.5;
            ctx.setLineDash([5, 5]);
          } else {
            ctx.strokeStyle = lqiColor(lk.lqi);
            ctx.globalAlpha = (isDim ? 0.2 : 1) * (lk.is_active_route ? 0.68 : 0.26);
            ctx.lineWidth = lk.is_active_route ? 2.1 : 1.15;
          }
          ctx.stroke();
          ctx.restore();
        }

        // 2b. Cross-floor links (between different floors in Grid & 3D Stack modes!)
        if (viewMode !== 'single' && showCrossFloorLinks) {
          for (const lk of links) {
            const pa = visiblePos.get(lk.source);
            const pb = visiblePos.get(lk.target);
            if (!pa || !pb || pa.floorId === pb.floorId) continue;

            const isRoute = routeEdgeSet.has(lk.id);
            // In multi-floor view, render active routes & selected route prominently; keep sibling clutter subtle
            if (!lk.is_active_route && !isRoute && links.length > 40) continue;

            ctx.save();
            const baseColor = isRoute
              ? '#22d3ee'
              : lk.is_broken
                ? '#f43f5e'
                : lk.protocol === 'thread'
                  ? '#2dd4bf'
                  : lk.protocol === 'matter_wifi'
                    ? '#e879f9'
                    : lqiColor(lk.lqi);

            if (viewMode === 'stack3d') {
              // Vertical glowing beam piercing through floors!
              const beamGrad = ctx.createLinearGradient(pa.x, pa.y, pb.x, pb.y);
              beamGrad.addColorStop(0, baseColor);
              beamGrad.addColorStop(0.5, '#f8fafc');
              beamGrad.addColorStop(1, baseColor);

              ctx.strokeStyle = isRoute ? beamGrad : baseColor;
              ctx.globalAlpha = isRoute ? 0.95 : lk.is_active_route ? 0.62 : 0.22;
              ctx.lineWidth = isRoute ? 3.2 : lk.is_active_route ? 2.0 : 1.1;
              if (!isRoute) ctx.setLineDash([6, 4]);
              if (isRoute || lk.is_active_route) {
                ctx.shadowColor = baseColor;
                ctx.shadowBlur = isRoute ? 14 : 7;
              }
              ctx.beginPath();
              ctx.moveTo(pa.x, pa.y);
              ctx.lineTo(pb.x, pb.y);
              ctx.stroke();

              // Anchor rings on floorplates
              if (isRoute || lk.is_active_route) {
                ctx.setLineDash([]);
                for (const pt of [pa, pb]) {
                  ctx.beginPath();
                  ctx.ellipse(pt.x, pt.y, 11, 11 * stackTilt, 0, 0, Math.PI * 2);
                  ctx.strokeStyle = baseColor;
                  ctx.globalAlpha = isRoute ? 0.75 : 0.4;
                  ctx.lineWidth = 1.4;
                  ctx.stroke();
                }
              }
            } else {
              // Grid mode: sleek arched Bezier bridge across floor cards
              const ctrl = crossFloorCurveControl(pa, pb);
              ctx.strokeStyle = baseColor;
              ctx.globalAlpha = isRoute ? 0.95 : lk.is_active_route ? 0.6 : 0.22;
              ctx.lineWidth = isRoute ? 3.0 : lk.is_active_route ? 1.9 : 1.1;
              ctx.setLineDash(isRoute ? [9, 4] : [6, 5]);
              if (isRoute) {
                ctx.shadowColor = '#22d3ee';
                ctx.shadowBlur = 12;
              }
              ctx.beginPath();
              ctx.moveTo(pa.x, pa.y);
              ctx.quadraticCurveTo(ctrl.cx, ctrl.cy, pb.x, pb.y);
              ctx.stroke();

              if (isRoute) {
                const mid = evalQuadBezier(pa, ctrl, pb, 0.5);
                const badgeTxt = `L${pa.levelIdx + 1}↔L${pb.levelIdx + 1}`;
                ctx.setLineDash([]);
                ctx.shadowBlur = 0;
                ctx.font = '700 9.5px JetBrains Mono, monospace';
                const tw = ctx.measureText(badgeTxt).width;
                ctx.fillStyle = 'rgba(8, 22, 42, 0.94)';
                ctx.strokeStyle = 'rgba(34, 211, 238, 0.75)';
                ctx.lineWidth = 1.2;
                ctx.beginPath();
                ctx.roundRect(mid.x - tw / 2 - 5, mid.y - 8, tw + 10, 16, 6);
                ctx.fill();
                ctx.stroke();
                ctx.fillStyle = '#67e8f9';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(badgeTxt, mid.x, mid.y + 0.5);
              }
            }
            ctx.restore();
          }
        }
      }

      // ============================================================
      // PASS 3: Live Glowing Message Pulses (Same-Floor & Cross-Floor!)
      // ============================================================
      const alive: ActiveFloorPulse[] = [];
      for (const pulse of pulsesRef.current) {
        if (protocolFilter !== 'all' && pulse.protocol !== protocolFilter) continue;

        if (viewMode === 'single' && activeFp) {
          // Check hops placed on THIS floor AND detect cross-floor entry/exit
          const onFloorIndices: number[] = [];
          pulse.path.forEach((ieee, idx) => {
            if (visiblePos.has(ieee)) onFloorIndices.push(idx);
          });
          if (onFloorIndices.length === 0) continue;

          const totalHops = Math.max(1, pulse.path.length - 1);
          const totalDur = totalHops * pulse.hopDurationMs;
          const elapsed = now - pulse.startedAt;
          if (elapsed > totalDur + 450) continue;
          alive.push(pulse);

          // Draw any hop where both endpoints are on this floor
          for (let h = 0; h < pulse.path.length - 1; h++) {
            const pa = visiblePos.get(pulse.path[h]);
            const pb = visiblePos.get(pulse.path[h + 1]);
            const hopStart = h * pulse.hopDurationMs;
            const hopElapsed = elapsed - hopStart;
            if (hopElapsed < 0 || hopElapsed > pulse.hopDurationMs + 320) continue;

            if (pa && pb && hopElapsed <= pulse.hopDurationMs) {
              const hopT = Math.min(1, hopElapsed / pulse.hopDurationMs);
              const px = pa.x + (pb.x - pa.x) * hopT;
              const py = pa.y + (pb.y - pa.y) * hopT;
              const tailT = Math.max(0, hopT - 0.32);
              const tx = pa.x + (pb.x - pa.x) * tailT;
              const ty = pa.y + (pb.y - pa.y) * tailT;

              ctx.save();
              const grad = ctx.createLinearGradient(tx, ty, px, py);
              grad.addColorStop(0, 'rgba(34,211,238,0)');
              grad.addColorStop(1, pulse.color);
              ctx.strokeStyle = grad;
              ctx.lineWidth = 4.5;
              ctx.lineCap = 'round';
              ctx.beginPath();
              ctx.moveTo(tx, ty);
              ctx.lineTo(px, py);
              ctx.stroke();

              ctx.beginPath();
              ctx.arc(px, py, 5.5, 0, Math.PI * 2);
              ctx.fillStyle = '#fff';
              ctx.shadowColor = pulse.color;
              ctx.shadowBlur = 18;
              ctx.fill();
              ctx.restore();
            } else if ((pa && !pb) || (!pa && pb)) {
              // Cross-floor handoff flash in Single Floor mode!
              const localPt = pa || pb!;
              const otherIeee = pa ? pulse.path[h + 1] : pulse.path[h];
              const otherFloor = deviceFloorMap.get(otherIeee);
              if (otherFloor && hopElapsed <= pulse.hopDurationMs) {
                const p = hopElapsed / pulse.hopDurationMs;
                const goingUp = otherFloor.levelIdx > localPt.levelIdx;
                const arrow = goingUp ? '↑' : '↓';
                const floatY = localPt.y - 18 + (goingUp ? -p * 18 : p * 14);
                ctx.save();
                ctx.globalAlpha = Math.sin(p * Math.PI) * 0.95;
                ctx.beginPath();
                ctx.arc(localPt.x, localPt.y, 10 + p * 26, 0, Math.PI * 2);
                ctx.strokeStyle = pulse.color;
                ctx.lineWidth = 2.2;
                ctx.stroke();

                const txt = `${arrow} L${otherFloor.levelIdx + 1} ${otherFloor.floorName}`;
                ctx.font = '700 9.5px JetBrains Mono, monospace';
                const tw = ctx.measureText(txt).width;
                ctx.fillStyle = 'rgba(6, 14, 28, 0.9)';
                ctx.strokeStyle = pulse.color;
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.roundRect(localPt.x - tw / 2 - 5, floatY - 7, tw + 10, 14, 5);
                ctx.fill();
                ctx.stroke();
                ctx.fillStyle = '#f8fafc';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(txt, localPt.x, floatY + 0.5);
                ctx.restore();
              }
            }
          }

          // Ripples on relay pins present on this floor
          for (const idx of onFloorIndices) {
            const since = elapsed - idx * pulse.hopDurationMs;
            if (since >= 0 && since < 500) {
              const rp = visiblePos.get(pulse.path[idx]);
              if (rp) {
                const p = since / 500;
                ctx.save();
                ctx.beginPath();
                ctx.arc(rp.x, rp.y, 12 + p * 26, 0, Math.PI * 2);
                ctx.strokeStyle = pulse.color;
                ctx.globalAlpha = (1 - p) * 0.85;
                ctx.lineWidth = 2.2;
                ctx.stroke();
                ctx.restore();
              }
            }
          }
        } else {
          // Grid & 3D Stack modes: animate seamlessly across ALL floors!
          const placedHops = pulse.path.filter((ieee) => visiblePos.has(ieee));
          if (placedHops.length < 2) continue;
          const hops = placedHops.length - 1;
          const totalDur = hops * pulse.hopDurationMs;
          const elapsed = now - pulse.startedAt;
          if (elapsed > totalDur + 380) continue;
          alive.push(pulse);

          const hopIdx = Math.min(hops - 1, Math.floor(elapsed / pulse.hopDurationMs));
          const hopT = Math.min(1, (elapsed - hopIdx * pulse.hopDurationMs) / pulse.hopDurationMs);
          const pa = visiblePos.get(placedHops[hopIdx]);
          const pb = visiblePos.get(placedHops[hopIdx + 1]);
          if (pa && pb && elapsed <= totalDur) {
            const isCrossFloor = pa.floorId !== pb.floorId;
            const tailT = Math.max(0, hopT - 0.3);
            let head: { x: number; y: number };
            let tail: { x: number; y: number };

            if (isCrossFloor && viewMode === 'grid') {
              const ctrl = crossFloorCurveControl(pa, pb);
              head = evalQuadBezier(pa, ctrl, pb, hopT);
              tail = evalQuadBezier(pa, ctrl, pb, tailT);
            } else {
              head = { x: pa.x + (pb.x - pa.x) * hopT, y: pa.y + (pb.y - pa.y) * hopT };
              tail = { x: pa.x + (pb.x - pa.x) * tailT, y: pa.y + (pb.y - pa.y) * tailT };
            }

            ctx.save();
            const grad = ctx.createLinearGradient(tail.x, tail.y, head.x, head.y);
            grad.addColorStop(0, 'rgba(34,211,238,0)');
            grad.addColorStop(1, pulse.color);
            ctx.strokeStyle = grad;
            ctx.lineWidth = isCrossFloor ? 5.2 : 4.2;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(tail.x, tail.y);
            ctx.lineTo(head.x, head.y);
            ctx.stroke();

            ctx.beginPath();
            ctx.arc(head.x, head.y, isCrossFloor ? 6 : 5, 0, Math.PI * 2);
            ctx.fillStyle = '#fff';
            ctx.shadowColor = pulse.color;
            ctx.shadowBlur = 18;
            ctx.fill();
            ctx.restore();
          }

          // Ripples on relay pins
          for (let rIdx = 0; rIdx <= hopIdx + 1 && rIdx < placedHops.length; rIdx++) {
            const since = elapsed - rIdx * pulse.hopDurationMs;
            if (since >= 0 && since < 520) {
              const rp = visiblePos.get(placedHops[rIdx]);
              if (rp) {
                const p = since / 520;
                ctx.save();
                ctx.beginPath();
                if (viewMode === 'stack3d') {
                  ctx.ellipse(
                    rp.x,
                    rp.y,
                    12 + p * 28,
                    (12 + p * 28) * stackTilt,
                    0,
                    0,
                    Math.PI * 2
                  );
                } else {
                  ctx.arc(rp.x, rp.y, 11 + p * 24, 0, Math.PI * 2);
                }
                ctx.strokeStyle = pulse.color;
                ctx.globalAlpha = (1 - p) * 0.85;
                ctx.lineWidth = 2.2;
                ctx.stroke();
                ctx.restore();
              }
            }
          }
        }
      }
      pulsesRef.current = alive;

      // ============================================================
      // PASS 4: Draw Placed Device Pins (+ Cross-Floor Portals in Single View)
      // ============================================================
      const pinScale = viewMode === 'single' ? 1.0 : viewMode === 'grid' ? 0.85 : 0.82;

      // Draw floor-by-floor in layout order (bottom-to-top in 3D so upper floor pins sit cleanly on top)
      for (const layout of layouts) {
        const pl = placementsRef.current[layout.fp.id] || {};
        const isDim =
          viewMode === 'stack3d' && focused3dFloorId !== null && focused3dFloorId !== layout.fp.id;

        for (const ieee of Object.keys(pl)) {
          const vp = visiblePos.get(ieee);
          if (!vp || vp.floorId !== layout.fp.id) continue;
          drawDevicePin(vp.device, vp, pinScale, isDim && vp.device.ieee !== selectedIeee);

          // In Single Floor mode with multiple floors, draw clickable Cross-Floor Portal Badge
          if (viewMode === 'single' && orderedFloors.length > 1 && showCrossFloorLinks) {
            // Find the highest-priority cross-floor neighbor (prefer active route parent/next hop)
            let targetFloorLink: {
              targetIeee: string;
              floorId: string;
              levelIdx: number;
              floorName: string;
            } | null = null;

            // Check device's own route_path first
            const rp = vp.device.route_path || [];
            if (rp.length >= 2) {
              const nextHop = rp[1];
              const other = deviceFloorMap.get(nextHop);
              if (other && other.floorId !== layout.fp.id) {
                targetFloorLink = {
                  targetIeee: nextHop,
                  floorId: other.floorId,
                  levelIdx: other.levelIdx,
                  floorName: other.floorName,
                };
              }
            }
            // Otherwise check if another device on another floor routes THROUGH this router
            if (!targetFloorLink) {
              for (const lk of links) {
                if (!lk.is_active_route) continue;
                const otherIeee =
                  lk.source === ieee ? lk.target : lk.target === ieee ? lk.source : null;
                if (!otherIeee) continue;
                const other = deviceFloorMap.get(otherIeee);
                if (other && other.floorId !== layout.fp.id) {
                  targetFloorLink = {
                    targetIeee: otherIeee,
                    floorId: other.floorId,
                    levelIdx: other.levelIdx,
                    floorName: other.floorName,
                  };
                  break;
                }
              }
            }

            if (targetFloorLink) {
              const goingUp = targetFloorLink.levelIdx > layout.levelIdx;
              const chipText = `${goingUp ? '↑' : '↓'} L${targetFloorLink.levelIdx + 1}`;
              ctx.save();
              ctx.font = '700 9px JetBrains Mono, monospace';
              const tw = ctx.measureText(chipText).width;
              const cwChip = tw + 10;
              const chChip = 15;
              const cxChip = vp.x + 12 * nodeScale;
              const cyChip = vp.y - 18 * nodeScale;
              ctx.fillStyle = goingUp ? 'rgba(8, 51, 68, 0.94)' : 'rgba(49, 16, 66, 0.92)';
              ctx.strokeStyle = goingUp ? 'rgba(34, 211, 238, 0.8)' : 'rgba(192, 132, 252, 0.8)';
              ctx.lineWidth = 1.1;
              ctx.beginPath();
              ctx.roundRect(cxChip, cyChip, cwChip, chChip, 5);
              ctx.fill();
              ctx.stroke();
              ctx.fillStyle = goingUp ? '#67e8f9' : '#e9d5ff';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(chipText, cxChip + cwChip / 2, cyChip + chChip / 2 + 0.5);
              ctx.restore();

              portalHitboxesRef.current.push({
                x: cxChip,
                y: cyChip,
                w: cwChip,
                h: chChip,
                targetFloorId: targetFloorLink.floorId,
                targetIeee: targetFloorLink.targetIeee,
              });
            }
          }
        }
      }

      ctx.restore();
      raf = requestAnimationFrame(render);
    };

    raf = requestAnimationFrame(render);
    return () => cancelAnimationFrame(raf);
  }, [
    orderedFloors,
    activeFp,
    activeId,
    viewMode,
    focused3dFloorId,
    loadedImageVersion,
    placementsByFloor,
    devices,
    links,
    selectedIeee,
    showHeatmap,
    showLinks,
    showCrossFloorLinks,
    showLabels,
    bgBrightness,
    nodeScale,
    stackSpacing,
    stackAngleDeg,
    stackTilt,
    protocolFilter,
    deviceMap,
    deviceFloorMap,
    floorIndexById,
  ]);

  // Hit-testing helpers across Single / Grid / 3D Stack
  const hitPlacedNode = (sx: number, sy: number): { ieee: string; floorId: string } | null => {
    const layouts = layoutsRef.current;
    // Test top-most layout first (highest index in 3D stack)
    let best: { ieee: string; floorId: string } | null = null;
    let bestD = 20 * nodeScale;
    for (let i = layouts.length - 1; i >= 0; i--) {
      const layout = layouts[i];
      const pl = placementsRef.current[layout.fp.id] || {};
      for (const [ieee, norm] of Object.entries(pl)) {
        const d = deviceMap.get(ieee);
        if (!d) continue;
        if (protocolFilter !== 'all' && (d.protocol || 'zigbee') !== protocolFilter) continue;
        const pt = projectToScreen(layout, norm.x, norm.y);
        const dist = Math.hypot(pt.x - sx, pt.y - sy);
        if (dist < bestD) {
          bestD = dist;
          best = { ieee, floorId: layout.fp.id };
        }
      }
    }
    return best;
  };

  const hitFloorAt = (
    sx: number,
    sy: number
  ): { floorId: string; norm: { x: number; y: number } } | null => {
    const layouts = layoutsRef.current;
    for (let i = layouts.length - 1; i >= 0; i--) {
      const layout = layouts[i];
      const norm = unprojectFromScreen(layout, sx, sy);
      if (norm) return { floorId: layout.fp.id, norm };
    }
    return null;
  };

  const applyLocalPlacement = (floorId: string, ieee: string, x: number, y: number) => {
    setPlacementsByFloor((prev) => {
      const next: Record<string, Record<string, { x: number; y: number }>> = {};
      for (const [fid, map] of Object.entries(prev)) {
        if (fid === floorId) {
          next[fid] = { ...map, [ieee]: { x, y } };
        } else if (ieee in map) {
          const copy = { ...map };
          delete copy[ieee];
          next[fid] = copy;
        } else {
          next[fid] = map;
        }
      }
      if (!next[floorId]) {
        next[floorId] = { [ieee]: { x, y } };
      }
      return next;
    });
  };

  const onCanvasPointerDown = async (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (orderedFloors.length === 0) return;
    const bounds = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - bounds.left;
    const sy = e.clientY - bounds.top;

    // 1. Check cross-floor portal chips (Single Floor mode)
    for (const chip of portalHitboxesRef.current) {
      if (sx >= chip.x && sx <= chip.x + chip.w && sy >= chip.y && sy <= chip.y + chip.h) {
        setActiveId(chip.targetFloorId);
        onSelectDevice(chip.targetIeee);
        return;
      }
    }

    // 2. Check floor header/elevation pills (Grid & 3D Stack modes)
    for (const hdr of headerHitboxesRef.current) {
      if (sx >= hdr.x && sx <= hdr.x + hdr.w && sy >= hdr.y && sy <= hdr.y + hdr.h) {
        if (viewMode === 'stack3d') {
          setFocused3dFloorId((cur) => (cur === hdr.floorId ? null : hdr.floorId));
          setActiveId(hdr.floorId);
        } else if (viewMode === 'grid') {
          setActiveId(hdr.floorId);
          setViewMode('single');
        }
        return;
      }
    }

    // 3. Click-to-place mode (works in Single AND Grid AND 3D!)
    if (placingIeee && editMode) {
      const hitPlate = hitFloorAt(sx, sy);
      if (hitPlate) {
        applyLocalPlacement(hitPlate.floorId, placingIeee, hitPlate.norm.x, hitPlate.norm.y);
        setActiveId(hitPlate.floorId);
        await api.upsertPlacement(hitPlate.floorId, placingIeee, hitPlate.norm.x, hitPlate.norm.y, true);
        onSelectDevice(placingIeee);
        setPlacingIeee(null);
        onFloorplansChanged();
      }
      return;
    }

    // 4. Pin click / drag
    const hit = hitPlacedNode(sx, sy);
    if (hit) {
      setActiveId(hit.floorId);
      if (!isEmbedded && editMode && viewMode !== 'stack3d') {
        draggingRef.current = { ieee: hit.ieee, floorId: hit.floorId, moved: false };
        e.currentTarget.setPointerCapture(e.pointerId);
      } else if (!isEmbedded || embedInteractive) {
        onSelectDevice(hit.ieee);
      }
    } else {
      onSelectDevice(null);
      if (viewMode === 'stack3d') {
        setFocused3dFloorId(null);
      }
    }
  };

  const onCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = draggingRef.current;
    if (!drag) return;
    const bounds = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - bounds.left;
    const sy = e.clientY - bounds.top;
    const hitPlate = hitFloorAt(sx, sy);
    if (!hitPlate) return;
    drag.moved = true;
    drag.floorId = hitPlate.floorId;
    applyLocalPlacement(hitPlate.floorId, drag.ieee, hitPlate.norm.x, hitPlate.norm.y);
  };

  const onCanvasPointerUp = async (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = draggingRef.current;
    draggingRef.current = null;
    if (!drag) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    if (!drag.moved) {
      onSelectDevice(drag.ieee);
    } else {
      const pos = placementsRef.current[drag.floorId]?.[drag.ieee];
      if (pos) {
        setActiveId(drag.floorId);
        await api.upsertPlacement(drag.floorId, drag.ieee, pos.x, pos.y, true);
        onFloorplansChanged();
      }
    }
  };

  const onDropDevice = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (orderedFloors.length === 0 || !editMode) return;
    const ieee = e.dataTransfer.getData('text/plain');
    if (!ieee) return;
    const bounds = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - bounds.left;
    const sy = e.clientY - bounds.top;
    const hitPlate = hitFloorAt(sx, sy);
    if (!hitPlate) return;
    applyLocalPlacement(hitPlate.floorId, ieee, hitPlate.norm.x, hitPlate.norm.y);
    setActiveId(hitPlate.floorId);
    await api.upsertPlacement(hitPlate.floorId, ieee, hitPlate.norm.x, hitPlate.norm.y, true);
    onSelectDevice(ieee);
    onFloorplansChanged();
  };

  const handleUploadSubmit = async (file: File) => {
    setUploading(true);
    setUploadError(null);
    try {
      const fallback = `Floor ${orderedFloors.length + 1}`;
      const name = uploadName.trim() || file.name.replace(/\.[^.]+$/, '') || fallback;
      const created = await api.uploadFloorplan(name, file);
      setActiveId(created.id);
      setUploadName('');
      setShowUploadModal(false);
      onFloorplansChanged();
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handleRenameSubmit = async (fpId: string) => {
    const clean = editingFloorName.trim();
    setEditingFloorId(null);
    if (!clean) return;
    await api.renameFloorplan(fpId, clean);
    onFloorplansChanged();
  };

  const handleMoveFloor = async (fpId: string, delta: 1 | -1) => {
    const idx = orderedFloors.findIndex((f) => f.id === fpId);
    const targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= orderedFloors.length) return;
    const next = [...orderedFloors];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved);
    await api.reorderFloorplans(next.map((f) => f.id));
    onFloorplansChanged();
  };

  const handleDeleteFloorplan = async (fp: FloorplanRecord) => {
    if (!window.confirm(`Delete floor "${fp.name}" and its device pins?`)) return;
    await api.deleteFloorplan(fp.id);
    if (focused3dFloorId === fp.id) setFocused3dFloorId(null);
    onFloorplansChanged();
  };

  const openNewBuilder = () => {
    const defaultName =
      orderedFloors.length === 0
        ? 'Ground Floor'
        : orderedFloors.length === 1
          ? '2nd Floor'
          : `Floor ${orderedFloors.length + 1}`;
    setBuilderModal({
      open: true,
      editingFloorId: null,
      initialName: defaultName,
      initialElements: [],
      initialShowGrid: true,
      initialScale: DEFAULT_SCALE_CONFIG,
    });
  };

  const openEditBlueprint = async (fp: FloorplanRecord) => {
    try {
      const res = await fetch(resolveUrl(`${fp.image_url}?v=${encodeURIComponent(fp.filename)}`));
      const text = await res.text();
      const parsed = parseBlueprintFromSvg(text);
      if (!parsed) {
        window.alert('This SVG was uploaded externally and does not contain MeshAtlas Builder data.');
        return;
      }
      setBuilderModal({
        open: true,
        editingFloorId: fp.id,
        initialName: fp.name,
        initialElements: parsed.elements,
        initialShowGrid: parsed.showGrid,
        initialScale: parsed.scale,
      });
    } catch {
      window.alert('Could not load blueprint for editing.');
    }
  };

  const handleSaveBuiltFloorplan = async (
    name: string,
    svgFile: File,
    editId?: string | null
  ) => {
    if (editId) {
      await api.replaceFloorplanImage(editId, svgFile, name);
      setActiveId(editId);
    } else {
      const created = await api.uploadFloorplan(name, svgFile);
      setActiveId(created.id);
    }
    onFloorplansChanged();
  };

  const handleExportPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const suffix =
      viewMode === 'single' && activeFp
        ? activeFp.name.toLowerCase().replace(/\s+/g, '-')
        : viewMode === 'stack3d'
          ? '3d-floors'
          : 'all-floors';
    const link = document.createElement('a');
    link.download = `meshatlas-${suffix}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
  };

  const activePlacedSet = useMemo(() => new Set(Object.keys(activePlacements)), [activePlacements]);
  const totalMappedDevices = deviceFloorMap.size;

  const sidebarDevices = useMemo(() => {
    const q = search.trim().toLowerCase();
    return devices
      .filter((d) => {
        if (sidebarFilter === 'unplaced' && deviceFloorMap.has(d.ieee)) return false;
        if (sidebarFilter === 'this_floor' && !activePlacedSet.has(d.ieee)) return false;
        if (!q) return true;
        const fl = deviceFloorMap.get(d.ieee)?.floorName || '';
        return `${d.name} ${d.area_name || ''} ${d.model} ${fl}`.toLowerCase().includes(q);
      })
      .sort((a, b) => {
        // Unplaced first, then on active floor, then on other floors
        const rank = (ieee: string) =>
          !deviceFloorMap.has(ieee) ? 0 : activePlacedSet.has(ieee) ? 1 : 2;
        const ra = rank(a.ieee);
        const rb = rank(b.ieee);
        if (ra !== rb) return ra - rb;
        return a.name.localeCompare(b.name);
      });
  }, [devices, search, sidebarFilter, deviceFloorMap, activePlacedSet]);

  // Selected device cross-floor route breadcrumb
  const selectedCrossFloorRoute = useMemo(() => {
    if (!selectedIeee || orderedFloors.length < 2) return null;
    const dev = deviceMap.get(selectedIeee);
    if (!dev || !dev.route_path || dev.route_path.length < 2) return null;
    const hops = dev.route_path.map((ieee) => ({
      ieee,
      name: deviceMap.get(ieee)?.name || ieee.slice(-5),
      floor: deviceFloorMap.get(ieee) || null,
    }));
    const distinctFloors = new Set(hops.map((h) => h.floor?.floorId).filter(Boolean));
    if (distinctFloors.size < 2) return null;
    return hops;
  }, [selectedIeee, orderedFloors.length, deviceMap, deviceFloorMap]);

  return (
    <div className="flex flex-1 h-full overflow-hidden">
      {/* Left Floor Stack & Device Placement Drawer (hidden in HA dashboard embed mode) */}
      {!isEmbedded && (
      <aside className="w-[296px] shrink-0 border-r border-slate-800/80 bg-[#080e1c] flex flex-col">
        {/* Multi-Floor Building Stack */}
        <div className="p-3 border-b border-slate-800/80 space-y-2">
          <div className="flex items-center justify-between">
            <div className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
              <Layers className="w-4 h-4 text-cyan-400" />
              <span>Floors ({orderedFloors.length})</span>
            </div>
            <div className="flex items-center gap-1">
              <button
                onClick={openNewBuilder}
                className="flex items-center gap-1 px-2 py-1 rounded-lg bg-violet-500/20 hover:bg-violet-500/30 text-violet-200 border border-violet-500/40 text-[11px] font-medium transition"
                title="Build a custom blueprint floorplan from scratch"
              >
                <PenTool className="w-3 h-3" />
                Build
              </button>
              <button
                onClick={() => setShowUploadModal(true)}
                className="flex items-center gap-1 px-2 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 border border-cyan-500/40 text-[11px] font-medium transition"
                title="Upload a floorplan image (PNG, JPG, WebP, SVG)"
              >
                <ImagePlus className="w-3.5 h-3.5" />
                Upload
              </button>
            </div>
          </div>

          {stackedTopDown.length > 0 && (
            <div className="space-y-1 max-h-44 overflow-y-auto pr-0.5">
              {stackedTopDown.map((fp) => {
                const lvlIdx = floorIndexById.get(fp.id) ?? 0;
                const isSelected = fp.id === activeId;
                const isFocused3d = viewMode === 'stack3d' && focused3dFloorId === fp.id;
                const placedIds = Object.keys(placementsByFloor[fp.id] || {});
                const offlineCnt = placedIds.filter((id) => {
                  const dev = deviceMap.get(id);
                  return dev && !dev.available;
                }).length;
                const isEditing = editingFloorId === fp.id;

                return (
                  <div
                    key={fp.id}
                    onClick={() => {
                      setActiveId(fp.id);
                      if (viewMode === 'stack3d') {
                        setFocused3dFloorId((cur) => (cur === fp.id ? null : fp.id));
                      }
                    }}
                    className={`group flex items-center gap-1.5 px-2 py-1.5 rounded-lg border text-xs cursor-pointer transition ${
                      isFocused3d || (isSelected && viewMode === 'single')
                        ? 'bg-cyan-500/15 text-cyan-100 border-cyan-500/45'
                        : isSelected
                          ? 'bg-slate-800/80 text-slate-100 border-slate-700'
                          : 'bg-slate-900/60 text-slate-300 border-slate-800/80 hover:bg-slate-800/60'
                    }`}
                  >
                    <span
                      className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-bold shrink-0 ${
                        isSelected
                          ? 'bg-cyan-500/25 text-cyan-200'
                          : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      L{lvlIdx + 1}
                    </span>

                    {isEditing ? (
                      <form
                        className="flex-1 flex items-center gap-1 min-w-0"
                        onSubmit={(e) => {
                          e.preventDefault();
                          handleRenameSubmit(fp.id);
                        }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          autoFocus
                          value={editingFloorName}
                          onChange={(e) => setEditingFloorName(e.target.value)}
                          onBlur={() => handleRenameSubmit(fp.id)}
                          className="w-full bg-slate-950 border border-cyan-400/70 rounded px-1.5 py-0.5 text-[11px] text-slate-100 outline-none"
                        />
                        <button
                          type="submit"
                          className="p-0.5 text-emerald-300 hover:text-emerald-200"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                      </form>
                    ) : (
                      <div className="flex-1 min-w-0">
                        <div className="font-medium truncate leading-tight">{fp.name}</div>
                        <div className="text-[10px] text-slate-500 flex items-center gap-1.5">
                          <span>{placedIds.length} pins</span>
                          {offlineCnt > 0 && (
                            <span className="text-rose-400 font-medium">{offlineCnt} offline</span>
                          )}
                        </div>
                      </div>
                    )}

                    {!isEditing && (
                      <div
                        className="flex items-center gap-0.5 opacity-60 group-hover:opacity-100 transition shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {orderedFloors.length > 1 && (
                          <>
                            <button
                              onClick={() => handleMoveFloor(fp.id, 1)}
                              disabled={lvlIdx === orderedFloors.length - 1}
                              className="p-0.5 rounded hover:bg-slate-700 disabled:opacity-25 text-slate-300"
                              title="Move floor higher in stack"
                            >
                              <ChevronUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => handleMoveFloor(fp.id, -1)}
                              disabled={lvlIdx === 0}
                              className="p-0.5 rounded hover:bg-slate-700 disabled:opacity-25 text-slate-300"
                              title="Move floor lower in stack"
                            >
                              <ChevronDown className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                        {fp.filename.toLowerCase().endsWith('.svg') && (
                          <button
                            onClick={() => openEditBlueprint(fp)}
                            className="p-0.5 rounded hover:bg-violet-500/20 text-violet-300 hover:text-violet-200"
                            title="Edit blueprint in Floorplan Builder"
                          >
                            <PenTool className="w-3 h-3" />
                          </button>
                        )}
                        <button
                          onClick={() => {
                            setEditingFloorId(fp.id);
                            setEditingFloorName(fp.name);
                          }}
                          className="p-0.5 rounded hover:bg-slate-700 text-slate-400 hover:text-cyan-200"
                          title="Rename floor"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                        <button
                          onClick={() => handleDeleteFloorplan(fp)}
                          className="p-0.5 rounded hover:bg-rose-500/20 text-slate-400 hover:text-rose-300"
                          title="Delete floor"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Device List for Drag & Drop across Floors */}
        <div className="p-3 border-b border-slate-800/80 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
              Devices ({totalMappedDevices}/{devices.length} mapped)
            </span>
          </div>

          <div className="flex items-center gap-1">
            {(
              [
                ['all', 'All'],
                ['unplaced', `Unplaced (${devices.length - totalMappedDevices})`],
                ['this_floor', `This Floor (${activePlacedSet.size})`],
              ] as [SidebarFilter, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setSidebarFilter(key)}
                className={`px-2 py-1 rounded-md text-[10px] font-medium transition ${
                  sidebarFilter === key
                    ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/40'
                    : 'bg-slate-900 text-slate-400 hover:text-slate-200 border border-slate-800'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800">
            <Search className="w-3.5 h-3.5 text-slate-500" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter devices or floor…"
              className="bg-transparent text-xs text-slate-100 placeholder-slate-500 outline-none w-full"
            />
          </div>
          {orderedFloors.length > 0 && editMode && (
            <p className="text-[11px] text-slate-400 leading-snug">
              Drag devices onto {viewMode === 'grid' ? 'any floor' : 'the map'}, or click{' '}
              <MapPin className="w-3 h-3 inline text-cyan-400" /> then click a room.
            </p>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {sidebarDevices.map((d) => {
            const assigned = deviceFloorMap.get(d.ieee);
            const onActiveFloor = Boolean(activeFp && assigned?.floorId === activeFp.id);
            const onOtherFloor = Boolean(assigned && !onActiveFloor);
            const isPlacing = placingIeee === d.ieee;
            return (
              <div
                key={d.ieee}
                draggable={Boolean(orderedFloors.length > 0 && editMode)}
                onDragStart={(e) => e.dataTransfer.setData('text/plain', d.ieee)}
                onClick={() => {
                  onSelectDevice(d.ieee);
                  if (assigned && viewMode === 'single' && assigned.floorId !== activeId) {
                    setActiveId(assigned.floorId);
                  }
                }}
                className={`group flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border text-xs cursor-pointer transition ${
                  isPlacing
                    ? 'bg-cyan-500/20 border-cyan-400 text-cyan-100'
                    : d.ieee === selectedIeee
                      ? 'bg-slate-800/90 border-cyan-500/50 text-slate-100'
                      : 'bg-slate-900/50 border-slate-800/70 hover:bg-slate-800/60 text-slate-300'
                }`}
              >
                <div className="min-w-0 flex items-center gap-2">
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      !d.available
                        ? 'bg-rose-500'
                        : d.protocol === 'thread'
                          ? 'bg-teal-400'
                          : d.protocol === 'matter_wifi'
                            ? 'bg-fuchsia-400'
                            : d.device_type === 'Coordinator'
                              ? 'bg-cyan-400'
                              : d.device_type === 'Router'
                                ? 'bg-emerald-400'
                                : 'bg-violet-400'
                    }`}
                  />
                  <div className="truncate">
                    <div className="font-medium truncate">{d.name}</div>
                    <div className="text-[10px] text-slate-500 truncate flex items-center gap-1 mt-0.5">
                      <span
                        className={`px-1 rounded border text-[9px] font-mono ${protocolStyle(d.protocol).badge}`}
                      >
                        {protocolStyle(d.protocol).short}
                      </span>
                      {assigned ? (
                        <span
                          className={`px-1 rounded text-[9px] font-mono ${
                            onActiveFloor
                              ? 'bg-cyan-500/20 text-cyan-300'
                              : 'bg-violet-500/20 text-violet-200'
                          }`}
                        >
                          L{assigned.levelIdx + 1} · {assigned.floorName}
                        </span>
                      ) : (
                        <span className="truncate">{d.area_name || d.device_type}</span>
                      )}
                    </div>
                  </div>
                </div>

                {orderedFloors.length > 0 && editMode && (
                  <div className="flex items-center gap-0.5 shrink-0">
                    {onOtherFloor && assigned && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setActiveId(assigned.floorId);
                          onSelectDevice(d.ieee);
                        }}
                        className="p-1 rounded hover:bg-violet-500/20 text-violet-300"
                        title={`Jump to ${assigned.floorName}`}
                      >
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {onActiveFloor && activeFp ? (
                      <button
                        onClick={async (e) => {
                          e.stopPropagation();
                          await api.deletePlacement(activeFp.id, d.ieee);
                          onFloorplansChanged();
                        }}
                        className="p-1 rounded hover:bg-rose-500/20 text-slate-400 hover:text-rose-300"
                        title="Remove pin from this floor"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    ) : (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setPlacingIeee(isPlacing ? null : d.ieee);
                        }}
                        className={`p-1 rounded transition ${
                          isPlacing
                            ? 'bg-cyan-400 text-slate-950'
                            : 'hover:bg-cyan-500/20 text-slate-400 hover:text-cyan-300'
                        }`}
                        title={
                          onOtherFloor
                            ? 'Move device onto this floor (click map)'
                            : 'Click then tap floorplan to place'
                        }
                      >
                        <MapPin className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </aside>
      )}

      {/* Main Multi-Floor Stage */}
      <div
        ref={stageRef}
        onDragOver={(e) => e.preventDefault()}
        onDrop={onDropDevice}
        className="relative flex-1 h-full atlas-grid-bg overflow-hidden flex items-center justify-center"
      >
        {orderedFloors.length > 0 ? (
          <>
            <canvas
              ref={canvasRef}
              onPointerDown={onCanvasPointerDown}
              onPointerMove={onCanvasPointerMove}
              onPointerUp={onCanvasPointerUp}
              className={`w-full h-full block ${
                placingIeee
                  ? 'cursor-crosshair'
                  : editMode && viewMode !== 'stack3d'
                    ? 'cursor-grab'
                    : 'cursor-pointer'
              }`}
            />

            {/* Top Floating Controls: Full toolbar in Studio mode, ultra-compact HUD in HA Embed mode */}
            {!isEmbedded ? (
            <div className="absolute top-3 left-3 right-3 flex flex-wrap items-center justify-between gap-2 pointer-events-none z-10">
              <div className="glass-panel rounded-xl p-1 flex flex-wrap items-center gap-1 pointer-events-auto">
                {/* Multi-Floor View Mode Switcher */}
                <div className="flex items-center bg-slate-950/70 rounded-lg p-0.5 border border-slate-800">
                  <button
                    onClick={() => setViewMode('single')}
                    className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium transition ${
                      viewMode === 'single'
                        ? 'bg-cyan-500/25 text-cyan-200'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                    title="Single floor detailed 2D view"
                  >
                    <Square className="w-3.5 h-3.5" />
                    Single
                  </button>
                  <button
                    onClick={() => orderedFloors.length > 1 && setViewMode('grid')}
                    disabled={orderedFloors.length < 2}
                    className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium transition disabled:opacity-35 disabled:cursor-not-allowed ${
                      viewMode === 'grid'
                        ? 'bg-cyan-500/25 text-cyan-200'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                    title={
                      orderedFloors.length < 2
                        ? 'Upload 2+ floors to compare side-by-side'
                        : 'View all floors side-by-side with cross-floor links'
                    }
                  >
                    <LayoutGrid className="w-3.5 h-3.5" />
                    All Floors
                  </button>
                  <button
                    onClick={() => orderedFloors.length > 1 && setViewMode('stack3d')}
                    disabled={orderedFloors.length < 2}
                    className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium transition disabled:opacity-35 disabled:cursor-not-allowed ${
                      viewMode === 'stack3d'
                        ? 'bg-gradient-to-r from-cyan-500/30 to-violet-500/30 text-cyan-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                    title={
                      orderedFloors.length < 2
                        ? 'Upload 2+ floors to view 3D stacked building'
                        : '3D Isometric multi-floor cutaway stack with vertical beams'
                    }
                  >
                    <Box className="w-3.5 h-3.5" />
                    3D Stack
                  </button>
                </div>

                <span className="h-4 w-px bg-slate-700 mx-0.5" />

                <button
                  onClick={() => setEditMode((v) => !v)}
                  className={`flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium transition ${
                    editMode
                      ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40'
                      : 'bg-slate-800/80 text-slate-300 border border-slate-700'
                  }`}
                >
                  {editMode ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                  {editMode ? 'Edit' : 'Locked'}
                </button>

                <button
                  onClick={() => setShowHeatmap((v) => !v)}
                  className={`flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium transition ${
                    showHeatmap ? 'bg-emerald-500/20 text-emerald-200' : 'text-slate-400'
                  }`}
                  title="Toggle RF signal coverage heatmap"
                >
                  <Flame className="w-3.5 h-3.5" />
                  Heatmap
                </button>

                <button
                  onClick={() => setShowLinks((v) => !v)}
                  className={`px-2 py-1 rounded-lg text-xs transition ${
                    showLinks ? 'bg-slate-700/80 text-slate-100' : 'text-slate-400'
                  }`}
                >
                  Links
                </button>

                {orderedFloors.length > 1 && (
                  <button
                    onClick={() => setShowCrossFloorLinks((v) => !v)}
                    className={`px-2 py-1 rounded-lg text-xs transition ${
                      showCrossFloorLinks
                        ? 'bg-violet-500/25 text-violet-200'
                        : 'text-slate-400'
                    }`}
                    title="Toggle cross-floor RF links & portal jump badges"
                  >
                    Cross-Floor
                  </button>
                )}

                <button
                  onClick={() => setShowLabels((v) => !v)}
                  className={`px-2 py-1 rounded-lg text-xs transition ${
                    showLabels ? 'bg-slate-700/80 text-slate-100' : 'text-slate-400'
                  }`}
                >
                  Labels
                </button>

                <button
                  onClick={() => setAnimateTraffic((v) => !v)}
                  className={`flex items-center gap-1 px-2 py-1 rounded-lg text-xs transition ${
                    animateTraffic ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400'
                  }`}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Flow
                </button>

                <span className="h-4 w-px bg-slate-700 mx-0.5" />
                {(['all', 'zigbee', 'thread', 'matter_wifi'] as ProtocolFilter[]).map((pf) => (
                  <button
                    key={pf}
                    onClick={() => setProtocolFilter(pf)}
                    className={`px-2 py-1 rounded-lg text-[11px] font-medium transition ${
                      protocolFilter === pf
                        ? pf === 'thread'
                          ? 'bg-teal-500/25 text-teal-200'
                          : pf === 'matter_wifi'
                            ? 'bg-fuchsia-500/25 text-fuchsia-200'
                            : 'bg-cyan-500/20 text-cyan-200'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {pf === 'all' ? 'All' : pf === 'zigbee' ? 'ZB' : pf === 'thread' ? 'Thread' : 'Matter'}
                  </button>
                ))}
              </div>

              <div className="glass-panel rounded-xl px-3 py-1.5 flex flex-wrap items-center gap-3 pointer-events-auto text-[11px] text-slate-300">
                <label className="flex items-center gap-1.5">
                  <span>Dim</span>
                  <input
                    type="range"
                    min={20}
                    max={110}
                    value={bgBrightness}
                    onChange={(e) => setBgBrightness(Number(e.target.value))}
                    className="w-14 accent-cyan-400"
                  />
                </label>
                <label className="flex items-center gap-1.5">
                  <span>Pins</span>
                  <input
                    type="range"
                    min={0.7}
                    max={1.5}
                    step={0.1}
                    value={nodeScale}
                    onChange={(e) => setNodeScale(Number(e.target.value))}
                    className="w-12 accent-cyan-400"
                  />
                </label>

                {viewMode === 'stack3d' && (
                  <>
                    <label className="flex items-center gap-1.5" title="Vertical spacing between floors">
                      <span>Gap</span>
                      <input
                        type="range"
                        min={0.2}
                        max={1.4}
                        step={0.05}
                        value={stackSpacing}
                        onChange={(e) => setStackSpacing(Number(e.target.value))}
                        className="w-14 accent-violet-400"
                      />
                    </label>
                    <label className="flex items-center gap-1.5" title="3D isometric rotation angle">
                      <span>Angle</span>
                      <input
                        type="range"
                        min={-42}
                        max={42}
                        step={1}
                        value={stackAngleDeg}
                        onChange={(e) => setStackAngleDeg(Number(e.target.value))}
                        className="w-14 accent-violet-400"
                      />
                    </label>
                    <label className="flex items-center gap-1.5" title="3D perspective tilt">
                      <span>Tilt</span>
                      <input
                        type="range"
                        min={0.32}
                        max={0.72}
                        step={0.02}
                        value={stackTilt}
                        onChange={(e) => setStackTilt(Number(e.target.value))}
                        className="w-14 accent-violet-400"
                      />
                    </label>
                  </>
                )}

                <button
                  onClick={() => setShowEmbedModal(true)}
                  className="flex items-center gap-1 px-2 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 border border-cyan-500/40 font-medium transition"
                  title="Get embeddable Home Assistant dashboard card for this floorplan"
                >
                  <LayoutDashboard className="w-3.5 h-3.5" />
                  HA Card
                </button>
                <button
                  onClick={handleExportPng}
                  className="flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
                  title="Download current floorplan view as PNG"
                >
                  <Download className="w-3.5 h-3.5" />
                  PNG
                </button>
              </div>
            </div>
            ) : embedShowControls ? (
              <div className="absolute top-2.5 right-2.5 glass-panel rounded-xl p-1 flex items-center gap-1 z-10 text-[11px] bg-slate-950/75 border border-slate-700/70">
                {orderedFloors.length > 1 && (
                  <>
                    <button
                      onClick={() => setViewMode('single')}
                      className={`px-1.5 py-0.5 rounded-md transition ${
                        viewMode === 'single' ? 'bg-cyan-500/25 text-cyan-200' : 'text-slate-400 hover:text-slate-200'
                      }`}
                      title="Single Floor"
                    >
                      2D
                    </button>
                    <button
                      onClick={() => setViewMode('grid')}
                      className={`px-1.5 py-0.5 rounded-md transition ${
                        viewMode === 'grid' ? 'bg-cyan-500/25 text-cyan-200' : 'text-slate-400 hover:text-slate-200'
                      }`}
                      title="All Floors"
                    >
                      All
                    </button>
                    <button
                      onClick={() => setViewMode('stack3d')}
                      className={`px-1.5 py-0.5 rounded-md transition ${
                        viewMode === 'stack3d' ? 'bg-violet-500/30 text-violet-200' : 'text-slate-400 hover:text-slate-200'
                      }`}
                      title="3D Stack"
                    >
                      3D
                    </button>
                    <span className="h-3.5 w-px bg-slate-700 mx-0.5" />
                  </>
                )}
                <button
                  onClick={() => setShowHeatmap((v) => !v)}
                  className={`p-1 rounded-md transition ${
                    showHeatmap ? 'bg-emerald-500/20 text-emerald-300' : 'text-slate-500 hover:text-slate-300'
                  }`}
                  title="Toggle RF Heatmap"
                >
                  <Flame className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => setAnimateTraffic((v) => !v)}
                  className={`p-1 rounded-md transition ${
                    animateTraffic ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-500 hover:text-slate-300'
                  }`}
                  title="Toggle Live Flow"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                </button>
                <a
                  href={`${window.location.origin}${window.location.pathname}?tab=floorplan`}
                  target="_blank"
                  rel="noreferrer"
                  className="p-1 rounded-md text-slate-400 hover:text-cyan-200 hover:bg-slate-800 transition"
                  title="Open full MeshAtlas"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
            ) : null}

            {/* Compact Floating Device Quick-Control Card (Embed Mode) */}
            {isEmbedded && embedInteractive && selectedIeee && deviceMap.get(selectedIeee) && (
              <EmbedQuickDeviceCard
                device={deviceMap.get(selectedIeee)!}
                onClose={() => onSelectDevice(null)}
                onNotify={onNotify}
              />
            )}

            {/* Floating Elevator Floor Switcher HUD (when 2+ floors in Single view) */}
            {orderedFloors.length > 1 && viewMode === 'single' && (
              <div className="absolute right-4 bottom-4 glass-panel rounded-xl p-1.5 flex flex-col gap-1 z-10 shadow-2xl border border-slate-700/80">
                <div className="text-[9px] uppercase tracking-wider text-slate-400 font-semibold text-center px-1 pb-0.5">
                  Levels
                </div>
                {stackedTopDown.map((fp) => {
                  const lvlIdx = floorIndexById.get(fp.id) ?? 0;
                  const active = fp.id === activeId;
                  return (
                    <button
                      key={fp.id}
                      onClick={() => setActiveId(fp.id)}
                      className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[11px] font-medium transition text-left ${
                        active
                          ? 'bg-cyan-500/25 text-cyan-100 border border-cyan-400/50'
                          : 'bg-slate-900/80 text-slate-300 hover:bg-slate-800 border border-transparent'
                      }`}
                      title={`Switch to ${fp.name} (shortcut: [ / ])`}
                    >
                      <span className="font-mono text-[10px] font-bold text-cyan-300">
                        L{lvlIdx + 1}
                      </span>
                      <span className="truncate max-w-[100px]">{fp.name}</span>
                    </button>
                  );
                })}
                <div className="border-t border-slate-800 pt-1 mt-0.5 flex gap-1">
                  <button
                    onClick={() => setViewMode('grid')}
                    className="flex-1 px-1.5 py-1 rounded bg-slate-900 hover:bg-slate-800 text-[10px] text-slate-300 text-center"
                    title="Show all floors together"
                  >
                    All
                  </button>
                  <button
                    onClick={() => setViewMode('stack3d')}
                    className="flex-1 px-1.5 py-1 rounded bg-violet-500/20 hover:bg-violet-500/30 text-[10px] text-violet-200 text-center font-medium"
                    title="3D Stacked view"
                  >
                    3D
                  </button>
                </div>
              </div>
            )}

            {/* Cross-Floor Route Breadcrumb when selected device hops across floors */}
            {selectedCrossFloorRoute && !placingIeee && (
              <div className="absolute bottom-4 left-1/2 -translate-x-1/2 glass-panel border-cyan-500/40 bg-slate-950/90 px-3.5 py-2 rounded-full text-[11px] text-slate-200 flex items-center gap-1.5 z-10 shadow-2xl max-w-[72%] overflow-x-auto">
                <span className="text-[10px] uppercase tracking-wider text-cyan-400 font-semibold shrink-0 mr-1">
                  Cross-Floor Route:
                </span>
                {selectedCrossFloorRoute.map((hop, idx) => (
                  <React.Fragment key={`${hop.ieee}-${idx}`}>
                    {idx > 0 && <span className="text-slate-500">→</span>}
                    <button
                      onClick={() => {
                        onSelectDevice(hop.ieee);
                        if (hop.floor && viewMode === 'single') {
                          setActiveId(hop.floor.floorId);
                        }
                      }}
                      className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-800/90 hover:bg-cyan-500/20 border border-slate-700 hover:border-cyan-400/50 transition shrink-0"
                    >
                      <span className="truncate max-w-[110px]">{hop.name}</span>
                      {hop.floor && (
                        <span className="text-[9px] font-mono text-cyan-300">
                          L{hop.floor.levelIdx + 1}
                        </span>
                      )}
                    </button>
                  </React.Fragment>
                ))}
              </div>
            )}

            {/* Click-to-Place Helper Banner */}
            {placingIeee && (
              <div className="absolute bottom-4 left-1/2 -translate-x-1/2 glass-panel border-cyan-400/60 bg-cyan-950/85 px-4 py-2 rounded-full text-xs text-cyan-100 flex items-center gap-2 z-20 shadow-xl">
                <MapPin className="w-4 h-4 text-cyan-300 animate-bounce" />
                <span>
                  Click anywhere on {viewMode === 'single' ? activeFp?.name : 'any floor'} to place{' '}
                  <b>{deviceMap.get(placingIeee)?.name}</b>
                </span>
                <button
                  onClick={() => setPlacingIeee(null)}
                  className="ml-2 text-cyan-300 hover:text-white underline"
                >
                  Cancel
                </button>
              </div>
            )}
          </>
        ) : isEmbedded ? (
          <div className="text-xs text-slate-400 font-mono px-4 py-2 rounded-full bg-slate-900/70 border border-slate-800">
            Loading floorplan…
          </div>
        ) : (
          /* Empty State: Invite User to Upload Their Floorplans */
          <div className="glass-panel rounded-2xl p-8 max-w-md text-center space-y-4 shadow-2xl">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-gradient-to-br from-cyan-500/25 to-violet-500/25 border border-cyan-500/40 flex items-center justify-center">
              <Upload className="w-7 h-7 text-cyan-300" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-100">
                Multi-Floor Home Overlay Studio
              </h2>
              <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
                Upload one or multiple floorplans (Basement, Ground Floor, 2nd Floor, Yard) in PNG,
                JPG, WebP, or SVG. Drag Zigbee, Thread &amp; Matter devices onto each floor to view
                RF heatmaps, cross-floor routes, side-by-side layouts, and a 3D stacked building
                view with live packets traveling between floors!
              </p>
            </div>
            <div className="flex flex-col items-center gap-2.5 pt-1">
              <button
                onClick={() => setShowUploadModal(true)}
                className="w-full inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-cyan-500 to-sky-500 hover:from-cyan-400 hover:to-sky-400 text-slate-950 font-semibold text-xs shadow-lg shadow-cyan-500/25 transition"
              >
                <ImagePlus className="w-4 h-4" />
                Upload Your First Floorplan
              </button>
              <button
                onClick={openNewBuilder}
                className="w-full inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-slate-900/90 hover:bg-violet-500/20 text-violet-200 border border-violet-500/45 hover:border-violet-400 font-semibold text-xs shadow-lg shadow-violet-950/30 transition"
              >
                <PenTool className="w-4 h-4 text-violet-300" />
                Build Your Own Floorplan
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Upload Floor Modal */}
      {showUploadModal && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="glass-panel rounded-2xl p-6 w-full max-w-md space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-100">Add Floorplan Level</h3>
              <button
                onClick={() => setShowUploadModal(false)}
                className="p-1 rounded-lg hover:bg-slate-800 text-slate-400"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs text-slate-400 mb-1">Floor / Level Name</label>
                <input
                  type="text"
                  value={uploadName}
                  onChange={(e) => setUploadName(e.target.value)}
                  placeholder="e.g. Ground Floor, 2nd Floor, Basement, Yard"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-slate-100 outline-none focus:border-cyan-400"
                />
                <div className="flex flex-wrap gap-1 mt-2">
                  {FLOOR_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setUploadName(preset)}
                      className={`px-2 py-0.5 rounded-md text-[10px] border transition ${
                        uploadName === preset
                          ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/50'
                          : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>

              <div
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const f = e.dataTransfer.files?.[0];
                  if (f) handleUploadSubmit(f);
                }}
                className="border-2 border-dashed border-slate-700 hover:border-cyan-400/60 rounded-xl p-6 text-center cursor-pointer transition bg-slate-900/50"
              >
                <Upload className="w-6 h-6 text-cyan-400 mx-auto mb-2" />
                <div className="text-xs font-medium text-slate-200">
                  {uploading ? 'Uploading…' : 'Drop image here or click to choose PNG, JPG, WebP, or SVG'}
                </div>
                <div className="text-[11px] text-slate-500 mt-1">
                  Up to 20 MB · Reorder floors anytime in the Floors stack
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".png,.jpg,.jpeg,.webp,.svg,.gif"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleUploadSubmit(f);
                  }}
                />
              </div>

              {uploadError && (
                <div className="text-xs text-rose-300 bg-rose-500/15 border border-rose-500/40 rounded-lg px-3 py-2">
                  {uploadError}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Home Assistant Dashboard Embed Card Generator Modal */}
      {showEmbedModal && orderedFloors.length > 0 && (
        <EmbedCardModal
          floorplans={orderedFloors}
          activeFloorId={activeId}
          currentViewMode={viewMode}
          currentHeatmap={showHeatmap}
          currentLinks={showLinks}
          currentCrossFloor={showCrossFloorLinks}
          currentLabels={showLabels}
          currentFlow={animateTraffic}
          currentDim={bgBrightness}
          currentPins={nodeScale}
          currentProtocol={protocolFilter}
          onClose={() => setShowEmbedModal(false)}
        />
      )}

      {/* Built-in Blueprint Floorplan Builder Modal */}
      {builderModal.open && (
        <FloorplanBuilderModal
          initialName={builderModal.initialName}
          initialElements={builderModal.initialElements}
          initialShowGrid={builderModal.initialShowGrid}
          initialScale={builderModal.initialScale}
          editingFloorId={builderModal.editingFloorId}
          onClose={() => setBuilderModal((prev) => ({ ...prev, open: false }))}
          onSave={handleSaveBuiltFloorplan}
        />
      )}
    </div>
  );
};
