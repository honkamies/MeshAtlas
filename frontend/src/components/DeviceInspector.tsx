import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Battery,
  ChevronDown,
  ChevronRight,
  Cpu,
  ExternalLink,
  LayoutDashboard,
  Lightbulb,
  Play,
  PlusCircle,
  Power,
  Radio,
  RotateCcw,
  Send,
  ShieldAlert,
  Sliders,
  Sparkles,
  Trash2,
  Wifi,
  Workflow,
  Wrench,
  X,
  Zap,
  ZapOff,
} from 'lucide-react';
import { api, formatAge, lqiColor, protocolStyle } from '../api';
import type { DeviceEntity, DeviceUsage, LqiSample, NetworkInfo, ZigbeeDevice } from '../types';

interface DeviceInspectorProps {
  device: ZigbeeDevice;
  network: NetworkInfo;
  allDevices: ZigbeeDevice[];
  onClose: () => void;
  onSelectDevice: (ieee: string) => void;
  onSimulateOutage: (ieee: string) => void;
  isSimulatedOffline: boolean;
  onRefresh: () => void;
  onNotify: (msg: string) => void;
}

export const DeviceInspector: React.FC<DeviceInspectorProps> = ({
  device,
  network,
  allDevices,
  onClose,
  onSelectDevice,
  onSimulateOutage,
  isSimulatedOffline,
  onRefresh,
  onNotify,
}) => {
  const [history, setHistory] = useState<LqiSample[]>([]);
  const [usage, setUsage] = useState<DeviceUsage | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [tracing, setTracing] = useState(false);
  const [busyEntity, setBusyEntity] = useState<string | null>(null);
  const [controlFeedback, setControlFeedback] = useState<string | null>(null);
  const [showConfigControls, setShowConfigControls] = useState(false);
  const [repairBusy, setRepairBusy] = useState(false);
  const [showRemoveModal, setShowRemoveModal] = useState(false);

  const handleReconfigure = async () => {
    setRepairBusy(true);
    try {
      const res = await api.reconfigureDevice(device.ieee);
      onNotify(res.message);
      onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Reconfigure failed');
    } finally {
      setRepairBusy(false);
    }
  };

  const handlePairViaRouter = async () => {
    setRepairBusy(true);
    try {
      const res = await api.permitJoin(120, device.ieee);
      onNotify(res.message);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Permit join failed');
    } finally {
      setRepairBusy(false);
    }
  };

  const handleRemoveDevice = async (startPermitJoin: boolean) => {
    setRepairBusy(true);
    try {
      const res = await api.removeDevice(device.ieee, {
        force: true,
        start_permit_join: startPermitJoin,
        permit_duration: 120,
      });
      setShowRemoveModal(false);
      onNotify(
        startPermitJoin
          ? `Removed "${device.name}" & opened pairing for 120s — reset/pair device now!`
          : res.message
      );
      onClose();
      onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Remove device failed');
    } finally {
      setRepairBusy(false);
    }
  };

  const isCriticalPowerSwitch = (devName: string, ent: DeviceEntity) => {
    const hay = `${devName} ${ent.entity_id} ${ent.name || ''}`.toLowerCase();
    return /(server|pakas|fridge|freezer|ups|router|nas|ilmavaihto|ilmanvaihto)/.test(hay);
  };

  const runControl = async (
    ent: DeviceEntity,
    service: string,
    serviceData: Record<string, unknown> = {},
    confirmNeeded = false
  ) => {
    if (confirmNeeded) {
      const ok = window.confirm(
        `Safety check: "${device.name}" looks like a critical power switch (${ent.name || ent.entity_id}). Are you sure you want to send ${service}?`
      );
      if (!ok) return;
    }
    setBusyEntity(ent.entity_id);
    setControlFeedback(null);
    try {
      await api.controlDevice(device.ieee, ent.entity_id, service, serviceData);
      setControlFeedback(`Sent ${service.replace('_', ' ')} → ${ent.name || ent.entity_id.split('.').pop()}`);
      setTimeout(() => setControlFeedback(null), 2600);
    } catch (err) {
      setControlFeedback(err instanceof Error ? `Error: ${err.message}` : 'Control failed');
    } finally {
      setBusyEntity(null);
    }
  };

  const shortEntityLabel = (ent: DeviceEntity) => {
    const raw = (ent.name || ent.entity_id.split('.').pop() || ent.entity_id).replace(/_/g, ' ');
    if (raw.toLowerCase().startsWith(device.name.toLowerCase())) {
      const stripped = raw.slice(device.name.length).replace(/^[\s\-_:]+/, '');
      return stripped || raw;
    }
    return raw;
  };

  const primaryControls = React.useMemo(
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

  const configControls = React.useMemo(
    () =>
      device.entities.filter(
        (e) =>
          e.domain === 'select' ||
          e.domain === 'number' ||
          (e.domain === 'switch' && e.entity_id.includes('child_lock')) ||
          (e.domain === 'button' && e.device_class !== 'identify')
      ),
    [device.entities]
  );

  const eventEntities = React.useMemo(
    () => device.entities.filter((e) => e.domain === 'event'),
    [device.entities]
  );

  useEffect(() => {
    let alive = true;
    setUsage(null);
    setUsageLoading(true);
    api
      .getDeviceHistory(device.ieee, 24)
      .then((res) => {
        if (alive) setHistory(res.samples || []);
      })
      .catch(() => {});
    api
      .getDeviceUsage(device.ieee)
      .then((res) => {
        if (alive) setUsage(res);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setUsageLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [device.ieee]);

  const byIeee = React.useMemo(() => {
    const m = new Map<string, ZigbeeDevice>();
    allDevices.forEach((d) => m.set(d.ieee, d));
    return m;
  }, [allDevices]);

  const handleTrace = async (dir: 'uplink' | 'downlink') => {
    setTracing(true);
    try {
      await api.traceDevice(device.ieee, dir);
    } finally {
      setTimeout(() => setTracing(false), 600);
    }
  };

  const handleForget = async () => {
    if (!window.confirm(`Remove missing ghost device "${device.name}" from tracking?`)) return;
    await api.forgetMissingDevice(device.ieee);
    onClose();
    onRefresh();
  };

  // Build SVG sparkline path for LQI history
  const sparkline = React.useMemo(() => {
    const pts = history.filter((s) => s.lqi !== null && s.lqi !== undefined);
    if (pts.length < 2) return null;
    const w = 280;
    const h = 48;
    const coords = pts.map((p, idx) => {
      const x = (idx / (pts.length - 1)) * w;
      const y = h - (Math.max(0, Math.min(255, p.lqi || 0)) / 255) * (h - 6) - 3;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    return { w, h, line: `M ${coords.join(' L ')}`, last: pts[pts.length - 1].lqi };
  }, [history]);

  const routeSourceBadge: Record<string, { label: string; cls: string }> = {
    routing_table: {
      label: 'Routing Table (Verified)',
      cls: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
    },
    parent_tree: {
      label: 'Parent-Child Tree',
      cls: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40',
    },
    direct: {
      label: 'Direct to Coordinator',
      cls: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
    },
    lqi_estimated: {
      label: 'LQI-Estimated Path',
      cls: 'bg-violet-500/20 text-violet-300 border-violet-500/40',
    },
    unreachable: {
      label: 'Unreachable',
      cls: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
    },
  };
  const rBadge = routeSourceBadge[device.route_source] || routeSourceBadge.lqi_estimated;

  return (
    <aside className="w-[360px] shrink-0 border-l border-slate-800/80 bg-[#080e1c]/95 backdrop-blur-xl flex flex-col h-full overflow-hidden z-20">
      {/* Header */}
      <div className="p-4 border-b border-slate-800/80 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span
              className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                device.available
                  ? 'bg-emerald-400 shadow-[0_0_8px_#34d399]'
                  : 'bg-rose-500 shadow-[0_0_8px_#f43f5e]'
              }`}
            />
            <h2 className="text-sm font-bold text-slate-100 truncate">{device.name}</h2>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
            <span className={`px-1.5 py-0.5 rounded border font-mono text-[10px] ${protocolStyle(device.protocol).badge}`}>
              {protocolStyle(device.protocol).label}
            </span>
            <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 font-medium">
              {device.device_type}
            </span>
            {device.area_name && (
              <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300">
                {device.area_name}
              </span>
            )}
            <span className="font-mono text-[10px] text-slate-500">{device.nwk}</span>
          </div>
        </div>
        <button
          onClick={onClose}
          className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-slate-100"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Scrollable Content */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* Quick Actions */}
        <div className="flex flex-wrap gap-2">
          {device.device_type !== 'Coordinator' && device.available && (
            <>
              <button
                onClick={() => handleTrace('uplink')}
                disabled={tracing}
                className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 border border-cyan-500/40 text-xs font-medium transition"
              >
                <Send className="w-3.5 h-3.5" />
                Trace Uplink
              </button>
              <button
                onClick={() => handleTrace('downlink')}
                disabled={tracing}
                className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-500/20 hover:bg-violet-500/30 text-violet-200 border border-violet-500/40 text-xs font-medium transition"
              >
                <Radio className="w-3.5 h-3.5" />
                Trace Downlink
              </button>
            </>
          )}
          {device.device_type === 'Router' && device.available && (
            <button
              onClick={() => onSimulateOutage(device.ieee)}
              className={`w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition ${
                isSimulatedOffline
                  ? 'bg-rose-500/30 text-rose-100 border-rose-400'
                  : 'bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 border-amber-500/35'
              }`}
            >
              <ZapOff className="w-3.5 h-3.5" />
              {isSimulatedOffline ? 'End Outage Simulation' : 'Simulate Router Outage (What-If)'}
            </button>
          )}
          {device.is_missing && (
            <button
              onClick={handleForget}
              className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 border border-rose-500/40 text-xs font-medium"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Forget Missing Ghost Device
            </button>
          )}
        </div>

        {/* Diagnostic Warnings */}
        {device.diagnostic_hints.length > 0 && (
          <div className="rounded-xl bg-amber-500/10 border border-amber-500/35 p-3 space-y-1.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-300">
              <AlertTriangle className="w-3.5 h-3.5" />
              Diagnostics
            </div>
            {device.diagnostic_hints.map((h, i) => (
              <p key={i} className="text-[11px] text-amber-100/90 leading-relaxed">
                • {h}
              </p>
            ))}
          </div>
        )}

        {/* Interactive Device Controls */}
        {(primaryControls.length > 0 || configControls.length > 0 || eventEntities.length > 0) && (
          <div className="rounded-xl bg-slate-900/90 border border-cyan-500/30 p-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-cyan-200 flex items-center gap-1.5">
                <Zap className="w-3.5 h-3.5 text-cyan-400" />
                Device Controls
              </span>
              {!device.available && (
                <span className="text-[10px] text-rose-300 font-mono">Device offline</span>
              )}
            </div>

            {controlFeedback && (
              <div className="text-[11px] px-2.5 py-1.5 rounded-lg bg-cyan-500/15 border border-cyan-500/30 text-cyan-200">
                {controlFeedback}
              </div>
            )}

            {/* Primary Actuator Controls (Lights, Switches, Identify Buttons, Covers, Fans, Locks) */}
            {primaryControls.length > 0 && (
              <div className="space-y-2">
                {primaryControls.map((ent) => {
                  const isBusy = busyEntity === ent.entity_id;
                  const unavailable = !device.available || ent.state === 'unavailable';
                  const isOn = ent.state === 'on';
                  const attrs = ent.attributes || {};

                  if (ent.domain === 'light') {
                    const briPct =
                      typeof attrs.brightness === 'number'
                        ? Math.round((attrs.brightness / 255) * 100)
                        : isOn
                          ? 100
                          : 0;
                    const hasKelvin =
                      typeof attrs.min_color_temp_kelvin === 'number' &&
                      typeof attrs.max_color_temp_kelvin === 'number';
                    return (
                      <div
                        key={ent.entity_id}
                        className="p-2.5 rounded-xl bg-slate-950/80 border border-slate-800 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <Lightbulb
                              className={`w-4 h-4 shrink-0 ${
                                isOn ? 'text-amber-300 drop-shadow-[0_0_6px_#fcd34d]' : 'text-slate-500'
                              }`}
                            />
                            <span className="text-xs font-medium text-slate-200 truncate">
                              {shortEntityLabel(ent)}
                            </span>
                          </div>
                          <button
                            disabled={unavailable || isBusy}
                            onClick={() => runControl(ent, isOn ? 'turn_off' : 'turn_on')}
                            className={`px-3 py-1 rounded-lg text-[11px] font-semibold transition border disabled:opacity-40 ${
                              isOn
                                ? 'bg-amber-400/20 text-amber-200 border-amber-400/50 hover:bg-amber-400/30'
                                : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                            }`}
                          >
                            {isBusy ? '…' : isOn ? 'ON' : 'OFF'}
                          </button>
                        </div>
                        <label className="flex items-center gap-2 text-[10px] text-slate-400">
                          <span className="w-16">Brightness</span>
                          <input
                            type="range"
                            min={1}
                            max={100}
                            disabled={unavailable || isBusy}
                            defaultValue={briPct || 50}
                            onMouseUp={(e) => {
                              const pct = Number((e.target as HTMLInputElement).value);
                              runControl(ent, 'turn_on', { brightness: Math.round((pct / 100) * 255) });
                            }}
                            onTouchEnd={(e) => {
                              const pct = Number((e.target as HTMLInputElement).value);
                              runControl(ent, 'turn_on', { brightness: Math.round((pct / 100) * 255) });
                            }}
                            className="flex-1 accent-amber-400"
                          />
                          <span className="font-mono w-8 text-right">{briPct}%</span>
                        </label>
                        {hasKelvin && (
                          <label className="flex items-center gap-2 text-[10px] text-slate-400">
                            <span className="w-16">Temp (K)</span>
                            <input
                              type="range"
                              min={attrs.min_color_temp_kelvin}
                              max={attrs.max_color_temp_kelvin}
                              step={100}
                              disabled={unavailable || isBusy}
                              defaultValue={attrs.color_temp_kelvin || 3000}
                              onMouseUp={(e) =>
                                runControl(ent, 'turn_on', {
                                  color_temp_kelvin: Number((e.target as HTMLInputElement).value),
                                })
                              }
                              className="flex-1 accent-cyan-400"
                            />
                            <span className="font-mono w-10 text-right">
                              {attrs.color_temp_kelvin || '—'}K
                            </span>
                          </label>
                        )}
                      </div>
                    );
                  }

                  if (ent.domain === 'switch' || ent.domain === 'fan' || ent.domain === 'siren') {
                    const critical = ent.domain === 'switch' && isCriticalPowerSwitch(device.name, ent);
                    return (
                      <div
                        key={ent.entity_id}
                        className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl bg-slate-950/80 border border-slate-800"
                      >
                        <div className="min-w-0 flex items-center gap-2">
                          <Power
                            className={`w-3.5 h-3.5 shrink-0 ${
                              isOn ? 'text-emerald-400' : 'text-slate-500'
                            }`}
                          />
                          <div className="truncate">
                            <div className="text-xs font-medium text-slate-200 truncate">
                              {shortEntityLabel(ent)}
                            </div>
                            {critical && (
                              <div className="text-[10px] text-amber-400/90">
                                Protected power switch (asks before toggling)
                              </div>
                            )}
                          </div>
                        </div>
                        <button
                          disabled={unavailable || isBusy}
                          onClick={() => runControl(ent, isOn ? 'turn_off' : 'turn_on', {}, critical)}
                          className={`px-3 py-1 rounded-lg text-[11px] font-semibold transition border disabled:opacity-40 shrink-0 ${
                            isOn
                              ? 'bg-emerald-500/20 text-emerald-200 border-emerald-500/50 hover:bg-emerald-500/30'
                              : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                          }`}
                        >
                          {isBusy ? '…' : isOn ? 'ON' : 'OFF'}
                        </button>
                      </div>
                    );
                  }

                  if (ent.domain === 'button') {
                    return (
                      <button
                        key={ent.entity_id}
                        disabled={unavailable || isBusy}
                        onClick={() => runControl(ent, 'press')}
                        className="w-full flex items-center justify-between px-3 py-2 rounded-xl bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/30 text-xs text-cyan-200 transition disabled:opacity-40"
                      >
                        <span className="flex items-center gap-2 font-medium">
                          <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
                          {ent.device_class === 'identify'
                            ? 'Identify Device (Blink / Flash)'
                            : shortEntityLabel(ent)}
                        </span>
                        <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-cyan-500/20">
                          {isBusy ? 'Sending…' : 'Press'}
                        </span>
                      </button>
                    );
                  }

                  if (ent.domain === 'cover') {
                    return (
                      <div
                        key={ent.entity_id}
                        className="p-2.5 rounded-xl bg-slate-950/80 border border-slate-800 space-y-1.5"
                      >
                        <div className="text-xs font-medium text-slate-200">{shortEntityLabel(ent)}</div>
                        <div className="grid grid-cols-3 gap-1.5">
                          {(['open_cover', 'stop_cover', 'close_cover'] as const).map((svc) => (
                            <button
                              key={svc}
                              disabled={unavailable || isBusy}
                              onClick={() => runControl(ent, svc)}
                              className="py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 capitalize"
                            >
                              {svc.split('_')[0]}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  }

                  if (ent.domain === 'lock') {
                    const locked = ent.state === 'locked';
                    return (
                      <div
                        key={ent.entity_id}
                        className="flex items-center justify-between px-2.5 py-2 rounded-xl bg-slate-950/80 border border-slate-800"
                      >
                        <span className="text-xs font-medium text-slate-200">{shortEntityLabel(ent)}</span>
                        <button
                          disabled={unavailable || isBusy}
                          onClick={() => runControl(ent, locked ? 'unlock' : 'lock', {}, true)}
                          className="px-3 py-1 rounded-lg bg-amber-500/20 text-amber-200 border border-amber-500/40 text-[11px] font-semibold"
                        >
                          {locked ? 'Locked (Unlock)' : 'Unlocked (Lock)'}
                        </button>
                      </div>
                    );
                  }

                  return null;
                })}
              </div>
            )}

            {/* Physical Remote / Button Event Feed */}
            {eventEntities.length > 0 && (
              <div className="p-2.5 rounded-xl bg-violet-500/10 border border-violet-500/30 space-y-1.5">
                <div className="text-[11px] font-semibold text-violet-200">
                  Physical Remote Input (Paired to HA Automations)
                </div>
                <p className="text-[10px] text-slate-400">
                  Physical Zigbee remotes transmit button presses to Home Assistant rather than switching loads directly.
                </p>
                {eventEntities.map((ev) => (
                  <div
                    key={ev.entity_id}
                    className="flex items-center justify-between text-[10px] px-2 py-1 rounded bg-slate-950/70"
                  >
                    <span className="text-slate-300 truncate">{shortEntityLabel(ev)}</span>
                    <span className="font-mono text-violet-300 shrink-0 ml-2">
                      {ev.attributes?.event_type || 'ready'}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* Collapsible Device Config Controls (Selects, Numbers, Child Lock) */}
            {configControls.length > 0 && (
              <div className="pt-1 border-t border-slate-800/80">
                <button
                  onClick={() => setShowConfigControls((v) => !v)}
                  className="w-full flex items-center justify-between text-[11px] text-slate-400 hover:text-slate-200 py-1"
                >
                  <span className="flex items-center gap-1.5">
                    <Sliders className="w-3 h-3" />
                    Device Settings ({configControls.length})
                  </span>
                  {showConfigControls ? (
                    <ChevronDown className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" />
                  )}
                </button>

                {showConfigControls && (
                  <div className="mt-2 space-y-2">
                    {configControls.map((ent) => {
                      const unavailable = !device.available || ent.state === 'unavailable';
                      const isBusy = busyEntity === ent.entity_id;
                      const attrs = ent.attributes || {};

                      if (ent.domain === 'select' && Array.isArray(attrs.options)) {
                        return (
                          <div
                            key={ent.entity_id}
                            className="flex items-center justify-between gap-2 text-[11px]"
                          >
                            <span className="text-slate-400 truncate">{shortEntityLabel(ent)}</span>
                            <select
                              disabled={unavailable || isBusy}
                              value={ent.state || ''}
                              onChange={(e) =>
                                runControl(ent, 'select_option', { option: e.target.value })
                              }
                              className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-[11px] text-slate-200 max-w-[140px]"
                            >
                              {attrs.options.map((opt: string) => (
                                <option key={opt} value={opt}>
                                  {opt}
                                </option>
                              ))}
                            </select>
                          </div>
                        );
                      }

                      if (ent.domain === 'number') {
                        return (
                          <div key={ent.entity_id} className="space-y-1 text-[11px]">
                            <div className="flex items-center justify-between text-slate-400">
                              <span className="truncate">{shortEntityLabel(ent)}</span>
                              <span className="font-mono text-cyan-300">{ent.state ?? '—'}</span>
                            </div>
                            <input
                              type="range"
                              min={attrs.min ?? 0}
                              max={attrs.max ?? 255}
                              step={attrs.step ?? 1}
                              disabled={unavailable || isBusy}
                              defaultValue={Number(ent.state) || attrs.min || 0}
                              onMouseUp={(e) =>
                                runControl(ent, 'set_value', {
                                  value: Number((e.target as HTMLInputElement).value),
                                })
                              }
                              className="w-full accent-cyan-400"
                            />
                          </div>
                        );
                      }

                      if (ent.domain === 'switch') {
                        const isOn = ent.state === 'on';
                        return (
                          <div
                            key={ent.entity_id}
                            className="flex items-center justify-between text-[11px]"
                          >
                            <span className="text-slate-400 truncate">{shortEntityLabel(ent)}</span>
                            <button
                              disabled={unavailable || isBusy}
                              onClick={() => runControl(ent, isOn ? 'turn_off' : 'turn_on')}
                              className={`px-2.5 py-0.5 rounded-md border text-[10px] font-semibold ${
                                isOn
                                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                                  : 'bg-slate-800 text-slate-400 border-slate-700'
                              }`}
                            >
                              {isOn ? 'ON' : 'OFF'}
                            </button>
                          </div>
                        );
                      }

                      if (ent.domain === 'button') {
                        return (
                          <button
                            key={ent.entity_id}
                            disabled={unavailable || isBusy}
                            onClick={() => runControl(ent, 'press')}
                            className="w-full text-left px-2.5 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-800 text-[11px] text-slate-300"
                          >
                            Press: {shortEntityLabel(ent)}
                          </button>
                        );
                      }

                      return null;
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Used in Home Assistant (Automations, Dashboards, Scripts, Scenes) */}
        {device.device_type !== 'Coordinator' && (
          <div className="rounded-xl bg-slate-900/90 border border-indigo-500/30 p-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-indigo-200 flex items-center gap-1.5">
                <Workflow className="w-3.5 h-3.5 text-indigo-400" />
                Used in Home Assistant
              </span>
              {usageLoading && (
                <span className="text-[10px] font-mono text-slate-400">Scanning…</span>
              )}
            </div>

            {!usageLoading &&
              usage &&
              usage.automations.length === 0 &&
              usage.dashboards.length === 0 &&
              usage.scripts.length === 0 &&
              usage.scenes.length === 0 && (
                <p className="text-[11px] text-slate-500">
                  Not referenced by any HA automations, scripts, scenes, or dashboards.
                </p>
              )}

            {usage && usage.automations.length > 0 && (
              <div className="space-y-1">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                  Automations ({usage.automations.length})
                </div>
                <div className="space-y-1 max-h-36 overflow-y-auto pr-0.5">
                  {usage.automations.map((a) => (
                    <a
                      key={a.entity_id}
                      href={a.edit_url}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-950/80 hover:bg-indigo-500/15 border border-slate-800 hover:border-indigo-400/40 text-xs transition group"
                      title={`Edit automation ${a.entity_id} in Home Assistant`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            a.state === 'on' ? 'bg-emerald-400' : 'bg-slate-600'
                          }`}
                        />
                        <span className="truncate text-slate-200 group-hover:text-white font-medium">
                          {a.name}
                        </span>
                      </span>
                      <ExternalLink className="w-3 h-3 text-slate-500 group-hover:text-indigo-300 shrink-0" />
                    </a>
                  ))}
                </div>
              </div>
            )}

            {usage && usage.dashboards.length > 0 && (
              <div className="space-y-1">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                  Dashboards ({usage.dashboards.length})
                </div>
                <div className="space-y-1 max-h-36 overflow-y-auto pr-0.5">
                  {usage.dashboards.map((db) => (
                    <a
                      key={`${db.dashboard_url_path}/${db.view_path}`}
                      href={db.url}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-950/80 hover:bg-cyan-500/15 border border-slate-800 hover:border-cyan-400/40 text-xs transition group"
                      title={`Matched entities: ${db.matched_entities.join(', ')}`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <LayoutDashboard className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                        <span className="truncate text-slate-200 group-hover:text-white">
                          <span className="font-medium">{db.dashboard_title}</span>
                          <span className="text-slate-500"> → </span>
                          <span className="text-cyan-200/90">{db.view_title}</span>
                        </span>
                      </span>
                      <ExternalLink className="w-3 h-3 text-slate-500 group-hover:text-cyan-300 shrink-0" />
                    </a>
                  ))}
                </div>
              </div>
            )}

            {usage && (usage.scripts.length > 0 || usage.scenes.length > 0) && (
              <div className="space-y-1">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                  Scripts & Scenes ({usage.scripts.length + usage.scenes.length})
                </div>
                <div className="space-y-1">
                  {usage.scripts.map((s) => (
                    <a
                      key={s.entity_id}
                      href={s.edit_url}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-950/80 hover:bg-violet-500/15 border border-slate-800 text-xs transition group"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <Play className="w-3 h-3 text-violet-400 shrink-0" />
                        <span className="truncate text-slate-200">{s.name}</span>
                      </span>
                      <ExternalLink className="w-3 h-3 text-slate-500 group-hover:text-violet-300 shrink-0" />
                    </a>
                  ))}
                  {usage.scenes.map((sc) => (
                    <a
                      key={sc.entity_id}
                      href={sc.edit_url}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-950/80 hover:bg-amber-500/15 border border-slate-800 text-xs transition group"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <Sparkles className="w-3 h-3 text-amber-400 shrink-0" />
                        <span className="truncate text-slate-200">{sc.name}</span>
                      </span>
                      <ExternalLink className="w-3 h-3 text-slate-500 group-hover:text-amber-300 shrink-0" />
                    </a>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Troubleshoot & Repair Toolbox */}
        {!['Coordinator', 'BorderRouter', 'MatterHub'].includes(device.device_type) && !device.is_missing && (
          <div className="rounded-xl bg-slate-900/90 border border-slate-700/80 p-3 space-y-2">
            <div className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
              <Wrench className="w-3.5 h-3.5 text-amber-400" />
              Troubleshoot & Repair
            </div>

            {(device.protocol || 'zigbee') === 'zigbee' && (
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  onClick={handleReconfigure}
                  disabled={repairBusy}
                  className="flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-medium transition disabled:opacity-40"
                  title="Re-push Zigbee bindings & reporting without losing HA automations"
                >
                  <RotateCcw className={`w-3.5 h-3.5 text-cyan-400 ${repairBusy ? 'animate-spin' : ''}`} />
                  Reconfigure
                </button>

                <button
                  onClick={() => setShowRemoveModal(true)}
                  disabled={repairBusy}
                  className="flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 border border-rose-500/35 text-[11px] font-medium transition disabled:opacity-40"
                  title="Remove device from ZHA/Z2M and optionally open pairing to re-add it"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Remove / Re-Pair
                </button>
              </div>
            )}

            {(device.protocol || 'zigbee') === 'zigbee' && device.device_type === 'Router' && device.available && (
              <button
                onClick={handlePairViaRouter}
                disabled={repairBusy}
                className="w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-200 border border-emerald-500/35 text-[11px] font-medium transition disabled:opacity-40"
                title="Force new/re-paired sensors to join directly through this healthy router"
              >
                <PlusCircle className="w-3.5 h-3.5" />
                Pair New Devices via This Router (120s)
              </button>
            )}

            {network.ha_url && device.device_reg_id && (
              <a
                href={`${network.ha_url}/config/devices/device/${device.device_reg_id}`}
                target="_blank"
                rel="noreferrer"
                className="w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 text-slate-300 border border-slate-800 text-[11px] transition"
              >
                <ExternalLink className="w-3 h-3 text-cyan-400" />
                Open Device Page in Home Assistant
              </a>
            )}
          </div>
        )}

        {/* Key Metrics Grid */}
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-2.5">
            <div className="text-[10px] uppercase text-slate-500 flex items-center gap-1">
              <Wifi className="w-3 h-3" /> Signal (LQI / RSSI)
            </div>
            <div className="mt-1 font-mono text-sm font-bold" style={{ color: lqiColor(device.lqi) }}>
              {device.lqi ?? '—'}{' '}
              <span className="text-[11px] font-normal text-slate-400">
                {device.rssi !== null && device.rssi !== undefined ? `/ ${device.rssi} dBm` : ''}
              </span>
            </div>
          </div>

          <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-2.5">
            <div className="text-[10px] uppercase text-slate-500">Uptime & Last Seen</div>
            <div className="mt-1 font-mono text-sm font-bold text-emerald-300">
              {device.uptime_pct.toFixed(1)}%
            </div>
            <div className="text-[10px] text-slate-400">{formatAge(device.last_seen_age_seconds)}</div>
          </div>

          <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-2.5">
            <div className="text-[10px] uppercase text-slate-500 flex items-center gap-1">
              <Battery className="w-3 h-3" /> Power
            </div>
            <div className="mt-1 text-xs font-semibold text-slate-200">
              {device.battery !== null && device.battery !== undefined
                ? `${device.battery.toFixed(0)}% Battery`
                : device.power_source}
            </div>
          </div>

          <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-2.5">
            <div className="text-[10px] uppercase text-slate-500">Messages (1h) / Outages</div>
            <div className="mt-1 font-mono text-xs font-semibold text-cyan-300">
              {device.message_count_1h} msgs ·{' '}
              <span className={device.outage_count_7d > 0 ? 'text-rose-400' : 'text-slate-400'}>
                {device.outage_count_7d} drops
              </span>
            </div>
          </div>
        </div>

        {/* Route Path to Coordinator */}
        {device.device_type !== 'Coordinator' && (
          <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-200">
                Message Path ({device.hop_count ?? '—'} hop{device.hop_count === 1 ? '' : 's'})
              </span>
              <span className={`text-[10px] px-1.5 py-0.5 rounded border ${rBadge.cls}`}>
                {rBadge.label}
              </span>
            </div>

            {device.route_path.length >= 2 ? (
              <div className="space-y-1.5">
                {device.route_path.map((hopIeee, idx) => {
                  const hopDev = byIeee.get(hopIeee);
                  const isLast = idx === device.route_path.length - 1;
                  return (
                    <div key={hopIeee} className="flex flex-col">
                      <button
                        onClick={() => onSelectDevice(hopIeee)}
                        className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-slate-950/80 hover:bg-slate-800/80 border border-slate-800 text-left text-xs transition"
                      >
                        <span className="truncate font-medium text-slate-200">
                          {hopDev?.name || hopIeee}
                        </span>
                        <span className="text-[10px] font-mono text-slate-400 ml-2 shrink-0">
                          {hopDev?.device_type === 'Coordinator'
                            ? 'COORD'
                            : `LQI ${hopDev?.lqi ?? '—'}`}
                        </span>
                      </button>
                      {!isLast && (
                        <div className="flex items-center justify-center py-0.5 text-cyan-400/70">
                          <ArrowRight className="w-3.5 h-3.5 rotate-90" />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="text-xs text-rose-300/90 flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4" />
                No active route to Coordinator found.
              </div>
            )}
          </div>
        )}

        {/* 24h LQI Sparkline */}
        {sparkline && (
          <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-3">
            <div className="flex items-center justify-between text-xs mb-1.5">
              <span className="font-semibold text-slate-200">LQI Trend (24h)</span>
              <span className="font-mono text-[11px] text-cyan-300">Latest: {sparkline.last}</span>
            </div>
            <svg viewBox={`0 0 ${sparkline.w} ${sparkline.h}`} className="w-full h-12 overflow-visible">
              <path
                d={sparkline.line}
                fill="none"
                stroke="#22d3ee"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
        )}

        {/* Neighbors Table */}
        <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-3 space-y-2">
          <div className="text-xs font-semibold text-slate-200">
            Neighbors ({device.neighbors.length})
          </div>
          {device.neighbors.length === 0 ? (
            <p className="text-[11px] text-slate-500">No neighbor table reported by this device.</p>
          ) : (
            <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
              {[...device.neighbors]
                .sort((a, b) => b.lqi - a.lqi)
                .map((nb) => {
                  const nd = byIeee.get(nb.ieee);
                  const pct = Math.min(100, Math.round((nb.lqi / 255) * 100));
                  return (
                    <button
                      key={`${nb.ieee}-${nb.relationship}`}
                      onClick={() => nd && onSelectDevice(nd.ieee)}
                      className="w-full text-left p-2 rounded-lg bg-slate-950/70 hover:bg-slate-800/70 border border-slate-800/80 transition"
                    >
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-medium text-slate-200 truncate">
                          {nd?.name || nb.ieee}
                        </span>
                        <span className="font-mono font-semibold ml-2" style={{ color: lqiColor(nb.lqi) }}>
                          {nb.lqi}
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${pct}%`, backgroundColor: lqiColor(nb.lqi) }}
                        />
                      </div>
                      <div className="mt-1 flex items-center justify-between text-[10px] text-slate-500">
                        <span>{nb.relationship}</span>
                        <span>{nb.device_type}</span>
                      </div>
                    </button>
                  );
                })}
            </div>
          )}
        </div>

        {/* Hardware & Entities */}
        <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-3 space-y-2 text-[11px]">
          <div className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
            <Cpu className="w-3.5 h-3.5 text-slate-400" />
            Hardware & Metadata
          </div>
          <div className="grid grid-cols-3 gap-y-1 text-slate-400">
            <span>Manufacturer</span>
            <span className="col-span-2 text-slate-200 truncate">{device.manufacturer}</span>
            <span>Model</span>
            <span className="col-span-2 text-slate-200 font-mono truncate">{device.model}</span>
            <span>IEEE / ID</span>
            <span className="col-span-2 text-slate-300 font-mono text-[10px] truncate">{device.ieee}</span>
            {device.mac_address && (
              <>
                <span>MAC</span>
                <span className="col-span-2 text-slate-300 font-mono text-[10px]">{device.mac_address}</span>
              </>
            )}
            {device.network_name && (
              <>
                <span>Network</span>
                <span className="col-span-2 text-teal-300 font-mono text-[10px]">{device.network_name}</span>
              </>
            )}
            {device.ip_addresses && device.ip_addresses.length > 0 && (
              <>
                <span>IP(s)</span>
                <span className="col-span-2 text-fuchsia-200 font-mono text-[10px] break-all">
                  {device.ip_addresses.join(', ')}
                </span>
              </>
            )}
            {device.fabrics && device.fabrics.length > 0 && (
              <>
                <span>Fabrics</span>
                <span className="col-span-2 flex flex-wrap gap-1">
                  {device.fabrics.map((f) => (
                    <span
                      key={f}
                      className="px-1.5 py-0.5 rounded bg-fuchsia-500/15 border border-fuchsia-500/30 text-fuchsia-200 text-[10px]"
                    >
                      {f}
                    </span>
                  ))}
                </span>
              </>
            )}
            {device.quirk_applied && (
              <>
                <span>Quirk</span>
                <span className="col-span-2 text-cyan-300 font-mono text-[10px] truncate">
                  {device.quirk_class || 'Applied'}
                </span>
              </>
            )}
          </div>

          {device.entities.length > 0 && (
            <div className="pt-2 border-t border-slate-800 space-y-1">
              <div className="text-[10px] uppercase text-slate-500 font-semibold">
                Home Assistant Entities ({device.entities.length})
              </div>
              <div className="max-h-36 overflow-y-auto space-y-1">
                {device.entities.slice(0, 12).map((ent) => (
                  <div
                    key={ent.entity_id}
                    className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-slate-950/70 text-[10px]"
                  >
                    <span className="font-mono text-slate-400 truncate">{ent.entity_id}</span>
                    <span className="font-mono text-cyan-300 shrink-0">
                      {ent.state ?? '—'}
                      {ent.unit ? ` ${ent.unit}` : ''}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
      {/* Remove & Re-Pair Confirmation Modal */}
      {showRemoveModal && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="glass-panel border-rose-500/50 rounded-2xl p-5 w-full max-w-md space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-rose-200 flex items-center gap-2">
                  <Trash2 className="w-4 h-4 text-rose-400" />
                  Remove & Re-Pair "{device.name}"?
                </h3>
                <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                  This removes <code className="text-slate-300">{device.ieee}</code> from{' '}
                  {network.source.toUpperCase()}. Choose <b>Remove & Open Pairing</b> to immediately
                  open a 120-second pairing window so you can hold the reset button on the physical
                  device and re-join it right away.
                </p>
              </div>
              <button
                onClick={() => setShowRemoveModal(false)}
                className="p-1 rounded-lg hover:bg-slate-800 text-slate-400"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {usage && (usage.automations.length > 0 || usage.dashboards.length > 0) && (
              <div className="rounded-xl bg-rose-500/15 border border-rose-500/40 p-3 text-[11px] text-rose-200">
                <b>Impact warning:</b> This device is currently used in{' '}
                <b>{usage.automations.length} automation(s)</b> and{' '}
                <b>{usage.dashboards.length} dashboard view(s)</b>. Removing it may require re-linking if entity IDs change.
              </div>
            )}

            <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3 text-[11px] text-amber-200/90">
              Tip: If the device is only stale, try <b>Reconfigure</b> first — it keeps all entity
              IDs and automations intact.
            </div>

            <div className="flex flex-col gap-2">
              <button
                disabled={repairBusy}
                onClick={() => handleRemoveDevice(true)}
                className="w-full py-2 rounded-xl bg-gradient-to-r from-rose-500 to-amber-500 hover:brightness-110 text-slate-950 font-bold text-xs transition disabled:opacity-50"
              >
                {repairBusy ? 'Removing…' : 'Remove Device & Open Pairing (120s)'}
              </button>
              <div className="grid grid-cols-2 gap-2">
                <button
                  disabled={repairBusy}
                  onClick={() => handleRemoveDevice(false)}
                  className="py-2 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 border border-rose-500/40 text-xs font-medium"
                >
                  Remove Only
                </button>
                <button
                  onClick={() => setShowRemoveModal(false)}
                  className="py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-medium"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
};
