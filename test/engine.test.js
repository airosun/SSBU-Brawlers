const test = require('node:test');
const assert = require('node:assert');
const { Game, RuleError, ITEMS } = require('../src/engine');

const LOAD_A = { fighters: ['mario', 'luigi', 'kirby'], stages: ['battlefield', 'mute-city-snes', 'temple'], items: ['beam-sword', 'maxim-tomato', 'smash-ball'] };
const LOAD_B = { fighters: ['link', 'zelda', 'pit'], stages: ['final-destination', 'wily-castle', 'dream-land'], items: ['hammer', 'super-mushroom', 'timer'] };

// these fixed test teams go over 1500 with canon Power, so the engine tests use a bigger budget
const BIG = { powerBudget: 2000 };
function setUp(opts = {}) {
  const g = new Game({ seed: 7, settings: BIG, ...opts });
  g.act(0, { type: 'loadout', ...LOAD_A });
  g.act(1, { type: 'loadout', ...LOAD_B });
  g.act(0, { type: 'placeStage', stageId: 'battlefield' });
  g.act(1, { type: 'placeStage', stageId: 'final-destination' });
  return g;
}

// Stop the marker exactly at the zone's centre (a Perfect launch) or far outside it.
function launch(g, fighterId, uid, where = 'perfect') {
  const p = g.current;
  g.act(p, { type: 'startLaunch', fighterId, uid, now: 0 });
  const L = g.launch;
  let best = null;
  for (let ms = 0; ms <= 4000; ms++) {
    const pos = Game.markerAt(L, ms / 1000);
    const d = Math.abs(pos - L.zoneCenter);
    const score = where === 'perfect' ? d : -d;
    if (!best || score < best.score) best = { ms, score };
  }
  return g.act(p, { type: 'stopLaunch', elapsedMs: best.ms, now: best.ms });
}

test('rejects a loadout over the Power budget', () => {
  const g = new Game();
  assert.throws(() => g.act(0, { type: 'loadout', fighters: ['sora', 'kirby', 'mewtwo'], stages: LOAD_A.stages, items: LOAD_A.items }), RuleError);
});

test('rejects two stages of the same frame and two items of the same color', () => {
  const g = new Game({ settings: BIG });
  assert.throws(() => g.act(0, { type: 'loadout', ...LOAD_A, stages: ['battlefield', 'smashville', 'temple'] }), /gold, 1 silver/);
  assert.throws(() => g.act(0, { type: 'loadout', ...LOAD_A, items: ['beam-sword', 'hammer', 'timer'] }), /red, 1 blue/);
});

test('setup leads into the first turn with 2 face-down stages', () => {
  const g = setUp();
  assert.equal(g.phase, 'turn');
  assert.equal(g.field.length, 2);
  assert.ok(g.field.every(f => !f.faceUp));
});

test('a missed fighter rests until the hand is empty, and the turn ends', () => {
  const g = setUp();
  const p = g.current;
  const f = g.players[p].fighters.unused[0];
  launch(g, f, g.field[0].uid, 'miss');
  assert.ok(!g.players[p].fighters.unused.includes(f));
  assert.deepEqual(g.players[p].fighters.resting, [f]);
  assert.equal(g.current, 1 - p);
});

test('resting fighters come back when the hand is empty', () => {
  const g = setUp();
  g.players[0].fighters.unused = [];
  g.players[0].fighters.resting = ['mario', 'luigi'];
  g.current = 1; g.events = []; g.endTurn();
  assert.deepEqual(g.players[0].fighters.unused, ['mario', 'luigi']);
  assert.deepEqual(g.players[0].fighters.resting, []);
});

test('after 2 misses in a row the next launch lands automatically', () => {
  const g = setUp();
  g.players[0].missStreak = 2;
  g.current = 0; g.phase = 'turn';
  g.act(0, { type: 'startLaunch', fighterId: 'mario', uid: g.field[0].uid, now: 0 });
  assert.notEqual(g.phase, 'launch'); // no meter
  assert.equal(g.field[0].occupant.fighterId, 'mario');
  assert.equal(g.players[0].missStreak, 0);
});

