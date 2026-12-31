from __future__ import annotations

from typing import Any, Optional
from pydantic import BaseModel, Field


class NeighborInfo(BaseModel):
    ieee: str
    nwk: str = ""
    lqi: int = 0
    relationship: str = "Unknown"  # Parent, Child, Sibling, NoneOfTheAbove
    device_type: str = "Unknown"
    depth: Optional[int] = None
    rx_on_when_idle: Optional[str] = None


class RouteEntry(BaseModel):
    dest_nwk: str
    next_hop: str
    route_status: str = "Active"
    many_to_one: bool = False


class DeviceEntity(BaseModel):
    entity_id: str
    name: Optional[str] = None
    domain: str = ""
    state: Optional[str] = None
    unit: Optional[str] = None
    device_class: Optional[str] = None
    attributes: dict[str, Any] = Field(default_factory=dict)


class ZigbeeDevice(BaseModel):
    ieee: str
    nwk: str = "0x0000"
    name: str
    protocol: str = "zigbee"        # zigbee, thread, matter_wifi
    manufacturer: str = "Unknown"
    model: str = "Unknown"
    device_type: str = "EndDevice"  # Coordinator, Router, EndDevice, BorderRouter, MatterHub
    power_source: str = "Unknown"   # Mains, Battery, Unknown
    available: bool = True
    is_missing: bool = False        # Previously seen, no longer reported or stale
    last_seen: Optional[str] = None
    last_seen_age_seconds: Optional[float] = None
    lqi: Optional[int] = None
    rssi: Optional[int] = None
    battery: Optional[float] = None
    area_id: Optional[str] = None
    area_name: Optional[str] = None
    device_reg_id: Optional[str] = None
    quirk_applied: bool = False
    quirk_class: Optional[str] = None
    # Matter / Thread extra metadata
    ip_addresses: list[str] = Field(default_factory=list)
    mac_address: Optional[str] = None
    network_name: Optional[str] = None
    matter_node_id: Optional[int] = None
    fabrics: list[str] = Field(default_factory=list)
    neighbors: list[NeighborInfo] = Field(default_factory=list)
    routes: list[RouteEntry] = Field(default_factory=list)
    entities: list[DeviceEntity] = Field(default_factory=list)
    # Computed fields enriched by graph_engine + database
    hop_count: Optional[int] = None
    route_path: list[str] = Field(default_factory=list)        # IEEE list from device -> coordinator
    route_source: str = "unknown"                              # routing_table, parent_tree, lqi_estimated, direct, unreachable
    route_min_lqi: Optional[int] = None
    is_spof: bool = False
    dependent_count: int = 0
    uptime_pct: float = 100.0
    outage_count_7d: int = 0
    message_count_1h: int = 0
    diagnostic_hints: list[str] = Field(default_factory=list)


class MeshLink(BaseModel):
    id: str
    source: str               # IEEE / node id
    target: str               # IEEE / node id
    protocol: str = "zigbee"  # zigbee, thread, matter_wifi
    lqi: int = 0
    reverse_lqi: Optional[int] = None
    relationship: str = "Sibling"  # Parent-Child, Sibling, Route, ThreadMesh, MatterWiFi, Unknown
    is_active_route: bool = False
    is_weak: bool = False
    is_broken: bool = False


class NetworkInfo(BaseModel):
    source: str = "zha"
    connected: bool = False
    coordinator_name: str = ""
    coordinator_ieee: str = ""
    radio_type: str = ""
    channel: Optional[int] = None
    pan_id: Optional[str] = None
    extended_pan_id: Optional[str] = None
    # Thread & Matter metadata
    thread_channel: Optional[int] = None
    thread_network_name: Optional[str] = None
    thread_border_router_name: Optional[str] = None
    thread_border_router_id: Optional[str] = None
    matter_hub_id: Optional[str] = None
    protocols_active: list[str] = Field(default_factory=lambda: ["zigbee"])
    ha_url: Optional[str] = None
    permit_join_until: Optional[str] = None
    permit_join_router: Optional[str] = None
    last_updated: Optional[str] = None


class HealthSummary(BaseModel):
    health_score: int = 100
    total_devices: int = 0
    online_devices: int = 0
    offline_devices: int = 0
    missing_devices: int = 0
    coordinators: int = 0
    routers: int = 0
    end_devices: int = 0
    zigbee_devices: int = 0
    thread_devices: int = 0
    matter_wifi_devices: int = 0
    channel_conflict: bool = False
    total_links: int = 0
    weak_links: int = 0
    spof_routers: int = 0
    low_battery_devices: int = 0
    avg_lqi: float = 0.0
    active_incidents: int = 0
    messages_per_minute: float = 0.0
    offline_device_names: list[str] = Field(default_factory=list)
    low_battery_names: list[str] = Field(default_factory=list)
    spof_router_names: list[str] = Field(default_factory=list)


class TopologySnapshot(BaseModel):
    network: NetworkInfo
    health: HealthSummary
    devices: list[ZigbeeDevice]
    links: list[MeshLink]


class TrafficPacket(BaseModel):
    id: str
    timestamp: str
    protocol: str = "zigbee"   # zigbee, thread, matter_wifi
    source_ieee: str
    source_name: str
    target_ieee: str
    target_name: str
    direction: str = "uplink"  # uplink (device->coord), downlink (coord->device), event, failure
    event_type: str = "state_changed"
    summary: str = ""
    entity_id: Optional[str] = None
    path: list[str] = Field(default_factory=list)       # ordered list of IEEEs along the hop path
    path_names: list[str] = Field(default_factory=list)
    hop_count: int = 0
    min_lqi: Optional[int] = None
    route_source: str = "lqi_estimated"


class IncidentRecord(BaseModel):
    id: int
    ieee: str
    device_name: str
    device_type: str
    kind: str                  # offline, missing, weak_signal, low_battery, router_down
    severity: str              # critical, warning, info
    started_at: str
    resolved_at: Optional[str] = None
    duration_seconds: Optional[float] = None
    details: str = ""


class FloorplanRecord(BaseModel):
    id: str
    name: str
    filename: str
    image_url: str
    width: int = 1200
    height: int = 800
    floor_order: int = 0
    created_at: str
    placements: dict[str, dict[str, float]] = Field(default_factory=dict)  # ieee -> {x, y} normalized 0..1


class PlacementUpdate(BaseModel):
    ieee: str
    x: float  # 0.0 .. 1.0 normalized
    y: float  # 0.0 .. 1.0 normalized
    exclusive: bool = True  # Move device off other floors when placed on a new floor


class RuntimeThresholds(BaseModel):
    stale_hours: float = 24.0
    weak_lqi_threshold: int = 80
    low_battery_threshold: int = 20
    poll_interval_seconds: int = 30


class OutageSimulationResult(BaseModel):
    simulated_offline: list[str]
    orphaned_devices: list[dict[str, Any]]
    rerouted_devices: list[dict[str, Any]]
    unaffected_count: int
