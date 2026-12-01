const test = require('node:test');
const assert = require('node:assert');
const { Game, SETTINGS } = require('../src/engine');
const cpu = require('../src/cpu');

function rngFrom(seed) {
  let a = seed >>> 0;
  return () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; };
}

test('CPU loadouts are always legal', () => {
  const rng = rngFrom(3);
  for (let i = 0; i < 300; i++) {
    const g = new Game({ seed: i });
    const l = cpu.buildLoadout(rng, SETTINGS.powerBudget);
    g.act(0, { type: 'loadout', ...l }); // throws if over the Power or item budget
    assert.ok(g.players[0].loadout);
  }
});

test('CPU vs CPU games finish without illegal moves on every difficulty', () => {
  let wins = { 0: 0, 1: 0, draw: 0 };
  for (const level of ['easy', 'normal', 'hard']) {
    for (let seed = 1; seed <= 120; seed++) {
      const rng = rngFrom(seed * 31);
      const g = new Game({ seed, luckMode: seed % 3 === 0 });
      let now = 0;
      let guard = 0;
      while (g.phase !== 'over' && guard++ < 600) {
        const seat = cpu.waitingOn(g)[0];
        const move = cpu.decide(g, seat, level, rng);
        assert.ok(move, `no move in phase ${g.phase}`);
        if (move.action.type === 'startLaunch') { now += 1000; move.action.now = now; }
        if (move.action.type === 'stopLaunch') move.action.now = now + move.delayMs;
        g.act(seat, move.action); // throws on any illegal move
      }
      assert.equal(g.phase, 'over', `${level} seed ${seed} stuck in ${g.phase}`);
      wins[g.winner]++;
    }
  }
  // both seats should win a fair share when the CPU plays itself
  assert.ok(wins[0] > 60 && wins[1] > 60, JSON.stringify(wins));
});

test('harder CPUs land more launches', () => {
  const rate = level => {
    const rng = rngFrom(99);
    let hits = 0;
    for (let i = 0; i < 400; i++) {
      const L = { start: rng(), dir: 1, sweepSeconds: 1.2, timeLimitSeconds: 5, zoneWidth: 0.2, zoneCenter: 0.1 + rng() * 0.8, perfectWidth: 0.06, occupied: true };
      const g = { phase: 'launch', launch: { player: 1, ...L }, viewFor: () => ({ phase: 'launch', launch: L, players: [{}, {}] }) };
      const m = cpu.decide(g, 1, level, rng);
      const d = Math.abs(Game.markerAt(L, m.action.elapsedMs / 1000) - L.zoneCenter);
      if (d <= L.zoneWidth / 2) hits++;
    }
    return hits / 400;
  };
  const [e, n, h] = ['easy', 'normal', 'hard'].map(rate);
  assert.ok(e < n && n < h, `${e} ${n} ${h}`);
});
