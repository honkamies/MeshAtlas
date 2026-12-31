import type {
  DeviceUsage,
  FloorplanRecord,
  IncidentRecord,
  LqiSample,
  OutageSimulationResult,
  RuntimeThresholds,
  TopologySnapshot,
  TrafficPacket,
  VersionStatus,
} from './types';

function apiBase(): string {
  // Works both at root "/" and behind HA Ingress subpaths
  const path = window.location.pathname;
  const trimmed = path.endsWith('/') ? path.slice(0, -1) : path;
  return trimmed;
}

export function resolveUrl(relPath: string): string {
  const clean = relPath.startsWith('/') ? relPath : `/${relPath}`;
  return `${apiBase()}${clean}`;
}

export function wsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${apiBase()}/ws`;
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(resolveUrl(path), init);
  if (!res.ok) {
    const txt = await res.text().catch(() => res.statusText);
    throw new Error(txt || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  getTopology: () => req<TopologySnapshot>('/api/topology'),
  getTraffic: (limit = 120) => req<TrafficPacket[]>(`/api/traffic?limit=${limit}`),
  getIncidents: (activeOnly = false) =>
    req<IncidentRecord[]>(`/api/incidents?active_only=${activeOnly ? 'true' : 'false'}`),
  getDeviceHistory: (ieee: string, hours = 24) =>
    req<{ ieee: string; samples: LqiSample[] }>(
      `/api/devices/${encodeURIComponent(ieee)}/history?hours=${hours}`
    ),
  getDeviceUsage: (ieee: string) =>
    req<DeviceUsage>(`/api/devices/${encodeURIComponent(ieee)}/usage`),
  traceDevice: (ieee: string, direction: 'uplink' | 'downlink' | 'event' = 'uplink') =>
    req<{ ok: boolean; route_path: string[]; hop_count: number; route_source: string }>(
      `/api/devices/${encodeURIComponent(ieee)}/trace?direction=${direction}`,
      { method: 'POST' }
    ),
  controlDevice: (
    ieee: string,
    entity_id: string,
    service: string,
    service_data: Record<string, unknown> = {}
  ) =>
    req<{ ok: boolean; message: string }>(`/api/devices/${encodeURIComponent(ieee)}/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entity_id, service, service_data }),
    }),
  permitJoin: (duration = 120, via_router_ieee?: string | null) =>
    req<{
      ok: boolean;
      message: string;
      permit_join_until?: string | null;
      permit_join_router?: string | null;
    }>('/api/permit-join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ duration, via_router_ieee: via_router_ieee || null }),
    }),
  reconfigureDevice: (ieee: string) =>
    req<{ ok: boolean; message: string }>(
      `/api/devices/${encodeURIComponent(ieee)}/reconfigure`,
      { method: 'POST' }
    ),
  removeDevice: (
    ieee: string,
    opts: {
      force?: boolean;
      start_permit_join?: boolean;
      permit_duration?: number;
      via_router_ieee?: string | null;
    } = {}
  ) =>
    req<{ ok: boolean; message: string; permit_join_until?: string | null }>(
      `/api/devices/${encodeURIComponent(ieee)}/remove`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          force: opts.force ?? true,
          start_permit_join: opts.start_permit_join ?? false,
          permit_duration: opts.permit_duration ?? 120,
          via_router_ieee: opts.via_router_ieee ?? null,
        }),
      }
    ),
  forgetMissingDevice: (ieee: string) =>
    req<{ ok: boolean }>(`/api/devices/${encodeURIComponent(ieee)}/forget`, {
      method: 'DELETE',
    }),
  simulateOutage: (offline_ieees: string[]) =>
    req<OutageSimulationResult>('/api/simulate-outage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ offline_ieees }),
    }),
  triggerScan: () => req<{ ok: boolean; message: string }>('/api/scan', { method: 'POST' }),
  refreshNow: () => req<{ ok: boolean }>('/api/refresh', { method: 'POST' }),
  getVersionStatus: (force = false) =>
    req<VersionStatus>(`/api/version?force=${force ? 'true' : 'false'}`),
  getSettings: () => req<RuntimeThresholds>('/api/settings'),
  updateSettings: (t: RuntimeThresholds) =>
    req<RuntimeThresholds>('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(t),
    }),
  listFloorplans: () => req<FloorplanRecord[]>('/api/floorplans'),
  uploadFloorplan: async (
    name: string,
    file: File,
    floorOrder?: number
  ): Promise<FloorplanRecord> => {
    const fd = new FormData();
    fd.append('name', name);
    fd.append('file', file);
    if (floorOrder !== undefined) {
      fd.append('floor_order', String(floorOrder));
    }
    return req<FloorplanRecord>('/api/floorplans', { method: 'POST', body: fd });
  },
  replaceFloorplanImage: async (
    floorplanId: string,
    file: File,
    name?: string
  ): Promise<FloorplanRecord> => {
    const fd = new FormData();
    fd.append('file', file);
    if (name !== undefined) {
      fd.append('name', name);
    }
    return req<FloorplanRecord>(`/api/floorplans/${encodeURIComponent(floorplanId)}/image`, {
      method: 'PUT',
      body: fd,
    });
  },
  renameFloorplan: (id: string, name: string) =>
    req<{ ok: boolean }>(`/api/floorplans/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }),
  reorderFloorplans: (orderedIds: string[]) =>
    req<{ ok: boolean; floorplans: FloorplanRecord[] }>('/api/floorplans/reorder', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ordered_ids: orderedIds }),
    }),
  deleteFloorplan: (id: string) =>
    req<{ ok: boolean }>(`/api/floorplans/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  upsertPlacement: (
    floorplanId: string,
    ieee: string,
    x: number,
    y: number,
    exclusive = true
  ) =>
    req<{ ok: boolean }>(`/api/floorplans/${encodeURIComponent(floorplanId)}/placements`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ieee, x, y, exclusive }),
    }),
  deletePlacement: (floorplanId: string, ieee: string) =>
    req<{ ok: boolean }>(
      `/api/floorplans/${encodeURIComponent(floorplanId)}/placements/${encodeURIComponent(ieee)}`,
      { method: 'DELETE' }
    ),
};

