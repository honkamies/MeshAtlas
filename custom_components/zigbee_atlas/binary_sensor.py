"""Binary sensors for Zigbee Atlas."""
from __future__ import annotations

from homeassistant.components.binary_sensor import BinarySensorDeviceClass, BinarySensorEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import DOMAIN
from .coordinator import ZigbeeAtlasCoordinator


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    coordinator: ZigbeeAtlasCoordinator = hass.data[DOMAIN][entry.entry_id]["coordinator"]
    async_add_entities([ZigbeeAtlasMeshProblemSensor(coordinator, entry)])


class ZigbeeAtlasMeshProblemSensor(CoordinatorEntity[ZigbeeAtlasCoordinator], BinarySensorEntity):
    _attr_has_entity_name = True
    _attr_name = "Mesh Problem"
    _attr_device_class = BinarySensorDeviceClass.PROBLEM

    def __init__(self, coordinator: ZigbeeAtlasCoordinator, entry: ConfigEntry) -> None:
        super().__init__(coordinator)
        self._attr_unique_id = f"{entry.entry_id}_mesh_problem"
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, entry.entry_id)},
            name="Zigbee Atlas",
            manufacturer="Zigbee Atlas",
            model="Mesh Topology & Diagnostics Platform",
            configuration_url=coordinator.base_url,
        )

    @property
    def is_on(self) -> bool | None:
        if not self.coordinator.data:
            return None
        return not bool(self.coordinator.data.get("mesh_healthy", True))

    @property
    def extra_state_attributes(self):
        d = self.coordinator.data or {}
        return {
            "health_score": d.get("health_score"),
            "offline_devices": d.get("offline_devices"),
            "missing_devices": d.get("missing_devices"),
            "offline_device_names": d.get("offline_device_names", []),
        }
