"""Fetch and validate published PCSO results for one Philippine calendar day."""
from __future__ import annotations

import json
import math
import os
import re
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

PHT = timezone(timedelta(hours=8), "PHT")
OFFICIAL_TABLE = "https://www.pcso.gov.ph/SearchLottoResult.aspx"
LOTTO_MATIK = "https://lottomatik.pcso.gov.ph/lotto-results"
BACKUP_PAGE = "https://www.gmanetwork.com/news/lotto/results-{month}-{day:02d}-{year}/"
SLOTS = ("14:00", "17:00", "21:00")
BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"


@dataclass(frozen=True)
class Game:
    code: str
    label: str
    feature: str
    count: int
    maximum: int
    days: tuple[int, ...]
    accent: str
    slots: tuple[str, ...] = ("21:00",)
    digit: bool = False


GAMES = (
    Game("2DL", "2D Lotto", "2D", 2, 31, tuple(range(7)), "#C02D3B", SLOTS),
    Game("3DL", "3D Lotto", "3D", 3, 9, tuple(range(7)), "#285792", SLOTS, True),
    Game("4DL", "4D Lotto", "4D", 4, 9, (0, 2, 4), "#C28A21", digit=True),
    Game("6DL", "6D Lotto", "6D", 6, 9, (1, 3, 5), "#6B57A0", digit=True),
    Game("LOTTO42", "Lotto 6/42", "6/42", 6, 42, (1, 3, 5), "#C02D3B"),
    Game("ML45", "Mega Lotto", "6/45", 6, 45, (0, 2, 4), "#B35C27"),
    Game("SL49", "Super Lotto", "6/49", 6, 49, (1, 3, 6), "#285792"),
    Game("GL55", "Grand Lotto", "6/55", 6, 55, (0, 2, 5), "#987125"),
    Game("UL58", "Ultra Lotto", "6/58", 6, 58, (1, 4, 6), "#54438D"),
)
BY_CODE = {game.code: game for game in GAMES}

# Different sites name the same game differently; match on letters and digits only.
_ALIAS_SOURCE = {
    "2DL": ("2DL", "2D", "2D Lotto", "EZ2", "EZ2 Lotto"),
    "3DL": ("3DL", "3D", "3D Lotto", "Swertres", "Swertres Lotto"),
    "4DL": ("4DL", "4D", "4D Lotto"),
    "6DL": ("6DL", "6D", "6D Lotto"),
    "LOTTO42": ("LOTTO42", "Lotto 6/42", "Super Lotto 6/42"),
    "ML45": ("ML45", "Mega Lotto 6/45", "Megalotto 6/45", "Mega Lotto"),
    "SL49": ("SL49", "Super Lotto 6/49", "Superlotto 6/49", "Super Lotto"),
    "GL55": ("GL55", "Grand Lotto 6/55", "Grandlotto 6/55", "Grand Lotto"),
    "UL58": ("UL58", "Ultra Lotto 6/58", "Ultralotto 6/58", "Ultra Lotto"),
}


def _norm(text) -> str:
    return re.sub(r"[^a-z0-9]", "", str(text).lower())


ALIASES = {_norm(name): code for code, names in _ALIAS_SOURCE.items() for name in names}


def game_code(value):
    if isinstance(value, dict):
        value = value.get("code") or value.get("name") or value.get("slug")
    return ALIASES.get(_norm(value)) if value is not None else None


@dataclass(frozen=True)
class Draw:
    game: str
    date: str
    slot: str
    numbers: tuple[str, ...]
    jackpot: float | None
    winners: int | None
    source: str = ""

    @property
    def key(self):
        return self.game, self.slot


@dataclass
class Results:
    day: date
    draws: dict[tuple[str, str], Draw]
    conflicts: set[tuple[str, str]]
    checked_at: datetime
    source: str
    online: bool
    message: str = ""


def now_ph() -> datetime:
    return datetime.now(PHT)


