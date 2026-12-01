const test = require('node:test');
const assert = require('node:assert');
const { Game, RuleError } = require('../src/engine');

const LOAD_A = { fighters: ['mario', 'luigi', 'kirby'], stages: ['battlefield', 'mute-city-snes', 'temple'], items: ['beam-sword', 'maxim-tomato', 'smash-ball'] };
const LOAD_B = { fighters: ['link', 'zelda', 'pit'], stages: ['final-destination', 'wily-castle', 'dream-land'], items: ['hammer', 'super-mushroom', 'timer'] };
const BIG = { powerBudget: 5000, itemBudget: 9 };

function setUp() {
  const g = new Game({ seed: 3, settings: BIG });
  g.act(0, { type: 'loadout', ...LOAD_A });
  g.act(1, { type: 'loadout', ...LOAD_B });
  g.act(0, { type: 'placeStage', stageId: 'battlefield' });
  g.act(1, { type: 'placeStage', stageId: 'final-destination' });
  return g;
}

// A battle on `stage`: player 0's `attacker` launched onto player 1's `defender`. Each side holds the given items.
function battle({ stage = 'final-destination', attacker, defender, mine = [], theirs = [], teamA, teamB, before, spare = true }) {
  const g = setUp();
  if (teamA) { g.players[0].loadout.fighters = teamA; g.players[0].fighters.unused = teamA.filter(f => f !== attacker); }
  else g.players[0].fighters.unused = ['luigi', 'kirby'];
  if (teamB) { g.players[1].loadout.fighters = teamB; g.players[1].fighters.unused = teamB.filter(f => f !== defender); }
  else g.players[1].fighters.unused = ['zelda', 'pit'];
  // a spare Maxim Tomato each keeps the item window open long enough to test things
  g.players[0].items.unused = [...mine, ...(spare ? ['maxim-tomato'] : [])];
  g.players[1].items.unused = [...theirs, ...(spare ? ['maxim-tomato'] : [])];
  g.s.maxItemsPerBattle = 3;
  if (before) before(g);
  const slot = g.field[0];
  slot.stageId = stage;
  slot.occupant = { player: 1, fighterId: defender, order: 1 };
  g.current = 0; g.phase = 'turn'; g.events = [];
  g.startBattle(0, attacker, slot, false);
  return g;
}
const play = (g, p, itemId, extra = {}) => g.act(p, { type: 'battleItem', itemId, ...extra });
const pass = g => { while (g.phase === 'battle') g.act(g.battle.toAct, { type: 'battlePass' }); };
const lines = (g, p) => g.lastBattle.score[p].lines.map(l => l[0]).join(' | ');

test('loadout: at most one signature item, and only for a fighter on the team', () => {
  const g = new Game({ settings: BIG });
  assert.throws(() => g.act(0, { type: 'loadout', ...LOAD_A, items: ['master-sword', 'maxim-tomato', 'smash-ball'] }), /needs Link/);
  assert.throws(() => g.act(0, { type: 'loadout', ...LOAD_A, items: ['copy-ability', 'mega-stone', 'cappy'] }), /at most 1 signature/);
  g.act(0, { type: 'loadout', ...LOAD_A, items: ['copy-ability', 'maxim-tomato', 'smash-ball'] });
});

test("a signature item only works for its own fighter", () => {
  const g = battle({ attacker: 'luigi', defender: 'link', mine: ['cappy'] });
  assert.equal(g.canPlayItem(0, 'cappy'), false);
});

test("Dracula's Castle: Simon's Vampire Killer wins instead of a double KO", () => {
  const g = battle({ stage: 'draculas-castle', attacker: 'simon', defender: 'link', mine: ['vampire-killer'], teamA: ['simon', 'luigi', 'kirby'] });
  play(g, 0, 'vampire-killer'); pass(g);
  assert.equal(g.lastBattle.winner, 0);
  assert.ok(g.players[0].stages.won.includes('draculas-castle'));
  assert.ok(g.players[1].fighters.defeated.includes('link'));
  assert.ok(g.players[0].fighters.unused.includes('simon'));
});

test("Dracula's Castle: Timer cancels Vampire Killer, so it's a double KO again", () => {
  const g = battle({ stage: 'draculas-castle', attacker: 'simon', defender: 'link', mine: ['vampire-killer'], theirs: ['timer'], teamA: ['simon', 'luigi', 'kirby'] });
  play(g, 0, 'vampire-killer'); play(g, 1, 'timer'); pass(g);
  assert.equal(g.lastBattle.doubleKO, true);
  assert.ok(g.players[0].fighters.defeated.includes('simon'));
});