// Double Stand: Player 1 stands on stage 0 and launches a second fighter onto it.
function doubleStand(setupField) {
  const g = setUp();
  g.field[0].occupant = { player: 0, fighterId: 'mario', order: 1 };
  g.players[0].fighters.unused = ['luigi', 'kirby'];
  setupField(g);
  g.current = 0; g.phase = 'turn';
  g.act(0, { type: 'startLaunch', fighterId: 'luigi', uid: g.field[0].uid, now: 0 });
  assert.equal(g.launch.doubleStand, true);
  assert.ok(Math.abs(g.launch.zoneWidth - 0.12) < 1e-9, 'smaller zone than an occupied stage');
  const L = g.launch; let ms = 0;
  for (let t = 0; t < 4000; t++) if (Math.abs(Game.markerAt(L, t / 1000) - L.zoneCenter) <= L.perfectWidth / 2) { ms = t; break; }
  g.act(0, { type: 'stopLaunch', elapsedMs: ms, now: ms });
  return g;
}

test('Double Stand onto an empty stage: the new fighter moves there', () => {
  const g = doubleStand(() => {}); // stage 1 is empty
  assert.equal(g.field[0].occupant.fighterId, 'mario');
  assert.equal(g.field[1].occupant.fighterId, 'luigi');
});

test("Double Stand with an opponent elsewhere: the new fighter jumps there and battles", () => {
  const g = doubleStand(g2 => { g2.field[1].occupant = { player: 1, fighterId: 'link', order: 2 }; g2.players[1].fighters.unused = ['zelda', 'pit']; });
  assert.equal(g.phase, 'battle');
  assert.equal(g.battle.uid, g.field[1].uid);
  assert.equal(g.battle.fighters[0], 'luigi');
});

test('Double Stand with nowhere to move: you win the stage and both fighters return', () => {
  const g = doubleStand(g2 => { g2.field[1].occupant = { player: 0, fighterId: 'kirby', order: 2 }; g2.players[0].fighters.unused = ['luigi']; });
  assert.deepEqual(g.players[0].stages.won, ['battlefield']);
  assert.ok(g.players[0].fighters.unused.includes('mario') && g.players[0].fighters.unused.includes('luigi'));
  assert.equal(g.field.some(f => f.stageId === 'battlefield'), false);
});

test("a fighter can't be launched onto the stage it's already standing on", () => {
  const g = setUp();
  g.players[0].fighters.unused = [];
  g.field[0].occupant = { player: 0, fighterId: 'mario', order: 1 };
  g.current = 0; g.phase = 'turn';
  assert.throws(() => g.act(0, { type: 'startLaunch', fighterId: 'mario', uid: g.field[0].uid, now: 0 }), /already standing on that stage/);
});

test('a full battle: items, class advantage, capture, defeat and refill', () => {
  const g = setUp();
  g.current = 1; // Player 2 (Link) stands first on Battlefield
  launch(g, 'link', g.field[0].uid);
  assert.equal(g.field[0].occupant.fighterId, 'link');
  // Player 1 sends Kirby (Grappler) at Link (Heavy). No class advantage either way.
  launch(g, 'kirby', g.field[0].uid);
  assert.equal(g.phase, 'battle');
  assert.equal(g.battle.attacker, 0);
  g.act(0, { type: 'battleItem', itemId: 'smash-ball' }); // Kirby: Grappler +50 x2 = +100
  g.act(1, { type: 'battleItem', itemId: 'timer' }); // cancels Smash Ball
  // Player 1 hit the 1-item limit, so the window closes when Player 2 passes
  if (g.phase === 'battle') g.act(g.battle.toAct, { type: 'battlePass' });
  assert.notEqual(g.phase, 'battle');
  const lb = g.lastBattle;
  // Kirby 580 + Perfect 30 + Battlefield Grappler 50 (Smash Ball cancelled) = 660
  assert.equal(lb.score[0].total, 660);
  // Link 520 + Battlefield Heavy -100 = 420
  assert.equal(lb.score[1].total, 420);
  assert.equal(lb.winner, 0);
  assert.deepEqual(g.players[1].fighters.defeated, ['link']);
  assert.deepEqual(g.players[0].stages.won, ['battlefield']);
  assert.equal(g.phase, 'refill');
  assert.equal(g.refillBy, 1);
});

test('class advantage adds +100 and ties go to the defender', () => {
  const g = setUp();
  g.field[0].occupant = { player: 1, fighterId: 'pit', order: 1 }; // Brawler 440
  g.players[1].fighters.unused = g.players[1].fighters.unused.filter(f => f !== 'pit');
  g.current = 0; g.phase = 'turn';
  // Luigi (Grappler) has no edge on Pit (Brawler); Brawler beats Grappler, so Pit gets +100
  launch(g, 'luigi', g.field[0].uid);
  while (g.phase === 'battle') g.act(g.battle.toAct, { type: 'battlePass' });
  const s = g.lastBattle.score;
  assert.ok(s[1].lines.some(([label, v]) => label.startsWith('Class advantage') && v === 100));
});

