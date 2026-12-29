"""Sensors for Zigbee Atlas."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from homeassistant.components.sensor import SensorEntity, SensorEntityDescription, SensorStateClass
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import DOMAIN
from .coordinator import ZigbeeAtlasCoordinator


@dataclass(frozen=True, kw_only=True)
class AtlasSensorDescription(SensorEntityDescription):
    data_key: str
    attr_keys: tuple[str, ...] = ()


SENSORS: tuple[AtlasSensorDescription, ...] = (
    AtlasSensorDescription(
        key="health_score",
        name="Health Score",
        icon="mdi:zigbee",
        native_unit_of_measurement="%",
        state_class=SensorStateClass.MEASUREMENT,
        data_key="health_score",
        attr_keys=("coordinator_name", "channel", "source", "last_updated"),
    ),
    AtlasSensorDescription(
        key="online_devices",
        name="Online Devices",
        icon="mdi:check-network-outline",
        state_class=SensorStateClass.MEASUREMENT,
        data_key="online_devices",
        attr_keys=("total_devices", "routers", "end_devices"),
    ),
    AtlasSensorDescription(
        key="offline_devices",
        name="Offline Devices",
        icon="mdi:network-off-outline",
        state_class=SensorStateClass.MEASUREMENT,
        data_key="offline_devices",
        attr_keys=("offline_device_names", "missing_devices"),
    ),
    AtlasSensorDescription(
        key="weak_links",
        name="Weak Links",
        icon="mdi:wifi-strength-1-alert",
        state_class=SensorStateClass.MEASUREMENT,
        data_key="weak_links",
    ),
    AtlasSensorDescription(
        key="spof_routers",
        name="SPOF Routers",
        icon="mdi:source-branch-remove",
        state_class=SensorStateClass.MEASUREMENT,
        data_key="spof_routers",
        attr_keys=("spof_router_names",),
    ),
    AtlasSensorDescription(
        key="avg_lqi",
        name="Average LQI",
        icon="mdi:signal",
        state_class=SensorStateClass.MEASUREMENT,
        data_key="avg_lqi",
    ),
    AtlasSensorDescription(
        key="active_incidents",
        name="Active Incidents",
        icon="mdi:alert-octagon-outline",
        state_class=SensorStateClass.MEASUREMENT,
        data_key="active_incidents",
        attr_keys=("offline_device_names", "low_battery_names"),
    ),
    AtlasSensorDescription(
        key="messages_per_minute",
        name="Messages Per Minute",
        icon="mdi:pulse",
        native_unit_of_measurement="msg/min",
        state_class=SensorStateClass.MEASUREMENT,
        data_key="messages_per_minute",
    ),
)


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    coordinator: ZigbeeAtlasCoordinator = hass.data[DOMAIN][entry.entry_id]["coordinator"]
    async_add_entities([ZigbeeAtlasSensor(coordinator, entry, desc) for desc in SENSORS])


class ZigbeeAtlasSensor(CoordinatorEntity[ZigbeeAtlasCoordinator], SensorEntity):
    entity_description: AtlasSensorDescription
    _attr_has_entity_name = True

    def __init__(
        self,
        coordinator: ZigbeeAtlasCoordinator,
        entry: ConfigEntry,
        description: AtlasSensorDescription,
    ) -> None:
        super().__init__(coordinator)
        self.entity_description = description
        self._attr_unique_id = f"{entry.entry_id}_{description.key}"
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, entry.entry_id)},
            name="Zigbee Atlas",
            manufacturer="Zigbee Atlas",
            model="Mesh Topology & Diagnostics Platform",
            configuration_url=coordinator.base_url,
        )

    @property
    def native_value(self) -> Any:
        if not self.coordinator.data:
            return None
        return self.coordinator.data.get(self.entity_description.data_key)

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        if not self.coordinator.data or not self.entity_description.attr_keys:
            return {}
        return {
            k: self.coordinator.data.get(k)
            for k in self.entity_description.attr_keys
            if k in self.coordinator.data
        }