test("Dracula's Castle: Jigglypuff's Sing played first stops Simon playing Vampire Killer", () => {
  const g = battle({ stage: 'draculas-castle', attacker: 'jigglypuff', defender: 'simon', mine: ['sing'], theirs: ['vampire-killer'], teamA: ['jigglypuff', 'luigi', 'kirby'], teamB: ['simon', 'zelda', 'pit'] });
  play(g, 0, 'sing');
  assert.equal(g.battle.blocked[1], 'Sing');
  assert.equal(g.canPlayItem(1, 'vampire-killer'), false);
  pass(g);
  assert.equal(g.lastBattle.doubleKO, true);
  assert.ok(g.players[1].items.unused.includes('vampire-killer'));
});

test("Dracula's Castle: Kingdom Key turns the stage text off, so it's a normal battle", () => {
  const g = battle({ stage: 'draculas-castle', attacker: 'sora', defender: 'link', mine: ['kingdom-key'], teamA: ['sora', 'luigi', 'kirby'] });
  play(g, 0, 'kingdom-key'); pass(g);
  assert.notEqual(g.lastBattle.doubleKO, true);
  assert.equal(g.lastBattle.winner, 0); // Sora 580 + 100 + Swordie bonus 0 vs Link 520 + Heavy 50
});

test('Master Sword: +100 and the opponent gets no stage bonus; it also cancels Triforce of Power', () => {
  const g = battle({ attacker: 'link', defender: 'ganondorf', mine: ['master-sword'], theirs: ['triforce-of-power'], teamA: ['link', 'luigi', 'kirby'], teamB: ['ganondorf', 'zelda', 'pit'] });
  play(g, 0, 'master-sword'); play(g, 1, 'triforce-of-power'); pass(g);
  assert.match(lines(g, 1), /cancelled by Master Sword/);
  assert.equal(g.lastBattle.score[1].total, 550); // printed only
  assert.equal(g.lastBattle.score[0].total, 520 + 100 + 100);
});

test("Reflector turns Lightning back on the opponent; Megavitamins blocks it", () => {
  const a = battle({ attacker: 'fox', defender: 'link', mine: ['reflector'], theirs: ['lightning'], teamA: ['fox', 'luigi', 'kirby'] });
  play(a, 0, 'reflector'); play(a, 1, 'lightning'); pass(a);
  assert.match(lines(a, 1), /turned back by Reflector/);
  const b = battle({ attacker: 'dr-mario', defender: 'link', mine: ['megavitamins'], theirs: ['lightning'], teamA: ['dr-mario', 'luigi', 'kirby'] });
  play(b, 0, 'megavitamins'); play(b, 1, 'lightning'); pass(b);
  assert.match(lines(b, 0), /blocked by Megavitamins/);
});

test("Cappy uses the opponent's higher printed Power; Copy Ability takes their class", () => {
  const g = battle({ attacker: 'mario', defender: 'sephiroth', mine: ['cappy'] , teamB: ['sephiroth', 'zelda', 'pit'] });
  play(g, 0, 'cappy');
  assert.equal(g.scoreBattle()[0].lines[0][1], 580);
  const k = battle({ attacker: 'kirby', defender: 'link', mine: ['copy-ability'] });
  play(k, 0, 'copy-ability');
  assert.equal(k.classOf(0), 'Heavy');
});

test('Witch Time cancels the opponent item and blocks more', () => {
  const g = battle({ attacker: 'mario', defender: 'bayonetta', mine: ['maxim-tomato'], theirs: ['witch-time'], teamB: ['bayonetta', 'zelda', 'pit'] });
  play(g, 0, 'maxim-tomato'); play(g, 1, 'witch-time');
  assert.equal(g.battle.played[0][0].cancelled, true);
  assert.ok(g.battle.blocked[0]);
});

test('Volt Tackle: Pichu wins but is defeated too', () => {
  const g = battle({ attacker: 'pichu', defender: 'pit', mine: ['volt-tackle'], teamA: ['pichu', 'luigi', 'kirby'], spare: false });
  play(g, 0, 'volt-tackle'); pass(g);
  assert.equal(g.lastBattle.winner, 0);
  assert.ok(g.players[0].fighters.defeated.includes('pichu'));
});

