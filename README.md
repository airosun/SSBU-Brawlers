# SSBU Brawlers

An online 2-player game that uses the Bakugan Battle Brawlers gameplay loop with Super Smash Bros. Ultimate fighters. Launch fighters onto face-down stages, battle when two opposing fighters land on the same one, and win 3 stages.

This is a fan project. Fighter and item images live in `public/images/fighters` and `public/images/items`, and stage images can be added to `public/images/stages` (named by id; see the README in each folder).

## Run it

```bash
npm install
npm start        # http://localhost:3000
npm test         # rules engine tests + a full match over sockets
```

Open two browser tabs, create a room in one and join with the code in the other. Or press **Play vs CPU** (Easy, Normal or Hard) to play the computer.

## How it's built

| Path | What it is |
| --- | --- |
| `src/engine.js` | The rules engine: a server-side state machine for loadouts, setup, the Launch, battles, items, stage effects, refills and win checks. Every action is validated here. |
| `server.js` | Express + Socket.IO. Rooms with 4-letter codes, per-player views that hide the opponent's hand and face-down stages, server-side Launch timing, rejoin after refresh, forfeit after 60 seconds disconnected. |
| `src/cpu.js` | The CPU opponent. It sees only what a human would, picks a legal loadout under the budget, chooses attacks by Power and class matchup, plays items when it's behind, and lands launches at a rate set by difficulty. |
| `public/` | A basic test client (lobby, loadout builder, field, Launch meter, battle item window, battle breakdown, log). The real UI comes in step 6. |
| `data/` | Fighters, stages, items and settings, exported from the Fighter Roster spreadsheet. Change numbers here to rebalance. |

## Rules in short

- Loadout: 3 different fighters with 1500 Power or less in total (Power reflects how strong each fighter is in their own series, from 360 to 580), 1 gold, 1 silver and 1 bronze stage, 1 red, 1 blue and 1 green item costing 6 item points or less (items cost 1-3 points).
- Signature items: each of the 83 fighters has one (`data/signatures.json`). A team can bring at most 1, only for a fighter on the team; it takes its color's slot and counts toward the budget, and only works for its own fighter (in battle, with its launch, or while it's still in the game).
- The Launch: stop the marker inside the zone (30% of the bar for an empty stage, 20% for an occupied one, 12% for a Double Stand). The center 6% is a Perfect launch, worth +30 in the battle it starts. A lobby option replaces the meter with a roll.
- Battle total: printed Power + class advantage (+100) + Perfect launch + stage bonus + items. Higher total wins; ties go to the fighter that was there first.
- Class wheel: Zoner > Heavy > Brawler > Grappler > Rushdown > Swordie > Zoner.
- Missed fighters rest until your hand is empty. After 2 misses in a row, your next launch lands automatically, at −30 in the battle it starts.
- Recall rule: with an empty hand, you launch one of your standing fighters instead of passing.
- Double Stand: launch onto a stage your own fighter already holds (12% zone, 40% in roll mode). On a landing the new fighter moves to an empty stage, else attacks an opponent's stage, else you win that stage and both fighters return to your hand.
- End of game: a winner pop-up with their MVP fighter, and a stats window that opens over the board and can be closed and reopened.
- First to 3 stages wins.

Full rules: Smash Brawlers Core Ruleset (v0.1).
