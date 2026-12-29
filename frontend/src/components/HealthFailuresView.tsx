import React, { useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  BatteryLow,
  CheckCircle2,
  Clock,
  Ghost,
  GitFork,
  Radio,
  RotateCcw,
  ShieldAlert,
  Trash2,
  WifiOff,
} from 'lucide-react';
import { api, formatAge, formatDuration, lqiColor, protocolStyle } from '../api';
import type { HealthSummary, IncidentRecord, MeshLink, NetworkInfo, ZigbeeDevice } from '../types';

interface HealthFailuresViewProps {
  network: NetworkInfo;
  health: HealthSummary;
  devices: ZigbeeDevice[];
  links: MeshLink[];
  incidents: IncidentRecord[];
  onInspectDevice: (ieee: string) => void;
  onRefresh: () => void;
  onNotify: (msg: string) => void;
}

export const HealthFailuresView: React.FC<HealthFailuresViewProps> = ({
  network,
  health,
  devices,
  links,
  incidents,
  onInspectDevice,
  onRefresh,
  onNotify,
}) => {
  const [busyIeee, setBusyIeee] = useState<string | null>(null);

  const quickReconfigure = async (e: React.MouseEvent, d: ZigbeeDevice) => {
    e.stopPropagation();
    setBusyIeee(d.ieee);
    try {
      const res = await api.reconfigureDevice(d.ieee);
      onNotify(res.message);
      onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Reconfigure failed');
    } finally {
      setBusyIeee(null);
    }
  };

  const quickRemoveAndPair = async (e: React.MouseEvent, d: ZigbeeDevice) => {
    e.stopPropagation();
    const ok = window.confirm(
      `Remove "${d.name}" (${d.ieee}) from ${network.source.toUpperCase()} and immediately open pairing mode for 120s so you can re-add it?`
    );
    if (!ok) return;
    setBusyIeee(d.ieee);
    try {
      await api.removeDevice(d.ieee, { force: true, start_permit_join: true, permit_duration: 120 });
      onNotify(`Removed "${d.name}" & opened 120s pairing window!`);
      onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Remove failed');
    } finally {
      setBusyIeee(null);
    }
  };

  // 2.4 GHz Zigbee vs Wi-Fi overlap verdict
  const zbChannel = network.channel;
  const channelVerdict = React.useMemo(() => {
    if (!zbChannel) return null;
    if ([15, 20, 25, 26].includes(zbChannel)) {
      return {
        label: `Channel ${zbChannel} — Optimal Low-Interference Gap`,
        cls: 'text-emerald-300 bg-emerald-500/15 border-emerald-500/35',
        detail:
          'Sits in the clean sideband gap between standard 20 MHz Wi-Fi channels 1, 6, and 11.',
      };
    }
    if ([11, 24].includes(zbChannel)) {
      return {
        label: `Channel ${zbChannel} — Moderate Wi-Fi Side-Lobe Overlap`,
        cls: 'text-amber-300 bg-amber-500/15 border-amber-500/35',
        detail: 'Near the edge of Wi-Fi channels 1 or 11; usually fine if APs are kept on 20 MHz width.',
      };
    }
    return {
      label: `Channel ${zbChannel} — Direct 2.4 GHz Wi-Fi Overlap`,
      cls: 'text-rose-300 bg-rose-500/15 border-rose-500/35',
      detail:
        'Overlaps heavily with Wi-Fi channels 1, 6, or 11. If you see random dropouts, keep Wi-Fi on 20 MHz and avoid overlapping channels.',
    };
  }, [zbChannel]);
  const offlineOrMissing = devices
    .filter((d) => !d.available || d.is_missing)
    .sort((a, b) => (b.last_seen_age_seconds || 0) - (a.last_seen_age_seconds || 0));

  const spofRouters = devices.filter((d) => d.is_spof).sort((a, b) => b.dependent_count - a.dependent_count);
  const lowBattery = devices
    .filter((d) => d.battery !== null && d.battery !== undefined && d.battery <= 25)
    .sort((a, b) => (a.battery ?? 100) - (b.battery ?? 100));
  const weakDevices = devices
    .filter((d) => d.available && d.device_type !== 'Coordinator' && d.lqi !== null && d.lqi !== undefined && d.lqi > 0)
    .sort((a, b) => (a.lqi ?? 255) - (b.lqi ?? 255))
    .slice(0, 10);

  const scoreRingColor =
    health.health_score >= 85 ? '#10b981' : health.health_score >= 65 ? '#f59e0b' : '#f43f5e';
  const circumference = 2 * Math.PI * 44;
  const dashOffset = circumference * (1 - health.health_score / 100);

  return (
    <div className="flex-1 h-full overflow-y-auto p-6 space-y-6 atlas-grid-bg">
      {/* Top KPI Summary Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Radial Health Score Card */}
        <div className="lg:col-span-4 glass-panel rounded-2xl p-5 flex items-center gap-5">
          <div className="relative w-28 h-28 shrink-0">
            <svg viewBox="0 0 100 100" className="w-full h-full -rotate-90">
              <circle cx="50" cy="50" r="44" fill="none" stroke="rgba(30,41,59,0.9)" strokeWidth="9" />
              <circle
                cx="50"
                cy="50"
                r="44"
                fill="none"
                stroke={scoreRingColor}
                strokeWidth="9"
                strokeLinecap="round"
                strokeDasharray={circumference}
                strokeDashoffset={dashOffset}
              />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-2xl font-bold font-mono text-slate-100">{health.health_score}</span>
              <span className="text-[10px] uppercase text-slate-400">Health</span>
            </div>
          </div>
          <div className="space-y-1.5 text-xs">
            <h2 className="text-base font-bold text-slate-100">Mesh Diagnostics</h2>
            <p className="text-slate-400 leading-relaxed">
              {health.offline_devices + health.missing_devices === 0
                ? 'All Zigbee devices are online and reporting normally.'
                : `${health.offline_devices + health.missing_devices} device(s) currently offline or missing.`}
            </p>
            <div className="flex flex-wrap gap-2 pt-1 font-mono text-[11px]">
              <span className="text-cyan-300">{health.zigbee_devices ?? health.total_devices} Zigbee</span>
              {(health.thread_devices ?? 0) > 0 && (
                <>
                  <span className="text-slate-600">·</span>
                  <span className="text-teal-300">{health.thread_devices} Thread</span>
                </>
              )}
              {(health.matter_wifi_devices ?? 0) > 0 && (
                <>
                  <span className="text-slate-600">·</span>
                  <span className="text-fuchsia-300">{health.matter_wifi_devices} Matter</span>
                </>
              )}
              <span className="text-slate-600">·</span>
              <span className="text-emerald-300">Avg LQI {health.avg_lqi}</span>
            </div>
          </div>
        </div>

        {/* Stat Tiles */}
        <div className="lg:col-span-8 grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            {
              label: 'Offline / Missing',
              value: health.offline_devices + health.missing_devices,
              sub: `${health.online_devices}/${health.total_devices} online`,
              color: health.offline_devices + health.missing_devices > 0 ? 'text-rose-400' : 'text-emerald-400',
              icon: <WifiOff className="w-4 h-4" />,
            },
            {
              label: 'Active Incidents',
              value: health.active_incidents,
              sub: 'Tracked in SQLite',
              color: health.active_incidents > 0 ? 'text-amber-400' : 'text-emerald-400',
              icon: <ShieldAlert className="w-4 h-4" />,
            },
            {
              label: 'SPOF Routers',
              value: health.spof_routers,
              sub: 'No backup route',
              color: health.spof_routers > 0 ? 'text-amber-300' : 'text-cyan-300',
              icon: <GitFork className="w-4 h-4" />,
            },
            {
              label: 'Weak Links',
              value: health.weak_links,
              sub: `of ${links.length} total links`,
              color: health.weak_links > 0 ? 'text-amber-300' : 'text-emerald-300',
              icon: <AlertTriangle className="w-4 h-4" />,
            },
          ].map((tile) => (
            <div key={tile.label} className="glass-panel rounded-2xl p-4 flex flex-col justify-between">
              <div className="flex items-center justify-between text-slate-400 text-xs">
                <span>{tile.label}</span>
                <span className={tile.color}>{tile.icon}</span>
              </div>
              <div className={`text-2xl font-bold font-mono mt-2 ${tile.color}`}>{tile.value}</div>
              <div className="text-[11px] text-slate-500 mt-1">{tile.sub}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Offline & Missing Devices Table */}
      <section className="glass-panel rounded-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertOctagon className="w-4 h-4 text-rose-400" />
            <h3 className="text-sm font-bold text-slate-100">
              Offline &amp; Missing Devices ({offlineOrMissing.length})
            </h3>
          </div>
          <span className="text-[11px] text-slate-400">Click any device to inspect route & history</span>
        </div>

        {offlineOrMissing.length === 0 ? (
          <div className="p-8 text-center text-sm text-emerald-300 flex flex-col items-center gap-2">
            <CheckCircle2 className="w-8 h-8 text-emerald-400" />
            <span>Zero offline or missing devices detected!</span>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-900/80 text-slate-400 uppercase text-[10px]">
                <tr>
                  <th className="px-4 py-2.5">Device</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Type</th>
                  <th className="px-4 py-2.5">Last Seen</th>
                  <th className="px-4 py-2.5">Uptime</th>
                  <th className="px-4 py-2.5">Diagnostic Root Cause</th>
                  <th className="px-4 py-2.5 text-right">Quick Repair</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {offlineOrMissing.map((d) => (
                  <tr
                    key={d.ieee}
                    onClick={() => onInspectDevice(d.ieee)}
                    className="hover:bg-slate-800/50 cursor-pointer transition"
                  >
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-100 flex items-center gap-2">
                        <span>{d.name}</span>
                        <span className={`px-1.5 py-0.2 rounded border text-[9px] font-mono ${protocolStyle(d.protocol).badge}`}>
                          {protocolStyle(d.protocol).short}
                        </span>
                      </div>
                      <div className="text-[10px] font-mono text-slate-500">
                        {d.manufacturer} {d.model} · {d.ieee}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                          d.is_missing
                            ? 'bg-purple-500/20 text-purple-200 border border-purple-500/40'
                            : 'bg-rose-500/20 text-rose-200 border border-rose-500/40'
                        }`}
                      >
                        {d.is_missing && <Ghost className="w-3 h-3" />}
                        {d.is_missing ? 'MISSING' : 'OFFLINE'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-slate-300">{d.device_type}</td>
                    <td className="px-4 py-3 font-mono text-amber-300">
                      {formatAge(d.last_seen_age_seconds)}
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-300">{d.uptime_pct.toFixed(1)}%</td>
                    <td className="px-4 py-3 text-slate-300 max-w-md">
                      {d.diagnostic_hints[0] || 'Unreachable by coordinator'}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      {!d.is_missing && (d.protocol || 'zigbee') === 'zigbee' && d.device_type !== 'Coordinator' && (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            disabled={busyIeee === d.ieee}
                            onClick={(e) => quickReconfigure(e, d)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-200 border border-slate-700 text-[11px]"
                            title="Reconfigure device bindings"
                          >
                            <RotateCcw className="w-3 h-3" />
                            Reconfig
                          </button>
                          <button
                            disabled={busyIeee === d.ieee}
                            onClick={(e) => quickRemoveAndPair(e, d)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 border border-rose-500/40 text-[11px]"
                            title="Delete device from ZHA/Z2M and open 120s pairing"
                          >
                            <Trash2 className="w-3 h-3" />
                            Remove & Re-Pair
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 2.4 GHz Zigbee + Thread vs Wi-Fi Channel Overlap Analyzer */}
      {zbChannel && channelVerdict && (
        <section className="glass-panel rounded-2xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-bold text-slate-100">
              <Radio className="w-4 h-4 text-cyan-400" />
              2.4 GHz RF Spectrum: Zigbee{network.thread_channel ? ' + Thread' : ''} vs Wi-Fi
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {health.channel_conflict && (
                <span className="text-xs font-semibold px-2.5 py-1 rounded-lg border text-amber-200 bg-amber-500/20 border-amber-400/50">
                  Zigbee &amp; Thread both on CH {zbChannel} — consider separating (e.g. CH 20/25)
                </span>
              )}
              <span className={`text-xs font-semibold px-2.5 py-1 rounded-lg border ${channelVerdict.cls}`}>
                {channelVerdict.label}
              </span>
            </div>
          </div>
          <p className="text-xs text-slate-400">
            {channelVerdict.detail}
            {network.thread_channel ? ` Active Thread network "${network.thread_network_name || 'OTBR'}" is on Channel ${network.thread_channel}.` : ''}
          </p>
          <div className="space-y-1.5 pt-1">
            {/* Wi-Fi 20MHz channels 1, 6, 11 visual track */}
            <div className="relative h-6 rounded-lg bg-slate-900/90 border border-slate-800 overflow-hidden text-[10px] font-mono">
              <div
                className="absolute top-0 bottom-0 bg-violet-500/20 border-x border-violet-400/40 flex items-center justify-center text-violet-300"
                style={{ left: '0%', width: '25%' }}
              >
                Wi-Fi CH 1
              </div>
              <div
                className="absolute top-0 bottom-0 bg-violet-500/20 border-x border-violet-400/40 flex items-center justify-center text-violet-300"
                style={{ left: '31.25%', width: '25%' }}
              >
                Wi-Fi CH 6
              </div>
              <div
                className="absolute top-0 bottom-0 bg-violet-500/20 border-x border-violet-400/40 flex items-center justify-center text-violet-300"
                style={{ left: '62.5%', width: '25%' }}
              >
                Wi-Fi CH 11
              </div>
            </div>
            {/* IEEE 802.15.4 channels 11..26 (Zigbee + Thread) */}
            <div className="grid grid-cols-8 sm:grid-cols-[repeat(16,minmax(0,1fr))] gap-1 text-[10px] font-mono">
              {Array.from({ length: 16 }, (_, i) => 11 + i).map((ch) => {
                const isZb = ch === zbChannel;
                const isTh = ch === network.thread_channel;
                const clean = [15, 20, 25, 26].includes(ch);
                return (
                  <div
                    key={ch}
                    className={`py-1.5 rounded text-center border transition ${
                      isZb && isTh
                        ? 'bg-gradient-to-r from-cyan-400 to-teal-400 text-slate-950 font-bold border-amber-300 shadow-[0_0_14px_rgba(45,212,191,0.7)]'
                        : isZb
                          ? 'bg-cyan-400 text-slate-950 font-bold border-cyan-300 shadow-[0_0_12px_rgba(34,211,238,0.6)]'
                          : isTh
                            ? 'bg-teal-400 text-slate-950 font-bold border-teal-300 shadow-[0_0_12px_rgba(45,212,191,0.6)]'
                            : clean
                              ? 'bg-emerald-500/10 text-emerald-300/80 border-emerald-500/25'
                              : 'bg-slate-900/70 text-slate-500 border-slate-800'
                    }`}
                    title={`802.15.4 Channel ${ch} (${2405 + (ch - 11) * 5} MHz)${isZb ? ' [Zigbee]' : ''}${isTh ? ' [Thread]' : ''}`}
                  >
                    <div>{ch}</div>
                    {(isZb || isTh) && (
                      <div className="text-[8px] leading-none mt-0.5 font-extrabold">
                        {isZb && isTh ? 'ZB+TH' : isZb ? 'ZB' : 'TH'}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {/* Two-Column: Incident Timeline + SPOF / Weak Signal / Low Battery */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        {/* Incident Timeline */}
        <section className="xl:col-span-7 glass-panel rounded-2xl overflow-hidden flex flex-col">
          <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center gap-2">
            <Clock className="w-4 h-4 text-cyan-400" />
            <h3 className="text-sm font-bold text-slate-100">
              Failure & Incident Timeline ({incidents.length})
            </h3>
          </div>
          <div className="divide-y divide-slate-800/70 max-h-[420px] overflow-y-auto">
            {incidents.length === 0 ? (
              <div className="p-6 text-xs text-slate-500 text-center">No incidents recorded yet.</div>
            ) : (
              incidents.map((inc) => (
                <div
                  key={inc.id}
                  onClick={() => onInspectDevice(inc.ieee)}
                  className="px-5 py-3 hover:bg-slate-800/40 cursor-pointer flex items-start justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase ${
                          inc.resolved_at
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : inc.severity === 'critical'
                              ? 'bg-rose-500/20 text-rose-300'
                              : 'bg-amber-500/20 text-amber-300'
                        }`}
                      >
                        {inc.resolved_at ? 'Resolved' : inc.kind.replace('_', ' ')}
                      </span>
                      <span className="font-semibold text-slate-100 truncate">{inc.device_name}</span>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1">{inc.details}</p>
                  </div>
                  <div className="text-right shrink-0 font-mono text-[10px] text-slate-500">
                    <div>{formatDuration(inc.duration_seconds)}</div>
                    <div>{new Date(inc.started_at).toLocaleString()}</div>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Right Stack: SPOF Routers, Weakest Signals, Low Battery */}
        <div className="xl:col-span-5 space-y-5">
          {/* SPOF Routers */}
          <section className="glass-panel rounded-2xl p-4 space-y-2.5">
            <div className="flex items-center gap-2 text-xs font-bold text-amber-300">
              <GitFork className="w-4 h-4" />
              Single Point of Failure Routers ({spofRouters.length})
            </div>
            {spofRouters.length === 0 ? (
              <p className="text-xs text-slate-400">Great redundancy! Every online device has a backup path.</p>
            ) : (
              <div className="space-y-1.5">
                {spofRouters.map((r) => (
                  <button
                    key={r.ieee}
                    onClick={() => onInspectDevice(r.ieee)}
                    className="w-full flex items-center justify-between px-3 py-2 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-xs transition"
                  >
                    <span className="font-medium text-slate-100 truncate">{r.name}</span>
                    <span className="text-amber-300 font-mono text-[11px] shrink-0">
                      {r.dependent_count} dependent{r.dependent_count > 1 ? 's' : ''}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>

          {/* Weakest Signal Devices */}
          <section className="glass-panel rounded-2xl p-4 space-y-2.5">
            <div className="text-xs font-bold text-slate-200">Weakest Online Signals (Lowest LQI)</div>
            <div className="space-y-1.5">
              {weakDevices.map((d) => (
                <button
                  key={d.ieee}
                  onClick={() => onInspectDevice(d.ieee)}
                  className="w-full flex items-center justify-between px-3 py-1.5 rounded-lg bg-slate-900/70 hover:bg-slate-800/80 text-xs transition"
                >
                  <span className="truncate text-slate-200">{d.name}</span>
                  <span className="font-mono font-semibold" style={{ color: lqiColor(d.lqi) }}>
                    LQI {d.lqi} {d.hop_count ? `· ${d.hop_count}h` : ''}
                  </span>
                </button>
              ))}
            </div>
          </section>

          {/* Low Battery */}
          <section className="glass-panel rounded-2xl p-4 space-y-2.5">
            <div className="flex items-center gap-2 text-xs font-bold text-rose-300">
              <BatteryLow className="w-4 h-4" />
              Low Battery Watchlist ({lowBattery.length})
            </div>
            {lowBattery.length === 0 ? (
              <p className="text-xs text-slate-400">All battery devices are above 25%.</p>
            ) : (
              <div className="space-y-1.5">
                {lowBattery.map((d) => (
                  <button
                    key={d.ieee}
                    onClick={() => onInspectDevice(d.ieee)}
                    className="w-full flex items-center justify-between px-3 py-1.5 rounded-lg bg-rose-500/10 border border-rose-500/25 text-xs"
                  >
                    <span className="truncate text-slate-100">{d.name}</span>
                    <span className="font-mono font-bold text-rose-300">{d.battery?.toFixed(0)}%</span>
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
