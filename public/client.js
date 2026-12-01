// SSBU Brawlers client. It only shows what the server sends and sends actions
// back; every rule is checked on the server.
(() => {
const socket = io();
const $app = document.getElementById('app');
const $fx = document.getElementById('fx');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let D = null; // game data from /api/data
let lobby = null, game = null;
let ui = { fighters: [], stages: {}, items: {}, search: '', pickFighter: null, pickSlot: null, warpFrom: null, mode: null };
let meter = null; // running launch animation
let lastLanding = null; // { who, hit, perfect, fighterId, battle }
const seenFaceUp = new Set();
const seenOccupant = new Map();

const F = id => D.fighters.find(f => f.id === id);
const S = id => D.stages.find(s => s.id === id);
const I = id => D.items.find(i => i.id === id);
const chip = cls => `<span class="chip" style="background:var(--${cls})">${cls}</span>`;
const send = a => socket.emit('action', a);
const isMe = p => game && p === game.you;
const who = p => (isMe(p) ? 'You' : esc(game.players[p].name));
const sideCls = p => (isMe(p) ? 'you' : 'them');

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 3500);
}

// ---------- animation queue ----------
const fxQueue = [];
let fxBusy = false;
function fx(html, ms) { fxQueue.push({ html, ms }); if (!fxBusy) nextFx(); }
function nextFx() {
  const item = fxQueue.shift();
  if (!item) { fxBusy = false; $fx.hidden = true; $fx.innerHTML = ''; return; }
  fxBusy = true;
  $fx.hidden = false;
  $fx.innerHTML = item.html;
  clearTimeout(nextFx.t);
  nextFx.t = setTimeout(nextFx, item.ms);
}
function clearFx() { fxQueue.length = 0; clearTimeout(nextFx.t); fxBusy = false; $fx.hidden = true; $fx.innerHTML = ''; }

function bonusGrid(st) {
  return `<div class="bonuses">${Object.entries(st.bonus).map(([c, v]) => `<span>${c} <b class="${v > 0 ? 'pos' : v < 0 ? 'neg' : ''}">${v > 0 ? '+' : ''}${v}</b></span>`).join('')}</div>`;
}