test('first to 3 stages wins', () => {
  const g = setUp();
  g.players[0].stages.won = ['a', 'b', 'c'];
  g.events = [];
  assert.equal(g.checkWin(), true);
  assert.equal(g.winner, 0);
});

test('luck mode resolves launches without a meter', () => {
  const g = setUp({ luckMode: true });
  const p = g.current;
  g.act(p, { type: 'startLaunch', fighterId: g.players[p].fighters.unused[0], uid: g.field[0].uid });
  assert.notEqual(g.phase, 'launch');
});

test('views hide the opponent hand and face-down stages', () => {
  const g = setUp();
  const v = g.viewFor(0);
  assert.equal(v.players[1].items.unused, null);
  assert.equal(v.players[1].fighters.unused, null);
  const theirs = v.field.find(f => f.placedBy === 1);
  assert.equal(theirs.stageId, null);
  const mine = v.field.find(f => f.placedBy === 0);
  assert.equal(mine.stageId, 'battlefield');
});

test('random full games always finish', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const g = new Game({ seed, luckMode: seed % 2 === 0, settings: BIG });
    const rnd = (() => { let a = seed * 9301; return () => ((a = (a * 9301 + 49297) % 233280) / 233280); })();
    g.act(0, { type: 'loadout', ...LOAD_A });
    g.act(1, { type: 'loadout', ...LOAD_B });
    g.act(0, { type: 'placeStage', stageId: LOAD_A.stages[0] });
    g.act(1, { type: 'placeStage', stageId: LOAD_B.stages[0] });
    let guard = 0;
    while (g.phase !== 'over' && guard++ < 500) {
      const p = g.phase === 'battle' ? g.battle.toAct : g.phase === 'reaction' ? g.reaction.player : g.phase === 'refill' ? g.refillBy : g.current;
      const pl = g.players[p];
      if (g.phase === 'refill') g.act(p, { type: 'placeStage', stageId: pl.stages.unused[0] });
      else if (g.phase === 'reaction') g.act(p, { type: rnd() < 0.5 ? 'passReaction' : 'pitfall', itemId: 'pitfall' });
      else if (g.phase === 'battle') {
        const playable = pl.items.unused.filter(id => g.canPlayItem(p, id));
        if (playable.length && rnd() < 0.5) g.act(p, { type: 'battleItem', itemId: playable[0], chosenClass: 'Heavy' });
        else g.act(p, { type: 'battlePass' });
      } else if (g.phase === 'launch') {
        g.act(p, { type: 'stopLaunch', elapsedMs: Math.floor(rnd() * 3000), now: 99999 });
      } else {
        const pool = g.launchable(p);
        const f = pool[Math.floor(rnd() * pool.length)];
        const targets = g.legalTargets(p).filter(t => !(t.occupant && t.occupant.fighterId === f && t.occupant.player === p));
        g.act(p, { type: 'startLaunch', fighterId: f, uid: targets[Math.floor(rnd() * targets.length)].uid, now: 0 });
      }
    }
    assert.equal(g.phase, 'over', `seed ${seed} did not finish`);
  }
});

test('item data uses only effects the engine knows', () => {
  const known = new Set(['classBoost', 'cancelAdvantage', 'flat', 'lowPowerBoost', 'attackerBoost', 'defenderBoost', 'comebackBoost', 'changeClass', 'doubleOwnStageBonus', 'cancelItem', 'warp', 'pitfall', 'peek',
    'advantageBoost', 'underdogBoost', 'weakenOpponent', 'surviveDefeat', 'swapPower', 'noStageBonus']);
  ITEMS.forEach(i => assert.ok([1, 2, 3].includes(i.cost), `${i.id} has a cost`));
  ITEMS.forEach(i => assert.ok(known.has(i.effect) || (i.signature && i.effect === 'sig'), i.id));
});

test('every fighter has exactly one signature item', () => {
  const { FIGHTERS } = require('../src/engine');
  const sigs = ITEMS.filter(i => i.signature);
  for (const f of FIGHTERS) assert.equal(sigs.filter(i => i.fighter === f.id).length, 1, f.id);
  assert.equal(sigs.length, FIGHTERS.length);
});

