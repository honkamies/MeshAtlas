import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Compass,
  Crosshair,
  Eye,
  EyeOff,
  Filter,
  GitBranch,
  Maximize2,
  Orbit,
  Search,
  Sparkles,
  ZapOff,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { lqiColor, protocolStyle } from '../api';
import type {
  MeshLink,
  OutageSimulationResult,
  ProtocolFilter,
  TrafficPacket,
  ZigbeeDevice,
} from '../types';

type LayoutMode = 'force' | 'radial' | 'hierarchy';
type FilterMode = 'all' | 'routers' | 'end' | 'offline' | 'weak' | 'spof';

interface SimNode {
  ieee: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  pinned?: boolean;
}

interface ActivePulse {
  id: string;
  path: string[];
  color: string;
  startedAt: number;
  hopDurationMs: number;
  summary: string;
}

interface TopologyCanvasProps {
  devices: ZigbeeDevice[];
  links: MeshLink[];
  selectedIeee: string | null;
  onSelectDevice: (ieee: string | null) => void;
  latestPacket: TrafficPacket | null;
  simulatedOffline: string[];
  simulationResult: OutageSimulationResult | null;
  onClearSimulation: () => void;
}

export const TopologyCanvas: React.FC<TopologyCanvasProps> = ({
  devices,
  links,
  selectedIeee,
  onSelectDevice,
  latestPacket,
  simulatedOffline,
  simulationResult,
  onClearSimulation,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [layout, setLayout] = useState<LayoutMode>('force');
  const [filter, setFilter] = useState<FilterMode>('all');
  const [protocolFilter, setProtocolFilter] = useState<ProtocolFilter>('all');
  const [search, setSearch] = useState('');
  const [showLabels, setShowLabels] = useState(true);
  const [showLqiBadges, setShowLqiBadges] = useState(false);
  const [activeRoutesOnly, setActiveRoutesOnly] = useState(false);
  const [animateTraffic, setAnimateTraffic] = useState(true);
  const [hoveredIeee, setHoveredIeee] = useState<string | null>(null);

  // Camera & simulation refs (mutated inside animation loop for 60fps smoothness)
  const nodesRef = useRef<Map<string, SimNode>>(new Map());
  const camRef = useRef({ x: 0, y: 0, zoom: 1 });
  const dragRef = useRef<{
    type: 'pan' | 'node' | null;
    ieee?: string;
    startX: number;
    startY: number;
    camStartX: number;
    camStartY: number;
    moved: boolean;
  }>({ type: null, startX: 0, startY: 0, camStartX: 0, camStartY: 0, moved: false });

  const pulsesRef = useRef<ActivePulse[]>([]);
  const hoveredRef = useRef<string | null>(null);
  hoveredRef.current = hoveredIeee;

  const deviceMap = useMemo(() => {
    const m = new Map<string, ZigbeeDevice>();
    for (const d of devices) m.set(d.ieee, d);
    return m;
  }, [devices]);

  const filteredSet = useMemo(() => {
    const q = search.trim().toLowerCase();
    const s = new Set<string>();
    for (const d of devices) {
      if (protocolFilter !== 'all' && (d.protocol || 'zigbee') !== protocolFilter) continue;
      if (q) {
        const hay = `${d.name} ${d.ieee} ${d.manufacturer} ${d.model} ${d.area_name || ''} ${d.protocol || 'zigbee'}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      const isHub = d.device_type === 'Coordinator' || d.device_type === 'BorderRouter' || d.device_type === 'MatterHub';
      if (filter === 'routers' && d.device_type !== 'Router' && !isHub) continue;
      if (filter === 'end' && d.device_type !== 'EndDevice' && !isHub) continue;
      if (filter === 'offline' && d.available && !d.is_missing) continue;
      if (filter === 'weak' && !(d.lqi !== null && d.lqi !== undefined && d.lqi > 0 && d.lqi < 90)) continue;
      if (filter === 'spof' && !d.is_spof && !isHub) continue;
      s.add(d.ieee);
    }
    return s;
  }, [devices, search, filter, protocolFilter]);

  const simulatedSet = useMemo(() => new Set(simulatedOffline), [simulatedOffline]);
  const orphanedSet = useMemo(
    () => new Set((simulationResult?.orphaned_devices || []).map((o) => o.ieee)),
    [simulationResult]
  );
  const reroutedMap = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const r of simulationResult?.rerouted_devices || []) {
      m.set(r.ieee, r.new_path_ieees);
    }
    return m;
  }, [simulationResult]);

  // Spawn glowing animated packet whenever a live mesh packet arrives
  useEffect(() => {
    if (!latestPacket || !animateTraffic || latestPacket.path.length < 2) return;
    const color =
      latestPacket.direction === 'failure'
        ? '#fb7185'
        : latestPacket.protocol === 'thread'
          ? '#2dd4bf'
          : latestPacket.protocol === 'matter_wifi'
            ? '#e879f9'
            : latestPacket.direction === 'downlink'
              ? '#c084fc'
              : latestPacket.direction === 'event'
                ? '#fbbf24'
                : '#22d3ee';
    pulsesRef.current.push({
      id: latestPacket.id,
      path: latestPacket.path,
      color,
      startedAt: performance.now(),
      hopDurationMs: 560,
      summary: latestPacket.summary,
    });
    if (pulsesRef.current.length > 40) {
      pulsesRef.current.splice(0, pulsesRef.current.length - 40);
    }
  }, [latestPacket, animateTraffic]);

  // Compute deterministic target positions for Radial / Hierarchy and seed Force layout
  const applyLayoutPositions = (mode: LayoutMode, resetAll = false) => {
    const map = nodesRef.current;
    const coord = devices.find((d) => d.device_type === 'Coordinator');
    const routers = devices.filter((d) => d.device_type === 'Router');
    const ends = devices.filter((d) => d.device_type !== 'Coordinator' && d.device_type !== 'Router');

    if (mode === 'radial') {
      const byHop = new Map<number, ZigbeeDevice[]>();
      for (const d of devices) {
        const h = d.device_type === 'Coordinator' ? 0 : d.hop_count && d.hop_count > 0 ? d.hop_count : 3;
        const arr = byHop.get(h) || [];
        arr.push(d);
        byHop.set(h, arr);
      }
      for (const [hop, group] of byHop.entries()) {
        group.sort((a, b) => a.name.localeCompare(b.name));
        const r = hop === 0 ? 0 : 140 + (hop - 1) * 145;
        group.forEach((d, idx) => {
          const angle = (idx / Math.max(1, group.length)) * Math.PI * 2 - Math.PI / 2;
          map.set(d.ieee, {
            ieee: d.ieee,
            x: Math.cos(angle) * r,
            y: Math.sin(angle) * r,
            vx: 0,
            vy: 0,
          });
        });
      }
      return;
    }

    if (mode === 'hierarchy') {
      const placeRow = (list: ZigbeeDevice[], y: number, spacing: number) => {
        list.sort((a, b) => a.name.localeCompare(b.name));
        const totalW = (list.length - 1) * spacing;
        list.forEach((d, i) => {
          map.set(d.ieee, {
            ieee: d.ieee,
            x: -totalW / 2 + i * spacing,
            y,
            vx: 0,
            vy: 0,
          });
        });
      };
      if (coord) map.set(coord.ieee, { ieee: coord.ieee, x: 0, y: -260, vx: 0, vy: 0 });
      // Split routers into two neat staggered rows if many
      const half = Math.ceil(routers.length / 2);
      placeRow(routers.slice(0, half), -80, 95);
      if (routers.length > half) placeRow(routers.slice(half), 75, 95);
      placeRow(ends, 255, 88);
      return;
    }

    // Force layout: preserve existing coordinates unless resetAll (position Thread & Matter hubs neatly beside Zigbee)
    devices.forEach((d, idx) => {
      if (!resetAll && map.has(d.ieee)) return;
      if (d.device_type === 'Coordinator') {
        map.set(d.ieee, { ieee: d.ieee, x: 0, y: 0, vx: 0, vy: 0, pinned: true });
      } else if (d.device_type === 'BorderRouter') {
        map.set(d.ieee, { ieee: d.ieee, x: 420, y: -150, vx: 0, vy: 0, pinned: true });
      } else if (d.device_type === 'MatterHub') {
        map.set(d.ieee, { ieee: d.ieee, x: 420, y: 170, vx: 0, vy: 0, pinned: true });
      } else {
        const cx = d.protocol === 'thread' ? 420 : d.protocol === 'matter_wifi' ? 420 : 0;
        const cy = d.protocol === 'thread' ? -150 : d.protocol === 'matter_wifi' ? 170 : 0;
        const ring = d.protocol !== 'zigbee' ? 130 : d.device_type === 'Router' ? 190 : 340;
        const angle = (idx / Math.max(1, devices.length)) * Math.PI * 2;
        const jitter = ((idx * 37) % 60) - 30;
        map.set(d.ieee, {
          ieee: d.ieee,
          x: cx + Math.cos(angle) * (ring + jitter),
          y: cy + Math.sin(angle) * (ring + jitter),
          vx: 0,
          vy: 0,
        });
      }
    });
  };

  useEffect(() => {
    applyLayoutPositions(layout, layout !== 'force');
  }, [devices, layout]);

  const fitView = () => {
    const canvas = canvasRef.current;
    if (!canvas || nodesRef.current.size === 0) return;
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity;
    nodesRef.current.forEach((n) => {
      if (!filteredSet.has(n.ieee)) return;
      minX = Math.min(minX, n.x);
      maxX = Math.max(maxX, n.x);
      minY = Math.min(minY, n.y);
      maxY = Math.max(maxY, n.y);
    });
    if (!isFinite(minX)) return;
    const w = canvas.clientWidth || 900;
    const h = canvas.clientHeight || 600;
    const spanX = Math.max(240, maxX - minX + 180);
    const spanY = Math.max(240, maxY - minY + 180);
    const zoom = Math.max(0.28, Math.min(1.6, Math.min(w / spanX, h / spanY)));
    camRef.current = {
      x: -(minX + maxX) / 2,
      y: -(minY + maxY) / 2,
      zoom,
    };
  };

  useEffect(() => {
    const t = setTimeout(fitView, 250);
    return () => clearTimeout(t);
  }, [layout, devices.length]);

  // Coordinate conversions
  const screenToWorld = (sx: number, sy: number) => {
    const canvas = canvasRef.current;
    const w = canvas?.clientWidth || 1;
    const h = canvas?.clientHeight || 1;
    const cam = camRef.current;
    return {
      x: (sx - w / 2) / cam.zoom - cam.x,
      y: (sy - h / 2) / cam.zoom - cam.y,
    };
  };

  const findNodeAt = (sx: number, sy: number): string | null => {
    const { x, y } = screenToWorld(sx, sy);
    let best: string | null = null;
    let bestDist = 24 / Math.max(0.5, camRef.current.zoom);
    nodesRef.current.forEach((n, ieee) => {
      if (!filteredSet.has(ieee)) return;
      const d = Math.hypot(n.x - x, n.y - y);
      if (d < bestDist) {
        bestDist = d;
        best = ieee;
      }
    });
    return best;
  };

  // Main 60fps render & gentle force-physics loop
  useEffect(() => {
    let raf = 0;

    const tick = (now: number) => {
      const canvas = canvasRef.current;
      const container = containerRef.current;
      if (!canvas || !container) {
        raf = requestAnimationFrame(tick);
        return;
      }

      const dpr = window.devicePixelRatio || 1;
      const cw = container.clientWidth;
      const ch = container.clientHeight;
      if (canvas.width !== Math.floor(cw * dpr) || canvas.height !== Math.floor(ch * dpr)) {
        canvas.width = Math.floor(cw * dpr);
        canvas.height = Math.floor(ch * dpr);
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        raf = requestAnimationFrame(tick);
        return;
      }

      // 1. Force-directed physics step (gentle, silky)
      if (layout === 'force') {
        const arr = Array.from(nodesRef.current.values());
        // Repulsion
        for (let i = 0; i < arr.length; i++) {
          const a = arr[i];
          for (let j = i + 1; j < arr.length; j++) {
            const b = arr[j];
            let dx = b.x - a.x;
            let dy = b.y - a.y;
            let distSq = dx * dx + dy * dy;
            if (distSq < 1) {
              dx = 1;
              dy = 0.5;
              distSq = 1.25;
            }
            const dist = Math.sqrt(distSq);
            if (dist < 420) {
              const force = 2900 / (distSq + 160);
              const fx = (dx / dist) * force;
              const fy = (dy / dist) * force;
              if (!a.pinned) {
                a.vx -= fx;
                a.vy -= fy;
              }
              if (!b.pinned) {
                b.vx += fx;
                b.vy += fy;
              }
            }
          }
        }
        // Spring attraction along links
        for (const lk of links) {
          const a = nodesRef.current.get(lk.source);
          const b = nodesRef.current.get(lk.target);
          if (!a || !b) continue;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.max(1, Math.hypot(dx, dy));
          const ideal = lk.is_active_route ? 125 : lk.relationship === 'Parent-Child' ? 140 : 195;
          const k = lk.is_active_route ? 0.012 : 0.0045;
          const diff = (dist - ideal) * k;
          const fx = (dx / dist) * diff;
          const fy = (dy / dist) * diff;
          if (!a.pinned) {
            a.vx += fx;
            a.vy += fy;
          }
          if (!b.pinned) {
            b.vx -= fx;
            b.vy -= fy;
          }
        }
        // Gentle centering gravity + damping
        for (const n of arr) {
          if (n.pinned) continue;
          n.vx += -n.x * 0.00055;
          n.vy += -n.y * 0.00055;
          n.vx *= 0.84;
          n.vy *= 0.84;
          n.x += Math.max(-14, Math.min(14, n.vx));
          n.y += Math.max(-14, Math.min(14, n.vy));
        }
      }

      // 2. Render frame
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, cw, ch);

      const cam = camRef.current;
      ctx.translate(cw / 2, ch / 2);
      ctx.scale(cam.zoom, cam.zoom);
      ctx.translate(cam.x, cam.y);

      // Draw subtle radial guides in Radial layout
      if (layout === 'radial') {
        ctx.save();
        for (let hop = 1; hop <= 4; hop++) {
          const r = 140 + (hop - 1) * 145;
          ctx.beginPath();
          ctx.arc(0, 0, r, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.12)';
          ctx.lineWidth = 1 / cam.zoom;
          ctx.setLineDash([6 / cam.zoom, 6 / cam.zoom]);
          ctx.stroke();
          ctx.fillStyle = 'rgba(148, 163, 184, 0.45)';
          ctx.font = `${11 / cam.zoom}px JetBrains Mono, monospace`;
          ctx.fillText(`${hop} hop${hop > 1 ? 's' : ''}`, 8, -r + 14 / cam.zoom);
        }
        ctx.restore();
      }

      // Selected device route set for highlighting
      const selectedDev = selectedIeee ? deviceMap.get(selectedIeee) : undefined;
      const routeEdgeSet = new Set<string>();
      const routeNodeSet = new Set<string>();
      if (selectedDev && selectedDev.route_path.length >= 2) {
        selectedDev.route_path.forEach((p) => routeNodeSet.add(p));
        for (let i = 0; i < selectedDev.route_path.length - 1; i++) {
          const a = selectedDev.route_path[i];
          const b = selectedDev.route_path[i + 1];
          routeEdgeSet.add(a < b ? `${a}--${b}` : `${b}--${a}`);
        }
      }

      // Rerouted edges during simulation
      const rerouteEdgeSet = new Set<string>();
      reroutedMap.forEach((path) => {
        for (let i = 0; i < path.length - 1; i++) {
          const a = path[i];
          const b = path[i + 1];
          rerouteEdgeSet.add(a < b ? `${a}--${b}` : `${b}--${a}`);
        }
      });

      // Draw Links
      for (const lk of links) {
        if (!filteredSet.has(lk.source) || !filteredSet.has(lk.target)) continue;
        if (activeRoutesOnly && !lk.is_active_route && !routeEdgeSet.has(lk.id)) continue;
        const a = nodesRef.current.get(lk.source);
        const b = nodesRef.current.get(lk.target);
        if (!a || !b) continue;

        const isSimBroken = simulatedSet.has(lk.source) || simulatedSet.has(lk.target);
        const isSelectedRoute = routeEdgeSet.has(lk.id);
        const isRerouted = rerouteEdgeSet.has(lk.id);
        const dimmed = selectedIeee && !isSelectedRoute && lk.source !== selectedIeee && lk.target !== selectedIeee;

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);

        if (isSimBroken || lk.is_broken) {
          ctx.strokeStyle = 'rgba(244, 63, 94, 0.35)';
          ctx.lineWidth = 1.4;
          ctx.setLineDash([5, 5]);
        } else if (isSelectedRoute) {
          ctx.strokeStyle = '#22d3ee';
          ctx.lineWidth = 3.2;
          ctx.shadowColor = '#22d3ee';
          ctx.shadowBlur = 12;
        } else if (isRerouted) {
          ctx.strokeStyle = '#fbbf24';
          ctx.lineWidth = 2.6;
          ctx.shadowColor = '#fbbf24';
          ctx.shadowBlur = 10;
        } else {
          const base =
            lk.protocol === 'thread'
              ? '#2dd4bf'
              : lk.protocol === 'matter_wifi'
                ? '#e879f9'
                : lqiColor(lk.lqi);
          ctx.strokeStyle = base;
          ctx.globalAlpha = dimmed ? 0.1 : lk.protocol !== 'zigbee' ? 0.72 : lk.is_active_route ? 0.62 : 0.25;
          ctx.lineWidth = lk.is_active_route ? 2.0 : Math.max(0.8, (lk.lqi / 255) * 1.8);
          if (lk.protocol === 'thread') ctx.setLineDash([7, 3]);
          else if (lk.protocol === 'matter_wifi') ctx.setLineDash([2, 4]);
          else if (lk.is_weak) ctx.setLineDash([4, 4]);
        }
        ctx.stroke();

        // LQI badge on selected route or when LQI badges toggled on
        if ((isSelectedRoute || showLqiBadges) && !dimmed && lk.lqi > 0) {
          const mx = (a.x + b.x) / 2;
          const my = (a.y + b.y) / 2;
          ctx.setLineDash([]);
          ctx.shadowBlur = 0;
          ctx.globalAlpha = 0.92;
          ctx.fillStyle = '#0b1224';
          ctx.strokeStyle = lqiColor(lk.lqi);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(mx - 15, my - 8, 30, 16, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#e2e8f0';
          ctx.font = '600 9px JetBrains Mono, monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(lk.lqi), mx, my);
        }
        ctx.restore();
      }

      // Animated directional chevron flow along selected device's route
      if (selectedDev && selectedDev.route_path.length >= 2) {
        const phase = (now % 1400) / 1400;
        for (let i = 0; i < selectedDev.route_path.length - 1; i++) {
          const aIeee = selectedDev.route_path[i];
          const bIeee = selectedDev.route_path[i + 1];
          if (!filteredSet.has(aIeee) || !filteredSet.has(bIeee)) continue;
          const a = nodesRef.current.get(aIeee);
          const b = nodesRef.current.get(bIeee);
          if (!a || !b) continue;
          const px = a.x + (b.x - a.x) * phase;
          const py = a.y + (b.y - a.y) * phase;
          ctx.save();
          ctx.beginPath();
          ctx.arc(px, py, 4.2, 0, Math.PI * 2);
          ctx.fillStyle = '#67e8f9';
          ctx.shadowColor = '#22d3ee';
          ctx.shadowBlur = 14;
          ctx.fill();
          ctx.restore();
        }
      }

      // Draw Live Traffic Packet Pulses (comet + hop ripples) — only for visible nodes/links
      const alivePulses: ActivePulse[] = [];
      for (const pulse of pulsesRef.current) {
        const hops = pulse.path.length - 1;
        const totalDur = hops * pulse.hopDurationMs;
        const elapsed = now - pulse.startedAt;
        if (elapsed > totalDur + 350) continue;
        alivePulses.push(pulse);

        const hopIdx = Math.min(hops - 1, Math.floor(elapsed / pulse.hopDurationMs));
        const hopT = Math.min(1, (elapsed - hopIdx * pulse.hopDurationMs) / pulse.hopDurationMs);
        const fromIeee = pulse.path[hopIdx];
        const toIeee = pulse.path[hopIdx + 1];
        const fromN = filteredSet.has(fromIeee) ? nodesRef.current.get(fromIeee) : undefined;
        const toN = filteredSet.has(toIeee) ? nodesRef.current.get(toIeee) : undefined;

        if (fromN && toN && elapsed <= totalDur) {
          const px = fromN.x + (toN.x - fromN.x) * hopT;
          const py = fromN.y + (toN.y - fromN.y) * hopT;
          const tailT = Math.max(0, hopT - 0.28);
          const tx = fromN.x + (toN.x - fromN.x) * tailT;
          const ty = fromN.y + (toN.y - fromN.y) * tailT;

          ctx.save();
          // Illuminated comet tail
          const grad = ctx.createLinearGradient(tx, ty, px, py);
          grad.addColorStop(0, 'rgba(34,211,238,0)');
          grad.addColorStop(1, pulse.color);
          ctx.strokeStyle = grad;
          ctx.lineWidth = 4;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(tx, ty);
          ctx.lineTo(px, py);
          ctx.stroke();

          // Glowing head
          ctx.beginPath();
          ctx.arc(px, py, 5.2, 0, Math.PI * 2);
          ctx.fillStyle = '#ffffff';
          ctx.shadowColor = pulse.color;
          ctx.shadowBlur = 18;
          ctx.fill();
          ctx.restore();
        }

        // Expanding ripple on reached relay nodes (only if node + an adjacent hop in this pulse are visible)
        for (let rIdx = 0; rIdx <= hopIdx + 1 && rIdx < pulse.path.length; rIdx++) {
          const rIeee = pulse.path[rIdx];
          if (!filteredSet.has(rIeee)) continue;
          const hasVisibleNeighbor =
            (rIdx > 0 && filteredSet.has(pulse.path[rIdx - 1])) ||
            (rIdx < pulse.path.length - 1 && filteredSet.has(pulse.path[rIdx + 1]));
          if (!hasVisibleNeighbor) continue;
          const arriveTime = rIdx * pulse.hopDurationMs;
          const since = elapsed - arriveTime;
          if (since >= 0 && since < 480) {
            const rn = nodesRef.current.get(rIeee);
            if (rn) {
              const p = since / 480;
              ctx.save();
              ctx.beginPath();
              ctx.arc(rn.x, rn.y, 14 + p * 26, 0, Math.PI * 2);
              ctx.strokeStyle = pulse.color;
              ctx.globalAlpha = (1 - p) * 0.85;
              ctx.lineWidth = 2.2;
              ctx.stroke();
              ctx.restore();
            }
          }
        }
      }
      pulsesRef.current = alivePulses;

      // Draw Nodes
      const pulseWave = (Math.sin(now / 360) + 1) / 2;
      for (const d of devices) {
        if (!filteredSet.has(d.ieee)) continue;
        const n = nodesRef.current.get(d.ieee);
        if (!n) continue;

        const proto = d.protocol || 'zigbee';
        const isThread = proto === 'thread';
        const isMatterWifi = proto === 'matter_wifi';
        const isCoord = d.device_type === 'Coordinator';
        const isBorderRouter = d.device_type === 'BorderRouter';
        const isMatterHub = d.device_type === 'MatterHub';
        const isHub = isCoord || isBorderRouter || isMatterHub;
        const isRouter = d.device_type === 'Router';
        const isSimDown = simulatedSet.has(d.ieee);
        const isOrphaned = orphanedSet.has(d.ieee);
        const isOffline = !d.available || d.is_missing || isSimDown;
        const isSelected = d.ieee === selectedIeee;
        const isHovered = d.ieee === hoveredRef.current;
        const inRoute = routeNodeSet.has(d.ieee);
        const dimmed = selectedIeee && !isSelected && !inRoute;

        const radius = isHub ? 20 : isRouter ? 13.5 : 10.5;

        ctx.save();
        if (dimmed) ctx.globalAlpha = 0.28;

        // Warning / beacon aura
        if (isHub) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, radius + 8 + pulseWave * 7, 0, Math.PI * 2);
          ctx.strokeStyle = isBorderRouter
            ? `rgba(45, 212, 191, ${0.28 + pulseWave * 0.3})`
            : isMatterHub
              ? `rgba(232, 121, 249, ${0.25 + pulseWave * 0.28})`
              : `rgba(34, 211, 238, ${0.22 + pulseWave * 0.25})`;
          ctx.lineWidth = 2;
          ctx.stroke();
        } else if (isOffline || isOrphaned) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, radius + 6 + pulseWave * 5, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(244, 63, 94, ${0.35 + pulseWave * 0.4})`;
          ctx.lineWidth = 2;
          ctx.setLineDash([4, 3]);
          ctx.stroke();
          ctx.setLineDash([]);
        } else if (d.is_spof) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, radius + 5, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(245, 158, 11, 0.75)';
          ctx.lineWidth = 1.8;
          ctx.stroke();
        }

        // Selection ring
        if (isSelected || isHovered) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, radius + 6, 0, Math.PI * 2);
          ctx.strokeStyle = isSelected ? '#67e8f9' : '#e2e8f0';
          ctx.lineWidth = 2.4;
          ctx.shadowColor = isThread ? '#2dd4bf' : isMatterWifi ? '#e879f9' : '#22d3ee';
          ctx.shadowBlur = 14;
          ctx.stroke();
          ctx.shadowBlur = 0;
        }

        // Distinct protocol shapes & fills:
        // Zigbee: Hexagon Coord, Rounded-Sq Router, Circle End (Cyan/Emerald/Violet)
        // Thread: Octagon BorderRouter, Octagon/Rounded Router & End (Electric Teal)
        // Matter Wi-Fi: Diamond Hub & Diamond Devices (Vivid Fuchsia)
        const fill = isOffline
          ? '#3b0d1b'
          : isOrphaned
            ? '#4c0519'
            : isThread
              ? '#062f2b'
              : isMatterWifi
                ? '#310b3a'
                : isCoord
                  ? '#0e3a52'
                  : isRouter
                    ? '#0f2d38'
                    : '#171d3a';
        const stroke = isOffline || isOrphaned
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

        ctx.fillStyle = fill;
        ctx.strokeStyle = stroke;
        ctx.lineWidth = isHub ? 3 : isRouter ? 2.2 : 2;
        ctx.shadowColor = stroke;
        ctx.shadowBlur = isHub ? 18 : isSelected ? 14 : 7;

        ctx.beginPath();
        if (isCoord) {
          for (let i = 0; i < 6; i++) {
            const ang = (Math.PI / 3) * i - Math.PI / 6;
            const vx = n.x + Math.cos(ang) * radius;
            const vy = n.y + Math.sin(ang) * radius;
            if (i === 0) ctx.moveTo(vx, vy);
            else ctx.lineTo(vx, vy);
          }
          ctx.closePath();
        } else if (isBorderRouter) {
          // Octagon for Thread Border Router
          for (let i = 0; i < 8; i++) {
            const ang = (Math.PI / 4) * i - Math.PI / 8;
            const vx = n.x + Math.cos(ang) * radius;
            const vy = n.y + Math.sin(ang) * radius;
            if (i === 0) ctx.moveTo(vx, vy);
            else ctx.lineTo(vx, vy);
          }
          ctx.closePath();
        } else if (isMatterHub || isMatterWifi) {
          // Diamond for Matter over Wi-Fi
          ctx.moveTo(n.x, n.y - radius * 1.15);
          ctx.lineTo(n.x + radius * 1.15, n.y);
          ctx.lineTo(n.x, n.y + radius * 1.15);
          ctx.lineTo(n.x - radius * 1.15, n.y);
          ctx.closePath();
        } else if (isRouter) {
          ctx.roundRect(n.x - radius, n.y - radius, radius * 2, radius * 2, 5);
        } else {
          ctx.arc(n.x, n.y, radius, 0, Math.PI * 2);
        }
        ctx.fill();
        ctx.stroke();
        ctx.shadowBlur = 0;

        // Inner glyph
        ctx.fillStyle = isOffline ? '#fda4af' : '#f8fafc';
        ctx.font = `700 ${isHub ? 10.5 : 8.5}px JetBrains Mono, monospace`;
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
        ctx.fillText(glyph, n.x, n.y + 0.5);

        // Label
        if (showLabels || isSelected || isHovered || isHub) {
          const label = d.name.length > 22 ? d.name.slice(0, 21) + '…' : d.name;
          ctx.font = `${isHub || isSelected ? '600' : '500'} 10.5px Inter, sans-serif`;
          const tw = ctx.measureText(label).width;
          const ly = n.y + radius + 12;
          ctx.fillStyle = 'rgba(6, 10, 20, 0.8)';
          ctx.beginPath();
          ctx.roundRect(n.x - tw / 2 - 5, ly - 7, tw + 10, 15, 4);
          ctx.fill();
          ctx.fillStyle = isOffline
            ? '#fda4af'
            : isBorderRouter || isThread
              ? '#5eead4'
              : isMatterHub || isMatterWifi
                ? '#f0abfc'
                : isCoord
                  ? '#67e8f9'
                  : '#e2e8f0';
          ctx.fillText(label, n.x, ly + 0.5);
        }

        ctx.restore();
      }

      ctx.restore();
      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [
    devices,
    links,
    layout,
    filteredSet,
    selectedIeee,
    showLabels,
    showLqiBadges,
    activeRoutesOnly,
    simulatedSet,
    orphanedSet,
    reroutedMap,
    deviceMap,
  ]);

  // Pointer interactions
  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const hit = findNodeAt(sx, sy);
    if (hit) {
      const node = nodesRef.current.get(hit);
      if (node) node.pinned = true;
      dragRef.current = {
        type: 'node',
        ieee: hit,
        startX: sx,
        startY: sy,
        camStartX: camRef.current.x,
        camStartY: camRef.current.y,
        moved: false,
      };
    } else {
      dragRef.current = {
        type: 'pan',
        startX: sx,
        startY: sy,
        camStartX: camRef.current.x,
        camStartY: camRef.current.y,
        moved: false,
      };
    }
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const drag = dragRef.current;

    if (drag.type === 'node' && drag.ieee) {
      if (Math.hypot(sx - drag.startX, sy - drag.startY) > 3) drag.moved = true;
      const world = screenToWorld(sx, sy);
      const node = nodesRef.current.get(drag.ieee);
      if (node) {
        node.x = world.x;
        node.y = world.y;
        node.vx = 0;
        node.vy = 0;
      }
      return;
    }

    if (drag.type === 'pan') {
      if (Math.hypot(sx - drag.startX, sy - drag.startY) > 3) drag.moved = true;
      camRef.current.x = drag.camStartX + (sx - drag.startX) / camRef.current.zoom;
      camRef.current.y = drag.camStartY + (sy - drag.startY) / camRef.current.zoom;
      return;
    }

    const hit = findNodeAt(sx, sy);
    if (hit !== hoveredIeee) setHoveredIeee(hit);
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag.moved) {
      if (drag.type === 'node' && drag.ieee) {
        onSelectDevice(drag.ieee);
      } else if (drag.type === 'pan') {
        onSelectDevice(null);
      }
    }
    dragRef.current.type = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    camRef.current.zoom = Math.max(0.22, Math.min(3.5, camRef.current.zoom * factor));
  };

  const hoveredDev = hoveredIeee ? deviceMap.get(hoveredIeee) : null;

  return (
    <div ref={containerRef} className="relative flex-1 h-full atlas-grid-bg overflow-hidden select-none">
      <canvas
        ref={canvasRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onWheel={onWheel}
        className="w-full h-full block cursor-grab active:cursor-grabbing"
      />

      {/* Top-Left Floating Toolbar */}
      <div className="absolute top-3 left-3 flex flex-wrap items-center gap-2 z-10 max-w-[calc(100%-24px)]">
        {/* Search */}
        <div className="glass-panel rounded-xl px-2.5 py-1.5 flex items-center gap-2 w-56">
          <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Find device, area, model…"
            className="bg-transparent text-xs text-slate-100 placeholder-slate-500 outline-none w-full"
          />
        </div>

        {/* Layout Selector */}
        <div className="glass-panel rounded-xl p-1 flex items-center gap-1">
          {[
            { id: 'force', label: 'Force', icon: <Orbit className="w-3.5 h-3.5" /> },
            { id: 'radial', label: 'Radial', icon: <Compass className="w-3.5 h-3.5" /> },
            { id: 'hierarchy', label: 'Tree', icon: <GitBranch className="w-3.5 h-3.5" /> },
          ].map((m) => (
            <button
              key={m.id}
              onClick={() => setLayout(m.id as LayoutMode)}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition ${
                layout === m.id
                  ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {m.icon}
              <span>{m.label}</span>
            </button>
          ))}
        </div>

        {/* Protocol Filter Pills */}
        <div className="glass-panel rounded-xl p-1 flex items-center gap-1">
          {(
            [
              ['all', 'All Protocols', 'bg-slate-700/80 text-white border-slate-600'],
              ['zigbee', 'Zigbee', 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40'],
              ['thread', 'Thread', 'bg-teal-500/20 text-teal-200 border-teal-400/40'],
              ['matter_wifi', 'Matter Wi-Fi', 'bg-fuchsia-500/20 text-fuchsia-200 border-fuchsia-400/40'],
            ] as Array<[ProtocolFilter, string, string]>
          ).map(([id, label, activeCls]) => (
            <button
              key={id}
              onClick={() => setProtocolFilter(id)}
              className={`px-2 py-1 rounded-lg text-[11px] font-medium border transition ${
                protocolFilter === id ? activeCls : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Filter Chips */}
        <div className="glass-panel rounded-xl p-1 flex items-center gap-1">
          <Filter className="w-3.5 h-3.5 text-slate-400 ml-1.5 mr-0.5" />
          {(
            [
              ['all', 'All'],
              ['routers', 'Routers'],
              ['end', 'End'],
              ['offline', 'Offline'],
              ['weak', 'Weak LQI'],
              ['spof', 'SPOF'],
            ] as Array<[FilterMode, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              onClick={() => setFilter(id)}
              className={`px-2 py-1 rounded-lg text-[11px] font-medium transition ${
                filter === id
                  ? 'bg-violet-500/25 text-violet-200 border border-violet-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Display Toggles */}
        <div className="glass-panel rounded-xl p-1 flex items-center gap-1">
          <button
            onClick={() => setShowLabels((v) => !v)}
            className={`px-2 py-1 rounded-lg text-[11px] flex items-center gap-1 transition ${
              showLabels ? 'bg-slate-700/80 text-slate-100' : 'text-slate-400'
            }`}
            title="Toggle device labels"
          >
            {showLabels ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
            Labels
          </button>
          <button
            onClick={() => setShowLqiBadges((v) => !v)}
            className={`px-2 py-1 rounded-lg text-[11px] transition ${
              showLqiBadges ? 'bg-slate-700/80 text-slate-100' : 'text-slate-400'
            }`}
          >
            LQI
          </button>
          <button
            onClick={() => setActiveRoutesOnly((v) => !v)}
            className={`px-2 py-1 rounded-lg text-[11px] transition ${
              activeRoutesOnly ? 'bg-cyan-500/25 text-cyan-200' : 'text-slate-400'
            }`}
            title="Show only active routing paths"
          >
            Routes Only
          </button>
          <button
            onClick={() => setAnimateTraffic((v) => !v)}
            className={`px-2 py-1 rounded-lg text-[11px] flex items-center gap-1 transition ${
              animateTraffic ? 'bg-emerald-500/20 text-emerald-300' : 'text-slate-400'
            }`}
            title="Animate live Zigbee message pulses"
          >
            <Sparkles className="w-3 h-3" />
            Pulses
          </button>
        </div>
      </div>

      {/* Outage Simulation Active Banner */}
      {simulationResult && (
        <div className="absolute top-16 left-3 glass-panel border-rose-500/50 bg-rose-950/70 rounded-xl px-3.5 py-2.5 z-10 max-w-md shadow-xl">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-rose-200">
              <ZapOff className="w-4 h-4 text-rose-400" />
              <span>What-If Outage Simulation Active</span>
            </div>
            <button
              onClick={onClearSimulation}
              className="text-[11px] px-2 py-0.5 rounded bg-rose-500/25 hover:bg-rose-500/40 text-rose-100 border border-rose-400/40"
            >
              Reset
            </button>
          </div>
          <div className="mt-1.5 flex items-center gap-3 text-[11px] text-slate-200">
            <span className="text-rose-300 font-semibold">
              {simulationResult.orphaned_devices.length} Orphaned
            </span>
            <span className="text-amber-300 font-semibold">
              {simulationResult.rerouted_devices.length} Rerouted
            </span>
            <span className="text-emerald-300">{simulationResult.unaffected_count} Unaffected</span>
          </div>
          {simulationResult.orphaned_devices.length > 0 && (
            <div className="mt-1.5 text-[11px] text-rose-200/90">
              Orphaned: {simulationResult.orphaned_devices.map((o) => o.name).join(', ')}
            </div>
          )}
        </div>
      )}

      {/* Bottom-Left Legend */}
      <div className="absolute bottom-3 left-3 glass-panel rounded-xl px-3 py-2 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11px] text-slate-300 z-10">
        <span className="flex items-center gap-1.5">
          <span className="w-3 h-3 rounded-sm bg-cyan-500/30 border-2 border-cyan-400 inline-block" />
          Zigbee
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-3 h-3 rounded-full bg-teal-500/30 border-2 border-teal-400 inline-block" />
          Thread
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rotate-45 bg-fuchsia-500/30 border-2 border-fuchsia-400 inline-block" />
          Matter Wi-Fi
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-rose-500/40 border border-rose-400 inline-block" />
          Offline
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full border-2 border-amber-400 inline-block" />
          SPOF
        </span>
      </div>

      {/* Bottom-Right Zoom Controls */}
      <div className="absolute bottom-3 right-3 glass-panel rounded-xl p-1 flex flex-col gap-1 z-10">
        <button
          onClick={() => (camRef.current.zoom = Math.min(3.5, camRef.current.zoom * 1.22))}
          className="p-2 rounded-lg hover:bg-slate-800/80 text-slate-300"
          title="Zoom in"
        >
          <ZoomIn className="w-4 h-4" />
        </button>
        <button
          onClick={() => (camRef.current.zoom = Math.max(0.22, camRef.current.zoom * 0.82))}
          className="p-2 rounded-lg hover:bg-slate-800/80 text-slate-300"
          title="Zoom out"
        >
          <ZoomOut className="w-4 h-4" />
        </button>
        <button
          onClick={fitView}
          className="p-2 rounded-lg hover:bg-slate-800/80 text-slate-300"
          title="Fit all devices"
        >
          <Maximize2 className="w-4 h-4" />
        </button>
        <button
          onClick={() => {
            applyLayoutPositions(layout, true);
            setTimeout(fitView, 120);
          }}
          className="p-2 rounded-lg hover:bg-slate-800/80 text-slate-300"
          title="Re-center & reset node positions"
        >
          <Crosshair className="w-4 h-4" />
        </button>
      </div>

      {/* Hover Tooltip */}
      {hoveredDev && hoveredDev.ieee !== selectedIeee && (
        <div className="pointer-events-none absolute top-3 right-3 glass-panel rounded-xl px-3 py-2 text-xs z-20 max-w-xs shadow-xl">
          <div className="font-semibold text-slate-100 flex items-center gap-2">
            <span>{hoveredDev.name}</span>
            <span
              className={`text-[10px] px-1.5 py-0.5 rounded font-mono ${
                hoveredDev.available ? 'bg-emerald-500/20 text-emerald-300' : 'bg-rose-500/20 text-rose-300'
              }`}
            >
              {hoveredDev.available ? 'ONLINE' : hoveredDev.is_missing ? 'MISSING' : 'OFFLINE'}
            </span>
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5 flex items-center gap-1.5">
            <span className={`text-[9px] px-1.5 py-0.5 rounded border font-mono ${protocolStyle(hoveredDev.protocol).badge}`}>
              {protocolStyle(hoveredDev.protocol).short}
            </span>
            <span>{hoveredDev.device_type} · {hoveredDev.manufacturer}</span>
          </div>
          <div className="mt-1.5 flex items-center gap-3 font-mono text-[11px]">
            <span>LQI: <b style={{ color: lqiColor(hoveredDev.lqi) }}>{hoveredDev.lqi ?? '—'}</b></span>
            <span>Hops: <b className="text-cyan-300">{hoveredDev.hop_count ?? '—'}</b></span>
            {hoveredDev.battery !== null && hoveredDev.battery !== undefined && (
              <span>Batt: <b className="text-amber-300">{hoveredDev.battery.toFixed(0)}%</b></span>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
