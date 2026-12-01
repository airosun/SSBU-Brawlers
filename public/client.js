// Basic test client for SSBU Brawlers. It only shows what the server sends and
// sends actions back; every rule is checked on the server. Step 6 replaces the look.
(() => {
const socket = io();
const $app = document.getElementById('app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let D = null; // game data from /api/data
let lobby = null, game = null;
let ui = { fighters: [], stages: {}, items: {}, search: '', pickFighter: null, pickSlot: null, warpFrom: null, mode: null };
let meter = null; // running launch animation

const F = id => D.fighters.find(f => f.id === id);
const S = id => D.stages.find(s => s.id === id);
const I = id => D.items.find(i => i.id === id);
const chip = cls => `<span class="chip" style="background:var(--${cls})">${cls}</span>`;
const send = a => socket.emit('action', a);

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 3500);
}

const saved = (() => { try { return JSON.parse(localStorage.getItem('ssbuSeat') || 'null'); } catch { return null; } })();
socket.on('connect', () => { if (saved && !lobby) socket.emit('joinRoom', saved); });
socket.on('seat', ({ code, token }) => { try { localStorage.setItem('ssbuSeat', JSON.stringify({ code, token })); } catch {} });
socket.on('problem', toast);
socket.on('event', e => { if (e.type === 'peek') toast(`The face-down stage is ${S(e.stageId).name}.`); });
socket.on('state', st => {
  const prevLaunch = game && game.launch;
  lobby = st.lobby; game = st.game;
  if (game && game.launch && (!prevLaunch || prevLaunch.startedAt !== game.launch.startedAt)) startMeter(game.launch);
  if (!game || !game.launch) stopMeter();
  if (game && game.phase !== 'turn') { ui.pickFighter = ui.pickSlot = ui.warpFrom = ui.mode = null; }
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
  $app.innerHTML = `<div class="panel" style="max-width:520px">
    <h2>Play SSBU Brawlers</h2>
    <p class="muted">Create a room and send the code to a friend, or join theirs.</p>
    <p><input id="name" placeholder="Your name" maxlength="20" style="width:100%"></p>
    <div class="row"><button id="create">Create room</button><label class="small"><input type="checkbox" id="luck" style="min-height:0"> Luck mode (roll instead of the meter)</label></div>
    <h3>Play vs CPU</h3>
    <div class="row"><select id="level"><option value="easy">Easy</option><option value="normal" selected>Normal</option><option value="hard">Hard</option></select><button class="ghost" id="cpu">Play vs CPU</button></div>
    <h3>Join a room</h3>
    <div class="row"><input id="code" placeholder="Code" maxlength="4" style="width:110px;text-transform:uppercase"><button class="ghost" id="join">Join</button></div>
  </div>`;
  const name = () => document.getElementById('name').value;
  document.getElementById('create').onclick = () => socket.emit('createRoom', { name: name(), luckMode: document.getElementById('luck').checked });
  document.getElementById('cpu').onclick = () => socket.emit('createRoom', { name: name(), luckMode: document.getElementById('luck').checked, vsCpu: true, cpuLevel: document.getElementById('level').value });
  document.getElementById('join').onclick = () => socket.emit('joinRoom', { code: document.getElementById('code').value, name: name() });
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
    `<button class="card ${ui.stages[fr] === s.id ? 'sel' : ''}" data-s="${s.id}" data-fr="${fr}"><b>${esc(s.name)}</b><span class="small">${stageBonusText(s)}</span>${s.text ? `<div class="small muted">${esc(s.text)}</div>` : ''}</button>`).join('')}</div>`).join('')}</div>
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

function stageBonusText(s) {
  return Object.entries(s.bonus).map(([c, v]) => `${c} ${v > 0 ? '+' : ''}${v}`).join(' · ');
}

function renderGame() {
  const g = game, you = g.you, opp = 1 - you, me = g.players[you], them = g.players[opp];
  const myTurn = g.current === you;
  let status = '';
  if (g.phase === 'loadout') status = 'Waiting for your opponent to lock in their loadout…';
  else if (g.phase === 'setup') status = me.setupPlaced ? 'Waiting for your opponent to place a stage…' : 'Place 1 stage face down to build the field.';
  else if (g.phase === 'refill') status = g.refillBy === you ? 'Place a new stage on the field.' : 'Your opponent is placing a new stage…';
  else if (g.phase === 'turn') status = myTurn ? 'Your turn: pick a fighter, then a stage, then launch.' : `${esc(them.name)}'s turn…`;
  else if (g.phase === 'launch') status = g.launch.player === you ? 'Stop the marker in the yellow zone! Click, tap or press Space.' : `${esc(them.name)} is launching…`;
  else if (g.phase === 'reaction') status = g.reaction.player === you ? 'Your opponent landed. Play Pitfall to send them back?' : 'Your opponent is deciding whether to react…';
  else if (g.phase === 'battle') status = g.battle.toAct === you ? 'Battle! Play an item or pass.' : 'Battle! Waiting for your opponent…';
  else if (g.phase === 'over') status = g.winner === 'draw' ? 'Draw!' : g.winner === you ? 'You win!' : `${esc(them.name)} wins.`;

  $app.innerHTML = `<div class="cols"><div>
    <div class="panel"><div class="banner">${status}</div>
      <div class="row small"><span>You: <b>${me.stages.won.length}</b> / ${g.settings.winsNeeded} stages</span><span>${esc(them.name)}: <b>${them.stages.won.length}</b> / ${g.settings.winsNeeded}</span></div>
      ${g.phase === 'over' ? `<p>${esc(g.endReason)}</p><button id="rematch">Rematch</button>` : ''}
    </div>
    ${g.phase === 'launch' ? meterHtml() : ''}
    ${g.phase === 'battle' ? battleHtml() : ''}
    ${g.phase === 'reaction' && g.reaction.player === you ? `<div class="panel row"><button id="pit">Play Pitfall</button><button class="ghost" id="nopit">Let it stand</button></div>` : ''}
    <div class="panel"><h2>Field</h2><div class="field">${g.field.map(slotHtml).join('') || '<p class="muted">No stages on the field.</p>'}</div>
      ${g.phase === 'turn' && myTurn ? turnControls() : ''}</div>
    ${(g.phase === 'setup' && !me.setupPlaced) || (g.phase === 'refill' && g.refillBy === you) ? placeHtml() : ''}
    <div class="panel"><h2>Your hand</h2>
      <h3>Fighters</h3><div class="grid">${me.fighters.unused.map(id => fighterCard(id, g.phase === 'turn' && myTurn)).join('') || '<span class="muted small">None ready</span>'}</div>
      <h3>Items</h3><div class="grid">${me.items.unused.map(id => `<div class="card"><b>${esc(I(id).name)}</b><span class="small muted">${esc(I(id).text)}</span></div>`).join('') || '<span class="muted small">None left</span>'}</div>
      <h3>Stages not placed</h3><p class="small">${me.stages.unused.map(id => esc(S(id).name)).join(', ') || 'None'}</p>
      <p class="small muted">Defeated: ${me.fighters.defeated.map(id => esc(F(id).name)).join(', ') || 'none'} · Stages won: ${me.stages.won.map(id => esc(S(id).name)).join(', ') || 'none'}</p>
    </div>
  </div><div>
    <div class="panel"><h2>${esc(them.name)}</h2>
      <p class="small">${them.fighters.unusedCount} fighters ready · ${them.items.unusedCount} items left · ${them.stages.unusedCount} stages not placed</p>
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
  const label = st ? `${esc(st.name)} <span class="chip" style="background:#555">${st.frame}</span>${f.faceUp ? '' : f.placedBy === you ? ' <span class="small muted">(yours, face down)</span>' : ' <span class="small muted">(peeked)</span>'}` : 'Face-down stage';
  const clickable = g.phase === 'turn' && g.current === you;
  return `<button class="slot ${ui.pickSlot === f.uid || ui.warpFrom === f.uid ? 'sel' : ''}" ${clickable ? `data-slot="${f.uid}"` : 'disabled'}>
    <b>${label}</b>${st ? `<div class="small muted">${stageBonusText(st)}</div>` : ''}
    <div class="who">${occ ? `<span class="${f.occupant.player === you ? 'mine' : 'theirs'}">${f.occupant.player === you ? 'Your' : 'Their'}</span> ${esc(occ.name)} ${chip(occ.class)} ${occ.power}` : '<span class="muted">Empty</span>'}</div></button>`;
}

function turnControls() {
  const me = game.players[game.you];
  const trophy = me.items.unused.find(id => I(id).effect === 'peek');
  const warp = me.items.unused.find(id => I(id).effect === 'warp');
  let hint = ui.mode === 'peek' ? 'Click a face-down stage to look at it.' : ui.mode === 'warp' ? (ui.warpFrom ? 'Now click an empty stage to move to.' : 'Click one of your standing fighters.') : '';
  return `<div class="row" style="margin-top:12px">
    <button id="go" ${ui.pickFighter && ui.pickSlot && !ui.mode ? '' : 'disabled'}>Launch${ui.pickFighter ? ` ${esc(F(ui.pickFighter).name)}` : ''}</button>
    ${trophy ? `<button class="ghost" id="peek">${ui.mode === 'peek' ? 'Cancel' : 'Use Assist Trophy'}</button>` : ''}
    ${warp ? `<button class="ghost" id="warp">${ui.mode === 'warp' ? 'Cancel' : 'Use Warp Star'}</button>` : ''}
    <span class="small muted">${hint}</span></div>`;
}

function placeHtml() {
  const me = game.players[game.you];
  return `<div class="panel"><h2>Place a stage</h2><div class="grid">${me.stages.unused.map(id => {
    const s = S(id);
    return `<button class="card" data-place="${id}"><b>${esc(s.name)}</b><span class="chip" style="background:#555">${s.frame}</span><div class="small">${stageBonusText(s)}</div></button>`;
  }).join('')}</div></div>`;
}

function battleHtml() {
  const b = game.battle, you = game.you, st = S(b.stageId);
  const side = p => { const f = F(b.fighters[p]); return `<div><b class="${p === you ? 'mine' : 'theirs'}">${p === you ? 'You' : 'Them'}${p === b.attacker ? ' (launched)' : ' (defending)'}</b><br>${esc(f.name)} ${chip(f.class)} ${f.power}
    <div class="small muted">Items: ${b.played[p].map(x => esc(I(x.itemId).name) + (x.cancelled ? ' (cancelled)' : '') + (x.class ? ` → ${x.class}` : '')).join(', ') || 'none'}</div></div>`; };
  const mine = b.toAct === you;
  return `<div class="panel"><h2>Battle on ${esc(st.name)}</h2><p class="small muted">${stageBonusText(st)}${st.text ? ` · ${esc(st.text)}` : ''}${b.perfect ? ' · Perfect launch +30' : ''} · up to ${b.maxItems} item${b.maxItems === 1 ? '' : 's'} each</p>
    <div class="field">${side(b.attacker)}${side(b.defender)}</div>
    ${mine ? `<h3>Your move</h3><div class="row">${b.playable.map(id => I(id).effect === 'changeClass'
      ? `<select id="pkClass">${Object.keys(game.settings.classWheel).map(c => `<option>${c}</option>`).join('')}</select><button data-item="${id}">Play ${esc(I(id).name)}</button>`
      : `<button data-item="${id}" title="${esc(I(id).text)}">Play ${esc(I(id).name)}</button>`).join('')}<button class="ghost" id="pass">Pass</button></div>` : ''}</div>`;
}

function lastBattleHtml(lb) {
  const you = game.you;
  const tbl = p => `<table>${lb.score[p].lines.map(([l, v]) => `<tr><td>${esc(l)}</td><td>${v > 0 ? '+' : ''}${v}</td></tr>`).join('')}<tr class="total"><td>Total</td><td>${lb.score[p].total}</td></tr></table>`;
  return `<div class="panel"><h2>Last battle: ${esc(S(lb.stageId).name)}</h2>
    <p><b class="${lb.winner === you ? 'mine' : 'theirs'}">${lb.winner === you ? 'You won' : 'They won'}</b></p>
    <h3>You</h3>${tbl(you)}<h3>Them</h3>${tbl(1 - you)}</div>`;
}

function meterHtml() {
  const L = game.launch;
  return `<div class="panel"><div class="meter" id="meter" tabindex="0" aria-label="Launch meter">
    <div class="zone" style="left:${(L.zoneCenter - L.zoneWidth / 2) * 100}%;width:${L.zoneWidth * 100}%"></div>
    <div class="perf" style="left:${(L.zoneCenter - L.perfectWidth / 2) * 100}%;width:${L.perfectWidth * 100}%"></div>
    <div class="marker" id="marker"></div><div class="timer" id="mtimer"></div></div>
    <p class="small muted">${L.occupied ? 'Stage with an opponent: smaller zone.' : 'Empty stage.'}</p></div>`;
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
document.addEventListener('keydown', e => {
  if (e.code === 'Space' && game && game.phase === 'launch' && !['INPUT', 'SELECT'].includes(document.activeElement.tagName)) { e.preventDefault(); pressMeter(); }
});

// ---------- wiring ----------
function bindGame() {
  const on = (id, fn) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
  const m = document.getElementById('meter'); if (m) m.onpointerdown = e => { e.preventDefault(); pressMeter(); };
  on('rematch', () => socket.emit('rematch'));
  on('pit', () => send({ type: 'pitfall', itemId: game.players[game.you].items.unused.find(id => I(id).effect === 'pitfall') }));
  on('nopit', () => send({ type: 'passReaction' }));
  on('pass', () => send({ type: 'battlePass' }));
  on('go', () => send({ type: 'startLaunch', fighterId: ui.pickFighter, uid: ui.pickSlot }));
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
