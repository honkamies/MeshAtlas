export interface NeighborInfo {
  ieee: string;
  nwk: string;
  lqi: number;
  relationship: string;
  device_type: string;
  depth?: number | null;
  rx_on_when_idle?: string | null;
}

export interface RouteEntry {
  dest_nwk: string;
  next_hop: string;
  route_status: string;
  many_to_one: boolean;
}

export interface DeviceEntity {
  entity_id: string;
  name?: string | null;
  domain: string;
  state?: string | null;
  unit?: string | null;
  device_class?: string | null;
  attributes?: Record<string, any>;
}

export type ProtocolKind = 'zigbee' | 'thread' | 'matter_wifi';
export type ProtocolFilter = 'all' | ProtocolKind;

export interface ZigbeeDevice {
  ieee: string;
  nwk: string;
  name: string;
  protocol: ProtocolKind | string;
  manufacturer: string;
  model: string;
  device_type: 'Coordinator' | 'Router' | 'EndDevice' | 'BorderRouter' | 'MatterHub' | string;
  power_source: string;
  available: boolean;
  is_missing: boolean;
  last_seen?: string | null;
  last_seen_age_seconds?: number | null;
  lqi?: number | null;
  rssi?: number | null;
  battery?: number | null;
  area_id?: string | null;
  area_name?: string | null;
  device_reg_id?: string | null;
  quirk_applied: boolean;
  quirk_class?: string | null;
  ip_addresses?: string[];
  mac_address?: string | null;
  network_name?: string | null;
  matter_node_id?: number | null;
  fabrics?: string[];
  neighbors: NeighborInfo[];
  routes: RouteEntry[];
  entities: DeviceEntity[];
  hop_count?: number | null;
  route_path: string[];
  route_source: string;
  route_min_lqi?: number | null;
  is_spof: boolean;
  dependent_count: number;
  uptime_pct: number;
  outage_count_7d: number;
  message_count_1h: number;
  diagnostic_hints: string[];
}

export interface MeshLink {
  id: string;
  source: string;
  target: string;
  protocol?: ProtocolKind | string;
  lqi: number;
  reverse_lqi?: number | null;
  relationship: string;
  is_active_route: boolean;
  is_weak: boolean;
  is_broken: boolean;
}

export interface NetworkInfo {
  source: string;
  connected: boolean;
  coordinator_name: string;
  coordinator_ieee: string;
  radio_type: string;
  channel?: number | null;
  pan_id?: string | null;
  extended_pan_id?: string | null;
  thread_channel?: number | null;
  thread_network_name?: string | null;
  thread_border_router_name?: string | null;
  thread_border_router_id?: string | null;
  matter_hub_id?: string | null;
  protocols_active?: string[];
  ha_url?: string | null;
  permit_join_until?: string | null;
  permit_join_router?: string | null;
  last_updated?: string | null;
}

export interface HealthSummary {
  health_score: number;
  total_devices: number;
  online_devices: number;
  offline_devices: number;
  missing_devices: number;
  coordinators: number;
  routers: number;
  end_devices: number;
  zigbee_devices?: number;
  thread_devices?: number;
  matter_wifi_devices?: number;
  channel_conflict?: boolean;
  total_links: number;
  weak_links: number;
  spof_routers: number;
  low_battery_devices: number;
  avg_lqi: number;
  active_incidents: number;
  messages_per_minute: number;
  offline_device_names: string[];
  low_battery_names: string[];
  spof_router_names: string[];
}

export interface TopologySnapshot {
  network: NetworkInfo;
  health: HealthSummary;
  devices: ZigbeeDevice[];
  links: MeshLink[];
}

export interface TrafficPacket {
  id: string;
  timestamp: string;
  protocol?: ProtocolKind | string;
  source_ieee: string;
  source_name: string;
  target_ieee: string;
  target_name: string;
  direction: 'uplink' | 'downlink' | 'event' | 'failure' | string;
  event_type: string;
  summary: string;
  entity_id?: string | null;
  path: string[];
  path_names: string[];
  hop_count: number;
  min_lqi?: number | null;
  route_source: string;
}

export interface IncidentRecord {
  id: number;
  ieee: string;
  device_name: string;
  device_type: string;
  kind: string;
  severity: 'critical' | 'warning' | 'info' | string;
  started_at: string;
  resolved_at?: string | null;
  duration_seconds?: number | null;
  details: string;
}

export interface FloorplanRecord {
  id: string;
  name: string;
  filename: string;
  image_url: string;
  width: number;
  height: number;
  floor_order: number;
  created_at: string;
  placements: Record<string, { x: number; y: number }>;
}

export interface RuntimeThresholds {
  stale_hours: number;
  weak_lqi_threshold: number;
  low_battery_threshold: number;
  poll_interval_seconds: number;
}

export interface OutageSimulationResult {
  simulated_offline: string[];
  orphaned_devices: Array<{
    ieee: string;
    name: string;
    device_type: string;
    old_path: string[];
  }>;
  rerouted_devices: Array<{
    ieee: string;
    name: string;
    device_type: string;
    old_hops: number;
    new_hops: number;
    new_path: string[];
    new_path_ieees: string[];
  }>;
  unaffected_count: number;
}

export interface LqiSample {
  timestamp: string;
  lqi?: number | null;
  rssi?: number | null;
  available: boolean;
}

export interface DeviceUsage {
  ieee: string;
  ha_url?: string | null;
  automations: Array<{
    entity_id: string;
    name: string;
    state: string;
    last_triggered?: string | null;
    edit_url: string;
  }>;
  scripts: Array<{
    entity_id: string;
    name: string;
    state: string;
    edit_url: string;
  }>;
  scenes: Array<{
    entity_id: string;
    name: string;
    edit_url: string;
  }>;
  dashboards: Array<{
    dashboard_title: string;
    dashboard_url_path: string;
    view_title: string;
    view_path: string;
    url: string;
    matched_entities: string[];
  }>;
}

export type ActiveTab = 'topology' | 'floorplan' | 'health' | 'traffic' | 'settings';

export interface FloorplanEmbedConfig {
  enabled: boolean;
  floorId?: string | null;
  viewMode?: 'single' | 'grid' | 'stack3d';
  heatmap?: boolean;
  links?: boolean;
  crossFloor?: boolean;
  labels?: boolean;
  flow?: boolean;
  dim?: number;
  pins?: number;
  protocol?: ProtocolFilter;
  controls?: boolean;
  interactive?: boolean;
}

export interface VersionStatus {
  enabled: boolean;
  repo: string;
  current_version: string;
  latest_version: string;
  update_available: boolean;
  release_name?: string | null;
  release_url?: string | null;
  release_summary?: string | null;
  published_at?: string | null;
  checked_at?: string | null;
  error?: string | null;
}