export function lqiColor(lqi?: number | null): string {
  if (lqi === null || lqi === undefined || lqi <= 0) return '#64748b';
  if (lqi >= 180) return '#10b981'; // emerald
  if (lqi >= 110) return '#22d3ee'; // cyan
  if (lqi >= 70) return '#f59e0b'; // amber
  return '#f43f5e'; // rose
}

export function protocolStyle(protocol?: string) {
  if (protocol === 'thread') {
    return {
      label: 'Thread',
      short: 'THREAD',
      color: '#2dd4bf',
      fill: '#08332f',
      badge: 'bg-teal-500/20 text-teal-200 border-teal-400/40',
    };
  }
  if (protocol === 'matter_wifi') {
    return {
      label: 'Matter Wi-Fi',
      short: 'MATTER',
      color: '#e879f9',
      fill: '#330c3a',
      badge: 'bg-fuchsia-500/20 text-fuchsia-200 border-fuchsia-400/40',
    };
  }
  return {
    label: 'Zigbee',
    short: 'ZIGBEE',
    color: '#22d3ee',
    fill: '#0e3a52',
    badge: 'bg-cyan-500/15 text-cyan-200 border-cyan-500/35',
  };
}

export function formatAge(seconds?: number | null): string {
  if (seconds === null || seconds === undefined) return 'Unknown';
  if (seconds < 60) return `${Math.round(seconds)}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${(seconds / 3600).toFixed(1)}h ago`;
  return `${(seconds / 86400).toFixed(1)}d ago`;
}

export function formatDuration(seconds?: number | null): string {
  if (seconds === null || seconds === undefined) return '—';
  if (seconds < 60) return `${Math.round(seconds)}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
  return `${(seconds / 86400).toFixed(1)} days`;
}