test('recall rule: with an empty hand you launch a standing fighter instead of passing', () => {
  const g = setUp();
  // Player 1 has every fighter standing; Player 2 stands on the other stage
  g.players[0].fighters.unused = [];
  g.field[0].occupant = { player: 0, fighterId: 'mario', order: 1 };
  g.field[1].occupant = { player: 1, fighterId: 'link', order: 2 };
  g.current = 1; g.events = []; g.endTurn(); // now Player 1's turn
  assert.equal(g.current, 0);
  assert.equal(g.phase, 'turn');
  assert.deepEqual(g.launchable(0), ['mario']);
  launch(g, 'mario', g.field[1].uid);
  assert.equal(g.field[0].occupant, null); // Mario left his stage
  assert.equal(g.phase, 'battle');
});

test('Town and City uses one of its two images for the whole game', () => {
  const seen = new Set();
  for (let seed = 1; seed <= 40; seed++) {
    const g = new Game({ seed });
    const pick = g.stageArt['town-and-city'];
    assert.ok(['town', 'city'].includes(pick));
    assert.equal(g.viewFor(0).stageArt['town-and-city'], g.viewFor(1).stageArt['town-and-city']);
    seen.add(pick);
  }
  assert.equal(seen.size, 2);
});

// put Player 2's fighter on stage 0 (forced to the given stage), then Player 1 attacks it
function forcedBattle(stageId, attacker, defender) {
  const g = setUp();
  g.field[0].stageId = stageId;
  g.field[0].occupant = { player: 1, fighterId: defender, order: 1 };
  g.players[1].fighters.unused = g.players[1].fighters.unused.filter(f => f !== defender);
  g.current = 0; g.phase = 'turn';
  launch(g, attacker, g.field[0].uid, 'perfect');
  while (g.phase === 'battle') g.act(g.battle.toAct, { type: 'battlePass' });
  return g;
}

test("Dracula's Castle: double KO, nobody wins the stage", () => {
  const g = forcedBattle('draculas-castle', 'mario', 'link');
  assert.equal(g.lastBattle.doubleKO, true);
  assert.ok(g.players[0].fighters.defeated.includes('mario'));
  assert.ok(g.players[1].fighters.defeated.includes('link'));
  assert.equal(g.players[0].stages.won.length + g.players[1].stages.won.length, 0);
});

function lastFighterDraculas(aFighters, bFighters) {
  const g = setUp();
  g.field[0].stageId = 'draculas-castle';
  g.field[0].occupant = { player: 1, fighterId: 'link', order: 1 };
  g.field[1].occupant = null;
  g.players[0].fighters.unused = aFighters; g.players[0].fighters.resting = [];
  g.players[1].fighters.unused = bFighters; g.players[1].fighters.resting = [];
  g.current = 0; g.phase = 'turn';
  launch(g, 'mario', g.field[0].uid, 'perfect');
  while (g.phase === 'battle') g.act(g.battle.toAct, { type: 'battlePass' });
  return g;
}

test("Dracula's Castle: if both players run out of fighters the game ends right away", () => {
  const g = lastFighterDraculas(['mario'], []);
  assert.equal(g.phase, 'over');
  assert.equal(g.winner, 'draw');
  assert.ok(g.events.some(e => e.type === 'gameOver'));
});

test("Dracula's Castle: if one player runs out of fighters the other wins right away", () => {
  const g = lastFighterDraculas(['mario', 'luigi'], []);
  assert.equal(g.phase, 'over');
  assert.equal(g.winner, 0);
});

test('Garreg Mach Monastery: printed Power does not count', () => {
  const g = forcedBattle('garreg-mach-monastery', 'kirby', 'link');
  const s = g.lastBattle.score;
  // Kirby: Grappler +50 + Perfect 30 = 80. Link: Heavy 0 = 0.
  assert.equal(s[0].total, 80);
  assert.equal(s[1].total, 0);
  assert.equal(g.lastBattle.winner, 0);
});

test('Midgar: the class wheel runs backwards', () => {
  // Pit (Brawler) normally beats Luigi (Grappler); on Midgar Luigi gets the +100
  const g = forcedBattle('midgar', 'luigi', 'pit');
  assert.ok(g.lastBattle.score[0].lines.some(([l, v]) => l.startsWith('Reversed class advantage') && v === 100));
  assert.ok(!g.lastBattle.score[1].lines.some(([l]) => l.includes('class advantage')));
});