function playEvent(e) {
  if (!game) return;
  if (e.type === 'landing') {
    const f = F(e.fighterId);
    lastLanding = { who: e.player, hit: e.hit, perfect: e.perfect, fighterId: e.fighterId, battle: e.battle };
    const [word, color] = !e.hit ? ['MISSED', 'var(--bad)'] : e.perfect ? ['PERFECT LAUNCH!', 'var(--accent)'] : ['LANDED!', 'var(--ok)'];
    const sub = !e.hit ? `${esc(f.name)} goes back to ${isMe(e.player) ? 'your' : 'their'} hand${e.note ? ` (${esc(e.note)})` : ''}.`
      : e.battle ? `${esc(f.name)} lands on an occupied stage. Battle!` : `${esc(f.name)} claims an empty stage.`;
    fx(`<div class="fxcard pop"><div class="small muted">${who(e.player)}</div><div class="fxbig" style="color:${color}">${word}</div><p>${sub}${e.perfect && e.battle ? ' +30 in this battle.' : ''}</p></div>`, 1200);
    render();
  }
  if (e.type === 'battleStarted') {
    const st = S(e.stageId);
    seenFaceUp.add(e.uid);
    fx(`<div class="fxcard flipcard frame-${st.frame}"><div class="small muted">The stage flips</div><div class="fxbig" style="font-size:clamp(28px,5vw,42px)">${esc(st.name)}</div>
      <div class="small">${st.frame} stage</div><div style="max-width:360px;margin:10px auto 0">${bonusGrid(st)}</div>${st.text ? `<p><b>${esc(st.text)}</b></p>` : ''}</div>`, 1800);
  }
  if (e.type === 'itemPlayed') {
    const it = I(e.itemId);
    const extra = e.cancelledItemId ? `<p><b>Cancels ${esc(I(e.cancelledItemId).name)}!</b></p>` : e.chosenClass ? `<p><b>Now counts as ${esc(e.chosenClass)}.</b></p>` : '';
    fx(`<div class="fxcard ${isMe(e.player) ? 'fromleft' : 'fromright'} color-${it.color}"><div class="small muted">${who(e.player)} used an item</div>
      <div class="fxbig" style="font-size:clamp(28px,5vw,44px)">${esc(it.name)}</div><p>${esc(it.text)}</p>${extra}</div>`, 1400);
  }
  if (e.type === 'battleResult') {
    const st = S(e.stageId);
    const card = p => {
      const f = F(e.fighters[p]);
      const win = p === e.winner;
      return `<div class="fighter ${sideCls(p)} ${win ? 'winner' : 'loser'}"><div class="small"><b>${who(p)}</b></div><div class="fname">${esc(f.name)}</div>${chip(f.class)}
        <div class="total">${e.score[p].total}</div>${win ? '<div><b>Wins the stage</b></div>' : `<div class="stamp">${e.defeated ? 'KO!' : 'RETREAT'}</div>`}</div>`;
    };
    const order = [game.you, 1 - game.you];
    fx(`<div class="fxcard pop"><div class="small muted">${esc(st.name)}${st.effect === 'lowerWins' ? ' · lower total wins' : ''}</div>
      <div class="fxbig" style="font-size:clamp(26px,5vw,40px);color:${isMe(e.winner) ? 'var(--ok)' : 'var(--bad)'}">${isMe(e.winner) ? 'You win the battle!' : `${esc(game.players[e.winner].name)} wins the battle`}</div>
      <div class="result">${order.map(card).join('')}</div>
      <p class="small">${esc(F(e.fighters[e.loser]).name)} ${e.defeated ? 'is defeated and out of the game.' : "isn't defeated and goes back to its owner's hand."}${e.stolen ? ` ${who(e.winner)} took ${esc(I(e.stolen).name)}!` : ''}</p></div>`, 2800);
  }
  if (e.type === 'gameOver') {
    const win = e.winner === game.you;
    fx(`<div class="fxcard pop"><div class="fxbig" style="color:${e.winner === 'draw' ? 'var(--accent)' : win ? 'var(--ok)' : 'var(--bad)'}">${e.winner === 'draw' ? 'DRAW' : win ? 'VICTORY!' : 'DEFEAT'}</div><p>${esc(e.reason)}</p></div>`, 2500);
  }
}

// ---------- connection ----------
const saved = (() => { try { return JSON.parse(localStorage.getItem('ssbuSeat') || 'null'); } catch { return null; } })();
socket.on('connect', () => { if (saved && !lobby) socket.emit('joinRoom', saved); });
socket.on('seat', ({ code, token }) => { try { localStorage.setItem('ssbuSeat', JSON.stringify({ code, token })); } catch {} });
socket.on('problem', msg => { tryLaunch.sent = null; if (meter) meter.sent = false; toast(msg); });
socket.on('event', e => {
  if (e.type === 'peek') return toast(`The face-down stage is ${S(e.stageId).name}.`);
  playEvent(e);
});
socket.on('state', st => {
  const prev = game;
  lobby = st.lobby; game = st.game;
  if (game && game.launch && (!prev || !prev.launch || prev.launch.startedAt !== game.launch.startedAt)) {
    if (game.launch.player === game.you) clearFx(); // never hide your own meter
    startMeter(game.launch);
  }
  if (!game || !game.launch) stopMeter();
  if (game && game.phase !== 'turn') { ui.pickFighter = ui.pickSlot = ui.warpFrom = ui.mode = null; }
  if (game && prev && game.phase === 'turn' && game.current === game.you && (prev.current !== game.you || prev.phase !== 'turn' || prev.turn !== game.turn)) {
    fx(`<div class="fxcard pop"><div class="fxbig" style="color:var(--accent)">Your turn</div></div>`, 800);
  }
  if (game && prev && prev.phase === 'over' && game.phase === 'loadout') { lastLanding = null; seenFaceUp.clear(); seenOccupant.clear(); }
  render();
});

fetch('/api/data').then(r => r.json()).then(d => { D = d; render(); });

