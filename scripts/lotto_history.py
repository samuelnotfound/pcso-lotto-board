"""Retrieve dated draw results and maintain a verified, bounded history."""
from __future__ import annotations

import json
import re
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, replace, asdict
from datetime import date, time, timedelta
from pathlib import Path

from lotto_data import (
    BY_CODE, GAMES, LOTTO_MATIK, OFFICIAL_TABLE, BACKUP_PAGE, Draw, Results,
    NextData, data_dir, now_ph, get_html, validate, game_code, parse_date,
    parse_slot, parse_pcso, parse_backup, log, as_money, as_winners,
)

TRIBUNE = "https://tribune.net.ph/lotto-results/"
LOTTO_TAYO = "https://raw.githubusercontent.com/kimken147/pcso-results-data/main/data/"
ARCHIVE_FILES = {"2DL": "ez2", "3DL": "swertres", "4DL": "4d", "6DL": "6d", "LOTTO42": "6-42", "ML45": "6-45", "SL49": "6-49", "GL55": "6-55", "UL58": "6-58"}
EARLY_SOURCE = "Lotto Tayo (preliminary)"
LOOKBACK = 14
CACHE_FILE = "published_history_v2.json"


@dataclass
class BoardResults:
    today: Results
    previous: dict
    history: dict


def draw_key(draw):
    return (draw.date, draw.game, draw.slot)


def official_rows(html, expected_kind=None, expected_value=None):
    parser = NextData()
    parser.feed(html)
    props = json.loads("".join(parser.parts))["props"]["pageProps"]
    if props.get("notFound"):
        return []
    if expected_kind and (props.get("kind") != expected_kind or
                          props.get("date" if expected_kind == "day" else "month") != expected_value):
        raise ValueError("Unexpected LottoMatik archive date")
    data = props.get("draws" if expected_kind else "latestResults")
    if not isinstance(data, list):
        raise ValueError("LottoMatik result list unavailable")
    draws = []
    for row in data:
        if not isinstance(row, dict):
            continue
        try:
            day = date.fromisoformat(parse_date(row.get("drawDate")))
            code = game_code(row.get("lottery"))
            slot = parse_slot(row.get("drawTime"))
            draw = validate(code, day.isoformat(), slot, row.get("result"),
                            row.get("jackpot"), row.get("totalWinners"), day)
        except (TypeError, ValueError):
            continue
        if draw:
            draws.append(replace(draw, source="PCSO LottoMatik"))
    return draws


def archive_rows(raw, wanted_days, preliminary=False, expected_code=None):
    """Parse Lotto Tayo's dated PCSO archive or its separately labeled early feed."""
    payload = json.loads(raw)
    rows = payload.get("draws")
    if not isinstance(rows, list):
        raise ValueError("Lotto Tayo draw list unavailable")
    codes = {name: code for code, name in ARCHIVE_FILES.items()}
    results = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        code = codes.get(row.get("game") or payload.get("game"))
        if code not in BY_CODE or (expected_code and code != expected_code):
            continue
        if preliminary and code not in ("2DL", "3DL"):
            continue
        day_key = parse_date(row.get("date"))
        if day_key not in wanted_days:
            continue
        slot = parse_slot(row.get("time")) or ("21:00" if len(BY_CODE[code].slots) == 1 else None)
        draw = validate(code, day_key, slot, row.get("numbers"), row.get("jackpot"),
                        row.get("winners"), date.fromisoformat(day_key))
        if draw:
            results.append(replace(draw, source=EARLY_SOURCE if preliminary else "Lotto Tayo (PCSO archive)"))
    return results