def data_dir() -> Path:
    folder = Path(os.environ["LOTTO_CACHE_DIR"]) if os.environ.get("LOTTO_CACHE_DIR") else Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "PCSO_Lotto_Board"
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def log(line: str) -> None:
    """Append a line to a small log so a blank board can be diagnosed. Never raises."""
    try:
        path = data_dir() / "lotto_debug.log"
        if path.exists() and path.stat().st_size > 200_000:
            path.write_text("", encoding="utf-8")
        with path.open("a", encoding="utf-8") as handle:
            handle.write(f"{now_ph():%Y-%m-%d %H:%M:%S} {line}\n")
    except Exception:
        pass


def load_manual(day: date) -> dict:
    """Numbers typed in by the store for today only."""
    try:
        data = json.loads((data_dir() / "manual_results.json").read_text(encoding="utf-8"))
        if data.get("date") != day.isoformat():
            return {}
        out = {}
        for code, slot, numbers, prize, winners in data.get("draws", []):
            draw = validate(code, day.isoformat(), slot, numbers, prize, winners, day)
            if draw:
                out[draw.key] = draw
        return out
    except Exception:
        return {}


def save_manual(day: date, draws: dict) -> None:
    try:
        rows = [[d.game, d.slot, list(d.numbers), d.jackpot, d.winners] for d in draws.values()]
        (data_dir() / "manual_results.json").write_text(json.dumps({"date": day.isoformat(), "draws": rows}), encoding="utf-8")
    except Exception:
        pass


def brief(exc: Exception) -> str:
    if isinstance(exc, HTTPError):
        return f"error {exc.code}"
    if isinstance(exc, URLError):
        return "no connection"
    return short(exc, 28)


def short(exc: Exception, limit: int = 60) -> str:
    text = " ".join(str(exc).split()) or exc.__class__.__name__
    return text if len(text) <= limit else text[: limit - 1] + "…"


def as_money(value):
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(str(value).replace(",", "").replace("₱", "").replace("P", "").strip())
        return number if math.isfinite(number) and number >= 0 else None
    except (ValueError, TypeError):
        return None


def as_winners(value):
    number = as_money(value)
    return int(number) if number is not None and number.is_integer() else None


def first(row: dict, *keys):
    """First key present with a non-null value (keeps a legitimate 0)."""
    for key in keys:
        if row.get(key) is not None:
            return row[key]
    return None


def parse_iso(text: str):
    """Parse 2026-12-19 or 2026-12-19T14:00:00+08:00 (any offset) into Philippine time."""
    m = re.fullmatch(r"(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?)?", text.strip())
    if not m:
        return None
    day = date.fromisoformat(m[1])
    if m[2] is None:
        return datetime(day.year, day.month, day.day, tzinfo=PHT), False
    zone = m[4]
    if zone is None:
        tz = PHT
    elif zone == "Z":
        tz = timezone.utc
    else:
        digits = zone[1:].replace(":", "")
        offset = timedelta(hours=int(digits[:2]), minutes=int(digits[2:4] or 0))
        tz = timezone(-offset if zone[0] == "-" else offset)
    return datetime(day.year, day.month, day.day, int(m[2]), int(m[3]), tzinfo=tz).astimezone(PHT), True


def parse_slot(value):
    text = str(value or "").strip()
    iso = parse_iso(text)
    if iso and iso[1]:
        hour = iso[0].hour
    else:
        m = re.fullmatch(r"(\d{1,2})(?::\d{2})?(?::\d{2})?\s*(am|pm)?(?:\s*\+08(?::?00)?)?", text, re.I)
        if not m:
            return None
        hour, mark = int(m[1]), (m[2] or "").lower()
        if mark == "pm" and hour < 12:
            hour += 12
        elif mark == "am" and hour == 12:
            hour = 0
        elif not mark and hour in (2, 5, 9):
            hour += 12
    slot = f"{hour:02d}:00"
    return slot if slot in SLOTS else None


def parse_date(value):
    text = str(value or "").strip()
    iso = parse_iso(text)
    if iso:
        return iso[0].date().isoformat()
    try:
        return datetime.strptime(text, "%m/%d/%Y").date().isoformat()
    except ValueError:
        return None


