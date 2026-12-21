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

function drawCard(row, y, height, compact) {
  const { game, draw, conflict } = row;
  const x = 54, width = 972;
  box(x, y, width, height, compact ? 18 : 28, "#ffffff");
  const logoWidth = compact ? 166 : 250;
  const exactOrder = game.max < 42;
  const orderHeight = exactOrder ? (compact ? 21 : 32) : 0;
  const logoHeight = compact ? height - 20 - orderHeight : Math.min(139, height * .34) - orderHeight;
  const logoX = compact ? x + 16 : x + (width - logoWidth) / 2;
  const logoY = compact ? y + 10 : y + height * .08;
  if (!imageIn(game.code, logoX, logoY, logoWidth - (compact ? 20 : 0), logoHeight)) {
    print(game.label, logoX + logoWidth / 2, logoY + logoHeight / 2, 30, ink, {
      align: "center", maxWidth: logoWidth - 22
    });
  }
  if (exactOrder) {
    print("In exact order", logoX + (logoWidth - (compact ? 20 : 0)) / 2,
      logoY + logoHeight + orderHeight / 2, compact ? 19 : 28, "#603c80",
      { align: "center", maxWidth: logoWidth - 20 });
  }
  const numberAreaX = compact ? x + logoWidth + 16 : x + 30;
  const numberAreaWidth = compact ? width - logoWidth - 42 : width - 60;
  const numberAreaY = compact ? y : logoY + logoHeight + orderHeight + 8;
  const numberAreaHeight = y + height - numberAreaY - (compact ? 0 : height * .06);
  const count = game.count;
  const gap = compact ? 12 : 20;
  const tileWidth = Math.min(compact ? 108 : 222, (numberAreaWidth - (count - 1) * gap) / count);
  const prizeSpace = draw ? (compact ? 28 : 48) : 0;
  const tileHeight = Math.min(compact ? 84 : 202, numberAreaHeight - prizeSpace - 20, tileWidth * 1.05);
  const numberX = numberAreaX + (numberAreaWidth - (tileWidth * count + gap * (count - 1))) / 2;
  const tileY = numberAreaY + (numberAreaHeight - prizeSpace - tileHeight) / 2;
  for (let i = 0; i < count; i++) {
    const left = numberX + i * (tileWidth + gap);
    box(left, tileY, tileWidth, tileHeight, compact ? 12 : 21, draw ? "#ede0ff" : "#e1e1e7");
    if (draw) {
      const number = game.digits ? String(draw.numbers[i]) : String(draw.numbers[i]).padStart(2, "0");
      const size = Math.min(tileHeight * .78, tileWidth * (game.digits ? .9 : .74));
      print(number, left + tileWidth / 2, tileY + tileHeight / 2, size, ink, {
        align: "center", maxWidth: tileWidth - 8
      });
    }
  }
  if (draw) {
    print(resultDetails(draw).text, numberAreaX + numberAreaWidth / 2,
      tileY + tileHeight + prizeSpace / 2 + 3,
      compact ? 25 : 36, "#603c80", { align: "center", maxWidth: numberAreaWidth });
  } else {
    // Overlay a neutral label in the empty result area; there are never guessed numbers.
    const text = conflict ? "Result under review" : "Awaiting result";
    box(numberAreaX + 8, numberAreaY + numberAreaHeight / 2 - 19, numberAreaWidth - 16, 38, 9, "#f6f4f8");
    print(text, numberAreaX + numberAreaWidth / 2, numberAreaY + numberAreaHeight / 2, 27, "#62536b", {align: "center"});
  }
}

function renderPoster() {
  const {day, slot, rows, validDate} = selection();
  const height = Number(selected("poster-size"));
  const published = rows.filter(row => row.draw).length;
  if (poster.height !== height) poster.height = height;
  $("image-size").textContent = "1080 × " + height + " px";
  const backdrop = ctx.createLinearGradient(0, 0, 1080, height);
  backdrop.addColorStop(0, "#35164f");
  backdrop.addColorStop(.56, "#532378");
  backdrop.addColorStop(1, "#1e1037");
  ctx.fillStyle = backdrop;
  ctx.fillRect(0, 0, 1080, height);
  ctx.fillStyle = "#ffffff0b";
  ctx.beginPath();
  ctx.arc(1090, 96, 338, 0, Math.PI * 2);
  ctx.arc(-110, height - 76, 310, 0, Math.PI * 2);
  ctx.fill();

  // Store identity, official game emblem, and draw details.
  imageIn("titay", 54, 28, 420, 120);
  imageIn("pcso", 911, 44, 108, 91);
  print("LOTTO DRAW RESULTS", 54, 195, 64, "#ffffff", { maxWidth: 972 });
  print(slotLabel(slot), 54, 266, 82, "#e7c5ff", {maxWidth: 310});
  print(validDate ? displayDate(day, true) : "Choose a draw date", 1026, 269, 32, "#ffffff", {
    family: "Arial, sans-serif", weight: 700, align: "right", maxWidth: 640
  });
  const top = 323;
  const bottom = height - (published < rows.length ? 80 : 54);
  const gap = rows.length <= 2 ? 22 : 12;
  const cardHeight = (bottom - top - gap * Math.max(0, rows.length - 1)) / Math.max(1, rows.length);
  if (rows.length) {
    rows.forEach((row, i) => drawCard(row, top + i * (cardHeight + gap), cardHeight, rows.length > 2));
  } else {
    box(54, top, 972, bottom - top, 24, "#ffffff");
    print("Select a valid draw date", 540, (top + bottom) / 2, 40, ink, {align: "center"});
  }
  if (published < rows.length) {
    print("RESULTS UPDATE AS DRAWS ARE PUBLISHED", 540, height - 43, 24, "#e9d9ff", {align: "center", maxWidth: 972});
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
