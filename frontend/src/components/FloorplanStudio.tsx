import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  Flame,
  ImagePlus,
  Layers,
  Lock,
  MapPin,
  Search,
  Sparkles,
  Trash2,
  Unlock,
  Upload,
  X,
} from 'lucide-react';
import { api, lqiColor, protocolStyle, resolveUrl } from '../api';
import type { FloorplanRecord, MeshLink, ProtocolFilter, TrafficPacket, ZigbeeDevice } from '../types';

interface ActiveFloorPulse {
  id: string;
  path: string[];
  color: string;
  startedAt: number;
  hopDurationMs: number;
}

interface FloorplanStudioProps {
  devices: ZigbeeDevice[];
  links: MeshLink[];
  floorplans: FloorplanRecord[];
  onFloorplansChanged: () => void;
  selectedIeee: string | null;
  onSelectDevice: (ieee: string | null) => void;
  latestPacket: TrafficPacket | null;
}

export const FloorplanStudio: React.FC<FloorplanStudioProps> = ({
  devices,
  links,
  floorplans,
  onFloorplansChanged,
  selectedIeee,
  onSelectDevice,
  latestPacket,
}) => {
  const [activeId, setActiveId] = useState<string | null>(floorplans[0]?.id ?? null);
  const [editMode, setEditMode] = useState(true);
  const [showHeatmap, setShowHeatmap] = useState(true);
  const [showLinks, setShowLinks] = useState(true);
  const [showLabels, setShowLabels] = useState(true);
  const [animateTraffic, setAnimateTraffic] = useState(true);
  const [bgBrightness, setBgBrightness] = useState(72);
  const [nodeScale, setNodeScale] = useState(1.0);
  const [protocolFilter, setProtocolFilter] = useState<ProtocolFilter>('all');
  const [search, setSearch] = useState('');
  const [placingIeee, setPlacingIeee] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadName, setUploadName] = useState('');
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [localPlacements, setLocalPlacements] = useState<Record<string, { x: number; y: number }>>({});

  const fileInputRef = useRef<HTMLInputElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [imgLoaded, setImgLoaded] = useState(false);
  const pulsesRef = useRef<ActiveFloorPulse[]>([]);
  const draggingRef = useRef<{ ieee: string; moved: boolean } | null>(null);

  useEffect(() => {
    if (!activeId && floorplans.length > 0) {
      setActiveId(floorplans[0].id);
    } else if (activeId && !floorplans.some((f) => f.id === activeId)) {
      setActiveId(floorplans[0]?.id ?? null);
    }
  }, [floorplans, activeId]);

  const activeFp = useMemo(
    () => floorplans.find((f) => f.id === activeId) || null,
    [floorplans, activeId]
  );

  useEffect(() => {
    setLocalPlacements(activeFp?.placements ? { ...activeFp.placements } : {});
  }, [activeFp]);

  // Load floorplan image into HTMLImageElement for high-DPI canvas compositing & PNG export
  useEffect(() => {
    setImgLoaded(false);
    if (!activeFp) {
      imgRef.current = null;
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      imgRef.current = img;
      setImgLoaded(true);
    };
    img.src = resolveUrl(activeFp.image_url);
  }, [activeFp?.id, activeFp?.image_url]);

  const deviceMap = useMemo(() => {
    const m = new Map<string, ZigbeeDevice>();
    devices.forEach((d) => m.set(d.ieee, d));
    return m;
  }, [devices]);

  // Spawn animated packet across floorplan whenever live Zigbee traffic occurs
  useEffect(() => {
    if (!latestPacket || !animateTraffic || latestPacket.path.length < 2) return;
    const color =
      latestPacket.direction === 'downlink'
        ? '#c084fc'
        : latestPacket.direction === 'event'
          ? '#fbbf24'
          : latestPacket.direction === 'failure'
            ? '#fb7185'
            : '#22d3ee';
    pulsesRef.current.push({
      id: latestPacket.id,
      path: latestPacket.path,
      color,
      startedAt: performance.now(),
      hopDurationMs: 620,
    });
    if (pulsesRef.current.length > 35) {
      pulsesRef.current.splice(0, pulsesRef.current.length - 35);
    }
  }, [latestPacket, animateTraffic]);

  // Compute rendered image rectangle inside stage canvas (letterboxed preserve-aspect)
  const getImageRect = (cw: number, ch: number) => {
    const img = imgRef.current;
    const iw = img?.naturalWidth || activeFp?.width || 1200;
    const ih = img?.naturalHeight || activeFp?.height || 800;
    const pad = 24;
    const availW = Math.max(100, cw - pad * 2);
    const availH = Math.max(100, ch - pad * 2);
    const scale = Math.min(availW / iw, availH / ih);
    const rw = iw * scale;
    const rh = ih * scale;
    return {
      x: (cw - rw) / 2,
      y: (ch - rh) / 2,
      w: rw,
      h: rh,
    };
  };

  // Main 60fps floorplan canvas renderer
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

      if (!activeFp) {
        ctx.restore();
        raf = requestAnimationFrame(render);
        return;
      }

      const rect = getImageRect(cw, ch);

      // 1. Floorplan Image with brightness dim control
      if (imgRef.current && imgLoaded) {
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(rect.x, rect.y, rect.w, rect.h, 12);
        ctx.clip();
        ctx.filter = `brightness(${bgBrightness}%) contrast(106%)`;
        ctx.drawImage(imgRef.current, rect.x, rect.y, rect.w, rect.h);
        ctx.restore();

        // Crisp frame border
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.roundRect(rect.x, rect.y, rect.w, rect.h, 12);
        ctx.stroke();
      }

      const toPx = (ieee: string) => {
        const p = localPlacements[ieee];
        if (!p) return null;
        return { x: rect.x + p.x * rect.w, y: rect.y + p.y * rect.h };
      };

      // 2. RF Signal Coverage / LQI Heatmap Overlay
      if (showHeatmap) {
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(rect.x, rect.y, rect.w, rect.h, 12);
        ctx.clip();
        ctx.globalCompositeOperation = 'screen';

        for (const [ieee] of Object.entries(localPlacements)) {
          const d = deviceMap.get(ieee);
          const pos = toPx(ieee);
          if (!d || !pos || !d.available) continue;
          const isRouterOrCoord = d.device_type === 'Coordinator' || d.device_type === 'Router';
          const lqi = d.device_type === 'Coordinator' ? 255 : d.lqi || 120;
          const baseRadius = (isRouterOrCoord ? 0.16 : 0.085) * Math.min(rect.w, rect.h) * (0.65 + (lqi / 255) * 0.55);
          const grad = ctx.createRadialGradient(pos.x, pos.y, 4, pos.x, pos.y, baseRadius);
          if (d.device_type === 'Coordinator') {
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
          ctx.arc(pos.x, pos.y, baseRadius, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // Highlight selected device's route on floorplan
      const selDev = selectedIeee ? deviceMap.get(selectedIeee) : null;
      const routeEdgeSet = new Set<string>();
      if (selDev && selDev.route_path.length >= 2) {
        for (let i = 0; i < selDev.route_path.length - 1; i++) {
          const a = selDev.route_path[i];
          const b = selDev.route_path[i + 1];
          routeEdgeSet.add(a < b ? `${a}--${b}` : `${b}--${a}`);
        }
      }

      // 3. Links between placed devices
      if (showLinks) {
        for (const lk of links) {
          const pa = toPx(lk.source);
          const pb = toPx(lk.target);
          if (!pa || !pb) continue;
          const isRoute = routeEdgeSet.has(lk.id);
          ctx.save();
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
            ctx.globalAlpha = lk.is_active_route ? 0.68 : 0.28;
            ctx.lineWidth = lk.is_active_route ? 2.1 : 1.2;
          }
          ctx.stroke();
          ctx.restore();
        }
      }

      // 4. Live Glowing Message Pulses flying across the floorplan!
      const alive: ActiveFloorPulse[] = [];
      for (const pulse of pulsesRef.current) {
        // Filter path down to nodes placed on THIS floorplan (preserving hop order)
        const placedHops = pulse.path.filter((ieee) => Boolean(localPlacements[ieee]));
        if (placedHops.length < 2) continue;
        const hops = placedHops.length - 1;
        const totalDur = hops * pulse.hopDurationMs;
        const elapsed = now - pulse.startedAt;
        if (elapsed > totalDur + 350) continue;
        alive.push(pulse);

        const hopIdx = Math.min(hops - 1, Math.floor(elapsed / pulse.hopDurationMs));
        const hopT = Math.min(1, (elapsed - hopIdx * pulse.hopDurationMs) / pulse.hopDurationMs);
        const pa = toPx(placedHops[hopIdx]);
        const pb = toPx(placedHops[hopIdx + 1]);
        if (pa && pb && elapsed <= totalDur) {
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
        }

        // Ripples on relay pins
        for (let rIdx = 0; rIdx <= hopIdx + 1 && rIdx < placedHops.length; rIdx++) {
          const since = elapsed - rIdx * pulse.hopDurationMs;
          if (since >= 0 && since < 500) {
            const rp = toPx(placedHops[rIdx]);
            if (rp) {
              const p = since / 500;
              ctx.save();
              ctx.beginPath();
              ctx.arc(rp.x, rp.y, 12 + p * 28, 0, Math.PI * 2);
              ctx.strokeStyle = pulse.color;
              ctx.globalAlpha = (1 - p) * 0.85;
              ctx.lineWidth = 2.4;
              ctx.stroke();
              ctx.restore();
            }
          }
        }
      }
      pulsesRef.current = alive;

      // 5. Draw Placed Device Pins (protocol-coded: Zigbee Cyan, Thread Teal, Matter Wi-Fi Fuchsia)
      const wave = (Math.sin(now / 360) + 1) / 2;
      for (const [ieee] of Object.entries(localPlacements)) {
        const d = deviceMap.get(ieee);
        const pos = toPx(ieee);
        if (!d || !pos) continue;
        if (protocolFilter !== 'all' && (d.protocol || 'zigbee') !== protocolFilter) continue;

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
        const r = (isHub ? 16 : isRouter ? 11.5 : 9.5) * nodeScale;

        ctx.save();
        if (isOffline) {
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, r + 5 + wave * 5, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(244, 63, 94, ${0.4 + wave * 0.45})`;
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        if (isSelected) {
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, r + 6, 0, Math.PI * 2);
          ctx.strokeStyle = '#67e8f9';
          ctx.lineWidth = 2.5;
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
        ctx.lineWidth = isHub ? 3 : 2.2;
        ctx.shadowColor = stroke;
        ctx.shadowBlur = 10;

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
        ctx.font = `700 ${Math.round(8.5 * nodeScale)}px JetBrains Mono, monospace`;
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

        if (showLabels || isSelected) {
          const label = d.name.length > 20 ? d.name.slice(0, 19) + '…' : d.name;
          ctx.font = '600 10.5px Inter, sans-serif';
          const tw = ctx.measureText(label).width;
          const ly = pos.y + r + 11;
          ctx.fillStyle = 'rgba(6, 10, 20, 0.85)';
          ctx.beginPath();
          ctx.roundRect(pos.x - tw / 2 - 5, ly - 7, tw + 10, 15, 4);
          ctx.fill();
          ctx.fillStyle = isOffline ? '#fda4af' : '#f1f5f9';
          ctx.fillText(label, pos.x, ly + 0.5);
        }

        ctx.restore();
      }

      ctx.restore();
      raf = requestAnimationFrame(render);
    };

    raf = requestAnimationFrame(render);
    return () => cancelAnimationFrame(raf);
  }, [
    activeFp,
    imgLoaded,
    localPlacements,
    devices,
    links,
    selectedIeee,
    showHeatmap,
    showLinks,
    showLabels,
    bgBrightness,
    nodeScale,
    protocolFilter,
    deviceMap,
  ]);

  // Pointer & Drag-Drop Handlers
  const hitPlacedNode = (sx: number, sy: number): string | null => {
    const stage = stageRef.current;
    if (!stage || !activeFp) return null;
    const rect = getImageRect(stage.clientWidth, stage.clientHeight);
    let best: string | null = null;
    let bestD = 20 * nodeScale;
    for (const [ieee, p] of Object.entries(localPlacements)) {
      const px = rect.x + p.x * rect.w;
      const py = rect.y + p.y * rect.h;
      const dist = Math.hypot(px - sx, py - sy);
      if (dist < bestD) {
        bestD = dist;
        best = ieee;
      }
    }
    return best;
  };

  const toNormalized = (sx: number, sy: number) => {
    const stage = stageRef.current;
    if (!stage) return null;
    const rect = getImageRect(stage.clientWidth, stage.clientHeight);
    const nx = (sx - rect.x) / rect.w;
    const ny = (sy - rect.y) / rect.h;
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return null;
    return { x: nx, y: ny };
  };

  const onCanvasPointerDown = async (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!activeFp) return;
    const bounds = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - bounds.left;
    const sy = e.clientY - bounds.top;

    // Click-to-place mode
    if (placingIeee && editMode) {
      const norm = toNormalized(sx, sy);
      if (norm) {
        setLocalPlacements((prev) => ({ ...prev, [placingIeee]: norm }));
        await api.upsertPlacement(activeFp.id, placingIeee, norm.x, norm.y);
        onSelectDevice(placingIeee);
        setPlacingIeee(null);
        onFloorplansChanged();
      }
      return;
    }

    const hit = hitPlacedNode(sx, sy);
    if (hit) {
      if (editMode) {
        draggingRef.current = { ieee: hit, moved: false };
        e.currentTarget.setPointerCapture(e.pointerId);
      } else {
        onSelectDevice(hit);
      }
    } else {
      onSelectDevice(null);
    }
  };

  const onCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = draggingRef.current;
    if (!drag || !activeFp) return;
    const bounds = e.currentTarget.getBoundingClientRect();
    const norm = toNormalized(e.clientX - bounds.left, e.clientY - bounds.top);
    if (!norm) return;
    drag.moved = true;
    setLocalPlacements((prev) => ({ ...prev, [drag.ieee]: norm }));
  };

  const onCanvasPointerUp = async (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = draggingRef.current;
    draggingRef.current = null;
    if (!drag || !activeFp) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    if (!drag.moved) {
      onSelectDevice(drag.ieee);
    } else {
      const pos = localPlacements[drag.ieee];
      if (pos) {
        await api.upsertPlacement(activeFp.id, drag.ieee, pos.x, pos.y);
        onFloorplansChanged();
      }
    }
  };

  const onDropDevice = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!activeFp || !editMode) return;
    const ieee = e.dataTransfer.getData('text/plain');
    if (!ieee) return;
    const bounds = e.currentTarget.getBoundingClientRect();
    const norm = toNormalized(e.clientX - bounds.left, e.clientY - bounds.top);
    if (!norm) return;
    setLocalPlacements((prev) => ({ ...prev, [ieee]: norm }));
    await api.upsertPlacement(activeFp.id, ieee, norm.x, norm.y);
    onSelectDevice(ieee);
    onFloorplansChanged();
  };

  const handleUploadSubmit = async (file: File) => {
    setUploading(true);
    setUploadError(null);
    try {
      const name = uploadName.trim() || file.name.replace(/\.[^.]+$/, '') || 'Floorplan';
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

  const handleDeleteFloorplan = async () => {
    if (!activeFp) return;
    if (!window.confirm(`Delete floorplan "${activeFp.name}" and its device pins?`)) return;
    await api.deleteFloorplan(activeFp.id);
    onFloorplansChanged();
  };

  const handleExportPng = () => {
    const canvas = canvasRef.current;
    if (!canvas || !activeFp) return;
    const link = document.createElement('a');
    link.download = `zigbee-atlas-${activeFp.name.toLowerCase().replace(/\s+/g, '-')}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
  };

  const placedSet = useMemo(() => new Set(Object.keys(localPlacements)), [localPlacements]);
  const sidebarDevices = useMemo(() => {
    const q = search.trim().toLowerCase();
    return devices
      .filter((d) => {
        if (!q) return true;
        return `${d.name} ${d.area_name || ''} ${d.model}`.toLowerCase().includes(q);
      })
      .sort((a, b) => {
        const pa = placedSet.has(a.ieee) ? 1 : 0;
        const pb = placedSet.has(b.ieee) ? 1 : 0;
        if (pa !== pb) return pa - pb;
        return a.name.localeCompare(b.name);
      });
  }, [devices, search, placedSet]);

  return (
    <div className="flex flex-1 h-full overflow-hidden">
      {/* Left Device Placement Drawer */}
      <aside className="w-72 shrink-0 border-r border-slate-800/80 bg-[#080e1c] flex flex-col">
        <div className="p-3 border-b border-slate-800/80 space-y-2">
          <div className="flex items-center justify-between">
            <div className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
              <Layers className="w-4 h-4 text-cyan-400" />
              <span>Floorplans</span>
            </div>
            <button
              onClick={() => setShowUploadModal(true)}
              className="flex items-center gap-1 px-2 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 border border-cyan-500/40 text-[11px] font-medium"
            >
              <ImagePlus className="w-3.5 h-3.5" />
              Upload
            </button>
          </div>

          {floorplans.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {floorplans.map((fp) => (
                <button
                  key={fp.id}
                  onClick={() => setActiveId(fp.id)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium transition truncate max-w-[140px] ${
                    fp.id === activeId
                      ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/40'
                      : 'bg-slate-900 text-slate-400 hover:text-slate-200 border border-slate-800'
                  }`}
                >
                  {fp.name}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Device List for Drag & Drop */}
        <div className="p-3 border-b border-slate-800/80">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
              Devices ({placedSet.size}/{devices.length} placed)
            </span>
          </div>
          <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800">
            <Search className="w-3.5 h-3.5 text-slate-500" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter devices…"
              className="bg-transparent text-xs text-slate-100 placeholder-slate-500 outline-none w-full"
            />
          </div>
          {activeFp && editMode && (
            <p className="mt-2 text-[11px] text-slate-400">
              Drag any device onto your image, or click <MapPin className="w-3 h-3 inline text-cyan-400" /> then click the map.
            </p>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {sidebarDevices.map((d) => {
            const placed = placedSet.has(d.ieee);
            const isPlacing = placingIeee === d.ieee;
            return (
              <div
                key={d.ieee}
                draggable={Boolean(activeFp && editMode)}
                onDragStart={(e) => e.dataTransfer.setData('text/plain', d.ieee)}
                onClick={() => onSelectDevice(d.ieee)}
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
                        : d.device_type === 'Coordinator'
                          ? 'bg-cyan-400'
                          : d.device_type === 'Router'
                            ? 'bg-emerald-400'
                            : 'bg-violet-400'
                    }`}
                  />
                  <div className="truncate">
                    <div className="font-medium truncate">{d.name}</div>
                    <div className="text-[10px] text-slate-500 truncate flex items-center gap-1">
                      <span className={`px-1 rounded border text-[9px] font-mono ${protocolStyle(d.protocol).badge}`}>
                        {protocolStyle(d.protocol).short}
                      </span>
                      <span>{d.area_name || d.device_type}</span>
                    </div>
                  </div>
                </div>

                {activeFp && editMode && (
                  <div className="flex items-center gap-1 shrink-0">
                    {placed ? (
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
                        title="Click then tap floorplan to place"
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

      {/* Main Floorplan Stage */}
      <div
        ref={stageRef}
        onDragOver={(e) => e.preventDefault()}
        onDrop={onDropDevice}
        className="relative flex-1 h-full atlas-grid-bg overflow-hidden flex items-center justify-center"
      >
        {activeFp ? (
          <>
            <canvas
              ref={canvasRef}
              onPointerDown={onCanvasPointerDown}
              onPointerMove={onCanvasPointerMove}
              onPointerUp={onCanvasPointerUp}
              className={`w-full h-full block ${placingIeee ? 'cursor-crosshair' : editMode ? 'cursor-grab' : 'cursor-pointer'}`}
            />

            {/* Top Floating Controls */}
            <div className="absolute top-3 left-3 right-3 flex flex-wrap items-center justify-between gap-2 pointer-events-none z-10">
              <div className="glass-panel rounded-xl p-1 flex flex-wrap items-center gap-1 pointer-events-auto">
                <button
                  onClick={() => setEditMode((v) => !v)}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition ${
                    editMode
                      ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40'
                      : 'bg-slate-800/80 text-slate-300 border border-slate-700'
                  }`}
                >
                  {editMode ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                  {editMode ? 'Edit Pins' : 'Locked'}
                </button>

                <button
                  onClick={() => setShowHeatmap((v) => !v)}
                  className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition ${
                    showHeatmap ? 'bg-emerald-500/20 text-emerald-200' : 'text-slate-400'
                  }`}
                  title="Toggle RF signal coverage heatmap"
                >
                  <Flame className="w-3.5 h-3.5" />
                  RF Heatmap
                </button>

                <button
                  onClick={() => setShowLinks((v) => !v)}
                  className={`px-2.5 py-1 rounded-lg text-xs transition ${
                    showLinks ? 'bg-slate-700/80 text-slate-100' : 'text-slate-400'
                  }`}
                >
                  Links
                </button>

                <button
                  onClick={() => setShowLabels((v) => !v)}
                  className={`px-2.5 py-1 rounded-lg text-xs transition ${
                    showLabels ? 'bg-slate-700/80 text-slate-100' : 'text-slate-400'
                  }`}
                >
                  Labels
                </button>

                <button
                  onClick={() => setAnimateTraffic((v) => !v)}
                  className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs transition ${
                    animateTraffic ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400'
                  }`}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Live Flow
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

              <div className="glass-panel rounded-xl px-3 py-1.5 flex items-center gap-3 pointer-events-auto text-[11px] text-slate-300">
                <label className="flex items-center gap-1.5">
                  <span>Dim</span>
                  <input
                    type="range"
                    min={20}
                    max={110}
                    value={bgBrightness}
                    onChange={(e) => setBgBrightness(Number(e.target.value))}
                    className="w-16 accent-cyan-400"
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
                    className="w-14 accent-cyan-400"
                  />
                </label>
                <button
                  onClick={handleExportPng}
                  className="flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
                  title="Download floorplan + Zigbee mesh as PNG"
                >
                  <Download className="w-3.5 h-3.5" />
                  PNG
                </button>
                <button
                  onClick={handleDeleteFloorplan}
                  className="p-1 rounded-lg hover:bg-rose-500/20 text-slate-400 hover:text-rose-300"
                  title="Delete this floorplan"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {placingIeee && (
              <div className="absolute bottom-4 left-1/2 -translate-x-1/2 glass-panel border-cyan-400/60 bg-cyan-950/80 px-4 py-2 rounded-full text-xs text-cyan-100 flex items-center gap-2 z-20 shadow-xl">
                <MapPin className="w-4 h-4 text-cyan-300 animate-bounce" />
                <span>
                  Click anywhere on the floorplan to place <b>{deviceMap.get(placingIeee)?.name}</b>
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
        ) : (
          /* Empty State: Invite User to Upload Their Floorplan */
          <div className="glass-panel rounded-2xl p-8 max-w-md text-center space-y-4 shadow-2xl">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-gradient-to-br from-cyan-500/25 to-violet-500/25 border border-cyan-500/40 flex items-center justify-center">
              <Upload className="w-7 h-7 text-cyan-300" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-100">Create Your Custom Floorplan Overlay</h2>
              <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
                Upload a photo, blueprint, or room plan of your home (PNG, JPG, WebP, or SVG).
                Drag your Zigbee devices onto their real-world spots to visualize RF signal heatmaps
                and live glowing packets traveling between rooms!
              </p>
            </div>
            <button
              onClick={() => setShowUploadModal(true)}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-cyan-500 to-sky-500 hover:from-cyan-400 hover:to-sky-400 text-slate-950 font-semibold text-xs shadow-lg shadow-cyan-500/25 transition"
            >
              <ImagePlus className="w-4 h-4" />
              Upload Your First Floorplan
            </button>
          </div>
        )}
      </div>

      {/* Upload Modal */}
      {showUploadModal && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="glass-panel rounded-2xl p-6 w-full max-w-md space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-100">Upload Floorplan Image</h3>
              <button
                onClick={() => setShowUploadModal(false)}
                className="p-1 rounded-lg hover:bg-slate-800 text-slate-400"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs text-slate-400 mb-1">Floor / Area Name</label>
                <input
                  type="text"
                  value={uploadName}
                  onChange={(e) => setUploadName(e.target.value)}
                  placeholder="e.g. Ground Floor, Upstairs, Yard & Sauna"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-slate-100 outline-none focus:border-cyan-400"
                />
              </div>

              <div
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-slate-700 hover:border-cyan-400/60 rounded-xl p-6 text-center cursor-pointer transition bg-slate-900/50"
              >
                <Upload className="w-6 h-6 text-cyan-400 mx-auto mb-2" />
                <div className="text-xs font-medium text-slate-200">
                  {uploading ? 'Uploading…' : 'Click to choose PNG, JPG, WebP, or SVG'}
                </div>
                <div className="text-[11px] text-slate-500 mt-1">Up to 20 MB · Stored persistently</div>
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
    </div>
  );
};
