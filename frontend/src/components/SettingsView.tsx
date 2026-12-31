import React, { useEffect, useState } from 'react';
import {
  ArrowUpCircle,
  Check,
  Download,
  ExternalLink,
  Home,
  Radar,
  RefreshCw,
  Save,
  Server,
  Sliders,
} from 'lucide-react';
import { api, resolveUrl } from '../api';
import type { NetworkInfo, RuntimeThresholds, VersionStatus } from '../types';

interface SettingsViewProps {
  network: NetworkInfo;
  onScan: () => void;
  scanning: boolean;
  versionStatus?: VersionStatus | null;
  onVersionChecked?: (v: VersionStatus) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  network,
  onScan,
  scanning,
  versionStatus,
  onVersionChecked,
}) => {
  const [thresholds, setThresholds] = useState<RuntimeThresholds>({
    stale_hours: 24,
    weak_lqi_threshold: 80,
    low_battery_threshold: 20,
    poll_interval_seconds: 30,
  });
  const [saved, setSaved] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [localVersion, setLocalVersion] = useState<VersionStatus | null>(versionStatus ?? null);

  useEffect(() => {
    if (versionStatus) setLocalVersion(versionStatus);
  }, [versionStatus]);

  useEffect(() => {
    api.getSettings().then(setThresholds).catch(() => {});
    if (!localVersion) {
      api
        .getVersionStatus(false)
        .then((v) => {
          setLocalVersion(v);
          onVersionChecked?.(v);
        })
        .catch(() => {});
    }
  }, []);

  const handleCheckUpdates = async () => {
    setCheckingUpdate(true);
    try {
      const v = await api.getVersionStatus(true);
      setLocalVersion(v);
      onVersionChecked?.(v);
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleSave = async () => {
    const updated = await api.updateSettings(thresholds);
    setThresholds(updated);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  return (
    <div className="flex-1 h-full overflow-y-auto p-6 atlas-grid-bg">
      <div className="max-w-4xl mx-auto space-y-6">
        {/* Zigbee Network Coordinator Card */}
        <section className="glass-panel rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-bold text-slate-100">
              <Server className="w-4 h-4 text-cyan-400" />
              Connected Mesh Networks (Zigbee · Thread · Matter)
            </div>
            <button
              onClick={onScan}
              disabled={scanning}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 border border-cyan-500/40 text-xs font-medium"
            >
              <Radar className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
              Trigger Active Topology Scan
            </button>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-3 gap-3 text-xs">
            {[
              ['Backend Adapter', network.source.toUpperCase()],
              ['Coordinator', network.coordinator_name || '—'],
              ['Radio Stack', network.radio_type || '—'],
              ['Zigbee Channel', network.channel ? `Channel ${network.channel}` : '—'],
              ['Thread Network', network.thread_network_name ? `${network.thread_network_name} (CH ${network.thread_channel ?? '?'})` : 'Not detected'],
              ['PAN ID', network.pan_id || '—'],
              ['Extended PAN ID', network.extended_pan_id || '—'],
            ].map(([k, v]) => (
              <div key={k} className="rounded-xl bg-slate-900/80 border border-slate-800 p-3">
                <div className="text-[10px] uppercase text-slate-500">{k}</div>
                <div className="mt-1 font-mono text-slate-200 truncate">{v}</div>
              </div>
            ))}
          </div>
        </section>

        {/* Alerting & Diagnostic Thresholds */}
        <section className="glass-panel rounded-2xl p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-100">
            <Sliders className="w-4 h-4 text-violet-400" />
            Diagnostic & Failure Thresholds
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
            <label className="space-y-1">
              <span className="text-slate-300">Weak LQI Warning Threshold (0–255)</span>
              <input
                type="number"
                min={10}
                max={200}
                value={thresholds.weak_lqi_threshold}
                onChange={(e) =>
                  setThresholds((t) => ({ ...t, weak_lqi_threshold: Number(e.target.value) }))
                }
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-100 font-mono"
              />
            </label>

            <label className="space-y-1">
              <span className="text-slate-300">Low Battery Alert (%)</span>
              <input
                type="number"
                min={5}
                max={50}
                value={thresholds.low_battery_threshold}
                onChange={(e) =>
                  setThresholds((t) => ({ ...t, low_battery_threshold: Number(e.target.value) }))
                }
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-100 font-mono"
              />
            </label>

            <label className="space-y-1">
              <span className="text-slate-300">Stale Device Threshold (hours)</span>
              <input
                type="number"
                min={1}
                max={720}
                value={thresholds.stale_hours}
                onChange={(e) =>
                  setThresholds((t) => ({ ...t, stale_hours: Number(e.target.value) }))
                }
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-100 font-mono"
              />
            </label>

            <label className="space-y-1">
              <span className="text-slate-300">Topology Poll Interval (seconds)</span>
              <input
                type="number"
                min={10}
                max={300}
                value={thresholds.poll_interval_seconds}
                onChange={(e) =>
                  setThresholds((t) => ({ ...t, poll_interval_seconds: Number(e.target.value) }))
                }
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-100 font-mono"
              />
            </label>
          </div>

          <div className="flex items-center justify-between pt-2">
            <a
              href={resolveUrl('/api/floorplans/export')}
              download="zigbee-atlas-floorplans.json"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium border border-slate-700"
            >
              <Download className="w-3.5 h-3.5" />
              Export Floorplan Placements JSON
            </a>

            <button
              onClick={handleSave}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-sky-500 hover:from-cyan-400 hover:to-sky-400 text-slate-950 font-semibold text-xs transition"
            >
              {saved ? <Check className="w-4 h-4" /> : <Save className="w-4 h-4" />}
              {saved ? 'Saved!' : 'Save Thresholds'}
            </button>
          </div>
        </section>

        {/* Home Assistant Integration Card */}
        <section className="glass-panel rounded-2xl p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-100">
            <Home className="w-4 h-4 text-emerald-400" />
            MeshAtlas Home Assistant Integration (HACS Ready)
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            MeshAtlas ships with a native Home Assistant custom integration (<code className="text-cyan-300">custom_components/zigbee_atlas</code>)
            that adds a sidebar panel directly inside Home Assistant and creates native sensors, buttons, and a native <b>Update</b> entity:
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] font-mono text-slate-300">
            <div className="px-3 py-2 rounded-lg bg-slate-900/90 border border-slate-800">
              sensor.zigbee_atlas_health_score
            </div>
            <div className="px-3 py-2 rounded-lg bg-slate-900/90 border border-slate-800">
              sensor.zigbee_atlas_offline_devices
            </div>
            <div className="px-3 py-2 rounded-lg bg-slate-900/90 border border-slate-800">
              binary_sensor.zigbee_atlas_mesh_problem
            </div>
            <div className="px-3 py-2 rounded-lg bg-slate-900/90 border border-slate-800">
              update.zigbee_atlas_meshatlas_server
            </div>
          </div>
          <div className="text-[11px] text-slate-400">
            Summary API endpoint for HA: <code className="text-cyan-300">{window.location.origin}/api/ha-summary</code>
          </div>
        </section>

        {/* Version & Automatic Update Checker Card */}
        <section className="glass-panel rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-bold text-slate-100">
              <ArrowUpCircle className="w-4 h-4 text-cyan-400" />
              MeshAtlas Version &amp; Updates
            </div>
            <div className="flex items-center gap-2">
              {localVersion?.release_url && (
                <a
                  href={localVersion.release_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-medium transition"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Release Notes
                </a>
              )}
              <button
                onClick={handleCheckUpdates}
                disabled={checkingUpdate}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 border border-cyan-500/40 text-xs font-medium disabled:opacity-50 transition"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} />
                {checkingUpdate ? 'Checking…' : 'Check Now'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-3">
              <div className="text-[10px] uppercase text-slate-500">Installed Version</div>
              <div className="mt-1 font-mono text-slate-100 font-semibold">
                v{localVersion?.current_version || '2.1.0'}
              </div>
            </div>
            <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-3">
              <div className="text-[10px] uppercase text-slate-500">Latest GitHub Release</div>
              <div className="mt-1 font-mono text-cyan-300 font-semibold">
                {localVersion?.latest_version ? `v${localVersion.latest_version}` : '—'}
              </div>
            </div>
            <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-3">
              <div className="text-[10px] uppercase text-slate-500">Status</div>
              <div className="mt-1">
                {localVersion?.enabled === false ? (
                  <span className="text-slate-400">Disabled (CHECK_UPDATES=false)</span>
                ) : localVersion?.update_available ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-200 border border-amber-400/40 font-semibold text-[11px]">
                    Update Available
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/35 font-semibold text-[11px]">
                    <Check className="w-3 h-3" />
                    Up to date
                  </span>
                )}
              </div>
            </div>
          </div>

          {localVersion?.update_available && (
            <div className="rounded-xl bg-amber-500/10 border border-amber-500/35 p-3.5 text-xs space-y-2">
              <div className="font-semibold text-amber-200">
                New release available: {localVersion.release_name || `v${localVersion.latest_version}`}
              </div>
              {localVersion.release_summary && (
                <p className="text-slate-300 whitespace-pre-line leading-relaxed text-[11px]">
                  {localVersion.release_summary}
                </p>
              )}
              <div className="text-[11px] text-slate-400 pt-1">
                Update Docker container:{' '}
                <code className="px-1.5 py-0.5 rounded bg-slate-950 text-cyan-300 border border-slate-800">
                  docker compose pull &amp;&amp; docker compose up -d
                </code>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
