"use strict";

const dateInput = $("draw-date");
const poster = $("poster");
const ctx = poster.getContext("2d");
const saveButton = $("download");
const shareButton = $("share");
const artwork = new Map();
const archiveChecks = new Map();
const archiveGame = Object.fromEntries(Object.entries(SOURCE_GAMES).map(([key, code]) => [code, key]));
const font = '"Barlow Semi Condensed", Arial, sans-serif';
const ink = "#32134c";
// Put Swertres above EZ2 on posters without changing the board or entry menu.
const posterGames = [gameByCode.get("3DL"), gameByCode.get("2DL"),
  ...GAMES.filter(game => game.code !== "2DL" && game.code !== "3DL")];
let imagesReady = false;

function selected(name) {
  return document.querySelector('input[name="' + name + '"]:checked').value;
}

function selection(schedule = GAMES) {
  const day = dateInput.value;
  const slot = selected("draw-time");
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= dateInput.min && day <= dateInput.max;
  const games = validDate ? schedule.filter(game => game.slots.includes(slot) && game.days.includes(weekday(day))) : [];
  return {
    day, slot, validDate,
    rows: games.map(game => {
      const conflict = data.conflicts.some(c => c.date === day && c.game === game.code && c.slot === slot);
      const draw = conflict ? null : findDraw(game, slot, day).draw;
      return { game, draw, conflict };
    })
  };
}

function loadArtwork(name, path) {
  return new Promise(resolve => {
    const image = new Image();
    image.onload = () => { artwork.set(name, image); resolve(); };
    image.onerror = resolve;
    image.src = path;
  });
}

function box(x, y, width, height, radius, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, radius);
  ctx.fill();
}

function print(value, x, y, size, color, options = {}) {
  ctx.font = (options.weight || 800) + " " + size + "px " + (options.family || font);
  ctx.fillStyle = color;
  ctx.textAlign = options.align || "left";
  ctx.textBaseline = "middle";
  if (options.centerDigits) {
    const metrics = ctx.measureText(value);
    y += (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;
  }
  ctx.fillText(value, x, y, options.maxWidth || 1000);
}

function imageIn(name, x, y, width, height) {
  const image = artwork.get(name);
  if (!image) return false;
  const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight);
  const w = image.naturalWidth * scale;
  const h = image.naturalHeight * scale;
  ctx.drawImage(image, x + (width - w) / 2, y + (height - h) / 2, w, h);
  return true;
}

function resultDetails(draw) {
  const prize = draw.jackpot != null ? money(draw.jackpot) : "Pending";
  // The early feed can use zero as a temporary placeholder.
  const winners = knownWinners(draw) ? draw.winners.toLocaleString("en-PH") : "Pending";
  const parts = [];
  if (showPrize.checked) parts.push("Prize " + prize);
  if (showWinners.checked) parts.push("Winners: " + winners);
  if (draw.manual) parts.push("Manual");
  return parts.join("   •   ");
}

// Draw the effects on the canvas so that downloaded and shared PNGs match the preview.
function gradient(x, y, endX, endY, ...colors) {
  const fill = ctx.createLinearGradient(x, y, endX, endY);
  colors.forEach((color, i) => fill.addColorStop(i / (colors.length - 1), color));
  return fill;
}

function raisedBox(x, y, width, height, radius, fill, depth, outline) {
  ctx.save();
  ctx.shadowColor = "#1b063b52";
  ctx.shadowBlur = depth * 2;
  ctx.shadowOffsetY = depth;
  box(x, y, width, height, radius, fill);
  ctx.restore();
  ctx.strokeStyle = outline;
  ctx.lineWidth = 2;
  ctx.stroke();
}

// Clip a pair of soft angled reflections to the glass surface.
function reflections(x, y, width, height, radius, opacity) {
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, radius);
  ctx.clip();
  ctx.translate(x, y);
  ctx.transform(1, 0, -.83, 1, 0, 0);
  ctx.globalAlpha = opacity;
  ctx.fillStyle = gradient(0, 0, 0, height, "#ffffff", "#ffffff18");
  ctx.fillRect(width * .63, 0, 100, height);
  ctx.fillRect(width * .75, 0, 34, height);
  ctx.restore();
}

