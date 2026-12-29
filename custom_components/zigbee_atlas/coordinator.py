"""DataUpdateCoordinator for Zigbee Atlas."""
from __future__ import annotations

from datetime import timedelta
import logging
from typing import Any

import aiohttp

from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .const import DOMAIN

_LOGGER = logging.getLogger(__name__)


class ZigbeeAtlasCoordinator(DataUpdateCoordinator[dict[str, Any]]):
    """Polls the Zigbee Atlas /api/ha-summary endpoint."""

    def __init__(self, hass: HomeAssistant, base_url: str, scan_interval: int) -> None:
        self.base_url = base_url.rstrip("/")
        super().__init__(
            hass,
            _LOGGER,
            name=DOMAIN,
            update_interval=timedelta(seconds=max(10, scan_interval)),
        )

    async def _async_update_data(self) -> dict[str, Any]:
        session = async_get_clientsession(self.hass)
        url = f"{self.base_url}/api/ha-summary"
        try:
            async with session.get(url, timeout=aiohttp.ClientTimeout(total=10)) as resp:
                if resp.status != 200:
                    raise UpdateFailed(f"Zigbee Atlas returned HTTP {resp.status}")
                return await resp.json()
        except Exception as err:
            raise UpdateFailed(f"Error communicating with Zigbee Atlas at {url}: {err}") from err

    async def async_trigger_scan(self) -> None:
        session = async_get_clientsession(self.hass)
        url = f"{self.base_url}/api/scan"
        async with session.post(url, timeout=aiohttp.ClientTimeout(total=15)) as resp:
            if resp.status >= 400:
                raise UpdateFailed(f"Topology scan request failed (HTTP {resp.status})")
        await self.async_request_refresh()

    async def async_permit_join(self, duration: int = 120, via_router_ieee: str | None = None) -> None:
        session = async_get_clientsession(self.hass)
        url = f"{self.base_url}/api/permit-join"
        async with session.post(
            url,
            json={"duration": duration, "via_router_ieee": via_router_ieee},
            timeout=aiohttp.ClientTimeout(total=15),
        ) as resp:
            if resp.status >= 400:
                raise UpdateFailed(f"Permit join failed (HTTP {resp.status})")
        await self.async_request_refresh()

    async def async_reconfigure_device(self, ieee: str) -> None:
        session = async_get_clientsession(self.hass)
        url = f"{self.base_url}/api/devices/{ieee}/reconfigure"
        async with session.post(url, timeout=aiohttp.ClientTimeout(total=30)) as resp:
            if resp.status >= 400:
                raise UpdateFailed(f"Reconfigure failed (HTTP {resp.status})")
        await self.async_request_refresh()

    async def async_remove_device(
        self,
        ieee: str,
        start_permit_join: bool = True,
        permit_duration: int = 120,
        via_router_ieee: str | None = None,
    ) -> None:
        session = async_get_clientsession(self.hass)
        url = f"{self.base_url}/api/devices/{ieee}/remove"
        async with session.post(
            url,
            json={
                "force": True,
                "start_permit_join": start_permit_join,
                "permit_duration": permit_duration,
                "via_router_ieee": via_router_ieee,
            },
            timeout=aiohttp.ClientTimeout(total=20),
        ) as resp:
            if resp.status >= 400:
                raise UpdateFailed(f"Remove device failed (HTTP {resp.status})")
        await self.async_request_refresh()
