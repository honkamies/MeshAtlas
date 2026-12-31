import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowUpToLine,
  BoxSelect,
  Check,
  Copy,
  DoorOpen,
  FlipHorizontal,
  FlipVertical,
  Grid,
  LayoutTemplate,
  Lock,
  Minus,
  MousePointer2,
  PaintBucket,
  Redo2,
  RotateCw,
  Ruler,
  Save,
  Square,
  Trash2,
  Type,
  Undo2,
  Unlock,
} from 'lucide-react';

export type BuilderTool =
  | 'select'
  | 'room'
  | 'wall'
  | 'door'
  | 'window'
  | 'stairs'
  | 'fixture'
  | 'label';

export interface BlueprintScaleConfig {
  useScale: boolean;
  floorWidthMeters: number; // Total canvas width (1400px) in real-world meters
  inputUnit: 'm' | 'in';
  showDimensions: boolean;
}

export const DEFAULT_SCALE_CONFIG: BlueprintScaleConfig = {
  useScale: true,
  floorWidthMeters: 14,
  inputUnit: 'm',
  showDimensions: true,
};

interface BuilderElementBase {
  id: string;
  color: string;
  locked?: boolean;
}

export interface BuilderRoom extends BuilderElementBase {
  type: 'room';
  x: number;
  y: number;
  w: number;
  h: number;
  fillOpacity: number;
  label: string;
}

export interface BuilderWall extends BuilderElementBase {
  type: 'wall';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  strokeWidth: number;
}

export interface BuilderDoor extends BuilderElementBase {
  type: 'door';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  flip: boolean;    // Swing side (inward vs outward)
  mirror?: boolean; // Hinge side (left-hung vs right-hung)
}

