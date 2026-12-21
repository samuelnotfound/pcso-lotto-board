"use strict";

// The poster controls also choose the date and time for the local board.
(() => {
  const panel = $("manual");
  const games = $("entry-game");
  const combination = $("entry-numbers");
  const prize = $("entry-prize");
  const winners = $("entry-winners");
  const message = $("entry-message");
  const remove = $("entry-remove");
  let currentKey, lastState, lastMenu;

  function inspect(game, day, slot) {
    const key = [day, game.code, slot].join("|");
    const source = data.draws.find(row => drawKey(row) === key);
    const saved = localDraws.get(key);
    const conflict = data.conflicts.some(row => drawKey(row) === key);
    const future = day === dayKey() && slot > timeFormatter.format(new Date());
    const complete = source && (source.jackpot != null || game.fixedPrize) && knownWinners(source);
    return {key, game, source, saved, conflict, future, complete};
  }

  function update() {
    const {day, slot, rows} = selection();
    const states = rows.map(({game}) => inspect(game, day, slot));
    const menu = [day, slot, ...states.map(s => s.game.code)].join("|");
    if (lastMenu !== menu) {
      games.replaceChildren(...states.map(({game}) => new Option(game.label, game.code)));
      lastMenu = menu;
    }
    states.forEach(({game, future, conflict, complete, saved, source}, i) => {
      const status = future ? "Upcoming" : conflict ? "Under review" : complete ? "Published"
        : supplement(source, saved)?.manual ? "Manual" : source ? "Missing details" : "Missing numbers";
      const label = game.label + " · " + status;
      if (games.options[i].text !== label) games.options[i].text = label;
    });
    const state = states.find(s => s.game.code === games.value);
    const signature = JSON.stringify(state);
    // Do not interrupt typing when a poll updates a different game.
    if (lastState === signature) return;
    lastState = signature;
    currentKey = state?.key;
    message.textContent = "";
    games.disabled = !state;
    remove.hidden = !state?.saved;
    const blocked = !state || state.future || state.conflict || state.complete;
    $("entry-fields").hidden = blocked;
    $("entry-save").disabled = blocked;
    $("entry-note").textContent = !state ? "Select a valid date above."
      : state.future ? "Entry opens at " + slotLabel(slot) + " Philippine time, after the betting cutoff."
      : state.conflict ? "Sources disagree. Entry is paused for this draw."
      : state.complete ? "The feed has this result. Published values are locked."
      : state.source ? "Published numbers are locked. Fill in the missing details below."
      : state.saved ? "Using your manual result for this draw." : "";
    if (blocked) return;
    const {game, source, saved} = state;
    const draw = supplement(source, saved);
    combination.readOnly = !!source;
    combination.value = draw?.numbers.join(" ") || "";
    const example = game.digits ? "123456".slice(0, game.count)
      : game.count === 2 ? "0604" : "011223343541";
    combination.placeholder = "Example  " + example;
    $("number-hint").textContent = game.digits
      ? "Enter " + game.count + " digits in exact order."
      : game.count + " " + (game.max >= 42 ? "different " : "") + "numbers from 01 to " + game.max + ". Spaces are optional with two digits each.";
    prize.readOnly = !!game.fixedPrize || source?.jackpot != null;
    prize.value = source?.jackpot ?? game.fixedPrize ?? draw?.jackpot ?? "";
    winners.readOnly = knownWinners(source);
    winners.value = knownWinners(draw) ? draw.winners : "";
    $("entry-save").textContent = saved ? "Update board & poster" : "Save to board & poster";
  }

  function save(row) {
    try {
      setLocalDraw(currentKey, row);
      message.textContent = row ? "Saved in this browser. Board and poster updated." : "Manual entry removed.";
    } catch {
      message.textContent = "Couldn’t save. Allow site storage in this browser and try again.";
    }
  }
  $("entry").addEventListener("submit", event => {
    event.preventDefault();
    if ($("entry-save").disabled) return;
    const {day: date, slot} = selection();
    const game = gameByCode.get(games.value);
    const state = inspect(game, date, slot);
    if (state.key !== currentKey || state.future || state.conflict || state.complete) return update();
    const raw = combination.value.trim();
    const numbers = /^\d+$/.test(raw)
      ? raw.match(game.digits ? /\d/g : /\d{1,2}/g)
      : raw.split(/[\s,\-]+/);
    const row = {date, slot, game: game.code, numbers};
    if ((/^\d+$/.test(raw) && !game.digits && raw.length !== game.count * 2) ||
        (game.digits && numbers.some(n => n.length !== 1)) || !validDraw(row, dayKey()) ||
        (state.source && !sameNumbers(state.source, row))) {
      message.textContent = "Check the numbers. " + $("number-hint").textContent;
      return;
    }
    const amount = prize.value.trim();
    const count = winners.value.trim();
    const value = Number(amount.replaceAll(",", ""));
    if (amount && (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(amount) || value <= 0 || value > 999999999999)) {
      message.textContent = "Enter a positive prize with up to two decimal places.";
      return;
    }
    if (count && !/^\d+$/.test(count)) {
      message.textContent = "Enter a whole number of winners, including zero if confirmed.";
      return;
    }
    if (state.source && (prize.readOnly || !amount) && (winners.readOnly || !count)) {
      message.textContent = "Fill in at least one missing detail.";
      return;
    }
    row.jackpot = amount ? value : null;
    row.winners = count ? Number(count) : null;
    save(row);
  });
  remove.addEventListener("click", () => save(null));
  games.addEventListener("change", update);
  document.addEventListener("poster-updated", update);
  if (location.hash === "#manual") panel.open = true;
  update();
})();
