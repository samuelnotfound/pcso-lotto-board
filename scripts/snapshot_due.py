"""Return success when a fresh published snapshot should be committed for a new day."""
from __future__ import annotations
import json
import subprocess
from pathlib import Path
from datetime import datetime

path = Path("site/results.json")
current = json.loads(path.read_text(encoding="utf-8"))
previous = json.loads(subprocess.check_output(["git", "show", "HEAD:site/results.json"], text=True, encoding="utf-8"))
# checkedAt uses PHT; it contains an explicit ISO calendar date and offset.
new_day = datetime.fromisoformat(current["checkedAt"]).date()
old_day = datetime.fromisoformat(previous["checkedAt"]).date()
raise SystemExit(0 if current.get("online") and current.get("draws") and new_day > old_day else 1)