// ---------- screens ----------
function render() {
  if (!D) return ($app.innerHTML = '<p>Loading…</p>');
  document.getElementById('roomInfo').innerHTML = lobby ? (lobby.cpuLevel ? `vs ${esc(lobby.seats[1].name)} · <a href="#" id="leave" style="color:inherit">Leave</a>` : `Room ${esc(lobby.code)}`) : '';
  const leave = document.getElementById('leave');
  if (leave) leave.onclick = e => { e.preventDefault(); try { localStorage.removeItem('ssbuSeat'); } catch {} location.reload(); };
  if (!lobby) return renderHome();
  if (!game) return renderWaiting();
  const me = game.players[game.you];
  if (game.phase === 'loadout' && !me.lockedIn) return renderLoadout();
  renderGame();
}

function renderHome() {
  $app.innerHTML = `<div class="panel" style="max-width:560px">
    <h2>Play SSBU Brawlers</h2>
    <p class="muted">Launch fighters onto face-down stages and win 3 of them. New here? Read <a href="/how-to-play.html" target="_blank" rel="noopener">How to play</a>.</p>
    <p><input id="name" placeholder="Your name" maxlength="20" style="width:100%"></p>
    <label class="small row" style="gap:8px"><input type="checkbox" id="luck" style="min-height:0;width:18px;height:18px"> Luck mode (roll instead of the timing meter)</label>
    <h3>Play vs CPU</h3>
    <div class="row"><select id="level"><option value="easy">Easy</option><option value="normal" selected>Normal</option><option value="hard">Hard</option></select><button id="cpu">Play vs CPU</button></div>
    <h3>Play a friend</h3>
    <div class="row"><button class="ghost" id="create">Create room</button><input id="code" placeholder="Code" maxlength="4" style="width:110px;text-transform:uppercase"><button class="ghost" id="join">Join</button></div>
  </div>`;
  const val = id => document.getElementById(id).value;
  const luck = () => document.getElementById('luck').checked;
  document.getElementById('cpu').onclick = () => socket.emit('createRoom', { name: val('name'), luckMode: luck(), vsCpu: true, cpuLevel: val('level') });
  document.getElementById('create').onclick = () => socket.emit('createRoom', { name: val('name'), luckMode: luck() });
  document.getElementById('join').onclick = () => socket.emit('joinRoom', { code: val('code'), name: val('name') });
}

function renderWaiting() {
  $app.innerHTML = `<div class="panel" style="max-width:520px"><h2>Room ${esc(lobby.code)}</h2>
    <p>Send this code to your opponent. The game starts when they join.</p>
    <p class="muted small">${lobby.luckMode ? 'Luck mode is on.' : 'Launches use the timing meter.'}</p></div>`;
}

