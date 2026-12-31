import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpCircle,
  Map,
  Network,
  PlusCircle,
  Radar,
  Radio,
  RefreshCw,
  Settings,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { ActiveTab, HealthSummary, NetworkInfo, VersionStatus } from '../types';

interface TopNavProps {
  activeTab: ActiveTab;
  setActiveTab: (tab: ActiveTab) => void;
  network: NetworkInfo;
  health: HealthSummary;
  wsConnected: boolean;
  scanning: boolean;
  onScan: () => void;
  onRefresh: () => void;
  onTogglePermitJoin: () => void;
  versionStatus?: VersionStatus | null;
}

export const TopNav: React.FC<TopNavProps> = ({
  activeTab,
  setActiveTab,
  network,
  health,
  wsConnected,
  scanning,
  onScan,
  onRefresh,
  onTogglePermitJoin,
  versionStatus,
}) => {
  const [permitRemaining, setPermitRemaining] = useState(0);

  useEffect(() => {
    const update = () => {
      if (!network.permit_join_until) {
        setPermitRemaining(0);
        return;
      }
      const diff = Math.max(0, Math.ceil((new Date(network.permit_join_until).getTime() - Date.now()) / 1000));
      setPermitRemaining(diff);
    };
    update();
    const id = window.setInterval(update, 1000);
    return () => clearInterval(id);
  }, [network.permit_join_until]);
  const scoreColor =
    health.health_score >= 85
      ? 'text-emerald-400 border-emerald-500/40 bg-emerald-500/10'
      : health.health_score >= 65
        ? 'text-amber-400 border-amber-500/40 bg-amber-500/10'
        : 'text-rose-400 border-rose-500/40 bg-rose-500/10';

  const tabs: Array<{ id: ActiveTab; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: 'topology', label: 'Mesh Map', icon: <Network className="w-4 h-4" /> },
    { id: 'floorplan', label: 'Floorplan Studio', icon: <Map className="w-4 h-4" /> },
    {
      id: 'health',
      label: 'Health & Failures',
      icon: <ShieldAlert className="w-4 h-4" />,
      badge: health.offline_devices + health.missing_devices,
    },
    { id: 'traffic', label: 'Live Traffic', icon: <Activity className="w-4 h-4" /> },
    { id: 'settings', label: 'Integrations', icon: <Settings className="w-4 h-4" /> },
  ];

  return (
    <header className="h-14 shrink-0 border-b border-slate-800/80 bg-[#080d1a]/95 backdrop-blur-md px-4 flex items-center justify-between gap-3 z-30">
      {/* Brand */}
      <div className="flex items-center gap-3 min-w-0">
        <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-cyan-400 via-sky-500 to-violet-600 p-[1px] shadow-lg shadow-cyan-500/20 shrink-0">
          <div className="w-full h-full rounded-[11px] bg-[#080d1a] flex items-center justify-center">
            <Radio className="w-5 h-5 text-cyan-400" />
          </div>
        </div>
        <div className="leading-tight hidden sm:block">
          <div className="flex items-center gap-1.5 whitespace-nowrap">
            <span className="font-bold text-sm tracking-wide text-slate-100">MESHATLAS</span>
            <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
              ZB{network.channel ? `·${network.channel}` : ''}
            </span>
            {(network.thread_channel || (health.thread_devices ?? 0) > 0) && (
              <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-teal-500/15 text-teal-300 border border-teal-400/35">
                TH{network.thread_channel ? `·${network.thread_channel}` : ''}
              </span>
            )}
            {(health.matter_wifi_devices ?? 0) > 0 && (
              <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-fuchsia-500/15 text-fuchsia-300 border border-fuchsia-400/35">
                MATTER
              </span>
            )}
          </div>
          <div className="text-[11px] text-slate-400 truncate max-w-[220px]">
            {network.coordinator_name || 'Connecting to mesh hubs…'}
          </div>
        </div>
      </div>

      {/* Navigation Tabs */}
      <nav className="flex items-center gap-1 bg-slate-900/80 p-1 rounded-xl border border-slate-800/90 overflow-x-auto">
        {tabs.map((t) => {
          const active = activeTab === t.id;
          return (
            <button
              key={t.id}
              onClick={() => setActiveTab(t.id)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all whitespace-nowrap ${
                active
                  ? 'bg-gradient-to-r from-cyan-500/20 to-violet-500/20 text-cyan-200 border border-cyan-500/40 shadow-sm shadow-cyan-500/10'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60 border border-transparent'
              }`}
            >
              {t.icon}
              <span>{t.label}</span>
              {t.badge !== undefined && t.badge > 0 && (
                <span className="ml-0.5 px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-rose-500/25 text-rose-300 border border-rose-500/40">
                  {t.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Right Status Pills & Actions */}
      <div className="flex items-center gap-2 shrink-0">
        {versionStatus?.update_available && (
          <button
            onClick={() => setActiveTab('settings')}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-400/50 text-xs font-semibold shadow-sm shadow-amber-500/15 transition"
            title={`New MeshAtlas release v${versionStatus.latest_version} available — click for update details`}
          >
            <ArrowUpCircle className="w-3.5 h-3.5 text-amber-300" />
            <span>v{versionStatus.latest_version}</span>
          </button>
        )}

        {/* Live WS indicator */}
        <div
          className="hidden lg:flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-900/80 border border-slate-800 text-[11px] font-mono"
          title={wsConnected ? 'Live WebSocket stream active' : 'Reconnecting WebSocket...'}
        >
          <span
            className={`w-2 h-2 rounded-full ${
              wsConnected ? 'bg-emerald-400 animate-pulse shadow-[0_0_8px_#34d399]' : 'bg-rose-500'
            }`}
          />
          <span className="text-slate-300">{health.messages_per_minute.toFixed(0)} msg/m</span>
        </div>

        {/* Health Score Pill */}
        <button
          onClick={() => setActiveTab('health')}
          className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-semibold transition hover:brightness-110 ${scoreColor}`}
          title="Mesh Health Score — click for full diagnostics"
        >
          {health.health_score >= 85 ? (
            <ShieldCheck className="w-3.5 h-3.5" />
          ) : (
            <AlertTriangle className="w-3.5 h-3.5" />
          )}
          <span>{health.health_score}%</span>
          <span className="hidden xl:inline text-[11px] font-normal opacity-80">
            ({health.online_devices}/{health.total_devices})
          </span>
        </button>

        {/* Actions */}
        <button
          onClick={onTogglePermitJoin}
          className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition ${
            permitRemaining > 0
              ? 'bg-emerald-500/25 text-emerald-200 border-emerald-400/60 shadow-[0_0_12px_rgba(16,185,129,0.25)] animate-pulse'
              : 'bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-200 border-emerald-500/35'
          }`}
          title={
            permitRemaining > 0
              ? `Pairing active${network.permit_join_router ? ` via ${network.permit_join_router}` : ''} — click to close`
              : 'Open Zigbee pairing (Permit Join for 120s)'
          }
        >
          <PlusCircle className="w-3.5 h-3.5" />
          <span className="hidden md:inline">
            {permitRemaining > 0 ? `Pairing ${permitRemaining}s` : 'Pair Device'}
          </span>
        </button>

        <button
          onClick={onScan}
          disabled={scanning}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200 border border-cyan-500/35 text-xs font-medium transition disabled:opacity-50"
          title="Trigger active Zigbee topology scan"
        >
          <Radar className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
          <span className="hidden md:inline">{scanning ? 'Scanning…' : 'Scan Mesh'}</span>
        </button>

        <button
          onClick={onRefresh}
          className="p-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700/80 text-slate-300 border border-slate-700/80 transition"
          title="Refresh topology snapshot"
        >
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
      </div>
    </header>
  );
};