def number_tokens(numbers, game: Game):
    if isinstance(numbers, (tuple, list)):
        return [str(n).strip() for n in numbers]
    if isinstance(numbers, str):
        tokens = re.findall(r"\d+", numbers)
        if len(tokens) == 1 and game.digit and len(tokens[0]) == game.count:
            return list(tokens[0])
        return tokens
    return None


def validate(code, draw_date, slot, numbers, jackpot, winners, wanted: date):
    game = BY_CODE.get(code)
    if not game or draw_date != wanted.isoformat() or slot not in game.slots:
        return None
    tokens = number_tokens(numbers, game)
    if tokens is None or len(tokens) != game.count:
        return None
    if any(not re.fullmatch(r"\d{1,2}", n) for n in tokens):
        return None
    values = tuple(int(n) for n in tokens)
    minimum = 0 if game.digit else 1
    if any(n < minimum or n > game.maximum for n in values):
        return None
    if game.maximum >= 42 and len(set(values)) != 6:
        return None
    # Digit games show single digits; 2D and jackpot games show two digits.
    formatted = tuple(str(n) if game.digit else f"{n:02d}" for n in values)
    prize = as_money(jackpot)
    winner_count = as_winners(winners)
    if prize == 0:
        # LottoMatik may publish numbers before it publishes prize details.
        prize = None
        if winner_count == 0:
            winner_count = None
    return Draw(code, draw_date, slot, formatted, prize, winner_count)


class NextData(HTMLParser):
    def __init__(self):
        super().__init__()
        self.capture = False
        self.found = False
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag == "script" and dict(attrs).get("id") == "__NEXT_DATA__":
            self.capture = self.found = True

    def handle_data(self, data):
        if self.capture:
            self.parts.append(data)

    def handle_endtag(self, tag):
        if tag == "script":
            self.capture = False


INFO: dict = {}


def find_rows(obj, depth=0):
    """Find a list of result dictionaries anywhere in the page data."""
    if depth > 6:
        return None
    if isinstance(obj, list):
        if obj and all(isinstance(r, dict) for r in obj) and any(("result" in r or "numbers" in r) for r in obj):
            return obj
        children = obj
    elif isinstance(obj, dict):
        children = obj.values()
    else:
        return None
    for child in children:
        found = find_rows(child, depth + 1)
        if found:
            return found
    return None


def parse_lottomatik(html: str, wanted: date, daily: bool = False):
    parser = NextData()
    parser.feed(html)
    if not parser.found:
        raise ValueError("page has no data block (site changed or blocked)")
    try:
        props = json.loads("".join(parser.parts))["props"]["pageProps"]
    except (ValueError, KeyError, TypeError):
        raise ValueError("unexpected page layout")
    if daily and props.get("notFound") is True:
        return []
    rows = props.get("draws" if daily else "latestResults")
    if not isinstance(rows, list):
        rows = find_rows(props)
    if not isinstance(rows, list):
        raise ValueError("no results list (keys: " + ", ".join(sorted(map(str, props))[:6]) + ")")
    results = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        code = game_code(first(row, "lottery", "game", "lotteryCode", "gameCode"))
        slot = parse_slot(first(row, "drawTime", "time"))
        if slot is None and code in BY_CODE and len(BY_CODE[code].slots) == 1:
            slot = BY_CODE[code].slots[0]
        draw = validate(code, parse_date(first(row, "drawDate", "date")), slot, first(row, "result", "numbers", "winningNumbers"),
                        first(row, "jackpot", "jackpotPrize", "prize"), first(row, "totalWinners", "winners"), wanted)
        if draw:
            results.append(draw)
    dates = [d for d in (parse_date(first(r, "drawDate", "date")) for r in rows if isinstance(r, dict)) if d]
    latest = max(dates) if dates else None
    INFO[daily] = latest
    sample = json.dumps(rows[0], default=str)[:300] if rows else "-"
    log(f"matik{'-day' if daily else ''}: {len(rows)} rows, {len(results)} for {wanted.isoformat()}, latest date={latest}, sample={sample}")
    return results