function renderLoadout() {
  const budget = game.settings.powerBudget;
  const power = ui.fighters.reduce((s, id) => s + F(id).power, 0);
  const q = ui.search.toLowerCase();
  const list = D.fighters.filter(f => !q || f.name.toLowerCase().includes(q) || f.class.toLowerCase().includes(q) || f.series.toLowerCase().includes(q));
  const ready = ui.fighters.length === 3 && power <= budget && Object.keys(ui.stages).length === 3 && Object.keys(ui.items).length === 3;
  const frames = ['Gold', 'Silver', 'Bronze'], colors = ['Red', 'Blue', 'Green'];
  $app.innerHTML = `<div class="panel">
    <h2>Build your loadout</h2>
    <p class="muted">Pick 3 fighters with ${budget} Power or less in total, 1 stage of each frame and 1 item of each color.</p>
    <div class="row" style="justify-content:space-between"><strong>${power} / ${budget} Power</strong><button id="lock" ${ready ? '' : 'disabled'}>Lock in</button></div>
    <div class="budget ${power > budget ? 'over' : ''}"><i style="width:${Math.min(100, (power / budget) * 100)}%"></i></div>
    <p class="small">Chosen: ${ui.fighters.map(id => esc(F(id).name)).join(', ') || 'none yet'}</p>
  </div>
  <div class="panel"><div class="row" style="justify-content:space-between"><h2 style="margin:0">Fighters</h2><input id="search" placeholder="Search name, class or series" value="${esc(ui.search)}"></div>
    <div class="grid" style="margin-top:10px">${list.map(f => {
      const sel = ui.fighters.includes(f.id);
      const tooMuch = !sel && (ui.fighters.length >= 3 || power + f.power > budget);
      return `<button class="card ${sel ? 'sel' : ''} ${tooMuch ? 'dim' : ''}" data-f="${f.id}"><b>${esc(f.name)}</b>${chip(f.class)}<span class="small">${f.tier} · ${f.power}</span></button>`;
    }).join('')}</div></div>
  <div class="panel"><h2>Stages</h2>${frames.map(fr => `<h3>${fr}</h3><div class="grid">${D.stages.filter(s => s.frame === fr).map(s =>
    `<button class="card ${ui.stages[fr] === s.id ? 'sel' : ''}" data-s="${s.id}" data-fr="${fr}"><b>${esc(s.name)}</b>${bonusGrid(s)}${s.text ? `<div class="small muted" style="margin-top:4px">${esc(s.text)}</div>` : ''}</button>`).join('')}</div>`).join('')}</div>
  <div class="panel"><h2>Items</h2>${colors.map(c => `<h3>${c}</h3><div class="grid">${D.items.filter(i => i.color === c).map(i =>
    `<button class="card ${ui.items[c] === i.id ? 'sel' : ''}" data-i="${i.id}" data-c="${c}"><b>${esc(i.name)}</b><span class="small muted">${esc(i.text)}</span></button>`).join('')}</div>`).join('')}</div>`;
  const s = document.getElementById('search');
  s.oninput = () => { ui.search = s.value; render(); const el = document.getElementById('search'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); };
  $app.querySelectorAll('[data-f]').forEach(b => b.onclick = () => {
    const id = b.dataset.f;
    if (ui.fighters.includes(id)) ui.fighters = ui.fighters.filter(x => x !== id);
    else if (ui.fighters.length < 3) ui.fighters.push(id);
    render();
  });
  $app.querySelectorAll('[data-s]').forEach(b => b.onclick = () => { ui.stages[b.dataset.fr] = b.dataset.s; render(); });
  $app.querySelectorAll('[data-i]').forEach(b => b.onclick = () => { ui.items[b.dataset.c] = b.dataset.i; render(); });
  document.getElementById('lock').onclick = () => send({ type: 'loadout', fighters: ui.fighters, stages: Object.values(ui.stages), items: Object.values(ui.items) });
}

function statusText() {
  const g = game, you = g.you, them = g.players[1 - you];
  const myTurn = g.current === you;
  if (g.phase === 'loadout') return 'Waiting for your opponent to lock in…';
  if (g.phase === 'setup') return g.players[you].setupPlaced ? 'Waiting for your opponent to place a stage…' : 'Place 1 stage face down to build the field.';
  if (g.phase === 'refill') return g.refillBy === you ? 'Place a new stage on the field.' : `${esc(them.name)} is placing a new stage…`;
  if (g.phase === 'turn') return myTurn ? (ui.pickFighter && ui.pickSlot ? 'Press Space (or Launch) to start the meter.' : !ui.pickFighter ? 'Your turn: pick a fighter from your hand.' : 'Now pick a stage on the field.') : `${esc(them.name)}'s turn…`;
  if (g.phase === 'launch') return g.launch.player === you ? 'Press Space, click or tap to stop in the yellow zone!' : `${esc(them.name)} is launching…`;
  if (g.phase === 'reaction') return g.reaction.player === you ? 'Your opponent landed. Play Pitfall to send them back?' : 'Your opponent is deciding whether to react…';
  if (g.phase === 'battle') return g.battle.toAct === you ? 'Battle! Play an item or pass.' : 'Battle! Waiting for your opponent…';
  if (g.phase === 'over') return g.winner === 'draw' ? 'Draw!' : g.winner === you ? 'You win the game!' : `${esc(them.name)} wins the game.`;
  return '';
}