def tribune_rows(html, wanted):
    # Each result section and heading carries its game and calendar date.
    sections = re.finditer(r'<section\b[^>]*class="lotto-game-section"[^>]*>(.*?)</section>', html, re.S)
    draws = []
    aliases = {"3d swertres": "3DL", "2d ez2": "2DL"}
    expected_date = f"{wanted:%B} {wanted.day} {wanted.year}"
    date_verified = False
    for section in sections:
        body = section[1]
        heading = re.search(r'<h2\b[^>]*>(.*?)</h2>', body, re.S)
        if not heading:
            continue
        title = re.sub(r"<[^>]+>", "", heading[1])
        if f" Result {expected_date}" not in title:
            continue
        date_verified = True
        name = title.split(" Result ", 1)[0]
        code = aliases.get(name.lower()) or game_code(name)
        if code not in BY_CODE:
            continue
        for item in re.findall(r'<li\b[^>]*>(.*?)</li>', body, re.S):
            numbers = re.search(r'class="lotto-numbers"[^>]*aria-label="([\d, ]+)"', item)
            if not numbers:
                continue
            time_match = re.search(r'class="lotto-game-section__time"[^>]*>([^<]+)', item)
            slot = parse_slot(time_match[1]) if time_match else "21:00" if len(BY_CODE[code].slots) == 1 else None
            meta = re.search(r'class="lotto-game-section__meta"[^>]*>(.*?)</span>', item, re.S)
            detail = re.sub(r"<[^>]+>", "", meta[1]) if meta else ""
            amount = re.search(r"₱([\d,]+(?:\.\d+)?)", detail)
            winners = re.search(r"([\d,]+)\s+winner", detail)
            draw = validate(code, wanted.isoformat(), slot, numbers[1].split(","),
                            amount[1] if amount else None, winners[1] if winners else None, wanted)
            if draw:
                draws.append(replace(draw, source="Daily Tribune"))
    if not date_verified:
        # Before a draw, an explicitly dated daily page can legitimately be empty.
        if f"Lotto Result {expected_date}" not in html:
            raise ValueError("Tribune result date missing")
    return draws


def scheduled(day, current):
    return {(day.isoformat(), g.code, slot) for g in GAMES if day.weekday() in g.days
            for slot in g.slots if day < current.date() or
            (day == current.date() and time.fromisoformat(slot) <= current.time())}


def select_previous(history, day):
    latest = {}
    for draw in history.values():
        if draw.date < day.isoformat():
            old = latest.get(draw.key)
            if old is None or draw.date > old.date:
                latest[draw.key] = draw
    return latest


def is_published(draw, current):
    return (draw.date < current.date().isoformat() or
            (draw.date == current.date().isoformat() and time.fromisoformat(draw.slot) <= current.time()))


def load_history(current):
    try:
        rows = json.loads((data_dir() / CACHE_FILE).read_text(encoding="utf-8"))
        result = {}
        for row in rows:
            day = date.fromisoformat(row["date"])
            if day < current.date() - timedelta(days=LOOKBACK):
                continue
            draw = validate(row["game"], row["date"], row["slot"], row["numbers"],
                            row.get("jackpot"), row.get("winners"), day)
            if draw and is_published(draw, current):
                draw = replace(draw, source=row.get("source", "Saved result"))
                result[draw_key(draw)] = draw
        return result
    except (OSError, ValueError, TypeError, KeyError):
        return {}


def save_history(history):
    try:
        target = data_dir() / CACHE_FILE
        temp = target.with_suffix(".tmp")
        temp.write_text(json.dumps([asdict(d) for d in history.values()]), encoding="utf-8")
        temp.replace(target)
    except OSError as exc:
        log(f"History save failed: {exc}")


def merge_same_draw(old, new):
    # Jackpot games accept the same six numbers in any order. Digit order matters.
    equal = old.numbers == new.numbers
    if BY_CODE[old.game].maximum >= 42:
        equal = set(old.numbers) == set(new.numbers)
    if not equal:
        return None
    return replace(old, jackpot=old.jackpot if old.jackpot is not None else new.jackpot,
                   winners=old.winners if old.winners is not None else new.winners)


def collect_official(groups, current):
    draws, conflicts = {}, set()
    for rows in groups:
        for draw in rows:
            if not is_published(draw, current):
                continue
            key = draw_key(draw)
            if key in conflicts:
                continue
            old = draws.get(key)
            value = merge_same_draw(old, draw) if old else draw
            if value is None:
                draws.pop(key, None)
                conflicts.add(key)
            else:
                draws[key] = value
    return draws, conflicts


def fetch_group(specs):
    rows = []
    reached = 0
    with ThreadPoolExecutor(max_workers=6) as pool:
        futures = [pool.submit(lambda url=url, parser=parser: parser(get_html(url))) for url, parser in specs]
        for (url, _), future in zip(specs, futures):
            try:
                group = future.result()
                rows.append(group)
                reached += 1
                log(f"{url}: {len(group)} valid draws")
            except Exception as exc:
                log(f"{url}: {exc!r}")
    return rows, reached


