"use strict";

const GAMES = [
  { code: "2DL", label: "2D Lotto", slots: ["14:00", "17:00", "21:00"], days: [0,1,2,3,4,5,6], count: 2, max: 31, fixedPrize: 4000 },
  { code: "3DL", label: "3D Lotto", slots: ["14:00", "17:00", "21:00"], days: [0,1,2,3,4,5,6], count: 3, max: 9, digits: true, fixedPrize: 4500 },
  { code: "4DL", label: "4D Lotto", slots: ["21:00"], days: [1,3,5], count: 4, max: 9, digits: true },
  { code: "6DL", label: "6D Lotto", slots: ["21:00"], days: [2,4,6], count: 6, max: 9, digits: true },
  { code: "LOTTO42", label: "Lotto 6/42", slots: ["21:00"], days: [2,4,6], count: 6, max: 42 },
  { code: "ML45", label: "Mega Lotto 6/45", slots: ["21:00"], days: [1,3,5], count: 6, max: 45 },
  { code: "SL49", label: "Super Lotto 6/49", slots: ["21:00"], days: [0,2,4], count: 6, max: 49 },
  { code: "GL55", label: "Grand Lotto 6/55", slots: ["21:00"], days: [1,3,6], count: 6, max: 55 },
  { code: "UL58", label: "Ultra Lotto 6/58", slots: ["21:00"], days: [0,2,5], count: 6, max: 58 }
];
const REFRESH_MS = 60000;
const HISTORY_REFRESH_MS = 10 * 60000;
const SOURCE_TIMEOUT_MS = 12000;
const LATEST_FEED = "https://lottotayo.ph/data/latest.json";
const EARLY_FEED = "https://raw.githubusercontent.com/kimken147/pcso-results-data/main/data/pending.json";
const HISTORY_FEED = "https://raw.githubusercontent.com/kimken147/pcso-results-data/main/data/results/";
const EARLY_SOURCE = "Lotto Tayo (preliminary)";
const ARCHIVE_SOURCE = "Lotto Tayo (PCSO archive)";
const SOURCE_GAMES = { ez2: "2DL", swertres: "3DL", "4d": "4DL", "6d": "6DL", "6-42": "LOTTO42", "6-45": "ML45", "6-49": "SL49", "6-55": "GL55", "6-58": "UL58" };
const TIMEZONE = "Asia/Manila";
const dayFormatter = new Intl.DateTimeFormat("en-GB", { timeZone: TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit" });
const clockFormatter = new Intl.DateTimeFormat("en-PH", { timeZone: TIMEZONE, hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true });
const timeFormatter = new Intl.DateTimeFormat("en-GB", { timeZone: TIMEZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const longDate = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const shortDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const gameByCode = new Map(GAMES.map(g => [g.code, g]));
const $ = id => document.getElementById(id);
let data = { checkedAt: null, online: false, draws: [], conflicts: [] };
let fetchFailed = false;
let lastRenderedMinute = "";
let activePoll = null;
let nextPollAt = 0;
let nextHistoryAt = 0;
let lastCheckedAt = null;
const MANUAL_KEY = "titay_manual_draws_v1";
let localDraws = readLocalDraws();
const showPrize = $("show-prize");
const showWinners = $("show-winners");
const displayKey = $("poster") ? "titay_poster_details" : "titay_board_details";
try {
  const settings = JSON.parse(localStorage.getItem(displayKey));
  showPrize.checked = settings?.prize !== false;
  showWinners.checked = settings?.winners !== false;
} catch {}
for (const option of [showPrize, showWinners]) {
  option.addEventListener("change", () => {
    try {
      localStorage.setItem(displayKey, JSON.stringify({prize: showPrize.checked, winners: showWinners.checked}));
    } catch {}
    render.lastDaily = render.lastLatest = null;
    render();
  });
}
const boardOptions = document.querySelector(".board-options");
if (boardOptions) {
  document.addEventListener("click", event => {
    if (!boardOptions.contains(event.target)) boardOptions.open = false;
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") boardOptions.open = false;
  });
}

// Keep operator entries separate so polling never promotes them to source data.
function manualDraws(rows) {
  const today = dayKey();
  const oldest = shiftDay(today, -14);
  const entries = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!validDraw(row, today) || row.date < oldest) continue;
    const game = gameByCode.get(row.game);
    if (!game.days.includes(weekday(row.date)) || shiftDay(row.date, 0) !== row.date) continue;
    const numbers = row.numbers.map(n => String(Number(n)).padStart(game.digits ? 1 : 2, "0"));
    const jackpot = game.fixedPrize ?? (Number.isFinite(row.jackpot) && row.jackpot > 0 ? row.jackpot : null);
    const winners = Number.isSafeInteger(row.winners) && row.winners >= 0 ? row.winners : null;
    entries.set(drawKey(row), {date: row.date, game: game.code, slot: row.slot, numbers, jackpot, winners, manual: true});
  }
  return entries;
}
function readLocalDraws() {
  try { return manualDraws(JSON.parse(localStorage.getItem(MANUAL_KEY))); }
  catch { return new Map(); }
}
function setLocalDraw(key, row) {
  const next = readLocalDraws();
  if (row) next.set(key, row);
  else next.delete(key);
  localStorage.setItem(MANUAL_KEY, JSON.stringify([...next.values()]));
  localDraws = manualDraws([...next.values()]);
  render();
}
window.addEventListener("storage", event => {
  if (event.key === MANUAL_KEY || event.key === null) {
    localDraws = readLocalDraws();
    render();
  }
});
function knownWinners(draw) {
  return Number.isInteger(draw?.winners) && !(draw.source === EARLY_SOURCE && draw.winners === 0);
}
function supplement(draw, entry) {
  if (!entry) return draw;
  if (!draw) return entry;
  if (!sameNumbers(draw, entry)) return draw;
  const jackpot = draw.jackpot ?? entry.jackpot;
  const winners = knownWinners(draw) ? draw.winners : entry.winners;
  if (jackpot === draw.jackpot && (winners == null || knownWinners(draw))) return draw;
  return {...draw, jackpot, winners, manual: true, source: "Manual details"};
}

function dayKey(date = new Date()) {
  const parts = Object.fromEntries(dayFormatter.formatToParts(date).map(p => [p.type, p.value]));
  return parts.year + "-" + parts.month + "-" + parts.day;
}
function shiftDay(key, delta) {
  const d = new Date(key + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}
function weekday(key) { return new Date(key + "T00:00:00Z").getUTCDay(); }
function displayDate(key, full = false) {
  return (full ? longDate : shortDate).format(new Date(key + "T00:00:00Z"));
}
function slotLabel(slot) {
  const hour = Number(slot.slice(0, 2));
  return (hour % 12 || 12) + " " + (hour < 12 ? "AM" : "PM");
}
function validDraw(d, today) {
  const g = d && gameByCode.get(d.game);
  if (!g || typeof d.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d.date) || d.date > today || !g.slots.includes(d.slot) || !Array.isArray(d.numbers) || d.numbers.length !== g.count) return false;
  if (d.date === today && d.slot > timeFormatter.format(new Date())) return false;
  const numbers = d.numbers.map(n => Number(n));
  return d.numbers.every(n => /^\d{1,2}$/.test(String(n))) &&
    numbers.every(n => Number.isInteger(n) && n >= (g.digits ? 0 : 1) && n <= g.max) &&
    (g.max < 42 || new Set(numbers).size === g.count);
}
function cleanDraw(draw) {
  // The LottoMatik page can publish winning numbers with a temporary zero prize.
  const jackpot = typeof draw.jackpot === "number" && Number.isFinite(draw.jackpot) && draw.jackpot > 0 ? draw.jackpot : null;
  const winners = Number.isInteger(draw.winners) && draw.winners >= 0 && (jackpot !== null || draw.winners > 0) ? draw.winners : null;
  return { ...draw, jackpot, winners };
}
function drawKey(draw) { return [draw.date, draw.game, draw.slot].join("|"); }
function normalize(payload) {
  if (!payload || !Array.isArray(payload.draws)) throw new Error("Invalid result feed");
  const today = dayKey();
  const seen = new Map();
  for (const d of payload.draws) if (validDraw(d, today)) seen.set(drawKey(d), cleanDraw(d));
  return {
    checkedAt: typeof payload.checkedAt === "string" ? payload.checkedAt : null,
    online: payload.online === true,
    draws: Array.from(seen.values()).sort((a,b) => b.date.localeCompare(a.date)),
    conflicts: Array.isArray(payload.conflicts) ? payload.conflicts : []
  };
}
function parseLottoTayo(payload, preliminary = false) {
  if (!payload || !Array.isArray(payload.draws)) throw new Error("Invalid Lotto Tayo feed");
  const today = dayKey();
  return payload.draws.filter(row => row && typeof row === "object").map(row => ({
    game: SOURCE_GAMES[row.game || payload.game], date: row.date, slot: row.time,
    numbers: row.numbers, jackpot: row.jackpot, winners: row.winners,
    source: preliminary || row.pending === true ? EARLY_SOURCE : ARCHIVE_SOURCE
  })).filter(draw => validDraw(draw,today)).map(cleanDraw);
}
function rank(draw) {
  if (draw.source === EARLY_SOURCE) return 0;
  if (draw.source === ARCHIVE_SOURCE) return 2;
  if (draw.source === "PCSO LottoMatik" || draw.source === "PCSO results table") return draw.jackpot != null ? 3 : 1;
  return 1;
}
function sameNumbers(a,b) {
  const game = gameByCode.get(a.game);
  const other = b.numbers.map(Number);
  return a.numbers.every((n,i) => game.max >= 42 ? other.includes(Number(n)) : Number(n) === other[i]);
}
function mergeDraws(incoming) {
  const today = dayKey();
  const oldest = shiftDay(today,-14);
  const blocked = new Set(data.conflicts.map(drawKey));
  const merged = new Map(data.draws.filter(d => d.date >= oldest && !blocked.has(drawKey(d))).map(d => [drawKey(d),d]));
  for (const draw of incoming) {
    const key = drawKey(draw);
    if (draw.date < oldest || blocked.has(key) || !validDraw(draw,today)) continue;
    const old = merged.get(key);
    if (!old) { merged.set(key,draw); continue; }
    const preferIncoming = rank(draw) >= rank(old);
    const preferred = preferIncoming ? draw : old;
    const alternate = preferIncoming ? old : draw;
    merged.set(key, sameNumbers(old,draw) ? {
      ...preferred,
      jackpot: preferred.jackpot ?? alternate.jackpot,
      winners: preferred.winners ?? alternate.winners
    } : preferred);
  }
  data.draws = [...merged.values()].sort((a,b) => b.date.localeCompare(a.date));
}
function applySnapshot(snapshot) {
  if (data.checkedAt && snapshot.checkedAt && snapshot.checkedAt < data.checkedAt) return;
  if (snapshot.online) data.conflicts = snapshot.conflicts;
  data.checkedAt = snapshot.checkedAt || data.checkedAt;
  data.online = snapshot.online;
  mergeDraws(snapshot.draws);
}
function digitHistoryNeeded() {
  const today = dayKey();
  const previous = shiftDay(today,-1);
  const time = timeFormatter.format(new Date());
  return GAMES.slice(0,2).some(game => game.slots.some(slot => {
    const old = data.draws.find(d => d.game === game.code && d.slot === slot && d.date === previous);
    const current = data.draws.find(d => d.game === game.code && d.slot === slot && d.date === today);
    return !old || (slot <= time && (!current || (time >= "21:00" && (current.jackpot == null || current.source === EARLY_SOURCE))));
  }));
}
function findDraw(game, slot, day) {
  const key = [day, game.code, slot].join("|");
  if (data.conflicts.some(c => drawKey(c) === key)) return { draw: null, message: "Checking conflicting result" };
  const source = data.draws.find(d => drawKey(d) === key);
  const exact = supplement(source, localDraws.get(key));
  if (exact) return { draw: exact, message: "" };
  if (!game.days.includes(weekday(day))) {
    return { draw: null, notScheduled: true, message: day === dayKey() ? "No draw today" : "No draw yesterday" };
  }
  if (day === dayKey() && slot > timeFormatter.format(new Date())) {
    return { draw: null, drawAt: Date.parse(day + "T" + slot + ":00+08:00"), message: "Until draw" };
  }
  return { draw: null, message: fetchFailed ? "Result unavailable" : "Awaiting result" };
}
function previousResult(game, day) {
  for (let offset = 1; offset <= 14; offset++) {
    const previous = findDraw(game, "21:00", shiftDay(day, -offset)).draw;
    if (previous) return previous;
  }
}
function element(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}
function money(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? "₱" + value.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—";
}
function countdownText(drawAt, now = Date.now()) {
  const seconds = Math.max(0, Math.ceil((drawAt - now) / 1000));
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, "0")).join(":");
}
function cutoffTimer(slot, drawAt) {
  const cutoff = drawAt - (slot === "21:00" ? 30 : 15) * 60000;
  const timer = element("strong", "draw-countdown");
  timer.dataset.cutoff = String(cutoff);
  timer.setAttribute("role", "timer");
  timer.title = "Cutoff at " + clockFormatter.format(cutoff) + " Philippine time";
  updateCutoff(timer, Date.now());
  return timer;
}
function updateCutoff(timer, now) {
  const cutoff = Number(timer.dataset.cutoff);
  const closed = now >= cutoff;
  const text = closed ? "Closed" : countdownText(cutoff, now);
  if (timer.textContent === text) return;
  timer.classList.toggle("closed", closed);
  timer.textContent = text;
  timer.setAttribute("aria-label", closed ? "Betting closed" : "Time until betting closes " + text);
}
function nextScheduledDay(game, day) {
  for (let offset = 1; offset <= 7; offset++) {
    const candidate = shiftDay(day,offset);
    if (game.days.includes(weekday(candidate))) return candidate;
  }
}
function logo(game) {
  const box = element("div", "logo-box");
  const img = element("img");
  img.src = "assets/logo_" + game.code + ".png";
  img.alt = game.label;
  box.append(img);
  if (game.max < 42) box.append(element("span", "exact-order", "In exact order"));
  return box;
}