export interface BuilderWindow extends BuilderElementBase {
  type: 'window';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface BuilderStairs extends BuilderElementBase {
  type: 'stairs';
  x: number;
  y: number;
  w: number;
  h: number;
  direction: 'right' | 'down' | 'left' | 'up';
}

export interface BuilderFixture extends BuilderElementBase {
  type: 'fixture';
  x: number;
  y: number;
  w: number;
  h: number;
  shape: 'rect' | 'circle';
  label: string;
}

export interface BuilderLabel extends BuilderElementBase {
  type: 'label';
  x: number;
  y: number;
  text: string;
  fontSize: number;
}

export type BuilderElement =
  | BuilderRoom
  | BuilderWall
  | BuilderDoor
  | BuilderWindow
  | BuilderStairs
  | BuilderFixture
  | BuilderLabel;

export const CANVAS_W = 1400;
export const CANVAS_H = 900;
const GRID_STEP = 20;
const INCHES_PER_METER = 39.37007874;

const PALETTE = [
  { name: 'Cyber Cyan', hex: '#22d3ee' },
  { name: 'Blueprint Slate', hex: '#94a3b8' },
  { name: 'Sky Blue', hex: '#38bdf8' },
  { name: 'Thread Teal', hex: '#2dd4bf' },
  { name: 'Emerald', hex: '#10b981' },
  { name: 'Violet', hex: '#a78bfa' },
  { name: 'Matter Fuchsia', hex: '#e879f9' },
  { name: 'Warm Amber', hex: '#f59e0b' },
  { name: 'Sauna Rose', hex: '#fb7185' },
  { name: 'Pure White', hex: '#f8fafc' },
];

const FLOOR_PRESETS = ['Ground Floor', '2nd Floor', 'Basement', 'Attic', 'Garage / Yard'];

function uid() {
  return `el_${Math.random().toString(36).slice(2, 9)}`;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXml(str: string): string {
  return str
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function pxPerMeter(scale: BlueprintScaleConfig): number {
  const wM = Math.max(1, Number(scale.floorWidthMeters) || 14);
  return CANVAS_W / wM;
}

function formatInchesFeet(totalInches: number): string {
  if (totalInches < 24) {
    return `${totalInches.toFixed(1)}"`;
  }
  let feet = Math.floor(totalInches / 12);
  let rem = Math.round(totalInches - feet * 12);
  if (rem === 12) {
    feet += 1;
    rem = 0;
  }
  return `${feet}'${rem}" (${Math.round(totalInches)}")`;
}

function formatDualLengthCompact(px: number, scale: BlueprintScaleConfig): string {
  if (!scale.useScale) return `${Math.round(px)} px`;
  const m = px / pxPerMeter(scale);
  const inches = m * INCHES_PER_METER;
  const imp =
    inches < 24
      ? `${inches.toFixed(1)}"`
      : `${Math.floor(inches / 12)}'${Math.round(inches % 12) === 12 ? 0 : Math.round(inches % 12)}"`;
  return `${m.toFixed(2)}m · ${imp}`;
}

function formatDualLengthFull(px: number, scale: BlueprintScaleConfig): string {
  if (!scale.useScale) return `${Math.round(px)} px`;
  const m = px / pxPerMeter(scale);
  const inches = m * INCHES_PER_METER;
  return `${m.toFixed(2)} m · ${formatInchesFeet(inches)}`;
}

function pxToInputStr(px: number, scale: BlueprintScaleConfig): string {
  if (!scale.useScale) return String(Math.round(px));
  const m = px / pxPerMeter(scale);
  if (scale.inputUnit === 'in') {
    return (m * INCHES_PER_METER).toFixed(1);
  }
  return m.toFixed(2);
}

function inputValToPx(val: number, scale: BlueprintScaleConfig): number {
  if (!scale.useScale) return val;
  const ppm = pxPerMeter(scale);
  if (scale.inputUnit === 'in') {
    return (val / INCHES_PER_METER) * ppm;
  }
  return val * ppm;
}

/**
 * Exact 4-orientation door geometry supporting both:
 *  - flip: inward vs outward side of wall
 *  - mirror: hinge at p1 vs hinge at p2
 */
function doorGeometry(d: BuilderDoor) {
  const dxWall = d.x2 - d.x1;
  const dyWall = d.y2 - d.y1;
  const len = Math.max(12, Math.hypot(dxWall, dyWall));
  const wx = dxWall / len;
  const wy = dyWall / len;

  // Keep perpendicular side strictly tied to `flip` regardless of `mirror`
  const sideSign = d.flip ? -1 : 1;
  const px = -wy * sideSign;
  const py = wx * sideSign;

  const hingeX = d.mirror ? d.x2 : d.x1;
  const hingeY = d.mirror ? d.y2 : d.y1;
  const latchX = d.mirror ? d.x1 : d.x2;
  const latchY = d.mirror ? d.y1 : d.y2;

  const openX = hingeX + px * len;
  const openY = hingeY + py * len;

  // Cross product determines exact SVG arc sweep direction (bulges outward around hinge)
  const cross = (openX - hingeX) * (latchY - hingeY) - (openY - hingeY) * (latchX - hingeX);
  const sweepFlag = cross > 0 ? 1 : 0;

  return { len, hingeX, hingeY, latchX, latchY, openX, openY, sweepFlag };
}

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function hitTestUnlockedElement(
  px: number,
  py: number,
  orderedElements: BuilderElement[]
): BuilderElement | null {
  // Check top-most rendered elements first (labels -> doors -> windows -> walls -> fixtures -> stairs -> rooms)
  for (let i = orderedElements.length - 1; i >= 0; i--) {
    const el = orderedElements[i];
    if (el.locked) continue;
    if (el.type === 'label') {
      const hw = Math.max(48, el.text.length * el.fontSize * 0.34);
      const hh = Math.max(14, el.fontSize * 0.8);
      if (Math.abs(px - el.x) <= hw && Math.abs(py - el.y) <= hh) return el;
    } else if (el.type === 'door') {
      const g = doorGeometry(el);
      if (
        distToSegment(px, py, el.x1, el.y1, el.x2, el.y2) <= 16 ||
        distToSegment(px, py, g.hingeX, g.hingeY, g.openX, g.openY) <= 14
      ) {
        return el;
      }
    } else if (el.type === 'window') {
      if (distToSegment(px, py, el.x1, el.y1, el.x2, el.y2) <= 14) return el;
    } else if (el.type === 'wall') {
      if (distToSegment(px, py, el.x1, el.y1, el.x2, el.y2) <= Math.max(12, el.strokeWidth / 2 + 7)) {
        return el;
      }
    } else if (el.type === 'fixture') {
      if (el.shape === 'circle') {
        const rx = Math.max(1, el.w / 2);
        const ry = Math.max(1, el.h / 2);
        const nx = (px - (el.x + rx)) / rx;
        const ny = (py - (el.y + ry)) / ry;
        if (nx * nx + ny * ny <= 1.05) return el;
      } else if (px >= el.x && px <= el.x + el.w && py >= el.y && py <= el.y + el.h) {
        return el;
      }
    } else if (el.type === 'stairs' || el.type === 'room') {
      if (px >= el.x && px <= el.x + el.w && py >= el.y && py <= el.y + el.h) return el;
    }
  }
  return null;
}

export function serializeBlueprintToSvg(
  elements: BuilderElement[],
  floorName: string,
  showBlueprintGrid: boolean,
  scale: BlueprintScaleConfig = DEFAULT_SCALE_CONFIG
): string {
  const metaJson = escapeXml(
    JSON.stringify({ v: 2, showGrid: showBlueprintGrid, scale, elements })
  );

  const renderEl = (el: BuilderElement): string => {
    if (el.type === 'room') {
      const cx = el.x + el.w / 2;
      const cy = el.y + el.h / 2;
      const dimLine =
        scale.useScale && scale.showDimensions
          ? `<text x="${cx}" y="${cy + (el.label ? 20 : 0)}" fill="${escapeXml(el.color)}" fill-opacity="0.62" font-size="12" font-weight="500" text-anchor="middle" dominant-baseline="middle" font-family="ui-monospace, monospace">${escapeXml(
              `${(el.w / pxPerMeter(scale)).toFixed(2)}m × ${(el.h / pxPerMeter(scale)).toFixed(2)}m`
            )}</text>`
          : '';
      const lbl = el.label
        ? `<text x="${cx}" y="${cy - (dimLine ? 4 : 0)}" fill="${escapeXml(el.color)}" fill-opacity="0.88" font-size="18" font-weight="600" text-anchor="middle" dominant-baseline="middle" font-family="ui-sans-serif, system-ui, sans-serif" letter-spacing="0.04em">${escapeXml(el.label)}</text>`
        : '';
      return `<g>
  <rect x="${el.x}" y="${el.y}" width="${el.w}" height="${el.h}" rx="4" fill="${escapeXml(el.color)}" fill-opacity="${el.fillOpacity}" stroke="${escapeXml(el.color)}" stroke-opacity="0.65" stroke-width="2" />
  ${lbl}
  ${dimLine}
</g>`;
    }
    if (el.type === 'wall') {
      return `<g>
  <line x1="${el.x1}" y1="${el.y1}" x2="${el.x2}" y2="${el.y2}" stroke="${escapeXml(el.color)}" stroke-opacity="0.22" stroke-width="${el.strokeWidth + 6}" stroke-linecap="round" />
  <line x1="${el.x1}" y1="${el.y1}" x2="${el.x2}" y2="${el.y2}" stroke="${escapeXml(el.color)}" stroke-width="${el.strokeWidth}" stroke-linecap="round" />
</g>`;
    }
    if (el.type === 'door') {
      const { len, hingeX, hingeY, latchX, latchY, openX, openY, sweepFlag } = doorGeometry(el);
      return `<g>
  <line x1="${el.x1}" y1="${el.y1}" x2="${el.x2}" y2="${el.y2}" stroke="#070d1b" stroke-width="13" stroke-linecap="butt" />
  <line x1="${hingeX}" y1="${hingeY}" x2="${openX.toFixed(1)}" y2="${openY.toFixed(1)}" stroke="${escapeXml(el.color)}" stroke-width="3.5" stroke-linecap="round" />
  <path d="M ${openX.toFixed(1)} ${openY.toFixed(1)} A ${len.toFixed(1)} ${len.toFixed(1)} 0 0 ${sweepFlag} ${latchX} ${latchY}" fill="none" stroke="${escapeXml(el.color)}" stroke-opacity="0.58" stroke-width="1.8" stroke-dasharray="5 4" />
  <circle cx="${hingeX}" cy="${hingeY}" r="3.5" fill="${escapeXml(el.color)}" />
</g>`;
    }
    if (el.type === 'window') {
      const dx = el.x2 - el.x1;
      const dy = el.y2 - el.y1;
      const len = Math.max(1, Math.hypot(dx, dy));
      const nx = (-dy / len) * 3.2;
      const ny = (dx / len) * 3.2;
      return `<g>
  <line x1="${el.x1}" y1="${el.y1}" x2="${el.x2}" y2="${el.y2}" stroke="#070d1b" stroke-width="12" />
  <line x1="${(el.x1 + nx).toFixed(1)}" y1="${(el.y1 + ny).toFixed(1)}" x2="${(el.x2 + nx).toFixed(1)}" y2="${(el.y2 + ny).toFixed(1)}" stroke="${escapeXml(el.color)}" stroke-width="2" />
  <line x1="${(el.x1 - nx).toFixed(1)}" y1="${(el.y1 - ny).toFixed(1)}" x2="${(el.x2 - nx).toFixed(1)}" y2="${(el.y2 - ny).toFixed(1)}" stroke="${escapeXml(el.color)}" stroke-width="2" />
  <line x1="${el.x1}" y1="${el.y1}" x2="${el.x2}" y2="${el.y2}" stroke="${escapeXml(el.color)}" stroke-opacity="0.4" stroke-width="6" />
</g>`;
    }
    if (el.type === 'stairs') {
      const horiz = el.direction === 'right' || el.direction === 'left';
      const steps = Math.max(4, Math.floor((horiz ? el.w : el.h) / 16));
      const lines: string[] = [];
      for (let i = 1; i < steps; i++) {
        if (horiz) {
          const sx = el.x + (el.w * i) / steps;
          lines.push(
            `<line x1="${sx.toFixed(1)}" y1="${el.y}" x2="${sx.toFixed(1)}" y2="${el.y + el.h}" stroke="${escapeXml(el.color)}" stroke-opacity="0.55" stroke-width="1.5" />`
          );
        } else {
          const sy = el.y + (el.h * i) / steps;
          lines.push(
            `<line x1="${el.x}" y1="${sy.toFixed(1)}" x2="${el.x + el.w}" y2="${sy.toFixed(1)}" stroke="${escapeXml(el.color)}" stroke-opacity="0.55" stroke-width="1.5" />`
          );
        }
      }
      const cx = el.x + el.w / 2;
      const cy = el.y + el.h / 2;
      const pad = 16;
      const ax1 = el.direction === 'right' ? el.x + pad : el.direction === 'left' ? el.x + el.w - pad : cx;
      const ax2 = el.direction === 'right' ? el.x + el.w - pad : el.direction === 'left' ? el.x + pad : cx;
      const ay1 = el.direction === 'down' ? el.y + pad : el.direction === 'up' ? el.y + el.h - pad : cy;
      const ay2 = el.direction === 'down' ? el.y + el.h - pad : el.direction === 'up' ? el.y + pad : cy;
      return `<g>
  <rect x="${el.x}" y="${el.y}" width="${el.w}" height="${el.h}" rx="3" fill="${escapeXml(el.color)}" fill-opacity="0.1" stroke="${escapeXml(el.color)}" stroke-width="2" />
  ${lines.join('\n  ')}
  <line x1="${ax1}" y1="${ay1}" x2="${ax2}" y2="${ay2}" stroke="${escapeXml(el.color)}" stroke-width="2.2" />
  <circle cx="${ax2}" cy="${ay2}" r="4" fill="${escapeXml(el.color)}" />
</g>`;
    }
    if (el.type === 'fixture') {
      const cx = el.x + el.w / 2;
      const cy = el.y + el.h / 2;
      const shapeTag =
        el.shape === 'circle'
          ? `<ellipse cx="${cx}" cy="${cy}" rx="${el.w / 2}" ry="${el.h / 2}" fill="${escapeXml(el.color)}" fill-opacity="0.15" stroke="${escapeXml(el.color)}" stroke-opacity="0.75" stroke-width="1.8" />`
          : `<rect x="${el.x}" y="${el.y}" width="${el.w}" height="${el.h}" rx="6" fill="${escapeXml(el.color)}" fill-opacity="0.15" stroke="${escapeXml(el.color)}" stroke-opacity="0.75" stroke-width="1.8" />`;
      const lbl = el.label
        ? `<text x="${cx}" y="${cy}" fill="${escapeXml(el.color)}" fill-opacity="0.9" font-size="13" font-weight="600" text-anchor="middle" dominant-baseline="middle" font-family="ui-sans-serif, system-ui, sans-serif">${escapeXml(el.label)}</text>`
        : '';
      return `<g>\n  ${shapeTag}\n  ${lbl}\n</g>`;
    }
    return `<text x="${el.x}" y="${el.y}" fill="${escapeXml(el.color)}" font-size="${el.fontSize}" font-weight="700" text-anchor="middle" dominant-baseline="middle" font-family="ui-sans-serif, system-ui, sans-serif" letter-spacing="0.04em">${escapeXml(el.text)}</text>`;
  };

  const layerOrder: Record<BuilderElement['type'], number> = {
    room: 0,
    stairs: 1,
    fixture: 2,
    wall: 3,
    window: 4,
    door: 5,
    label: 6,
  };
  const sorted = [...elements].sort((a, b) => layerOrder[a.type] - layerOrder[b.type]);

  // Architectural scale bar in bottom-right when scale mode is active
  let scaleBarSvg = '';
  if (scale.useScale) {
    const ppm = pxPerMeter(scale);
    const barMeters = scale.floorWidthMeters >= 24 ? 5 : scale.floorWidthMeters >= 12 ? 2 : 1;
    const barPx = Math.min(260, Math.max(40, barMeters * ppm));
    const bx2 = CANVAS_W - 34;
    const bx1 = bx2 - barPx;
    const by = CANVAS_H - 34;
    const floorH = (CANVAS_H / ppm).toFixed(1);
    const barInches = Math.round(barMeters * INCHES_PER_METER);
    scaleBarSvg = `<g opacity="0.72">
    <line x1="${bx1.toFixed(1)}" y1="${by}" x2="${bx2}" y2="${by}" stroke="#38bdf8" stroke-width="2" />
    <line x1="${bx1.toFixed(1)}" y1="${by - 6}" x2="${bx1.toFixed(1)}" y2="${by + 2}" stroke="#38bdf8" stroke-width="2" />
    <line x1="${bx2}" y1="${by - 6}" x2="${bx2}" y2="${by + 2}" stroke="#38bdf8" stroke-width="2" />
    <text x="${((bx1 + bx2) / 2).toFixed(1)}" y="${by - 9}" fill="#67e8f9" font-size="11" font-weight="700" text-anchor="middle" font-family="ui-monospace, monospace">${barMeters}m / ${barInches}"</text>
    <text x="${bx2}" y="${by + 14}" fill="#64748b" font-size="10" text-anchor="end" font-family="ui-monospace, monospace">CANVAS: ${scale.floorWidthMeters.toFixed(1)}m × ${floorH}m</text>
  </g>`;
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS_W}" height="${CANVAS_H}" viewBox="0 0 ${CANVAS_W} ${CANVAS_H}">
  <metadata id="meshatlas-builder-v1">${metaJson}</metadata>
  <defs>
    <pattern id="ma-grid-sm" width="20" height="20" patternUnits="userSpaceOnUse">
      <path d="M 20 0 L 0 0 0 20" fill="none" stroke="#1e3a5f" stroke-opacity="0.28" stroke-width="0.7" />
    </pattern>
    <pattern id="ma-grid-lg" width="100" height="100" patternUnits="userSpaceOnUse">
      <rect width="100" height="100" fill="url(#ma-grid-sm)" />
      <path d="M 100 0 L 0 0 0 100" fill="none" stroke="#22d3ee" stroke-opacity="0.16" stroke-width="1" />
    </pattern>
  </defs>
  <rect width="${CANVAS_W}" height="${CANVAS_H}" fill="#070d1b" />
  ${showBlueprintGrid ? `<rect width="${CANVAS_W}" height="${CANVAS_H}" fill="url(#ma-grid-lg)" />` : ''}
  <rect x="14" y="14" width="${CANVAS_W - 28}" height="${CANVAS_H - 28}" rx="10" fill="none" stroke="#38bdf8" stroke-opacity="0.2" stroke-width="1.5" />
  <text x="34" y="42" fill="#38bdf8" fill-opacity="0.55" font-size="13" font-weight="700" font-family="ui-monospace, monospace" letter-spacing="0.12em">MESHATLAS BLUEPRINT · ${escapeXml(floorName.toUpperCase())}</text>
  ${sorted.map(renderEl).join('\n  ')}
  ${scaleBarSvg}
</svg>`;
}

export function parseBlueprintFromSvg(
  svgText: string
): { elements: BuilderElement[]; showGrid: boolean; scale: BlueprintScaleConfig } | null {
  const match = svgText.match(/<metadata id="meshatlas-builder-v1">([\s\S]*?)<\/metadata>/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(unescapeXml(match[1]));
    if (Array.isArray(parsed?.elements)) {
      const sc = parsed.scale || {};
      return {
        elements: parsed.elements as BuilderElement[],
        showGrid: parsed.showGrid !== false,
        scale: {
          useScale: sc.useScale !== undefined ? Boolean(sc.useScale) : true,
          floorWidthMeters: Number(sc.floorWidthMeters) > 0 ? Number(sc.floorWidthMeters) : 14,
          inputUnit: sc.inputUnit === 'in' ? 'in' : 'm',
          showDimensions: sc.showDimensions !== undefined ? Boolean(sc.showDimensions) : true,
        },
      };
    }
  } catch {
    return null;
  }
  return null;
}

function starterTemplates(): Record<
  string,
  { label: string; floorName: string; floorWidthMeters: number; elements: BuilderElement[] }
> {
  return {
    ground_home: {
      label: 'Ground Floor Home (14m × 9m)',
      floorName: 'Ground Floor',
      floorWidthMeters: 14,
      elements: [
        { id: uid(), type: 'room', x: 140, y: 120, w: 460, h: 380, color: '#22d3ee', fillOpacity: 0.12, label: 'Living Room' },
        { id: uid(), type: 'room', x: 600, y: 120, w: 360, h: 300, color: '#2dd4bf', fillOpacity: 0.12, label: 'Kitchen & Dining' },
        { id: uid(), type: 'room', x: 140, y: 500, w: 460, h: 260, color: '#a78bfa', fillOpacity: 0.12, label: 'Hallway & Entry' },
        { id: uid(), type: 'room', x: 600, y: 420, w: 360, h: 340, color: '#f59e0b', fillOpacity: 0.11, label: 'Utility & Tech' },
        { id: uid(), type: 'room', x: 960, y: 120, w: 300, h: 640, color: '#94a3b8', fillOpacity: 0.11, label: 'Garage' },
        { id: uid(), type: 'stairs', x: 460, y: 520, w: 120, h: 200, color: '#38bdf8', direction: 'up' },
        { id: uid(), type: 'wall', x1: 140, y1: 120, x2: 1260, y2: 120, color: '#94a3b8', strokeWidth: 9 },
        { id: uid(), type: 'wall', x1: 1260, y1: 120, x2: 1260, y2: 760, color: '#94a3b8', strokeWidth: 9 },
        { id: uid(), type: 'wall', x1: 1260, y1: 760, x2: 140, y2: 760, color: '#94a3b8', strokeWidth: 9 },
        { id: uid(), type: 'wall', x1: 140, y1: 760, x2: 140, y2: 120, color: '#94a3b8', strokeWidth: 9 },
        { id: uid(), type: 'wall', x1: 600, y1: 120, x2: 600, y2: 760, color: '#64748b', strokeWidth: 6 },
        { id: uid(), type: 'wall', x1: 960, y1: 120, x2: 960, y2: 760, color: '#64748b', strokeWidth: 7 },
        { id: uid(), type: 'wall', x1: 140, y1: 500, x2: 600, y2: 500, color: '#64748b', strokeWidth: 6 },
        { id: uid(), type: 'wall', x1: 600, y1: 420, x2: 960, y2: 420, color: '#64748b', strokeWidth: 6 },
        { id: uid(), type: 'door', x1: 280, y1: 760, x2: 360, y2: 760, color: '#22d3ee', flip: true, mirror: false },
        { id: uid(), type: 'door', x1: 260, y1: 500, x2: 340, y2: 500, color: '#22d3ee', flip: true, mirror: false },
        { id: uid(), type: 'door', x1: 600, y1: 240, x2: 600, y2: 320, color: '#2dd4bf', flip: false, mirror: false },
        { id: uid(), type: 'door', x1: 960, y1: 560, x2: 960, y2: 640, color: '#f59e0b', flip: false, mirror: true },
        { id: uid(), type: 'window', x1: 220, y1: 120, x2: 480, y2: 120, color: '#38bdf8' },
        { id: uid(), type: 'window', x1: 680, y1: 120, x2: 880, y2: 120, color: '#38bdf8' },
        { id: uid(), type: 'window', x1: 140, y1: 220, x2: 140, y2: 400, color: '#38bdf8' },
      ],
    },
    upstairs_home: {
      label: '2nd Floor Bedrooms (14m × 9m)',
      floorName: '2nd Floor',
      floorWidthMeters: 14,
      elements: [
        { id: uid(), type: 'room', x: 140, y: 120, w: 460, h: 360, color: '#a78bfa', fillOpacity: 0.14, label: 'Master Bedroom' },
        { id: uid(), type: 'room', x: 600, y: 120, w: 360, h: 340, color: '#22d3ee', fillOpacity: 0.12, label: 'Office / Studio' },
        { id: uid(), type: 'room', x: 140, y: 480, w: 320, h: 280, color: '#2dd4bf', fillOpacity: 0.12, label: 'Bedroom 2' },
        { id: uid(), type: 'room', x: 460, y: 480, w: 220, h: 280, color: '#38bdf8', fillOpacity: 0.12, label: 'Landing' },
        { id: uid(), type: 'room', x: 680, y: 460, w: 280, h: 300, color: '#fb7185', fillOpacity: 0.13, label: 'Bath & Sauna' },
        { id: uid(), type: 'stairs', x: 480, y: 520, w: 120, h: 200, color: '#38bdf8', direction: 'down' },
        { id: uid(), type: 'wall', x1: 140, y1: 120, x2: 960, y2: 120, color: '#94a3b8', strokeWidth: 9 },
        { id: uid(), type: 'wall', x1: 960, y1: 120, x2: 960, y2: 760, color: '#94a3b8', strokeWidth: 9 },
        { id: uid(), type: 'wall', x1: 960, y1: 760, x2: 140, y2: 760, color: '#94a3b8', strokeWidth: 9 },
        { id: uid(), type: 'wall', x1: 140, y1: 760, x2: 140, y2: 120, color: '#94a3b8', strokeWidth: 9 },
        { id: uid(), type: 'wall', x1: 600, y1: 120, x2: 600, y2: 480, color: '#64748b', strokeWidth: 6 },
        { id: uid(), type: 'wall', x1: 140, y1: 480, x2: 680, y2: 480, color: '#64748b', strokeWidth: 6 },
        { id: uid(), type: 'wall', x1: 460, y1: 480, x2: 460, y2: 760, color: '#64748b', strokeWidth: 6 },
        { id: uid(), type: 'wall', x1: 680, y1: 460, x2: 680, y2: 760, color: '#64748b', strokeWidth: 6 },
        { id: uid(), type: 'wall', x1: 600, y1: 460, x2: 960, y2: 460, color: '#64748b', strokeWidth: 6 },
        { id: uid(), type: 'door', x1: 480, y1: 480, x2: 560, y2: 480, color: '#a78bfa', flip: true, mirror: false },
        { id: uid(), type: 'door', x1: 460, y1: 540, x2: 460, y2: 620, color: '#2dd4bf', flip: true, mirror: true },
        { id: uid(), type: 'door', x1: 680, y1: 540, x2: 680, y2: 620, color: '#fb7185', flip: false, mirror: false },
        { id: uid(), type: 'window', x1: 240, y1: 120, x2: 480, y2: 120, color: '#38bdf8' },
        { id: uid(), type: 'window', x1: 680, y1: 120, x2: 880, y2: 120, color: '#38bdf8' },
      ],
    },
    apartment: {
      label: 'Modern Apartment (12m × 7.7m)',
      floorName: 'Apartment',
      floorWidthMeters: 12,
      elements: [
        { id: uid(), type: 'room', x: 200, y: 140, w: 560, h: 420, color: '#22d3ee', fillOpacity: 0.13, label: 'Living & Kitchen' },
        { id: uid(), type: 'room', x: 760, y: 140, w: 420, h: 360, color: '#a78bfa', fillOpacity: 0.13, label: 'Bedroom' },
        { id: uid(), type: 'room', x: 760, y: 500, w: 420, h: 240, color: '#2dd4bf', fillOpacity: 0.13, label: 'Bathroom' },
        { id: uid(), type: 'room', x: 200, y: 560, w: 560, h: 180, color: '#10b981', fillOpacity: 0.11, label: 'Balcony' },
        { id: uid(), type: 'wall', x1: 200, y1: 140, x2: 1180, y2: 140, color: '#94a3b8', strokeWidth: 9 },
        { id: uid(), type: 'wall', x1: 1180, y1: 140, x2: 1180, y2: 740, color: '#94a3b8', strokeWidth: 9 },
        { id: uid(), type: 'wall', x1: 1180, y1: 740, x2: 200, y2: 740, color: '#94a3b8', strokeWidth: 9 },
        { id: uid(), type: 'wall', x1: 200, y1: 740, x2: 200, y2: 140, color: '#94a3b8', strokeWidth: 9 },
        { id: uid(), type: 'wall', x1: 760, y1: 140, x2: 760, y2: 740, color: '#64748b', strokeWidth: 6 },
        { id: uid(), type: 'wall', x1: 200, y1: 560, x2: 760, y2: 560, color: '#64748b', strokeWidth: 6 },
        { id: uid(), type: 'wall', x1: 760, y1: 500, x2: 1180, y2: 500, color: '#64748b', strokeWidth: 6 },
        { id: uid(), type: 'door', x1: 760, y1: 300, x2: 760, y2: 380, color: '#a78bfa', flip: false, mirror: false },
        { id: uid(), type: 'door', x1: 760, y1: 560, x2: 760, y2: 640, color: '#2dd4bf', flip: false, mirror: true },
        { id: uid(), type: 'door', x1: 420, y1: 560, x2: 520, y2: 560, color: '#10b981', flip: true, mirror: false },
        { id: uid(), type: 'window', x1: 300, y1: 140, x2: 640, y2: 140, color: '#38bdf8' },
        { id: uid(), type: 'window', x1: 860, y1: 140, x2: 1080, y2: 140, color: '#38bdf8' },
      ],
    },
  };
}

interface FloorplanBuilderModalProps {
  initialName?: string;
  initialElements?: BuilderElement[];
  initialShowGrid?: boolean;
  initialScale?: BlueprintScaleConfig;
  editingFloorId?: string | null;
  onClose: () => void;
  onSave: (name: string, svgFile: File, editingFloorId?: string | null) => Promise<void>;
}

type DragAction =
  | { kind: 'draw'; startX: number; startY: number; curX: number; curY: number }
  | { kind: 'move'; id: string; startX: number; startY: number; orig: BuilderElement }
  | {
      kind: 'handle';
      id: string;
      handle: 'p1' | 'p2' | 'nw' | 'ne' | 'sw' | 'se';
      orig: BuilderElement;
    };

export const FloorplanBuilderModal: React.FC<FloorplanBuilderModalProps> = ({
  initialName = 'Ground Floor',
  initialElements = [],
  initialShowGrid = true,
  initialScale = DEFAULT_SCALE_CONFIG,
  editingFloorId = null,
  onClose,
  onSave,
}) => {
  const [floorName, setFloorName] = useState(initialName);
  const [elements, setElements] = useState<BuilderElement[]>(initialElements);
  const [history, setHistory] = useState<BuilderElement[][]>([initialElements]);
  const [histIdx, setHistIdx] = useState(0);
  const [tool, setTool] = useState<BuilderTool>(initialElements.length > 0 ? 'select' : 'room');
  const [activeColor, setActiveColor] = useState('#22d3ee');
  const [wallThickness, setWallThickness] = useState(7);
  const [roomOpacity, setRoomOpacity] = useState(0.15);
  const [fixtureShape, setFixtureShape] = useState<'rect' | 'circle'>('rect');
  const [snapToGrid, setSnapToGrid] = useState(true);
  const [showBlueprintGrid, setShowBlueprintGrid] = useState(initialShowGrid);
  const [scale, setScale] = useState<BlueprintScaleConfig>(initialScale);
  const [floorWidthDraft, setFloorWidthDraft] = useState(String(initialScale.floorWidthMeters));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [drag, setDrag] = useState<DragAction | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [showTemplates, setShowTemplates] = useState(false);
  const [showScalePopover, setShowScalePopover] = useState(false);
  const [showLockedMenu, setShowLockedMenu] = useState(false);

  // Editable numeric dimension drafts for the currently selected element
  const [dimLenDraft, setDimLenDraft] = useState('');
  const [dimWDraft, setDimWDraft] = useState('');
  const [dimHDraft, setDimHDraft] = useState('');

  const svgRef = useRef<SVGSVGElement>(null);
  // Tracks rapid double-click while any drawing tool is active so double-clicking an existing
  // element switches to Select immediately without leaving a stray first-click item behind
  const lastDownRef = useRef<{ time: number; x: number; y: number } | null>(null);
  const quickCreatedRef = useRef<{ id: string; time: number; x: number; y: number } | null>(null);

  const selectedEl = useMemo(
    () => elements.find((e) => e.id === selectedId) || null,
    [elements, selectedId]
  );

  const lockedElements = useMemo(() => elements.filter((e) => e.locked), [elements]);

  // Keep dimension input drafts synced when selection, geometry, or scale changes
  useEffect(() => {
    if (!selectedEl) {
      setDimLenDraft('');
      setDimWDraft('');
      setDimHDraft('');
      return;
    }
    if ('x1' in selectedEl) {
      const len = Math.hypot(selectedEl.x2 - selectedEl.x1, selectedEl.y2 - selectedEl.y1);
      setDimLenDraft(pxToInputStr(len, scale));
    } else if ('w' in selectedEl && 'h' in selectedEl) {
      setDimWDraft(pxToInputStr(selectedEl.w, scale));
      setDimHDraft(pxToInputStr(selectedEl.h, scale));
    }
  }, [selectedEl, scale]);

  const commitElements = useCallback(
    (next: BuilderElement[]) => {
      setElements(next);
      setHistory((prev) => {
        const sliced = prev.slice(0, histIdx + 1);
        return [...sliced, next].slice(-40);
      });
      setHistIdx((idx) => Math.min(idx + 1, 39));
    },
    [histIdx]
  );

  const undo = useCallback(() => {
    if (histIdx <= 0) return;
    const prevIdx = histIdx - 1;
    setHistIdx(prevIdx);
    setElements(history[prevIdx]);
  }, [histIdx, history]);

  const redo = useCallback(() => {
    if (histIdx >= history.length - 1) return;
    const nextIdx = histIdx + 1;
    setHistIdx(nextIdx);
    setElements(history[nextIdx]);
  }, [histIdx, history]);

  const updateSelected = useCallback(
    (patch: Partial<BuilderElement>, recordHistory = true) => {
      if (!selectedId) return;
      const next = elements.map((el) =>
        el.id === selectedId ? ({ ...el, ...patch } as BuilderElement) : el
      );
      if (recordHistory) commitElements(next);
      else setElements(next);
    },
    [selectedId, elements, commitElements]
  );

  const toggleLockSelected = useCallback(() => {
    if (!selectedEl) return;
    const nextLocked = !selectedEl.locked;
    updateSelected({ locked: nextLocked });
    // Deselect when locking so user can immediately drag overlapping elements without friction
    if (nextLocked) {
      setSelectedId(null);
    }
  }, [selectedEl, updateSelected]);

  const unlockElement = (id: string) => {
    commitElements(elements.map((e) => (e.id === id ? { ...e, locked: false } : e)));
    setSelectedId(id);
    setTool('select');
  };

  const lockByType = (type: BuilderElement['type'], locked: boolean) => {
    commitElements(elements.map((e) => (e.type === type ? { ...e, locked } : e)));
    if (locked && selectedEl?.type === type) setSelectedId(null);
  };

  const unlockAll = () => {
    commitElements(elements.map((e) => ({ ...e, locked: false })));
  };

  const deleteSelected = useCallback(() => {
    if (!selectedEl || selectedEl.locked) return;
    commitElements(elements.filter((e) => e.id !== selectedEl.id));
    setSelectedId(null);
  }, [selectedEl, elements, commitElements]);

  const duplicateSelected = useCallback(() => {
    if (!selectedEl) return;
    const copy = structuredClone(selectedEl) as BuilderElement;
    copy.id = uid();
    copy.locked = false;
    if ('x' in copy && 'y' in copy) {
      copy.x += 20;
      copy.y += 20;
    } else if ('x1' in copy) {
      copy.x1 += 20;
      copy.y1 += 20;
      copy.x2 += 20;
      copy.y2 += 20;
    }
    commitElements([...elements, copy]);
    setSelectedId(copy.id);
  }, [selectedEl, elements, commitElements]);

  // Apply typed exact length to selected Wall / Door / Window
  const applyLinearLength = () => {
    if (!selectedEl || !('x1' in selectedEl) || selectedEl.locked) return;
    const parsed = parseFloat(dimLenDraft.replace(',', '.'));
    if (!Number.isFinite(parsed) || parsed <= 0) return;
    const targetPx = Math.max(12, Math.min(CANVAS_W, inputValToPx(parsed, scale)));
    const dx = selectedEl.x2 - selectedEl.x1;
    const dy = selectedEl.y2 - selectedEl.y1;
    const curLen = Math.hypot(dx, dy);
    const ux = curLen > 0.01 ? dx / curLen : 1;
    const uy = curLen > 0.01 ? dy / curLen : 0;
    const nx2 = Math.max(20, Math.min(CANVAS_W - 20, Math.round(selectedEl.x1 + ux * targetPx)));
    const ny2 = Math.max(20, Math.min(CANVAS_H - 20, Math.round(selectedEl.y1 + uy * targetPx)));
    updateSelected({ x2: nx2, y2: ny2 } as Partial<BuilderElement>);
  };

  // Apply typed exact Width / Height to selected Room / Stairs / Fixture
  const applyBoxSize = (axis: 'w' | 'h') => {
    if (!selectedEl || !('w' in selectedEl) || selectedEl.locked) return;
    const raw = axis === 'w' ? dimWDraft : dimHDraft;
    const parsed = parseFloat(raw.replace(',', '.'));
    if (!Number.isFinite(parsed) || parsed <= 0) return;
    const maxPx = axis === 'w' ? CANVAS_W - selectedEl.x - 20 : CANVAS_H - selectedEl.y - 20;
    const targetPx = Math.max(20, Math.min(maxPx, Math.round(inputValToPx(parsed, scale))));
    updateSelected({ [axis]: targetPx } as Partial<BuilderElement>);
  };

  const applyFloorWidth = (raw: string) => {
    setFloorWidthDraft(raw);
    const parsed = parseFloat(raw.replace(',', '.'));
    if (Number.isFinite(parsed) && parsed >= 2 && parsed <= 120) {
      setScale((prev) => ({ ...prev, floorWidthMeters: parsed }));
    }
  };

  // Keyboard shortcuts inside builder
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        duplicateSelected();
      } else if (e.key.toLowerCase() === 'l' && selectedId) {
        e.preventDefault();
        toggleLockSelected();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedId) {
          e.preventDefault();
          deleteSelected();
        }
      } else if (e.key === 'Escape') {
        setTool('select');
        setSelectedId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo, duplicateSelected, deleteSelected, toggleLockSelected, selectedId]);

  const snap = (v: number) => (snapToGrid ? Math.round(v / GRID_STEP) * GRID_STEP : Math.round(v));

  const clientToSvgRaw = (e: React.MouseEvent<SVGSVGElement> | React.PointerEvent<SVGSVGElement>): { x: number; y: number } => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * CANVAS_W,
      y: ((e.clientY - rect.top) / rect.height) * CANVAS_H,
    };
  };

  const clientToSvg = (e: React.PointerEvent<SVGSVGElement>): { x: number; y: number } => {
    const raw = clientToSvgRaw(e);
    return {
      x: Math.max(20, Math.min(CANVAS_W - 20, snap(raw.x))),
      y: Math.max(20, Math.min(CANVAS_H - 20, snap(raw.y))),
    };
  };

  const orthoLock = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    forceOrtho: boolean
  ): { x: number; y: number } => {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const ang = Math.abs(Math.atan2(dy, dx));
    const nearHoriz = ang < 0.14 || Math.abs(ang - Math.PI) < 0.14;
    const nearVert = Math.abs(ang - Math.PI / 2) < 0.14;
    if (forceOrtho) {
      return Math.abs(dx) >= Math.abs(dy) ? { x: x2, y: y1 } : { x: x1, y: y2 };
    }
    if (nearHoriz) return { x: x2, y: y1 };
    if (nearVert) return { x: x1, y: y2 };
    return { x: x2, y: y2 };
  };

  const handleSvgPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    setShowTemplates(false);
    setShowScalePopover(false);
    setShowLockedMenu(false);
    const raw = clientToSvgRaw(e);
    const pt = clientToSvg(e);
    const now = performance.now();

    // Double-click while ANY drawing tool is active: switch to Select & pick element under cursor
    if (tool !== 'select') {
      const prevDown = lastDownRef.current;
      const isDoubleTap =
        prevDown !== null &&
        now - prevDown.time < 360 &&
        Math.hypot(raw.x - prevDown.x, raw.y - prevDown.y) < 26;

      if (isDoubleTap) {
        lastDownRef.current = null;
        const qc = quickCreatedRef.current;
        let workingElements = elements;
        let removedStray = false;
        if (qc && now - qc.time < 420 && Math.hypot(raw.x - qc.x, raw.y - qc.y) < 28) {
          workingElements = elements.filter((el) => el.id !== qc.id);
          removedStray = workingElements.length !== elements.length;
          quickCreatedRef.current = null;
        }
        const sortedForHit = [...workingElements].sort(
          (a, b) => layerOrder[a.type] - layerOrder[b.type]
        );
        const hit = hitTestUnlockedElement(raw.x, raw.y, sortedForHit);
        if (hit) {
          if (removedStray) {
            setElements(workingElements);
            setHistory((prev) => {
              const trimmed = prev.slice(0, Math.max(1, histIdx));
              return trimmed.length > 0 ? trimmed : [workingElements];
            });
            setHistIdx((idx) => Math.max(0, idx - 1));
          }
          setTool('select');
          setSelectedId(hit.id);
          setActiveColor(hit.color);
          return;
        }
      }
      lastDownRef.current = { time: now, x: raw.x, y: raw.y };
    }

    if (tool === 'select') {
      setSelectedId(null);
      return;
    }

    if (tool === 'label') {
      const el: BuilderLabel = {
        id: uid(),
        type: 'label',
        x: pt.x,
        y: pt.y,
        text: 'Zone Label',
        color: activeColor,
        fontSize: 18,
      };
      quickCreatedRef.current = { id: el.id, time: now, x: raw.x, y: raw.y };
      commitElements([...elements, el]);
      setSelectedId(el.id);
      setTool('select');
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ kind: 'draw', startX: pt.x, startY: pt.y, curX: pt.x, curY: pt.y });
  };

  const handleElementPointerDown = (e: React.PointerEvent, el: BuilderElement) => {
    if (tool !== 'select') return;
    // Locked elements cannot be accidentally selected/dragged unless holding Alt to inspect/unlock
    if (el.locked) {
      if (e.altKey) {
        e.stopPropagation();
        setSelectedId(el.id);
      }
      return;
    }
    e.stopPropagation();
    setSelectedId(el.id);
    setActiveColor(el.color);
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const sx = ((e.clientX - rect.left) / rect.width) * CANVAS_W;
    const sy = ((e.clientY - rect.top) / rect.height) * CANVAS_H;
    svg.setPointerCapture(e.pointerId);
    setDrag({ kind: 'move', id: el.id, startX: sx, startY: sy, orig: structuredClone(el) });
  };

  const handleHandlePointerDown = (
    e: React.PointerEvent,
    el: BuilderElement,
    handle: 'p1' | 'p2' | 'nw' | 'ne' | 'sw' | 'se'
  ) => {
    if (el.locked) return;
    e.stopPropagation();
    const svg = svgRef.current;
    if (!svg) return;
    svg.setPointerCapture(e.pointerId);
    setDrag({ kind: 'handle', id: el.id, handle, orig: structuredClone(el) });
  };

  const handleSvgPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!drag) return;
    const pt = clientToSvg(e);

    if (drag.kind === 'draw') {
      const locked =
        tool === 'wall' || tool === 'door' || tool === 'window'
          ? orthoLock(drag.startX, drag.startY, pt.x, pt.y, e.shiftKey)
          : pt;
      setDrag({ ...drag, curX: locked.x, curY: locked.y });
      return;
    }

    if (drag.kind === 'move') {
      const svg = svgRef.current;
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
      const sx = ((e.clientX - rect.left) / rect.width) * CANVAS_W;
      const sy = ((e.clientY - rect.top) / rect.height) * CANVAS_H;
      const dx = snap(sx - drag.startX);
      const dy = snap(sy - drag.startY);
      const o = drag.orig;
      setElements((prev) =>
        prev.map((el) => {
          if (el.id !== drag.id) return el;
          if ('x' in o && 'y' in o) {
            return { ...o, x: o.x + dx, y: o.y + dy } as BuilderElement;
          }
          if ('x1' in o) {
            return {
              ...o,
              x1: o.x1 + dx,
              y1: o.y1 + dy,
              x2: o.x2 + dx,
              y2: o.y2 + dy,
            } as BuilderElement;
          }
          return el;
        })
      );
      return;
    }

    if (drag.kind === 'handle') {
      const o = drag.orig;
      setElements((prev) =>
        prev.map((el) => {
          if (el.id !== drag.id) return el;
          if ('x1' in o && (drag.handle === 'p1' || drag.handle === 'p2')) {
            if (drag.handle === 'p1') {
              const lk = orthoLock(o.x2, o.y2, pt.x, pt.y, e.shiftKey);
              return { ...o, x1: lk.x, y1: lk.y } as BuilderElement;
            }
            const lk = orthoLock(o.x1, o.y1, pt.x, pt.y, e.shiftKey);
            return { ...o, x2: lk.x, y2: lk.y } as BuilderElement;
          }
          if ('w' in o && 'h' in o) {
            let x1 = o.x;
            let y1 = o.y;
            let x2 = o.x + o.w;
            let y2 = o.y + o.h;
            if (drag.handle === 'nw' || drag.handle === 'sw') x1 = pt.x;
            if (drag.handle === 'ne' || drag.handle === 'se') x2 = pt.x;
            if (drag.handle === 'nw' || drag.handle === 'ne') y1 = pt.y;
            if (drag.handle === 'sw' || drag.handle === 'se') y2 = pt.y;
            const nx = Math.min(x1, x2);
            const ny = Math.min(y1, y2);
            const nw = Math.max(20, Math.abs(x2 - x1));
            const nh = Math.max(20, Math.abs(y2 - y1));
            return { ...o, x: nx, y: ny, w: nw, h: nh } as BuilderElement;
          }
          return el;
        })
      );
    }
  };

  const handleSvgPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!drag) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }

    if (drag.kind === 'draw') {
      const { startX, startY, curX, curY } = drag;
      const dist = Math.hypot(curX - startX, curY - startY);
      let created: BuilderElement | null = null;

      if (tool === 'room') {
        const x = Math.min(startX, curX);
        const y = Math.min(startY, curY);
        const w = Math.max(40, Math.abs(curX - startX));
        const h = Math.max(40, Math.abs(curY - startY));
        if (dist >= 12) {
          const roomNum = elements.filter((el) => el.type === 'room').length + 1;
          created = {
            id: uid(),
            type: 'room',
            x,
            y,
            w,
            h,
            color: activeColor,
            fillOpacity: roomOpacity,
            label: `Room ${roomNum}`,
          };
        }
      } else if (tool === 'wall') {
        if (dist >= 12) {
          created = {
            id: uid(),
            type: 'wall',
            x1: startX,
            y1: startY,
            x2: curX,
            y2: curY,
            color: activeColor,
            strokeWidth: wallThickness,
          };
        }
      } else if (tool === 'door') {
        // Standard ~0.9m door if clicked without dragging
        const defaultDoorPx = scale.useScale ? Math.max(40, Math.round(0.9 * pxPerMeter(scale))) : 80;
        const x2 = dist >= 16 ? curX : startX + defaultDoorPx;
        const y2 = dist >= 16 ? curY : startY;
        created = {
          id: uid(),
          type: 'door',
          x1: startX,
          y1: startY,
          x2,
          y2,
          color: activeColor,
          flip: false,
          mirror: false,
        };
      } else if (tool === 'window') {
        const defaultWinPx = scale.useScale ? Math.max(50, Math.round(1.2 * pxPerMeter(scale))) : 100;
        const x2 = dist >= 16 ? curX : startX + defaultWinPx;
        const y2 = dist >= 16 ? curY : startY;
        created = {
          id: uid(),
          type: 'window',
          x1: startX,
          y1: startY,
          x2,
          y2,
          color: activeColor,
        };
      } else if (tool === 'stairs') {
        const x = Math.min(startX, curX);
        const y = Math.min(startY, curY);
        const w = dist >= 16 ? Math.max(40, Math.abs(curX - startX)) : 100;
        const h = dist >= 16 ? Math.max(40, Math.abs(curY - startY)) : 180;
        created = {
          id: uid(),
          type: 'stairs',
          x,
          y,
          w,
          h,
          color: activeColor,
          direction: w >= h ? 'right' : 'up',
        };
      } else if (tool === 'fixture') {
        const x = Math.min(startX, curX);
        const y = Math.min(startY, curY);
        const w = dist >= 14 ? Math.max(30, Math.abs(curX - startX)) : 100;
        const h = dist >= 14 ? Math.max(30, Math.abs(curY - startY)) : 60;
        created = {
          id: uid(),
          type: 'fixture',
          x,
          y,
          w,
          h,
          color: activeColor,
          shape: fixtureShape,
          label: '',
        };
      }

      if (created) {
        if (dist < 16) {
          const raw = clientToSvgRaw(e);
          quickCreatedRef.current = { id: created.id, time: performance.now(), x: raw.x, y: raw.y };
        } else {
          quickCreatedRef.current = null;
        }
        commitElements([...elements, created]);
        setSelectedId(created.id);
      }
    } else {
      quickCreatedRef.current = null;
      commitElements(elements);
    }
    setDrag(null);
  };

  const handleApplyColor = (hex: string) => {
    setActiveColor(hex);
    if (selectedId && !selectedEl?.locked) {
      updateSelected({ color: hex });
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const cleanName = floorName.trim() || 'Custom Floorplan';
      const svgText = serializeBlueprintToSvg(elements, cleanName, showBlueprintGrid, scale);
      const slug =
        cleanName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') || 'floorplan';
      const file = new File([svgText], `${slug}.svg`, { type: 'image/svg+xml' });
      await onSave(cleanName, file, editingFloorId);
      onClose();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save floorplan');
    } finally {
      setSaving(false);
    }
  };

  const sendLayer = (dir: 'front' | 'back') => {
    if (!selectedId) return;
    const item = elements.find((e) => e.id === selectedId);
    if (!item) return;
    const rest = elements.filter((e) => e.id !== selectedId);
    commitElements(dir === 'front' ? [...rest, item] : [item, ...rest]);
  };

  const templates = useMemo(() => starterTemplates(), []);

  const floorHeightMeters = (CANVAS_H / pxPerMeter(scale)).toFixed(1);

  const TOOLS: Array<{
    id: BuilderTool;
    label: string;
    icon: React.ReactNode;
    defaultColor?: string;
    hint: string;
  }> = [
    {
      id: 'select',
      label: 'Select',
      icon: <MousePointer2 className="w-3.5 h-3.5" />,
      hint: 'Click to select, drag to move/resize · Press L to lock selected item',
    },
    {
      id: 'room',
      label: 'Room / Floor',
      icon: <BoxSelect className="w-3.5 h-3.5" />,
      defaultColor: '#22d3ee',
      hint: 'Drag to draw a tinted floor zone with room label & live area',
    },
    {
      id: 'wall',
      label: 'Wall',
      icon: <Minus className="w-3.5 h-3.5" />,
      defaultColor: '#94a3b8',
      hint: 'Drag to draw structural walls (auto-snaps straight; type exact length after)',
    },
    {
      id: 'door',
      label: 'Door',
      icon: <DoorOpen className="w-3.5 h-3.5" />,
      defaultColor: '#22d3ee',
      hint: 'Drag along a wall (or click for 0.9m door) — flip swing side & mirror hinge anytime',
    },
    {
      id: 'window',
      label: 'Window',
      icon: <Square className="w-3.5 h-3.5" />,
      defaultColor: '#38bdf8',
      hint: 'Drag along a wall to place a glowing double-pane window',
    },
    {
      id: 'stairs',
      label: 'Stairs',
      icon: <LayoutTemplate className="w-3.5 h-3.5" />,
      defaultColor: '#38bdf8',
      hint: 'Drag to place a staircase between floors',
    },
    {
      id: 'fixture',
      label: 'Item / Block',
      icon: <PaintBucket className="w-3.5 h-3.5" />,
      defaultColor: '#a78bfa',
      hint: 'Drag to place furniture, sauna bench, island, or rack',
    },
    {
      id: 'label',
      label: 'Text',
      icon: <Type className="w-3.5 h-3.5" />,
      defaultColor: '#f8fafc',
      hint: 'Click anywhere to place a text label',
    },
  ];

  // Live SVG Dimension Pill helper
  const renderDimensionPill = (x: number, y: number, text: string, accent = '#22d3ee') => {
    const estW = Math.max(76, text.length * 6.8 + 16);
    return (
      <g pointerEvents="none">
        <rect
          x={x - estW / 2}
          y={y - 11}
          width={estW}
          height={22}
          rx={6}
          fill="rgba(5, 11, 24, 0.92)"
          stroke={accent}
          strokeOpacity={0.75}
          strokeWidth={1.2}
        />
        <text
          x={x}
          y={y + 0.5}
          fill="#e0f2fe"
          fontSize={11}
          fontWeight={700}
          textAnchor="middle"
          dominantBaseline="middle"
          fontFamily="ui-monospace, monospace"
        >
          {text}
        </text>
      </g>
    );
  };

  // Render an SVG element inside the live interactive editor
  const renderLiveElement = (el: BuilderElement) => {
    const isSel = el.id === selectedId;
    const isLocked = Boolean(el.locked);
    // Locked elements pass pointer clicks straight through in Select mode so they NEVER get accidentally moved!
    const cursorCls =
      tool !== 'select'
        ? 'pointer-events-none'
        : isLocked
          ? 'pointer-events-none'
          : 'cursor-move';

    const lockBadge = (bx: number, by: number) =>
      isLocked ? (
        <g pointerEvents="none" opacity={0.85}>
          <rect
            x={bx - 9}
            y={by - 9}
            width={18}
            height={18}
            rx={4}
            fill="rgba(15, 23, 42, 0.9)"
            stroke="#f59e0b"
            strokeWidth={1.2}
          />
          <text
            x={bx}
            y={by + 1}
            fill="#fbbf24"
            fontSize={10}
            fontWeight={700}
            textAnchor="middle"
            dominantBaseline="middle"
          >
            🔒
          </text>
        </g>
      ) : null;

    if (el.type === 'room') {
      const dimSub =
        scale.useScale && scale.showDimensions
          ? `${(el.w / pxPerMeter(scale)).toFixed(2)}m × ${(el.h / pxPerMeter(scale)).toFixed(2)}m`
          : '';
      return (
        <g key={el.id} className={cursorCls} onPointerDown={(e) => handleElementPointerDown(e, el)}>
          <rect
            x={el.x}
            y={el.y}
            width={el.w}
            height={el.h}
            rx={4}
            fill={el.color}
            fillOpacity={el.fillOpacity}
            stroke={isSel ? (isLocked ? '#fbbf24' : '#67e8f9') : el.color}
            strokeOpacity={isSel ? 1 : 0.65}
            strokeWidth={isSel ? 2.5 : 2}
            strokeDasharray={isSel ? '6 3' : undefined}
          />
          {el.label && (
            <text
              x={el.x + el.w / 2}
              y={el.y + el.h / 2 - (dimSub ? 5 : 0)}
              fill={el.color}
              fillOpacity={0.9}
              fontSize={18}
              fontWeight={600}
              textAnchor="middle"
              dominantBaseline="middle"
              style={{ userSelect: 'none' }}
            >
              {el.label}
            </text>
          )}
          {dimSub && (
            <text
              x={el.x + el.w / 2}
              y={el.y + el.h / 2 + (el.label ? 17 : 0)}
              fill={el.color}
              fillOpacity={0.62}
              fontSize={12}
              fontFamily="ui-monospace, monospace"
              textAnchor="middle"
              dominantBaseline="middle"
              style={{ userSelect: 'none' }}
            >
              {dimSub}
            </text>
          )}
          {lockBadge(el.x + 16, el.y + 16)}
        </g>
      );
    }

    if (el.type === 'wall') {
      return (
        <g key={el.id} className={cursorCls} onPointerDown={(e) => handleElementPointerDown(e, el)}>
          <line
            x1={el.x1}
            y1={el.y1}
            x2={el.x2}
            y2={el.y2}
            stroke="transparent"
            strokeWidth={Math.max(18, el.strokeWidth + 10)}
            strokeLinecap="round"
          />
          <line
            x1={el.x1}
            y1={el.y1}
            x2={el.x2}
            y2={el.y2}
            stroke={isSel ? (isLocked ? '#fbbf24' : '#22d3ee') : el.color}
            strokeOpacity={isSel ? 0.45 : 0.22}
            strokeWidth={el.strokeWidth + 6}
            strokeLinecap="round"
          />
          <line
            x1={el.x1}
            y1={el.y1}
            x2={el.x2}
            y2={el.y2}
            stroke={el.color}
            strokeWidth={el.strokeWidth}
            strokeLinecap="round"
          />
          {lockBadge((el.x1 + el.x2) / 2, (el.y1 + el.y2) / 2)}
        </g>
      );
    }

    if (el.type === 'door') {
      const { len, hingeX, hingeY, latchX, latchY, openX, openY, sweepFlag } = doorGeometry(el);
      return (
        <g key={el.id} className={cursorCls} onPointerDown={(e) => handleElementPointerDown(e, el)}>
          <line
            x1={el.x1}
            y1={el.y1}
            x2={el.x2}
            y2={el.y2}
            stroke="transparent"
            strokeWidth={24}
          />
          <line x1={el.x1} y1={el.y1} x2={el.x2} y2={el.y2} stroke="#070d1b" strokeWidth={13} />
          <line
            x1={hingeX}
            y1={hingeY}
            x2={openX}
            y2={openY}
            stroke={isSel ? '#67e8f9' : el.color}
            strokeWidth={3.5}
            strokeLinecap="round"
          />
          <path
            d={`M ${openX} ${openY} A ${len} ${len} 0 0 ${sweepFlag} ${latchX} ${latchY}`}
            fill="none"
            stroke={el.color}
            strokeOpacity={0.62}
            strokeWidth={1.8}
            strokeDasharray="5 4"
          />
          <circle cx={hingeX} cy={hingeY} r={4} fill={el.color} />
          {lockBadge((el.x1 + el.x2) / 2, (el.y1 + el.y2) / 2)}
        </g>
      );
    }

    if (el.type === 'window') {
      const dx = el.x2 - el.x1;
      const dy = el.y2 - el.y1;
      const len = Math.max(1, Math.hypot(dx, dy));
      const nx = (-dy / len) * 3.2;
      const ny = (dx / len) * 3.2;
      return (
        <g key={el.id} className={cursorCls} onPointerDown={(e) => handleElementPointerDown(e, el)}>
          <line x1={el.x1} y1={el.y1} x2={el.x2} y2={el.y2} stroke="transparent" strokeWidth={20} />
          <line x1={el.x1} y1={el.y1} x2={el.x2} y2={el.y2} stroke="#070d1b" strokeWidth={14} />
          <line
            x1={el.x1 + nx}
            y1={el.y1 + ny}
            x2={el.x2 + nx}
            y2={el.y2 + ny}
            stroke={el.color}
            strokeWidth={2}
          />
          <line
            x1={el.x1 - nx}
            y1={el.y1 - ny}
            x2={el.x2 - nx}
            y2={el.y2 - ny}
            stroke={el.color}
            strokeWidth={2}
          />
          <line
            x1={el.x1}
            y1={el.y1}
            x2={el.x2}
            y2={el.y2}
            stroke={isSel ? '#67e8f9' : el.color}
            strokeOpacity={0.4}
            strokeWidth={6}
          />
          {lockBadge((el.x1 + el.x2) / 2, (el.y1 + el.y2) / 2)}
        </g>
      );
    }

    if (el.type === 'stairs') {
      const horiz = el.direction === 'right' || el.direction === 'left';
      const steps = Math.max(4, Math.floor((horiz ? el.w : el.h) / 16));
      const cx = el.x + el.w / 2;
      const cy = el.y + el.h / 2;
      const pad = 16;
      const ax1 = el.direction === 'right' ? el.x + pad : el.direction === 'left' ? el.x + el.w - pad : cx;
      const ax2 = el.direction === 'right' ? el.x + el.w - pad : el.direction === 'left' ? el.x + pad : cx;
      const ay1 = el.direction === 'down' ? el.y + pad : el.direction === 'up' ? el.y + el.h - pad : cy;
      const ay2 = el.direction === 'down' ? el.y + el.h - pad : el.direction === 'up' ? el.y + pad : cy;
      return (
        <g key={el.id} className={cursorCls} onPointerDown={(e) => handleElementPointerDown(e, el)}>
          <rect
            x={el.x}
            y={el.y}
            width={el.w}
            height={el.h}
            rx={3}
            fill={el.color}
            fillOpacity={0.12}
            stroke={isSel ? '#67e8f9' : el.color}
            strokeWidth={isSel ? 2.4 : 2}
          />
          {Array.from({ length: steps - 1 }, (_, idx) => {
            const i = idx + 1;
            return horiz ? (
              <line
                key={i}
                x1={el.x + (el.w * i) / steps}
                y1={el.y}
                x2={el.x + (el.w * i) / steps}
                y2={el.y + el.h}
                stroke={el.color}
                strokeOpacity={0.55}
                strokeWidth={1.5}
              />
            ) : (
              <line
                key={i}
                x1={el.x}
                y1={el.y + (el.h * i) / steps}
                x2={el.x + el.w}
                y2={el.y + (el.h * i) / steps}
                stroke={el.color}
                strokeOpacity={0.55}
                strokeWidth={1.5}
              />
            );
          })}
          <line x1={ax1} y1={ay1} x2={ax2} y2={ay2} stroke={el.color} strokeWidth={2.2} />
          <circle cx={ax2} cy={ay2} r={4} fill={el.color} />
          {lockBadge(el.x + 14, el.y + 14)}
        </g>
      );
    }

    if (el.type === 'fixture') {
      const cx = el.x + el.w / 2;
      const cy = el.y + el.h / 2;
      return (
        <g key={el.id} className={cursorCls} onPointerDown={(e) => handleElementPointerDown(e, el)}>
          {el.shape === 'circle' ? (
            <ellipse
              cx={cx}
              cy={cy}
              rx={el.w / 2}
              ry={el.h / 2}
              fill={el.color}
              fillOpacity={0.16}
              stroke={isSel ? '#67e8f9' : el.color}
              strokeWidth={isSel ? 2.4 : 1.8}
            />
          ) : (
            <rect
              x={el.x}
              y={el.y}
              width={el.w}
              height={el.h}
              rx={6}
              fill={el.color}
              fillOpacity={0.16}
              stroke={isSel ? '#67e8f9' : el.color}
              strokeWidth={isSel ? 2.4 : 1.8}
            />
          )}
          {el.label && (
            <text
              x={cx}
              y={cy}
              fill={el.color}
              fontSize={13}
              fontWeight={600}
              textAnchor="middle"
              dominantBaseline="middle"
              style={{ userSelect: 'none' }}
            >
              {el.label}
            </text>
          )}
          {lockBadge(el.x + 14, el.y + 14)}
        </g>
      );
    }

    return (
      <g key={el.id} className={cursorCls} onPointerDown={(e) => handleElementPointerDown(e, el)}>
        {isSel && (
          <rect
            x={el.x - 70}
            y={el.y - 16}
            width={140}
            height={32}
            rx={6}
            fill="rgba(34,211,238,0.1)"
            stroke="#22d3ee"
            strokeDasharray="4 3"
          />
        )}
        <text
          x={el.x}
          y={el.y}
          fill={el.color}
          fontSize={el.fontSize}
          fontWeight={700}
          textAnchor="middle"
          dominantBaseline="middle"
          style={{ userSelect: 'none' }}
        >
          {el.text}
        </text>
        {lockBadge(el.x + 68, el.y - 12)}
      </g>
    );
  };

  const layerOrder: Record<BuilderElement['type'], number> = {
    room: 0,
    stairs: 1,
    fixture: 2,
    wall: 3,
    window: 4,
    door: 5,
    label: 6,
  };
  const orderedForRender = useMemo(
    () => [...elements].sort((a, b) => layerOrder[a.type] - layerOrder[b.type]),
    [elements]
  );

  // Selected element live measurements
  const selectedMetrics = useMemo(() => {
    if (!selectedEl) return null;
    if ('x1' in selectedEl) {
      const lenPx = Math.hypot(selectedEl.x2 - selectedEl.x1, selectedEl.y2 - selectedEl.y1);
      return {
        kind: 'line' as const,
        lenPx,
        dualText: formatDualLengthFull(lenPx, scale),
        midX: (selectedEl.x1 + selectedEl.x2) / 2,
        midY: (selectedEl.y1 + selectedEl.y2) / 2,
      };
    }
    if ('w' in selectedEl && 'h' in selectedEl) {
      const ppm = pxPerMeter(scale);
      const areaM2 = (selectedEl.w / ppm) * (selectedEl.h / ppm);
      const areaFt2 = areaM2 * 10.7639;
      return {
        kind: 'box' as const,
        wPx: selectedEl.w,
        hPx: selectedEl.h,
        wText: formatDualLengthCompact(selectedEl.w, scale),
        hText: formatDualLengthCompact(selectedEl.h, scale),
        areaText: scale.useScale ? `${areaM2.toFixed(1)} m² (${Math.round(areaFt2)} ft²)` : '',
      };
    }
    return null;
  }, [selectedEl, scale]);

  const unitSuffix = scale.useScale ? scale.inputUnit : 'px';

  return (
    <div className="fixed inset-0 bg-slate-950/90 backdrop-blur-md z-50 flex flex-col">
      {/* Top Studio Header Bar */}
      <div className="h-14 shrink-0 border-b border-slate-800 bg-[#070d1b] px-4 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="px-2 py-1 rounded-lg bg-cyan-500/15 border border-cyan-500/40 text-cyan-300 font-mono text-[11px] font-bold tracking-wider shrink-0">
            BLUEPRINT BUILDER
          </div>
          <input
            type="text"
            value={floorName}
            onChange={(e) => setFloorName(e.target.value)}
            placeholder="Floor name (e.g. Ground Floor)"
            className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 focus:border-cyan-400 text-xs font-medium text-slate-100 outline-none w-40"
          />
          {!editingFloorId && (
            <div className="hidden 2xl:flex items-center gap-1">
              {FLOOR_PRESETS.slice(0, 3).map((p) => (
                <button
                  key={p}
                  onClick={() => setFloorName(p)}
                  className={`px-2 py-1 rounded-md text-[10px] border transition ${
                    floorName === p
                      ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40'
                      : 'bg-slate-900/80 text-slate-400 border-slate-800 hover:text-slate-200'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Center Scale / Locks / Grid / Templates Controls */}
        <div className="flex items-center gap-1.5">
          <button
            onClick={undo}
            disabled={histIdx <= 0}
            className="p-1.5 rounded-lg bg-slate-900 border border-slate-800 hover:bg-slate-800 disabled:opacity-35 text-slate-300"
            title="Undo (Ctrl+Z)"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            onClick={redo}
            disabled={histIdx >= history.length - 1}
            className="p-1.5 rounded-lg bg-slate-900 border border-slate-800 hover:bg-slate-800 disabled:opacity-35 text-slate-300"
            title="Redo (Ctrl+Y)"
          >
            <Redo2 className="w-4 h-4" />
          </button>

          <span className="h-5 w-px bg-slate-800 mx-0.5" />

          {/* Floor Scale & Units Popover */}
          <div className="relative">
            <button
              onClick={() => {
                setShowScalePopover((v) => !v);
                setShowLockedMenu(false);
                setShowTemplates(false);
              }}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition ${
                scale.useScale
                  ? 'bg-emerald-500/15 text-emerald-200 border-emerald-500/40'
                  : 'bg-slate-900 text-slate-300 border-slate-700'
              }`}
              title="Configure real-world floor dimensions & units (or switch to Freeform)"
            >
              <Ruler className="w-3.5 h-3.5" />
              {scale.useScale ? (
                <span className="font-mono text-[11px]">
                  {scale.floorWidthMeters}m × {floorHeightMeters}m
                </span>
              ) : (
                <span>Freeform</span>
              )}
            </button>

            {showScalePopover && (
              <div className="absolute right-0 mt-1.5 w-72 rounded-xl bg-slate-900 border border-slate-700 shadow-2xl p-3.5 z-50 space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-100">Floor Scale &amp; Units</span>
                  <button
                    onClick={() => setScale((s) => ({ ...s, useScale: !s.useScale }))}
                    className={`px-2 py-0.5 rounded-md text-[11px] font-medium border transition ${
                      scale.useScale
                        ? 'bg-emerald-500/20 text-emerald-200 border-emerald-500/50'
                        : 'bg-slate-800 text-slate-400 border-slate-700'
                    }`}
                  >
                    {scale.useScale ? 'Scaled ON' : 'Freeform'}
                  </button>
                </div>

                {scale.useScale ? (
                  <>
                    <div className="space-y-1.5">
                      <label className="block text-[11px] text-slate-400">
                        Total Floorplan Width (meters)
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          type="number"
                          min={2}
                          max={120}
                          step={0.5}
                          value={floorWidthDraft}
                          onChange={(e) => applyFloorWidth(e.target.value)}
                          className="w-24 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 focus:border-cyan-400 text-slate-100 font-mono outline-none"
                        />
                        <span className="text-[11px] text-slate-400 font-mono">
                          × {floorHeightMeters}m
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-500 font-mono">
                        Imperial: {formatInchesFeet(scale.floorWidthMeters * INCHES_PER_METER)} ×{' '}
                        {formatInchesFeet((CANVAS_H / pxPerMeter(scale)) * INCHES_PER_METER)}
                      </div>
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {[8, 10, 14, 20, 30].map((m) => (
                          <button
                            key={m}
                            onClick={() => applyFloorWidth(String(m))}
                            className={`px-2 py-0.5 rounded text-[10px] font-mono border ${
                              Math.abs(scale.floorWidthMeters - m) < 0.05
                                ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40'
                                : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-slate-200'
                            }`}
                          >
                            {m}m
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-1 border-t border-slate-800">
                      <span className="text-[11px] text-slate-400">Input Unit</span>
                      <div className="flex items-center gap-1">
                        {(
                          [
                            ['m', 'Meters (m)'],
                            ['in', 'Inches (in)'],
                          ] as const
                        ).map(([u, lbl]) => (
                          <button
                            key={u}
                            onClick={() => setScale((s) => ({ ...s, inputUnit: u }))}
                            className={`px-2 py-0.5 rounded text-[10px] border ${
                              scale.inputUnit === u
                                ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/50'
                                : 'bg-slate-950 text-slate-400 border-slate-800'
                            }`}
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                    </div>

                    <label className="flex items-center justify-between pt-1 border-t border-slate-800 cursor-pointer">
                      <span className="text-[11px] text-slate-300">Show room sizes on map</span>
                      <input
                        type="checkbox"
                        checked={scale.showDimensions}
                        onChange={(e) =>
                          setScale((s) => ({ ...s, showDimensions: e.target.checked }))
                        }
                        className="accent-cyan-400"
                      />
                    </label>
                    <div className="text-[10px] text-slate-500">
                      1 grid step = {formatDualLengthCompact(GRID_STEP, scale)} · Lengths always display in both m &amp; inches.
                    </div>
                  </>
                ) : (
                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    Freeform mode lets you sketch freely without real-world measurements. Toggle{' '}
                    <b className="text-emerald-300">Scaled ON</b> anytime to measure in meters &amp; inches.
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Element Locks Manager */}
          <div className="relative">
            <button
              onClick={() => {
                setShowLockedMenu((v) => !v);
                setShowScalePopover(false);
                setShowTemplates(false);
              }}
              className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs border transition ${
                lockedElements.length > 0
                  ? 'bg-amber-500/15 text-amber-200 border-amber-500/40'
                  : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
              }`}
              title="Manage locked elements (locked items won't accidentally move when dragging)"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Locks{lockedElements.length > 0 ? ` (${lockedElements.length})` : ''}</span>
            </button>

            {showLockedMenu && (
              <div className="absolute right-0 mt-1.5 w-64 rounded-xl bg-slate-900 border border-slate-700 shadow-2xl p-2.5 z-50 space-y-2 text-xs">
                <div className="text-[11px] font-semibold text-slate-200">Quick Layer Locks</div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    onClick={() => lockByType('room', true)}
                    className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-amber-500/20 text-slate-200 text-[11px] border border-slate-700"
                  >
                    Lock All Rooms
                  </button>
                  <button
                    onClick={() => lockByType('wall', true)}
                    className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-amber-500/20 text-slate-200 text-[11px] border border-slate-700"
                  >
                    Lock All Walls
                  </button>
                </div>

                {lockedElements.length > 0 ? (
                  <>
                    <div className="border-t border-slate-800 pt-2 flex items-center justify-between">
                      <span className="text-[10px] uppercase tracking-wider text-slate-400">
                        Locked Items ({lockedElements.length})
                      </span>
                      <button
                        onClick={unlockAll}
                        className="text-[11px] text-amber-300 hover:text-amber-200 underline"
                      >
                        Unlock All
                      </button>
                    </div>
                    <div className="max-h-40 overflow-y-auto space-y-1">
                      {lockedElements.map((el) => {
                        const title =
                          'label' in el && el.label
                            ? `${el.type}: ${el.label}`
                            : 'text' in el
                              ? `label: ${el.text}`
                              : `${el.type} (${el.id.slice(-4)})`;
                        return (
                          <div
                            key={el.id}
                            className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-slate-950/80 border border-slate-800"
                          >
                            <span className="truncate text-[11px] text-slate-300 capitalize">
                              {title}
                            </span>
                            <button
                              onClick={() => unlockElement(el.id)}
                              className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 text-[10px] shrink-0"
                            >
                              <Unlock className="w-3 h-3" />
                              Unlock
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </>
                ) : (
                  <p className="text-[11px] text-slate-500 pt-1 border-t border-slate-800">
                    No locked elements. Select any room or wall and press <kbd className="px-1 rounded bg-slate-800 text-slate-300">L</kbd> to lock it in place.
                  </p>
                )}
              </div>
            )}
          </div>

          <button
            onClick={() => setSnapToGrid((v) => !v)}
            className={`flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs border transition ${
              snapToGrid
                ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40'
                : 'bg-slate-900 text-slate-400 border-slate-800'
            }`}
            title="Snap corners & walls to blueprint grid"
          >
            <Grid className="w-3.5 h-3.5" />
            Snap
          </button>

          <button
            onClick={() => setShowBlueprintGrid((v) => !v)}
            className={`px-2 py-1.5 rounded-lg text-xs border transition ${
              showBlueprintGrid
                ? 'bg-slate-800 text-slate-200 border-slate-700'
                : 'bg-slate-900 text-slate-500 border-slate-800'
            }`}
            title="Show blueprint grid in saved floorplan"
          >
            Grid BG
          </button>

          <div className="relative">
            <button
              onClick={() => {
                setShowTemplates((v) => !v);
                setShowScalePopover(false);
                setShowLockedMenu(false);
              }}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-violet-500/20 hover:bg-violet-500/30 border border-violet-500/40 text-violet-200 text-xs font-medium transition"
            >
              <LayoutTemplate className="w-3.5 h-3.5" />
              Templates
            </button>
            {showTemplates && (
              <div className="absolute right-0 mt-1.5 w-60 rounded-xl bg-slate-900 border border-slate-700 shadow-2xl p-1.5 z-50 space-y-1">
                {Object.entries(templates).map(([key, tpl]) => (
                  <button
                    key={key}
                    onClick={() => {
                      commitElements(tpl.elements);
                      if (!editingFloorId) setFloorName(tpl.floorName);
                      setScale((s) => ({ ...s, floorWidthMeters: tpl.floorWidthMeters }));
                      setFloorWidthDraft(String(tpl.floorWidthMeters));
                      setSelectedId(null);
                      setTool('select');
                      setShowTemplates(false);
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-cyan-500/20 text-xs text-slate-200 transition"
                  >
                    {tpl.label}
                  </button>
                ))}
                <div className="border-t border-slate-800 pt-1">
                  <button
                    onClick={() => {
                      commitElements([]);
                      setSelectedId(null);
                      setShowTemplates(false);
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-rose-500/20 text-xs text-rose-300 transition"
                  >
                    Clear Canvas (Blank)
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Save & Cancel */}
        <div className="flex items-center gap-2 shrink-0">
          {saveError && <span className="text-xs text-rose-300">{saveError}</span>}
          <button
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs text-slate-300"
          >
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={saving}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-cyan-500 to-sky-500 hover:from-cyan-400 hover:to-sky-400 text-slate-950 font-semibold text-xs shadow-lg shadow-cyan-500/25 disabled:opacity-50 transition"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Saving…' : editingFloorId ? 'Update Blueprint' : 'Save Floorplan'}
          </button>
        </div>
      </div>

      {/* Tools + Color Bar */}
      <div className="border-b border-slate-800/80 bg-[#091122] px-4 py-2 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1">
          {TOOLS.map((t) => (
            <button
              key={t.id}
              onClick={() => {
                setTool(t.id);
                if (t.id !== 'select') {
                  setSelectedId(null);
                  if (t.defaultColor) setActiveColor(t.defaultColor);
                }
              }}
              title={t.hint}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition ${
                tool === t.id
                  ? 'bg-cyan-500/20 text-cyan-100 border-cyan-400/60 shadow-sm shadow-cyan-500/20'
                  : 'bg-slate-900/70 text-slate-300 border-slate-800 hover:bg-slate-800'
              }`}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))}
        </div>

        {/* Color Palette + Custom Picker */}
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-slate-400 font-medium">Color:</span>
          <div className="flex items-center gap-1">
            {PALETTE.map((c) => {
              const isCur = (selectedEl?.color || activeColor).toLowerCase() === c.hex.toLowerCase();
              return (
                <button
                  key={c.hex}
                  onClick={() => handleApplyColor(c.hex)}
                  title={c.name}
                  className={`w-5 h-5 rounded-full border-2 transition flex items-center justify-center ${
                    isCur ? 'border-white scale-110' : 'border-slate-800 hover:scale-110'
                  }`}
                  style={{ backgroundColor: c.hex }}
                >
                  {isCur && <Check className="w-3 h-3 text-slate-950 stroke-[3]" />}
                </button>
              );
            })}
            <label
              className="w-6 h-5 rounded-md border border-slate-700 bg-slate-900 overflow-hidden cursor-pointer flex items-center justify-center ml-1"
              title="Choose any custom color"
            >
              <input
                type="color"
                value={selectedEl?.color || activeColor}
                onChange={(e) => handleApplyColor(e.target.value)}
                className="w-8 h-8 -m-1 cursor-pointer bg-transparent border-0"
              />
            </label>
          </div>
        </div>
      </div>

      {/* Contextual Properties + Real-World Length Input Strip */}
      <div className="border-b border-slate-800/70 bg-[#070d1b]/95 px-4 py-1.5 min-h-[40px] flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2.5">
          {selectedEl ? (
            <>
              <span className="px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-300 font-mono text-[10px] uppercase">
                {selectedEl.type}
              </span>

              {/* Exact Length Input for Wall / Door / Window */}
              {'x1' in selectedEl && (
                <form
                  className="flex items-center gap-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    applyLinearLength();
                  }}
                >
                  <span className="text-slate-400">Length:</span>
                  <input
                    type="number"
                    step={scale.inputUnit === 'in' ? 1 : 0.05}
                    min={0.1}
                    disabled={Boolean(selectedEl.locked)}
                    value={dimLenDraft}
                    onChange={(e) => setDimLenDraft(e.target.value)}
                    onBlur={applyLinearLength}
                    className="w-20 px-2 py-0.5 rounded bg-slate-900 border border-slate-700 focus:border-cyan-400 font-mono text-xs text-slate-100 outline-none disabled:opacity-50"
                  />
                  {scale.useScale ? (
                    <button
                      type="button"
                      onClick={() =>
                        setScale((s) => ({ ...s, inputUnit: s.inputUnit === 'm' ? 'in' : 'm' }))
                      }
                      className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-cyan-300 font-mono text-[11px] border border-slate-700"
                      title="Click to switch input unit between meters (m) and inches (in)"
                    >
                      {unitSuffix}
                    </button>
                  ) : (
                    <span className="text-[11px] text-slate-500 font-mono">px</span>
                  )}
                  {scale.useScale && selectedMetrics?.kind === 'line' && (
                    <span className="text-[11px] text-slate-400 font-mono hidden lg:inline">
                      ({selectedMetrics.dualText})
                    </span>
                  )}
                </form>
              )}

              {/* Exact Width × Height Inputs for Room / Stairs / Fixture */}
              {'w' in selectedEl && 'h' in selectedEl && (
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-400">W:</span>
                  <input
                    type="number"
                    step={scale.inputUnit === 'in' ? 1 : 0.1}
                    min={0.1}
                    disabled={Boolean(selectedEl.locked)}
                    value={dimWDraft}
                    onChange={(e) => setDimWDraft(e.target.value)}
                    onBlur={() => applyBoxSize('w')}
                    onKeyDown={(e) => e.key === 'Enter' && applyBoxSize('w')}
                    className="w-16 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 focus:border-cyan-400 font-mono text-xs text-slate-100 outline-none disabled:opacity-50"
                  />
                  <span className="text-slate-400">H:</span>
                  <input
                    type="number"
                    step={scale.inputUnit === 'in' ? 1 : 0.1}
                    min={0.1}
                    disabled={Boolean(selectedEl.locked)}
                    value={dimHDraft}
                    onChange={(e) => setDimHDraft(e.target.value)}
                    onBlur={() => applyBoxSize('h')}
                    onKeyDown={(e) => e.key === 'Enter' && applyBoxSize('h')}
                    className="w-16 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 focus:border-cyan-400 font-mono text-xs text-slate-100 outline-none disabled:opacity-50"
                  />
                  {scale.useScale ? (
                    <button
                      type="button"
                      onClick={() =>
                        setScale((s) => ({ ...s, inputUnit: s.inputUnit === 'm' ? 'in' : 'm' }))
                      }
                      className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-cyan-300 font-mono text-[11px] border border-slate-700"
                      title="Click to switch input unit between meters (m) and inches (in)"
                    >
                      {unitSuffix}
                    </button>
                  ) : (
                    <span className="text-[11px] text-slate-500 font-mono">px</span>
                  )}
                  {scale.useScale && selectedMetrics?.kind === 'box' && (
                    <span className="text-[11px] text-slate-400 font-mono hidden xl:inline">
                      {selectedMetrics.wText} × {selectedMetrics.hText} · {selectedMetrics.areaText}
                    </span>
                  )}
                </div>
              )}

              {(selectedEl.type === 'room' || selectedEl.type === 'fixture') && (
                <label className="flex items-center gap-1 text-slate-300">
                  <span className="text-slate-400">Name:</span>
                  <input
                    type="text"
                    value={selectedEl.label}
                    onChange={(e) => updateSelected({ label: e.target.value }, false)}
                    onBlur={() => commitElements(elements)}
                    placeholder="Room / item…"
                    className="px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-xs text-slate-100 outline-none focus:border-cyan-400 w-32"
                  />
                </label>
              )}

              {selectedEl.type === 'label' && (
                <>
                  <label className="flex items-center gap-1.5 text-slate-300">
                    <span className="text-slate-400">Text:</span>
                    <input
                      type="text"
                      value={selectedEl.text}
                      onChange={(e) => updateSelected({ text: e.target.value }, false)}
                      onBlur={() => commitElements(elements)}
                      className="px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-xs text-slate-100 outline-none focus:border-cyan-400 w-36"
                    />
                  </label>
                  <label className="flex items-center gap-1 text-slate-300">
                    <span className="text-slate-400">Size:</span>
                    <input
                      type="range"
                      min={12}
                      max={34}
                      value={selectedEl.fontSize}
                      onChange={(e) => updateSelected({ fontSize: Number(e.target.value) })}
                      className="w-16 accent-cyan-400"
                    />
                  </label>
                </>
              )}

              {selectedEl.type === 'room' && (
                <label className="flex items-center gap-1 text-slate-300">
                  <span className="text-slate-400">Fill:</span>
                  <input
                    type="range"
                    min={0.05}
                    max={0.45}
                    step={0.02}
                    value={selectedEl.fillOpacity}
                    onChange={(e) => updateSelected({ fillOpacity: Number(e.target.value) })}
                    className="w-16 accent-cyan-400"
                  />
                </label>
              )}

              {selectedEl.type === 'wall' && (
                <div className="flex items-center gap-1">
                  {[
                    ['Thin', 4],
                    ['Norm', 7],
                    ['Thick', 11],
                  ].map(([lbl, w]) => (
                    <button
                      key={lbl as string}
                      onClick={() => updateSelected({ strokeWidth: w as number })}
                      className={`px-2 py-0.5 rounded text-[11px] border ${
                        selectedEl.strokeWidth === w
                          ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/50'
                          : 'bg-slate-900 text-slate-400 border-slate-800'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              )}

              {selectedEl.type === 'door' && (
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => updateSelected({ flip: !selectedEl.flip })}
                    className="flex items-center gap-1 px-2 py-0.5 rounded bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200 border border-cyan-500/40"
                    title="Flip which side of the wall the door opens toward"
                  >
                    <FlipVertical className="w-3.5 h-3.5" />
                    Flip Side
                  </button>
                  <button
                    onClick={() => updateSelected({ mirror: !selectedEl.mirror })}
                    className="flex items-center gap-1 px-2 py-0.5 rounded bg-violet-500/15 hover:bg-violet-500/25 text-violet-200 border border-violet-500/40"
                    title="Mirror door hinge to the opposite side (left-hung ↔ right-hung)"
                  >
                    <FlipHorizontal className="w-3.5 h-3.5" />
                    Mirror Hinge
                  </button>
                </div>
              )}

              {selectedEl.type === 'stairs' && (
                <button
                  onClick={() => {
                    const order: BuilderStairs['direction'][] = ['right', 'down', 'left', 'up'];
                    const nextDir = order[(order.indexOf(selectedEl.direction) + 1) % order.length];
                    updateSelected({ direction: nextDir });
                  }}
                  className="flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                  Dir: {selectedEl.direction}
                </button>
              )}

              {selectedEl.type === 'fixture' && (
                <div className="flex items-center gap-1">
                  {(['rect', 'circle'] as const).map((sh) => (
                    <button
                      key={sh}
                      onClick={() => updateSelected({ shape: sh })}
                      className={`px-2 py-0.5 rounded text-[11px] border capitalize ${
                        selectedEl.shape === sh
                          ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/50'
                          : 'bg-slate-900 text-slate-400 border-slate-800'
                      }`}
                    >
                      {sh}
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : (
            <>
              <span className="text-slate-400">{TOOLS.find((t) => t.id === tool)?.hint}</span>
              {tool === 'wall' && (
                <div className="flex items-center gap-1">
                  <span className="text-slate-500">Thickness:</span>
                  {[
                    ['Thin', 4],
                    ['Normal', 7],
                    ['Thick', 11],
                  ].map(([lbl, w]) => (
                    <button
                      key={lbl as string}
                      onClick={() => setWallThickness(w as number)}
                      className={`px-2 py-0.5 rounded text-[11px] border ${
                        wallThickness === w
                          ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/50'
                          : 'bg-slate-900 text-slate-400 border-slate-800'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              )}
              {tool === 'room' && (
                <label className="flex items-center gap-1.5 text-slate-400">
                  <span>Fill:</span>
                  <input
                    type="range"
                    min={0.05}
                    max={0.45}
                    step={0.02}
                    value={roomOpacity}
                    onChange={(e) => setRoomOpacity(Number(e.target.value))}
                    className="w-20 accent-cyan-400"
                  />
                </label>
              )}
              {tool === 'fixture' && (
                <div className="flex items-center gap-1">
                  {(['rect', 'circle'] as const).map((sh) => (
                    <button
                      key={sh}
                      onClick={() => setFixtureShape(sh)}
                      className={`px-2 py-0.5 rounded text-[11px] border capitalize ${
                        fixtureShape === sh
                          ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/50'
                          : 'bg-slate-900 text-slate-400 border-slate-800'
                      }`}
                    >
                      {sh}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>

        {/* Selected Element Actions (Lock / Layer / Duplicate / Delete) */}
        {selectedEl && (
          <div className="flex items-center gap-1.5">
            <button
              onClick={toggleLockSelected}
              className={`flex items-center gap-1 px-2 py-0.5 rounded border text-xs font-medium transition ${
                selectedEl.locked
                  ? 'bg-amber-500/25 text-amber-200 border-amber-400/60'
                  : 'bg-slate-900 hover:bg-amber-500/20 text-slate-200 border-slate-700'
              }`}
              title="Lock element so it cannot be accidentally selected or moved (shortcut: L)"
            >
              {selectedEl.locked ? (
                <>
                  <Unlock className="w-3 h-3" />
                  Unlock
                </>
              ) : (
                <>
                  <Lock className="w-3 h-3" />
                  Lock
                </>
              )}
            </button>
            <button
              onClick={() => sendLayer('back')}
              className="p-1 rounded bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800"
              title="Send to back"
            >
              <ArrowDownToLine className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => sendLayer('front')}
              className="p-1 rounded bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800"
              title="Bring to front"
            >
              <ArrowUpToLine className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={duplicateSelected}
              className="flex items-center gap-1 px-2 py-0.5 rounded bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700"
              title="Duplicate (Ctrl+D)"
            >
              <Copy className="w-3 h-3" />
            </button>
            <button
              onClick={deleteSelected}
              disabled={Boolean(selectedEl.locked)}
              className="flex items-center gap-1 px-2 py-0.5 rounded bg-rose-500/20 hover:bg-rose-500/30 disabled:opacity-35 text-rose-200 border border-rose-500/40"
              title="Delete (Del)"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        )}
      </div>

      {/* Main Interactive Blueprint Canvas */}
      <div className="flex-1 min-h-0 flex items-center justify-center p-4 bg-[#040812] overflow-hidden">
        <div className="relative w-full h-full flex items-center justify-center">
          <svg
            ref={svgRef}
            viewBox={`0 0 ${CANVAS_W} ${CANVAS_H}`}
            onPointerDown={handleSvgPointerDown}
            onPointerMove={handleSvgPointerMove}
            onPointerUp={handleSvgPointerUp}
            className={`max-w-full max-h-full aspect-[14/9] rounded-xl border border-cyan-500/30 shadow-2xl shadow-cyan-950/50 bg-[#070d1b] ${
              tool === 'select' ? 'cursor-default' : 'cursor-crosshair'
            }`}
          >
            <defs>
              <pattern id="live-grid-sm" width="20" height="20" patternUnits="userSpaceOnUse">
                <path
                  d="M 20 0 L 0 0 0 20"
                  fill="none"
                  stroke="#1e3a5f"
                  strokeOpacity={showBlueprintGrid ? 0.32 : 0.12}
                  strokeWidth="0.7"
                />
              </pattern>
              <pattern id="live-grid-lg" width="100" height="100" patternUnits="userSpaceOnUse">
                <rect width="100" height="100" fill="url(#live-grid-sm)" />
                <path
                  d="M 100 0 L 0 0 0 100"
                  fill="none"
                  stroke="#22d3ee"
                  strokeOpacity={showBlueprintGrid ? 0.18 : 0.06}
                  strokeWidth="1"
                />
              </pattern>
            </defs>

            <rect width={CANVAS_W} height={CANVAS_H} fill="url(#live-grid-lg)" />
            <rect
              x={14}
              y={14}
              width={CANVAS_W - 28}
              height={CANVAS_H - 28}
              rx={10}
              fill="none"
              stroke="#38bdf8"
              strokeOpacity={0.2}
              strokeWidth={1.5}
              pointerEvents="none"
            />
            <text
              x={34}
              y={42}
              fill="#38bdf8"
              fillOpacity={0.5}
              fontSize={13}
              fontWeight={700}
              fontFamily="ui-monospace, monospace"
              letterSpacing="0.12em"
              pointerEvents="none"
            >
              MESHATLAS BLUEPRINT · {(floorName || 'CUSTOM').toUpperCase()}
              {scale.useScale ? ` · ${scale.floorWidthMeters}M × ${floorHeightMeters}M` : ' · FREEFORM'}
            </text>

            {/* Committed Elements */}
            {orderedForRender.map(renderLiveElement)}

            {/* Live Drawing Preview + Real-Time Dimension Callout */}
            {drag?.kind === 'draw' && (
              <g pointerEvents="none">
                {(tool === 'room' || tool === 'stairs' || tool === 'fixture') && (() => {
                  const rx = Math.min(drag.startX, drag.curX);
                  const ry = Math.min(drag.startY, drag.curY);
                  const rw = Math.abs(drag.curX - drag.startX);
                  const rh = Math.abs(drag.curY - drag.startY);
                  return (
                    <>
                      <rect
                        x={rx}
                        y={ry}
                        width={rw}
                        height={rh}
                        rx={4}
                        fill={activeColor}
                        fillOpacity={0.18}
                        stroke={activeColor}
                        strokeWidth={2}
                        strokeDasharray="6 4"
                      />
                      {rw >= 20 &&
                        renderDimensionPill(
                          rx + rw / 2,
                          Math.max(24, ry - 18),
                          formatDualLengthCompact(rw, scale)
                        )}
                      {rh >= 20 &&
                        renderDimensionPill(
                          Math.min(CANVAS_W - 60, rx + rw + 54),
                          ry + rh / 2,
                          formatDualLengthCompact(rh, scale)
                        )}
                    </>
                  );
                })()}
                {(tool === 'wall' || tool === 'door' || tool === 'window') && (() => {
                  const len = Math.hypot(drag.curX - drag.startX, drag.curY - drag.startY);
                  const mx = (drag.startX + drag.curX) / 2;
                  const my = (drag.startY + drag.curY) / 2;
                  return (
                    <>
                      <line
                        x1={drag.startX}
                        y1={drag.startY}
                        x2={drag.curX}
                        y2={drag.curY}
                        stroke={activeColor}
                        strokeWidth={tool === 'wall' ? wallThickness : 4}
                        strokeLinecap="round"
                        strokeDasharray={tool === 'wall' ? undefined : '6 4'}
                      />
                      <circle cx={drag.startX} cy={drag.startY} r={5} fill="#67e8f9" />
                      <circle cx={drag.curX} cy={drag.curY} r={5} fill="#67e8f9" />
                      {len >= 12 &&
                        renderDimensionPill(
                          mx,
                          Math.max(26, my - 22),
                          formatDualLengthCompact(len, scale)
                        )}
                    </>
                  );
                })()}
              </g>
            )}

            {/* Selected Element Live Dimension Callouts + Resize Handles */}
            {tool === 'select' && selectedEl && (
              <g>
                {'x1' in selectedEl && (
                  <>
                    {renderDimensionPill(
                      (selectedEl.x1 + selectedEl.x2) / 2,
                      Math.max(26, (selectedEl.y1 + selectedEl.y2) / 2 - 24),
                      formatDualLengthCompact(
                        Math.hypot(selectedEl.x2 - selectedEl.x1, selectedEl.y2 - selectedEl.y1),
                        scale
                      ),
                      selectedEl.locked ? '#f59e0b' : '#22d3ee'
                    )}
                    {!selectedEl.locked && (
                      <>
                        <circle
                          cx={selectedEl.x1}
                          cy={selectedEl.y1}
                          r={7}
                          fill="#060d1b"
                          stroke="#22d3ee"
                          strokeWidth={2.5}
                          className="cursor-grab"
                          onPointerDown={(e) => handleHandlePointerDown(e, selectedEl, 'p1')}
                        />
                        <circle
                          cx={selectedEl.x2}
                          cy={selectedEl.y2}
                          r={7}
                          fill="#060d1b"
                          stroke="#22d3ee"
                          strokeWidth={2.5}
                          className="cursor-grab"
                          onPointerDown={(e) => handleHandlePointerDown(e, selectedEl, 'p2')}
                        />
                      </>
                    )}
                  </>
                )}
                {'w' in selectedEl && 'h' in selectedEl && (
                  <>
                    {renderDimensionPill(
                      selectedEl.x + selectedEl.w / 2,
                      Math.max(24, selectedEl.y - 18),
                      formatDualLengthCompact(selectedEl.w, scale),
                      selectedEl.locked ? '#f59e0b' : '#22d3ee'
                    )}
                    {renderDimensionPill(
                      Math.min(CANVAS_W - 64, selectedEl.x + selectedEl.w + 56),
                      selectedEl.y + selectedEl.h / 2,
                      formatDualLengthCompact(selectedEl.h, scale),
                      selectedEl.locked ? '#f59e0b' : '#22d3ee'
                    )}
                    {!selectedEl.locked &&
                      (
                        [
                          ['nw', selectedEl.x, selectedEl.y],
                          ['ne', selectedEl.x + selectedEl.w, selectedEl.y],
                          ['sw', selectedEl.x, selectedEl.y + selectedEl.h],
                          ['se', selectedEl.x + selectedEl.w, selectedEl.y + selectedEl.h],
                        ] as const
                      ).map(([h, hx, hy]) => (
                        <rect
                          key={h}
                          x={hx - 6}
                          y={hy - 6}
                          width={12}
                          height={12}
                          rx={3}
                          fill="#060d1b"
                          stroke="#22d3ee"
                          strokeWidth={2.2}
                          className="cursor-nwse-resize"
                          onPointerDown={(e) => handleHandlePointerDown(e, selectedEl, h)}
                        />
                      ))}
                  </>
                )}
              </g>
            )}

            {/* Live Scale Bar (bottom-right when scaled) */}
            {scale.useScale && (() => {
              const ppm = pxPerMeter(scale);
              const barMeters = scale.floorWidthMeters >= 24 ? 5 : scale.floorWidthMeters >= 12 ? 2 : 1;
              const barPx = Math.min(260, Math.max(40, barMeters * ppm));
              const bx2 = CANVAS_W - 34;
              const bx1 = bx2 - barPx;
              const by = CANVAS_H - 34;
              const barInches = Math.round(barMeters * INCHES_PER_METER);
              return (
                <g pointerEvents="none" opacity={0.75}>
                  <line x1={bx1} y1={by} x2={bx2} y2={by} stroke="#38bdf8" strokeWidth={2} />
                  <line x1={bx1} y1={by - 6} x2={bx1} y2={by + 2} stroke="#38bdf8" strokeWidth={2} />
                  <line x1={bx2} y1={by - 6} x2={bx2} y2={by + 2} stroke="#38bdf8" strokeWidth={2} />
                  <text
                    x={(bx1 + bx2) / 2}
                    y={by - 9}
                    fill="#67e8f9"
                    fontSize={11}
                    fontWeight={700}
                    textAnchor="middle"
                    fontFamily="ui-monospace, monospace"
                  >
                    {barMeters}m / {barInches}&quot;
                  </text>
                </g>
              );
            })()}
          </svg>

          {elements.length === 0 && !drag && (
            <div className="pointer-events-none absolute bottom-6 left-1/2 -translate-x-1/2 glass-panel px-4 py-2 rounded-full text-xs text-slate-300 border border-slate-700/80">
              Set your floor width in <span className="text-emerald-300 font-semibold">Scale</span> (or use Freeform), drag to draw rooms &amp; walls, or load a starter from{' '}
              <span className="text-violet-300 font-semibold">Templates</span>.
            </div>
          )}
        </div>
      </div>

      {/* Bottom Status Bar */}
      <div className="h-8 shrink-0 border-t border-slate-800/80 bg-[#070d1b] px-4 flex items-center justify-between text-[11px] text-slate-500">
        <span>
          {elements.length} {elements.length === 1 ? 'element' : 'elements'}
          {lockedElements.length > 0 ? ` · ${lockedElements.length} locked` : ''}
          {scale.useScale
            ? ` · Scale: ${scale.floorWidthMeters}m × ${floorHeightMeters}m (1 grid = ${formatDualLengthCompact(GRID_STEP, scale)})`
            : ' · Freeform mode'}
        </span>
        <span>
          <kbd className="px-1 py-0.5 rounded bg-slate-800 text-slate-300">2× Click</kbd> Select any item ·{' '}
          <kbd className="px-1 py-0.5 rounded bg-slate-800 text-slate-300">L</kbd> Lock ·{' '}
          <kbd className="px-1 py-0.5 rounded bg-slate-800 text-slate-300">Shift</kbd> 90° Wall ·{' '}
          <kbd className="px-1 py-0.5 rounded bg-slate-800 text-slate-300">Ctrl+Z</kbd> Undo ·{' '}
          <kbd className="px-1 py-0.5 rounded bg-slate-800 text-slate-300">Del</kbd> Delete
        </span>
      </div>
    </div>
  );
};