def fetch_board(wanted):
    current = now_ph()
    days = [wanted - timedelta(days=i) for i in range(LOOKBACK + 1)]
    months = sorted({d.strftime("%Y-%m") for d in days}, reverse=True)
    cached = load_history(current)
    specs = [
        (f"{LOTTO_MATIK}/{wanted}", lambda html: official_rows(html, "day", str(wanted))),
        (LOTTO_MATIK, official_rows),
    ]
    for month in months:
        specs.append((f"{LOTTO_MATIK}/{month.replace('-', '/')}",
                      lambda html, m=month: official_rows(html, "month", m)))

    def legacy(html):
        return [replace(draw, source="PCSO results table") for day in days for draw in parse_pcso(html, day)]

    specs.append((OFFICIAL_TABLE, legacy))
    groups, reached = fetch_group(specs)
    official, conflicts = collect_official(groups, current)
    history = dict(cached)
    for key in conflicts:
        history.pop(key, None)
    history.update(official)

    # Check the nearest expected prior draw for every game/slot and today's due draws.
    targets = scheduled(wanted, current)
    prior = set()
    for game in GAMES:
        day = next(d for d in days[1:] if d.weekday() in game.days)
        prior.update((str(day), game.code, slot) for slot in game.slots)
    targets |= prior
    missing = {key for key in targets if key not in history and key not in conflicts}
    incomplete = {key for key in targets if key in history and
                  (history[key].jackpot is None or history[key].winners is None)}
    # Official archive data fills gaps in the PCSO site and supersedes early results.
    archive_codes = {key[1] for key in missing | incomplete} | {
        key[1] for key in targets if key in history and history[key].source == EARLY_SOURCE
    }
    day_keys = {str(day) for day in days}
    archive_specs = [(LOTTO_TAYO + "results/" + ARCHIVE_FILES[code] + ".json",
                      lambda raw, c=code: archive_rows(raw, day_keys, expected_code=c))
                     for code in sorted(archive_codes)]
    archive_groups, archive_reached = fetch_group(archive_specs) if archive_specs else ([], 0)
    archive, _ = collect_official(archive_groups, current)
    for key, draw in archive.items():
        if key in conflicts:
            continue
        old = history.get(key)
        if old is None or old.source == EARLY_SOURCE:
            history[key] = draw
        else:
            merged = merge_same_draw(old, draw)
            if merged:
                history[key] = merged

    missing = {key for key in targets if key not in history and key not in conflicts}
    incomplete = {key for key in targets if key in history and
                  history[key].source != EARLY_SOURCE and
                  (history[key].jackpot is None or history[key].winners is None)}
    needed = {date.fromisoformat(key[0]) for key in missing | incomplete}

    backup_specs = []
    for day in sorted(needed, reverse=True):
        slug = f"{day:%B}".lower() + f"-{day.day}-{day.year}"
        backup_specs.extend([
            (TRIBUNE + slug, lambda html, d=day: tribune_rows(html, d)),
            (BACKUP_PAGE.format(month=day.strftime("%B").lower(), day=day.day, year=day.year),
             lambda html, d=day: [replace(draw, source="GMA News") for draw in parse_backup(html, d)]),
        ])
    backups, backup_reached = fetch_group(backup_specs) if backup_specs else ([], 0)
    backup, backup_conflicts = collect_official(backups, current)
    for key in backup_conflicts:
        if key not in official:
            history.pop(key, None)
            conflicts.add(key)
    for key, draw in backup.items():
        if key in conflicts:
            continue
        if key in history:
            value = merge_same_draw(history[key], draw)
            if value:
                history[key] = value
            elif key not in official and key not in cached:
                history.pop(key, None)
                conflicts.add(key)
        else:
            history[key] = draw

    # The early 2D/3D feed is available before the PCSO evening batch. Its
    # numbers stay explicitly preliminary until an official result replaces them.
    early_groups, early_reached = fetch_group([
        (LOTTO_TAYO + "pending.json", lambda raw: archive_rows(raw, {str(wanted)}, preliminary=True))
    ])
    early, _ = collect_official(early_groups, current)
    for key, draw in early.items():
        if key not in conflicts and (key not in history or history[key].source == EARLY_SOURCE):
            history[key] = draw

    history = {key: d for key, d in history.items() if days[-1].isoformat() <= d.date <= wanted.isoformat()}
    save_history(history)
    today = {d.key: d for d in history.values() if d.date == wanted.isoformat() and is_published(d, current)}
    today_conflicts = {(game, slot) for day, game, slot in conflicts if day == str(wanted)}
    previous = select_previous(history, wanted)
    online = reached + archive_reached + backup_reached + early_reached > 0
    source = "PCSO + news backup" if any(d.source in ("GMA News", "Daily Tribune") for d in history.values()) else "PCSO LottoMatik"
    message = "Some published numbers conflict" if conflicts else ""
    return BoardResults(Results(wanted, today, today_conflicts, current, source, online, message), previous, history)
