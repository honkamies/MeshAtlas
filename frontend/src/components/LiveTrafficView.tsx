import React, { useMemo, useState } from 'react';
import { Activity, ArrowRight, Pause, Play, Search } from 'lucide-react';
import { lqiColor, protocolStyle } from '../api';
import type { ProtocolFilter, TrafficPacket } from '../types';

interface LiveTrafficViewProps {
  packets: TrafficPacket[];
  onInspectDevice: (ieee: string) => void;
}

export const LiveTrafficView: React.FC<LiveTrafficViewProps> = ({ packets, onInspectDevice }) => {
  const [paused, setPaused] = useState(false);
  const [frozenPackets, setFrozenPackets] = useState<TrafficPacket[]>([]);
  const [search, setSearch] = useState('');
  const [dirFilter, setDirFilter] = useState<string>('all');
  const [protoFilter, setProtoFilter] = useState<ProtocolFilter>('all');

  const sourceList = paused ? frozenPackets : packets;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sourceList.filter((p) => {
      if (dirFilter !== 'all' && p.direction !== dirFilter) return false;
      if (protoFilter !== 'all' && (p.protocol || 'zigbee') !== protoFilter) return false;
      if (!q) return true;
      return `${p.source_name} ${p.target_name} ${p.summary} ${p.path_names.join(' ')}`
        .toLowerCase()
        .includes(q);
    });
  }, [sourceList, search, dirFilter, protoFilter]);

  const togglePause = () => {
    if (!paused) {
      setFrozenPackets([...packets]);
      setPaused(true);
    } else {
      setPaused(false);
    }
  };

  const dirBadge: Record<string, string> = {
    uplink: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40',
    downlink: 'bg-violet-500/20 text-violet-300 border-violet-500/40',
    event: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
    failure: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  };

  return (
    <div className="flex-1 h-full flex flex-col p-6 gap-4 atlas-grid-bg overflow-hidden">
      {/* Toolbar */}
      <div className="glass-panel rounded-2xl p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-100">
            <Activity className="w-4 h-4 text-cyan-400" />
            Live Mesh Message Flow
          </div>
          <span className="text-xs font-mono text-slate-400">{filtered.length} messages</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 bg-slate-900 p-1 rounded-lg border border-slate-800 text-[11px]">
            {(['all', 'zigbee', 'thread', 'matter_wifi'] as ProtocolFilter[]).map((pf) => (
              <button
                key={pf}
                onClick={() => setProtoFilter(pf)}
                className={`px-2 py-0.5 rounded ${
                  protoFilter === pf ? 'bg-cyan-500/25 text-cyan-200' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {pf === 'all' ? 'All' : pf === 'zigbee' ? 'Zigbee' : pf === 'thread' ? 'Thread' : 'Matter'}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 w-56">
            <Search className="w-3.5 h-3.5 text-slate-500" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter device, router, event…"
              className="bg-transparent text-xs text-slate-100 placeholder-slate-500 outline-none w-full"
            />
          </div>

          <div className="flex items-center gap-1 bg-slate-900 p-1 rounded-lg border border-slate-800 text-[11px]">
            {['all', 'uplink', 'downlink', 'event', 'failure'].map((d) => (
              <button
                key={d}
                onClick={() => setDirFilter(d)}
                className={`px-2 py-0.5 rounded capitalize ${
                  dirFilter === d ? 'bg-cyan-500/25 text-cyan-200' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {d}
              </button>
            ))}
          </div>

          <button
            onClick={togglePause}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition ${
              paused
                ? 'bg-amber-500/20 text-amber-200 border-amber-500/40'
                : 'bg-slate-800 text-slate-200 border-slate-700 hover:bg-slate-700'
            }`}
          >
            {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
            {paused ? 'Resume' : 'Pause'}
          </button>
        </div>
      </div>

      {/* Packet Feed */}
      <div className="flex-1 glass-panel rounded-2xl overflow-y-auto divide-y divide-slate-800/70">
        {filtered.length === 0 ? (
          <div className="p-12 text-center text-sm text-slate-400">
            Waiting for live Zigbee traffic… toggle a light, press a Zigbee button, or use <b>Trace Uplink</b> on any device!
          </div>
        ) : (
          filtered.map((p) => (
            <div key={p.id} className="px-4 py-3 hover:bg-slate-800/40 transition flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] text-slate-500">
                    {new Date(p.timestamp).toLocaleTimeString()}
                  </span>
                  <span
                    className={`px-1.5 py-0.5 rounded border text-[9px] font-mono uppercase ${
                      protocolStyle(p.protocol).badge
                    }`}
                  >
                    {protocolStyle(p.protocol).short}
                  </span>
                  <span
                    className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold uppercase ${
                      dirBadge[p.direction] || dirBadge.uplink
                    }`}
                  >
                    {p.direction}
                  </span>
                  <span className="font-medium text-slate-100">{p.summary || p.event_type}</span>
                </div>
                <div className="flex items-center gap-2 font-mono text-[11px] text-slate-400">
                  <span>{p.hop_count} hop{p.hop_count === 1 ? '' : 's'}</span>
                  {p.min_lqi !== null && p.min_lqi !== undefined && (
                    <span style={{ color: lqiColor(p.min_lqi) }}>min LQI {p.min_lqi}</span>
                  )}
                  <span className="text-[10px] text-slate-500">{p.route_source.replace('_', ' ')}</span>
                </div>
              </div>

              {/* Visual Hop Chain */}
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                {p.path.map((ieee, idx) => (
                  <React.Fragment key={`${p.id}-${idx}`}>
                    <button
                      onClick={() => onInspectDevice(ieee)}
                      className={`px-2 py-0.5 rounded-md border transition ${
                        idx === 0
                          ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-200 hover:bg-cyan-500/25'
                          : idx === p.path.length - 1
                            ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200 hover:bg-emerald-500/25'
                            : 'bg-slate-800/80 border-slate-700 text-slate-200 hover:border-cyan-400/50'
                      }`}
                    >
                      {p.path_names[idx] || ieee}
                    </button>
                    {idx < p.path.length - 1 && <ArrowRight className="w-3 h-3 text-slate-500" />}
                  </React.Fragment>
                ))}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