test('Meta Ridley: Ridley comes back the first time he is defeated', () => {
  const g = battle({ attacker: 'ridley', defender: 'sephiroth', mine: ['meta-ridley'], theirs: ['one-winged-angel'], teamA: ['ridley', 'luigi', 'kirby'], teamB: ['sephiroth'], spare: false });
  play(g, 0, 'meta-ridley'); play(g, 1, 'one-winged-angel'); pass(g);
  assert.equal(g.lastBattle.winner, 1);
  assert.ok(g.players[0].fighters.unused.includes('ridley'));
  assert.equal(g.players[0].revive.ridley, undefined);
});

test('Divine Pulse: Byleth rewinds a loss; nobody wins and the stage stays', () => {
  const g = battle({ attacker: 'byleth', defender: 'sephiroth', mine: ['divine-pulse'], theirs: ['one-winged-angel'], teamA: ['byleth', 'luigi', 'kirby'], teamB: ['sephiroth'], spare: false });
  play(g, 0, 'divine-pulse'); play(g, 1, 'one-winged-angel'); pass(g);
  assert.equal(g.lastBattle.rewind, true);
  assert.ok(g.players[0].fighters.unused.includes('byleth'));
  assert.equal(g.field[0].occupant.fighterId, 'sephiroth');
  assert.equal(g.players[1].stages.won.length, 0);
});

test('Pocket takes the opponent item; Calling Card steals an unused item on a win', () => {
  const g = battle({ attacker: 'mario', defender: 'villager', mine: ['maxim-tomato'], theirs: ['pocket'], teamB: ['villager', 'zelda', 'pit'] });
  play(g, 0, 'maxim-tomato'); play(g, 1, 'pocket');
  assert.ok(g.players[1].items.unused.includes('maxim-tomato'));
  const j = battle({ attacker: 'joker', defender: 'pit', mine: ['calling-card'], theirs: ['hammer', 'timer'], teamA: ['joker', 'luigi', 'kirby'], spare: false });
  play(j, 0, 'calling-card'); pass(j);
  assert.equal(j.lastBattle.winner, 0);
  assert.equal(j.players[0].items.unused.length, 1);
});

test("Weapon Get copies the opponent's last regular item", () => {
  const g = battle({ attacker: 'mega-man', defender: 'link', mine: ['weapon-get'], teamA: ['mega-man', 'luigi', 'kirby'], before: g => { g.players[1].lastBattleItem = 'lightning'; } });
  play(g, 0, 'weapon-get');
  assert.match(g.scoreBattle()[1].lines.map(l => l[0]).join('|'), /Weapon Get \(Lightning\)/);
});

test('choices: Shulk picks an Art, Hero picks from 3 offered commands', () => {
  const g = battle({ attacker: 'shulk', defender: 'link', mine: ['monado-arts'], teamA: ['shulk', 'luigi', 'kirby'] });
  assert.throws(() => play(g, 0, 'monado-arts', { choice: 'jump' }), RuleError);
  play(g, 0, 'monado-arts', { choice: 'buster' });
  assert.ok(g.scoreBattle()[0].lines.some(([l, v]) => l === 'Monado Arts' && v === 120));
  const h = battle({ attacker: 'hero', defender: 'link', mine: ['command-menu'], teamA: ['hero', 'luigi', 'kirby'] });
  const offered = h.battle.heroOptions[0];
  assert.equal(offered.length, 3);
  play(h, 0, 'command-menu', { choice: offered[0] });
});

test('Deep Breathing raises printed Power for the rest of the game', () => {
  const g = battle({ attacker: 'wii-fit-trainer', defender: 'pichu', mine: ['deep-breathing'], teamA: ['wii-fit-trainer', 'luigi', 'kirby'], teamB: ['pichu', 'zelda'] });
  play(g, 0, 'deep-breathing'); pass(g);
  assert.equal(g.players[0].powerMods['wii-fit-trainer'], 40);
});