// Space the lettering to keep the two lines of the wordmark the same width.
function lettering(text, x, y, width, size, color, tracking) {
  ctx.save();
  ctx.font = "900 " + size + 'px "Arial Black", ' + font;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  const advances = Array.from(text, c => ctx.measureText(c).width + tracking);
  ctx.translate(x, y);
  ctx.scale(width / (advances.reduce((sum, n) => sum + n, 0) - tracking), 1);
  ctx.fillStyle = color;
  for (let i = 0; i < text.length; i++) {
    const m = ctx.measureText(text[i]);
    ctx.fillText(text[i], 0, (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2);
    ctx.translate(advances[i], 0);
  }
  ctx.restore();
}

function drawHeader(day, slot, portrait, y) {
  const h = portrait ? 178 : 146;
  const mid = y + h / 2;
  const banner = gradient(36, y, 935, y + 300, "#6132a6", "#37196c", "#21103f", "#3d1b70");
  raisedBox(36, y, 1008, h, 32, banner, 6, "#ab78ed");
  reflections(36, y, 1008, h, 32, .09);
  const emblem = h * .77;
  imageIn("pcso", 143 - emblem / 2, mid - emblem / 2, emblem, emblem);
  box(242, mid - h * .3, 2, h * .6, 1, "#f7eaffd9");
  lettering("LOTTO", 281, mid - h * .105, 339, h * .49, "#fefbff", 1);
  lettering("DRAW RESULTS", 286, mid + h * .22, 330, h * .18, "#e2caff", 7);
  if (!imageIn("titay", 710, mid - 58, 300, 116)) {
    print("Titay QuickConnect", 860, mid, 34, "#fff", {align: "center", maxWidth: 300});
  }

  const timeY = y + h + (portrait ? 20 : 14);
  const timeH = portrait ? 82 : 68;
  const cy = timeY + timeH / 2;
  const band = gradient(36, 0, 1044, 0, "#773cc0", "#321763", "#241144", "#36195f", "#7037af");
  raisedBox(36, timeY, 1008, timeH, 26, band, 5, "#ac7fe5");
  box(38, timeY + 2, 1004, timeH - 4, 24, gradient(0, timeY, 0, cy, "#ffffff22", "#ffffff00"));
  ctx.save();
  ctx.lineWidth = 4;
  ctx.lineCap = "round";
  ctx.strokeStyle = "#eee0ff";
  ctx.beginPath();
  ctx.arc(111, cy, 20, 0, Math.PI * 2);
  ctx.moveTo(111, cy - 11);
  ctx.lineTo(111, cy);
  ctx.lineTo(120, cy + 6);
  ctx.stroke();
  ctx.restore();
  print(slotLabel(slot), 220, cy, 50, "#fff", {align: "center", centerDigits: true, maxWidth: 130});
  box(323, cy - 21, 2, 42, 1, "#c99df7");
  print(day ? displayDate(day, true) : "Choose a draw date", 682, cy, 38, "#fbf6ff", {
    family: '"Segoe UI", Arial, sans-serif', weight: 600, align: "center", centerDigits: true, maxWidth: 660
  });
  return timeY + timeH + (portrait ? 26 : 20);
}

function drawTile(x, y, width, height, number) {
  const radius = Math.min(width, height) * .22;
  if (number == null) {
    box(x, y, width, height, radius, gradient(x, y, x, y + height, "#dac9ef", "#f2eafa"));
    ctx.strokeStyle = "#c6afe0";
    ctx.lineWidth = 2;
    ctx.stroke();
    return;
  }
  const fill = gradient(x, y, x + width * .31, y + height, "#7942b8", "#50218b", "#33135f", "#210e46");
  raisedBox(x, y, width, height, radius, fill, height * .045, "#793eb4");
  ctx.save();
  ctx.clip();
  ctx.lineWidth = Math.max(3, height * .043);
  ctx.strokeStyle = gradient(x, y, x, y + height, "#f4deff9c", "#f4deff00", "#10002655");
  ctx.stroke();
  ctx.fillStyle = gradient(x, y, x, y + height * .56, "#ffffff20", "#ffffff03");
  ctx.beginPath();
  ctx.ellipse(x + width * .35, y, width * .86, height * .47, -.14, 0, 2 * Math.PI);
  ctx.fill();
  ctx.shadowColor = "#18033080";
  ctx.shadowOffsetY = height * .02;
  ctx.shadowBlur = height * .035;
  print(number, x + width / 2, y + height / 2, Math.min(height * .82, width * .78),
    "#fffcff", {align: "center", centerDigits: true, maxWidth: width * .86});
  ctx.restore();
}

function cardLayout(rows, height) {
  const x = 36, width = 1008;
  const logoWidth = height > 300 ? 258 : 226;
  // Size every row for the longest combination and the tallest visible caption.
  const columns = Math.max(...rows.map(row => row.game.count));
  const gap = Math.min(21, Math.max(12, height * .065));
  const maxWidth = (width - logoWidth - 52 - (columns - 1) * gap) / columns;
  const hasCaption = rows.some(({draw}) => !draw || resultDetails(draw));
  const captionHeight = hasCaption ? Math.min(84, height * .235) : 0;
  const tileHeight = Math.min(height > 300 ? 233 : 146, (height - captionHeight) * .78, maxWidth * 1.05);
  const tileWidth = Math.min(maxWidth, tileHeight * 1.06);
  return {x, width, height, logoWidth, gap, tileHeight, tileWidth, captionHeight};
}

function drawCard({game, draw, conflict}, y, layout) {
  const {x, width, height, logoWidth, gap, tileHeight, tileWidth, captionHeight} = layout;
  const radius = Math.min(32, height * .15);
  const split = x + logoWidth;
  const bodyWidth = width - logoWidth;
  const right = x + width - 26;
  const caption = draw ? resultDetails(draw) : conflict ? "Result under review" : "Awaiting result";
  const stripHeight = caption ? captionHeight : 0;
  const stripY = y + height - stripHeight;
  const fill = gradient(x, y, x + width, y + height, "#fffaff", "#f1e4ff", "#dbc4fa", "#edddff");
  raisedBox(x, y, width, height, radius, fill, 6, "#c497fa");
  reflections(x, y, width, height, radius, .25);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x + 1, y + 1, width - 2, height - 2, radius - 1);
  ctx.clip();
  if (caption) {
    ctx.fillStyle = gradient(split, 0, split + 92, 0, "#5e309500", "#5e30951a");
    ctx.fillRect(split, stripY, bodyWidth, stripHeight);
    box(split, stripY, bodyWidth, 1, 0, gradient(split, 0, split + 92, 0, "#7649aa00", "#7649aa34"));
  }
  ctx.restore();

  const orderHeight = game.max < 42 ? Math.min(43, height * .17) : 0;
  const logoHeight = Math.min((logoWidth - 32) * .65, height * .84 - orderHeight);
  const logoY = y + (height - logoHeight - orderHeight) / 2;
  ctx.save();
  ctx.globalCompositeOperation = "multiply";
  if (!imageIn(game.code, x + 16, logoY, logoWidth - 32, logoHeight)) {
    print(game.label, x + logoWidth / 2, logoY + logoHeight / 2, 32, ink, {
      align: "center", maxWidth: logoWidth - 22
    });
  }
  ctx.restore();
  if (orderHeight) {
    print("IN EXACT ORDER", x + logoWidth / 2, logoY + logoHeight + orderHeight * .5,
      Math.min(26, orderHeight * .76), ink, {align: "center", centerDigits: true, maxWidth: logoWidth - 42});
  }

  // Short combinations share the same rightmost columns. Keep the original draw order.
  const tileY = y + (height - stripHeight - tileHeight) / 2;
  const numberX = right - tileWidth * game.count - gap * (game.count - 1);
  for (let i = 0; i < game.count; i++) {
    const number = draw ? String(draw.numbers[i]).padStart(game.digits ? 1 : 2, "0") : null;
    drawTile(numberX + i * (tileWidth + gap), tileY, tileWidth, tileHeight, number);
  }
  if (!caption) return;
  print(caption, right, stripY + stripHeight / 2, Math.min(39, stripHeight * .68),
    draw ? "#2b1247" : "#604179", {
      family: '"Segoe UI", Arial, sans-serif', weight: 700, align: "right", centerDigits: true, maxWidth: bodyWidth - 52
    });
}

