from __future__ import annotations

import asyncio
import logging
import re
import time
from datetime import datetime, timezone
from typing import Any, Optional

import httpx

from . import __version__
from .config import settings

logger = logging.getLogger("zigbee_atlas.updater")

SEMVER_RE = re.compile(r"v?(\d+)\.(\d+)\.(\d+)")


def parse_semver(version: Optional[str]) -> Optional[tuple[int, int, int]]:
    if not version:
        return None
    m = SEMVER_RE.search(version.strip())
    if not m:
        return None
    return (int(m.group(1)), int(m.group(2)), int(m.group(3)))


def is_newer_version(latest: Optional[str], current: str) -> bool:
    lv = parse_semver(latest)
    cv = parse_semver(current)
    if not lv or not cv:
        return False
    return lv > cv


class UpdateChecker:
    """Periodic cached GitHub Releases checker for MeshAtlas."""

    def __init__(self) -> None:
        self._last_checked_ts: float = 0.0
        self._lock = asyncio.Lock()
        self._task: Optional[asyncio.Task[None]] = None
        self.status: dict[str, Any] = {
            "enabled": settings.check_updates,
            "repo": settings.github_repo,
            "current_version": __version__,
            "latest_version": __version__,
            "update_available": False,
            "release_name": None,
            "release_url": f"https://github.com/{settings.github_repo}/releases",
            "release_summary": None,
            "published_at": None,
            "checked_at": None,
            "error": None,
        }

    def start(self) -> None:
        if not settings.check_updates:
            return
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        if self._task and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass

    async def _loop(self) -> None:
        # Short delay so startup isn't delayed, then check periodically
        try:
            await asyncio.sleep(3)
            while True:
                await self.check(force=True)
                await asyncio.sleep(max(900, settings.update_check_interval_seconds))
        except asyncio.CancelledError:
            return

    async def check(self, force: bool = False) -> dict[str, Any]:
        if not settings.check_updates:
            self.status["enabled"] = False
            return dict(self.status)

        now = time.time()
        if not force and self._last_checked_ts > 0:
            if (now - self._last_checked_ts) < max(300, settings.update_check_interval_seconds):
                return dict(self.status)

        async with self._lock:
            now = time.time()
            if not force and self._last_checked_ts > 0:
                if (now - self._last_checked_ts) < max(300, settings.update_check_interval_seconds):
                    return dict(self.status)

            repo = settings.github_repo
            headers = {
                "Accept": "application/vnd.github+json",
                "User-Agent": f"MeshAtlas/{__version__}",
            }
            try:
                async with httpx.AsyncClient(timeout=8.0, follow_redirects=True) as client:
                    resp = await client.get(
                        f"https://api.github.com/repos/{repo}/releases/latest",
                        headers=headers,
                    )
                    if resp.status_code == 200:
                        data = resp.json()
                        tag = str(data.get("tag_name") or "").strip()
                        latest = tag.lstrip("v") or __version__
                        body = str(data.get("body") or "").strip()
                        summary = body[:400] if body else None
                        self.status.update(
                            {
                                "enabled": True,
                                "current_version": __version__,
                                "latest_version": latest,
                                "update_available": is_newer_version(latest, __version__),
                                "release_name": data.get("name") or tag or f"v{latest}",
                                "release_url": data.get("html_url")
                                or f"https://github.com/{repo}/releases/tag/{tag}",
                                "release_summary": summary,
                                "published_at": data.get("published_at"),
                                "checked_at": datetime.now(timezone.utc).isoformat(),
                                "error": None,
                            }
                        )
                        self._last_checked_ts = time.time()
                        return dict(self.status)

                    # Fallback to latest git tag if no GitHub Release exists yet
                    if resp.status_code == 404:
                        tag_resp = await client.get(
                            f"https://api.github.com/repos/{repo}/tags?per_page=1",
                            headers=headers,
                        )
                        if tag_resp.status_code == 200:
                            tags = tag_resp.json()
                            if isinstance(tags, list) and tags:
                                tag = str(tags[0].get("name") or "").strip()
                                latest = tag.lstrip("v") or __version__
                                self.status.update(
                                    {
                                        "enabled": True,
                                        "current_version": __version__,
                                        "latest_version": latest,
                                        "update_available": is_newer_version(latest, __version__),
                                        "release_name": tag or f"v{latest}",
                                        "release_url": f"https://github.com/{repo}/releases/tag/{tag}",
                                        "release_summary": None,
                                        "published_at": None,
                                        "checked_at": datetime.now(timezone.utc).isoformat(),
                                        "error": None,
                                    }
                                )
                                self._last_checked_ts = time.time()
                                return dict(self.status)

                    self.status["error"] = f"GitHub API HTTP {resp.status_code}"
                    self.status["checked_at"] = datetime.now(timezone.utc).isoformat()
                    self._last_checked_ts = time.time()
            except Exception as exc:
                logger.debug("Update check failed: %s", exc)
                self.status["error"] = str(exc)
                self.status["checked_at"] = datetime.now(timezone.utc).isoformat()
                self._last_checked_ts = time.time()

            return dict(self.status)