function numbers(draw, {pendingCount = 0, previous = false} = {}) {
  const row = element("div", "balls " + (draw ? "has-numbers" : "empty"));
  if (draw) {
    if (draw.manual) {
      row.classList.add("manual");
      row.title = "Includes a manual entry while source data is pending";
    }
    row.setAttribute("aria-label", "Winning numbers " + draw.numbers.join(", "));
    if (draw.source === "Daily Tribune" || draw.source === "GMA News") row.title = draw.source;
    for (const n of draw.numbers) row.append(element("span", previous ? "previous-number" : "ball", n));
  } else {
    row.setAttribute("aria-label", pendingCount ? "Waiting for results" : "Result unavailable");
    for (let i = 0; i < pendingCount; i++) {
      const line = element("span", "number-slot");
      line.setAttribute("aria-hidden", "true");
      row.append(line);
    }
  }
  return row;
}

function drawHeading(slot, drawAt) {
  const heading = element("div", "draw-heading");
  heading.append(element("strong", "draw-time", slotLabel(slot)));
  if (drawAt) heading.append(cutoffTimer(slot, drawAt));
  return heading;
}

function historyDetails(game, draw, sharedPrize) {
  if (!draw) return null;
  const details = element("div", "history-meta");
  if (showPrize.checked && draw.jackpot != null && draw.jackpot !== sharedPrize) {
    details.append(element("span", "history-prize", money(draw.jackpot)));
  }
  if (showWinners.checked && knownWinners(draw)) {
    const count = draw.winners.toLocaleString("en-PH");
    const label = (game.max >= 42 ? " jackpot winner" : " winner") +
      (draw.winners === 1 ? "" : "s");
    details.append(element("span", "history-winners", count + label));
  }
  return details.children.length ? details : null;
}

