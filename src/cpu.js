// CPU opponent. It decides from the same view a human gets (no peeking at
// hidden cards), plus the public battle scoring, and returns one action at a time.

const { Game, FIGHTERS, STAGES, ITEMS, SETTINGS } = require('./engine');

const F = Object.fromEntries(FIGHTERS.map(f => [f.id, f]));
const IT = Object.fromEntries(ITEMS.map(i => [i.id, i]));

const DIFFICULTY = {
  easy: { empty: 0.6, occupied: 0.35, perfect: 0.05, itemChance: 0.4, think: 900 },
  normal: { empty: 0.8, occupied: 0.55, perfect: 0.12, itemChance: 0.75, think: 800 },
  hard: { empty: 0.92, occupied: 0.75, perfect: 0.25, itemChance: 1, think: 700 },
};

const pick = (arr, rng) => arr[Math.floor(rng() * arr.length)];

// Who the game is waiting on right now (null when nobody / game over).
function waitingOn(g) {
  switch (g.phase) {
    case 'loadout': return [0, 1].filter(p => !g.players[p].loadout);
    case 'setup': return [0, 1].filter(p => !g.players[p].setupPlaced);
    case 'refill': return [g.refillBy];
    case 'turn': return [g.current];
    case 'launch': return [g.launch.player];
    case 'reaction': return [g.reaction.player];
    case 'battle': return [g.battle.toAct];
    default: return [];
  }
}

// Every legal trio of fighters, worked out once.
let TRIOS = null;
function trios(budget) {
  if (TRIOS && TRIOS.budget === budget) return TRIOS.list;
  const list = [];
  for (let a = 0; a < FIGHTERS.length; a++)
    for (let b = a + 1; b < FIGHTERS.length; b++)
      for (let c = b + 1; c < FIGHTERS.length; c++) {
        const p = FIGHTERS[a].power + FIGHTERS[b].power + FIGHTERS[c].power;
        if (p <= budget) list.push({ ids: [FIGHTERS[a].id, FIGHTERS[b].id, FIGHTERS[c].id], power: p });
      }
  TRIOS = { budget, list };
  return list;
}

// A random team that gets as close to the Power budget as possible, with the
// stages and items that best fit those fighters' classes.
function buildLoadout(rng = Math.random, budget = SETTINGS.powerBudget) {
  const all = trios(budget);
  const best = Math.max(...all.map(t => t.power));
  const pool = all.filter(t => t.power >= best - 20);
  const team = pick(pool, rng).ids.map(id => F[id]);
  const classes = team.map(f => f.class);
  const lowCount = team.filter(f => f.power <= 450).length;

  // score each stage by the bonus it gives this team, plus a rough value for its rule
  const stageValue = st => {
    let v = classes.reduce((sum, c) => sum + st.bonus[c], 0);
    if (st.effect === 'doubleStageBonus') v *= 2;
    if (st.effect === 'lowPowerBonus' || st.effect === 'lowerPowerBonus') v += lowCount * 80;
    if (st.effect === 'swapBonus') v = 150;
    if (st.effect === 'highPowerPenalty') v -= team.filter(f => f.power >= 500).length * 80;
    if (st.effect === 'noPrintedPower') v += lowCount * 60;
    if (st.effect === 'doubleKO') v -= 150;
    return v;
  };
  const stages = ['Gold', 'Silver', 'Bronze'].map(frame => {
    const ranked = STAGES.filter(s => s.frame === frame).map(s => ({ s, v: stageValue(s) })).sort((a, b) => b.v - a.v);
    const top = ranked.filter(r => r.v >= ranked[0].v - 30);
    return pick(top, rng).s;
  });

  // red: the class boost for the team's most common class
  const counts = {};
  classes.forEach(c => (counts[c] = (counts[c] || 0) + 1));
  const most = Math.max(...Object.values(counts));
  const mainClass = pick(Object.keys(counts).filter(c => counts[c] === most), rng);
  const red = ITEMS.find(i => i.effect === 'classBoost' && i.class === mainClass);
  const blue = lowCount >= 2 ? ITEMS.find(i => i.effect === 'lowPowerBoost') : pick(ITEMS.filter(i => ['attackerBoost', 'defenderBoost'].includes(i.effect)), rng);
  const stageBonusTotal = stages.reduce((sum, st) => sum + classes.reduce((a, c) => a + Math.max(0, st.bonus[c]), 0), 0);
  const green = stageBonusTotal >= 600 ? ITEMS.find(i => i.effect === 'doubleOwnStageBonus') : pick(ITEMS.filter(i => ['changeClass', 'cancelItem'].includes(i.effect)), rng);

  return { fighters: team.map(f => f.id), stages: stages.map(s => s.id), items: [red.id, blue.id, green.id] };
}

// Rough battle strength of one of my fighters against a known opponent.
function edge(mine, theirs) {
  let v = F[mine].power - F[theirs].power;
  if (SETTINGS.classWheel[F[mine].class] === F[theirs].class) v += SETTINGS.classAdvantage;
  if (SETTINGS.classWheel[F[theirs].class] === F[mine].class) v -= SETTINGS.classAdvantage;
  return v;
}

