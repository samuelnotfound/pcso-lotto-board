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
let imagesReady = false;

function selected(name) {
  return document.querySelector('input[name="' + name + '"]:checked').value;
}

function selection() {
  const day = dateInput.value;
  const slot = selected("draw-time");
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= dateInput.min && day <= dateInput.max;
  const games = validDate ? GAMES.filter(game => game.slots.includes(slot) && game.days.includes(weekday(day))) : [];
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
  const knownWinners = Number.isInteger(draw.winners) &&
    !(draw.source === EARLY_SOURCE && draw.winners === 0);
  const winners = knownWinners ? draw.winners.toLocaleString("en-PH") : "Pending";
  return { prize, winners, text: "Prize " + prize + "   ·   Winners " + winners };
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

function stripes(x, y, width, height, radius) {
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, radius);
  ctx.clip();
  ctx.translate(x, y);
  ctx.transform(1, 0, -.86, 1, 0, 0);
  ctx.fillStyle = "#22063b33";
  ctx.fillRect(width * .63, 0, 94, height);
  ctx.fillStyle = "#da9bff20";
  ctx.fillRect(width * .63 + 125, 0, 50, height);
  ctx.restore();
}

function drawHeader(day, slot) {
  const ribbon = gradient(45, 25, 850, 180, "#9d47da", "#601d93", "#361457");
  raisedBox(34, 30, 1012, 128, 34, ribbon, 9, "#edcbff52");
  stripes(34, 30, 1012, 128, 34);
  imageIn("pcso", 59, 48, 92, 92);
  print("LOTTO DRAW RESULTS", 174, 92, 63, "#ffffff", {maxWidth: 537});
  box(732, 54, 2, 80, 1, "#ffffff55");
  if (!imageIn("titay", 760, 45, 260, 98)) {
    print("Titay QuickConnect", 890, 92, 32, "#ffffff", {align: "center", maxWidth: 258});
  }

  raisedBox(34, 171, 1012, 83, 24, gradient(60, 160, 908, 250, "#542180", "#30134d", "#411763"), 5, "#e7c7ff3f");
  raisedBox(34, 171, 241, 83, 24, gradient(35, 171, 50, 254, "#f4e0ff", "#d7b2ff", "#bb8bee"), 3, "#f7eaffad");
  ctx.save();
  ctx.lineWidth = 4;
  ctx.lineCap = "round";
  ctx.strokeStyle = ink;
  ctx.beginPath();
  ctx.arc(87, 212, 20, 0, Math.PI * 2);
  ctx.moveTo(87, 201);
  ctx.lineTo(87, 212);
  ctx.lineTo(96, 218);
  ctx.stroke();
  ctx.restore();
  print(slotLabel(slot), 181, 211, 56, ink, {align: "center", maxWidth: 133});
  print(day ? displayDate(day, true) : "Choose a draw date", 659, 212, 38, "#ffffff", {
    family: "Arial, sans-serif", weight: 700, align: "center", maxWidth: 712
  });
}

function drawTile(x, y, width, height, number) {
  const radius = Math.min(30, height * .2);
  const pending = number == null;
  const fill = pending
    ? gradient(x, y, x + width * .4, y + height, "#dbcaec", "#f2eafa")
    : gradient(x, y, x + width * .35, y + height, "#9649d6", "#6926a4", "#431466");
  if (pending) {
    box(x, y, width, height, radius, fill);
    ctx.strokeStyle = "#cdb6e1";
    ctx.lineWidth = 2;
    ctx.stroke();
    return;
  }
  raisedBox(x, y, width, height, radius, fill, height * .05, "#57158088");
  ctx.save();
  ctx.clip();
  ctx.lineWidth = Math.max(3, height * .045);
  ctx.strokeStyle = gradient(x, y, x, y + height, "#f4deff87", "#f4deff00", "#1b002b88");
  ctx.stroke();
  ctx.shadowColor = "#22073688";
  ctx.shadowOffsetY = height * .025;
  ctx.shadowBlur = height * .03;
  print(number, x + width / 2, y + height / 2, Math.min(height * .91, width * .79),
    "#ffffff", {align: "center", centerDigits: true, maxWidth: width * .91});
  ctx.restore();
}