function renderGame() {
  const g = game, you = g.you, opp = 1 - you, me = g.players[you], them = g.players[opp];
  const myTurn = g.current === you;
  const pips = n => Array.from({ length: g.settings.winsNeeded }, (_, i) => `<span class="pip ${i < n ? 'on' : ''}"></span>`).join('');
  const yoursToAct = (g.phase === 'turn' && myTurn) || (g.phase === 'launch' && g.launch.player === you) || (g.phase === 'battle' && g.battle.toAct === you) || (g.phase === 'reaction' && g.reaction.player === you) || (g.phase === 'refill' && g.refillBy === you);
  const ll = lastLanding;
  $app.innerHTML = `<div class="cols"><div>
    <div class="panel">
      <div class="score">
        <div class="side you"><b>${esc(me.name)} (you)</b><div class="pips">${pips(me.stages.won.length)}</div></div>
        <div class="muted small">first to ${g.settings.winsNeeded}</div>
        <div class="side them"><b>${esc(them.name)}</b><div class="pips">${pips(them.stages.won.length)}</div></div>
      </div>
      <div class="status ${yoursToAct ? 'yours' : ''}">${statusText()}</div>
      ${ll ? `<div class="lastlaunch">Last launch: ${who(ll.who)} · ${esc(F(ll.fighterId).name)} <span class="res ${!ll.hit ? 'miss' : ll.perfect ? 'perfect' : 'hit'}">${!ll.hit ? 'MISSED' : ll.perfect ? 'PERFECT' : 'LANDED'}</span></div>` : ''}
      ${g.phase === 'over' ? `<p style="text-align:center">${esc(g.endReason)}</p><div class="row" style="justify-content:center"><button id="rematch">Rematch</button></div>` : ''}
    </div>
    ${g.phase === 'launch' ? meterHtml() : ''}
    ${g.phase === 'battle' ? battleHtml() : ''}
    ${g.phase === 'reaction' && g.reaction.player === you ? `<div class="panel row"><button id="pit">Play Pitfall</button><button class="ghost" id="nopit">Let it stand</button></div>` : ''}
    <div class="panel"><h2>Field</h2><div class="field">${g.field.map(slotHtml).join('') || '<p class="muted">No stages on the field.</p>'}</div>
      ${g.phase === 'turn' && myTurn ? turnControls() : ''}</div>
    ${(g.phase === 'setup' && !me.setupPlaced) || (g.phase === 'refill' && g.refillBy === you) ? placeHtml() : ''}
    <div class="panel"><h2>Your hand</h2>
      <h3>Fighters ready to launch</h3><div class="grid">${me.fighters.unused.map(id => fighterCard(id, g.phase === 'turn' && myTurn)).join('') || '<span class="muted small">None ready. Your fighters are on the field or defeated.</span>'}</div>
      <h3>Items</h3><div class="grid">${me.items.unused.map(id => `<div class="card"><b>${esc(I(id).name)}</b><span class="small muted">${esc(I(id).text)}</span></div>`).join('') || '<span class="muted small">None left</span>'}</div>
      <h3>Stages not placed</h3><p class="small">${me.stages.unused.map(id => esc(S(id).name)).join(', ') || 'None'}</p>
      <p class="small muted">Defeated: ${me.fighters.defeated.map(id => esc(F(id).name)).join(', ') || 'none'} · Stages won: ${me.stages.won.map(id => esc(S(id).name)).join(', ') || 'none'}</p>
    </div>
  </div><div>
    <div class="panel"><h2 style="color:var(--them)">${esc(them.name)}</h2>
      <p class="small">${them.fighters.unusedCount} fighters in hand · ${them.items.unusedCount} items left · ${them.stages.unusedCount} stages not placed</p>
      <p class="small muted">Defeated: ${them.fighters.defeated.map(id => esc(F(id).name)).join(', ') || 'none'}<br>Items used: ${them.items.used.map(id => esc(I(id).name)).join(', ') || 'none'}<br>Stages won: ${them.stages.won.map(id => esc(S(id).name)).join(', ') || 'none'}</p>
    </div>
    ${g.lastBattle ? lastBattleHtml(g.lastBattle) : ''}
    <div class="panel"><h2>Log</h2><div class="log">${[...g.log].reverse().map(l => `<div>${esc(l)}</div>`).join('')}</div></div>
  </div></div>`;
  bindGame();
}

function fighterCard(id, pickable) {
  const f = F(id);
  return `<button class="card ${ui.pickFighter === id ? 'sel' : ''}" ${pickable ? `data-pick="${id}"` : 'disabled'}><b>${esc(f.name)}</b>${chip(f.class)}<span class="small">${f.power}</span></button>`;
}

