import React, { useMemo, useState } from 'react';
import {
  Activity,
  Battery,
  Check,
  Copy,
  ExternalLink,
  LayoutDashboard,
  Power,
  Radio,
  Signal,
  X,
} from 'lucide-react';
import { api, lqiColor, protocolStyle } from '../api';
import type { DeviceEntity, FloorplanRecord, ProtocolFilter, ZigbeeDevice } from '../types';

// -------------------- Compact Floating Device Quick-Control Card (Embed Mode) --------------------

interface EmbedQuickDeviceCardProps {
  device: ZigbeeDevice;
  onClose: () => void;
  onNotify?: (msg: string) => void;
}

export const EmbedQuickDeviceCard: React.FC<EmbedQuickDeviceCardProps> = ({
  device,
  onClose,
  onNotify,
}) => {
  const [busyEntity, setBusyEntity] = useState<string | null>(null);
  const [tracing, setTracing] = useState(false);

  const controls = useMemo(
    () =>
      device.entities.filter(
        (e) =>
          e.domain === 'light' ||
          (e.domain === 'switch' && !e.entity_id.includes('child_lock')) ||
          e.domain === 'cover' ||
          e.domain === 'fan' ||
          e.domain === 'lock' ||
          e.domain === 'siren' ||
          (e.domain === 'button' && e.device_class === 'identify')
      ),
    [device.entities]
  );

  const sensors = useMemo(
    () =>
      device.entities
        .filter(
          (e) =>
            (e.domain === 'sensor' || e.domain === 'binary_sensor') &&
            e.state !== null &&
            e.state !== undefined &&
            e.state !== 'unknown' &&
            e.state !== 'unavailable' &&
            !e.entity_id.includes('lqi') &&
            !e.entity_id.includes('rssi') &&
            !e.entity_id.includes('battery')
        )
        .slice(0, 6),
    [device.entities]
  );

  const shortLabel = (ent: DeviceEntity) => {
    const raw = (ent.name || ent.entity_id.split('.').pop() || ent.entity_id).replace(/_/g, ' ');
    if (raw.toLowerCase().startsWith(device.name.toLowerCase())) {
      const stripped = raw.slice(device.name.length).replace(/^[\s\-_:]+/, '');
      return stripped || raw;
    }
    return raw;
  };

  const runControl = async (
    ent: DeviceEntity,
    service: string,
    serviceData: Record<string, unknown> = {}
  ) => {
    setBusyEntity(ent.entity_id);
    try {
      await api.controlDevice(device.ieee, ent.entity_id, service, serviceData);
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Control failed');
    } finally {
      setTimeout(() => setBusyEntity(null), 250);
    }
  };

  const handleTrace = async () => {
    setTracing(true);
    try {
      await api.traceDevice(device.ieee, 'uplink');
    } finally {
      setTimeout(() => setTracing(false), 500);
    }
  };

  const fullAppUrl = `${window.location.origin}${window.location.pathname}?tab=floorplan&device=${encodeURIComponent(device.ieee)}`;
  const pStyle = protocolStyle(device.protocol);

  return (
    <div className="absolute left-3 bottom-3 w-72 max-w-[calc(100%-24px)] glass-panel rounded-2xl border border-cyan-500/40 bg-[#080f20]/95 shadow-2xl p-3 space-y-2.5 z-30 text-xs">
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                device.available ? 'bg-emerald-400' : 'bg-rose-500'
              }`}
            />
            <span className="font-semibold text-slate-100 truncate">{device.name}</span>
          </div>
          <div className="flex items-center gap-1.5 mt-1">
            <span className={`px-1.5 py-0.5 rounded border text-[9px] font-mono ${pStyle.badge}`}>
              {pStyle.short}
            </span>
            <span className="text-[10px] text-slate-400 truncate">
              {device.area_name || device.device_type}
            </span>
          </div>
        </div>
        <button
          onClick={onClose}
          className="p-1 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-slate-200 shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Quick Telemetry Strip */}
      <div className="flex items-center gap-3 text-[11px] text-slate-300 bg-slate-900/70 rounded-lg px-2.5 py-1.5 border border-slate-800/80">
        {device.lqi !== null && device.lqi !== undefined && (
          <span className="flex items-center gap-1 font-mono" style={{ color: lqiColor(device.lqi) }}>
            <Signal className="w-3 h-3" />
            {device.lqi}
          </span>
        )}
        {device.battery !== null && device.battery !== undefined && (
          <span
            className={`flex items-center gap-1 font-mono ${
              device.battery <= 20 ? 'text-amber-300' : 'text-emerald-300'
            }`}
          >
            <Battery className="w-3 h-3" />
            {Math.round(device.battery)}%
          </span>
        )}
        {device.hop_count !== null && device.hop_count !== undefined && (
          <span className="flex items-center gap-1 text-slate-400 font-mono">
            <Radio className="w-3 h-3 text-cyan-400" />
            {device.hop_count === 0 ? 'Hub' : `${device.hop_count}h`}
          </span>
        )}
      </div>

      {/* Controllable Entities */}
      {controls.length > 0 && (
        <div className="space-y-1.5 max-h-36 overflow-y-auto pr-0.5">
          {controls.map((ent) => {
            const isOn = ent.state === 'on' || ent.state === 'unlocked' || ent.state === 'open';
            const busy = busyEntity === ent.entity_id;
            const brightness =
              typeof ent.attributes?.brightness === 'number'
                ? Math.round((ent.attributes.brightness / 255) * 100)
                : null;
            const supportsBrightness =
              ent.domain === 'light' &&
              (brightness !== null ||
                (Array.isArray(ent.attributes?.supported_color_modes) &&
                  ent.attributes.supported_color_modes.some((m: string) => m !== 'onoff')));

            return (
              <div
                key={ent.entity_id}
                className="rounded-lg bg-slate-900/90 border border-slate-800 px-2.5 py-1.5 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-slate-200 truncate capitalize">
                    {shortLabel(ent)}
                  </span>

                  {(ent.domain === 'light' ||
                    ent.domain === 'switch' ||
                    ent.domain === 'fan' ||
                    ent.domain === 'siren') && (
                    <button
                      disabled={busy || !device.available}
                      onClick={() =>
                        runControl(ent, isOn ? 'turn_off' : 'turn_on')
                      }
                      className={`flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold border transition disabled:opacity-40 ${
                        isOn
                          ? 'bg-cyan-500/25 text-cyan-200 border-cyan-400/60'
                          : 'bg-slate-800 text-slate-400 border-slate-700 hover:text-slate-200'
                      }`}
                    >
                      <Power className="w-3 h-3" />
                      {isOn ? 'ON' : 'OFF'}
                    </button>
                  )}

                  {ent.domain === 'button' && (
                    <button
                      disabled={busy || !device.available}
                      onClick={() => runControl(ent, 'press')}
                      className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-cyan-500/20 text-cyan-200 border border-cyan-500/40"
                    >
                      Press
                    </button>
                  )}

                  {ent.domain === 'lock' && (
                    <button
                      disabled={busy || !device.available}
                      onClick={() => runControl(ent, isOn ? 'lock' : 'unlock')}
                      className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-amber-500/20 text-amber-200 border border-amber-500/40"
                    >
                      {isOn ? 'Lock' : 'Unlock'}
                    </button>
                  )}

                  {ent.domain === 'cover' && (
                    <div className="flex items-center gap-1">
                      <button
                        disabled={busy || !device.available}
                        onClick={() => runControl(ent, 'open_cover')}
                        className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-cyan-500/20 text-[10px] text-slate-200"
                      >
                        Open
                      </button>
                      <button
                        disabled={busy || !device.available}
                        onClick={() => runControl(ent, 'stop_cover')}
                        className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-300"
                      >
                        Stop
                      </button>
                      <button
                        disabled={busy || !device.available}
                        onClick={() => runControl(ent, 'close_cover')}
                        className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-cyan-500/20 text-[10px] text-slate-200"
                      >
                        Close
                      </button>
                    </div>
                  )}
                </div>

                {supportsBrightness && isOn && (
                  <div className="flex items-center gap-2">
                    <input
                      type="range"
                      min={1}
                      max={100}
                      defaultValue={brightness ?? 100}
                      onMouseUp={(e) =>
                        runControl(ent, 'turn_on', {
                          brightness_pct: Number((e.target as HTMLInputElement).value),
                        })
                      }
                      onTouchEnd={(e) =>
                        runControl(ent, 'turn_on', {
                          brightness_pct: Number((e.target as HTMLInputElement).value),
                        })
                      }
                      className="flex-1 accent-cyan-400 h-1"
                    />
                    <span className="font-mono text-[10px] text-cyan-300 w-7 text-right">
                      {brightness ?? 100}%
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Compact Live Sensor Values */}
      {sensors.length > 0 && (
        <div className="grid grid-cols-2 gap-1">
          {sensors.map((s) => (
            <div
              key={s.entity_id}
              className="rounded-lg bg-slate-900/60 border border-slate-800/80 px-2 py-1 min-w-0"
            >
              <div className="text-[9px] text-slate-500 truncate capitalize">{shortLabel(s)}</div>
              <div className="text-[11px] font-mono text-slate-200 truncate">
                {s.state}
                {s.unit ? ` ${s.unit}` : ''}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Footer Actions */}
      <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-800/80">
        <button
          onClick={handleTrace}
          disabled={tracing}
          className="flex items-center gap-1 px-2 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200 border border-cyan-500/35 text-[10px] font-medium transition"
        >
          <Activity className="w-3 h-3" />
          {tracing ? 'Tracing…' : 'Trace Route'}
        </button>
        <a
          href={fullAppUrl}
          target="_blank"
          rel="noreferrer"
          className="flex items-center gap-1 text-[10px] text-slate-400 hover:text-cyan-300 transition"
        >
          Full MeshAtlas
          <ExternalLink className="w-3 h-3" />
        </a>
      </div>
    </div>
  );
};

// -------------------- Home Assistant Dashboard Card Generator Modal --------------------

interface EmbedCardModalProps {
  floorplans: FloorplanRecord[];
  activeFloorId: string | null;
  currentViewMode: 'single' | 'grid' | 'stack3d';
  currentHeatmap: boolean;
  currentLinks: boolean;
  currentCrossFloor: boolean;
  currentLabels: boolean;
  currentFlow: boolean;
  currentDim: number;
  currentPins: number;
  currentProtocol: ProtocolFilter;
  onClose: () => void;
}

export const EmbedCardModal: React.FC<EmbedCardModalProps> = ({
  floorplans,
  activeFloorId,
  currentViewMode,
  currentHeatmap,
  currentLinks,
  currentCrossFloor,
  currentLabels,
  currentFlow,
  currentDim,
  currentPins,
  currentProtocol,
  onClose,
}) => {
  const [view, setView] = useState<'single' | 'grid' | 'stack3d'>(
    floorplans.length > 1 ? currentViewMode : 'single'
  );
  const [floorId, setFloorId] = useState<string>(activeFloorId || floorplans[0]?.id || '');
  const [heatmap, setHeatmap] = useState(currentHeatmap);
  const [links, setLinks] = useState(currentLinks);
  const [crossFloor, setCrossFloor] = useState(currentCrossFloor);
  const [labels, setLabels] = useState(currentLabels);
  const [flow, setFlow] = useState(currentFlow);
  const [controls, setControls] = useState(true);
  const [interactive, setInteractive] = useState(true);
  const [aspectRatio, setAspectRatio] = useState('65%');
  const [sectionsLayout, setSectionsLayout] = useState(false);
  const [copiedKey, setCopiedKey] = useState<'url' | 'yaml' | null>(null);

  const embedUrl = useMemo(() => {
    const base = `${window.location.origin}${window.location.pathname.replace(/\/+$/, '')}/`;
    const params = new URLSearchParams();
    params.set('embed', 'floorplan');
    params.set('view', view);
    if (view === 'single' && floorId) params.set('floor', floorId);
    params.set('heatmap', heatmap ? '1' : '0');
    params.set('links', links ? '1' : '0');
    if (floorplans.length > 1) params.set('cross', crossFloor ? '1' : '0');
    params.set('labels', labels ? '1' : '0');
    params.set('flow', flow ? '1' : '0');
    params.set('controls', controls ? '1' : '0');
    params.set('interactive', interactive ? '1' : '0');
    if (currentDim !== 74) params.set('dim', String(currentDim));
    if (currentPins !== 1) params.set('pins', String(currentPins));
    if (currentProtocol !== 'all') params.set('protocol', currentProtocol);
    return `${base}?${params.toString()}`;
  }, [
    view,
    floorId,
    heatmap,
    links,
    crossFloor,
    labels,
    flow,
    controls,
    interactive,
    floorplans.length,
    currentDim,
    currentPins,
    currentProtocol,
  ]);

  const haCardYaml = useMemo(() => {
    const lines = [
      'type: iframe',
      `url: ${embedUrl}`,
      `aspect_ratio: ${aspectRatio}`,
    ];
    if (sectionsLayout) {
      lines.push('grid_options:', '  columns: full', '  rows: 8');
    }
    return lines.join('\n');
  }, [embedUrl, aspectRatio, sectionsLayout]);

  const copyText = async (text: string, key: 'url' | 'yaml') => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 2000);
  };

  return (
    <div className="fixed inset-0 bg-black/75 backdrop-blur-sm flex items-center justify-center z-50 p-4">
      <div className="glass-panel rounded-2xl p-6 w-full max-w-xl space-y-4 shadow-2xl border border-cyan-500/30 max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-cyan-500/20 border border-cyan-500/40 flex items-center justify-center">
              <LayoutDashboard className="w-4 h-4 text-cyan-300" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-100">
                Add Floorplan to Home Assistant Dashboard
              </h3>
              <p className="text-[11px] text-slate-400">
                Embed only your floorplan, live devices &amp; message flow — no full MeshAtlas UI
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* View & Floor Options */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div className="space-y-1.5">
            <label className="text-[11px] text-slate-400 font-medium">Display Mode</label>
            <div className="flex gap-1">
              {(
                [
                  ['single', 'Single Floor'],
                  ['grid', 'All Floors'],
                  ['stack3d', '3D Stack'],
                ] as const
              ).map(([m, lbl]) => (
                <button
                  key={m}
                  disabled={m !== 'single' && floorplans.length < 2}
                  onClick={() => setView(m)}
                  className={`flex-1 px-2 py-1.5 rounded-lg border text-[11px] font-medium transition disabled:opacity-35 ${
                    view === m
                      ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/60'
                      : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          {view === 'single' ? (
            <div className="space-y-1.5">
              <label className="text-[11px] text-slate-400 font-medium">Initial Floor</label>
              <select
                value={floorId}
                onChange={(e) => setFloorId(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100 outline-none focus:border-cyan-400"
              >
                {floorplans.map((fp, idx) => (
                  <option key={fp.id} value={fp.id}>
                    L{idx + 1} · {fp.name} ({Object.keys(fp.placements || {}).length} devices)
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="space-y-1.5">
              <label className="text-[11px] text-slate-400 font-medium">Card Aspect Ratio</label>
              <div className="flex gap-1">
                {['56%', '65%', '75%', '100%'].map((ar) => (
                  <button
                    key={ar}
                    onClick={() => setAspectRatio(ar)}
                    className={`flex-1 px-2 py-1.5 rounded-lg border text-[11px] font-mono ${
                      aspectRatio === ar
                        ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/60'
                        : 'bg-slate-900 text-slate-400 border-slate-800'
                    }`}
                  >
                    {ar}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Toggle Pills */}
        <div className="space-y-1.5">
          <div className="text-[11px] text-slate-400 font-medium">Layers &amp; Interaction</div>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['RF Heatmap', heatmap, setHeatmap],
                ['Mesh Links', links, setLinks],
                ...(floorplans.length > 1 ? [['Cross-Floor', crossFloor, setCrossFloor] as const] : []),
                ['Device Labels', labels, setLabels],
                ['Live Flow', flow, setFlow],
                ['Mini Corner Controls', controls, setControls],
                ['Click Pin to Control', interactive, setInteractive],
              ] as Array<[string, boolean, React.Dispatch<React.SetStateAction<boolean>>]>
            ).map(([label, val, setter]) => (
              <button
                key={label}
                onClick={() => setter((v) => !v)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition ${
                  val
                    ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/45'
                    : 'bg-slate-900 text-slate-500 border-slate-800 hover:text-slate-300'
                }`}
              >
                {val ? '✓ ' : ''}
                {label}
              </button>
            ))}
          </div>
        </div>

        {view === 'single' && (
          <div className="flex items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-slate-400">Aspect Ratio:</span>
              {['56%', '65%', '75%', '100%'].map((ar) => (
                <button
                  key={ar}
                  onClick={() => setAspectRatio(ar)}
                  className={`px-2 py-0.5 rounded border text-[11px] font-mono ${
                    aspectRatio === ar
                      ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/60'
                      : 'bg-slate-900 text-slate-400 border-slate-800'
                  }`}
                >
                  {ar}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={sectionsLayout}
                onChange={(e) => setSectionsLayout(e.target.checked)}
                className="accent-cyan-400"
              />
              Sections full-width
            </label>
          </div>
        )}

        {/* Option 1: Direct URL (for HA Visual Editor -> Webpage Card) */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-200">
              1. Webpage Card URL (Home Assistant UI: Add Card → Webpage)
            </span>
            <div className="flex items-center gap-1.5">
              <a
                href={embedUrl}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px]"
              >
                <ExternalLink className="w-3 h-3" />
                Preview
              </a>
              <button
                onClick={() => copyText(embedUrl, 'url')}
                className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 border border-cyan-500/40 text-[11px] font-medium"
              >
                {copiedKey === 'url' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                {copiedKey === 'url' ? 'Copied!' : 'Copy URL'}
              </button>
            </div>
          </div>
          <div className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 font-mono text-[11px] text-cyan-300 break-all select-all">
            {embedUrl}
          </div>
        </div>

        {/* Option 2: Ready-to-paste HA Card YAML */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-200">
              2. Home Assistant Dashboard Card YAML
            </span>
            <button
              onClick={() => copyText(haCardYaml, 'yaml')}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-violet-500/20 hover:bg-violet-500/30 text-violet-200 border border-violet-500/40 text-[11px] font-medium"
            >
              {copiedKey === 'yaml' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
              {copiedKey === 'yaml' ? 'Copied YAML!' : 'Copy YAML'}
            </button>
          </div>
          <pre className="px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 font-mono text-[11px] text-slate-200 overflow-x-auto select-all">
            {haCardYaml}
          </pre>
        </div>

        <p className="text-[11px] text-slate-400 leading-relaxed">
          Tip: Clicking any placed light, switch, or sensor pin inside the embedded dashboard card opens a compact quick-control popup so you can toggle lights, check live telemetry, and trace routes without leaving your dashboard.
        </p>
      </div>
    </div>
  );
};
