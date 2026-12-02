// SSBU Brawlers client. It only shows what the server sends and sends actions
// back; every rule is checked on the server.
(() => {
const socket = io();
const $app = document.getElementById('app');
const $fx = document.getElementById('fx');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let D = null; // game data from /api/data
let lobby = null, game = null;
let ui = { step: 1, stageFilter: 'all', itemFilter: 'all', stageSort: 'team', stageSearch: '', itemSearch: '', fighters: [], stages: {}, items: {}, search: '', sort: 'name', pickFighter: null, pickSlot: null, warpFrom: null, mode: null };
const seenLines = new Set(); // battle bonus lines already shown, so only new ones animate
let meter = null; // running launch animation
let lastLanding = null; // { who, hit, perfect, fighterId, battle }
const seenFaceUp = new Set();
const seenOccupant = new Map();

const F = id => D.fighters.find(f => f.id === id);
const S = id => D.stages.find(s => s.id === id);
const I = id => D.items.find(i => i.id === id);
const SIG = fighterId => D.items.find(i => i.signature && i.fighter === fighterId);
// One item card: signature items get a gold edge and their fighter's name.
function itemCard(it, { tag = 'div', sel = false, dim = false, attrs = '', extra = '' } = {}) {
  return `<${tag} class="icard ${it.color} ${it.signature ? 'sig' : ''} ${sel ? 'sel' : ''} ${dim ? 'dim' : ''}" ${attrs} data-hasimg>${imgTag('items', it.id, 'iimg')}<span class="cost">${'●'.repeat(it.cost)}<span class="sr">${it.cost} points</span></span>${it.signature ? `<span class="sig-tag">★ ${esc(F(it.fighter).name)}</span>` : ''}<b>${esc(it.name)}</b><span>${esc(it.text)}</span>${extra}</${tag}>`;
}
const chip = cls => `<span class="chip" style="background:var(--${cls})">${classIcon(cls, 13)}${cls}</span>`;
const send = a => socket.emit('action', a);
const isMe = p => game && p === game.you;
const who = p => (isMe(p) ? 'You' : esc(game.players[p].name));
const sideCls = p => (isMe(p) ? 'you' : 'them');

// Log lines: item and stage names get a hover/tap tooltip with their effect.
let tipTerms = null;
function logHtml(line) {
  if (!tipTerms) {
    tipTerms = [
      ...D.items.map(i => ({ name: i.name, tip: `${i.color} item: ${i.text}`, cls: `tip-${i.color}` })),
      ...D.stages.map(st => ({ name: st.name, tip: `${st.frame} stage: ${CLASS_ORDER.map(c => `${c} ${st.bonus[c] > 0 ? '+' : ''}${st.bonus[c]}`).join(', ')}${st.text ? `. ${st.text}` : ''}`, cls: 'tip-stage' })),
    ].sort((a, b) => b.name.length - a.name.length)
      .map(t => ({ ...t, re: new RegExp(esc(t.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g') }));
  }
  let html = esc(line);
  const slots = [];
  for (const t of tipTerms) {
    html = html.replace(t.re, m => { slots.push(`<span class="tip ${t.cls}" tabindex="0" data-tip="${esc(t.tip)}">${m}</span>`); return `\u0000${slots.length - 1}\u0000`; });
  }
  return html.replace(/\u0000(\d+)\u0000/g, (_, i) => slots[i]);
}

// one floating tooltip for log terms (hover on desktop, tap or focus on touch screens)
function showTip(el) {
  const t = document.getElementById('tooltip');
  t.textContent = el.dataset.tip; t.hidden = false;
  const r = el.getBoundingClientRect(), w = Math.min(280, window.innerWidth - 16);
  t.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + 'px';
  const h = t.offsetHeight;
  t.style.top = (r.top - h - 8 > 8 ? r.top - h - 8 : r.bottom + 8) + 'px';
}
const hideTip = () => { const t = document.getElementById('tooltip'); if (t) t.hidden = true; };
document.addEventListener('mouseover', e => { const el = e.target.closest && e.target.closest('.tip'); if (el) showTip(el); });
document.addEventListener('mouseout', e => { if (e.target.closest && e.target.closest('.tip')) hideTip(); });
document.addEventListener('focusin', e => { if (e.target.classList && e.target.classList.contains('tip')) showTip(e.target); });
document.addEventListener('focusout', hideTip);
document.addEventListener('scroll', hideTip, true);

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 3500);
}

// The class a battling fighter counts as right now (a Poké Ball can change it).
function battleClass(p) {
  const b = game && game.battle;
  if (!b) return null;
  if (b.classes) return b.classes[p];
  const pb = [...b.played[p]].reverse().find(x => x.class && !x.cancelled);
  return pb ? pb.class : F(b.fighters[p]).class;
}

// Poké Ball: pick a class, with a preview of what each class would get in this battle.
function showClassPicker(itemId) {
  const b = game.battle, you = game.you, st = S(b.stageId), oppClass = battleClass(1 - you), wheel = D.settings.classWheel;
  const adv = st.effect === 'noClassAdvantage' ? 0 : st.effect === 'doubleClassAdvantage' ? 2 * D.settings.classAdvantage : D.settings.classAdvantage;
  const preview = c => {
    const bonus = (st.effect === 'swapBonus' ? st.bonus[oppClass] : st.bonus[c]) * (st.effect === 'doubleStageBonus' ? 2 : 1);
    const iWin = st.effect === 'reverseAdvantage' ? wheel[oppClass] === c : wheel[c] === oppClass;
    const theyWin = st.effect === 'reverseAdvantage' ? wheel[c] === oppClass : wheel[oppClass] === c;
    const advTxt = adv && iWin ? `<span class="pos">+${adv} class advantage</span>` : adv && theyWin ? `<span class="neg">they get +${adv}</span>` : '<span class="muted">even matchup</span>';
    return `<button class="classpick" data-class="${c}" style="--fc:var(--${c})"><b>${classIcon(c, 16)} ${c}${c === battleClass(you) ? ' (now)' : ''}</b>
      <span>Stage bonus <b class="${bonus > 0 ? 'pos' : bonus < 0 ? 'neg' : ''}">${bonus > 0 ? '+' : ''}${bonus}</b></span><span>${advTxt}</span></button>`;
  };
  const m = document.getElementById('modal');
  m.innerHTML = `<div class="modal-card" role="dialog" aria-label="Choose a class"><div class="row" style="justify-content:space-between"><h2 style="margin:0">${esc(I(itemId).name)}: choose a class</h2><button class="ghost" id="closePick">Cancel</button></div>
    <p class="small muted" style="text-align:left">Your fighter counts as this class for the rest of this battle. Their opponent is a <b>${esc(oppClass)}</b> on <b>${esc(st.name)}</b>.</p>
    <div class="classgrid">${CLASS_ORDER.map(preview).join('')}</div></div>`;
  m.hidden = false;
  document.getElementById('closePick').onclick = () => (m.hidden = true);
  m.onclick = e => { if (e.target === m) m.hidden = true; };
  m.querySelectorAll('[data-class]').forEach(btn => btn.onclick = () => {
    m.hidden = true;
    ui.scrollToField = true;
    send({ type: 'battleItem', itemId, chosenClass: btn.dataset.class });
  });
}

// Items that need a choice before they're played. Weapon Get uses the choice of the item it copies.
function choiceKind(itemId) {
  const it = I(itemId);
  const src = it.sig === 'weapon-get' ? I(game.players[1 - game.you].items.used.slice().reverse().find(id => !I(id).signature && I(id).timing === 'battle') || itemId) : it;
  if (src.effect === 'changeClass') return 'choose a class';
  return { switch: 'choose a Pokémon', 'monado-arts': 'choose an Art', 'aegis-core': 'choose Pyra or Mythra', 'command-menu': 'choose a command' }[src.sig] || null;
}
const CHOICE_TEXT = {
  switch: [['Rushdown', 'Squirtle: counts as Rushdown, +30'], ['Grappler', 'Ivysaur: counts as Grappler, +30'], ['Heavy', 'Charizard: counts as Heavy, +30']],
  'monado-arts': [['buster', 'Buster: +120'], ['shield', "Shield: Shulk can't be defeated this battle"], ['speed', 'Speed: +60, and Shulk wins ties']],
  'aegis-core': [['pyra', 'Pyra: +150, then she rests'], ['mythra', 'Mythra: +80, and she wins ties']],
};
function showChoicePicker(itemId) {
  const it = I(itemId);
  if (choiceKind(itemId) === 'choose a class') return showClassPicker(itemId);
  const opts = it.sig === 'command-menu'
    ? (game.battle.heroOptions[game.you] || []).map(c => [c, `${D.commands[c].name}: ${D.commands[c].text}`])
    : CHOICE_TEXT[it.sig];
  const send1 = v => it.sig === 'switch' ? { chosenClass: v } : { choice: v };
  const m = document.getElementById('modal');
  m.innerHTML = `<div class="modal-card" role="dialog" aria-label="${esc(it.name)}"><div class="row" style="justify-content:space-between"><h2 style="margin:0">★ ${esc(it.name)}</h2><button class="ghost" id="closePick">Cancel</button></div>
    <p class="small muted" style="text-align:left">${esc(it.text)}</p>
    <div class="classgrid">${opts.map(([v, label]) => `<button class="classpick" data-v="${v}"><b>${esc(label.split(':')[0])}</b><span>${esc(label.split(':').slice(1).join(':').trim())}</span></button>`).join('')}</div></div>`;
  m.hidden = false;
  document.getElementById('closePick').onclick = () => (m.hidden = true);
  m.onclick = e => { if (e.target === m) m.hidden = true; };
  m.querySelectorAll('[data-v]').forEach(btn => btn.onclick = () => {
    m.hidden = true; ui.scrollToField = true;
    send({ type: 'battleItem', itemId, ...send1(btn.dataset.v) });
  });
}

// ---------- stage background during a battle ----------
let bgStage = null;
function updateBackground() {
  const el = document.getElementById('stagebg');
  if (!el || !D) return;
  if (game && game.battle) bgStage = game.battle.stageId;
  else if (!fxBusy) bgStage = null; // keep it while the result animation plays
  if (!bgStage) { el.classList.remove('on'); document.body.classList.remove('in-battle'); return; }
  const st = S(bgStage);
  if (el.dataset.stage !== bgStage + stageImg(st)) {
    el.dataset.stage = bgStage + stageImg(st);
    const art = `url("data:image/svg+xml,${encodeURIComponent(cardArt(st))}")`;
    el.style.backgroundImage = `url("/images/stages/${stageImg(st)}.png"), ${art}`;
  }
  el.classList.add('on');
  document.body.classList.add('in-battle');
}

// ---------- animation queue ----------
const fxQueue = [];
let fxBusy = false;
// original simple silhouettes for the Dracula's Castle animation
const BAT_SVG = `<svg viewBox="0 0 64 32" aria-hidden="true"><path fill="currentColor" d="M32 10c-1.6 0-2.6-3-2.6-3L28 10c-3-.4-5 1-6.5 3.2C19 9 14 6.5 8 7c2 2 2.5 4.6 2 7C6.5 12.5 3 13 0 15.5c4 0 7 1.4 9 4 2-1.3 5-1.4 7 .3 1.5-1.8 4.6-2.2 7-.6 2 1.6 4.8 4 9 6.8 4.2-2.8 7-5.2 9-6.8 2.4-1.6 5.5-1.2 7 .6 2-1.7 5-1.6 7-.3 2-2.6 5-4 9-4-3-2.5-6.5-3-10-1.5-.5-2.4 0-5 2-7-6-.5-11 2-13.5 6.2C41 11 39 9.6 36 10l-1.4-3s-1 3-2.6 3z"/></svg>`;
const SKULL_SVG = `<svg viewBox="0 0 100 100" aria-hidden="true"><g stroke="#f4ece0" stroke-width="10" stroke-linecap="round"><line x1="14" y1="62" x2="86" y2="94"/><line x1="86" y1="62" x2="14" y2="94"/></g>
  <g fill="#f4ece0"><circle cx="10" cy="60" r="7"/><circle cx="18" cy="56" r="7"/><circle cx="90" cy="60" r="7"/><circle cx="82" cy="56" r="7"/><circle cx="10" cy="96" r="7"/><circle cx="18" cy="99" r="6"/><circle cx="90" cy="96" r="7"/><circle cx="82" cy="99" r="6"/>
  <path d="M50 6C30 6 18 20 18 38c0 10 5 17 12 21v10h40V59c7-4 12-11 12-21C82 20 70 6 50 6z"/></g>
  <g fill="#1a0a0c"><ellipse cx="37" cy="40" rx="9" ry="10"/><ellipse cx="63" cy="40" rx="9" ry="10"/><path d="M50 50l-6 10h12z"/><rect x="38" y="63" width="4" height="7"/><rect x="48" y="63" width="4" height="7"/><rect x="58" y="63" width="4" height="7"/></g></svg>`;
function fx(html, ms) { fxQueue.push({ html, ms }); if (!fxBusy) nextFx(); }
function nextFx() {
  const item = fxQueue.shift();
  if (!item) { fxBusy = false; $fx.hidden = true; $fx.innerHTML = ''; updateBackground(); return; }
  fxBusy = true;
  $fx.hidden = false;
  $fx.innerHTML = item.html;
  clearTimeout(nextFx.t);
  nextFx.t = setTimeout(nextFx, item.ms);
}
function clearFx() { fxQueue.length = 0; clearTimeout(nextFx.t); fxBusy = false; $fx.hidden = true; $fx.innerHTML = ''; }

// Original abstract card art, generated from the stage name (no official artwork).
function hash(str) { let h = 2166136261; for (const c of str) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
function cardArt(st) {
  const h = hash(st.id), hue = h % 360, hue2 = (hue + 40 + (h >> 8) % 80) % 360, kind = (h >> 4) % 4;
  const shapes = [];
  for (let i = 0; i < 7; i++) {
    const r = ((h >> (i * 3)) % 40) + 14, x = ((h >> (i * 2)) % 100), y = ((h >> (i * 5)) % 100);
    if (kind === 0) shapes.push(`<circle cx="${x}" cy="${y}" r="${r}" fill="hsla(${(hue2 + i * 18) % 360},80%,60%,.22)"/>`);
    else if (kind === 1) shapes.push(`<rect x="${x - r / 2}" y="${y - r / 2}" width="${r}" height="${r}" transform="rotate(${i * 23} ${x} ${y})" fill="hsla(${(hue2 + i * 18) % 360},80%,62%,.22)"/>`);
    else if (kind === 2) shapes.push(`<path d="M${x} ${y - r}L${x + r} ${y + r}L${x - r} ${y + r}Z" fill="hsla(${(hue2 + i * 18) % 360},80%,60%,.22)"/>`);
    else shapes.push(`<circle cx="50" cy="60" r="${10 + i * 9}" fill="none" stroke="hsla(${(hue2 + i * 12) % 360},85%,65%,.35)" stroke-width="2"/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><defs><linearGradient id="g${h}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},55%,28%)"/><stop offset="1" stop-color="hsl(${hue2},60%,14%)"/></linearGradient></defs>
    <rect width="100" height="100" fill="url(#g${h})"/>${shapes.join('')}<path d="M0 78 Q50 ${64 + (h % 12)} 100 78 L100 100 L0 100Z" fill="rgba(0,0,0,.35)"/></svg>`;
}
const CLASS_ORDER = ['Swordie', 'Heavy', 'Zoner', 'Rushdown', 'Grappler', 'Brawler'];
// Which image file a stage uses: this game's pick for multi-image stages (Town and City), else its id.
const stageImg = st => (game && game.stageArt && game.stageArt[st.id]) || (st.images && st.images[0]) || st.id;
// A stage drawn as a trading card. opts: size ('sm'|'lg'|'mini'), down, flip, deal ('top'|'bottom'), tag, sel, target, attrs, standing (html)
function stageCard(st, opts = {}) {
  const cls = ['scard', opts.size || '', opts.down ? 'down' : '', opts.flip ? 'flip' : '', opts.deal ? `deal-${opts.deal}` : '', opts.sel ? 'sel' : '', opts.target ? 'target' : '', opts.attrs ? 'clickable' : ''].join(' ');
  const front = st ? `<div class="face front ${st.frame}">
      <div class="title"><span class="nm">${esc(st.name)}</span><span class="fr">${st.frame}</span></div>
      <div class="art">${cardArt(st)}<img src="/images/stages/${stageImg(st)}.png" alt="" loading="lazy" onerror="this.remove()"></div>
      <div class="stats ${opts.hl && opts.hl.length ? 'has-hl' : ''}">${CLASS_ORDER.map(c => { const v = st.bonus[c]; return `<span class="${opts.hl && opts.hl.includes(c) ? 'hl' : ''}"><span><i style="background:var(--${c})"></i>${c}</span><b class="${v > 0 ? 'pos' : v < 0 ? 'neg' : ''}">${v > 0 ? '+' : ''}${v}</b></span>`; }).join('')}</div>
      ${st.text ? `<div class="rule">${esc(st.text)}</div>` : ''}
    </div>` : '<div class="face front Silver"></div>';
  const tagName = opts.tag ? `<span class="tag">${opts.tag}</span>` : '';
  const el = opts.attrs ? 'button' : 'div';
  return `<${el} class="${cls}" ${opts.attrs || ''} ${opts.label ? `aria-label="${esc(opts.label)}"` : ''}>${tagName}${opts.badge || ''}<div class="inner">${front}<div class="face back"><div class="seal">SB</div></div></div>${opts.standing || ''}</${el}>`;
}
// Images live in /images/fighters, /images/stages and /images/items, named by id (e.g. mario.png).
// A missing image simply falls back to the text design.
const imgTag = (folder, id, cls = '') => `<img class="${cls}" src="/images/${folder}/${imageName(folder, id)}.png" alt="" loading="lazy" onerror="this.closest('[data-hasimg]')?.classList.add('noimg');this.remove()">`;
// Some images are named differently from the id (an "image" field), and Pyra/Mythra shows
// whichever of the two Aegis Core picked, for that battle.
function imageName(folder, id) {
  if (folder === 'items') return (I(id) || {}).image || id;
  if (folder === 'fighters') {
    if (id === 'pyra-mythra') {
      const b = game && game.battle;
      if (b) {
        const p = [0, 1].find(x => b.fighters[x] === 'pyra-mythra');
        const rec = p === undefined ? null : [...b.played[p]].reverse().find(r => !r.cancelled && (I(r.itemId) || {}).sig === 'aegis-core' && r.choice);
        return rec ? rec.choice : id;
      }
      return ui.aegisArt || id;
    }
    return (F(id) || {}).image || id;
  }
  return id;
}
function token(id, opts = {}) {
  const f = F(id);
  const el = opts.attrs ? 'button' : 'div';
  return `<${el} class="token ${opts.side || ''} ${opts.sel ? 'sel' : ''} ${opts.out ? 'out' : ''}" data-hasimg style="--c:var(--${f.class})" ${opts.attrs || ''}>${imgTag('fighters', id, 'portrait')}<span class="nm">${esc(f.name)}</span>${chip(f.class)}<span class="pw">${f.power}</span>${opts.label ? `<span class="tlabel">${opts.label}</span>` : ''}</${el}>`;
}
// A fighter standing on a stage card: their image on a round base, like a figure on a stand.
function figure(id, side, clsOverride) {
  const f = F(id);
  const cls = clsOverride || f.class;
  return `<div class="figure ${side} ${clsOverride && clsOverride !== f.class ? 'changed' : ''}" data-hasimg style="--cls:var(--${cls})" title="${clsOverride && clsOverride !== f.class ? `${esc(f.class)} → ${esc(cls)} for this battle` : ''}">${imgTag('fighters', id, 'fig-img')}<div class="fig-fallback">${esc(f.name)}</div>
    <div class="base"><img class="base-emblem" src="${CLASS_ICON_URL(cls)}" alt="" aria-hidden="true" onerror="this.remove()"></div><span class="fig-class"><b>${esc(f.name)}</b> ${f.power} · ${cls}</span></div>`;
}
function wheelSvg() {
  const order = []; let c = Object.keys(D.settings.classWheel)[0];
  for (let i = 0; i < 6; i++) { order.push(c); c = D.settings.classWheel[c]; }
  const R = 140, cx = 240, cy = 214, r = 44;
  // the icons' artwork fills about 86% of the image, so this leaves a small gap inside the circle
  const img = (2 * r - 7) / 0.86;
  // each class name sits just outside its circle, pointing away from the middle, so it never crosses an arrow
  const pos = order.map((cl, i) => {
    const a = -Math.PI / 2 + (i * Math.PI * 2) / 6, ca = Math.cos(a), sa = Math.sin(a);
    const x = cx + R * ca, y = cy + R * sa;
    const side = Math.abs(ca) < 0.2 ? 'middle' : ca > 0 ? 'start' : 'end';
    const lx = side === 'middle' ? x : x + ca * (r + 8), ly = side === 'middle' ? y + sa * (r + 14) : y + sa * (r + 6) + (sa > 0 ? 6 : -6);
    return { cl, x, y, lx, ly, anchor: side };
  });
  const arrows = pos.map((p, i) => {
    const q = pos[(i + 1) % 6];
    const dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy), ux = dx / len, uy = dy / len;
    return `<line x1="${p.x + ux * (r + 5)}" y1="${p.y + uy * (r + 5)}" x2="${q.x - ux * (r + 9)}" y2="${q.y - uy * (r + 9)}" stroke="#d9b0b6" stroke-width="3" marker-end="url(#wa)"/>`;
  }).join('');
  const nodes = pos.map(p => `<g><circle cx="${p.x}" cy="${p.y}" r="${r}" fill="var(--${p.cl})"/>
    <image href="${CLASS_ICON_URL(p.cl)}" x="${p.x - img / 2}" y="${p.y - img / 2}" width="${img}" height="${img}" style="filter:invert(1)"/>
    <text x="${p.lx}" y="${p.ly}" text-anchor="${p.anchor}" dominant-baseline="middle" font-size="13" font-weight="800" fill="#fff">${p.cl}</text></g>`).join('');
  return `<svg viewBox="0 0 480 432" width="100%" style="max-width:460px" role="img" aria-label="Class wheel: each class beats the next one clockwise">
    <defs><marker id="wa" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="#d9b0b6"/></marker></defs>
    ${arrows}${nodes}<text x="${cx}" y="${cy - 4}" text-anchor="middle" font-size="13" fill="#d9b0b6">arrow points to</text><text x="${cx}" y="${cy + 14}" text-anchor="middle" font-size="13" fill="#d9b0b6">the class it beats</text></svg>`;
}
function showWheel() {
  const m = document.getElementById('modal');
  m.innerHTML = `<div class="modal-card" role="dialog" aria-label="Class wheel"><div class="row" style="justify-content:space-between"><h2 style="margin:0">Class wheel</h2><button class="ghost" id="closeWheel">Close</button></div>
    ${wheelSvg()}<p class="small">If your fighter's class beats your opponent's, it gets <b>+${D.settings.classAdvantage}</b> in the battle. Every other matchup is even.</p></div>`;
  m.hidden = false;
  document.getElementById('closeWheel').onclick = () => (m.hidden = true);
  m.onclick = e => { if (e.target === m) m.hidden = true; };
}
document.addEventListener('keydown', e => { if (e.key === 'Escape') { const m = document.getElementById('modal'); if (m) m.hidden = true; } });

function bonusGrid(st) {
  return `<div class="bonuses">${Object.entries(st.bonus).map(([c, v]) => `<span>${c} <b class="${v > 0 ? 'pos' : v < 0 ? 'neg' : ''}">${v > 0 ? '+' : ''}${v}</b></span>`).join('')}</div>`;
}

function notice(html) {
  const n = document.getElementById('notice');
  if (!n) return;
  n.innerHTML = html; n.hidden = false;
  clearTimeout(notice.t); notice.t = setTimeout(() => (n.hidden = true), 3000);
}

function playEvent(e) {
  if (!game) return;
  if (e.type === 'launchStarted') {
    const L = e.launch, tgt = game.field.find(x => x.uid === L.uid);
    const where = tgt && tgt.stageId ? S(tgt.stageId).name : 'a face-down stage';
    const occ = tgt && tgt.occupant ? (isMe(tgt.occupant.player) ? `your ${esc(F(tgt.occupant.fighterId).name)}` : `${esc(F(tgt.occupant.fighterId).name)}`) : null;
    if (L.doubleStand) return notice(`<b>Double Stand!</b> ${isMe(L.player) ? "You're" : `${esc(game.players[L.player].name)} is`} launching <b>${esc(F(L.fighterId).name)}</b> onto ${isMe(L.player) ? 'your' : 'their'} own fighter's stage.`);
    notice(isMe(L.player)
      ? `You're launching <b>${esc(F(L.fighterId).name)}</b> at <b>${esc(where)}</b>${occ ? `, where ${occ} is standing` : ''}.`
      : `<b>Incoming!</b> ${esc(game.players[L.player].name)} is launching <b>${esc(F(L.fighterId).name)}</b> at <b>${esc(where)}</b>${occ ? `, where ${occ} is standing` : ''}.`);
  }
  if (e.type === 'landing') {
    const f = F(e.fighterId);
    lastLanding = { who: e.player, hit: e.hit, perfect: e.perfect, fighterId: e.fighterId, battle: e.battle };
    const [word, color] = !e.hit ? ['MISSED', 'var(--bad)'] : e.guaranteed ? ['AUTO-LANDED', 'var(--ok)'] : e.perfect ? ['PERFECT LAUNCH!', 'var(--accent)'] : ['LANDED!', 'var(--ok)'];
    const sub = !e.hit ? `${esc(f.name)} rests until ${isMe(e.player) ? 'your' : 'their'} hand is empty${e.note ? ` (${esc(e.note)})` : ''}.`
      : e.guaranteed ? `${esc(e.guaranteed)} ${esc(f.name)} ${e.battle ? 'lands on an occupied stage. Battle!' : 'claims an empty stage.'}`
      : e.battle ? `${esc(f.name)} lands on an occupied stage. Battle!` : `${esc(f.name)} claims an empty stage.`;
    fx(`<div class="fxcard pop"><div class="small muted">${who(e.player)}</div><div class="fxbig" style="color:${color}">${word}</div><p>${sub}${e.perfect && e.battle ? ' +30 in this battle.' : ''}${e.guaranteed && e.battle ? ' −30 in this battle.' : ''}</p></div>`, 1200);
    render();
  }
  if (e.type === 'doubleStand') {
    const f = F(e.fighterId);
    const sub = e.outcome === 'moved' ? `${esc(f.name)} moves over to the empty stage.`
      : e.outcome === 'battle' ? `${esc(f.name)} jumps onto the opponent's stage. Battle!`
      : `Nowhere to move: ${who(e.player)} ${isMe(e.player) ? 'win' : 'wins'} ${esc(S(e.stageId).name)}, and both fighters go back to the hand.`;
    fx(`<div class="fxcard pop"><div class="small muted">${who(e.player)}</div><div class="fxbig" style="color:var(--accent)">DOUBLE STAND!</div><p>${sub}</p></div>`, 1800);
  }
  if (e.type === 'battleStarted') {
    ui.aegisArt = null;
    const st = S(e.stageId);
    seenFaceUp.add(e.uid);
    if (st.effect === 'doubleKO') {
      // Dracula's Castle: the card flips and a swarm of bats sweeps across the screen
      const bats = Array.from({ length: 26 }, (_, i) => {
        const top = 4 + Math.random() * 84, size = 26 + Math.random() * 46, delay = Math.random() * 1.4, dur = 1.3 + Math.random() * 1.1;
        return `<span class="bat ${i % 2 ? 'rtl' : ''}" style="top:${top}%;width:${size}px;animation-delay:${delay.toFixed(2)}s;animation-duration:${dur.toFixed(2)}s">${BAT_SVG}</span>`;
      }).join('');
      fx(`<div class="bat-scene"><div style="display:grid;justify-items:center;gap:12px"><div class="fxcard pop" style="padding:10px 18px;width:auto"><b>The stage flips!</b></div>${stageCard(st, { size: 'lg', flip: true })}
        <div class="fxcard pop dko-warn"><b>Double KO stage:</b> both fighters will be taken out.</div></div><div class="bats">${bats}</div></div>`, 3400);
      return;
    }
    fx(`<div style="display:grid;justify-items:center;gap:12px"><div class="fxcard pop" style="padding:10px 18px;width:auto"><b>The stage flips!</b></div>${stageCard(st, { size: 'lg', flip: true })}</div>`, 2000);
  }
  if (e.type === 'itemPlayed') {
    const it = I(e.itemId);
    const bits = [];
    if (it.sig === 'aegis-core' && e.choice) ui.aegisArt = e.choice;
    if (e.copyOf) bits.push(`Copies ${esc(I(e.copyOf).name)}!`);
    if (e.cancelledItemIds && e.cancelledItemIds.length) bits.push(`Cancels ${e.cancelledItemIds.map(id => esc(I(id).name)).join(' and ')}!`);
    else if (e.cancelledItemId) bits.push(`Cancels ${esc(I(e.cancelledItemId).name)}!`);
    if (e.pocketed) bits.push(`${esc(I(e.pocketed).name)} goes into the pocket.`);
    if (e.blocked !== null && e.blocked !== undefined) bits.push(`${who(e.blocked)} can't play items this battle.`);
    if (e.chosenClass) bits.push(`Now counts as ${esc(e.chosenClass)}.`);
    if (e.choice) bits.push(it.sig === 'command-menu' ? `${esc(D.commands[e.choice].name)}: ${esc(D.commands[e.choice].text)}` : `${esc((CHOICE_TEXT[it.sig] || []).find(([v]) => v === e.choice)?.[1] || e.choice)}`);
    if (e.value !== null && e.value !== undefined) bits.push(`Rolled +${e.value}!`);
    const extra = bits.map(t => `<p><b>${t}</b></p>`).join('');
    fx(`<div class="fxcard ${isMe(e.player) ? 'fromleft' : 'fromright'} color-${it.color} ${it.signature ? 'sig' : ''}"><div class="small muted">${who(e.player)} used ${it.signature ? `${esc(F(it.fighter).name)}'s signature item` : 'an item'}</div>
      <div data-hasimg>${imgTag('items', it.id, 'fximg')}</div><div class="fxbig" style="font-size:clamp(28px,5vw,44px)">${esc(it.name)}</div><p>${esc(it.text)}</p>${extra}</div>`, 1400);
  }
  if (e.type === 'battleResult' && e.doubleKO) {
    const st = S(e.stageId);
    const order = [game.you, 1 - game.you];
    const out = order.filter(p => !e.saved || !e.saved[p]);
    const card = p => {
      const f = F(e.fighters[p]);
      const dead = !e.saved || !e.saved[p];
      return `<div class="dko-fighter ${sideCls(p)} ${dead ? 'dead' : 'saved'}"><div class="small"><b>${who(p)}</b></div>
        <div class="dko-pic" data-hasimg style="--c:var(--${f.class})">${imgTag('fighters', f.id, 'dko-img')}${dead ? `<div class="skull">${SKULL_SVG}</div>` : ''}</div>
        <div class="fname">${esc(f.name)}</div>${chip(f.class)}<div class="small">${dead ? 'Taken out' : `Saved${e.savedBy && e.savedBy[p] ? ` by ${esc(e.savedBy[p])}` : ''}`}</div></div>`;
    };
    fx(`<div class="fxcard pop dko-card"><div class="small muted">${esc(st.name)}</div>
      <div class="fxbig" style="color:var(--bad)">DOUBLE KO!</div>
      <div class="dko-row">${order.map(card).join('<span class="vs-mark">VS</span>')}</div>
      <p>${out.length === 2 ? 'The battle ends with both fighters taken out. Nobody wins the stage.' : out.length === 1 ? `${esc(F(e.fighters[out[0]]).name)} is taken out. Nobody wins the stage.` : 'Both fighters were saved. Nobody wins the stage.'}</p></div>`, 3600);
    return;
  }
  if (e.type === 'battleResult' && e.rewind) {
    const f = F(e.fighters[e.rewinder]);
    fx(`<div class="fxcard pop"><div class="small muted">${esc(S(e.stageId).name)}</div><div class="fxbig" style="color:var(--accent)">DIVINE PULSE!</div>
      <p>${esc(f.name)} turns back time. Nobody wins the stage; ${esc(f.name)} goes back to ${isMe(e.rewinder) ? 'your' : 'their'} hand and ${esc(F(e.fighters[1 - e.rewinder]).name)} holds the stage.</p></div>`, 2800);
    return;
  }
  if (e.type === 'battleResult') {
    const st = S(e.stageId);
    const card = p => {
      const f = F(e.fighters[p]);
      const win = p === e.winner;
      const lines = e.score[p].lines.map(([l, v], i) => `<div class="rline" style="animation-delay:${0.15 + i * 0.25}s"><span>${esc(l)}</span><b class="${v > 0 ? 'pos' : v < 0 ? 'neg' : ''}">${v > 0 ? '+' : ''}${v}</b></div>`).join('');
      const delay = 0.2 + e.score[p].lines.length * 0.25;
      return `<div class="fighter ${sideCls(p)} ${win ? 'winner' : 'loser'}" style="--ko-delay:${delay + 0.3}s"><div class="small"><b>${who(p)}</b></div><div class="fname">${esc(f.name)}</div>${chip(f.class)}
        <div class="rlines">${lines}</div><div class="total" style="animation-delay:${delay}s">${e.score[p].total}</div>${win ? `<div class="wtag" style="animation-delay:${delay + 0.3}s"><b>Wins the stage</b></div>` : `<div class="stamp" style="animation-delay:${delay + 0.4}s">${e.defeated ? 'KO!' : 'RETREAT'}</div>`}</div>`;
    };
    const order = [game.you, 1 - game.you];
    fx(`<div class="fxcard pop"><div class="small muted">${esc(st.name)}${st.effect === 'lowerWins' ? ' · lower total wins' : ''}</div>
      <div class="fxbig" style="font-size:clamp(26px,5vw,40px);color:${isMe(e.winner) ? 'var(--ok)' : 'var(--bad)'}">${isMe(e.winner) ? 'You win the battle!' : `${esc(game.players[e.winner].name)} wins the battle`}</div>
      <div class="result">${order.map(card).join('')}</div>
      <p class="small">${esc(F(e.fighters[e.loser]).name)} ${e.defeated ? 'is defeated and out of the game.' : e.loserFate === 'resting' ? "isn't defeated; it rests." : "isn't defeated and goes back to its owner's hand."}${e.stolen ? ` ${who(e.winner)} took ${esc(I(e.stolen).name)}!` : ''}</p>
      ${(e.notes || []).map(n => `<p class="small"><b>${esc(n)}</b></p>`).join('')}</div>`, 2600 + 250 * Math.max(...Object.values(e.score).map(x => x.lines.length)));
  }
  if (e.type === 'gameOver') {
    // after the last battle's animation, show the winner and their MVP
    const wait = () => { if (fxBusy) return setTimeout(wait, 300); showWinner(); };
    setTimeout(wait, 300);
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
  if (game && prev && prev.phase === 'over' && game.phase === 'loadout') { lastLanding = null; seenFaceUp.clear(); seenOccupant.clear(); seenSlots.clear(); }
  render();
});

fetch('/api/data').then(r => r.json()).then(d => { D = d; render(); });

// ---------- screens ----------
function render() {
  if (!D) return ($app.innerHTML = '<p>Loading…</p>');
  document.getElementById('roomInfo').innerHTML = lobby ? (lobby.cpuLevel ? `vs ${esc(lobby.seats[1].name)} · <a href="#" id="leave" style="color:inherit">Leave</a>` : `Room ${esc(lobby.code)}`) : '';
  const leave = document.getElementById('leave');
  if (leave) leave.onclick = e => { e.preventDefault(); try { localStorage.removeItem('ssbuSeat'); } catch {} location.reload(); };
  const wl = document.getElementById('wheelLink'); if (wl) wl.onclick = e => { e.preventDefault(); showWheel(); };
  if (!lobby) return renderHome();
  if (!game) return renderWaiting();
  const me = game.players[game.you];
  updateBackground();
  if (game.phase === 'loadout' && !me.lockedIn) return renderLoadout();
  renderGame();
}

function renderHome() {
  // a fanned hand of stage cards and a strip of fighters for the hero
  const showcase = ['battlefield', 'final-destination', 'temple'].map(id => S(id)).filter(Boolean);
  const strip = [...D.fighters].sort(() => Math.random() - 0.5).slice(0, 14);
  $app.innerHTML = `<section class="hero">
      <div class="hero-strip" aria-hidden="true">${strip.map(f => imgTag('fighters', f.id, 'hero-fig')).join('')}</div>
      <div class="hero-inner">
        <div class="hero-copy">
          <h1>SSBU <span>Brawlers</span></h1>
          <p class="hero-sub">Launch your fighters onto face-down stage cards. When two land on the same card, the stage flips and they battle. First to win 3 stages takes the game.</p>
          <div class="hero-points"><span>83 fighters</span><span>${D.stages.length} stage cards</span><span>${D.items.length} items</span><span>6-class wheel</span></div>
        </div>
        <div class="hero-cards" aria-hidden="true">${showcase.map((st, i) => `<div class="fan fan-${i}">${stageCard(st, { size: 'sm' })}</div>`).join('')}</div>
      </div>
    </section>
    <section class="modes">
      <div class="mode-name"><label for="name">Your name</label><input id="name" placeholder="Enter a name" maxlength="20">
        <label class="small row" style="gap:8px;margin-top:8px"><input type="checkbox" id="luck" style="min-height:0;width:18px;height:18px"> Luck mode (roll instead of the timing meter)</label></div>
      <div class="mode mode-cpu"><h2>Play vs CPU</h2><p class="muted">Practice against the computer.</p>
        <div class="seg" role="radiogroup" aria-label="CPU difficulty">${['easy', 'normal', 'hard'].map(l => `<label><input type="radio" name="level" value="${l}" ${l === 'normal' ? 'checked' : ''}><span>${l[0].toUpperCase() + l.slice(1)}</span></label>`).join('')}</div>
        <button id="cpu" class="big">Play vs CPU</button></div>
      <div class="mode mode-friend"><h2>Play a friend</h2><p class="muted">Create a room and send the 4-letter code.</p>
        <button id="create" class="big">Create room</button>
        <div class="row" style="margin-top:10px"><input id="code" placeholder="Code" maxlength="4" style="width:110px;text-transform:uppercase"><button class="ghost" id="join">Join room</button></div></div>
      <div class="mode mode-learn"><h2>New here?</h2><p class="muted">Learn the loadout, the launch meter, battles and the class wheel in a few minutes.</p>
        <a class="btn big" href="/how-to-play.html" target="_blank" rel="noopener">How to play</a>
        <button class="ghost" id="wheelHome" style="margin-top:10px">Class wheel</button></div>
    </section>`;
  const val = id => document.getElementById(id).value;
  const luck = () => document.getElementById('luck').checked;
  const level = () => (document.querySelector('input[name=level]:checked') || {}).value || 'normal';
  try { const n = localStorage.getItem('ssbuName'); if (n) document.getElementById('name').value = n; } catch {}
  const name = () => { const n = val('name'); try { localStorage.setItem('ssbuName', n); } catch {} return n; };
  document.getElementById('cpu').onclick = () => socket.emit('createRoom', { name: name(), luckMode: luck(), vsCpu: true, cpuLevel: level() });
  document.getElementById('create').onclick = () => socket.emit('createRoom', { name: name(), luckMode: luck() });
  document.getElementById('join').onclick = () => socket.emit('joinRoom', { code: val('code'), name: name() });
  document.getElementById('wheelHome').onclick = showWheel;
}

function renderWaiting() {
  $app.innerHTML = `<div class="panel" style="max-width:520px"><h2>Room ${esc(lobby.code)}</h2>
    <p>Send this code to your opponent. The game starts when they join.</p>
    <p class="muted small">${lobby.luckMode ? 'Luck mode is on.' : 'Launches use the timing meter.'}</p></div>`;
}

// Team building runs over three pages: fighters, then stages, then items.
// You can go back at any time; later pages open once the earlier ones are filled in.
function renderLoadout() {
  ui.step = ui.step || 1;
  const budget = game.settings.powerBudget;
  const team = ui.fighters.map(F);
  const power = team.reduce((s, f) => s + f.power, 0);
  const teamClasses = [...new Set(team.map(f => f.class))];
  const fightersOk = ui.fighters.length === 3 && power <= budget;
  const stagesOk = Object.keys(ui.stages).length === 3;
  const itemBudget = game.settings.itemBudget;
  // a signature item leaves with its fighter
  for (const [c, id] of Object.entries(ui.items)) if (I(id).signature && !ui.fighters.includes(I(id).fighter)) delete ui.items[c];
  const itemCost = Object.values(ui.items).reduce((sum, id) => sum + I(id).cost, 0);
  const sigCount = Object.values(ui.items).filter(id => I(id).signature).length;
  const itemsOk = Object.keys(ui.items).length === 3 && itemCost <= itemBudget && sigCount <= (game.settings.maxSignatures || 1);
  const step = Math.min(ui.step, fightersOk ? (stagesOk ? 3 : 2) : 1);
  ui.step = step;

  const steps = [['Fighters', fightersOk], ['Stages', stagesOk], ['Items', itemsOk]];
  const header = `<div class="panel steps-panel">
    <div class="wizard">${steps.map(([label, done], i) => {
      const n = i + 1, reachable = n === 1 || (n === 2 && fightersOk) || (n === 3 && fightersOk && stagesOk);
      return `<button class="wstep ${n === step ? 'on' : ''} ${done ? 'done' : ''}" data-step="${n}" ${reachable ? '' : 'disabled'}><span class="wnum">${done && n !== step ? '✓' : n}</span>${label}</button>`;
    }).join('<span class="wline"></span>')}</div>
    <div class="row team-row">
      <div class="team-mini">${team.map(f => `<span class="tm">${imgTag('fighters', f.id, 'tm-img')}<span><b>${esc(f.name)}</b><br>${chip(f.class)}${f.power}</span></span>`).join('') || '<span class="muted small">No fighters picked yet</span>'}</div>
      <div class="row" style="margin-left:auto"><strong class="${power > budget ? 'neg' : ''}">${power} / ${budget} Power</strong>${step === 3 ? `<strong class="${itemCost > itemBudget ? 'neg' : ''}">${itemCost} / ${itemBudget} item points</strong>` : ''}<button class="ghost" id="random">Random team</button><button class="ghost" id="wheelBtn">Class wheel</button></div>
    </div>
    <div class="budget ${power > budget ? 'over' : ''}"><i style="width:${Math.min(100, (power / budget) * 100)}%"></i></div>
  </div>`;

  const classChips = (key, extra = []) => `<div class="chips" role="group" aria-label="Filter by class boost">${[['all', 'All'], ...extra, ...CLASS_ORDER.map(c => [c, c])].map(([v, l]) =>
    `<button class="fchip ${ui[key] === v ? 'on' : ''}" data-filter="${key}" data-val="${v}" ${CLASS_ORDER.includes(v) ? `style="--fc:var(--${v})"` : ''}>${CLASS_ORDER.includes(v) ? classIcon(v, 14) + ' ' : ''}${l}</button>`).join('')}</div>`;

  let body = '';
  if (step === 1) {
    const q = ui.search.toLowerCase();
    const numKey = f => parseFloat(String(f.num).replace('ε', '.5')) || 999;
    const sorters = { name: (a, b) => a.name.localeCompare(b.name), id: (a, b) => numKey(a) - numKey(b), power: (a, b) => b.power - a.power || a.name.localeCompare(b.name) };
    const list = D.fighters.filter(f => !q || f.name.toLowerCase().includes(q) || f.class.toLowerCase().includes(q) || f.series.toLowerCase().includes(q)).sort(sorters[ui.sort]);
    body = `<div class="panel"><div class="row" style="justify-content:space-between"><h2 style="margin:0">1. Pick 3 fighters</h2><div class="row">
        <label class="small">Sort by <select id="sort"><option value="name" ${ui.sort === 'name' ? 'selected' : ''}>Name</option><option value="id" ${ui.sort === 'id' ? 'selected' : ''}>Fighter number</option><option value="power" ${ui.sort === 'power' ? 'selected' : ''}>Power</option></select></label>
        <input id="search" placeholder="Search name, class or series" value="${esc(ui.search)}"></div></div>
      <p class="muted small">Up to ${budget} Power in total.</p>
      <div class="grid">${list.map(f => {
        const sel = ui.fighters.includes(f.id);
        const tooMuch = !sel && (ui.fighters.length >= 3 || power + f.power > budget);
        const sg = SIG(f.id);
        return `<button class="card fcard ${sel ? 'sel' : ''} ${tooMuch ? 'dim' : ''}" data-f="${f.id}" data-hasimg ${sg ? `title="Signature item: ${esc(sg.name)} (${sg.color}, ${sg.cost} pt). ${esc(sg.text)}"` : ''}>${imgTag('fighters', f.id, 'thumb')}<span><b>${esc(f.name)}</b>${chip(f.class)}<span class="small">#${esc(f.num)} · ${f.power}</span>${sg ? `<span class="sig-line small">★ ${esc(sg.name)}</span>` : ''}</span></button>`;
      }).join('')}</div></div>`;
  } else if (step === 2) {
    // how much a stage gives the picked fighters, and filters by class boost
    const teamGain = st => team.reduce((s, f) => s + st.bonus[f.class], 0);
    const q = (ui.stageSearch || '').toLowerCase();
    const filt = ui.stageFilter || 'all';
    const pass = st => (!q || st.name.toLowerCase().includes(q) || (st.text || '').toLowerCase().includes(q))
      && (filt === 'all' || (filt === 'team' ? teamClasses.some(c => st.bonus[c] > 0) : st.bonus[filt] > 0));
    const order = ui.stageSort === 'name' ? (a, b) => a.name.localeCompare(b.name)
      : filt !== 'all' && filt !== 'team' ? (a, b) => b.bonus[filt] - a.bonus[filt] || teamGain(b) - teamGain(a)
      : (a, b) => teamGain(b) - teamGain(a) || a.name.localeCompare(b.name);
    body = `<div class="panel"><div class="row" style="justify-content:space-between"><h2 style="margin:0">2. Pick 1 stage of each frame</h2>
        <div class="row"><label class="small">Sort by <select id="stageSort"><option value="team" ${ui.stageSort !== 'name' ? 'selected' : ''}>Best for my team</option><option value="name" ${ui.stageSort === 'name' ? 'selected' : ''}>Name</option></select></label>
        <input id="stageSearch" placeholder="Search stages or effects" value="${esc(ui.stageSearch || '')}"></div></div>
      <p class="muted small">Highlighted rows are your fighters' classes. The badge on each card is the total bonus your three fighters would get there.</p>
      <div class="row small" style="gap:6px;margin-bottom:6px"><span class="muted">Show stages that boost:</span></div>
      ${classChips('stageFilter', [['team', 'My team']])}
      ${['Gold', 'Silver', 'Bronze'].map(fr => {
        const list = D.stages.filter(s => s.frame === fr && pass(s)).sort(order);
        return `<h3>${fr} ${ui.stages[fr] ? `<span class="small" style="color:var(--ok)">· ${esc(S(ui.stages[fr]).name)} picked</span>` : ''}</h3>
          <div class="hand-row">${list.map(st => { const g = teamGain(st);
            return stageCard(st, { size: 'sm', hl: teamClasses, sel: ui.stages[fr] === st.id, attrs: `data-s="${st.id}" data-fr="${fr}"`, label: st.name,
              badge: `<span class="gain ${g > 0 ? 'pos' : g < 0 ? 'neg' : ''}">Team ${g > 0 ? '+' : ''}${g}</span>` }); }).join('') || '<span class="muted small">No stages of this frame match the filter.</span>'}</div>`;
      }).join('')}</div>`;
  } else {
    const filt = ui.itemFilter || 'all';
    const q = (ui.itemSearch || '').toLowerCase();
    // a red item that boosts one class shows who on your team it helps
    const helps = it => it.effect === 'classBoost' ? team.filter(f => f.class === it.class) : [];
    const pass = it => !it.signature && (!q || it.name.toLowerCase().includes(q) || it.text.toLowerCase().includes(q))
      && (filt === 'all' || (filt === 'team' ? helps(it).length > 0 : it.effect === 'classBoost' && it.class === filt));
    const sigs = ui.fighters.map(SIG).filter(Boolean);
    const pickedSig = Object.values(ui.items).find(id => I(id).signature);
    // cost of everything else you've picked, so we can tell which items still fit
    const costWithout = color => Object.entries(ui.items).filter(([c]) => c !== color).reduce((sum, [, id]) => sum + I(id).cost, 0);
    body = `<div class="panel"><div class="row" style="justify-content:space-between"><h2 style="margin:0">3. Pick 1 item of each color</h2>
        <input id="itemSearch" placeholder="Search items or effects" value="${esc(ui.itemSearch || '')}"></div>
      <div class="ipoints"><b class="${itemCost > itemBudget ? 'neg' : ''}">${itemCost} / ${itemBudget} item points</b>
        <span class="pips-cost">${Array.from({ length: itemBudget }, (_, i) => `<i class="${i < itemCost ? 'on' : ''}"></i>`).join('')}</span>
        <span class="small muted">Each item costs 1 to 3 points. Stronger items cost more.</span></div>
      <p class="muted small">Red items that boost one of your fighters' classes are highlighted. Blue and green items work for any class. Items that would go over the budget are dimmed.</p>
      <div class="sig-section"><h3>★ Signature items <span class="small muted">· pick at most 1. It takes the slot of its color and only works for its own fighter.</span></h3>
        <div class="hand-row">${sigs.map(i => {
          const over = ui.items[i.color] !== i.id && costWithout(i.color) + i.cost > itemBudget;
          return itemCard(i, { tag: 'button', sel: ui.items[i.color] === i.id, dim: over, attrs: `data-i="${i.id}" data-c="${i.color}"` }); }).join('')}</div>
        ${pickedSig ? `<p class="small" style="color:var(--ok)">Building around ${esc(F(I(pickedSig).fighter).name)}: ${esc(I(pickedSig).name)}.</p>` : ''}</div>
      <div class="row small" style="gap:6px;margin-bottom:6px"><span class="muted">Show items that boost:</span></div>
      ${classChips('itemFilter', [['team', 'My team']])}
      ${['Red', 'Blue', 'Green'].map(c => {
        const list = D.items.filter(i => i.color === c && pass(i));
        return `<h3>${c} ${ui.items[c] ? `<span class="small" style="color:var(--ok)">· ${esc(I(ui.items[c]).name)} picked</span>` : ''}</h3>
          <div class="hand-row">${list.map(i => { const h = helps(i);
            const over = ui.items[c] !== i.id && costWithout(c) + i.cost > itemBudget;
            return `<button class="icard ${i.color} ${ui.items[c] === i.id ? 'sel' : ''} ${h.length ? 'helps' : ''} ${over ? 'dim' : ''}" data-i="${i.id}" data-c="${c}" ${over ? `title="Over the ${itemBudget}-point budget with your other items"` : ''}>${imgTag('items', i.id, 'iimg')}<span class="cost">${'●'.repeat(i.cost)}<span class="sr">${i.cost} points</span></span><b>${esc(i.name)}</b><span>${esc(i.text)}</span>${h.length ? `<em class="helps-tag">+150 for ${h.map(f => esc(f.name)).join(', ')}</em>` : ''}</button>`; }).join('') || '<span class="muted small">No items of this color match the filter.</span>'}</div>`;
      }).join('')}</div>`;
  }

  const footer = `<div class="wizard-nav">
    ${step > 1 ? `<button class="ghost" id="prevStep">← Back</button>` : '<span></span>'}
    <span class="small muted">${step === 1 ? (fightersOk ? 'Team ready' : `${3 - ui.fighters.length > 0 ? `Pick ${3 - ui.fighters.length} more` : 'Over budget'}`) : step === 2 ? `${Object.keys(ui.stages).length} / 3 stages` : `${Object.keys(ui.items).length} / 3 items · ${itemCost} / ${itemBudget} points${itemCost > itemBudget ? ' (over budget)' : ''}`}</span>
    ${step === 1 ? `<button id="nextStep" ${fightersOk ? '' : 'disabled'}>Next: stages →</button>`
      : step === 2 ? `<button id="nextStep" ${stagesOk ? '' : 'disabled'}>Next: items →</button>`
      : `<button id="lock" ${itemsOk ? '' : 'disabled'}>Lock in team</button>`}
  </div>`;

  $app.innerHTML = header + body + footer;

  const keepFocus = (id, key) => { const el = document.getElementById(id); if (!el) return;
    el.oninput = () => { ui[key] = el.value; render(); const n = document.getElementById(id); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }; };
  keepFocus('search', 'search'); keepFocus('stageSearch', 'stageSearch'); keepFocus('itemSearch', 'itemSearch');
  const sortEl = document.getElementById('sort'); if (sortEl) sortEl.onchange = e => { ui.sort = e.target.value; render(); };
  const ss = document.getElementById('stageSort'); if (ss) ss.onchange = e => { ui.stageSort = e.target.value; render(); };
  $app.querySelectorAll('[data-filter]').forEach(b => b.onclick = () => { ui[b.dataset.filter] = b.dataset.val; render(); });
  $app.querySelectorAll('[data-step]').forEach(b => b.onclick = () => { ui.step = Number(b.dataset.step); render(); window.scrollTo(0, 0); });
  $app.querySelectorAll('[data-f]').forEach(b => b.onclick = () => {
    const id = b.dataset.f;
    if (ui.fighters.includes(id)) ui.fighters = ui.fighters.filter(x => x !== id);
    else if (ui.fighters.length < 3) ui.fighters.push(id);
    render();
  });
  $app.querySelectorAll('[data-s]').forEach(b => b.onclick = () => { ui.stages[b.dataset.fr] = b.dataset.s; render(); });
  $app.querySelectorAll('[data-i]').forEach(b => b.onclick = () => {
    const it = I(b.dataset.i);
    // only one signature item: picking one drops any other
    if (it.signature) for (const [c, id] of Object.entries(ui.items)) if (c !== it.color && I(id).signature) delete ui.items[c];
    ui.items[b.dataset.c] = b.dataset.i; render();
  });
  const on = (id, fn) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
  on('nextStep', () => { ui.step = step + 1; render(); window.scrollTo(0, 0); });
  on('prevStep', () => { ui.step = step - 1; render(); window.scrollTo(0, 0); });
  on('lock', () => send({ type: 'loadout', fighters: ui.fighters, stages: Object.values(ui.stages), items: Object.values(ui.items) }));
  on('wheelBtn', showWheel);
  on('random', () => socket.emit('randomTeam', null, l => {
    ui.fighters = l.fighters;
    ui.stages = Object.fromEntries(l.stages.map(id => [S(id).frame, id]));
    ui.items = Object.fromEntries(l.items.map(id => [I(id).color, id]));
    ui.step = 3; // jump to the last page to review before locking in
    render(); window.scrollTo(0, 0);
  }));
}

function statusText() {
  const g = game, you = g.you, them = g.players[1 - you];
  const myTurn = g.current === you;
  if (g.phase === 'loadout') return 'Waiting for your opponent to lock in…';
  if (g.phase === 'setup') return g.players[you].setupPlaced ? 'Waiting for your opponent to place a stage…' : 'Place 1 stage face down to build the field.';
  if (g.phase === 'refill') return g.refillBy === you ? 'Place a new stage on the field.' : `${esc(them.name)} is placing a new stage…`;
  if (g.phase === 'turn' && myTurn && g.recalling && !ui.pickFighter) return 'Your hand is empty: recall one of your standing fighters and launch it.';
  if (g.phase === 'turn' && myTurn && ui.pickFighter && ui.pickSlot && (g.field.find(x => x.uid === ui.pickSlot) || {}).occupant?.player === you) return 'Double Stand: the smallest zone. Press Space to launch.';
  if (g.phase === 'turn') return myTurn ? (ui.pickFighter && ui.pickSlot ? 'Press Space (or Launch) to start the meter.' : !ui.pickFighter ? 'Your turn: pick a fighter from your hand.' : 'Now pick a stage on the field.') : `${esc(them.name)}'s turn…`;
  if (g.phase === 'launch') return g.launch.player === you ? 'Press Space, click or tap to stop in the yellow zone!' : `${esc(them.name)} is launching…`;
  if (g.phase === 'reaction') return g.reaction.player === you ? 'Your opponent landed. Play a trap to send them back?' : 'Your opponent is deciding whether to react…';
  if (g.phase === 'battle') return g.battle.toAct === you ? 'Battle! Play an item or pass.' : 'Battle! Waiting for your opponent…';
  if (g.phase === 'over') return g.winner === 'draw' ? 'Draw!' : g.winner === you ? 'You win the game!' : `${esc(them.name)} wins the game.`;
  return '';
}

// After picking a fighter or playing an item, bring the field back into view.
function scrollToField() {
  if (!ui.scrollToField) return;
  ui.scrollToField = false;
  const mat = document.querySelector('.mat');
  if (!mat) return;
  const top = mat.getBoundingClientRect().top + window.scrollY - 70;
  if (Math.abs(window.scrollY - top) > 40) window.scrollTo({ top: Math.max(0, top), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

// The log follows new entries, unless you've scrolled up to read older ones.
let logFollow = true;
document.addEventListener('scroll', e => {
  if (e.target && e.target.id === 'logwrap') { const w = e.target; logFollow = w.scrollHeight - w.scrollTop - w.clientHeight < 30; }
}, true);
function followLog() {
  const w = document.getElementById('logwrap');
  if (w && logFollow) w.scrollTop = w.scrollHeight;
}

function renderGame() {
  const g = game, you = g.you, opp = 1 - you, me = g.players[you], them = g.players[opp];
  const myTurn = g.current === you;
  // fighter dots: one per fighter, filled while it's still in the game, empty once KO'd
  const pips = (pl, side) => { const total = 3, alive = total - pl.fighters.defeated.length;
    return `<span class="pips" title="${alive} of ${total} fighters left" style="display:inline-flex;gap:5px;vertical-align:middle">${Array.from({ length: total }, (_, i) => `<span class="pip ${i < alive ? 'on' : ''}" style="${i < alive ? `background:var(--${side});border-color:var(--${side})` : ''}"></span>`).join('')}</span>`; };
  const yoursToAct = (g.phase === 'turn' && myTurn) || (g.phase === 'launch' && g.launch.player === you) || (g.phase === 'battle' && g.battle.toAct === you) || (g.phase === 'reaction' && g.reaction.player === you) || (g.phase === 'refill' && g.refillBy === you);
  const ll = lastLanding;
  const usedPile = pl => `<div class="pile"><div class="label">Stages won<br><b>${pl.stages.won.length}</b> / ${g.settings.winsNeeded}</div><div class="minis">${pl.stages.won.map(id => stageCard(S(id), { size: 'mini' })).join('') || '<span class="small muted">none</span>'}</div></div>`;
  const placing = (g.phase === 'setup' && !me.setupPlaced) || (g.phase === 'refill' && g.refillBy === you);

  $app.innerHTML = `<div class="table"><div>
    <div class="side-strip them">
      <div class="strip-row"><div class="who"><b style="color:var(--them)">${esc(them.name)}</b> ${pips(them, 'them')}</div>
        <div class="strip-row">${Array.from({ length: them.fighters.unusedCount }, () => '<div class="token hidden" title="Fighter in hand"></div>').join('')}
          ${them.fighters.resting.map(id => token(id, { side: 'them', out: true, label: 'RESTING' })).join('')}
          ${them.fighters.defeated.map(id => token(id, { side: 'them', out: true, label: 'KO' })).join('')}</div>
        <span class="small muted">${them.items.unused ? `Items (Triforce of Wisdom): ${them.items.unused.map(id => `<b>${esc(I(id).name)}</b>`).join(', ') || 'none'}` : `${them.items.unusedCount} item${them.items.unusedCount === 1 ? '' : 's'}`} · ${them.stages.unusedCount} stage${them.stages.unusedCount === 1 ? '' : 's'} in hand${them.items.used.length ? ` · used: ${them.items.used.map(id => esc(I(id).name)).join(', ')}` : ''}${Object.keys(them.revive || {}).length ? ' · Ridley will come back once' : ''}</span></div>
      ${usedPile(them)}
    </div>

    <div class="mat">
      <span class="mat-label lbl-top">${esc(them.name).toUpperCase()}'S SIDE</span><span class="mat-label lbl-bottom">YOUR SIDE</span>
      <div class="cardrow">${g.field.map(fieldCard).join('') || '<div class="empty-mat">No stages on the field yet.</div>'}</div>
    </div>

    <div class="action">
      ${g.phase === 'over' ? '' : `<div class="status ${yoursToAct ? 'yours' : ''}" style="margin-top:0">${statusText()}</div>`}
      ${ll && g.phase !== 'over' ? `<div class="lastlaunch">Last launch: ${who(ll.who)} · ${esc(F(ll.fighterId).name)} <span class="res ${!ll.hit ? 'miss' : ll.perfect ? 'perfect' : 'hit'}">${!ll.hit ? 'MISSED' : ll.perfect ? 'PERFECT' : 'LANDED'}</span></div>` : ''}
      ${g.phase === 'launch' ? meterHtml() : ''}
      ${g.phase === 'battle' ? battleHtml() : ''}
      ${g.phase === 'reaction' && g.reaction.player === you ? `<div class="row" style="justify-content:center;margin-top:10px">${trapItems().map(id => `<button data-trap="${id}" title="${esc(I(id).text)}">Play ${esc(I(id).name)}</button>`).join('')}<button class="ghost" id="nopit">Let it stand</button></div>` : ''}
      ${g.phase === 'turn' && myTurn ? turnControls() : ''}
      ${placing ? placeHtml() : ''}
      ${g.phase === 'over' ? `<div class="over-bar"><div class="stats-title ${g.winner === you ? 'win' : g.winner === 'draw' ? '' : 'lose'}" style="font-size:28px">${g.winner === 'draw' ? 'Draw' : g.winner === you ? 'Victory!' : 'Defeat'}</div>
        <div class="row" style="justify-content:center"><button id="openStats">View stats</button><button class="ghost" id="rematch">Rematch</button><button class="ghost" id="newGame">New game</button></div></div>` : ''}
    </div>

    <div class="side-strip you">
      <div>
        <div class="who" style="margin-bottom:8px"><b style="color:var(--you)">${esc(me.name)} (you)</b> ${pips(me, 'you')}</div>
        <div class="hand-row">${me.fighters.unused.map(id => token(id, { side: 'you', sel: ui.pickFighter === id, attrs: g.phase === 'turn' && myTurn ? `data-pick="${id}"` : '' })).join('')
          || (g.recalling && g.phase === 'turn' && myTurn
            ? g.field.filter(f => f.occupant && f.occupant.player === you).map(f => token(f.occupant.fighterId, { side: 'you', sel: ui.pickFighter === f.occupant.fighterId, attrs: `data-pick="${f.occupant.fighterId}"`, label: 'RECALL' })).join('')
            : '<span class="small muted">No fighters in hand right now.</span>')}
          ${me.fighters.resting.map(id => token(id, { side: 'you', out: true, label: 'RESTING' })).join('')}
          ${me.fighters.defeated.map(id => token(id, { side: 'you', out: true, label: 'KO' })).join('')}</div>
        ${me.missStreak >= g.settings.maxMissStreak ? '<p class="small" style="margin:6px 0 0"><span class="res hit">GUARANTEED</span> You missed ' + g.settings.maxMissStreak + ' times in a row, so your next launch lands automatically.</p>'
          : me.missStreak > 0 ? `<p class="small muted" style="margin:6px 0 0">Misses in a row: ${me.missStreak} of ${g.settings.maxMissStreak}. Resting fighters come back when your hand is empty.</p>` : ''}
        <h3>Items</h3>
        <div class="hand-row">${me.items.unused.map(id => itemCard(I(id))).join('') || '<span class="small muted">No items left</span>'}</div>
        ${!placing && me.stages.unused.length ? `<h3>Stages in hand</h3><div class="minis" style="gap:0">${me.stages.unused.map(id => `<span title="${esc(S(id).name)}">${stageCard(S(id), { size: 'mini' })}</span>`).join('')}</div>` : ''}
      </div>
      ${usedPile(me)}
    </div>
  </div><div>
    ${g.lastBattle ? lastBattleHtml(g.lastBattle) : ''}
    <div class="panel"><h2>Log</h2><p class="small muted" style="margin:-6px 0 6px">Hover or tap an item or stage for its effect.</p><div class="logwrap" id="logwrap"><div class="log">${g.log.map(l => `<div>${logHtml(l)}</div>`).join('')}</div></div></div>
  </div></div>`;
  bindGame();
  followLog();
  scrollToField();
}

function statsHtml() {
  const g = game, you = g.you, st = g.stats;
  if (!st) return `<p style="text-align:center">${esc(g.endReason)}</p><div class="row" style="justify-content:center"><button id="rematch">Rematch</button></div>`;
  const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '–');
  const rows = [
    ['Stages won', s => s.stagesWon],
    ['Battles won', s => `${s.battlesWon} / ${s.battles}`],
    ['Knockouts', s => s.kos],
    ['Fighters lost', s => s.defeated],
    ['Launches', s => s.launches],
    ['Landing rate', s => pct(s.landed, s.launches)],
    ['Perfect launches', s => s.perfect],
    ['Misses', s => s.missed],
    ['Auto-landed', s => s.auto],
    ['Items used', s => s.itemsUsed],
    ['Best battle total', s => s.bestTotal],
    ['Total bonus Power earned', s => s.bonusTotal],
  ];
  const mvp = p => {
    const fs = Object.entries(st[p].fighters);
    if (!fs.length) return null;
    fs.sort((a, b) => (b[1].wins * 3 + b[1].kos * 2 + b[1].landed) - (a[1].wins * 3 + a[1].kos * 2 + a[1].landed));
    return fs[0];
  };
  const mvpCard = p => { const m = mvp(p); if (!m) return ''; const [id, x] = m;
    const f = F(id);
    return `<div class="mvp ${sideCls(p)}" data-hasimg><div class="mvp-pic" style="--c:var(--${f.class})">${imgTag('fighters', id, 'mvp-img')}</div><div class="mvp-text"><div class="small muted">${p === you ? 'Your' : 'Their'} MVP</div><b class="mvp-name">${esc(f.name)}</b><div>${chip(f.class)} <b>${f.power}</b> Power</div><div class="small">${x.wins} battle win${x.wins === 1 ? '' : 's'} · ${x.kos} KO${x.kos === 1 ? '' : 's'} · landed ${x.landed}/${x.launches}</div></div></div>`; };
  const title = g.winner === 'draw' ? 'Draw' : g.winner === you ? 'Victory!' : 'Defeat';
  return `<div class="stats-screen">
    <div class="stats-title ${g.winner === you ? 'win' : g.winner === 'draw' ? '' : 'lose'}">${title}</div>
    <p class="muted" style="text-align:center;margin:0 0 12px">${esc(g.endReason)}</p>
    <div class="mvps">${mvpCard(you)}${mvpCard(1 - you)}</div>
    <div class="scroll"><table class="stats-table"><tr><th></th><th style="color:var(--you)">${esc(g.players[you].name)}</th><th style="color:var(--them)">${esc(g.players[1 - you].name)}</th></tr>
      ${rows.map(([label, fn]) => `<tr><td>${label}</td><td>${fn(st[you])}</td><td>${fn(st[1 - you])}</td></tr>`).join('')}</table></div>
    <h3>Fighters</h3>
    <div class="scroll"><table class="stats-table"><tr><th>Fighter</th><th>Launches</th><th>Landed</th><th>Battles</th><th>Wins</th><th>KOs</th></tr>
      ${[you, 1 - you].flatMap(p => st[p].roster.map(id => { const x = st[p].fighters[id] || { launches: 0, landed: 0, battles: 0, wins: 0, kos: 0 };
        return `<tr><td><span style="color:var(--${sideCls(p) === 'you' ? 'you' : 'them'})">●</span> ${esc(F(id).name)}${g.players[p].fighters.defeated.includes(id) ? ' <span class="small muted">(KO)</span>' : ''}</td><td>${x.launches}</td><td>${x.landed}</td><td>${x.battles}</td><td>${x.wins}</td><td>${x.kos}</td></tr>`; })).join('')}</table></div>
  </div>`;
}

// The stats window opens over the board and can be closed and reopened.
function showStats() {
  const m = document.getElementById('modal');
  m.innerHTML = `<div class="modal-card stats-card" role="dialog" aria-label="Game stats"><div class="row" style="justify-content:space-between"><h2 style="margin:0">Game stats</h2><button class="ghost" id="closeStats">Close</button></div>
    ${statsHtml()}<div class="row" style="justify-content:center;margin-top:14px"><button id="statsRematch">Rematch</button><button class="ghost" id="statsNew">New game</button></div></div>`;
  m.hidden = false;
  const close = () => (m.hidden = true);
  document.getElementById('closeStats').onclick = close;
  m.onclick = e => { if (e.target === m) close(); };
  document.getElementById('statsRematch').onclick = () => { close(); socket.emit('rematch'); };
  document.getElementById('statsNew').onclick = () => { try { localStorage.removeItem('ssbuSeat'); } catch {} location.reload(); };
}

// End of game: a pop-up with the winner and their MVP, then the stats window.
function showWinner() {
  const g = game, st = g.stats;
  if (!st) return;
  const mvpOf = p => { const fs = Object.entries(st[p].fighters); if (!fs.length) return null;
    fs.sort((a, b) => (b[1].wins * 3 + b[1].kos * 2 + b[1].landed) - (a[1].wins * 3 + a[1].kos * 2 + a[1].landed)); return fs[0]; };
  const w = g.winner === 'draw' ? null : g.winner;
  const m = w === null ? null : mvpOf(w);
  const f = m ? F(m[0]) : null;
  const m2 = document.getElementById('modal');
  m2.innerHTML = `<div class="modal-card winner-card ${w === null ? '' : w === g.you ? 'win' : 'lose'}" role="dialog" aria-label="Winner">
    <div class="stats-title ${w === null ? '' : w === g.you ? 'win' : 'lose'}">${w === null ? 'Draw!' : w === g.you ? 'Victory!' : 'Defeat'}</div>
    <p style="margin:4px 0 0;font-size:18px">${w === null ? esc(g.endReason) : `<b>${esc(g.players[w].name)}</b> wins the game`}</p>
    ${f ? `<div class="winner-mvp" data-hasimg><div class="mvp-label">MVP</div><div class="winner-fig figure ${sideCls(w)}" style="--w:260px;--cls:var(--${f.class})">${imgTag('fighters', f.id, 'fig-img')}<div class="base"><img class="base-emblem" src="${CLASS_ICON_URL(f.class)}" alt="" onerror="this.remove()"></div></div>
      <div class="mvp-name" style="font-size:26px">${esc(f.name)}</div><div>${chip(f.class)} <b>${f.power}</b> Power</div>
      <div class="small muted">${m[1].wins} battle win${m[1].wins === 1 ? '' : 's'} · ${m[1].kos} KO${m[1].kos === 1 ? '' : 's'} · landed ${m[1].landed}/${m[1].launches}</div></div>` : ''}
    <div class="row" style="justify-content:center;margin-top:14px"><button id="winStats">View stats</button><button class="ghost" id="winClose">Close</button></div></div>`;
  m2.hidden = false;
  document.getElementById('winStats').onclick = showStats;
  document.getElementById('winClose').onclick = () => (m2.hidden = true);
  m2.onclick = e => { if (e.target === m2) m2.hidden = true; };
}

const seenSlots = new Set();
function fieldCard(f) {
  const g = game, you = g.you;
  const st = f.stageId ? S(f.stageId) : null;
  const ownHere = f.occupant && f.occupant.player === you;
  // your own stage can be a target too (a Double Stand), just not for the fighter already standing there
  const clickable = g.phase === 'turn' && g.current === you && (ui.mode === 'warp' || ui.mode === 'wind' || (ui.mode === 'peek' ? !f.faceUp : !(ownHere && ui.pickFighter === f.occupant.fighterId)));
  const isTarget = (g.launch && g.launch.uid === f.uid) || (g.battle && g.battle.uid === f.uid);
  // animations play once: deal when a card first appears, flip when it first turns face up
  const deal = !seenSlots.has(f.uid) ? (isMe(f.placedBy) ? 'bottom' : 'top') : null; seenSlots.add(f.uid);
  const flip = f.faceUp && !seenFaceUp.has(f.uid); if (f.faceUp) seenFaceUp.add(f.uid);
  const occKey = f.occupant ? `${f.occupant.player}:${f.occupant.fighterId}` : '';
  const arrive = f.occupant && seenOccupant.get(f.uid) !== occKey; seenOccupant.set(f.uid, occKey);
  const inBattle = g.battle && g.battle.uid === f.uid;
  // during a battle both fighters stand on the card: defender on its spot, the attacker beside it
  const standing = inBattle
    ? `<div class="standing duo">${[you, 1 - you].map((p, i) => `${i ? '<span class="vs-mark">VS</span>' : ''}<div class="${p === g.battle.attacker ? 'arrive' : ''}">${figure(g.battle.fighters[p], sideCls(p), battleClass(p))}</div>`).join('')}</div>`
    : f.occupant ? `<div class="standing ${arrive ? 'arrive' : ''}">${figure(f.occupant.fighterId, sideCls(f.occupant.player))}</div>
      <span class="owner-flag ${sideCls(f.occupant.player)}">${isMe(f.occupant.player) ? 'YOURS' : 'THEIRS'}</span>` : '';
  const tag = g.battle && g.battle.uid === f.uid ? 'BATTLE'
    : g.launch && g.launch.uid === f.uid ? (g.launch.doubleStand ? `DOUBLE STAND · ${esc(F(g.launch.fighterId).name)}` : isMe(g.launch.player) ? `YOUR TARGET · ${esc(F(g.launch.fighterId).name)}` : `INCOMING · ${esc(F(g.launch.fighterId).name)}`)
    : ui.pickSlot === f.uid ? (ownHere ? 'DOUBLE STAND' : 'SELECTED')
    : st && !f.faceUp ? (isMe(f.placedBy) ? (f.occupant ? 'FACE DOWN' : 'FACE DOWN · YOURS') : 'PEEKED') : '';
  return stageCard(st, {
    size: inBattle ? 'lg' : '', down: !st, flip, deal, tag, sel: ui.pickSlot === f.uid || ui.warpFrom === f.uid, target: isTarget, standing,
    attrs: clickable ? `data-slot="${f.uid}"` : '', label: st ? st.name : 'Face-down stage',
  });
}

function turnControls() {
  const me = game.players[game.you];
  const trophy = me.items.unused.find(id => I(id).effect === 'peek');
  const warp = me.items.unused.find(id => I(id).effect === 'warp');
  const alive = id => me.fighters.unused.includes(id) || me.fighters.resting.includes(id) || game.field.some(f => f.occupant && f.occupant.player === game.you && f.occupant.fighterId === id);
  const wind = me.items.unused.find(id => I(id).sig === 'wind-waker' && alive('toon-link'));
  const comet = me.items.unused.find(id => I(id).sig === 'comet-observatory' && alive('rosalina-and-luma')) && game.field.some(f => !f.faceUp && !f.stageId);
  const ls = launchSig(ui.pickFighter);
  const hint = ui.mode === 'peek' ? 'Click a face-down stage to look at it.' : ui.mode === 'warp' || ui.mode === 'wind' ? (ui.warpFrom ? 'Now click an empty stage to move to.' : 'Click one of your standing fighters.') : 'Pick a fighter and a stage, then press <kbd>Space</kbd> or Launch.';
  return `<div class="row" style="margin-top:14px">
    <button id="go" ${ui.pickFighter && ui.pickSlot && !ui.mode ? '' : 'disabled'}>Launch${ui.pickFighter ? ` ${esc(F(ui.pickFighter).name)}` : ''}${ls && ui.useSig ? ` + ${esc(I(ls).name)}` : ''}</button>
    ${ls ? `<button class="ghost sigbtn ${ui.useSig ? 'on' : ''}" id="useSig" title="${esc(I(ls).text)}">★ ${ui.useSig ? 'Using' : 'Use'} ${esc(I(ls).name)}</button>` : ''}
    ${trophy ? `<button class="ghost" id="peek">${ui.mode === 'peek' ? 'Cancel' : 'Use Assist Trophy'}</button>` : ''}
    ${warp ? `<button class="ghost" id="warp">${ui.mode === 'warp' ? 'Cancel' : 'Use Warp Star'}</button>` : ''}
    ${wind ? `<button class="ghost sigbtn" id="wind" title="${esc(I(wind).text)}">${ui.mode === 'wind' ? 'Cancel' : '★ Use Wind Waker'}</button>` : ''}
    ${comet ? `<button class="ghost sigbtn" id="comet" title="${esc(I(me.items.unused.find(id => I(id).sig === 'comet-observatory')).text)}">★ Use Comet Observatory</button>` : ''}
    <span class="small muted">${hint}</span></div>`;
}

function placeHtml() {
  const me = game.players[game.you];
  return `<h3 style="text-align:center">Choose a stage to place face down</h3><div class="hand-row" style="justify-content:center">${me.stages.unused.map(id =>
    stageCard(S(id), { size: 'sm', attrs: `data-place="${id}"`, label: `Place ${S(id).name}` })).join('')}</div>`;
}

function scoreList(lines, total, key) {
  return `<table class="live">${lines.map(([l, v]) => {
    const k = `${key}|${l}|${v}`;
    const fresh = !seenLines.has(k); seenLines.add(k);
    return `<tr class="${fresh ? 'newline' : ''}"><td>${esc(l)}</td><td class="${v > 0 ? 'pos' : v < 0 ? 'neg' : ''}">${v > 0 ? '+' : ''}${v}</td></tr>`;
  }).join('')}<tr class="total"><td>Total</td><td>${total}</td></tr></table>`;
}

function battleHtml() {
  const b = game.battle, you = game.you, st = S(b.stageId);
  const lowerWins = st.effect === 'lowerWins';
  const key = `${b.uid}:${b.fighters[0]}:${b.fighters[1]}`;
  const lead = p => { const a = b.score[p].total, o = b.score[1 - p].total; return lowerWins ? a < o || (a === o && p === b.defender) : a > o || (a === o && p === b.defender); };
  const side = p => { const f = F(b.fighters[p]); return `<div class="fighter ${sideCls(p)} ${lead(p) ? 'leading' : ''}"><div class="small"><b>${who(p)}</b> · ${p === b.attacker ? 'launched' : 'defending'}${lead(p) ? ' · <b>winning</b>' : ''}</div>
    <div class="fname">${esc(f.name)}</div>${battleClass(p) !== f.class ? `<s class="small muted">${f.class}</s> → ${chip(battleClass(p))}` : chip(f.class)}
    ${b.blocked && b.blocked[p] ? `<div class="small neg">Can't play items (${esc(b.blocked[p])})</div>` : ''}
    ${scoreList(b.score[p].lines, b.score[p].total, `${key}:${p}`)}</div>`; };
  const mine = b.toAct === you;
  return `<div style="margin-top:12px"><div class="row" style="justify-content:space-between"><h2 style="margin:0">Battle on ${esc(st.name)}</h2><button class="ghost" id="wheelBtn2">Class wheel</button></div>
    <p class="small muted">${st.text ? (b.stageTextOff ? `<s>${esc(st.text)}</s> (Kingdom Key) · ` : `${esc(st.text)} · `) : ''}${b.autoLanded ? 'Auto-landed: −30 for the fighter that launched · ' : ''}up to ${b.maxItems} item${b.maxItems === 1 ? '' : 's'} each · ties go to the defender</p>
    <div class="versus">${side(you)}<div class="vs">VS</div>${side(1 - you)}</div>
    ${mine ? `<h3>Your move</h3><div class="row">${b.playable.map(id => {
      const it = I(id), kind = choiceKind(id);
      return `<button class="${it.signature ? 'sigbtn' : ''}" ${kind ? `data-choose="${id}"` : `data-item="${id}"`} title="${esc(it.text)}">${it.signature ? '★ ' : ''}Play ${esc(it.name)}${kind ? ` (${kind})` : ''}</button>`; }).join('')}<button class="ghost" id="pass">Pass</button></div>` : ''}</div>`;
}

function lastBattleHtml(lb) {
  const you = game.you;
  const tbl = p => `<table>${lb.score[p].lines.map(([l, v]) => `<tr><td>${esc(l)}</td><td>${v > 0 ? '+' : ''}${v}</td></tr>`).join('')}<tr class="total"><td>Total</td><td>${lb.score[p].total}</td></tr></table>`;
  return `<div class="panel"><h2>Last battle: ${esc(S(lb.stageId).name)}</h2>
    <p><b style="color:${lb.winner === you ? 'var(--ok)' : lb.winner === null || lb.winner === undefined ? 'var(--accent)' : 'var(--bad)'}">${lb.rewind ? 'Rewound by Divine Pulse: nobody won' : lb.doubleKO ? 'Double KO: nobody won' : lb.winner === you ? 'You won' : 'They won'}</b></p>
    <h3 style="color:var(--you)">You</h3>${tbl(you)}<h3 style="color:var(--them)">Them</h3>${tbl(1 - you)}</div>`;
}

function meterHtml() {
  const L = game.launch;
  const mine = L.player === game.you;
  const tgt = game.field.find(x => x.uid === L.uid);
  const tgtName = tgt && tgt.stageId ? S(tgt.stageId).name : 'a face-down stage';
  const tgtWho = tgt && tgt.occupant ? ` (${isMe(tgt.occupant.player) ? 'your' : `${esc(game.players[tgt.occupant.player].name)}'s`} ${esc(F(tgt.occupant.fighterId).name)})` : ' (empty)';
  return `<div style="margin-top:12px"><h2>${mine ? `Launch ${esc(F(L.fighterId).name)}!` : `${esc(game.players[L.player].name)} is launching ${esc(F(L.fighterId).name)}`}</h2>
    <p class="target-line">Target: <b>${esc(tgtName)}</b>${tgtWho}</p><div class="meter" id="meter" tabindex="0" aria-label="Launch meter">
    <div class="zone" style="left:${(L.zoneCenter - L.zoneWidth / 2) * 100}%;width:${L.zoneWidth * 100}%"></div>
    <div class="perf" style="left:${(L.zoneCenter - L.perfectWidth / 2) * 100}%;width:${L.perfectWidth * 100}%"></div>
    <div class="marker" id="marker"></div><div class="timer" id="mtimer"></div></div>
    <p class="small muted">${L.doubleStand ? 'Double Stand: the smallest zone of all.' : L.occupied ? 'Occupied stage: smaller zone.' : 'Empty stage.'}${mine ? ' Press <kbd>Space</kbd>, click or tap to stop.' : ''}</p></div>`;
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
  const sig = launchSig(ui.pickFighter);
  send({ type: 'startLaunch', fighterId: ui.pickFighter, uid: ui.pickSlot, itemId: sig && ui.useSig ? sig : undefined });
  ui.useSig = false;
}
// the unused signature item you can play with this fighter's launch, if any
function launchSig(fighterId) {
  const me = game.players[game.you];
  return fighterId ? (me.items.unused || []).find(id => I(id).timing === 'launch' && I(id).fighter === fighterId) : null;
}
function trapItems() {
  const me = game.players[game.you];
  const alive = id => (me.fighters.unused || []).includes(id) || me.fighters.resting.includes(id) || game.field.some(f => f.occupant && f.occupant.player === game.you && f.occupant.fighterId === id);
  return (me.items.unused || []).filter(id => I(id).effect === 'pitfall' || (I(id).sig === 'lloid-trap' && alive('isabelle')));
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
  on('openStats', showStats);
  on('newGame', () => { try { localStorage.removeItem('ssbuSeat'); } catch {} location.reload(); });
  on('wheelBtn2', showWheel);
  $app.querySelectorAll('[data-trap]').forEach(b => b.onclick = () => send({ type: 'pitfall', itemId: b.dataset.trap }));
  on('useSig', () => { ui.useSig = !ui.useSig; render(); });
  on('comet', () => send({ type: 'sigBeforeLaunch', itemId: game.players[game.you].items.unused.find(id => I(id).sig === 'comet-observatory') }));
  on('wind', () => { ui.mode = ui.mode === 'wind' ? null : 'wind'; ui.warpFrom = null; render(); });
  on('nopit', () => send({ type: 'passReaction' }));
  on('pass', () => { ui.scrollToField = true; send({ type: 'battlePass' }); });
  on('go', tryLaunch);
  on('peek', () => { ui.mode = ui.mode === 'peek' ? null : 'peek'; ui.warpFrom = null; render(); });
  on('warp', () => { ui.mode = ui.mode === 'warp' ? null : 'warp'; ui.warpFrom = null; render(); });
  $app.querySelectorAll('[data-item]').forEach(b => b.onclick = () => {
    ui.scrollToField = true; // watch the item land on the battle card
    send({ type: 'battleItem', itemId: b.dataset.item });
  });
  $app.querySelectorAll('[data-choose]').forEach(b => b.onclick = () => showChoicePicker(b.dataset.choose));
  $app.querySelectorAll('[data-place]').forEach(b => b.onclick = () => send({ type: 'placeStage', stageId: b.dataset.place }));
  $app.querySelectorAll('[data-pick]').forEach(b => b.onclick = () => {
    ui.pickFighter = ui.pickFighter === b.dataset.pick ? null : b.dataset.pick;
    if (ui.pickFighter) ui.scrollToField = true; // next: pick a stage on the field
    render();
  });
  $app.querySelectorAll('[data-slot]').forEach(b => b.onclick = () => {
    const uid = Number(b.dataset.slot);
    const me = game.players[game.you];
    if (ui.mode === 'peek') { send({ type: 'peek', itemId: me.items.unused.find(id => I(id).effect === 'peek'), uid }); ui.mode = null; return; }
    if (ui.mode === 'warp' || ui.mode === 'wind') {
      if (!ui.warpFrom) { ui.warpFrom = uid; return render(); }
      if (ui.mode === 'warp') send({ type: 'warp', itemId: me.items.unused.find(id => I(id).effect === 'warp'), fromUid: ui.warpFrom, toUid: uid });
      else send({ type: 'sigBeforeLaunch', itemId: me.items.unused.find(id => I(id).sig === 'wind-waker'), fromUid: ui.warpFrom, toUid: uid });
      ui.mode = null; ui.warpFrom = null; return;
    }
    ui.pickSlot = ui.pickSlot === uid ? null : uid; render();
  });
}
})();
