import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, wsUrl } from './api';
import { DeviceInspector } from './components/DeviceInspector';
import { FloorplanStudio } from './components/FloorplanStudio';
import { HealthFailuresView } from './components/HealthFailuresView';
import { LiveTrafficView } from './components/LiveTrafficView';
import { SettingsView } from './components/SettingsView';
import { TopNav } from './components/TopNav';
import { TopologyCanvas } from './components/TopologyCanvas';
import type {
  ActiveTab,
  FloorplanEmbedConfig,
  FloorplanRecord,
  IncidentRecord,
  OutageSimulationResult,
  ProtocolFilter,
  TopologySnapshot,
  TrafficPacket,
  VersionStatus,
} from './types';

function parseEmbedConfig(): {
  embed: FloorplanEmbedConfig;
  initialTab: ActiveTab;
  initialDevice: string | null;
} {
  const params = new URLSearchParams(window.location.search);
  const embedMode = params.get('embed');
  const isFloorplanEmbed = embedMode === 'floorplan';
  const boolParam = (key: string, def: boolean) => {
    const v = params.get(key);
    if (v === null) return def;
    return v !== '0' && v.toLowerCase() !== 'false';
  };
  const numParam = (key: string, def: number, min: number, max: number) => {
    const raw = params.get(key);
    if (raw === null) return def;
    const n = Number(raw);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
  };
  const viewRaw = params.get('view');
  const viewMode =
    viewRaw === 'grid' || viewRaw === 'stack3d' || viewRaw === 'single' ? viewRaw : undefined;
  const protoRaw = params.get('protocol');
  const protocol: ProtocolFilter =
    protoRaw === 'zigbee' || protoRaw === 'thread' || protoRaw === 'matter_wifi'
      ? protoRaw
      : 'all';

  const tabRaw = params.get('tab');
  const initialTab: ActiveTab = isFloorplanEmbed
    ? 'floorplan'
    : tabRaw === 'floorplan' || tabRaw === 'health' || tabRaw === 'traffic' || tabRaw === 'settings'
      ? tabRaw
      : 'topology';

  return {
    embed: {
      enabled: isFloorplanEmbed,
      floorId: params.get('floor'),
      viewMode,
      heatmap: boolParam('heatmap', true),
      links: boolParam('links', true),
      crossFloor: boolParam('cross', true),
      labels: boolParam('labels', true),
      flow: boolParam('flow', true),
      dim: numParam('dim', 74, 20, 110),
      pins: numParam('pins', 1.0, 0.7, 1.5),
      protocol,
      controls: boolParam('controls', true),
      interactive: boolParam('interactive', true),
    },
    initialTab,
    initialDevice: params.get('device'),
  };
}

const EMPTY_SNAPSHOT: TopologySnapshot = {
  network: {
    source: 'zha',
    connected: false,
    coordinator_name: '',
    coordinator_ieee: '',
    radio_type: '',
  },
  health: {
    health_score: 100,
    total_devices: 0,
    online_devices: 0,
    offline_devices: 0,
    missing_devices: 0,
    coordinators: 0,
    routers: 0,
    end_devices: 0,
    zigbee_devices: 0,
    thread_devices: 0,
    matter_wifi_devices: 0,
    channel_conflict: false,
    total_links: 0,
    weak_links: 0,
    spof_routers: 0,
    low_battery_devices: 0,
    avg_lqi: 0,
    active_incidents: 0,
    messages_per_minute: 0,
    offline_device_names: [],
    low_battery_names: [],
    spof_router_names: [],
  },
  devices: [],
  links: [],
};