function drawFooter(y) {
  for (const side of [0, 1]) {
    ctx.save();
    ctx.translate(side * 1080, y);
    if (side) ctx.scale(-1, 1);
    ctx.scale(.75, .75);
    for (let i = 0; i < 5; i++) {
      for (let j = -1; j <= 1; j++) {
        if ((i + j) % 2) continue;
        ctx.globalAlpha = .68 - i * .12;
        ctx.fillStyle = "#9460da";
        ctx.fillRect(i * 20, j * 20 - 10, 20, 20);
      }
    }
    ctx.restore();
  }
}

// Keep only background artwork behind Story profile and reply controls.
function storyEdges() {
  for (const bottom of [false, true]) {
    ctx.save();
    if (bottom) {
      ctx.translate(poster.width, poster.height);
      ctx.rotate(Math.PI);
    }
    const glow = ctx.createRadialGradient(170, -120, 0, 170, -120, 650);
    glow.addColorStop(0, "#8447d68a");
    glow.addColorStop(1, "#6022ab00");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, 1080, 540);
    ctx.fillStyle = gradient(0, 0, 0, 320, "#9263eb32", "#7330ca00");
    ctx.beginPath();
    ctx.moveTo(0, 100);
    ctx.bezierCurveTo(400, 300, 670, -45, 1080, 75);
    ctx.lineTo(1080, 158);
    ctx.bezierCurveTo(740, 14, 300, 360, 0, 165);
    ctx.fill();
    ctx.restore();
  }
}