function dailyCard(game, previousDay, states) {
  const card = element("article", "card multiple available-today");
  card.dataset.game = game.code;
  const gameLogo = logo(game);
  // Group the fixed prize only when all the reported amounts agree.
  const sharedPrize = states.every(pair => pair.every(({draw}) =>
    draw?.jackpot == null || draw.jackpot === game.fixedPrize
  )) ? game.fixedPrize : null;
  if (showPrize.checked && sharedPrize) {
    const label = element("strong", "fixed-prize", money(sharedPrize).replace(/\.00$/, ""));
    gameLogo.insertBefore(label, gameLogo.querySelector(".exact-order"));
  }
  const todayLabel = element("strong", "available-label", "TODAY");
  const grid = element("div", "today-draws");
  const history = element("div", "previous-draws");
  for (const [index, slot] of game.slots.entries()) {
    const [state, previous] = states[index];
    const column = element("div", "draw");
    column.setAttribute("aria-label", "Today at " + slotLabel(slot));
    column.append(numbers(state.draw, {pendingCount: game.count}));
    grid.append(column);

    const past = element("div", "previous-combination");
    past.setAttribute("aria-label", "Yesterday at " + slotLabel(slot));
    past.append(numbers(previous.draw, {previous: true}));
    const details = historyDetails(game, previous.draw, sharedPrize);
    if (details) past.append(details);
    history.append(past);
  }
  const previousSection = element("div", "previous-section");
  const previousHeading = element("div", "previous-date");
  previousHeading.append(element("strong", "", "Yesterday"), element("span", "", displayDate(previousDay)));
  previousSection.append(previousHeading, history);
  card.append(gameLogo, todayLabel, grid, previousSection);
  return card;
}

