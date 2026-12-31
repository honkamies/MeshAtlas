"""Native Home Assistant Update entity for MeshAtlas server releases."""
from __future__ import annotations

from homeassistant.components.update import UpdateEntity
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
    async_add_entities([MeshAtlasUpdateEntity(coordinator, entry)])


class MeshAtlasUpdateEntity(CoordinatorEntity[ZigbeeAtlasCoordinator], UpdateEntity):
    """Reports available GitHub Releases for the connected MeshAtlas server."""

    _attr_has_entity_name = True
    _attr_name = "MeshAtlas Server"
    _attr_title = "MeshAtlas"

    def __init__(self, coordinator: ZigbeeAtlasCoordinator, entry: ConfigEntry) -> None:
        super().__init__(coordinator)
        self._attr_unique_id = f"{entry.entry_id}_server_update"
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, entry.entry_id)},
            name="MeshAtlas",
            manufacturer="MeshAtlas",
            model="Mesh Topology & Diagnostics Platform",
            configuration_url=coordinator.base_url,
        )

    @property
    def installed_version(self) -> str | None:
        if not self.coordinator.data:
            return None
        ver = self.coordinator.data.get("version")
        return str(ver) if ver else None

    @property
    def latest_version(self) -> str | None:
        if not self.coordinator.data:
            return None
        latest = self.coordinator.data.get("latest_version") or self.coordinator.data.get("version")
        return str(latest) if latest else None

    @property
    def release_url(self) -> str | None:
        if not self.coordinator.data:
            return None
        url = self.coordinator.data.get("release_url")
        return str(url) if url else None

    @property
    def release_summary(self) -> str | None:
        if not self.coordinator.data:
            return None
        summary = self.coordinator.data.get("release_summary")
        return str(summary)[:255] if summary else None