function renderPoster() {
  const {day, slot, rows, validDate} = selection(posterGames);
  const height = Number(selected("poster-size"));
  const published = rows.filter(row => row.draw).length;
  if (poster.height !== height) poster.height = height;
  $("image-size").textContent = "1080 × " + height + " px";
  const portrait = height > 1080;
  const story = height === 1920;
  poster.closest(".preview").classList.toggle("story", story);
  ctx.fillStyle = gradient(0, 0, 620, height, "#21103e", "#130925", "#2c1150", "#140a2a");
  ctx.fillRect(0, 0, 1080, height);
  reflections(0, 0, 1080, height, 0, .06);
  if (story) storyEdges();
  const top = drawHeader(validDate ? day : null, slot, portrait, story ? 250 : portrait ? 36 : 26);
  const bottom = height - (story ? 310 : portrait ? 64 : 54);
  const gap = rows.length <= 2 ? 24 : portrait ? 18 : 13;
  const cardHeight = (bottom - top - gap * Math.max(0, rows.length - 1)) / Math.max(1, rows.length);
  if (rows.length) {
    const layout = cardLayout(rows, cardHeight);
    rows.forEach((row, i) => drawCard(row, top + i * (cardHeight + gap), layout));
  } else {
    box(36, top, 1008, bottom - top, 28, "#faf5ff");
    print("Select a valid draw date", 540, (top + bottom) / 2, 40, ink, {align: "center"});
  }
  drawFooter(story ? bottom + 62 : (bottom + height) / 2);

  const incompleteDetails = rows.some(row => row.draw &&
    ((showPrize.checked && row.draw.jackpot == null) || (showWinners.checked && !knownWinners(row.draw))));
  const status = $("draw-status");
  status.className = "status" + (published && published === rows.length ? " ready" : "");
  status.textContent = !validDate ? "Select a draw date within the available history."
    : !published ? "No published numbers available for this draw yet."
    : published === rows.length ? (incompleteDetails
      ? "All winning numbers available. Some details are pending."
      : "All " + published + " results available. Ready to download.")
    : published + " of " + rows.length + " results available. The poster identifies pending draws.";
  saveButton.disabled = shareButton.disabled = !imagesReady || !published;
  if (rows.some(row => row.draw?.manual)) status.textContent += " Includes manual entries.";
  poster.setAttribute("aria-label", "Lotto results for " + (validDate ? displayDate(day, true) : "selected day") +
    " at " + slotLabel(slot) + ". " + rows.map(({game, draw}) => game.label + ": " +
      (draw ? [draw.numbers.join(" "), resultDetails(draw)].filter(Boolean).join(", ") : "awaiting result")).join("; "));
  document.dispatchEvent(new Event("poster-updated"));
}