test('Frigate Orpheon, Port Town and Kongo Jungle apply their bonuses', () => {
  let g = forcedBattle('frigate-orpheon', 'mario', 'link'); // Mario 550 >= 500
  assert.ok(g.lastBattle.score[0].lines.some(([, v]) => v === -100));
  g = forcedBattle('port-town-aero-dive', 'mario', 'link');
  assert.ok(g.lastBattle.score[0].lines.some(([l, v]) => l.includes('launched here') && v === 100));
  g = forcedBattle('kongo-jungle', 'mario', 'link');
  assert.ok(g.lastBattle.score[1].lines.some(([l, v]) => l.includes('here first') && v === 100));
});

test('stats are tracked and shown when the game ends', () => {
  const g = forcedBattle('battlefield', 'mario', 'link');
  assert.equal(g.players[0].stats.launches, 1);
  assert.equal(g.players[0].stats.battles, 1);
  g.players[0].stages.won = ['a', 'b', 'c']; g.events = []; g.checkWin();
  const v = g.viewFor(0);
  assert.ok(v.stats && v.stats[0].launches === 1 && v.stats[0].stagesWon === 3);
});

test('an auto-landing that starts a battle costs -30', () => {
  const g = setUp();
  g.field[0].occupant = { player: 1, fighterId: 'link', order: 1 };
  g.players[1].fighters.unused = g.players[1].fighters.unused.filter(f => f !== 'link');
  g.players[0].missStreak = 2;
  g.current = 0; g.phase = 'turn';
  g.act(0, { type: 'startLaunch', fighterId: 'mario', uid: g.field[0].uid, now: 0 });
  assert.equal(g.phase, 'battle');
  assert.equal(g.battle.autoLanded, true);
  while (g.phase === 'battle') g.act(g.battle.toAct, { type: 'battlePass' });
  assert.ok(g.lastBattle.score[0].lines.some(([l, v]) => l.startsWith('Auto-landed') && v === -30));
  assert.ok(!g.lastBattle.score[1].lines.some(([l]) => l.startsWith('Auto-landed')));
});

test('Poké Ball: the new class is used for class advantage, the stage bonus and red items', () => {
  // Player 1 has Poké Ball; Luigi (Grappler) attacks Pit (Brawler) on Battlefield.
  // Normally Brawler beats Grappler, so Pit would get +100. Luigi turns into a Heavy,
  // and Heavy beats Brawler, so now Luigi gets the +100 and the Heavy stage bonus.
  const g = setUp();
  g.players[0].items.unused = ['poke-ball'];
  g.field[0].stageId = 'battlefield';
  g.field[0].occupant = { player: 1, fighterId: 'pit', order: 1 };
  g.players[1].fighters.unused = g.players[1].fighters.unused.filter(f => f !== 'pit');
  g.players[1].items.unused = [];
  g.current = 0; g.phase = 'turn';
  launch(g, 'luigi', g.field[0].uid, 'perfect');
  assert.equal(g.phase, 'battle');
  g.act(0, { type: 'battleItem', itemId: 'poke-ball', chosenClass: 'Heavy' });
  while (g.phase === 'battle') g.act(g.battle.toAct, { type: 'battlePass' });
  const s = g.lastBattle.score;
  assert.ok(s[0].lines.some(([l, v]) => l === 'Class advantage (Heavy beats Brawler)' && v === 100));
  assert.ok(s[0].lines.some(([l, v]) => l === 'Battlefield bonus (Heavy)' && v === -100));
  assert.ok(!s[1].lines.some(([l]) => l.startsWith('Class advantage')));
  // Luigi 480 + advantage 100 + Perfect 30 + Battlefield Heavy -100 = 510
  assert.equal(s[0].total, 510);
});

test('Poké Ball rejects a missing or made-up class', () => {
  const g = setUp();
  g.players[0].items.unused = ['poke-ball'];
  g.field[0].occupant = { player: 1, fighterId: 'pit', order: 1 };
  g.current = 0; g.phase = 'turn';
  launch(g, 'luigi', g.field[0].uid);
  assert.throws(() => g.act(0, { type: 'battleItem', itemId: 'poke-ball' }), /Choose a class/);
  assert.throws(() => g.act(0, { type: 'battleItem', itemId: 'poke-ball', chosenClass: 'Wizard' }), /Choose a class/);
  assert.deepEqual(g.players[0].items.unused, ['poke-ball']); // not used up by the bad tries
});

