"""Zigbee Atlas Home Assistant Integration."""
from __future__ import annotations

import logging
import voluptuous as vol

from homeassistant.components import frontend
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant, ServiceCall

from .const import (
    CONF_PANEL_TITLE,
    CONF_REGISTER_PANEL,
    CONF_SCAN_INTERVAL,
    CONF_URL,
    DEFAULT_PANEL_TITLE,
    DEFAULT_SCAN_INTERVAL,
    DOMAIN,
    PANEL_URL_PATH,
)
from .coordinator import ZigbeeAtlasCoordinator

_LOGGER = logging.getLogger(__name__)
PLATFORMS: list[Platform] = [
    Platform.SENSOR,
    Platform.BINARY_SENSOR,
    Platform.BUTTON,
    Platform.UPDATE,
]


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Set up Zigbee Atlas from a config entry."""
    url = entry.data[CONF_URL].rstrip("/")
    scan_interval = entry.options.get(
        CONF_SCAN_INTERVAL, entry.data.get(CONF_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL)
    )
    register_panel = entry.options.get(
        CONF_REGISTER_PANEL, entry.data.get(CONF_REGISTER_PANEL, True)
    )
    panel_title = entry.options.get(
        CONF_PANEL_TITLE, entry.data.get(CONF_PANEL_TITLE, DEFAULT_PANEL_TITLE)
    )

    coordinator = ZigbeeAtlasCoordinator(hass, url, scan_interval)
    await coordinator.async_config_entry_first_refresh()

    hass.data.setdefault(DOMAIN, {})[entry.entry_id] = {
        "coordinator": coordinator,
        "panel_registered": False,
    }

    if register_panel:
        try:
            frontend.async_register_built_in_panel(
                hass,
                component_name="iframe",
                sidebar_title=panel_title,
                sidebar_icon="mdi:access-point-network",
                frontend_url_path=PANEL_URL_PATH,
                config={"url": url},
                require_admin=False,
                update=True,
            )
            hass.data[DOMAIN][entry.entry_id]["panel_registered"] = True
        except Exception as err:
            _LOGGER.warning("Could not register Zigbee Atlas sidebar panel: %s", err)

    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    _async_register_services(hass)
    entry.async_on_unload(entry.add_update_listener(_async_reload_entry))
    return True


def _get_first_coordinator(hass: HomeAssistant) -> ZigbeeAtlasCoordinator | None:
    for info in hass.data.get(DOMAIN, {}).values():
        if isinstance(info, dict) and "coordinator" in info:
            return info["coordinator"]
    return None


def _async_register_services(hass: HomeAssistant) -> None:
    if hass.services.has_service(DOMAIN, "remove_device"):
        return

    async def handle_permit_join(call: ServiceCall) -> None:
        coord = _get_first_coordinator(hass)
        if coord:
            await coord.async_permit_join(
                duration=int(call.data.get("duration", 120)),
                via_router_ieee=call.data.get("via_router_ieee"),
            )

    async def handle_reconfigure(call: ServiceCall) -> None:
        coord = _get_first_coordinator(hass)
        if coord:
            await coord.async_reconfigure_device(str(call.data["ieee"]))

    async def handle_remove(call: ServiceCall) -> None:
        coord = _get_first_coordinator(hass)
        if coord:
            await coord.async_remove_device(
                ieee=str(call.data["ieee"]),
                start_permit_join=bool(call.data.get("start_permit_join", True)),
                permit_duration=int(call.data.get("permit_duration", 120)),
                via_router_ieee=call.data.get("via_router_ieee"),
            )

    hass.services.async_register(
        DOMAIN,
        "permit_join",
        handle_permit_join,
        schema=vol.Schema(
            {
                vol.Optional("duration", default=120): vol.All(vol.Coerce(int), vol.Range(min=0, max=254)),
                vol.Optional("via_router_ieee"): str,
            }
        ),
    )
    hass.services.async_register(
        DOMAIN,
        "reconfigure_device",
        handle_reconfigure,
        schema=vol.Schema({vol.Required("ieee"): str}),
    )
    hass.services.async_register(
        DOMAIN,
        "remove_device",
        handle_remove,
        schema=vol.Schema(
            {
                vol.Required("ieee"): str,
                vol.Optional("start_permit_join", default=True): bool,
                vol.Optional("permit_duration", default=120): vol.All(
                    vol.Coerce(int), vol.Range(min=15, max=254)
                ),
                vol.Optional("via_router_ieee"): str,
            }
        ),
    )


async def _async_reload_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
    await hass.config_entries.async_reload(entry.entry_id)


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Unload a Zigbee Atlas config entry."""
    unload_ok = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if unload_ok:
        info = hass.data.get(DOMAIN, {}).pop(entry.entry_id, {})
        if info.get("panel_registered"):
            try:
                frontend.async_remove_panel(hass, PANEL_URL_PATH)
            except Exception:
                pass
    return unload_ok