function drawCard(row, y, height, compact) {
  const {game, draw, conflict} = row;
  const x = 34, width = 1012;
  const radius = compact ? 23 : 35;
  const exactOrder = game.max < 42;
  const cardFill = gradient(x, y, x + width * .26, y + height, "#ffffff", "#faf7ff", "#eadcfc");
  raisedBox(x, y, width, height, radius, cardFill, compact ? 5 : 10, "#f8eeffbf");

  const logoWidth = compact ? 194 : 242;
  const orderHeight = exactOrder ? (compact ? 24 : 38) : 0;
  const logoHeight = compact ? Math.min(127, height - 18 - orderHeight) : Math.min(125, height * .28);
  const logoX = x + (compact ? 0 : (width - logoWidth) / 2);
  const logoY = y + (compact ? (height - logoHeight - orderHeight) / 2 : height * .044);
  if (compact) {
    box(x, y, logoWidth, height, radius, "#ffffff");
    box(x + logoWidth - radius, y, radius, height, 0, "#ffffff");
    box(x + logoWidth, y + 8, 2, height - 16, 1, "#d3bce4");
  }
  if (!imageIn(game.code, logoX + 9, logoY, logoWidth - 18, logoHeight)) {
    print(game.label, logoX + logoWidth / 2, logoY + logoHeight / 2, 32, ink, {
      align: "center", maxWidth: logoWidth - 22
    });
  }
  if (exactOrder) {
    print("In exact order", logoX + logoWidth / 2, logoY + logoHeight + orderHeight / 2,
      compact ? 20 : 29, "#55316f", {align: "center", maxWidth: logoWidth - 18});
  }

  const center = x + (width + (compact ? logoWidth : 0)) / 2;
  const space = width - (compact ? logoWidth + 54 : 100);
  const top = compact ? y : logoY + logoHeight + orderHeight + 3;
  const available = y + height - top;
  const gap = compact ? 12 : 24;
  const tileWidth = Math.min(compact ? 120 : 238, (space - (game.count - 1) * gap) / game.count);
  const detailsHeight = compact ? Math.min(46, height * .31) : Math.min(86, available * .29);
  const tileHeight = Math.min(compact ? 110 : 211, available - detailsHeight - (compact ? 16 : 20), tileWidth);
  const tileY = top + (available - detailsHeight - tileHeight) / 2;
  const numberX = center - (tileWidth * game.count + gap * (game.count - 1)) / 2;
  for (let i = 0; i < game.count; i++) {
    const number = draw ? String(draw.numbers[i]).padStart(game.digits ? 1 : 2, "0") : null;
    drawTile(numberX + i * (tileWidth + gap), tileY, tileWidth, tileHeight, number);
  }
  const caption = draw ? resultDetails(draw).text : conflict ? "Result under review" : "Awaiting result";
  const size = compact ? Math.min(32, detailsHeight * .73) : Math.min(43, detailsHeight * .69);
  print(caption, center, top + available - detailsHeight * .56, size,
    draw ? ink : "#62437c", {align: "center", maxWidth: space});
}

function renderPoster() {
  const {day, slot, rows, validDate} = selection();
  const height = Number(selected("poster-size"));
  const published = rows.filter(row => row.draw).length;
  if (poster.height !== height) poster.height = height;
  $("image-size").textContent = "1080 × " + height + " px";
  ctx.fillStyle = gradient(0, 0, 870, height, "#44176a", "#241136", "#501f75", "#220d36");
  ctx.fillRect(0, 0, 1080, height);
  stripes(0, 0, 1080, height, 0);
  drawHeader(validDate ? day : null, slot);

  const top = 276;
  const bottom = height - (published < rows.length ? 68 : 34);
  const gap = rows.length <= 2 ? 24 : 14;
  const cardHeight = (bottom - top - gap * Math.max(0, rows.length - 1)) / Math.max(1, rows.length);
  if (rows.length) {
    rows.forEach((row, i) => drawCard(row, top + i * (cardHeight + gap), cardHeight, rows.length > 2));
  } else {
    box(34, top, 1012, bottom - top, 28, "#faf5ff");
    print("Select a valid draw date", 540, (top + bottom) / 2, 40, ink, {align: "center"});
  }
  if (published < rows.length) {
    print("RESULTS UPDATE AS DRAWS ARE PUBLISHED", 540, height - 34, 25, "#f3e6ff", {align: "center", maxWidth: 972});
  }

  const incompleteDetails = rows.some(row => row.draw &&
    (row.draw.jackpot == null || resultDetails(row.draw).winners === "Pending"));
  const status = $("draw-status");
  status.className = "status" + (published && published === rows.length ? " ready" : "");
  status.textContent = !validDate ? "Select a draw date within the available history."
    : !published ? "No published numbers available for this draw yet."
    : published === rows.length ? (incompleteDetails
      ? "All winning numbers available. Some prize or winner details are pending."
      : "All " + published + " results available. Ready to download.")
    : published + " of " + rows.length + " results available. The poster identifies pending draws.";
  saveButton.disabled = shareButton.disabled = !imagesReady || !published;
  poster.setAttribute("aria-label", "Lotto results for " + (validDate ? displayDate(day, true) : "selected day") +
    " at " + slotLabel(slot) + ". " + rows.map(({game, draw}) => game.label + ": " +
      (draw ? draw.numbers.join(" ") + ", " + resultDetails(draw).text : "awaiting result")).join("; "));
}

async function loadSelectedHistory(force = false) {
  const {day, rows} = selection();
  if (!day || day === dayKey()) return;
  const missing = rows.filter(row => !row.draw);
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
  return new File([bytes], "Titay-Lotto-" + day + "-" + slotLabel(slot).replace(" ", "") + ".png", {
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
for (const input of document.querySelectorAll("input")) input.addEventListener("change", () => {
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
