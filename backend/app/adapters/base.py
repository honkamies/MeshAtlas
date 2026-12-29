from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Awaitable, Callable

from ..models import NetworkInfo, ZigbeeDevice

PacketCallback = Callable[[dict], Awaitable[None]]
TopologyCallback = Callable[[list[ZigbeeDevice], NetworkInfo], Awaitable[None]]


class BaseZigbeeAdapter(ABC):
    name: str = "base"

    @abstractmethod
    async def start(
        self,
        on_topology: TopologyCallback,
        on_packet: PacketCallback,
    ) -> None:
        ...

    @abstractmethod
    async def stop(self) -> None:
        ...

    @abstractmethod
    async def refresh_now(self) -> bool:
        ...

    @abstractmethod
    async def trigger_topology_scan(self) -> dict:
        ...

    async def control_entity(
        self,
        ieee: str,
        entity_id: str,
        domain: str,
        service: str,
        service_data: dict | None = None,
    ) -> dict:
        return {"ok": False, "message": f"Device controls not supported by {self.name} adapter"}

    async def permit_join(self, duration: int = 60, via_router_ieee: str | None = None) -> dict:
        return {"ok": False, "message": f"Permit join not supported by {self.name} adapter"}

    async def reconfigure_device(self, ieee: str) -> dict:
        return {"ok": False, "message": f"Reconfigure not supported by {self.name} adapter"}

    async def remove_device(self, ieee: str, force: bool = False) -> dict:
        return {"ok": False, "message": f"Remove device not supported by {self.name} adapter"}

    async def get_device_usage(self, ieee: str, device_reg_id: str | None, entity_ids: list[str]) -> dict:
        return {
            "ieee": ieee,
            "ha_url": None,
            "automations": [],
            "scripts": [],
            "scenes": [],
            "dashboards": [],
        }