// Find a stop time (ms) that lands where we decided: 'perfect', 'hit' or 'miss'.
function stopTime(launch, outcome, rng) {
  const ok = [];
  const limit = Math.min(launch.timeLimitSeconds * 1000 - 300, 3500);
  for (let ms = 350; ms <= limit; ms += 5) {
    const d = Math.abs(Game.markerAt(launch, ms / 1000) - launch.zoneCenter);
    const perfect = d <= launch.perfectWidth / 2;
    const hit = d <= launch.zoneWidth / 2;
    if ((outcome === 'perfect' && perfect) || (outcome === 'hit' && hit && !perfect) || (outcome === 'miss' && !hit)) ok.push(ms);
  }
  return ok.length ? pick(ok, rng) : 1000;
}

// Returns { action, delayMs } for the CPU seat, or null if it has nothing to do.
function decide(game, seat, level = 'normal', rng = Math.random) {
  const D = DIFFICULTY[level] || DIFFICULTY.normal;
  if (!waitingOn(game).includes(seat)) return null;
  const v = game.viewFor(seat);
  const me = v.players[seat];
  const think = D.think + Math.floor(rng() * 400);

  if (v.phase === 'loadout') return { action: { type: 'loadout', ...buildLoadout(rng, v.settings.powerBudget) }, delayMs: think };

  if (v.phase === 'setup' || v.phase === 'refill') {
    // keep gold stages for later, place silver/bronze first
    const order = [...me.stages.unused].sort((a, b) => (STAGES.find(s => s.id === a).frame === 'Gold') - (STAGES.find(s => s.id === b).frame === 'Gold'));
    return { action: { type: 'placeStage', stageId: order[0] }, delayMs: think };
  }

  if (v.phase === 'reaction') {
    const occ = v.field.find(f => f.uid === v.reaction.uid).occupant;
    const pitfall = me.items.unused.find(id => IT[id].effect === 'pitfall');
    const strong = F[occ.fighterId].power >= 500;
    return { action: strong && rng() < D.itemChance ? { type: 'pitfall', itemId: pitfall } : { type: 'passReaction' }, delayMs: think };
  }

  if (v.phase === 'turn') {
    // recall rule: with an empty hand, launch one of the fighters standing on the field
    const fighters = me.fighters.unused.length ? me.fighters.unused : v.field.filter(f => f.occupant && f.occupant.player === seat).map(f => f.occupant.fighterId);
    const targets = v.field.filter(f => !(f.occupant && f.occupant.player === seat));
    // best attack on an opponent's stage, if it looks winnable
    let best = null;
    for (const t of targets.filter(t => t.occupant)) {
      for (const f of fighters) {
        const e = edge(f, t.occupant.fighterId);
        if (!best || e > best.e) best = { f, uid: t.uid, e };
      }
    }
    const empties = targets.filter(t => !t.occupant);
    let choice;
    if (best && (best.e > -40 || empties.length === 0)) choice = { fighterId: best.f, uid: best.uid };
    else {
      // claim an empty stage with a fighter that's hard to beat
      const f = [...fighters].sort((a, b) => F[b].power - F[a].power)[rng() < 0.6 ? 0 : fighters.length - 1];
      choice = { fighterId: f, uid: (empties.length ? pick(empties, rng) : pick(targets, rng)).uid };
    }
    return { action: { type: 'startLaunch', ...choice }, delayMs: think };
  }

  if (v.phase === 'launch') {
    const L = v.launch;
    const r = rng();
    const hitChance = L.occupied ? D.occupied : D.empty;
    const outcome = r < D.perfect ? 'perfect' : r < hitChance ? 'hit' : 'miss';
    const ms = stopTime(L, outcome, rng);
    return { action: { type: 'stopLaunch', elapsedMs: ms }, delayMs: ms };
  }

  if (v.phase === 'battle') {
    const b = v.battle;
    const opp = 1 - seat;
    const playable = b.playable;
    if (!playable.length) return { action: { type: 'battlePass' }, delayMs: think };
    const score = game.scoreBattle(); // public information once the stage is face up
    const lowerWins = STAGES.find(s => s.id === b.stageId).effect === 'lowerWins';
    const ahead = lowerWins ? score[seat].total < score[opp].total : score[seat].total > score[opp].total || (score[seat].total === score[opp].total && b.defender === seat);
    if (ahead || lowerWins || rng() > D.itemChance) return { action: { type: 'battlePass' }, delayMs: think };
    // prefer the item that helps most
    const oppClass = game.classOf(opp);
    const beatsOpp = Object.keys(SETTINGS.classWheel).find(c => SETTINGS.classWheel[c] === oppClass);
    const value = id => {
      const it = IT[id];
      if (it.effect === 'attackerBoost') return seat === b.attacker ? 100 : 0;
      if (it.effect === 'defenderBoost') return seat === b.defender ? 100 : 0;
      if (it.effect === 'lowPowerBoost') return F[b.fighters[seat]].power <= 450 ? 100 : 50;
      if (it.effect === 'cancelItem') return 120;
      if (it.effect === 'changeClass') return 100;
      if (it.effect === 'classBoost') return game.classOf(seat) === it.class ? 150 : 50;
      if (it.effect === 'comebackBoost') return 150;
      if (it.effect === 'cancelAdvantage') return 100;
      if (it.effect === 'doubleOwnStageBonus') return Math.max(0, STAGES.find(s => s.id === b.stageId).bonus[game.classOf(seat)]);
      return 75;
    };
    const itemId = [...playable].sort((a, b2) => value(b2) - value(a))[0];
    if (value(itemId) <= 0) return { action: { type: 'battlePass' }, delayMs: think };
    return { action: { type: 'battleItem', itemId, chosenClass: beatsOpp }, delayMs: think };
  }
  return null;
}

module.exports = { decide, waitingOn, buildLoadout, DIFFICULTY };