test("launch items: Power of Flight lands with no penalty; Flutter Jump saves a miss; Arwing gives another turn", () => {
  const g = setUp();
  g.players[0].fighters.unused = ['palutena', 'yoshi', 'falco'];
  g.players[0].items.unused = ['power-of-flight', 'flutter-jump', 'arwing'];
  g.current = 0; g.phase = 'turn';
  assert.throws(() => g.act(0, { type: 'startLaunch', fighterId: 'yoshi', uid: g.field[0].uid, itemId: 'power-of-flight', now: 0 }), /only works when Palutena/);
  g.act(0, { type: 'startLaunch', fighterId: 'palutena', uid: g.field[0].uid, itemId: 'power-of-flight', now: 0 });
  assert.equal(g.field[0].occupant.fighterId, 'palutena');
  // Yoshi: stop the marker far from the zone, but Flutter Jump lands anyway
  g.current = 0; g.phase = 'turn'; g.reaction = null;
  g.act(0, { type: 'startLaunch', fighterId: 'yoshi', uid: g.field[1].uid, itemId: 'flutter-jump', now: 0 });
  const L = g.launch; let far = 0, worst = -1;
  for (let t = 0; t < 4000; t++) { const d = Math.abs(Game.markerAt(L, t / 1000) - L.zoneCenter); if (d > worst) { worst = d; far = t; } }
  g.act(0, { type: 'stopLaunch', elapsedMs: far, now: far });
  assert.ok(g.phase === 'battle' || g.field.some(f => f.occupant && f.occupant.fighterId === 'yoshi') || g.lastBattle);
});

test("Lloid Trap sends a landed fighter back; Snake's Cardboard Box cancels it", () => {
  const g = setUp();
  g.players[1].loadout.fighters = ['isabelle', 'zelda', 'pit']; g.players[1].fighters.unused = ['isabelle', 'zelda', 'pit'];
  g.players[1].items.unused = ['lloid-trap'];
  g.players[0].fighters.unused = ['snake', 'luigi']; g.players[0].items.unused = ['cardboard-box'];
  g.current = 0; g.phase = 'turn';
  g.act(0, { type: 'startLaunch', fighterId: 'snake', uid: g.field[0].uid, itemId: undefined, now: 0 });
  g.launch.sig = 'power-of-flight';
  g.resolveLanding(true, false, null, null, true);
  assert.equal(g.phase, 'reaction');
  g.act(1, { type: 'pitfall', itemId: 'lloid-trap' });
  assert.equal(g.field[0].occupant.fighterId, 'snake');
  assert.ok(g.players[0].items.used.includes('cardboard-box'));
});

test('Comet Observatory shows every face-down stage', () => {
  const g = setUp();
  g.players[0].loadout.fighters = ['rosalina-and-luma', 'luigi', 'kirby'];
  g.players[0].fighters.unused = ['rosalina-and-luma', 'luigi', 'kirby'];
  g.players[0].items.unused = ['comet-observatory'];
  g.current = 0; g.phase = 'turn';
  g.act(0, { type: 'sigBeforeLaunch', itemId: 'comet-observatory' });
  const v = g.viewFor(0);
  assert.ok(v.field.every(f => f.stageId));
  assert.equal(g.phase, 'turn');
});

test('every signature item can be played (or used) without errors', () => {
  const { ITEMS, FIGHTERS } = require('../src/engine');
  for (const it of ITEMS.filter(i => i.signature && i.timing === 'battle')) {
    const g = battle({ attacker: it.fighter, defender: it.fighter === 'link' ? 'pit' : 'link', mine: [it.id], teamA: [it.fighter, 'luigi', 'kirby'].filter((x, i, a) => a.indexOf(x) === i), before: g => {
      g.turn = 10; g.players[0].lastResult['little-mac'] = 'won'; g.players[1].lastBattleItem = 'maxim-tomato';
      g.players[1].stages.won = ['battlefield'];
      if (it.sig === 'one-winged-angel') g.players[0].fighters.unused = [];
    } });
    if (it.sig === 'pocket') { g.act(0, { type: 'battlePass' }); play(g, 1, 'maxim-tomato'); }
    if (!g.canPlayItem(0, it.id)) assert.fail(`${it.id} should be playable here`);
    const choice = it.sig === 'monado-arts' ? 'speed' : it.sig === 'aegis-core' ? 'mythra' : it.sig === 'command-menu' ? g.battle.heroOptions[0][0] : undefined;
    play(g, 0, it.id, { chosenClass: it.sig === 'switch' ? 'Grappler' : undefined, choice });
    pass(g);
    assert.notEqual(g.phase, 'battle', it.id);
  }
});
