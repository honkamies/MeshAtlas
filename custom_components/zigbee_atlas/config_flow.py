"""Config flow for Zigbee Atlas."""
from __future__ import annotations

from typing import Any
import aiohttp
import voluptuous as vol

from homeassistant import config_entries
from homeassistant.core import callback
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .const import (
    CONF_PANEL_TITLE,
    CONF_REGISTER_PANEL,
    CONF_SCAN_INTERVAL,
    CONF_URL,
    DEFAULT_PANEL_TITLE,
    DEFAULT_SCAN_INTERVAL,
    DEFAULT_URL,
    DOMAIN,
)


class ZigbeeAtlasConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    """Handle a UI config flow for Zigbee Atlas."""

    VERSION = 1

    async def async_step_user(self, user_input: dict[str, Any] | None = None):
        errors: dict[str, str] = {}

        if user_input is not None:
            url = user_input[CONF_URL].rstrip("/")
            session = async_get_clientsession(self.hass)
            try:
                async with session.get(
                    f"{url}/api/ha-summary", timeout=aiohttp.ClientTimeout(total=8)
                ) as resp:
                    if resp.status != 200:
                        errors["base"] = "cannot_connect"
                    else:
                        await resp.json()
            except Exception:
                errors["base"] = "cannot_connect"

            if not errors:
                await self.async_set_unique_id(url)
                self._abort_if_unique_id_configured()
                return self.async_create_entry(
                    title=user_input.get(CONF_PANEL_TITLE, DEFAULT_PANEL_TITLE),
                    data={
                        CONF_URL: url,
                        CONF_SCAN_INTERVAL: user_input[CONF_SCAN_INTERVAL],
                        CONF_REGISTER_PANEL: user_input[CONF_REGISTER_PANEL],
                        CONF_PANEL_TITLE: user_input[CONF_PANEL_TITLE],
                    },
                )

        schema = vol.Schema(
            {
                vol.Required(CONF_URL, default=DEFAULT_URL): str,
                vol.Optional(CONF_SCAN_INTERVAL, default=DEFAULT_SCAN_INTERVAL): vol.All(
                    vol.Coerce(int), vol.Range(min=10, max=300)
                ),
                vol.Optional(CONF_REGISTER_PANEL, default=True): bool,
                vol.Optional(CONF_PANEL_TITLE, default=DEFAULT_PANEL_TITLE): str,
            }
        )
        return self.async_show_form(step_id="user", data_schema=schema, errors=errors)

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: config_entries.ConfigEntry):
        return ZigbeeAtlasOptionsFlow(config_entry)


class ZigbeeAtlasOptionsFlow(config_entries.OptionsFlow):
    def __init__(self, config_entry: config_entries.ConfigEntry) -> None:
        self._entry = config_entry

    async def async_step_init(self, user_input: dict[str, Any] | None = None):
        if user_input is not None:
            return self.async_create_entry(title="", data=user_input)

        schema = vol.Schema(
            {
                vol.Optional(
                    CONF_SCAN_INTERVAL,
                    default=self._entry.options.get(
                        CONF_SCAN_INTERVAL,
                        self._entry.data.get(CONF_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL),
                    ),
                ): vol.All(vol.Coerce(int), vol.Range(min=10, max=300)),
                vol.Optional(
                    CONF_REGISTER_PANEL,
                    default=self._entry.options.get(
                        CONF_REGISTER_PANEL,
                        self._entry.data.get(CONF_REGISTER_PANEL, True),
                    ),
                ): bool,
                vol.Optional(
                    CONF_PANEL_TITLE,
                    default=self._entry.options.get(
                        CONF_PANEL_TITLE,
                        self._entry.data.get(CONF_PANEL_TITLE, DEFAULT_PANEL_TITLE),
                    ),
                ): str,
            }
        )
        return self.async_show_form(step_id="init", data_schema=schema)
