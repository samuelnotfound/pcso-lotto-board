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
const EARLY_FEED = "https://raw.githubusercontent.com/kimken147/pcso-results-data/main/data/pending.json";
const EARLY_SOURCE = "Lotto Tayo (preliminary)";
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
let lastRenderedDay = "";
let lastRenderedMinute = "";
let requestRunning = false;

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
function normalize(payload) {
  if (!payload || !Array.isArray(payload.draws)) throw new Error("Invalid result feed");
  const today = dayKey();
  const seen = new Map();
  for (const d of payload.draws) if (validDraw(d, today)) seen.set([d.date, d.game, d.slot].join("|"), d);
  return {
    checkedAt: typeof payload.checkedAt === "string" ? payload.checkedAt : null,
    online: payload.online === true,
    draws: Array.from(seen.values()).sort((a,b) => b.date.localeCompare(a.date)),
    conflicts: Array.isArray(payload.conflicts) ? payload.conflicts : []
  };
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
function winners(value) {
  return Number.isInteger(value) && value >= 0 ? value.toLocaleString("en-PH") : "—";
}
function countdownText(drawAt, now = Date.now()) {
  const seconds = Math.max(0, Math.ceil((drawAt - now) / 1000));
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, "0")).join(":");
}
function logo(game) {
  const box = element("div", "logo-box");
  const img = element("img");
  img.src = "assets/logo_" + game.code + ".png";
  img.alt = game.label;
  box.append(img, element("span","schedule",game.days.length === 7 ? "EVERY DAY" : game.days.map(i => ["SUN","MON","TUE","WED","THU","FRI","SAT"][i]).join(" · ")));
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
  const card = element("article","card multiple");
  card.append(logo(game));
  const content = element("div","daily-content");
  const grid = element("div","draws multi today-draws");
  const history = element("div","draws multi previous-draws");
  for (const [index, slot] of game.slots.entries()) {
    const [state, previous] = states[index];
    const draw = state.draw;
    const column = element("div","draw");
    column.append(element("strong","draw-time",slotLabel(slot)));
    if (state.drawAt) {
      const timer = element("strong","draw-countdown",countdownText(state.drawAt));
      timer.dataset.drawAt = String(state.drawAt);
      column.append(timer, element("span","ball-status",state.message));
    } else column.append(balls(game,draw,true));
    if (draw) {
      if (draw.jackpot != null || draw.winners != null) column.append(element("div","prize",money(draw.jackpot) + " · " + winners(draw.winners) + " WINNERS"));
      const tag = sourceTag(draw);
      if (tag) column.append(tag);
    } else if (!state.drawAt) column.append(element("span","ball-status",state.message));
    grid.append(column);
    const previousColumn = element("div","draw previous-draw");
    previousColumn.setAttribute("aria-label", "Yesterday's " + slotLabel(slot) + " result");
    const previousNumbers = element("strong","previous-combination",previous.draw ? previous.draw.numbers.join(" – ") : "—");
    previousNumbers.setAttribute("aria-label", previous.draw ? "Winning numbers " + previous.draw.numbers.join(", ") : "Result unavailable");
    previousColumn.append(element("span","previous-time",slotLabel(slot)), previousNumbers);
    history.append(previousColumn);
  }
  const previousSection = element("div","previous-section");
  const previousHeading = element("div","previous-date");
  previousHeading.append(element("strong","","YESTERDAY"),element("span","",displayDate(previousDay)));
  previousSection.append(previousHeading, history);
  const todayHeading = element("div","today-date");
  todayHeading.append(element("strong","","TODAY"),element("span","",displayDate(day)));
  content.append(todayHeading, grid, previousSection);
  card.append(content);
  return card;
}
function singleCard(game) {
  const draw = data.draws.find(d => d.game === game.code && d.slot === game.slots[0]);
  const card = element("article","card");
  card.append(logo(game));
  const content = element("div","single-draw");
  const main = element("div","draw");
  main.append(balls(game,draw,false));
  if (draw) main.append(element("div","prize","FIRST PRIZE " + money(draw.jackpot)));
  else main.append(element("span","ball-status","Awaiting published result"));
  const meta = element("div","meta");
  meta.append(element("small","","WINNERS"),element("strong","",draw ? winners(draw.winners) : "—"),
    element("span","actual-date",draw ? displayDate(draw.date) : "—"));
  const tag = sourceTag(draw);
  if (tag) meta.append(tag);
  content.append(main,meta);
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
    } else daily.replaceChildren(...cards, ...GAMES.slice(2,4).map(singleCard));
    render.lastDaily = dailyKey;
  }
  const latest = JSON.stringify(GAMES.slice(2).map(g => data.draws.find(d => d.game === g.code)));
  if (latest !== render.lastLatest) {
    daily.children[2].replaceWith(singleCard(GAMES[2]));
    daily.children[3].replaceWith(singleCard(GAMES[3]));
    $("jackpot-games").replaceChildren(...GAMES.slice(4).map(singleCard));
    render.lastLatest = latest;
  }
  updateStatus();
}
function updateStatus() {
  if (!data.checkedAt) {
    $("status").textContent = fetchFailed ? "Unable to retrieve results" : "Connecting to result feed…";
    return;
  }
  const checked = new Date(data.checkedAt);
  const valid = !Number.isNaN(checked.getTime());
  const when = valid ? clockFormatter.format(checked) + " · " + displayDate(dayKey(checked)) : "—";
  const age = valid ? Date.now() - checked.getTime() : Infinity;
  $("status").textContent = (fetchFailed || !data.online ? "Saved results · " : age > 90*60000 ? "Updates delayed · " : "") + "Last checked " + when;
}
async function refresh() {
  if (requestRunning) return;
  requestRunning = true;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const json = async url => {
      const response = await fetch(url + "?v=" + Date.now(), { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error("Feed " + response.status);
      return response.json();
    };
    const [snapshot, early] = await Promise.allSettled([json("results.json").then(normalize), json(EARLY_FEED)]);
    const retained = data.draws.filter(d => d.source === EARLY_SOURCE && d.date === dayKey());
    fetchFailed = snapshot.status !== "fulfilled";
    if (!fetchFailed && (!data.checkedAt || !snapshot.value.checkedAt || snapshot.value.checkedAt >= data.checkedAt)) data = snapshot.value;
    const reports = early.status === "fulfilled" && Array.isArray(early.value.draws) ? early.value.draws : [];
    const preliminary = reports.map(d => ({ game: {ez2:"2DL",swertres:"3DL"}[d.game], date:d.date, slot:d.time, numbers:d.numbers, jackpot:null, winners:null, source:EARLY_SOURCE }));
    const key = d => [d.date,d.game,d.slot].join("|");
    const merged = new Map(data.draws.map(d => [key(d),d]));
    const blocked = new Set(data.conflicts.map(key));
    for (const d of [...retained,...preliminary]) {
      if (d.date !== dayKey() || !validDraw(d,dayKey()) || blocked.has(key(d))) continue;
      const existing = merged.get(key(d));
      if (!existing || existing.source === EARLY_SOURCE) merged.set(key(d),d);
    }
    data.draws = [...merged.values()].sort((a,b) => b.date.localeCompare(a.date));
    try { localStorage.setItem("pcso_results_v1",JSON.stringify(data)); } catch (_) {}
    render();
  } finally {
    clearTimeout(timeout);
    requestRunning = false;
  }
}
function tick() {
  const now = new Date();
  const day = dayKey(now);
  $("clock").textContent = clockFormatter.format(now);
  $("clock-date").textContent = displayDate(day,true);
  const minute = day + " " + timeFormatter.format(now);
  if (lastRenderedDay && day !== lastRenderedDay) refresh();
  if (minute !== lastRenderedMinute) { lastRenderedMinute = minute; render(); }
  lastRenderedDay = day;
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
try {
  const cached = localStorage.getItem("pcso_results_v1");
  if (cached) data = normalize(JSON.parse(cached));
} catch (_) {}
tick();
render();
refresh();
setInterval(tick, 200);
setInterval(refresh, REFRESH_MS);


