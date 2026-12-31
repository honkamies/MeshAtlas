from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


@dataclass
class Settings:
    # Data source mode: "zha", "z2m", "demo", or "auto"
    source_mode: str = os.getenv("ZIGBEE_ATLAS_SOURCE", "auto").lower()

    # Home Assistant ZHA connection
    ha_url: str = os.getenv("HA_URL", "").rstrip("/")
    ha_token: str = os.getenv("HA_TOKEN", "")
    ha_token_file: str = os.getenv("HA_TOKEN_FILE", "")
    ha_verify_ssl: bool = os.getenv("HA_VERIFY_SSL", "true").lower() not in ("0", "false", "no")

    # Zigbee2MQTT MQTT connection (optional alternative source)
    mqtt_host: str = os.getenv("MQTT_HOST", "")
    mqtt_port: int = int(os.getenv("MQTT_PORT", "1883"))
    mqtt_username: str = os.getenv("MQTT_USERNAME", "")
    mqtt_password: str = os.getenv("MQTT_PASSWORD", "")
    mqtt_base_topic: str = os.getenv("MQTT_BASE_TOPIC", "zigbee2mqtt")

    # Demo mode override
    demo_mode: bool = os.getenv("ZIGBEE_ATLAS_DEMO", "false").lower() in ("1", "true", "yes")

    # Persistence directory
    data_dir: Path = Path(os.getenv("ZIGBEE_ATLAS_DATA_DIR", "/data"))

    # Polling & diagnostic thresholds
    poll_interval_seconds: int = int(os.getenv("POLL_INTERVAL_SECONDS", "30"))
    stale_hours: float = float(os.getenv("STALE_HOURS", "24"))
    weak_lqi_threshold: int = int(os.getenv("WEAK_LQI_THRESHOLD", "80"))
    low_battery_threshold: int = int(os.getenv("LOW_BATTERY_THRESHOLD", "20"))
    api_key: str = os.getenv("ZIGBEE_ATLAS_API_KEY", "")

    # Automatic GitHub release update checker (privacy-friendly, opt-out via CHECK_UPDATES=false)
    check_updates: bool = os.getenv("CHECK_UPDATES", "true").lower() not in ("0", "false", "no")
    github_repo: str = os.getenv("MESHATLAS_GITHUB_REPO", "honkamies/MeshAtlas").strip()
    update_check_interval_seconds: int = int(os.getenv("UPDATE_CHECK_INTERVAL_SECONDS", "21600"))

    def resolved_ha_token(self) -> str:
        if self.ha_token:
            return self.ha_token.strip()
        if self.ha_token_file and Path(self.ha_token_file).is_file():
            return Path(self.ha_token_file).read_text(encoding="utf-8").strip()
        return ""

    def resolved_source(self) -> str:
        if self.demo_mode or self.source_mode == "demo":
            return "demo"
        if self.source_mode in ("zha", "z2m"):
            return self.source_mode
        if self.ha_url and self.resolved_ha_token():
            return "zha"
        if self.mqtt_host:
            return "z2m"
        return "demo"


settings = Settings()
