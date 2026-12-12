# PokéType

A daily Pokémon type-effectiveness & base-stat challenge — plus unlimited drill
modes — at [poketype.wibow.io](https://poketype.wibow.io).

## Daily Challenges

Daily puzzles reset at **midnight PST (UTC−8)** and are deterministically
seeded by the current PST date plus your active generation pool (`All Gens` or
any combination of Gen I–IX). Everyone playing on the same day with the same
pool faces the exact same puzzles.

- **Effectiveness (`Easy → Master`)** — Five escalating rounds played in one
  run: Easy (single type), Medium (dual type), Hard (hidden typing), Ultra
  (move name + hidden typing), and Master (full damage calculation slider).
  Rounds 1–4 score 100 pts each; Master scores up to 100 pts by proximity
  (`100 − 3 × delta` within 10 percentage points, 0 beyond), for a collective
  score out of `5/5` and `500` points.
- **High Roll** — Daily 6-slot high-BST draft on a shared deterministic 6×6
  board (every open slot offers the same Pokémon on each round regardless of
  pick order). Graded across the full boss ladder — Blastoise (`> 530`),
  Dragonite (`> 600`), Mewtwo (`> 680`), up to Arceus (`> 720`) — alongside a
  turn-by-turn grade of every individual pick (`#1/6` … `Final`).
- **Low Roll** — The low-BST mirror on a shared daily board, graded from
  Pikachu (`< 320`), Ditto (`< 288`), Bidoof (`< 250`), down to Magikarp
  (`< 200`) alongside each pick's individual rank.

Each completed daily game ends with a spoiler-free **Share Score** button (and
a combined daily summary once 2+ challenges are complete) that links back to
the game, preserving any generation filter via `?gens=…`.

## Unlimited Mode

Switch to the **Unlimited** tab on the home screen for endless practice with
per-mode streak counters across all nine modes:

| | Mode | The question | What you have to know |
|---|---|---|---|
| Safari | **Easy** | A *Fire* move hits a **Grass** Pokémon | One row of the type chart |
| Poké | **Medium** | A *Fire* move hits a **Grass / Poison** Pokémon | Two rows, multiplied together |
| Great | **Hard** | A *Fire* move hits **Bulbasaur** | Its typing is hidden — recall it, then do the maths |
| Ultra | **Ultra** | **Flamethrower** hits **Bulbasaur** | The move's type *and* the Pokémon's, from memory |
| Master | **Master** | **Scyther** at +4 Atk uses **X-Scissor** on **Typhlosion** | The whole damage formula |
| Premier | **Type ID** | What type is **Bulbasaur**? | Pick its one or two types out of all 18 |
| Timer | **Dex ID** | Which Pokémon takes 4× from Rock, 2× from Water and nothing from Ground? | A whole defensive spread, read backwards |
| Luxury | **High Roll** | Draft 6 hidden base stats | Beat Blastoise (530) up to Arceus (720) |
| Dive | **Low Roll** | Draft 6 hidden base stats | Stay under Pikachu (320) down to Magikarp (200) |

Easy offers the four results a single type can produce. Medium, Hard and Ultra
offer all six — 4×, 2×, 1×, ½×, ¼× and 0× — because two types multiply, and
because Hard and Ultra hide the typing, so a narrower list would leak the
answer. After each one the result panel shows the arithmetic, e.g.
`Fire → Grass 2× · Poison 1× = 2×`, so a wrong answer explains itself.

Hard, Ultra, Master, Type ID and Dex ID draw from every generation by default;
the pool selector on the home screen narrows them. Moves are cumulative up to the newest
generation you pick, since a player who knows gen III knows every move up to it.

Moves whose type is not a property of the move are left out entirely — Hidden
Power takes its type from the user's IVs, Judgment from a held Plate, Tera Blast
from a Terastal type, Weather Ball from the weather. Ultra asks you to infer the
type from the name, so a move with no knowable type is unanswerable rather than
hard.

### Master mode

A full damage calculation, answered on a slider: how much of the defender's HP
does this take? You are graded on how close you get — within 3 points is *spot
on*, within 10 keeps the streak alive.

The move's **base power is not shown** — knowing that Thunderbolt is 90 is part
of the question at this rung. The damage class is, because which defence applies
is a separate thing to know. Both appear in the breakdown afterwards, alongside
the stats, STAB and type multiplier, so the arithmetic can be traced back.

The attacker only ever uses a move it can actually learn, and both sides show
one of their real abilities, which the calculation respects: **Levitate really
does zero an Earthquake**, Thick Fat really does soften a Fire move, Wonder
Guard really does stop everything that is not super effective. Most draws are
no-ops, which is the point — you have to check.

Everything else is pinned so one question has one answer: level 50, 31 IVs, no
EVs, neutral nature, the average damage roll, and no items, weather or screens.
Abilities that depend on any of those — Guts, Chlorophyll, Sheer Force — are
deliberately not modelled; `js/damage.js` says why next to the list.

### Dex ID

The type chart read backwards: the whole defensive spread is on screen — what
hits for 4×, 2×, ½×, ¼× and nothing at all — and four Pokémon are offered, one
of which has it.

**Abilities count, and the ability is not shown.** About one spread in three has
been bent by one: Levitate turns a Ground weakness into an immunity, Thick Fat
halves Fire and Ice, Dry Skin absorbs Water and makes Fire *worse*, Solid Rock
blunts a 4× hit to 3×, and Wonder Guard leaves only the super-effective rows
standing. Naming the ability would hand over the answer, so the odd row is the
clue instead: something here is immune to Ground and none of the four is Flying,
so which of them can hold the ability that does that?

The three wrong answers are checked against every ability *they* can have too,
not just the chart — otherwise a Ground immunity would leave both a Flying type
and a Levitate holder correct, and only one of them would score. The result
panel names the ability and the rows it moved.

Only abilities that key on the attacking type can appear in a spread. Fur Coat
and Ice Scales key on the move's damage class and Multiscale halves everything
alike, so none of them change what a spread says about any one type.
`defensiveProfile` in `js/damage.js` says so next to the rules it does apply.

Questions are not sampled uniformly. Random matchups pile up around "a third of
a health bar", so Master picks a damage bracket first and searches for a matchup
that lands in it. The slider is worth reading in full. Dex ID does the same with
abilities: only about one species in seven has one that bends its spread, so it
picks whether this is an ability question before it picks the Pokémon.

The streak counts correct answers in a row and resets on a miss. Your best
streak per mode is kept in `localStorage`, which is per-browser and never
leaves it.

**Keyboard:** `1`–`6` answer, `Enter` moves to the next question, `Esc` goes
back to the mode list.

## How it is built

No framework, no build step, no dependencies. `app/` is served as-is by nginx:

```
app/
  index.html      every screen, toggled with [hidden]
  styles.css      dark theme; the 18 type colours are CSS custom properties
  js/types.js     the generation VI+ type chart and the multiplier maths
  js/damage.js    the damage formula, stat stages and the modelled abilities
  js/data.js      the datasets, the generation filter, repeat-avoiding picks
  js/quiz.js      question generation per mode
  js/daily.js     PST daily rollover, deterministic PRNG, collective scoring & sharing
  js/balls.js     the nine Poké Ball icons, as inline SVG
  js/app.js       state, rendering and input
  data/
    pokemon.json    1025 Pokémon — types, base stats, abilities
    moves.json      532 damaging moves with a fixed type and a fixed, single-hit power
    learnsets.json  which of those each Pokémon can learn
  sprites/        1025 96×96 PNGs, rendered pixelated
```

`moves.json` and `learnsets.json` are fetched only when Ultra or Master starts —
learnsets alone are three times the size of everything the first four modes
need.

Questions do not sample attacking types uniformly: that makes about 60% of them
neutral, which teaches very little. `quiz.js` picks a *result* first and then an
attacking type that produces it, so resistances and immunities come up often
enough to be worth learning. Master does the same thing with damage brackets.

## Running it

```bash
docker compose up -d          # nginx serving app/ on the traefik proxy network
docker compose run --rm test  # 57 logic tests, in node:22-alpine
python3 tools/build-dataset.py --sprites   # rebuild the Pokémon data
```

Deployment specifics — the reverse proxy wiring, TLS, DNS and the host it runs
on — are deliberately kept out of this repo; they live with the infrastructure
that owns them.

## License

Copyright © 2026 Kenny Wibowo.

PokéType is free software: you can redistribute it and/or modify it under the
terms of the **GNU Affero General Public License** as published by the Free
Software Foundation, either version 3 of the License or (at your option) any
later version — the full text is in [`LICENSE`](./LICENSE). It is distributed in
the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the
implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. Source
files carry an `SPDX-License-Identifier: AGPL-3.0-or-later` line to say so per
file.

The Affero clause is the point for something that lives on the web: section 13
extends the obligation to people who only ever *use* a hosted copy over a
network, not just to those who receive the code. Anyone running a modified
PokéType as a service has to offer its users that modified source. The footer
links back to this repository, so the deployment at `poketype.wibow.io` meets
that itself.

That covers the code only. `app/sprites/` and `app/data/pokemon.json` are
Pokémon sprites and species data sourced from [PokéAPI](https://pokeapi.co);
Pokémon and its names, sprites and type chart are trademarks of Nintendo,
Creatures Inc. and GAME FREAK Inc. This is an unofficial fan project, not
affiliated with or endorsed by any of them.