export function App() {
  const urlInit = useMemo(() => parseEmbedConfig(), []);
  const embedConfig = urlInit.embed;
  const [activeTab, setActiveTab] = useState<ActiveTab>(urlInit.initialTab);
  const [snapshot, setSnapshot] = useState<TopologySnapshot>(EMPTY_SNAPSHOT);
  const [packets, setPackets] = useState<TrafficPacket[]>([]);
  const [latestPacket, setLatestPacket] = useState<TrafficPacket | null>(null);
  const [incidents, setIncidents] = useState<IncidentRecord[]>([]);
  const [floorplans, setFloorplans] = useState<FloorplanRecord[]>([]);
  const [selectedIeee, setSelectedIeee] = useState<string | null>(urlInit.initialDevice);
  const [wsConnected, setWsConnected] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [versionStatus, setVersionStatus] = useState<VersionStatus | null>(null);

  // What-If Router Outage Simulation state
  const [simulatedOffline, setSimulatedOffline] = useState<string[]>([]);
  const [simulationResult, setSimulationResult] = useState<OutageSimulationResult | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3800);
  }, []);

  const loadAuxData = useCallback(async () => {
    try {
      const [fps, incs] = await Promise.all([api.listFloorplans(), api.getIncidents(false)]);
      setFloorplans(fps);
      setIncidents(incs);
    } catch {
      /* ignore transient */
    }
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [topo, trf] = await Promise.all([api.getTopology(), api.getTraffic(120)]);
      setSnapshot(topo);
      setPackets(trf);
      await loadAuxData();
    } catch {
      /* ignore transient */
    }
  }, [loadAuxData]);

  useEffect(() => {
    loadAll();
    if (!embedConfig.enabled) {
      api.getVersionStatus(false).then(setVersionStatus).catch(() => {});
    }
  }, [loadAll, embedConfig.enabled]);

  // Live WebSocket Connection with auto-reconnect
  const wsRef = useRef<WebSocket | null>(null);
  useEffect(() => {
    let closed = false;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;

    const connect = () => {
      if (closed) return;
      const ws = new WebSocket(wsUrl());
      wsRef.current = ws;

      ws.onopen = () => {
        setWsConnected(true);
        pingTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send('ping');
        }, 25000);
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'init' && msg.data) {
            if (msg.data.topology) setSnapshot(msg.data.topology);
            if (Array.isArray(msg.data.recent_packets)) setPackets(msg.data.recent_packets);
          } else if (msg.type === 'topology' && msg.data) {
            setSnapshot(msg.data);
            api.getIncidents(false).then(setIncidents).catch(() => {});
          } else if (msg.type === 'packet' && msg.data) {
            const pkt = msg.data as TrafficPacket;
            setLatestPacket(pkt);
            setPackets((prev) => [pkt, ...prev].slice(0, 250));
          } else if (msg.type === 'entity_updated' && msg.data) {
            const { ieee, entity_id, state: newState, attributes } = msg.data;
            setSnapshot((prev) => ({
              ...prev,
              devices: prev.devices.map((d) =>
                d.ieee !== ieee
                  ? d
                  : {
                      ...d,
                      entities: d.entities.map((e) =>
                        e.entity_id !== entity_id
                          ? e
                          : { ...e, state: newState, attributes: { ...(e.attributes || {}), ...(attributes || {}) } }
                      ),
                    }
              ),
            }));
          } else if (msg.type === 'permit_join' && msg.data) {
            setSnapshot((prev) => ({
              ...prev,
              network: {
                ...prev.network,
                permit_join_until: msg.data.permit_join_until,
                permit_join_router: msg.data.permit_join_router,
              },
            }));
          } else if (msg.type === 'floorplans_updated' || msg.type === 'placement_updated') {
            api.listFloorplans().then(setFloorplans).catch(() => {});
          }
        } catch {
          /* ignore */
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (pingTimer) clearInterval(pingTimer);
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 2500);
        }
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pingTimer) clearInterval(pingTimer);
      wsRef.current?.close();
    };
  }, []);

  const handleScan = async () => {
    setScanning(true);
    try {
      const res = await api.triggerScan();
      showToast(res.message || 'Topology scan triggered');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Scan failed');
    } finally {
      setTimeout(() => setScanning(false), 3000);
    }
  };

  const handleTogglePermitJoin = async () => {
    const active =
      snapshot.network.permit_join_until &&
      new Date(snapshot.network.permit_join_until).getTime() > Date.now();
    try {
      const res = await api.permitJoin(active ? 0 : 120);
      showToast(res.message);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Permit join failed');
    }
  };

  const handleRefresh = async () => {
    await api.refreshNow().catch(() => {});
    await loadAll();
    showToast('Topology refreshed');
  };

  const handleToggleSimulateOutage = async (ieee: string) => {
    const next = simulatedOffline.includes(ieee)
      ? simulatedOffline.filter((x) => x !== ieee)
      : [...simulatedOffline, ieee];
    setSimulatedOffline(next);
    if (next.length === 0) {
      setSimulationResult(null);
      return;
    }
    try {
      const res = await api.simulateOutage(next);
      setSimulationResult(res);
      setActiveTab('topology');
    } catch {
      /* ignore */
    }
  };

  const selectedDevice = useMemo(
    () => snapshot.devices.find((d) => d.ieee === selectedIeee) || null,
    [snapshot.devices, selectedIeee]
  );

  const handleInspectFromList = (ieee: string) => {
    setSelectedIeee(ieee);
    if (activeTab === 'health' || activeTab === 'traffic') {
      setActiveTab('topology');
    }
  };

  return (
    <div className="h-screen w-screen flex flex-col bg-[#060a14] text-slate-100 overflow-hidden">
      {!embedConfig.enabled && (
        <TopNav
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          network={snapshot.network}
          health={snapshot.health}
          wsConnected={wsConnected}
          scanning={scanning}
          onScan={handleScan}
          onRefresh={handleRefresh}
          onTogglePermitJoin={handleTogglePermitJoin}
          versionStatus={versionStatus}
        />
      )}

      <main className="flex-1 flex min-h-0 overflow-hidden relative">
        {!embedConfig.enabled && activeTab === 'topology' && (
          <TopologyCanvas
            devices={snapshot.devices}
            links={snapshot.links}
            selectedIeee={selectedIeee}
            onSelectDevice={setSelectedIeee}
            latestPacket={latestPacket}
            simulatedOffline={simulatedOffline}
            simulationResult={simulationResult}
            onClearSimulation={() => {
              setSimulatedOffline([]);
              setSimulationResult(null);
            }}
          />
        )}

        {(embedConfig.enabled || activeTab === 'floorplan') && (
          <FloorplanStudio
            devices={snapshot.devices}
            links={snapshot.links}
            floorplans={floorplans}
            onFloorplansChanged={() => api.listFloorplans().then(setFloorplans).catch(() => {})}
            selectedIeee={selectedIeee}
            onSelectDevice={setSelectedIeee}
            latestPacket={latestPacket}
            embedConfig={embedConfig}
            onNotify={showToast}
          />
        )}

        {!embedConfig.enabled && activeTab === 'health' && (
          <HealthFailuresView
            network={snapshot.network}
            health={snapshot.health}
            devices={snapshot.devices}
            links={snapshot.links}
            incidents={incidents}
            onInspectDevice={handleInspectFromList}
            onRefresh={loadAll}
            onNotify={showToast}
          />
        )}

        {!embedConfig.enabled && activeTab === 'traffic' && (
          <LiveTrafficView packets={packets} onInspectDevice={handleInspectFromList} />
        )}

        {!embedConfig.enabled && activeTab === 'settings' && (
          <SettingsView
            network={snapshot.network}
            onScan={handleScan}
            scanning={scanning}
            versionStatus={versionStatus}
            onVersionChecked={setVersionStatus}
          />
        )}

        {!embedConfig.enabled &&
          selectedDevice &&
          (activeTab === 'topology' || activeTab === 'floorplan') && (
            <DeviceInspector
              device={selectedDevice}
              network={snapshot.network}
              allDevices={snapshot.devices}
              onClose={() => setSelectedIeee(null)}
              onSelectDevice={setSelectedIeee}
              onSimulateOutage={handleToggleSimulateOutage}
              isSimulatedOffline={simulatedOffline.includes(selectedDevice.ieee)}
              onRefresh={loadAll}
              onNotify={showToast}
            />
          )}

        {toast && (
          <div className="fixed bottom-4 left-1/2 -translate-x-1/2 glass-panel border-cyan-400/50 bg-slate-900/95 px-4 py-2 rounded-full text-xs text-cyan-100 shadow-2xl z-50">
            {toast}
          </div>
        )}
      </main>
    </div>
  );
}

export default App;