class TableRows(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.row = None
        self.cell = None
        self.rows = []

    def handle_starttag(self, tag, attrs):
        if tag == "tr":
            self.row = []
        elif tag in ("td", "th") and self.row is not None:
            self.cell = []

    def handle_data(self, data):
        if self.cell is not None:
            self.cell.append(data)

    def handle_endtag(self, tag):
        if tag in ("td", "th") and self.cell is not None:
            self.row.append(" ".join("".join(self.cell).split()))
            self.cell = None
        elif tag == "tr" and self.row is not None:
            self.rows.append(self.row)
            self.row = None
            self.cell = None


def parse_pcso(html: str, wanted: date):
    parser = TableRows()
    parser.feed(html)
    results = []
    header_seen = False
    for row in parser.rows:
        if len(row) < 5:
            continue
        if "LOTTO GAME" in row[0].upper() and "COMBINATIONS" in row[1].upper():
            header_seen = True
        label = re.sub(r"\s+", "", row[0].lower())
        match = re.search(r"(2|5|9)(?::00)?pm$", label)
        slot = {"2": "14:00", "5": "17:00", "9": "21:00"}[match[1]] if match else "21:00"
        code = game_code(label[:match.start()] if match else label)
        try:
            draw_date = datetime.strptime(row[2], "%m/%d/%Y").date().isoformat()
        except ValueError:
            continue
        draw = validate(code, draw_date, slot, re.split(r"\s*-\s*", row[1]), row[3], row[4], wanted)
        if draw:
            results.append(draw)
    if not header_seen:
        raise ValueError("PCSO result table unavailable")
    return results


class PageText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.skip = 0
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style"):
            self.skip += 1

    def handle_endtag(self, tag):
        if tag in ("script", "style") and self.skip:
            self.skip -= 1

    def handle_data(self, data):
        if not self.skip:
            self.parts.append(data)


_NUM = r"\d{1,2}(?![\dA-Za-z/])"
BACKUP_ROW = re.compile(
    r"(?P<name>(?:2D|EZ2|Swertres|3D)\s*(?P<hour>[259])\s*PM|[2-6]D\s*Lotto|(?:Super|Mega|Grand|Ultra)?\s*Lotto\s*6/\d\d)"
    rf"\s*:\s*(?P<nums>{_NUM}(?:[\s\-]+{_NUM})*)(?:\s*P\s*(?P<prize>[\d,]+(?:\.\d+)?))?",
    re.I,
)


def parse_backup(html: str, wanted: date):
    """Read a plain-text daily results page (GMA News). Used only to fill gaps."""
    parser = PageText()
    parser.feed(html)
    text = " ".join(" ".join(parser.parts).split())
    if wanted.strftime("%B %d, %Y").lower() not in text.lower():
        raise ValueError("backup page is not for today yet")
    results = []
    for m in BACKUP_ROW.finditer(text):
        name = m["name"]
        if m["hour"]:
            code = "2DL" if re.match(r"(2D|EZ2)", name, re.I) else "3DL"
            slot = {"2": "14:00", "5": "17:00", "9": "21:00"}[m["hour"]]
        else:
            code = game_code(name)
            slot = BY_CODE[code].slots[0] if code else None
        draw = validate(code, wanted.isoformat(), slot, re.findall(r"\d+", m["nums"]), m["prize"], None, wanted)
        if draw:
            results.append(draw)
    return results


def get_html(url):
    request = Request(url, headers={"User-Agent": BROWSER_UA, "Accept": "text/html,application/xhtml+xml", "Accept-Language": "en-US,en;q=0.9", "Cache-Control": "no-cache"})
    try:
        response = urlopen(request, timeout=12)
    except HTTPError as exc:
        if exc.code != 404:  # a Next.js "not found" page still carries readable data
            raise
        response = exc
    with response:
        raw = response.read(3_000_001)
        if len(raw) > 3_000_000:
            raise ValueError("Results page exceeded size limit")
        return raw.decode(response.headers.get_content_charset() or "utf-8", errors="replace")


def merge_draws(*groups):
    draws, conflicts = {}, set()
    for group in groups:
        for draw in group:
            old = draws.get(draw.key)
            if old and old.numbers != draw.numbers:
                conflicts.add(draw.key)
            elif old:
                draws[draw.key] = Draw(draw.game, draw.date, draw.slot, draw.numbers, draw.jackpot if draw.jackpot is not None else old.jackpot, draw.winners if draw.winners is not None else old.winners)
            else:
                draws[draw.key] = draw
    for key in conflicts:
        draws.pop(key, None)
    return draws, conflicts


def published_today(draws, now: datetime):
    local = now.astimezone(PHT)
    return {key: draw for key, draw in draws.items() if draw.date == local.date().isoformat() and time.fromisoformat(draw.slot) <= local.time()}


def due_keys(day: date, now: datetime):
    local = now.astimezone(PHT)
    if local.date() != day:
        return set()
    return {(g.code, s) for g in GAMES if day.weekday() in g.days for s in g.slots if time.fromisoformat(s) <= local.time()}


def fetch_results(wanted: date):
    notes, groups, names = [], [], []
    iso = wanted.isoformat()
    INFO.clear()
    specs = (
        ("Matik", "PCSO LottoMatik", LOTTO_MATIK, lambda h: parse_lottomatik(h, wanted, False)),
        ("Matik", "PCSO LottoMatik", f"{LOTTO_MATIK}/{iso}", lambda h: parse_lottomatik(h, wanted, True)),
        ("PCSO", "PCSO official results", OFFICIAL_TABLE, lambda h: parse_pcso(h, wanted)),
    )
    with ThreadPoolExecutor(max_workers=3) as pool:
        futures = [(i, short_name, name, url, pool.submit(lambda u=url, p=parse: p(get_html(u)))) for i, (short_name, name, url, parse) in enumerate(specs)]
        for i, short_name, name, url, future in futures:
            try:
                rows = future.result()
                groups.append(rows)
                if rows and name not in names:
                    names.append(name)
                if not rows and i != 1:  # the by-date page is normally empty until the day is published
                    latest = INFO.get(False) if i == 0 else None
                    notes.append(f"{short_name}: nothing for today yet" + (f" (latest {latest[5:]})" if latest else ""))
                log(f"{url} -> {len(rows)} draw(s) for {iso}")
            except Exception as exc:
                if i != 1:
                    notes.append(f"{short_name}: {brief(exc)}")
                log(f"{url} -> ERROR {exc!r}")
    reached = len(groups)
    draws, conflicts = merge_draws(*groups)
    checked = now_ph()
    missing = due_keys(wanted, checked) - set(draws) - conflicts
    if reached == 0 or missing:
        url = BACKUP_PAGE.format(month=wanted.strftime("%B").lower(), day=wanted.day, year=wanted.year)
        try:
            extra = parse_backup(get_html(url), wanted)
            reached += 1
            added = 0
            for draw in extra:
                if draw.key not in draws and draw.key not in conflicts:
                    draws[draw.key] = draw
                    added += 1
            if added and "GMA News" not in names:
                names.append("GMA News")
            if not added:
                notes.append("Backup: nothing for today yet")
            log(f"{url} -> {len(extra)} draw(s), {added} used as backup")
        except Exception as exc:
            notes.append("Backup: " + ("no page yet" if isinstance(exc, (HTTPError, ValueError)) else brief(exc)))
            log(f"{url} -> ERROR {exc!r}")
    if reached == 0:
        message = " · ".join(notes) or "Unable to reach the result source"
        log("RESULT offline: " + message)
        return Results(wanted, {}, set(), now_ph(), "PCSO", False, message)
    shown = published_today(draws, checked)
    still = due_keys(wanted, checked) - set(shown)
    message = "Conflicting result withheld" if conflicts else (" · ".join(notes) if still else "")
    log(f"RESULT online: {len(shown)} shown, {len(still)} still missing, conflicts={sorted(conflicts)}")
    return Results(wanted, shown, conflicts, checked, " + ".join(names) or "PCSO LottoMatik", True, message)


