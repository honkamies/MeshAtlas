"""Button entities for Zigbee Atlas."""
from __future__ import annotations

from homeassistant.components.button import ButtonEntity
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
    async_add_entities(
        [
            ZigbeeAtlasScanButton(coordinator, entry),
            ZigbeeAtlasPermitJoinButton(coordinator, entry),
        ]
    )


class ZigbeeAtlasScanButton(CoordinatorEntity[ZigbeeAtlasCoordinator], ButtonEntity):
    _attr_has_entity_name = True
    _attr_name = "Trigger Topology Scan"
    _attr_icon = "mdi:radar"

    def __init__(self, coordinator: ZigbeeAtlasCoordinator, entry: ConfigEntry) -> None:
        super().__init__(coordinator)
        self._attr_unique_id = f"{entry.entry_id}_topology_scan"
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, entry.entry_id)},
            name="Zigbee Atlas",
            manufacturer="Zigbee Atlas",
            model="Mesh Topology & Diagnostics Platform",
            configuration_url=coordinator.base_url,
        )

    async def async_press(self) -> None:
        await self.coordinator.async_trigger_scan()


class ZigbeeAtlasPermitJoinButton(CoordinatorEntity[ZigbeeAtlasCoordinator], ButtonEntity):
    _attr_has_entity_name = True
    _attr_name = "Open Pairing (120s)"
    _attr_icon = "mdi:plus-network-outline"

    def __init__(self, coordinator: ZigbeeAtlasCoordinator, entry: ConfigEntry) -> None:
        super().__init__(coordinator)
        self._attr_unique_id = f"{entry.entry_id}_permit_join_120s"
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, entry.entry_id)},
            name="Zigbee Atlas",
            manufacturer="Zigbee Atlas",
            model="Mesh Topology & Diagnostics Platform",
            configuration_url=coordinator.base_url,
        )

    async def async_press(self) -> None:
        await self.coordinator.async_permit_join(duration=120)