function singleResult(game, draw, current) {
  const row = element("div", current ? "single-today" : "single-history");
  if (current) {
    row.append(element("strong", "available-label", "TODAY"));
  } else {
    const date = element("div", "last-date");
    date.append(element("span", "", "Last draw"), element("strong", "", draw ? displayDate(draw.date) : ""));
    row.append(date);
  }
  const result = element("div", current ? "single-current-result" : "last-content");
  result.append(numbers(draw, {pendingCount: current ? game.count : 0}));
  if (!current) {
    const details = historyDetails(game, draw);
    if (details) result.append(details);
  }
  row.append(result);
  return row;
}

function singleCard({game, state, previous}, day) {
  const card = element("article", "card single-game" + (state.notScheduled ? "" : " available-today"));
  card.dataset.game = game.code;
  card.style.setProperty("--number-count", game.count);
  const gameLogo = logo(game);
  const content = element("div", "single-game-content");
  if (state.notScheduled) {
    const next = nextScheduledDay(game, day);
    gameLogo.append(element("span", "next-date", "Next " + displayDate(next)));
  } else {
    content.append(singleResult(game, state.draw, true));
  }
  content.append(singleResult(game, previous, false));
  card.append(gameLogo, content);
  return card;
}

function render() {
  if (!$("daily-games")) {
    document.dispatchEvent(new Event("lotto-results-updated"));
    return;
  }
  const day = dayKey();
  const previousDay = shiftDay(day, -1);
  const dailyGames = GAMES.slice(0, 2);
  const states = dailyGames.map(game => game.slots.map(slot => [findDraw(game, slot, day), findDraw(game, slot, previousDay)]));
  const dailyKey = JSON.stringify([day, states]);
  if (dailyKey !== render.lastDaily) {
    const headings = dailyGames[0].slots.map((slot, index) => drawHeading(slot, states[0][index][0].drawAt));
    $("draw-times").replaceChildren(...headings);
    $("daily-games").replaceChildren(...dailyGames.map((game, index) => dailyCard(game, previousDay, states[index])));
    render.lastDaily = dailyKey;
  }

  const singles = GAMES.slice(2).map(game => ({
    game,
    state: findDraw(game, game.slots[0], day),
    previous: previousResult(game, day)
  }));
  const latest = JSON.stringify([day, singles]);
  if (latest !== render.lastLatest) {
    const availableFirst = (a, b) => Number(Boolean(a.state.notScheduled)) - Number(Boolean(b.state.notScheduled));
    const makeCard = entry => singleCard(entry, day);
    const jackpots = singles.slice(2).sort(availableFirst);
    $("digit-games").replaceChildren(...singles.slice(0, 2).sort(availableFirst).map(makeCard));
    const digit = singles.slice(0, 2).find(entry => !entry.state.notScheduled);
    $("digit-time").replaceChildren(...(digit ? [drawHeading("21:00", digit.state.drawAt)] : []));
    $("jackpot-time").replaceChildren(drawHeading(jackpots[0].game.slots[0], jackpots[0].state.drawAt));
    $("jackpot-games").replaceChildren(...jackpots.map(makeCard));
    render.lastLatest = latest;
  }
  updateStatus();
}
function updateStatus() {
  const when = lastCheckedAt ? clockFormatter.format(lastCheckedAt) : null;
  const manual = document.querySelector(".balls.manual") ? "Includes manual results · " : "";
  $("status").textContent = manual + (when
    ? (fetchFailed ? "Retrying · " : "Auto update · ") + "Checked " + when
    : fetchFailed ? "Connection interrupted · Retrying…" : "Checking results…");
}
async function refresh() {
  const now = Date.now();
  if (now < nextPollAt) return;
  // A suspended TV browser can leave a network request hanging. Give every new
  // polling cycle its own controller so that the next cycle can recover.
  if (activePoll) activePoll.abort();
  const poll = new AbortController();
  activePoll = poll;
  nextPollAt = now + REFRESH_MS;
  let successes = 0;
  async function check(url, apply) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    poll.signal.addEventListener("abort",cancel,{once:true});
    const timeout = setTimeout(cancel,SOURCE_TIMEOUT_MS);
    try {
      const response = await fetch(url + (url.includes("?") ? "&" : "?") + "v=" + now, { cache: "no-store", signal:controller.signal });
      if (!response.ok) throw new Error("Feed " + response.status);
      const payload = await response.json();
      if (activePoll !== poll || poll.signal.aborted) return;
      apply(payload);
      successes++;
      lastCheckedAt = new Date();
      fetchFailed = false;
      try { localStorage.setItem("pcso_results_v1",JSON.stringify(data)); } catch (_) {}
      render();
    } catch (_) {
      // Other sources continue to update independently.
    } finally {
      clearTimeout(timeout);
      poll.signal.removeEventListener("abort",cancel);
    }
  }
  const checks = [
    check("results.json", raw => applySnapshot(normalize(raw))),
    check(LATEST_FEED, raw => mergeDraws(parseLottoTayo(raw))),
    check(EARLY_FEED, raw => mergeDraws(parseLottoTayo(raw,true)))
  ];
  if (now >= nextHistoryAt && digitHistoryNeeded()) {
    nextHistoryAt = now + HISTORY_REFRESH_MS;
    checks.push(...["ez2","swertres"].map(game => check(HISTORY_FEED + game + ".json",raw => mergeDraws(parseLottoTayo(raw)))));
  }
  await Promise.allSettled(checks);
  if (activePoll === poll) {
    activePoll = null;
    fetchFailed = successes === 0;
    render();
  }
}
function tick() {
  const now = new Date();
  const day = dayKey(now);
  const currentTime = clockFormatter.format(now);
  if ($("clock") && $("clock").textContent !== currentTime) $("clock").textContent = currentTime;
  const minute = day + " " + timeFormatter.format(now);
  if (now.getTime() >= nextPollAt) refresh();
  if (minute !== lastRenderedMinute) {
    lastRenderedMinute = minute;
    if ($("clock-date")) $("clock-date").textContent = displayDate(day, true);
    render();
  }
  for (const timer of document.querySelectorAll(".draw-countdown")) updateCutoff(timer, now.getTime());
}
const fullscreen = $("fullscreen");
if (fullscreen && !document.fullscreenEnabled && !document.documentElement.webkitRequestFullscreen) fullscreen.hidden = true;
fullscreen?.addEventListener("click", () => {
  const root = document.documentElement;
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else if (root.requestFullscreen) root.requestFullscreen().catch(() => {});
  else if (root.webkitRequestFullscreen) root.webkitRequestFullscreen();
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) { tick(); refresh(); } });
window.addEventListener("focus", () => { tick(); refresh(); });
window.addEventListener("pageshow", event => {
  if (event.persisted) {
    localDraws = readLocalDraws();
    render();
  }
  tick();
  refresh();
});
window.addEventListener("online", () => { tick(); refresh(); });
try {
  const cached = localStorage.getItem("pcso_results_v1");
  if (cached) data = normalize(JSON.parse(cached));
} catch (_) {}
tick();
render();
refresh();
setInterval(tick, 200);
setInterval(refresh, REFRESH_MS);