test('the item budget: 6 points for 3 items', () => {
  const g = new Game({ settings: BIG });
  // Poké Ball 3 + Super Mushroom 2 + Beam Sword 2 = 7
  assert.throws(() => g.act(0, { type: 'loadout', ...LOAD_A, items: ['beam-sword', 'super-mushroom', 'poke-ball'] }), /item budget/);
  // Poké Ball 3 + Maxim Tomato 1 + Beam Sword 2 = 6
  g.act(0, { type: 'loadout', ...LOAD_A, items: ['beam-sword', 'maxim-tomato', 'poke-ball'] });
  assert.ok(g.players[0].loadout);
});

// Player 1 attacks Player 2's defender; each side plays the given item (if any), then both pass.
function itemBattle({ stage = 'final-destination', attacker = 'mario', defender = 'link', mine, theirs }) {
  const g = setUp();
  g.field[0].stageId = stage;
  g.field[0].occupant = { player: 1, fighterId: defender, order: 1 };
  g.players[1].fighters.unused = g.players[1].fighters.unused.filter(f => f !== defender);
  g.players[0].items.unused = mine ? [mine] : [];
  g.players[1].items.unused = theirs ? [theirs] : [];
  g.current = 0; g.phase = 'turn';
  launch(g, attacker, g.field[0].uid, 'miss'); // a miss rests Mario, so put him back
  g.players[0].fighters.resting = []; g.players[0].fighters.unused.push(attacker); g.players[0].missStreak = 0;
  g.current = 0; g.phase = 'turn';
  g.act(0, { type: 'startLaunch', fighterId: attacker, uid: g.field[0].uid, now: 0 });
  const L = g.launch; let ms = 0;
  for (let t = 0; t < 4000; t++) { const d = Math.abs(Game.markerAt(L, t / 1000) - L.zoneCenter); if (d <= L.zoneWidth / 2 && d > L.perfectWidth / 2) { ms = t; break; } }
  g.act(0, { type: 'stopLaunch', elapsedMs: ms, now: ms });
  while (g.phase === 'battle') {
    const p = g.battle.toAct, it = g.players[p].items.unused[0];
    if (it && g.canPlayItem(p, it)) g.act(p, { type: 'battleItem', itemId: it });
    else g.act(p, { type: 'battlePass' });
  }
  return g;
}
const total = (g, p) => g.lastBattle.score[p].total;

test('Lightning gives the opponent -100', () => {
  const g = itemBattle({ mine: 'lightning' }); // Link 520 + Heavy beats Brawler 100 + FD 100 - Lightning 100
  assert.equal(total(g, 1), 620);
  assert.ok(g.lastBattle.score[1].lines.some(([l, v]) => l.startsWith('Lightning') && v === -100));
});

test('Fairy Bottle keeps a losing fighter out of the KO pile', () => {
  const g = itemBattle({ attacker: 'kirby', theirs: 'fairy-bottle' }); // Kirby 680 beats Link 620
  assert.equal(g.lastBattle.winner, 0);
  assert.ok(!g.players[1].fighters.defeated.includes('link'));
  assert.ok(g.players[1].fighters.unused.includes('link'));
});

test("Ramblin' Evil Mushroom swaps printed Power", () => {
  const g = itemBattle({ attacker: 'kirby', defender: 'link', theirs: 'ramblin-evil-mushroom' }); // Kirby 580, Link 520
  assert.ok(g.lastBattle.score[0].lines.some(([l, v]) => l.includes('swapped') && v === 520));
  assert.ok(g.lastBattle.score[1].lines.some(([l, v]) => l.includes('swapped') && v === 580));
});

test('Bob-omb cancels both stage bonuses', () => {
  const g = itemBattle({ mine: 'bob-omb' });
  for (const p of [0, 1]) assert.ok(g.lastBattle.score[p].lines.some(([l, v]) => l.includes('cancelled by Bob-omb') && v === 0));
});

test('Killing Edge needs class advantage; Ore Club needs the opponent to have it', () => {
  // Luigi (Grappler) vs Pit (Brawler): Brawler beats Grappler, so Pit has the advantage
  let g = itemBattle({ attacker: 'luigi', defender: 'pit', mine: 'ore-club' });
  assert.ok(g.lastBattle.score[0].lines.some(([l, v]) => l === 'Ore Club' && v === 150));
  g = itemBattle({ attacker: 'luigi', defender: 'pit', mine: 'killing-edge' });
  assert.ok(g.lastBattle.score[0].lines.some(([l, v]) => l === 'Killing Edge' && v === 0));
  g = itemBattle({ attacker: 'luigi', defender: 'pit', theirs: 'killing-edge' });
  assert.ok(g.lastBattle.score[1].lines.some(([l, v]) => l === 'Killing Edge' && v === 150));
});
