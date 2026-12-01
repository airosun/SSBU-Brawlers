// SSBU Brawlers rules engine.
// A pure, server-side state machine: every player action goes through act(),
// which validates it against the rules in the Core Ruleset (v0.1) and returns
// events for the server to broadcast. No networking or timers live here.

const FIGHTERS = require('../data/fighters.json');
const STAGES = require('../data/stages.json');
const ITEMS = require('../data/items.json');
const SETTINGS = require('../data/settings.json');

const byId = list => Object.fromEntries(list.map(x => [x.id, x]));
const F = byId(FIGHTERS);
const ST = byId(STAGES);
const IT = byId(ITEMS);
const CLASSES = Object.keys(SETTINGS.classWheel);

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
    this.current = this.other(this.current);
    this.beginTurn();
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
  startLaunch(p, { fighterId, uid, now = Date.now() }) {
    this.requireTurn(p);
    if (!this.launchable(p).includes(fighterId)) fail("That fighter can't be launched.");
    const slot = this.slot(uid);
    if (slot.occupant && slot.occupant.player === p && slot.occupant.fighterId === fighterId) fail("That fighter is already standing on that stage.");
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
    this.launch = { player: p, fighterId, uid, occupied, doubleStand, recalledFrom };
    this.say(`${this.name(p)} launches ${F[fighterId].name} at ${doubleStand ? `their own ${F[slot.occupant.fighterId].name}'s stage (Double Stand)` : occupied ? `${F[slot.occupant.fighterId].name}'s stage` : 'an empty stage'}.`);
    // miss limit: after too many misses in a row, this launch lands automatically
    if (this.players[p].missStreak >= this.s.maxMissStreak) {
      return this.resolveLanding(true, false, null, `Guaranteed landing after ${this.s.maxMissStreak} misses in a row.`);
    }
    if (this.luckMode) {
      const hit = this.rng() < (doubleStand ? L.luckDoubleStand : occupied ? L.luckOccupied : L.luckEmpty);
      return this.resolveLanding(hit, false);
    }
    const w = doubleStand ? L.doubleStandZone : occupied ? L.occupiedZone : L.emptyZone;
    Object.assign(this.launch, {
      zoneWidth: w,
      zoneCenter: w / 2 + this.rng() * (1 - w),
      perfectWidth: Math.min(L.perfectBand, w),
      start: this.rng(),
      dir: this.rng() < 0.5 ? 1 : -1,
      sweepSeconds: L.sweepSeconds,
      timeLimitSeconds: L.timeLimitSeconds,
      startedAt: now,
    });
    this.phase = 'launch';
    this.events.push({ type: 'launchStarted', launch: this.publicLaunch() });
  }

  publicLaunch() {
    if (!this.launch) return null;
    const { player, fighterId, uid, occupied, doubleStand, zoneWidth, zoneCenter, perfectWidth, start, dir, sweepSeconds, timeLimitSeconds, startedAt } = this.launch;
    return { player, fighterId, uid, occupied, doubleStand, zoneWidth, zoneCenter, perfectWidth, start, dir, sweepSeconds, timeLimitSeconds, startedAt };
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

  resolveLanding(hit, perfect, note, guaranteed) {
    const { player: p, fighterId, uid } = this.launch;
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
    if (slot.occupant && slot.occupant.player === p) return this.resolveDoubleStand(p, fighterId, slot, perfect, !!guaranteed);
    if (!slot.occupant) {
      slot.occupant = { player: p, fighterId, order: ++this.order };
      this.say(`${perfect ? 'Perfect launch! ' : ''}${F[fighterId].name} lands on an empty stage.`);
      const q = this.other(p);
      const pitfall = this.players[q].items.unused.find(id => IT[id].effect === 'pitfall');
      if (pitfall) {
        this.phase = 'reaction';
        this.reaction = { player: q, uid };
        this.events.push({ type: 'reaction', player: q, uid });
        return;
      }
      return this.endTurn();
    }
    this.say(`${perfect ? 'Perfect launch! ' : ''}${F[fighterId].name} lands on ${F[slot.occupant.fighterId].name}'s stage. Battle!`);
    this.startBattle(p, fighterId, slot, perfect, !!guaranteed);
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
    if (this.phase !== 'reaction' || this.reaction.player !== p) fail("You can't play Pitfall now.");
    if (IT[itemId]?.effect !== 'pitfall') fail('That item is not Pitfall.');
    this.takeItem(p, itemId, 'afterOpponentLands');
    this.events.push({ type: 'itemPlayed', player: p, itemId });
    const slot = this.slot(this.reaction.uid);
    const occ = slot.occupant;
    slot.occupant = null;
    this.players[occ.player].fighters.unused.push(occ.fighterId);
    this.reaction = null;
    this.phase = 'turn';
    this.say(`${this.name(p)} used Pitfall! ${F[occ.fighterId].name} goes back to ${this.name(occ.player)}'s unused pile.`);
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
      played: { 0: [], 1: [] }, // { itemId, cancelled, class }
      toAct: attacker,
      passes: 0,
      maxItems: stage.effect === 'noItems' ? 0 : stage.effect === 'twoItems' ? 2 : this.s.maxItemsPerBattle,
    };
    this.phase = 'battle';
    this.say(`The stage flips: ${stage.name}${stage.text ? ` — ${stage.text}` : ''}`);
    this.events.push({ type: 'battleStarted', stageId: slot.stageId, uid: slot.uid });
    this.autoPass();
  }

  canPlayItem(p, itemId) {
    const b = this.battle;
    const it = IT[itemId];
    if (!it || it.timing !== 'battle') return false;
    if (b.played[p].length >= b.maxItems) return false;
    if (it.effect === 'comebackBoost' && !(this.wins(p) < this.wins(this.other(p)))) return false;
    if (it.effect === 'cancelItem' && !b.played[this.other(p)].some(x => !x.cancelled)) return false;
    return true;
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

  playBattleItem(p, { itemId, chosenClass }) {
    const b = this.battle;
    if (this.phase !== 'battle') fail('No battle is happening.');
    if (b.toAct !== p) fail("It's your opponent's turn to play an item or pass.");
    if (!this.players[p].items.unused.includes(itemId)) fail("That item isn't in your unused pile.");
    if (!this.canPlayItem(p, itemId)) fail(`You can't play ${IT[itemId].name} now.`);
    // check the chosen class before the item is used up
    if (IT[itemId].effect === 'changeClass' && !CLASSES.includes(chosenClass)) fail('Choose a class for Poké Ball.');
    const it = this.takeItem(p, itemId, 'battle');
    const rec = { itemId, cancelled: false };
    if (it.effect === 'changeClass') rec.class = chosenClass;
    let cancelledItemId = null;
    if (it.effect === 'cancelItem') {
      const target = [...b.played[this.other(p)]].reverse().find(x => !x.cancelled);
      target.cancelled = true;
      cancelledItemId = target.itemId;
      this.say(`${this.name(p)} played Timer and cancelled ${IT[target.itemId].name}.`);
    } else {
      this.say(`${this.name(p)} played ${it.name}${rec.class ? ` (counts as ${rec.class})` : ''}.`);
    }
    this.events.push({ type: 'itemPlayed', player: p, itemId, chosenClass: rec.class || null, cancelledItemId });
    b.played[p].push(rec);
    b.passes = 0;
    b.toAct = this.other(p);
    this.autoPass();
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

  active(p, effect) {
    return this.battle.played[p].filter(x => !x.cancelled && IT[x.itemId].effect === effect);
  }

  classOf(p) {
    const pokeball = this.active(p, 'changeClass').pop();
    return pokeball ? pokeball.class : F[this.battle.fighters[p]].class;
  }

  // Works out each side's total with a line-by-line breakdown.
  // How much class advantage side p gets in this battle (0 if none, or if cancelled).
  advantageOf(p) {
    const b = this.battle;
    const stage = ST[b.stageId];
    const q = this.other(p);
    const myClass = this.classOf(p), oppClass = this.classOf(q);
    const adv = stage.effect === 'noClassAdvantage' ? 0 : stage.effect === 'doubleClassAdvantage' ? 2 * this.s.classAdvantage : this.s.classAdvantage;
    const beats = stage.effect === 'reverseAdvantage' ? this.s.classWheel[oppClass] === myClass : this.s.classWheel[myClass] === oppClass;
    if (!beats || !adv) return { amount: 0, beats, cancelled: false };
    const cancelled = this.active(q, 'cancelAdvantage').length > 0;
    return { amount: cancelled ? 0 : adv, beats, cancelled };
  }

  // Works out each side's total with a line-by-line breakdown.
  scoreBattle() {
    const b = this.battle;
    const stage = ST[b.stageId];
    const out = {};
    // Ramblin' Evil Mushroom swaps printed Power; two of them cancel out
    const swaps = [0, 1].reduce((n, p) => n + this.active(p, 'swapPower').length, 0) % 2 === 1;
    // Bob-omb: no stage bonus for either fighter
    const noStage = [0, 1].some(p => this.active(p, 'noStageBonus').length);
    for (const p of [b.attacker, b.defender]) {
      const q = this.other(p);
      const me = F[b.fighters[p]];
      const opp = F[b.fighters[q]];
      const myClass = this.classOf(p);
      const oppClass = this.classOf(q);
      const myPow = swaps ? opp.power : me.power;
      const oppPow = swaps ? me.power : opp.power;
      const lines = stage.effect === 'noPrintedPower'
        ? [[`${me.name} printed Power (doesn't count here)`, 0]]
        : [[swaps ? `${me.name} printed Power (swapped: ${opp.name}'s)` : `${me.name} printed Power`, myPow]];
      // class advantage (Midgar runs the wheel backwards)
      const mine = this.advantageOf(p), theirs = this.advantageOf(q);
      if (mine.beats && (mine.amount || mine.cancelled)) {
        if (mine.cancelled) lines.push(['Class advantage (cancelled by Franklin Badge)', 0]);
        else lines.push([stage.effect === 'reverseAdvantage' ? `Reversed class advantage (${myClass} over ${oppClass})` : `Class advantage (${myClass} beats ${oppClass})`, mine.amount]);
      }
      if (p === b.attacker && b.perfect) lines.push(['Perfect launch', this.s.perfectBonus]);
      if (p === b.attacker && b.autoLanded) lines.push(['Auto-landed after missing', -this.s.autoLandPenalty]);
      // stage bonus
      const bonusClass = stage.effect === 'swapBonus' ? oppClass : myClass;
      const mult = (stage.effect === 'doubleStageBonus' ? 2 : 1) * (this.active(p, 'doubleOwnStageBonus').length ? 2 : 1);
      if (noStage) lines.push([`${stage.name} bonus (cancelled by Bob-omb)`, 0]);
      else lines.push([`${stage.name} bonus (${bonusClass}${mult > 1 ? `, x${mult}` : ''})`, stage.bonus[bonusClass] * mult]);
      // bronze stage effects
      if (stage.effect === 'lowerPowerBonus' && myPow < oppPow) lines.push([`${stage.name}: lower printed Power`, 100]);
      if (stage.effect === 'lowPowerBonus' && myPow <= 450) lines.push([`${stage.name}: printed Power 450 or less`, 100]);
      if (stage.effect === 'comebackBonus' && this.wins(p) < this.wins(q)) lines.push([`${stage.name}: fewer stages won`, 100]);
      if (stage.effect === 'highPowerPenalty' && myPow >= 500) lines.push([`${stage.name}: printed Power 500 or more`, -100]);
      if (stage.effect === 'attackerBonus' && p === b.attacker) lines.push([`${stage.name}: launched here`, 100]);
      if (stage.effect === 'defenderBonus' && p === b.defender) lines.push([`${stage.name}: was here first`, 100]);
      if (stage.effect === 'allyBonus') {
        const allies = this.onField(p).filter(f => f.uid !== b.uid).length;
        if (allies) lines.push([`${stage.name}: ${allies} ally${allies > 1 ? ' fighters' : ''} on the field`, 100 * allies]);
      }
      // your items
      for (const rec of b.played[p]) {
        const it = IT[rec.itemId];
        if (rec.cancelled) { lines.push([`${it.name} (cancelled)`, 0]); continue; }
        let v = null;
        if (it.effect === 'classBoost') v = myClass === it.class ? 150 : 50;
        if (it.effect === 'flat') v = it.amount;
        if (it.effect === 'lowPowerBoost') v = myPow <= 450 ? 100 : 50;
        if (it.effect === 'attackerBoost') v = p === b.attacker ? 100 : 0;
        if (it.effect === 'defenderBoost') v = p === b.defender ? 100 : 0;
        if (it.effect === 'comebackBoost') v = 150;
        if (it.effect === 'advantageBoost') v = mine.amount > 0 ? 150 : 0;
        if (it.effect === 'underdogBoost') v = theirs.amount > 0 ? 150 : 0;
        if (v !== null) lines.push([it.name, v]);
      }
      // the opponent's Lightning
      for (const rec of this.active(q, 'weakenOpponent')) lines.push([`${IT[rec.itemId].name} (from opponent)`, -100]);
      out[p] = { lines, total: lines.reduce((sum, [, v]) => sum + v, 0) };
    }
    return out;
  }

  resolveBattle() {
    const b = this.battle;
    const stage = ST[b.stageId];
    const score = this.scoreBattle();
    const [ta, td] = [score[b.attacker].total, score[b.defender].total];
    for (const p of [b.attacker, b.defender]) {
      const st = this.players[p].stats;
      st.battles++;
      this.fstat(p, b.fighters[p]).battles++;
      st.bestTotal = Math.max(st.bestTotal, score[p].total);
      st.bonusTotal += score[p].total - (stage.effect === 'noPrintedPower' ? 0 : F[b.fighters[p]].power);
    }
    if (stage.effect === 'doubleKO') return this.resolveDoubleKO(score);
    let winner;
    if (ta === td) winner = b.defender; // the fighter that was there first
    else if (stage.effect === 'lowerWins') winner = ta < td ? b.attacker : b.defender;
    else winner = ta > td ? b.attacker : b.defender;
    const loser = this.other(winner);
    const slot = this.slot(b.uid);
    const wf = b.fighters[winner];
    const lf = b.fighters[loser];
    this.players[winner].stats.battlesWon++;
    this.fstat(winner, wf).wins++;
    const survives = stage.effect === 'noDefeat' || this.active(loser, 'surviveDefeat').length > 0;
    if (!survives) { this.players[winner].stats.kos++; this.fstat(winner, wf).kos++; }
    this.players[winner].fighters.unused.push(wf);
    const saved = stage.effect === 'noDefeat' || this.active(loser, 'surviveDefeat').length > 0;
    if (saved) {
      this.players[loser].fighters.unused.push(lf);
    } else {
      this.players[loser].fighters.defeated.push(lf);
    }
    this.players[winner].stages.won.push(slot.stageId);
    this.field = this.field.filter(f => f.uid !== b.uid);
    for (const pl of this.players) delete pl.peeks[b.uid];
    this.say(`${F[wf].name} ${score[winner].total} vs ${F[lf].name} ${score[loser].total}. ${this.name(winner)} wins ${stage.name}!` +
      (saved ? ` ${F[lf].name} isn't defeated${stage.effect === 'noDefeat' ? '' : ' (Fairy Bottle)'}.` : ` ${F[lf].name} is defeated.`));
    let stolen = null;
    if (stage.effect === 'stealItem' && this.players[loser].items.unused.length) {
      const pool = this.players[loser].items.unused;
      const taken = pool[Math.floor(this.rng() * pool.length)];
      this.players[loser].items.unused = pool.filter(id => id !== taken);
      this.players[winner].items.unused.push(taken);
      stolen = taken;
      this.say(`${this.name(winner)} takes ${IT[taken].name} from ${this.name(loser)}.`);
    }
    this.events.push({ type: 'battleResult', winner, loser, score, stageId: stage.id, fighters: b.fighters, attacker: b.attacker, defeated: !saved, stolen });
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

  // Dracula's Castle: both fighters are defeated and nobody takes the stage.
  resolveDoubleKO(score) {
    const b = this.battle;
    const stage = ST[b.stageId];
    const fairy = p => this.active(p, 'surviveDefeat').length > 0;
    const saved = [fairy(0), fairy(1)];
    for (const p of [0, 1]) (saved[p] ? this.players[p].fighters.unused : this.players[p].fighters.defeated).push(b.fighters[p]);
    for (const p of [0, 1]) if (!saved[p]) { this.players[1 - p].stats.kos++; this.fstat(1 - p, b.fighters[1 - p]).kos++; }
    this.field = this.field.filter(f => f.uid !== b.uid);
    for (const pl of this.players) delete pl.peeks[b.uid];
    this.say(`Double KO on ${stage.name}! ${F[b.fighters[0]].name} and ${F[b.fighters[1]].name} are both defeated, and nobody wins the stage.`);
    const result = { winner: null, loser: null, doubleKO: true, score, stageId: stage.id, fighters: b.fighters, attacker: b.attacker, defeated: true, saved, stolen: null };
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
      settings: { itemBudget: this.s.itemBudget, powerBudget: this.s.powerBudget, winsNeeded: this.s.winsNeeded, classWheel: this.s.classWheel, maxMissStreak: this.s.maxMissStreak },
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
          items: { unused: mine ? pl.items.unused : null, unusedCount: pl.items.unused.length, used: pl.items.used },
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

module.exports = { Game, RuleError, FIGHTERS, STAGES, ITEMS, SETTINGS };
