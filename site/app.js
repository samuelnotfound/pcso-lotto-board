"use strict";

const GAMES = [
  { code: "2DL", label: "2D Lotto", slots: ["14:00", "17:00", "21:00"], days: [0,1,2,3,4,5,6], count: 2, max: 31 },
  { code: "3DL", label: "3D Lotto", slots: ["14:00", "17:00", "21:00"], days: [0,1,2,3,4,5,6], count: 3, max: 9, digits: true },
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
const shortDate = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
const gameByCode = new Map(GAMES.map(g => [g.code, g]));
const $ = id => document.getElementById(id);
let data = { checkedAt: null, online: false, draws: [], conflicts: [] };
let fetchFailed = false;
let lastRenderedMinute = "";
let activePoll = null;
let nextPollAt = 0;
let nextHistoryAt = 0;
let lastCheckedAt = null;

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
  return (full ? longDate : shortDate).format(new Date(key + "T00:00:00Z")).toUpperCase();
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
  return game.max >= 42 ? a.numbers.every(n => b.numbers.includes(n)) : a.numbers.join("|") === b.numbers.join("|");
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
  const exact = data.draws.find(d => d.game === game.code && d.slot === slot && d.date === day);
  if (exact) return { draw: exact, message: "" };
  if (!game.days.includes(weekday(day))) {
    return { draw: null, notScheduled: true, message: day === dayKey() ? "No draw today" : "No draw yesterday" };
  }
  if (data.conflicts.some(c => c.date === day && c.game === game.code && c.slot === slot)) return { draw: null, message: "Checking conflicting result" };
  if (day === dayKey() && slot > timeFormatter.format(new Date())) {
    return { draw: null, drawAt: Date.parse(day + "T" + slot + ":00+08:00"), message: "Until draw" };
  }
  return { draw: null, message: fetchFailed ? "Result unavailable" : "Awaiting result" };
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
function drawTimer(drawAt) {
  const timer = element("strong","draw-countdown",countdownText(drawAt));
  timer.dataset.drawAt = String(drawAt);
  return timer;
}
function nextScheduledDay(game, day) {
  for (let offset = 1; offset <= 7; offset++) {
    const candidate = shiftDay(day,offset);
    if (game.days.includes(weekday(candidate))) return candidate;
  }
}
function logo(game, showSchedule = true) {
  const box = element("div", "logo-box");
  const img = element("img");
  img.src = "assets/logo_" + game.code + ".png";
  img.alt = game.label;
  box.append(img);
  if (showSchedule) box.append(element("span","schedule",game.days.length === 7 ? "EVERY DAY" : game.days.map(i => ["SUN","MON","TUE","WED","THU","FRI","SAT"][i]).join(" · ")));
  return box;
}
function balls(game, draw, multi) {
  const row = element("div", "balls" + (multi ? " multi-ball" : ""));
  row.setAttribute("aria-label", draw ? "Winning numbers " + draw.numbers.join(", ") : "Result pending");
  const nums = draw ? draw.numbers : Array(game.count).fill("–");
  for (const n of nums) row.append(element("span", "ball" + (draw ? "" : " pending"), n));
  return row;
}
function sourceTag(draw) {
  if (draw && ["Daily Tribune","GMA News"].includes(draw.source)) return element("span","tag news","NEWS");
  return null;
}
function dailyCard(game, day, previousDay, states) {
  const card = element("article","card multiple available-today");
  card.dataset.game = game.code;
  const gameLogo = logo(game,false);
  const todayHeading = element("div","today-date");
  todayHeading.append(element("strong","available-label","DRAW TODAY"),element("span","",displayDate(day)));
  gameLogo.append(todayHeading);
  const grid = element("div","draws multi today-draws");
  const history = element("div","draws multi previous-draws");
  for (const [index, slot] of game.slots.entries()) {
    const [state, previous] = states[index];
    const draw = state.draw;
    const column = element("div","draw");
    column.append(element("strong","draw-time",slotLabel(slot)));
    if (state.drawAt) {
      column.append(drawTimer(state.drawAt), element("span","ball-status",state.message));
    } else column.append(balls(game,draw,true));
    if (draw) {
      if (draw.jackpot != null) column.append(element("div","prize",money(draw.jackpot)));
      const tag = sourceTag(draw);
      if (tag) column.append(tag);
    } else if (!state.drawAt) column.append(element("span","ball-status",state.message));
    grid.append(column);
    const previousColumn = element("div","draw previous-draw");
    previousColumn.setAttribute("aria-label", "Yesterday's " + slotLabel(slot) + " result");
    const previousNumbers = element("div","previous-combination");
    previousNumbers.setAttribute("aria-label", previous.draw ? "Winning numbers " + previous.draw.numbers.join(", ") : "Result unavailable");
    for (const number of previous.draw ? previous.draw.numbers : Array(game.count).fill("–")) {
      previousNumbers.append(element("span","previous-number",number));
    }
    previousColumn.append(element("span","previous-time",slotLabel(slot)), previousNumbers);
    history.append(previousColumn);
  }
  const previousSection = element("div","previous-section");
  const previousHeading = element("div","previous-date");
  previousHeading.append(element("strong","","YESTERDAY"),element("span","",displayDate(previousDay)));
  previousSection.append(previousHeading, history);
  card.append(gameLogo, grid, previousSection);
  return card;
}
function singleCard(game, day, state, previous) {
  const available = !state.notScheduled;
  const card = element("article","card single-game" + (available ? " available-today" : ""));
  card.dataset.game = game.code;
  card.append(logo(game,false));
  const content = element("div","single-game-content");
  const main = element("div","single-today");
  const label = element("div","single-schedule");
  if (available) {
    label.append(element("strong","available-label","DRAW TODAY"),element("span","",slotLabel(game.slots[0])));
    main.append(label);
    if (state.draw) {
      main.classList.add("has-result");
      const result = element("div","single-current-result");
      result.append(balls(game,state.draw,false));
      if (state.draw.jackpot != null) result.append(element("span","prize",money(state.draw.jackpot)));
      main.append(result);
    } else if (state.drawAt) main.append(drawTimer(state.drawAt));
    else main.append(element("strong","single-awaiting",state.message));
  } else {
    const next = nextScheduledDay(game,day);
    label.append(element("strong","next-label","NEXT DRAW"),element("span","",slotLabel(game.slots[0])));
    main.append(label,element("strong","next-date",displayDate(next)));
  }
  const last = element("div","single-history");
  const date = element("div","last-date");
  date.append(element("small","","LAST RESULT"),element("strong","",previous ? displayDate(previous.date) : "—"));
  const lastContent = element("div","last-content");
  lastContent.append(balls(game,previous,false));
  if (previous && previous.jackpot != null) lastContent.append(element("span","prize",money(previous.jackpot)));
  last.append(date,lastContent);
  content.append(main,last);
  card.append(content);
  return card;
}
function render() {
  const day = dayKey();
  const previousDay = shiftDay(day,-1);
  $("view-date").textContent = displayDate(day, true);
  const daily = $("daily-games");
  const dailyGames = GAMES.slice(0,2);
  const states = dailyGames.map(game => game.slots.map(slot => [findDraw(game,slot,day), findDraw(game,slot,previousDay)]));
  const dailyKey = JSON.stringify([day,states]);
  if (dailyKey !== render.lastDaily) {
    const cards = dailyGames.map((game,index) => dailyCard(game,day,previousDay,states[index]));
    if (daily.children.length === 4) {
      daily.children[0].replaceWith(cards[0]);
      daily.children[1].replaceWith(cards[1]);
    } else daily.replaceChildren(...cards);
    render.lastDaily = dailyKey;
  }
  const singles = GAMES.slice(2).map(game => ({game, state:findDraw(game,game.slots[0],day), previous:data.draws.find(d => d.game === game.code && d.date < day)}));
  const latest = JSON.stringify([day,singles]);
  if (latest !== render.lastLatest) {
    const availableFirst = (a,b) => Number(Boolean(a.state.notScheduled)) - Number(Boolean(b.state.notScheduled));
    const makeCard = ({game,state,previous}) => singleCard(game,day,state,previous);
    daily.replaceChildren(daily.children[0],daily.children[1],...singles.slice(0,2).sort(availableFirst).map(makeCard));
    $("jackpot-games").replaceChildren(...singles.slice(2).sort(availableFirst).map(makeCard));
    render.lastLatest = latest;
  }
  updateStatus();
}
function updateStatus() {
  const when = lastCheckedAt ? clockFormatter.format(lastCheckedAt) : null;
  $("status").textContent = when
    ? (fetchFailed ? "Retrying · " : "Auto update · ") + "Checked " + when
    : fetchFailed ? "Connection interrupted · Retrying…" : "Checking results…";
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
  $("clock").textContent = clockFormatter.format(now);
  $("clock-date").textContent = displayDate(day,true);
  const minute = day + " " + timeFormatter.format(now);
  if (now.getTime() >= nextPollAt) refresh();
  if (minute !== lastRenderedMinute) { lastRenderedMinute = minute; render(); }
  for (const timer of document.querySelectorAll(".draw-countdown")) {
    const remaining = countdownText(Number(timer.dataset.drawAt), now.getTime());
    if (timer.textContent !== remaining) timer.textContent = remaining;
  }
}
const fullscreen = $("fullscreen");
if (!document.fullscreenEnabled && !document.documentElement.webkitRequestFullscreen) fullscreen.hidden = true;
fullscreen.addEventListener("click", () => {
  const root = document.documentElement;
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else if (root.requestFullscreen) root.requestFullscreen().catch(() => {});
  else if (root.webkitRequestFullscreen) root.webkitRequestFullscreen();
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) { tick(); refresh(); } });
window.addEventListener("focus", () => { tick(); refresh(); });
window.addEventListener("pageshow", () => { tick(); refresh(); });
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