async function loadSelectedHistory(force = false) {
  const {day, rows} = selection();
  if (!day || day === dayKey()) return;
  const missing = rows.filter(row => !row.draw || row.draw.manual);
  await Promise.allSettled(missing.map(async ({game}) => {
    const now = Date.now();
    const last = archiveChecks.get(game.code);
    if (!force && last && now - last < HISTORY_REFRESH_MS) return;
    archiveChecks.set(game.code, now);
    const response = await fetch(HISTORY_FEED + archiveGame[game.code] + ".json", {
      cache: "no-store", signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS)
    });
    if (!response.ok) throw new Error("History unavailable");
    mergeDraws(parseLottoTayo(await response.json()));
    renderPoster();
  }));
}

function posterFile() {
  const {day, slot} = selection();
  const base64 = poster.toDataURL("image/png").split(",")[1];
  const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  const suffix = poster.height === 1920 ? "-Story" : "";
  return new File([bytes], "Titay-Lotto-" + day + "-" + slotLabel(slot).replace(" ", "") + suffix + ".png", {
    type: "image/png"
  });
}

function download() {
  const file = posterFile();
  const url = URL.createObjectURL(file);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = file.name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

dateInput.max = dayKey();
dateInput.min = shiftDay(dateInput.max, -14);
dateInput.value = dateInput.max;
const currentTime = timeFormatter.format(new Date());
const defaultSlot = ["21:00", "17:00", "14:00"].find(slot => slot <= currentTime) || "14:00";
document.querySelector('input[name="draw-time"][value="' + defaultSlot + '"]').checked = true;
for (const input of document.querySelectorAll("#draw-date, .choices input")) input.addEventListener("change", () => {
  renderPoster();
  loadSelectedHistory();
});
document.addEventListener("lotto-results-updated", () => {
  dateInput.max = dayKey();
  dateInput.min = shiftDay(dateInput.max, -14);
  renderPoster();
});
$("reload-results").addEventListener("click", () => {
  nextPollAt = 0;
  refresh();
  loadSelectedHistory(true);
});
saveButton.addEventListener("click", download);
if (navigator.share && navigator.canShare && navigator.canShare({files: [new File([""], "test.png", {type: "image/png"})]})) {
  shareButton.hidden = false;
  shareButton.addEventListener("click", async () => {
    try {
      await navigator.share({files: [posterFile()]});
    } catch (error) {
      if (error.name !== "AbortError") $("draw-status").textContent = "Sharing unavailable. Download PNG to save the image.";
    }
  });
}

renderPoster();
Promise.all([
  document.fonts.load("800 64px " + font),
  loadArtwork("titay", "assets/titay-quickconnect.png"),
  loadArtwork("pcso", "assets/pcso-emblem.png"),
  ...GAMES.map(game => loadArtwork(game.code, "assets/logo_" + game.code + ".png"))
]).then(() => {
  imagesReady = true;
  renderPoster();
  loadSelectedHistory();
});
