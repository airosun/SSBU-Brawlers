// SSBU Brawlers rules engine.
// A pure, server-side state machine: every player action goes through act(),
// which validates it against the rules in the Core Ruleset (v0.1) and returns
// events for the server to broadcast. No networking or timers live here.

const FIGHTERS = require('../data/fighters.json');
const STAGES = require('../data/stages.json');
// signature items belong to one fighter each; they live beside the regular items
const ITEMS = [...require('../data/items.json'), ...require('../data/signatures.json')];
const SETTINGS = require('../data/settings.json');

const byId = list => Object.fromEntries(list.map(x => [x.id, x]));
const F = byId(FIGHTERS);
const ST = byId(STAGES);
const IT = byId(ITEMS);
const CLASSES = Object.keys(SETTINGS.classWheel);
// Hero's Command Menu: 3 of these are offered at random in each battle
const COMMANDS = {
  oomph: { name: 'Oomph', text: '+100' },
  kaboom: { name: 'Kaboom', text: 'Opponent -100' },
  kaclang: { name: 'Kaclang', text: "+30, and Hero can't be defeated this battle" },
  acceleratle: { name: 'Acceleratle', text: '+60, and Hero wins ties' },
  'magic-burst': { name: 'Magic Burst', text: '+180, then Hero rests' },
  bounce: { name: 'Bounce', text: "The opponent's Power-lowering items are turned back on them" },
  'psyche-up': { name: 'Psyche Up', text: '+80, or +120 if Hero launched into this battle' },
  zap: { name: 'Zap', text: 'Opponent -60 and loses class advantage' },
};
const CHOICES = {
  switch: ['Rushdown', 'Grappler', 'Heavy'],
  'monado-arts': ['buster', 'shield', 'speed'],
  'aegis-core': ['pyra', 'mythra'],
};

class RuleError extends Error {}
const fail = msg => { throw new RuleError(msg); };