function slotHtml(f) {
  const g = game, you = g.you;
  const st = f.stageId ? S(f.stageId) : null;
  const occ = f.occupant ? F(f.occupant.fighterId) : null;
  // a stage holding your own fighter can't be a launch target (Warp Star can still pick it)
  const ownHere = f.occupant && f.occupant.player === you;
  const clickable = g.phase === 'turn' && g.current === you && (!ownHere || ui.mode === 'warp' || ui.mode === 'peek' && !f.faceUp);
  const isTarget = (g.launch && g.launch.uid === f.uid) || (g.battle && g.battle.uid === f.uid);
  // play the flip/arrival animations only the first time we see them
  const flip = f.faceUp && !seenFaceUp.has(f.uid); if (f.faceUp) seenFaceUp.add(f.uid);
  const occKey = occ ? `${f.occupant.player}:${f.occupant.fighterId}` : '';
  const arrive = occ && seenOccupant.get(f.uid) !== occKey; seenOccupant.set(f.uid, occKey);
  const note = st && !f.faceUp ? (f.placedBy === you ? 'Your stage · face down to them' : 'Peeked with Assist Trophy') : '';
  const head = st
    ? `<div class="stagehead front ${flip ? 'flip' : ''}"><div class="name">${esc(st.name)} <span class="small muted">${st.frame}</span></div>${bonusGrid(st)}${st.text ? `<div class="small muted" style="margin-top:4px">${esc(st.text)}</div>` : ''}${note ? `<div class="small" style="margin-top:4px">${note}</div>` : ''}</div>`
    : `<div class="stagehead back"><div><b>Face-down stage</b><div class="small muted">Placed by ${isMe(f.placedBy) ? 'you' : esc(g.players[f.placedBy].name)}</div></div></div>`;
  const body = occ
    ? `<div class="occupant ${sideCls(f.occupant.player)} ${arrive ? 'arrive' : ''}"><div class="owner">${isMe(f.occupant.player) ? 'YOUR FIGHTER' : `${esc(g.players[f.occupant.player].name).toUpperCase()}'S FIGHTER`}</div>
        <div class="fname">${esc(occ.name)}</div><div>${chip(occ.class)} <b>${occ.power}</b> Power</div></div>`
    : `<div class="occupant empty"><b>Empty</b><span class="small">Land here to claim it</span></div>`;
  const tag = g.battle && g.battle.uid === f.uid ? 'BATTLE' : g.launch && g.launch.uid === f.uid ? 'TARGET' : ui.pickSlot === f.uid ? 'SELECTED' : '';
  return `<button class="slot ${st && f.faceUp ? `frame-${st.frame}` : ''} ${clickable ? 'clickable' : ''} ${ui.pickSlot === f.uid || ui.warpFrom === f.uid ? 'sel' : ''} ${isTarget ? 'target' : ''}" ${clickable ? `data-slot="${f.uid}"` : 'tabindex="-1"'}>
    ${tag ? `<span class="tag">${tag}</span>` : ''}${head}${body}</button>`;
}

function turnControls() {
  const me = game.players[game.you];
  const trophy = me.items.unused.find(id => I(id).effect === 'peek');
  const warp = me.items.unused.find(id => I(id).effect === 'warp');
  const hint = ui.mode === 'peek' ? 'Click a face-down stage to look at it.' : ui.mode === 'warp' ? (ui.warpFrom ? 'Now click an empty stage to move to.' : 'Click one of your standing fighters.') : 'Pick a fighter and a stage, then press <kbd>Space</kbd> or Launch.';
  return `<div class="row" style="margin-top:14px">
    <button id="go" ${ui.pickFighter && ui.pickSlot && !ui.mode ? '' : 'disabled'}>Launch${ui.pickFighter ? ` ${esc(F(ui.pickFighter).name)}` : ''}</button>
    ${trophy ? `<button class="ghost" id="peek">${ui.mode === 'peek' ? 'Cancel' : 'Use Assist Trophy'}</button>` : ''}
    ${warp ? `<button class="ghost" id="warp">${ui.mode === 'warp' ? 'Cancel' : 'Use Warp Star'}</button>` : ''}
    <span class="small muted">${hint}</span></div>`;
}

function placeHtml() {
  const me = game.players[game.you];
  return `<div class="panel"><h2>Place a stage</h2><div class="grid">${me.stages.unused.map(id => {
    const s = S(id);
    return `<button class="card" data-place="${id}"><b>${esc(s.name)}</b><span class="small muted">${s.frame}</span>${bonusGrid(s)}</button>`;
  }).join('')}</div></div>`;
}

function battleHtml() {
  const b = game.battle, you = game.you, st = S(b.stageId);
  const side = p => { const f = F(b.fighters[p]); return `<div class="fighter ${sideCls(p)}"><div class="small"><b>${who(p)}</b> · ${p === b.attacker ? 'launched' : 'defending'}</div><div class="fname">${esc(f.name)}</div>${chip(f.class)} <b>${f.power}</b>
    <div class="small" style="margin-top:6px">Items: ${b.played[p].map(x => esc(I(x.itemId).name) + (x.cancelled ? ' (cancelled)' : '') + (x.class ? ` → ${x.class}` : '')).join(', ') || 'none'}</div></div>`; };
  const mine = b.toAct === you;
  return `<div class="panel"><h2>Battle on ${esc(st.name)}</h2><p class="small muted">${st.text ? `${esc(st.text)} · ` : ''}${b.perfect ? 'Perfect launch +30 · ' : ''}up to ${b.maxItems} item${b.maxItems === 1 ? '' : 's'} each</p>
    <div class="versus">${side(you)}<div class="vs">VS</div>${side(1 - you)}</div>
    ${mine ? `<h3>Your move</h3><div class="row">${b.playable.map(id => I(id).effect === 'changeClass'
      ? `<select id="pkClass">${Object.keys(game.settings.classWheel).map(c => `<option>${c}</option>`).join('')}</select><button data-item="${id}">Play ${esc(I(id).name)}</button>`
      : `<button data-item="${id}" title="${esc(I(id).text)}">Play ${esc(I(id).name)}</button>`).join('')}<button class="ghost" id="pass">Pass</button></div>` : ''}</div>`;
}

function lastBattleHtml(lb) {
  const you = game.you;
  const tbl = p => `<table>${lb.score[p].lines.map(([l, v]) => `<tr><td>${esc(l)}</td><td>${v > 0 ? '+' : ''}${v}</td></tr>`).join('')}<tr class="total"><td>Total</td><td>${lb.score[p].total}</td></tr></table>`;
  return `<div class="panel"><h2>Last battle: ${esc(S(lb.stageId).name)}</h2>
    <p><b style="color:${lb.winner === you ? 'var(--ok)' : 'var(--bad)'}">${lb.winner === you ? 'You won' : 'They won'}</b></p>
    <h3 style="color:var(--you)">You</h3>${tbl(you)}<h3 style="color:var(--them)">Them</h3>${tbl(1 - you)}</div>`;
}

function meterHtml() {
  const L = game.launch;
  const mine = L.player === game.you;
  return `<div class="panel"><h2>${mine ? 'Launch!' : `${esc(game.players[L.player].name)} is launching ${esc(F(L.fighterId).name)}`}</h2><div class="meter" id="meter" tabindex="0" aria-label="Launch meter">
    <div class="zone" style="left:${(L.zoneCenter - L.zoneWidth / 2) * 100}%;width:${L.zoneWidth * 100}%"></div>
    <div class="perf" style="left:${(L.zoneCenter - L.perfectWidth / 2) * 100}%;width:${L.perfectWidth * 100}%"></div>
    <div class="marker" id="marker"></div><div class="timer" id="mtimer"></div></div>
    <p class="small muted">${L.occupied ? 'Occupied stage: smaller zone.' : 'Empty stage.'}${mine ? ' Press <kbd>Space</kbd>, click or tap to stop.' : ''}</p></div>`;
}

// ---------- the launch meter ----------
function markerAt(L, sec) { const s = L.start + (L.dir * sec) / L.sweepSeconds; const u = ((s % 2) + 2) % 2; return u <= 1 ? u : 2 - u; }
function startMeter(L) {
  stopMeter();
  meter = { L, t0: performance.now(), raf: 0, sent: false };
  const step = now => {
    if (!meter) return;
    const sec = (now - meter.t0) / 1000;
    const m = document.getElementById('marker'), t = document.getElementById('mtimer');
    if (m) m.style.left = markerAt(meter.L, sec) * 100 + '%';
    if (t) t.style.width = Math.min(100, (sec / meter.L.timeLimitSeconds) * 100) + '%';
    meter.raf = requestAnimationFrame(step);
  };
  meter.raf = requestAnimationFrame(step);
}
function stopMeter() { if (meter) cancelAnimationFrame(meter.raf); meter = null; }
function pressMeter() {
  if (!meter || meter.sent || !game || game.phase !== 'launch' || game.launch.player !== game.you) return;
  meter.sent = true;
  send({ type: 'stopLaunch', elapsedMs: performance.now() - meter.t0 });
}
function tryLaunch() {
  if (!game || game.phase !== 'turn' || game.current !== game.you || !ui.pickFighter || !ui.pickSlot || ui.mode) return;
  if (tryLaunch.sent === `${game.turn}|${game.log.length}`) return; // one request per state
  tryLaunch.sent = `${game.turn}|${game.log.length}`;
  send({ type: 'startLaunch', fighterId: ui.pickFighter, uid: ui.pickSlot });
}

// Space starts the launch (once a fighter and stage are picked) and stops the meter.
// Handled on the window in the capture phase so a focused button never eats it.
window.addEventListener('keydown', e => {
  if (e.code !== 'Space' || !game) return;
  const tag = document.activeElement && document.activeElement.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  e.preventDefault();
  e.stopPropagation();
  if (e.repeat) return;
  if (game.phase === 'launch') pressMeter();
  else if (game.phase === 'turn') tryLaunch();
}, true);
window.addEventListener('keyup', e => {
  if (e.code === 'Space' && game) { const t = document.activeElement && document.activeElement.tagName; if (t !== 'INPUT' && t !== 'SELECT' && t !== 'TEXTAREA') e.preventDefault(); }
}, true);

// ---------- wiring ----------
function bindGame() {
  const on = (id, fn) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
  const m = document.getElementById('meter'); if (m) m.onpointerdown = e => { e.preventDefault(); pressMeter(); };
  on('rematch', () => socket.emit('rematch'));
  on('pit', () => send({ type: 'pitfall', itemId: game.players[game.you].items.unused.find(id => I(id).effect === 'pitfall') }));
  on('nopit', () => send({ type: 'passReaction' }));
  on('pass', () => send({ type: 'battlePass' }));
  on('go', tryLaunch);
  on('peek', () => { ui.mode = ui.mode === 'peek' ? null : 'peek'; ui.warpFrom = null; render(); });
  on('warp', () => { ui.mode = ui.mode === 'warp' ? null : 'warp'; ui.warpFrom = null; render(); });
  $app.querySelectorAll('[data-item]').forEach(b => b.onclick = () => {
    const sel = document.getElementById('pkClass');
    send({ type: 'battleItem', itemId: b.dataset.item, chosenClass: sel ? sel.value : undefined });
  });
  $app.querySelectorAll('[data-place]').forEach(b => b.onclick = () => send({ type: 'placeStage', stageId: b.dataset.place }));
  $app.querySelectorAll('[data-pick]').forEach(b => b.onclick = () => { ui.pickFighter = ui.pickFighter === b.dataset.pick ? null : b.dataset.pick; render(); });
  $app.querySelectorAll('[data-slot]').forEach(b => b.onclick = () => {
    const uid = Number(b.dataset.slot);
    const me = game.players[game.you];
    if (ui.mode === 'peek') { send({ type: 'peek', itemId: me.items.unused.find(id => I(id).effect === 'peek'), uid }); ui.mode = null; return; }
    if (ui.mode === 'warp') {
      if (!ui.warpFrom) { ui.warpFrom = uid; return render(); }
      send({ type: 'warp', itemId: me.items.unused.find(id => I(id).effect === 'warp'), fromUid: ui.warpFrom, toUid: uid });
      ui.mode = null; ui.warpFrom = null; return;
    }
    ui.pickSlot = ui.pickSlot === uid ? null : uid; render();
  });
}
})();
