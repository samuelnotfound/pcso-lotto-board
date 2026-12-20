"""Publish public draw results with dates and source attribution for the static board."""
from __future__ import annotations
import json
import os
from dataclasses import asdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault("LOTTO_CACHE_DIR", str(ROOT / ".lotto-cache"))
from lotto_data import now_ph
from lotto_history import CACHE_FILE, fetch_board
from lotto_data import data_dir

# A committed public snapshot provides a fallback if Actions loses its cache.
destination = ROOT / "site" / "results.json"
cache = data_dir() / CACHE_FILE
if not cache.exists() and destination.exists():
    try:
        previous = json.loads(destination.read_text(encoding="utf-8"))
        cache.write_text(json.dumps(previous.get("draws", [])), encoding="utf-8")
    except (OSError, ValueError, AttributeError):
        pass

now = now_ph()
snapshot = fetch_board(now.date())
payload = {
    "schema": 1,
    "checkedAt": snapshot.today.checked_at.isoformat(),
    "online": snapshot.today.online,
    "draws": [asdict(draw) for draw in sorted(snapshot.history.values(), key=lambda d: (d.date, d.game, d.slot))],
    "conflicts": [{"date": str(snapshot.today.day), "game": game, "slot": slot} for game, slot in sorted(snapshot.today.conflicts)],
}
temporary = destination.with_suffix(".tmp")
temporary.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
temporary.replace(destination)
print(f"Published {len(payload['draws'])} dated results at {payload['checkedAt']} (source available: {payload['online']})")