// Small seeded RNG so games (and tests) can be replayed.
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Game {
  constructor({ names = ['Player 1', 'Player 2'], seed = Date.now(), luckMode = false, settings = {} } = {}) {
    this.s = { ...SETTINGS, ...settings, launch: { ...SETTINGS.launch, ...(settings.launch || {}) } };
    this.rng = makeRng(seed);
    this.luckMode = luckMode;
    this.phase = 'loadout';
    this.players = names.map(name => ({
      name,
      loadout: null,
      fighters: { unused: [], resting: [], defeated: [] }, // resting = missed launches, back when the hand is empty
      missStreak: 0,
      stages: { unused: [], won: [] },
      items: { unused: [], used: [] },
      peeks: {}, // field uid -> stage id this player has looked at
      powerMods: {}, // fighter id -> lasting change to printed Power (Deep Breathing)
      revive: {}, // fighter id -> true: comes back the first time it's defeated (Meta Ridley)
      seesItems: false, // Triforce of Wisdom: can see the opponent's unused items
      lastBattleItem: null, // last regular battle item played (for Mega Man's Weapon Get)
      lastResult: {}, // fighter id -> 'won' | 'lost' in its most recent battle (Star Punch)
      stats: { launches: 0, landed: 0, perfect: 0, missed: 0, auto: 0, battles: 0, battlesWon: 0, kos: 0, itemsUsed: 0, bestTotal: 0, bonusTotal: 0, fighters: {} },
      setupPlaced: false,
    }));
    this.field = []; // { uid, stageId, placedBy, faceUp, occupant: { player, fighterId, order } | null }
    this.current = 0;
    this.turn = 0;
    this.passStreak = 0;
    this.launch = null;
    this.reaction = null;
    this.battle = null;
    this.refillBy = null;
    this.extraTurn = null; // Arwing: this player goes again after their turn
    this.winner = null; // 0, 1, 'draw'
    this.endReason = null;
    this.nextUid = 1;
    this.order = 0;
    this.log = [];
    // stages with more than one image (Town and City) use one, picked at random, for the whole game
    this.stageArt = Object.fromEntries(STAGES.filter(st => st.images && st.images.length).map(st => [st.id, st.images[Math.floor(this.rng() * st.images.length)]]));
  }

  // ---------- helpers ----------
  other(p) { return 1 - p; }
  name(p) { return this.players[p].name; }
  say(text) { this.log.push(text); this.events.push({ type: 'log', text }); }
  wins(p) { return this.players[p].stages.won.length; }
  slot(uid) { return this.field.find(f => f.uid === uid) || fail('That stage is not on the field.'); }
  onField(p) { return this.field.filter(f => f.occupant && f.occupant.player === p); }
  // Fighters you can launch: your hand, or (recall rule) your standing fighters when your hand is empty.
  launchable(p) {
    const hand = this.players[p].fighters.unused;
    return hand.length ? hand : this.onField(p).map(f => f.occupant.fighterId);
  }
  recalling(p) { return this.players[p].fighters.unused.length === 0; }
  // Any stage can be targeted: an empty one, an opponent's, or your own (a Double Stand).
  legalTargets(p) { return this.field; }

  fstat(p, fighterId) {
    const f = this.players[p].stats.fighters;
    return (f[fighterId] = f[fighterId] || { launches: 0, landed: 0, battles: 0, wins: 0, kos: 0 });
  }

  // ---------- entry point ----------
  act(p, action) {
    this.events = [];
    if (this.phase === 'over') fail('The game is over.');
    const fn = {
      loadout: this.submitLoadout,
      placeStage: this.placeStage,
      peek: this.useAssistTrophy,
      sigBeforeLaunch: this.useSignatureBeforeLaunch,
      warp: this.useWarpStar,
      startLaunch: this.startLaunch,
      stopLaunch: this.stopLaunch,
      pitfall: this.usePitfall,
      passReaction: this.passReaction,
      battleItem: this.playBattleItem,
      battlePass: this.passBattle,
      forfeit: this.forfeit,
    }[action.type];
    if (!fn) fail('Unknown action.');
    fn.call(this, p, action);
    return this.events;
  }

  // ---------- loadout and setup ----------
  submitLoadout(p, { fighters = [], stages = [], items = [] }) {
    if (this.phase !== 'loadout') fail('Loadouts are already locked in.');
    const pl = this.players[p];
    if (pl.loadout) fail('You already locked in your loadout.');
    if (fighters.length !== 3 || new Set(fighters).size !== 3) fail('Pick 3 different fighters.');
    fighters.forEach(id => F[id] || fail(`Unknown fighter: ${id}`));
    const power = fighters.reduce((sum, id) => sum + F[id].power, 0);
    if (power > this.s.powerBudget) fail(`Your fighters add up to ${power} Power, over the ${this.s.powerBudget} budget.`);
    if (stages.length !== 3) fail('Pick 3 stages.');
    stages.forEach(id => ST[id] || fail(`Unknown stage: ${id}`));
    if (new Set(stages.map(id => ST[id].frame)).size !== 3) fail('Pick 1 gold, 1 silver and 1 bronze stage.');
    if (items.length !== 3) fail('Pick 3 items.');
    items.forEach(id => IT[id] || fail(`Unknown item: ${id}`));
    if (new Set(items.map(id => IT[id].color)).size !== 3) fail('Pick 1 red, 1 blue and 1 green item.');
    const sigs = items.filter(id => IT[id].signature);
    if (sigs.length > this.s.maxSignatures) fail(`You can bring at most ${this.s.maxSignatures} signature item.`);
    for (const id of sigs) if (!fighters.includes(IT[id].fighter)) fail(`${IT[id].name} needs ${F[IT[id].fighter].name} on your team.`);
    const itemCost = items.reduce((sum, id) => sum + IT[id].cost, 0);
    if (itemCost > this.s.itemBudget) fail(`Your items cost ${itemCost} points, over the ${this.s.itemBudget}-point item budget.`);
    pl.loadout = { fighters, stages, items };
    pl.fighters.unused = [...fighters];
    pl.stages.unused = [...stages];
    pl.items.unused = [...items];
    this.say(`${this.name(p)} locked in their loadout.`);
    if (this.players.every(x => x.loadout)) {
      this.phase = 'setup';
      this.say('Both loadouts are in. Each player places 1 stage face down.');
    }
  }

  placeStage(p, { stageId }) {
    const pl = this.players[p];
    if (this.phase === 'setup') {
      if (pl.setupPlaced) fail('You already placed your stage.');
    } else if (this.phase === 'refill') {
      if (this.refillBy !== p) fail("It's not your turn to place a stage.");
    } else fail("You can't place a stage right now.");
    if (!pl.stages.unused.includes(stageId)) fail("That stage isn't in your unused pile.");
    pl.stages.unused = pl.stages.unused.filter(id => id !== stageId);
    this.field.push({ uid: this.nextUid++, stageId, placedBy: p, faceUp: false, occupant: null });
    this.say(`${this.name(p)} placed a stage face down.`);
    if (this.phase === 'setup') {
      pl.setupPlaced = true;
      if (this.players.every(x => x.setupPlaced)) {
        this.current = this.rng() < 0.5 ? 0 : 1;
        this.say(`Coin flip: ${this.name(this.current)} goes first.`);
        this.beginTurn();
      }
    } else {
      this.refillBy = null;
      this.endTurn();
    }
  }

  // ---------- turn flow ----------
  beginTurn() {
    this.phase = 'turn';
    this.turn++;
    const p = this.current;
    const pl = this.players[p];
    // rested fighters come back once the hand is empty
    if (pl.fighters.unused.length === 0 && pl.fighters.resting.length) {
      pl.fighters.unused = pl.fighters.resting;
      pl.fighters.resting = [];
      this.say(`${this.name(p)}'s hand is empty, so their resting fighters come back.`);
    }
    if (pl.fighters.unused.length === 0 && this.onField(p).length === 0) {
      return this.finish(this.other(p), `${this.name(p)} has no fighters left.`);
    }
    if (this.launchable(p).length === 0 || this.legalTargets(p).length === 0) {
      const why = this.launchable(p).length === 0 ? 'has no fighter to launch' : 'has no stage to target';
      this.say(`${this.name(p)} ${why} and passes.`);
      this.passStreak++;
      if (this.passStreak >= 2) return this.stalemate();
      this.current = this.other(p);
      return this.beginTurn();
    }
  }

  endTurn() {
    if (this.checkWin()) return;
    if (this.extraTurn === this.current) {
      this.extraTurn = null;
      this.say(`Arwing: ${this.name(this.current)} takes another turn.`);
    } else {
      this.extraTurn = null;
      this.current = this.other(this.current);
    }
    this.beginTurn();
  }

  // Is this fighter still in the game for player p (in hand, resting or standing on the field)?
  inGame(p, fighterId) {
    const f = this.players[p].fighters;
    return f.unused.includes(fighterId) || f.resting.includes(fighterId) || this.onField(p).some(x => x.occupant.fighterId === fighterId);
  }

  checkWin() {
    for (const p of [0, 1]) {
      if (this.wins(p) >= this.s.winsNeeded) {
        this.finish(p, `${this.name(p)} won ${this.s.winsNeeded} stages.`);
        return true;
      }
    }
    return false;
  }

  // A player with no fighters anywhere (hand, resting or on the field) is out, so the game ends right away.
  hasFighters(p) { const f = this.players[p].fighters; return f.unused.length + f.resting.length + this.onField(p).length > 0; }
  checkOutOfFighters() {
    const out = [0, 1].filter(p => !this.hasFighters(p));
    if (!out.length) return false;
    if (out.length === 1) { this.finish(this.other(out[0]), `${this.name(out[0])} has no fighters left.`); return true; }
    const [a, b] = [this.wins(0), this.wins(1)];
    if (a === b) this.finish('draw', 'Both players are out of fighters, and stages won are tied.');
    else { const w = a > b ? 0 : 1; this.finish(w, `Both players are out of fighters. ${this.name(w)} has won more stages.`); }
    return true;
  }

  stalemate() {
    const [a, b] = [this.wins(0), this.wins(1)];
    if (a === b) return this.finish('draw', 'Neither player can move, and stages won are tied.');
    const w = a > b ? 0 : 1;
    return this.finish(w, `Neither player can move. ${this.name(w)} has won more stages.`);
  }

  finish(winner, reason) {
    this.phase = 'over';
    this.winner = winner;
    this.endReason = reason;
    this.launch = this.battle = this.reaction = null;
    this.say(winner === 'draw' ? `Draw. ${reason}` : `${this.name(winner)} wins! ${reason}`);
    this.events.push({ type: 'gameOver', winner, reason });
  }

  forfeit(p) {
    this.finish(this.other(p), `${this.name(p)} forfeited.`);
  }

  requireTurn(p) {
    if (this.phase !== 'turn') fail("You can't do that right now.");
    if (this.current !== p) fail("It's not your turn.");
  }

  takeItem(p, itemId, timing) {
    const pl = this.players[p];
    if (!pl.items.unused.includes(itemId)) fail("That item isn't in your unused pile.");
    if (IT[itemId].timing !== timing) fail(`${IT[itemId].name} can't be played now.`);
    pl.items.unused = pl.items.unused.filter(id => id !== itemId);
    pl.items.used.push(itemId);
    pl.stats.itemsUsed++;
    return IT[itemId];
  }

  // ---------- before-launch items ----------
  // Wind Waker (move a standing fighter, then launch as normal) and Comet Observatory (look at every face-down stage).
  useSignatureBeforeLaunch(p, { itemId, fromUid, toUid }) {
    this.requireTurn(p);
    const it = IT[itemId];
    if (!it || !it.signature || it.timing !== 'beforeLaunch') fail("That item can't be played before a launch.");
    if (!this.inGame(p, it.fighter)) fail(`${it.name} needs ${F[it.fighter].name} still in the game.`);
    if (it.sig === 'wind-waker') {
      const from = this.slot(fromUid), to = this.slot(toUid);
      if (!from.occupant || from.occupant.player !== p) fail('Pick one of your standing fighters.');
      if (to.occupant) fail('Wind Waker needs an empty stage.');
      this.takeItem(p, itemId, 'beforeLaunch');
      this.events.push({ type: 'itemPlayed', player: p, itemId });
      to.occupant = { ...from.occupant, order: ++this.order };
      from.occupant = null;
      this.say(`${this.name(p)} used Wind Waker to move ${F[to.occupant.fighterId].name} to another stage. They still launch this turn.`);
      if (this.launchable(p).length === 0) this.endTurn();
      return;
    }
    if (it.sig === 'comet-observatory') {
      const down = this.field.filter(f => !f.faceUp);
      if (!down.length) fail('There are no face-down stages to look at.');
      this.takeItem(p, itemId, 'beforeLaunch');
      this.events.push({ type: 'itemPlayed', player: p, itemId });
      for (const f of down) { this.players[p].peeks[f.uid] = f.stageId; this.events.push({ type: 'peek', player: p, uid: f.uid, stageId: f.stageId }); }
      this.say(`${this.name(p)} used Comet Observatory to look at every face-down stage.`);
      return;
    }
    fail('Unknown signature item.');
  }

  useAssistTrophy(p, { itemId, uid }) {
    this.requireTurn(p);
    if (IT[itemId]?.effect !== 'peek') fail('That item is not Assist Trophy.');
    const slot = this.slot(uid);
    if (slot.faceUp) fail('That stage is already face up.');
    this.takeItem(p, itemId, 'beforeLaunch');
    this.players[p].peeks[uid] = slot.stageId;
    this.events.push({ type: 'itemPlayed', player: p, itemId });
    this.say(`${this.name(p)} used Assist Trophy to look at a face-down stage.`);
    this.events.push({ type: 'peek', player: p, uid, stageId: slot.stageId });
  }

  useWarpStar(p, { itemId, fromUid, toUid }) {
    this.requireTurn(p);
    if (IT[itemId]?.effect !== 'warp') fail('That item is not Warp Star.');
    const from = this.slot(fromUid);
    const to = this.slot(toUid);
    if (!from.occupant || from.occupant.player !== p) fail('Pick one of your standing fighters.');
    if (to.occupant) fail('Warp Star needs an empty stage.');
    this.takeItem(p, itemId, 'beforeLaunch');
    this.events.push({ type: 'itemPlayed', player: p, itemId });
    to.occupant = { ...from.occupant, order: ++this.order };
    from.occupant = null;
    this.passStreak = 0;
    this.say(`${this.name(p)} used Warp Star to move ${F[to.occupant.fighterId].name} to another stage.`);
    this.endTurn();
  }

  // ---------- the Launch ----------
  startLaunch(p, { fighterId, uid, itemId = null, now = Date.now() }) {
    this.requireTurn(p);
    if (!this.launchable(p).includes(fighterId)) fail("That fighter can't be launched.");
    const slot = this.slot(uid);
    if (slot.occupant && slot.occupant.player === p && slot.occupant.fighterId === fighterId) fail("That fighter is already standing on that stage.");
    // a signature item played with this launch (Flutter Jump, Arwing, Rocketbarrel, Gyromite, Power of Flight)
    let sig = null;
    if (itemId) {
      const it = IT[itemId];
      if (!it || it.timing !== 'launch') fail("That item can't be played with a launch.");
      if (it.fighter !== fighterId) fail(`${it.name} only works when ${F[it.fighter].name} launches.`);
      this.takeItem(p, itemId, 'launch');
      this.events.push({ type: 'itemPlayed', player: p, itemId });
      this.say(`${this.name(p)} played ${it.name} with the launch.`);
      sig = it.sig;
    }
    // recall rule: with an empty hand, pick up one of your standing fighters and launch it
    let recalledFrom = null;
    if (this.recalling(p)) {
      const from = this.field.find(f => f.occupant && f.occupant.player === p && f.occupant.fighterId === fighterId);
      from.occupant = null;
      recalledFrom = from.uid;
      this.say(`${this.name(p)} has no fighters in hand and recalls ${F[fighterId].name} from the field.`);
    }
    const L = this.s.launch;
    const occupied = !!slot.occupant;
    const doubleStand = !!(slot.occupant && slot.occupant.player === p); // landing on your own fighter
    this.players[p].stats.launches++;
    this.fstat(p, fighterId).launches++;
    this.passStreak = 0;
    this.launch = { player: p, fighterId, uid, occupied, doubleStand, recalledFrom, sig };
    this.say(`${this.name(p)} launches ${F[fighterId].name} at ${doubleStand ? `their own ${F[slot.occupant.fighterId].name}'s stage (Double Stand)` : occupied ? `${F[slot.occupant.fighterId].name}'s stage` : 'an empty stage'}.`);
    // miss limit: after too many misses in a row, this launch lands automatically
    if (sig === 'power-of-flight') {
      this.say('Power of Flight: the launch lands automatically.');
      return this.resolveLanding(true, false, null, null, true);
    }
    if (this.players[p].missStreak >= this.s.maxMissStreak) {
      return this.resolveLanding(true, false, null, `Guaranteed landing after ${this.s.maxMissStreak} misses in a row.`);
    }
    if (this.luckMode) {
      let chance = doubleStand ? L.luckDoubleStand : occupied ? L.luckOccupied : L.luckEmpty;
      if (sig === 'rocketbarrel' || sig === 'gyromite') chance = Math.min(0.95, chance * 1.35);
      return this.resolveLanding(this.rng() < chance, false);
    }
    let w = doubleStand ? L.doubleStandZone : occupied ? L.occupiedZone : L.emptyZone;
    if (sig === 'rocketbarrel') w = Math.min(0.9, w * 2);
    Object.assign(this.launch, {
      zoneWidth: w,
      zoneCenter: w / 2 + this.rng() * (1 - w),
      perfectWidth: Math.min(L.perfectBand, w),
      start: this.rng(),
      dir: this.rng() < 0.5 ? 1 : -1,
      sweepSeconds: L.sweepSeconds * (sig === 'gyromite' ? 2 : 1),
      timeLimitSeconds: L.timeLimitSeconds,
      startedAt: now,
    });
    this.phase = 'launch';
    this.events.push({ type: 'launchStarted', launch: this.publicLaunch() });
  }

  publicLaunch() {
    if (!this.launch) return null;
    const { player, fighterId, uid, occupied, doubleStand, sig, zoneWidth, zoneCenter, perfectWidth, start, dir, sweepSeconds, timeLimitSeconds, startedAt } = this.launch;
    return { player, fighterId, uid, occupied, doubleStand, sig, zoneWidth, zoneCenter, perfectWidth, start, dir, sweepSeconds, timeLimitSeconds, startedAt };
  }

  static markerAt(launch, seconds) {
    const s = launch.start + (launch.dir * seconds) / launch.sweepSeconds;
    const u = ((s % 2) + 2) % 2;
    return u <= 1 ? u : 2 - u;
  }

  // elapsedMs is what the player's screen measured; the server caps it by its own clock.
  stopLaunch(p, { elapsedMs, now = Date.now() }) {
    if (this.phase !== 'launch' || this.launch.player !== p) fail('You have no launch running.');
    const serverMs = now - this.launch.startedAt;
    let ms = Number(elapsedMs);
    if (!Number.isFinite(ms) || ms < 0) ms = serverMs;
    ms = Math.min(ms, serverMs + 250);
    const seconds = ms / 1000;
    if (seconds > this.launch.timeLimitSeconds) return this.resolveLanding(false, false, 'Time ran out.');
    const pos = Game.markerAt(this.launch, seconds);
    const d = Math.abs(pos - this.launch.zoneCenter);
    const hit = d <= this.launch.zoneWidth / 2;
    const perfect = d <= this.launch.perfectWidth / 2;
    this.events.push({ type: 'launchStopped', position: pos, hit, perfect });
    this.resolveLanding(hit, perfect);
  }

  timeoutLaunch() {
    this.events = [];
    if (this.phase !== 'launch') return this.events;
    this.resolveLanding(false, false, 'Time ran out.');
    return this.events;
  }

  resolveLanding(hit, perfect, note, guaranteed, noPenalty = false) {
    const { player: p, fighterId, uid, sig } = this.launch;
    if (!hit && sig === 'flutter-jump') { hit = true; note = null; this.say('Flutter Jump: Yoshi saves the launch and lands.'); }
    const slot = this.slot(uid);
    this.launch = null;
    this.phase = 'turn';
    const pl0 = this.players[p];
    this.events.push({ type: 'landing', player: p, fighterId, uid, hit, perfect, note: note || null, guaranteed: guaranteed || null, battle: hit && !!slot.occupant });
    if (guaranteed) { this.say(guaranteed); pl0.stats.auto++; }
    if (hit) { pl0.stats.landed++; this.fstat(p, fighterId).landed++; if (perfect) pl0.stats.perfect++; }
    if (!hit) {
      pl0.stats.missed++;
      // a missed fighter rests: out of the hand until the hand is empty
      pl0.fighters.unused = pl0.fighters.unused.filter(id => id !== fighterId);
      pl0.fighters.resting.push(fighterId);
      pl0.missStreak++;
      const left = this.s.maxMissStreak - pl0.missStreak;
      this.say(`Missed${note ? ` (${note})` : ''}. ${F[fighterId].name} rests until ${this.name(p)}'s hand is empty.` +
        (left <= 0 ? ` ${this.name(p)}'s next launch is guaranteed to land.` : ''));
      return this.endTurn();
    }
    pl0.missStreak = 0;
    const pl = this.players[p];
    pl.fighters.unused = pl.fighters.unused.filter(id => id !== fighterId);
    const penalty = !!guaranteed && !noPenalty;
    if (slot.occupant && slot.occupant.player === p) return this.resolveDoubleStand(p, fighterId, slot, perfect, penalty);
    if (!slot.occupant) {
      slot.occupant = { player: p, fighterId, order: ++this.order };
      this.say(`${perfect ? 'Perfect launch! ' : ''}${F[fighterId].name} lands on an empty stage.`);
      if (sig === 'arwing') this.extraTurn = p;
      const q = this.other(p);
      if (this.trapsFor(q).length) {
        this.phase = 'reaction';
        this.reaction = { player: q, uid };
        this.events.push({ type: 'reaction', player: q, uid });
        return;
      }
      return this.endTurn();
    }
    this.say(`${perfect ? 'Perfect launch! ' : ''}${F[fighterId].name} lands on ${F[slot.occupant.fighterId].name}'s stage. Battle!`);
    this.startBattle(p, fighterId, slot, perfect, penalty);
  }

  // Items that can answer an opponent landing on an empty stage: Pitfall, and Isabelle's Lloid Trap.
  trapsFor(q) {
    return this.players[q].items.unused.filter(id => IT[id].effect === 'pitfall' || (IT[id].sig === 'lloid-trap' && this.inGame(q, 'isabelle')));
  }

  // Double Stand (from Bakugan): you landed on your own fighter, so one of them has to move.
  // The newly landed fighter moves to an empty stage if there is one; otherwise onto an
  // opponent's fighter, which starts a battle there. With nowhere to go, you win the stage
  // and both fighters go back to your hand.
  resolveDoubleStand(p, fighterId, slot, perfect, guaranteed) {
    const others = this.field.filter(f => f.uid !== slot.uid);
    const empty = others.find(f => !f.occupant);
    const enemy = others.find(f => f.occupant && f.occupant.player !== p);
    const stayer = slot.occupant.fighterId;
    if (empty) {
      empty.occupant = { player: p, fighterId, order: ++this.order };
      this.say(`Double Stand! ${F[fighterId].name} lands next to ${F[stayer].name} and moves to the empty stage.`);
      this.events.push({ type: 'doubleStand', player: p, fighterId, outcome: 'moved', uid: empty.uid });
      return this.endTurn();
    }
    if (enemy) {
      this.say(`Double Stand! ${F[fighterId].name} lands next to ${F[stayer].name} and jumps onto ${F[enemy.occupant.fighterId].name}'s stage. Battle!`);
      this.events.push({ type: 'doubleStand', player: p, fighterId, outcome: 'battle', uid: enemy.uid });
      return this.startBattle(p, fighterId, enemy, perfect, guaranteed);
    }
    // nowhere to move: take the stage, and both fighters return to your hand
    const pl = this.players[p];
    pl.stages.won.push(slot.stageId);
    pl.fighters.unused.push(stayer, fighterId);
    this.field = this.field.filter(f => f.uid !== slot.uid);
    for (const x of this.players) delete x.peeks[slot.uid];
    this.say(`Double Stand! With nowhere to move, ${this.name(p)} takes ${ST[slot.stageId].name}, and ${F[stayer].name} and ${F[fighterId].name} go back to their hand.`);
    this.events.push({ type: 'doubleStand', player: p, fighterId, outcome: 'captured', stageId: slot.stageId });
    if (this.checkWin()) return;
    if (this.field.length < 2) {
      const by = [this.other(p), p].find(x => this.players[x].stages.unused.length > 0);
      if (by !== undefined) {
        this.phase = 'refill';
        this.refillBy = by;
        this.say(`${this.name(by)} places a new stage.`);
        return;
      }
    }
    this.endTurn();
  }

  usePitfall(p, { itemId }) {
    if (this.phase !== 'reaction' || this.reaction.player !== p) fail("You can't play that now.");
    if (!this.trapsFor(p).includes(itemId)) fail("You can't play that item now.");
    const it = this.takeItem(p, itemId, 'afterOpponentLands');
    this.events.push({ type: 'itemPlayed', player: p, itemId });
    const slot = this.slot(this.reaction.uid);
    const occ = slot.occupant;
    // Snake's Cardboard Box answers a trap by itself
    const owner = this.players[occ.player];
    if (occ.fighterId === 'snake' && owner.items.unused.includes('cardboard-box')) {
      this.takeItem(occ.player, 'cardboard-box', 'auto');
      this.events.push({ type: 'itemPlayed', player: occ.player, itemId: 'cardboard-box', cancelledItemId: itemId });
      this.reaction = null;
      this.phase = 'turn';
      this.say(`${this.name(p)} played ${it.name}, but Snake hides in his Cardboard Box! The trap is cancelled and Snake stays put.`);
      return this.endTurn();
    }
    slot.occupant = null;
    this.players[occ.player].fighters.unused.push(occ.fighterId);
    this.reaction = null;
    this.phase = 'turn';
    this.say(`${this.name(p)} used ${it.name}! ${F[occ.fighterId].name} goes back to ${this.name(occ.player)}'s unused pile.`);
    this.endTurn();
  }

  passReaction(p) {
    if (this.phase !== 'reaction' || this.reaction.player !== p) fail('Nothing to pass.');
    this.reaction = null;
    this.phase = 'turn';
    this.endTurn();
  }

  // ---------- battles ----------
  startBattle(attacker, fighterId, slot, perfect, autoLanded = false) {
    slot.faceUp = true;
    const stage = ST[slot.stageId];
    const defender = slot.occupant.player;
    this.battle = {
      uid: slot.uid,
      stageId: slot.stageId,
      attacker,
      defender,
      fighters: { [attacker]: fighterId, [defender]: slot.occupant.fighterId },
      defenderOrder: slot.occupant.order,
      perfect,
      autoLanded, // reached the stage through the miss limit: -30, the mirror of a Perfect launch
      played: { 0: [], 1: [] }, // { itemId, cancelled, class?, choice?, value?, copyOf? }
      blocked: { 0: null, 1: null }, // name of the item that stops this side playing more items
      heroOptions: { 0: null, 1: null }, // Hero's Command Menu: the 3 commands on offer this battle
      toAct: attacker,
      passes: 0,
      maxItems: stage.effect === 'noItems' ? 0 : stage.effect === 'twoItems' ? 2 : this.s.maxItemsPerBattle,
    };
    for (const p of [0, 1]) {
      if (this.battle.fighters[p] === 'hero' && this.players[p].items.unused.includes('command-menu')) {
        const pool = Object.keys(COMMANDS);
        const pickd = [];
        while (pickd.length < 3) { const c = pool[Math.floor(this.rng() * pool.length)]; if (!pickd.includes(c)) pickd.push(c); }
        this.battle.heroOptions[p] = pickd;
      }
    }
    this.phase = 'battle';
    this.say(`The stage flips: ${stage.name}${stage.text ? ` — ${stage.text}` : ''}`);
    this.events.push({ type: 'battleStarted', stageId: slot.stageId, uid: slot.uid });
    this.autoPass();
  }

  // the rule key of a played item: a regular item's effect, a signature's own key, or what Weapon Get copied
  effOf(rec) {
    const it = IT[rec.copyOf || rec.itemId];
    return it.effect === 'sig' ? it.sig : it.effect;
  }
  itemOf(rec) { return IT[rec.copyOf || rec.itemId]; }
  active(p, key) {
    return this.battle.played[p].filter(x => !x.cancelled && this.effOf(x) === key);
  }
  has(p, key, choice) { return this.active(p, key).some(x => choice === undefined || x.choice === choice); }
  defeatedCount(p) { return this.players[p].fighters.defeated.length; }
  team(p) { return this.players[p].loadout ? this.players[p].loadout.fighters : []; }
  printedPower(p, fighterId) { return F[fighterId].power + (this.players[p].powerMods[fighterId] || 0); }

  // A rule that stage text normally sets, unless Sora's Kingdom Key shuts the text off for this battle.
  stageEffect() {
    const b = this.battle;
    if ([0, 1].some(p => this.has(p, 'kingdom-key'))) return null;
    return ST[b.stageId].effect || null;
  }

  // the class before Copy Ability / Devil Gene look at the other side
  baseClass(p) {
    const b = this.battle;
    let cls = F[b.fighters[p]].class;
    for (const rec of b.played[p]) {
      if (rec.cancelled) continue;
      const k = this.effOf(rec);
      if (k === 'changeClass' || k === 'switch') cls = rec.class;
      if (k === 'dragonstone') cls = 'Heavy';
    }
    return cls;
  }

  classOf(p) {
    const q = this.other(p);
    if (this.has(p, 'copy-ability')) return this.baseClass(q);
    if (this.has(p, 'devil-gene')) {
      const W = this.s.classWheel, qc = this.baseClass(q);
      if (W.Heavy === qc) return 'Heavy';
      if (W.Grappler === qc) return 'Grappler';
      if (W[qc] !== 'Heavy') return 'Heavy';
      return 'Grappler';
    }
    return this.baseClass(p);
  }

  canPlayItem(p, itemId) {
    const b = this.battle;
    const it = IT[itemId];
    if (!it || it.timing !== 'battle') return false;
    if (it.signature && b.fighters[p] !== it.fighter) return false;
    if (b.blocked[p]) return false;
    if (b.played[p].length >= b.maxItems) return false;
    const q = this.other(p);
    const k = it.effect === 'sig' ? it.sig : it.effect;
    if (k === 'comebackBoost' && !(this.wins(p) < this.wins(q))) return false;
    if (k === 'cancelItem' && !b.played[q].some(x => !x.cancelled)) return false;
    if (k === 'pocket' && !b.played[q].some(x => !x.cancelled)) return false;
    if (k === 'star-punch' && this.players[p].lastResult['little-mac'] !== 'won') return false;
    if (k === 'wario-waft' && this.turn < 6) return false;
    if (k === 'power-geyser' && !(this.wins(p) < this.wins(q))) return false;
    if (k === 'one-winged-angel' && !this.isLastFighter(p, b.fighters[p])) return false;
    if (k === 'command-menu' && !b.heroOptions[p]) return false;
    if (k === 'weapon-get') {
      const src = this.players[q].lastBattleItem;
      if (!src || !this.canCopy(p, src)) return false;
    }
    return true;
  }

  // Weapon Get can copy a regular battle item, as long as it would be playable right now.
  canCopy(p, src) {
    const it = IT[src];
    if (!it || it.signature || it.timing !== 'battle') return false;
    const q = this.other(p);
    if (it.effect === 'cancelItem' && !this.battle.played[q].some(x => !x.cancelled)) return false;
    if (it.effect === 'comebackBoost' && !(this.wins(p) < this.wins(q))) return false;
    return true;
  }

  isLastFighter(p, fighterId) {
    const f = this.players[p].fighters;
    const others = [...f.unused, ...f.resting, ...this.onField(p).map(x => x.occupant.fighterId)].filter(id => id !== fighterId);
    return others.length === 0;
  }

  canAct(p) {
    return this.players[p].items.unused.some(id => this.canPlayItem(p, id));
  }

  autoPass() {
    const b = this.battle;
    while (this.phase === 'battle' && !this.canAct(b.toAct)) {
      b.passes++;
      if (b.passes >= 2) return this.resolveBattle();
      b.toAct = this.other(b.toAct);
    }
  }

  // Checks the choices an item needs (a class, an Art, a command) before anything is used up.
  checkChoice(p, it, { chosenClass, choice }) {
    const k = it.effect === 'sig' ? it.sig : it.effect;
    if (k === 'changeClass' && !CLASSES.includes(chosenClass)) fail('Choose a class for Poké Ball.');
    if (k === 'switch' && !CHOICES.switch.includes(chosenClass)) fail('Choose Rushdown, Grappler or Heavy.');
    if (k === 'monado-arts' && !CHOICES['monado-arts'].includes(choice)) fail('Choose Buster, Shield or Speed.');
    if (k === 'aegis-core' && !CHOICES['aegis-core'].includes(choice)) fail('Choose Pyra or Mythra.');
    if (k === 'command-menu' && !(this.battle.heroOptions[p] || []).includes(choice)) fail('Choose one of the commands on offer.');
  }

  playBattleItem(p, { itemId, chosenClass, choice }) {
    const b = this.battle;
    if (this.phase !== 'battle') fail('No battle is happening.');
    if (b.toAct !== p) fail("It's your opponent's turn to play an item or pass.");
    if (!this.players[p].items.unused.includes(itemId)) fail("That item isn't in your unused pile.");
    if (!this.canPlayItem(p, itemId)) fail(`You can't play ${IT[itemId].name} now.`);
    const copy = IT[itemId].sig === 'weapon-get' ? this.players[this.other(p)].lastBattleItem : null;
    this.checkChoice(p, copy ? IT[copy] : IT[itemId], { chosenClass, choice });
    this.applyBattleItem(p, itemId, { chosenClass, choice });
    b.passes = 0;
    b.toAct = this.other(p);
    this.autoPass();
  }

  // Plays an item into the battle. With sim set (the CPU looking ahead), dice use their average.
  applyBattleItem(p, itemId, { chosenClass, choice } = {}, sim = false) {
    const b = this.battle;
    const q = this.other(p);
    const it = this.takeItem(p, itemId, 'battle');
    const rec = { itemId, cancelled: false };
    if (it.sig === 'weapon-get') rec.copyOf = this.players[q].lastBattleItem;
    const used = this.itemOf(rec);
    const k = this.effOf(rec);
    if (k === 'changeClass' || k === 'switch') rec.class = chosenClass;
    if (k === 'monado-arts' || k === 'aegis-core' || k === 'command-menu') rec.choice = choice;
    if (k === 'golden-turnip') rec.value = sim ? 58 : this.rng() < 1 / 6 ? 150 : 40;
    if (k === 'judge') rec.value = 20 * (sim ? 5 : 1 + Math.floor(this.rng() * 9));
    const cancelled = [];
    const cancelLast = () => {
      const target = [...b.played[q]].reverse().find(x => !x.cancelled);
      if (target) { target.cancelled = true; cancelled.push(target.itemId); }
      return target;
    };
    let pocketed = null;
    if (k === 'cancelItem' || k === 'poltergust') cancelLast();
    if (k === 'pocket') {
      const t = cancelLast();
      if (t) {
        const opp = this.players[q].items;
        const i = opp.used.lastIndexOf(t.itemId);
        if (i >= 0) opp.used.splice(i, 1);
        this.players[p].items.unused.push(t.itemId);
        pocketed = t.itemId;
      }
    }
    if (k === 'witch-time') { b.played[q].forEach(x => { if (!x.cancelled) { x.cancelled = true; cancelled.push(x.itemId); } }); b.blocked[q] = it.name; }
    if (k === 'sing') b.blocked[q] = it.name;
    if (k === 'triforce-of-wisdom') this.players[p].seesItems = true;
    b.played[p].push(rec);
    if (!it.signature) this.players[p].lastBattleItem = itemId;
    if (sim) return rec;
    const extra = rec.copyOf ? ` (copying ${IT[rec.copyOf].name})` : rec.class ? ` (counts as ${rec.class})` : k === 'command-menu' ? `: ${COMMANDS[choice].name}` : rec.choice ? `: ${rec.choice[0].toUpperCase()}${rec.choice.slice(1)}` : rec.value !== undefined ? ` (+${rec.value})` : '';
    this.say(`${this.name(p)} played ${it.name}${extra}.${cancelled.length ? ` It cancels ${cancelled.map(id => IT[id].name).join(' and ')}.` : ''}${pocketed ? ` ${IT[pocketed].name} goes into their pocket.` : ''}${b.blocked[q] && (k === 'sing' || k === 'witch-time') ? ` ${this.name(q)} can't play items this battle.` : ''}`);
    this.events.push({ type: 'itemPlayed', player: p, itemId, chosenClass: rec.class || null, choice: rec.choice || null, value: rec.value ?? null, copyOf: rec.copyOf || null,
      cancelledItemId: cancelled[0] || null, cancelledItemIds: cancelled, pocketed, blocked: (k === 'sing' || k === 'witch-time') ? q : null, used: used.id });
    return rec;
  }

  // The CPU's look-ahead: the score if p played this item now. Nothing about the game changes.
  previewItem(p, itemId, opts = {}) {
    const snapB = JSON.stringify(this.battle), snapP = JSON.stringify(this.players);
    const events = this.events, logLen = this.log.length;
    this.events = [];
    try {
      this.applyBattleItem(p, itemId, opts, true);
      return this.scoreBattle();
    } finally {
      this.battle = JSON.parse(snapB);
      this.players = JSON.parse(snapP);
      this.events = events;
      this.log.length = logLen;
    }
  }

  passBattle(p) {
    const b = this.battle;
    if (this.phase !== 'battle') fail('No battle is happening.');
    if (b.toAct !== p) fail("It's not your turn to pass.");
    b.passes++;
    if (b.passes >= 2) return this.resolveBattle();
    b.toAct = this.other(p);
    this.autoPass();
  }

  // How much class advantage side p gets in this battle (0 if none, or if cancelled).
  advantageOf(p) {
    const E = this.stageEffect();
    const q = this.other(p);
    const myClass = this.classOf(p), oppClass = this.classOf(q);
    const adv = E === 'noClassAdvantage' ? 0 : E === 'doubleClassAdvantage' ? 2 * this.s.classAdvantage : this.s.classAdvantage;
    const beats = E === 'reverseAdvantage' ? this.s.classWheel[oppClass] === myClass : this.s.classWheel[myClass] === oppClass;
    if (!beats || !adv) return { amount: 0, beats, cancelled: false };
    const by = [['cancelAdvantage', 'Franklin Badge'], ['deku-nut', 'Deku Nut'], ['paralyzer', 'Paralyzer'], ['cmd:zap', 'Zap']].find(([key]) => key.startsWith('cmd:') ? this.has(q, 'command-menu', key.slice(4)) : this.has(q, key));
    return { amount: by ? 0 : adv, beats, cancelled: !!by, by: by ? by[1] : null };
  }

  // Works out each side's total with a line-by-line breakdown.
  scoreBattle() {
    const b = this.battle;
    const stage = ST[b.stageId];
    const E = this.stageEffect();
    const sides = [b.attacker, b.defender];
    const out = {};
    // Ramblin' Evil Mushroom swaps printed Power; two of them cancel out
    const swaps = [0, 1].reduce((n, p) => n + this.active(p, 'swapPower').length, 0) % 2 === 1;
    // Bob-omb: no stage bonus for either fighter
    const noStage = [0, 1].some(p => this.active(p, 'noStageBonus').length);
    const base = p => this.printedPower(p, b.fighters[p]);
    const pow = {};
    for (const p of sides) pow[p] = swaps ? base(this.other(p)) : base(p);
    const lines = { 0: [], 1: [] };
    const penalties = { 0: [], 1: [] }; // Power-lowering effects aimed at each side: { label, v }
    for (const p of sides) {
      const q = this.other(p);
      const me = F[b.fighters[p]], opp = F[b.fighters[q]];
      const L = lines[p];
      const myClass = this.classOf(p), oppClass = this.classOf(q);
      // printed Power (Cappy lets Mario use a higher one)
      const mod = this.players[p].powerMods[me.id] || 0;
      if (E === 'noPrintedPower') L.push([`${me.name} printed Power (doesn't count here)`, 0]);
      else if (this.has(p, 'cappy') && pow[q] > pow[p]) L.push([`${me.name} printed Power (Cappy: ${opp.name}'s)`, pow[q]]);
      else L.push([swaps ? `${me.name} printed Power (swapped: ${opp.name}'s)` : `${me.name} printed Power${mod ? ` (incl. +${mod} Deep Breathing)` : ''}`, pow[p]]);
      // class advantage (Midgar runs the wheel backwards)
      const mine = this.advantageOf(p), theirs = this.advantageOf(q);
      if (mine.beats && (mine.amount || mine.cancelled)) {
        if (mine.cancelled) L.push([`Class advantage (cancelled by ${mine.by})`, 0]);
        else L.push([E === 'reverseAdvantage' ? `Reversed class advantage (${myClass} over ${oppClass})` : `Class advantage (${myClass} beats ${oppClass})`, mine.amount]);
      }
      if (p === b.attacker && b.perfect) L.push(this.has(q, 'deku-nut') ? ['Perfect launch (cancelled by Deku Nut)', 0] : ['Perfect launch', this.s.perfectBonus]);
      if (p === b.attacker && b.autoLanded) L.push(['Auto-landed after missing', -this.s.autoLandPenalty]);
      // stage bonus
      const bonusClass = E === 'swapBonus' ? oppClass : myClass;
      const mult = (E === 'doubleStageBonus' ? 2 : 1) * (this.active(p, 'doubleOwnStageBonus').length ? 2 : 1);
      let sb = stage.bonus[bonusClass] * mult, sbl = `${stage.name} bonus (${bonusClass}${mult > 1 ? `, x${mult}` : ''})`;
      if (this.has(p, 'magic-paintbrush')) { const best = Math.max(...Object.values(stage.bonus)); sb = best * mult; sbl = `${stage.name} bonus (Magic Paintbrush: best on the card${mult > 1 ? `, x${mult}` : ''})`; }
      if (noStage) { sb = 0; sbl = `${stage.name} bonus (cancelled by Bob-omb)`; }
      else if (this.has(q, 'master-sword')) { sb = 0; sbl = `${stage.name} bonus (cancelled by Master Sword)`; }
      else {
        if (this.has(q, 'ragnell')) { sb = Math.trunc(sb / 2); sbl += ' (halved by Ragnell)'; }
        if (sb < 0 && this.has(p, 'varia-suit')) { sb = 0; sbl += ' (Varia Suit)'; }
      }
      L.push([sbl, sb]);
      // stage text
      if (E === 'lowerPowerBonus' && pow[p] < pow[q]) L.push([`${stage.name}: lower printed Power`, 100]);
      if (E === 'lowPowerBonus' && pow[p] <= 450) L.push([`${stage.name}: printed Power 450 or less`, 100]);
      if (E === 'comebackBonus' && this.wins(p) < this.wins(q)) L.push([`${stage.name}: fewer stages won`, 100]);
      if (E === 'highPowerPenalty' && pow[p] >= 500) L.push([`${stage.name}: printed Power 500 or more`, -100]);
      if (E === 'attackerBonus' && p === b.attacker) L.push([`${stage.name}: launched here`, 100]);
      if (E === 'defenderBonus' && p === b.defender) L.push([`${stage.name}: was here first`, 100]);
      if (E === 'allyBonus') {
        const allies = this.onField(p).filter(f => f.uid !== b.uid).length;
        if (allies) L.push([`${stage.name}: ${allies} ally${allies > 1 ? ' fighters' : ''} on the field`, 100 * allies]);
      }
      // items
      const pellet = this.has(q, 'power-pellet');
      const ctx = { p, q, me, opp, myClass, oppClass, myPow: pow[p], oppPow: pow[q], mine, theirs, att: p === b.attacker, def: p === b.defender };
      for (const rec of b.played[p]) {
        const it = this.itemOf(rec);
        const label = rec.copyOf ? `Weapon Get (${it.name})` : IT[rec.itemId].sig === 'command-menu' ? `Command Menu: ${COMMANDS[rec.choice].name}` : IT[rec.itemId].name;
        if (rec.cancelled) { L.push([`${IT[rec.itemId].name} (cancelled)`, 0]); continue; }
        const { self, pen } = this.itemPower(rec, it, ctx);
        if (self !== null) L.push(pellet && self > 0 ? [`${label} (Power Pellet: no effect)`, 0] : [label, self]);
        if (pen) penalties[q].push({ label, v: pen });
      }
    }
    // Power-lowering items land now: blocked by Megavitamins / Belly Armor, turned back by Reflector / Bounce
    for (const p of sides) {
      const q = this.other(p);
      const immune = this.has(p, 'megavitamins') ? 'Megavitamins' : this.has(p, 'belly-armor') ? 'Belly Armor' : null;
      const reflect = this.has(p, 'reflector') ? 'Reflector' : this.has(p, 'command-menu', 'bounce') ? 'Bounce' : null;
      for (const { label, v } of penalties[p]) {
        if (immune) lines[p].push([`${label} (blocked by ${immune})`, 0]);
        else if (reflect) lines[q].push([`${label} (turned back by ${reflect})`, -v]);
        else lines[p].push([`${label} (from opponent)`, -v]);
      }
    }
    for (const p of sides) out[p] = { lines: lines[p], total: lines[p].reduce((sum, [, v]) => sum + v, 0) };
    return out;
  }

  // What one played item is worth: self = Power for its owner (null = no line), pen = Power taken from the opponent.
  itemPower(rec, it, c) {
    const b = this.battle;
    const k = this.effOf(rec);
    const pl = this.players[c.p], ql = this.players[c.q];
    const self = v => ({ self: v, pen: 0 });
    const hit = (v, s = null) => ({ self: s, pen: v });
    const usedBefore = pl.items.used.filter(id => id !== rec.itemId).length;
    switch (k) {
      case 'classBoost': return self(c.myClass === it.class ? 150 : 50);
      case 'flat': return self(it.amount);
      case 'lowPowerBoost': return self(c.myPow <= 450 ? 100 : 50);
      case 'attackerBoost': return self(c.att ? 100 : 0);
      case 'defenderBoost': return self(c.def ? 100 : 0);
      case 'comebackBoost': return self(150);
      case 'advantageBoost': return self(c.mine.amount > 0 ? 150 : 0);
      case 'underdogBoost': return self(c.theirs.amount > 0 ? 150 : 0);
      case 'weakenOpponent': return hit(100);
      // signature items
      case 'golden-banana': return self(100 + (c.def ? 50 : 0));
      case 'master-sword': return self(100);
      case 'varia-suit': return self(30);
      case 'phazon': return hit(80, 50);
      case 'copy-ability': return self(50);
      case 'light-ball': return self(c.myPow < c.oppPow ? 150 : 100);
      case 'poltergust': return self(50);
      case 'paulas-prayer': return hit(Math.min(160, 40 * ql.items.used.length));
      case 'blue-falcon': return self(c.att ? 120 : 0);
      case 'sing': return hit(100);
      case 'golden-turnip': case 'judge': return self(rec.value);
      case 'flower-power': return self(70);
      case 'koopa-troop': return self(Math.min(120, 40 * (3 - this.defeatedCount(c.p))));
      case 'climbing-partner': return self(60);
      case 'triforce-of-wisdom': return self(60);
      case 'megavitamins': return self(50);
      case 'volt-tackle': return self(200);
      case 'falchion': return self(c.oppClass === 'Heavy' ? 150 : 50);
      case 'parallel-falchion': return self(this.team(c.p).some(id => id === 'marth' || id === 'chrom') ? 100 : 50);
      case 'fierce-deitys-mask': return self(170);
      case 'triforce-of-power': return self(this.has(c.q, 'master-sword') ? 0 : 150);
      case 'mega-stone': case 'three-sacred-treasures': return self(150);
      case 'sword-of-seals': return self(c.att ? (b.perfect ? 150 : 100) : 0);
      case 'shepherds': return self(40 * Math.min(3, this.onField(c.p).filter(f => f.uid !== b.uid).length));
      case 'galaxia': return self(c.oppClass === 'Swordie' ? 120 : 60);
      case 'dark-pit-staff': case 'dragon-laser': return hit(c.def ? 100 : 0);
      case 'paralyzer': return hit(60);
      case 'wario-waft': return self(200);
      case 'ragnell': return self(100);
      case 'switch': return self(30);
      case 'pk-love': return self(this.team(c.p).includes('ness') ? 150 : 100);
      case 'chaos-emeralds': return self(Math.min(180, 60 * this.wins(c.p)));
      case 'masked-dedede': return self(100 + (c.def ? 100 : 0));
      case 'pikmin-onion': return self(100 + (c.def ? 50 : 0));
      case 'aura': return self(60 + (c.theirs.beats ? 120 : 0));
      case 'wolfen': return self(c.opp.id === 'fox' || c.opp.id === 'falco' ? 150 : 60);
      case 'deep-breathing': return self(40);
      case 'star-punch': return self(150);
      case 'battle-bond': return self(60 + ((pl.stats.fighters.greninja || {}).wins > 0 ? 60 : 0));
      case 'power-pellet': return self(80);
      case 'thoron': return self(150);
      case 'monado-arts': return self(rec.choice === 'buster' ? 120 : rec.choice === 'speed' ? 60 : 0);
      case 'zapper': return hit(c.att ? 80 : 120);
      case 'satsui-no-hado': return self(60 + (c.att && b.perfect ? 80 : 0));
      case 'heat-rush': return self(Math.min(160, 40 * (((pl.stats.fighters.ken || {}).battles || 0) + 1)));
      case 'limit-break': return self(Math.min(180, 60 * this.defeatedCount(c.p)));
      case 'dragonstone': return self(50);
      case 'turf-war': return self(50 * Math.min(3, this.onField(c.p).length + (c.att ? 1 : 0)));
      case 'meta-ridley': return self(50);
      case 'vampire-killer': return self(100);
      case 'holy-water': return hit(60);
      case 'belly-armor': return self(80);
      case 'revenge': return self(b.played[c.q].length ? 120 : 0);
      case 'petey-piranha': return self(c.myPow < c.oppPow ? 120 : 0);
      case 'calling-card': return self(30);
      case 'jinjo-collection': return self(Math.min(160, 20 * (pl.items.used.length + ql.items.used.length)));
      case 'power-geyser': return self(150);
      case 'crafting-table': return self(40 * usedBefore);
      case 'one-winged-angel': return self(200);
      case 'aegis-core': return self(rec.choice === 'pyra' ? 150 : 80);
      case 'devil-gene': return self(50);
      case 'kingdom-key': return self(100);
      case 'command-menu': {
        const o = rec.choice;
        if (o === 'oomph') return self(100);
        if (o === 'kaboom') return hit(100);
        if (o === 'kaclang') return self(30);
        if (o === 'acceleratle') return self(60);
        if (o === 'magic-burst') return self(180);
        if (o === 'psyche-up') return self(c.att ? 120 : 80);
        if (o === 'zap') return hit(60);
        return { self: null, pen: 0 };
      }
      case 'cappy': return { self: null, pen: 0 };
      default: return { self: null, pen: 0 }; // effects that aren't Power (Poké Ball, Timer, Fairy Bottle, …)
    }
  }

  // Does this side win ties this battle (Monado Speed, Mythra, Acceleratle)?
  winsTies(p) { return this.has(p, 'monado-arts', 'speed') || this.has(p, 'aegis-core', 'mythra') || this.has(p, 'command-menu', 'acceleratle'); }

  // Where a battling fighter goes afterwards: 'unused' (back to hand), 'resting' or 'defeated', with a note.
  fateOf(p, fighterId, won) {
    const E = this.stageEffect();
    if (!won) {
      if (E === 'noDefeat') return ['unused', ''];
      if (this.active(p, 'surviveDefeat').length) return [this.restsAfter(p) ? 'resting' : 'unused', ' (Fairy Bottle)'];
      if (this.has(p, 'monado-arts', 'shield')) return ['unused', ' (Monado Shield)'];
      if (this.has(p, 'command-menu', 'kaclang')) return ['unused', ' (Kaclang)'];
      if (this.has(p, 'climbing-partner')) return ['resting', ' (Climbing Partner: they rest instead)'];
      if (this.players[p].revive[fighterId]) { delete this.players[p].revive[fighterId]; return ['unused', ' (Meta Ridley: he comes back)']; }
      return ['defeated', ''];
    }
    if (this.has(p, 'volt-tackle')) return ['defeated', ' (Volt Tackle takes Pichu out too)'];
    if (this.restsAfter(p)) return ['resting', ' and rests'];
    return ['unused', ''];
  }
  restsAfter(p) { return this.has(p, 'fierce-deitys-mask') || this.has(p, 'thoron') || this.has(p, 'aegis-core', 'pyra') || this.has(p, 'command-menu', 'magic-burst'); }

  sendFighter(p, fighterId, where) { this.players[p].fighters[where].push(fighterId); }

  resolveBattle() {
    const b = this.battle;
    const stage = ST[b.stageId];
    const E = this.stageEffect();
    const score = this.scoreBattle();
    const [ta, td] = [score[b.attacker].total, score[b.defender].total];
    for (const p of [b.attacker, b.defender]) {
      const st = this.players[p].stats;
      st.battles++;
      this.fstat(p, b.fighters[p]).battles++;
      st.bestTotal = Math.max(st.bestTotal, score[p].total);
      st.bonusTotal += score[p].total - (E === 'noPrintedPower' ? 0 : F[b.fighters[p]].power);
      if (this.has(p, 'meta-ridley')) this.players[p].revive.ridley = true;
    }
    const notes = [];
    if (E !== ST[b.stageId].effect && ST[b.stageId].text) notes.push(`Kingdom Key: ${stage.name}'s text is ignored.`);
    // Dracula's Castle: a double KO, unless one side's Vampire Killer wins it outright
    const vk = [0, 1].filter(p => this.has(p, 'vampire-killer'));
    let winner;
    if (E === 'doubleKO') {
      if (vk.length !== 1) return this.resolveDoubleKO(score);
      winner = vk[0];
      notes.push(`Vampire Killer: ${F[b.fighters[winner]].name} defeats the curse of ${stage.name} and wins.`);
    } else if (ta === td) {
      const ties = [0, 1].filter(p => this.winsTies(p));
      winner = ties.length === 1 ? ties[0] : b.defender; // otherwise the fighter that was there first
      if (ties.length === 1) notes.push(`${F[b.fighters[winner]].name} wins the tie.`);
    } else if (E === 'lowerWins') winner = ta < td ? b.attacker : b.defender;
    else winner = ta > td ? b.attacker : b.defender;
    const loser = this.other(winner);
    const slot = this.slot(b.uid);
    const wf = b.fighters[winner];
    const lf = b.fighters[loser];
    this.players[winner].lastResult[wf] = 'won';
    this.players[loser].lastResult[lf] = 'lost';
    // Divine Pulse: Byleth turns back time instead of losing
    if (this.has(loser, 'divine-pulse')) return this.rewindBattle(score, winner, loser);
    for (const p of [0, 1]) if (this.has(p, 'deep-breathing')) {
      const id = b.fighters[p];
      this.players[p].powerMods[id] = (this.players[p].powerMods[id] || 0) + 40;
      notes.push(`Deep Breathing: ${F[id].name}'s printed Power goes up 40 for the rest of the game.`);
    }
    this.players[winner].stats.battlesWon++;
    this.fstat(winner, wf).wins++;
    const [lwhere, lnote] = this.fateOf(loser, lf, false);
    const [wwhere, wnote] = this.fateOf(winner, wf, true);
    const saved = lwhere !== 'defeated';
    if (!saved) { this.players[winner].stats.kos++; this.fstat(winner, wf).kos++; }
    this.sendFighter(winner, wf, wwhere);
    this.sendFighter(loser, lf, lwhere);
    if (wnote) notes.push(`${F[wf].name}${wwhere === 'defeated' ? ' is defeated' : ''}${wnote}.`);
    this.players[winner].stages.won.push(slot.stageId);
    this.field = this.field.filter(f => f.uid !== b.uid);
    for (const pl of this.players) delete pl.peeks[b.uid];
    this.say(`${F[wf].name} ${score[winner].total} vs ${F[lf].name} ${score[loser].total}. ${this.name(winner)} wins ${stage.name}!` +
      (saved ? ` ${F[lf].name} isn't defeated${lnote || (E === 'noDefeat' ? '' : '')}.` : ` ${F[lf].name} is defeated.`) +
      (notes.length ? ` ${notes.join(' ')}` : ''));
    let stolen = null;
    const steal = why => {
      const pool = this.players[loser].items.unused;
      if (!pool.length) return;
      const taken = pool[Math.floor(this.rng() * pool.length)];
      this.players[loser].items.unused = pool.filter(id => id !== taken);
      this.players[winner].items.unused.push(taken);
      stolen = taken;
      this.say(`${why}: ${this.name(winner)} takes ${IT[taken].name} from ${this.name(loser)}.`);
    };
    if (E === 'stealItem') steal(stage.name);
    if (this.has(winner, 'calling-card')) steal('Calling Card');
    this.events.push({ type: 'battleResult', winner, loser, score, stageId: stage.id, fighters: b.fighters, attacker: b.attacker, defeated: !saved, stolen, notes, winnerFate: wwhere, loserFate: lwhere });
    this.lastBattle = { winner, score, stageId: stage.id, fighters: b.fighters, attacker: b.attacker };
    this.battle = null;
    this.phase = 'turn';
    if (this.checkWin() || this.checkOutOfFighters()) return;
    // refill the field to 2 stages
    if (this.field.length < 2) {
      const by = [loser, winner].find(p => this.players[p].stages.unused.length > 0);
      if (by !== undefined) {
        this.phase = 'refill';
        this.refillBy = by;
        this.say(`${this.name(by)} places a new stage.`);
        return;
      }
    }
    this.endTurn();
  }

  // Divine Pulse: no one wins, Byleth goes back to the hand, and the other fighter holds the stage.
  rewindBattle(score, winner, loser) {
    const b = this.battle;
    const slot = this.slot(b.uid);
    const wf = b.fighters[winner], lf = b.fighters[loser];
    this.players[loser].fighters.unused.push(lf);
    slot.occupant = winner === b.defender ? slot.occupant : { player: winner, fighterId: wf, order: ++this.order };
    this.say(`Divine Pulse! ${F[lf].name} turns back time: nobody wins ${ST[b.stageId].name}. ${F[lf].name} goes back to ${this.name(loser)}'s hand and ${F[wf].name} holds the stage.`);
    this.events.push({ type: 'battleResult', winner: null, loser: null, rewind: true, rewinder: loser, score, stageId: b.stageId, fighters: b.fighters, attacker: b.attacker, defeated: false, notes: [] });
    this.lastBattle = { winner: null, rewind: true, score, stageId: b.stageId, fighters: b.fighters, attacker: b.attacker };
    this.battle = null;
    this.phase = 'turn';
    this.endTurn();
  }

  // Dracula's Castle: both fighters are defeated and nobody takes the stage.
  resolveDoubleKO(score) {
    const b = this.battle;
    const stage = ST[b.stageId];
    const fates = [0, 1].map(p => this.fateOf(p, b.fighters[p], false));
    const saved = fates.map(([where]) => where !== 'defeated');
    for (const p of [0, 1]) { this.sendFighter(p, b.fighters[p], fates[p][0]); this.players[p].lastResult[b.fighters[p]] = 'lost'; }
    for (const p of [0, 1]) if (!saved[p]) { this.players[1 - p].stats.kos++; this.fstat(1 - p, b.fighters[1 - p]).kos++; }
    this.field = this.field.filter(f => f.uid !== b.uid);
    for (const pl of this.players) delete pl.peeks[b.uid];
    const fate = p => saved[p] ? `${F[b.fighters[p]].name} survives${fates[p][1]}` : `${F[b.fighters[p]].name} is defeated`;
    this.say(`Double KO on ${stage.name}! ${saved[0] || saved[1] ? `${fate(b.attacker)}, and ${fate(b.defender)}.` : `${F[b.fighters[0]].name} and ${F[b.fighters[1]].name} are both defeated.`} Nobody wins the stage.`);
    const result = { winner: null, loser: null, doubleKO: true, score, stageId: stage.id, fighters: b.fighters, attacker: b.attacker, defeated: true, saved, savedBy: fates.map(f => f[1].replace(/^ \(|\)$/g, '')), stolen: null };
    this.events.push({ type: 'battleResult', ...result });
    this.lastBattle = result;
    this.battle = null;
    this.phase = 'turn';
    if (this.checkWin() || this.checkOutOfFighters()) return;
    if (this.field.length < 2) {
      const by = [b.defender, b.attacker].find(p => this.players[p].stages.unused.length > 0);
      if (by !== undefined) {
        this.phase = 'refill';
        this.refillBy = by;
        this.say(`${this.name(by)} places a new stage.`);
        return;
      }
    }
    this.endTurn();
  }

  // ---------- what each player is allowed to see ----------
  viewFor(viewer) {
    const hideStage = slot => !(slot.faceUp || slot.placedBy === viewer || this.players[viewer]?.peeks[slot.uid]);
    return {
      you: viewer,
      phase: this.phase,
      current: this.current,
      turn: this.turn,
      luckMode: this.luckMode,
      stageArt: this.stageArt,
      extraTurn: this.extraTurn,
      settings: { maxSignatures: this.s.maxSignatures, itemBudget: this.s.itemBudget, powerBudget: this.s.powerBudget, winsNeeded: this.s.winsNeeded, classWheel: this.s.classWheel, maxMissStreak: this.s.maxMissStreak },
      winner: this.winner,
      endReason: this.endReason,
      refillBy: this.refillBy,
      field: this.field.map(f => ({
        uid: f.uid,
        placedBy: f.placedBy,
        faceUp: f.faceUp,
        stageId: hideStage(f) ? null : f.stageId,
        peeked: !f.faceUp && !!this.players[viewer]?.peeks[f.uid],
        occupant: f.occupant ? { player: f.occupant.player, fighterId: f.occupant.fighterId } : null,
      })),
      players: this.players.map((pl, i) => {
        const mine = i === viewer;
        return {
          name: pl.name,
          lockedIn: !!pl.loadout,
          setupPlaced: pl.setupPlaced,
          fighters: { unused: mine ? pl.fighters.unused : null, unusedCount: pl.fighters.unused.length, resting: pl.fighters.resting, defeated: pl.fighters.defeated },
          missStreak: pl.missStreak,
          stages: { unused: mine ? pl.stages.unused : null, unusedCount: pl.stages.unused.length, won: pl.stages.won },
          items: { unused: mine || this.players[viewer]?.seesItems ? pl.items.unused : null, unusedCount: pl.items.unused.length, used: pl.items.used },
          powerMods: pl.powerMods,
          revive: pl.revive,
          seesItems: pl.seesItems,
          lastResult: pl.lastResult,
        };
      }),
      launch: this.publicLaunch(),
      reaction: this.reaction,
      battle: this.battle && {
        uid: this.battle.uid,
        stageId: this.battle.stageId,
        attacker: this.battle.attacker,
        defender: this.battle.defender,
        fighters: this.battle.fighters,
        perfect: this.battle.perfect,
        autoLanded: this.battle.autoLanded,
        played: this.battle.played,
        blocked: this.battle.blocked,
        heroOptions: viewer === 0 || viewer === 1 ? { [viewer]: this.battle.heroOptions[viewer] } : {},
        classes: { 0: this.classOf(0), 1: this.classOf(1) },
        stageTextOff: this.stageEffect() !== (ST[this.battle.stageId].effect || null),
        toAct: this.battle.toAct,
        maxItems: this.battle.maxItems,
        playable: viewer === this.battle.toAct ? this.players[viewer].items.unused.filter(id => this.canPlayItem(viewer, id)) : [],
        score: this.scoreBattle(), // everything in it is public once the stage is face up
      },
      recalling: this.phase !== 'loadout' && this.players[viewer] ? this.recalling(viewer) : false,
      lastBattle: this.lastBattle || null,
      stats: this.phase === 'over' ? this.players.map(pl => ({ ...pl.stats, stagesWon: pl.stages.won.length, defeated: pl.fighters.defeated.length, roster: pl.loadout ? pl.loadout.fighters : [] })) : null,
      log: this.log.slice(-40),
    };
  }
}

module.exports = { Game, RuleError, FIGHTERS, STAGES, ITEMS, SETTINGS, COMMANDS, CHOICES };
