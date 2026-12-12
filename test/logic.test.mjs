// SPDX-License-Identifier: AGPL-3.0-or-later
// Runs on node:22-alpine with no dependencies:
//   docker compose run --rm test
// Covers the type chart, the dataset, and the question generator. The DOM
// layer is checked only for wiring (every id app.js looks up exists in the
// HTML), which is the failure that silently produces a blank screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { access } from 'node:fs/promises';

const APP = new URL('../app/', import.meta.url);

// balls.js reaches for document.createElementNS at call time, not import time.
// Only ballLabel is exercised here; the drawing itself is checked in a browser.
globalThis.document = undefined;

// data.js fetches a relative URL; serve it off disk so the module works here.
globalThis.fetch = async (path) => {
  const body = await readFile(new URL(path, APP), 'utf8');
  return { ok: true, status: 200, json: async () => JSON.parse(body) };
};

const { TYPES, against, multiplier, verdictOf, formatMultiplier } = await import('../app/js/types.js');
const { loadPokemon, loadMoves, loadLearnsets, pool, movePool, pickFresh, learnsetOf } =
  await import('../app/js/data.js');
const {
  nextQuestion, sameTypes, gradeGuess, MODES, DEXID_OPTIONS,
  DUAL_TYPE_MULTIPLIERS, SINGLE_TYPE_MULTIPLIERS,
  STAT_SLOTS, STAT_TIERS, isStatDraftMode, pickStatSlot, evaluateStatDraft, rankStatPick,
} = await import('../app/js/quiz.js');
const {
  calculate, statAt, boostMultiplier, LEVEL,
  defensiveProfile, profileKey, profileAbilities, couldShowProfile,
} = await import('../app/js/damage.js');
const { pokeball, ballLabel } = await import('../app/js/balls.js');
const {
  DAILY_GAMES, DAILY_EFFECTIVENESS_MODES,
  pstDateKey, dailyNumber, formatDailyDate, msUntilNextPstMidnight, formatCountdown,
  normalizeGens, gensKey, formatGensLabel, parseGensParam, shareUrl,
  buildDailyEffectiveness, buildDailyStatDraft, replayDailyStatDraft,
  scoreEffectivenessTurn, summarizeEffectiveness, summarizeStatDraft,
  formatEffectivenessShare, formatStatDraftShare, formatCombinedDailyShare, clearedTiers,
} = await import('../app/js/daily.js');

const all = await loadPokemon();
const moves = await loadMoves();
const learnsets = await loadLearnsets();
const byName = (name) => all.find((p) => p.name === name);
const moveNamed = (name) => moves.find((m) => m.name === name);

/* ------------------------------------------------------------- type chart */

test('single-type matchups match the published chart', () => {
  assert.equal(against('fire', 'grass'), 2);
  assert.equal(against('fire', 'water'), 0.5);
  assert.equal(against('fire', 'normal'), 1);
  assert.equal(against('ground', 'flying'), 0);
  assert.equal(against('ghost', 'normal'), 0);
  assert.equal(against('normal', 'ghost'), 0);
  assert.equal(against('dragon', 'fairy'), 0);
  assert.equal(against('psychic', 'dark'), 0);
  assert.equal(against('fighting', 'ghost'), 0);
  assert.equal(against('poison', 'steel'), 0);
  assert.equal(against('electric', 'ground'), 0);
});

test('every attacking type has a row and the chart is 18x18', () => {
  assert.equal(TYPES.length, 18);
  for (const a of TYPES) {
    for (const d of TYPES) assert.equal(typeof against(a, d), 'number', `${a}->${d}`);
  }
});

test('dual types multiply, including to 4x and 0.25x', () => {
  assert.equal(multiplier('ice', ['dragon', 'flying']), 4);       // Dragonite
  assert.equal(multiplier('rock', ['fire', 'flying']), 4);        // Charizard
  assert.equal(multiplier('grass', ['fire', 'flying']), 0.25);    // Charizard
  assert.equal(multiplier('fighting', ['psychic', 'fairy']), 0.25);
  assert.equal(multiplier('normal', ['grass', 'poison']), 1);     // Bulbasaur
});

test('an immunity beats any amount of weakness', () => {
  // Gliscor is Ground/Flying: Ice is 2x on Ground but Flying is immune to Ground,
  // not to Ice - so check a real zero instead.
  assert.equal(multiplier('electric', ['ground', 'flying']), 0);  // Gliscor
  assert.equal(multiplier('ground', ['rock', 'flying']), 0);      // Aerodactyl
  assert.equal(multiplier('fighting', ['ghost', 'dark']), 0);     // Spiritomb
});

test('verdicts and formatting', () => {
  assert.equal(verdictOf(0), 'immune');
  assert.equal(verdictOf(0.25), 'resisted');
  assert.equal(verdictOf(0.5), 'resisted');
  assert.equal(verdictOf(1), 'neutral');
  assert.equal(verdictOf(2), 'super');
  assert.equal(verdictOf(4), 'super');
  assert.equal(formatMultiplier(0.25), '0.25×');
  assert.equal(formatMultiplier(1), '1×');
  assert.equal(formatMultiplier(4), '4×');
  // An ability can land a spread between the chart's own values, and a
  // rounded multiplier there would be a wrong answer, not a tidier one.
  assert.equal(formatMultiplier(1.5), '1.5×');
  assert.equal(formatMultiplier(1.25), '1.25×');
  assert.equal(formatMultiplier(0.3125), '0.3125×');
});

/* ----------------------------------------------------------------- dataset */

test('the dataset is the 1025 default forms of gens I-IX', () => {
  assert.equal(all.length, 1025);
  assert.deepEqual(all.map((p) => p.id), Array.from({ length: 1025 }, (_, i) => i + 1));
  const perGen = all.reduce((acc, p) => ((acc[p.gen] = (acc[p.gen] || 0) + 1), acc), {});
  assert.deepEqual(perGen, { 1: 151, 2: 100, 3: 135, 4: 107, 5: 156, 6: 72, 7: 88, 8: 96, 9: 120 });
});

test('every Pokemon has a name and one or two real types', () => {
  const valid = new Set(TYPES);
  for (const p of all) {
    assert.ok(p.name && p.name.length > 1, `#${p.id} name`);
    assert.ok(p.types.length === 1 || p.types.length === 2, `#${p.id} type count`);
    assert.equal(new Set(p.types).size, p.types.length, `#${p.id} duplicate type`);
    for (const t of p.types) assert.ok(valid.has(t), `#${p.id} unknown type ${t}`);
  }
});

test('a sprite exists for every Pokemon', async () => {
  await Promise.all(all.map((p) => access(new URL(`sprites/${p.id}.png`, APP))));
});

test('the generation filter narrows the pool, and empty means everything', () => {
  assert.equal(pool([]).length, 1025);
  assert.equal(pool(null).length, 1025);
  assert.equal(pool([1]).length, 151);
  assert.equal(pool([1, 2]).length, 251);
  assert.ok(pool([9]).every((p) => p.gen === 9));
});

test('pickFresh avoids immediate repeats', () => {
  const recent = [];
  const picks = Array.from({ length: 30 }, () => pickFresh(all, recent).id);
  for (let i = 1; i < picks.length; i++) assert.notEqual(picks[i], picks[i - 1]);
});

/* --------------------------------------------------------------- questions */

test('every mode produces a self-consistent question', () => {
  for (const mode of Object.keys(MODES)) {
    for (let i = 0; i < 300; i++) {
      const q = nextQuestion(mode, all, []);
      if (mode === 'typeid') {
        assert.ok(q.pokemon, 'typeid needs a Pokemon');
        assert.deepEqual(q.answer, q.pokemon.types);
        continue;
      }
      if (mode === 'dexid') {
        assert.ok(q.pokemon, 'dexid needs a Pokemon');
        assert.equal(q.answer, q.pokemon.id);
        assert.equal(q.options.length, DEXID_OPTIONS);
        assert.equal(new Set(q.options.map((p) => p.id)).size, DEXID_OPTIONS, 'a repeated option');
        assert.deepEqual(q.profile, defensiveProfile(q.pokemon, q.ability));
        if (q.ability) assert.ok(q.pokemon.abilities.includes(q.ability), `${q.ability}?`);
        // Exactly one of the four may be able to show this spread, and it has
        // to be the answer. "Able" means under any ability it can have, since
        // the one in play is not on screen - without that, a Ground immunity
        // would leave a Levitate holder and a Flying type both correct.
        const fits = q.options.filter((p) => couldShowProfile(p, profileKey(q.profile)));
        assert.deepEqual(fits.map((p) => p.name), [q.pokemon.name],
          `${fits.length} of the four fit ${q.pokemon.name}'s spread`);
        continue;
      }
      if (mode === 'master') {
        assert.ok(q.attacker && q.defender && q.move, 'master needs both sides and a move');
        assert.notEqual(q.attacker.id, q.defender.id);
        assert.equal(q.answer, Math.round(q.result.percent));
        assert.ok(q.answer >= 0 && q.answer <= 100, `answer out of range: ${q.answer}`);
        continue;
      }
      if (isStatDraftMode(mode)) {
        assert.equal(q.offered.length, STAT_SLOTS.length);
        assert.equal(new Set(q.offered.map((p) => p.id)).size, STAT_SLOTS.length, 'duplicate Pokemon in initial draw');
        assert.equal(q.picksMade, 0);
        assert.equal(q.complete, false);
        assert.equal(q.total, null);
        continue;
      }
      assert.ok(TYPES.includes(q.attacker), `${mode}: bad attacker`);
      assert.equal(q.multiplier, multiplier(q.attacker, q.defenderTypes));
      assert.equal(q.answer, q.multiplier);
      assert.equal(q.verdict, verdictOf(q.multiplier));
      assert.ok(q.options.includes(q.answer), `${mode}: ${q.answer}x is not an offered option`);
      if (mode === 'easy') {
        assert.equal(q.defenderTypes.length, 1);
        assert.deepEqual(q.options, SINGLE_TYPE_MULTIPLIERS);
      }
      if (mode === 'medium') assert.equal(q.defenderTypes.length, 2);
      if (mode === 'hard') assert.deepEqual(q.defenderTypes, q.pokemon.types);
      if (mode === 'ultra') {
        // The whole point of Ultra: a move name, and the type it implies.
        assert.ok(q.move, 'ultra needs a move');
        assert.equal(q.attacker, q.move.type);
        assert.deepEqual(q.defenderTypes, q.pokemon.types);
      }
      // Hard and Ultra hide the typing, so a mono-type defender must still
      // offer 4x and 0.25x - otherwise the options leak the answer.
      if (mode !== 'easy') assert.deepEqual(q.options, DUAL_TYPE_MULTIPLIERS);
    }
  }
});

test('medium only asks about typings a Pokemon actually has', () => {
  const real = new Set(all.filter((p) => p.types.length === 2).map((p) => p.types.join('/')));
  for (let i = 0; i < 300; i++) {
    const q = nextQuestion('medium', all, []);
    assert.ok(real.has(q.defenderTypes.join('/')), `no Pokemon is ${q.defenderTypes.join('/')}`);
  }
});

test('Pokemon-based modes respect the generation filter', () => {
  for (const mode of ['hard', 'typeid']) {
    for (let i = 0; i < 200; i++) {
      assert.equal(nextQuestion(mode, all, [1]).pokemon.gen, 1);
    }
  }
});

test('every multiplier comes up, and 1x does not dominate', () => {
  for (const mode of ['medium', 'hard', 'ultra']) {
    const counts = new Map(DUAL_TYPE_MULTIPLIERS.map((m) => [m, 0]));
    const runs = 4000;
    for (let i = 0; i < runs; i++) {
      const a = nextQuestion(mode, all, []).answer;
      counts.set(a, counts.get(a) + 1);
    }
    for (const [mult, n] of counts) {
      assert.ok(n > runs * 0.01, `${mode}: ${mult}x came up only ${n} times in ${runs}`);
    }
    assert.ok(counts.get(1) < runs * 0.45, `${mode}: 1x dominated with ${counts.get(1)}/${runs}`);
  }
});

test('type ID accepts either order', () => {
  assert.ok(sameTypes(['grass', 'poison'], ['poison', 'grass']));
  assert.ok(sameTypes(['fire'], ['fire']));
  assert.ok(!sameTypes(['fire'], ['fire', 'flying']));
  assert.ok(!sameTypes(['fire', 'flying'], ['fire', 'dragon']));
});

/* ------------------------------------------------------------- DOM wiring */

test('every element id app.js looks up exists in index.html', async () => {
  const html = await readFile(new URL('index.html', APP), 'utf8');
  const js = await readFile(new URL('js/app.js', APP), 'utf8');
  const ids = new Set(html.match(/id="([\w-]+)"/g)?.map((m) => m.slice(4, -1)));
  const looked = [...js.matchAll(/\bel\('([\w-]+)'\)/g)].map((m) => m[1]);
  assert.ok(looked.length > 10, 'expected app.js to look up ids');
  for (const id of looked) {
    // "check" is created by renderTypeGrid at runtime, not present in the HTML.
    if (id === 'check') continue;
    assert.ok(ids.has(id), `app.js reads #${id}, which index.html does not define`);
  }
});

test('Master asks without showing the base power, and reveals it after', async () => {
  const js = await readFile(new URL('../app/js/app.js', import.meta.url), 'utf8');
  const meta = js.split('\n').find((line) => line.includes('class="move-meta"'));
  assert.ok(meta, 'expected a move-meta line in askMaster');
  assert.ok(!/BP/.test(meta), 'the Master question must not print the move\'s base power');
  // It still has to appear in the explanation, or the arithmetic cannot be
  // followed back from the answer.
  const detail = js.slice(js.indexOf('function answerSlider'));
  assert.ok(/BP`/.test(detail), 'the result breakdown must still show the base power');
});

test('every source file carries the licence it is actually under', async () => {
  const expected = 'SPDX-License-Identifier: AGPL-3.0-or-later';
  const files = [
    'app/index.html', 'app/styles.css', 'nginx.conf', 'tools/build-dataset.py',
    'app/js/app.js', 'app/js/types.js', 'app/js/data.js', 'app/js/quiz.js',
    'app/js/damage.js', 'app/js/balls.js', 'app/js/daily.js',
  ];
  for (const file of files) {
    const text = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.ok(text.includes(expected), `${file} is missing its SPDX line`);
  }
  const licence = await readFile(new URL('../LICENSE', import.meta.url), 'utf8');
  assert.ok(licence.includes('GNU AFFERO GENERAL PUBLIC LICENSE'),
    'LICENSE must be the AGPL text the SPDX lines claim');
});

test('the running app offers its source, as AGPL section 13 requires', async () => {
  // The obligation this licence adds over the GPL only bites for a hosted
  // copy, so it has to be discharged by the page itself, not just the repo.
  const html = await readFile(new URL('../app/index.html', import.meta.url), 'utf8');
  assert.match(html, /<footer[\s\S]*github\.com\/KennyWibowo\/PokeType[\s\S]*<\/footer>/,
    'the footer must link to the source');
});

test('the datasets are never served as immutable', async () => {
  // They are bind-mounted and rewritten in place at fixed URLs. Caching them
  // hard pairs a stale pokemon.json with fresh JS, which is exactly how Master
  // mode broke on 2026-09-11. Sprites are the opposite case and may stay
  // immutable: a sprite for a dex number never changes.
  const conf = await readFile(new URL('../nginx.conf', import.meta.url), 'utf8');
  const dataBlock = conf.slice(conf.indexOf('location ~* ^/data/'));
  const body = dataBlock.slice(0, dataBlock.indexOf('}'));
  assert.ok(!/immutable/.test(body), 'the /data/ location must not be immutable');
  assert.ok(/no-cache/.test(body), 'the /data/ location must revalidate');
  assert.ok(!/\^\/\(sprites\|data\)/.test(conf), 'sprites and data must not share a cache rule');
});

test('every dataset fetch is version-stamped', async () => {
  // The only thing that reaches past a cache entry already stored as
  // immutable is a different URL.
  const data = await readFile(new URL('../app/js/data.js', import.meta.url), 'utf8');
  assert.ok(/DATA_VERSION\s*=\s*\d+/.test(data), 'data.js needs a DATA_VERSION');
  assert.ok(/fetch\(`data\/\$\{file\}\?v=\$\{DATA_VERSION\}`\)/.test(data),
    'loadJSON must append the version to every dataset URL');
});

test('every type used by the UI has a colour in the stylesheet', async () => {
  const css = await readFile(new URL('styles.css', APP), 'utf8');
  for (const t of [...TYPES, 'unknown']) {
    assert.ok(css.includes(`.type-${t}`), `styles.css has no .type-${t}`);
  }
});


/* ---------------------------------------------------------- damage & master */

test('the damage formula reproduces a known calculation', () => {
  // Charizard (Sp. Atk base 109) Flamethrower into Blastoise (Sp. Def 105,
  // HP 79) at level 50: 129 Sp. Atk against 125 Sp. Def, 154 HP, STAB 1.5x
  // and Fire resisted by Water.
  const r = calculate(byName('Charizard'), moveNamed('Flamethrower'), byName('Blastoise'));
  assert.equal(r.attackStat, 129);
  assert.equal(r.defenseStat, 125);
  assert.equal(r.hp, 154);
  assert.equal(r.stab, 1.5);
  assert.equal(r.effectiveness, 0.5);
  assert.equal(r.damage, 28);
  assert.ok(Math.abs(r.percent - 18.18) < 0.01, `percent was ${r.percent}`);
});

test('a 4x hit lands where a damage calculator puts it', () => {
  // Pikachu Thunderbolt into Gyarados: Water/Flying, so Electric is 4x.
  const r = calculate(byName('Pikachu'), moveNamed('Thunderbolt'), byName('Gyarados'));
  assert.equal(r.effectiveness, 4);
  assert.equal(r.damage, 136);
  assert.equal(r.hp, 170);
});

test('stat stages scale the attack, and saturate the way the games do', () => {
  assert.equal(boostMultiplier(0), 1);
  assert.equal(boostMultiplier(1), 1.5);
  assert.equal(boostMultiplier(2), 2);
  assert.equal(boostMultiplier(6), 4);
  assert.equal(boostMultiplier(-1), 2 / 3);
  assert.equal(boostMultiplier(-2), 0.5);

  const flat = calculate(byName('Charizard'), moveNamed('Flamethrower'), byName('Blastoise'), 0);
  const boosted = calculate(byName('Charizard'), moveNamed('Flamethrower'), byName('Blastoise'), 2);
  assert.equal(boosted.attackStat, flat.attackStat * 2);
  assert.ok(boosted.damage > flat.damage);
});

test('HP and other stats use their separate level-50 formulas', () => {
  assert.equal(statAt(105, true), 180);   // HP adds the level and 10 on top
  assert.equal(statAt(105), 125);        // everything else adds a flat 5
  assert.equal(statAt(255, true), 330);  // Blissey
  assert.equal(statAt(45, true), 120);   // Bulbasaur
  assert.equal(LEVEL, 50);
});

/* -------------------------------------------------------------- abilities */

test('Levitate makes a Ground move do nothing at all', () => {
  const bronzong = byName('Bronzong');
  const earthquake = moveNamed('Earthquake');
  assert.ok(bronzong.abilities.includes('Levitate'));

  const grounded = calculate(byName('Machamp'), earthquake, bronzong, 0,
    { attacker: 'Guts', defender: 'Heatproof' });
  assert.ok(grounded.damage > 0, 'control: Earthquake should hurt without Levitate');

  const levitating = calculate(byName('Machamp'), earthquake, bronzong, 0,
    { attacker: 'Guts', defender: 'Levitate' });
  assert.equal(levitating.effectiveness, 0);
  assert.equal(levitating.damage, 0);
  assert.ok(levitating.notes.some((n) => n.includes('Levitate')));
});

test('the other absorbing abilities zero their own type', () => {
  const cases = [
    ['Flash Fire', 'Flamethrower'],
    ['Water Absorb', 'Surf'],
    ['Volt Absorb', 'Thunderbolt'],
    ['Sap Sipper', 'Energy Ball'],
    ['Storm Drain', 'Surf'],
    ['Lightning Rod', 'Thunderbolt'],
    ['Motor Drive', 'Thunderbolt'],
    ['Earth Eater', 'Earthquake'],
    ['Well-Baked Body', 'Flamethrower'],
  ];
  for (const [ability, moveName] of cases) {
    const r = calculate(byName('Mew'), moveNamed(moveName), byName('Snorlax'), 0, { defender: ability });
    assert.equal(r.damage, 0, `${ability} did not absorb ${moveName}`);
  }
});

test('damage-scaling abilities move the number in the right direction', () => {
  const plain = (atk, def) =>
    calculate(byName('Charizard'), moveNamed('Flamethrower'), byName('Snorlax'), 0,
      { attacker: atk, defender: def }).damage;

  const baseline = plain('Blaze', 'Immunity');
  assert.ok(plain('Blaze', 'Thick Fat') < baseline, 'Thick Fat should soften Fire');
  assert.ok(plain('Blaze', 'Heatproof') < baseline, 'Heatproof should soften Fire');
  assert.ok(plain('Blaze', 'Dry Skin') > baseline, 'Dry Skin should worsen Fire');
  assert.ok(plain('Adaptability', 'Immunity') > baseline, 'Adaptability should raise STAB');
  assert.ok(plain('Blaze', 'Multiscale') < baseline, 'Multiscale should halve at full HP');
  assert.ok(plain('Blaze', 'Ice Scales') < baseline, 'Ice Scales should halve a special hit');

  // Blaze itself must NOT fire: the attacker is at full HP.
  assert.equal(plain('Blaze', 'Immunity'), plain('Torrent', 'Immunity'));
});

test('Wonder Guard lets only super-effective moves through', () => {
  const shedinja = byName('Shedinja');
  const neutral = calculate(byName('Mew'), moveNamed('Psychic'), shedinja, 0, { defender: 'Wonder Guard' });
  assert.equal(neutral.damage, 0);
  const superEffective = calculate(byName('Mew'), moveNamed('Shadow Ball'), shedinja, 0, { defender: 'Wonder Guard' });
  assert.ok(superEffective.damage > 0, 'Ghost is super effective on Bug/Ghost');
});

test('Technician boosts weak moves only', () => {
  const weak = moveNamed('Bullet Punch');       // 40 BP
  const strong = moveNamed('Close Combat');     // 120 BP
  const a = byName('Scizor'), d = byName('Snorlax');
  assert.ok(calculate(a, weak, d, 0, { attacker: 'Technician' }).power > weak.power);
  assert.equal(calculate(a, strong, d, 0, { attacker: 'Technician' }).power, strong.power);
});

test('every Pokemon has at least one ability to draw', () => {
  for (const p of all) {
    assert.ok(p.abilities.length >= 1, `#${p.id} ${p.name} has no abilities`);
  }
});

/* ------------------------------------------------------ defensive spreads */

test('a spread is the type chart itself until an ability bends it', () => {
  const charizard = byName('Charizard');           // Fire/Flying
  const spread = defensiveProfile(charizard);
  for (const t of TYPES) assert.equal(spread[t], multiplier(t, charizard.types), t);
  assert.equal(spread.rock, 4);
  assert.equal(spread.grass, 0.25);
  assert.equal(spread.ground, 0);

  // Blaze and Solar Power both key on things this quiz does not model, so
  // neither moves a row and neither is ever drawn for the mode.
  for (const ability of charizard.abilities) {
    assert.deepEqual(defensiveProfile(charizard, ability), spread, ability);
  }
  assert.deepEqual(profileAbilities(charizard), []);
});

test('the abilities that bend a spread bend the rows they should', () => {
  const bronzong = byName('Bronzong');             // Steel/Psychic
  assert.equal(defensiveProfile(bronzong).ground, 2);
  assert.equal(defensiveProfile(bronzong, 'Levitate').ground, 0);
  assert.equal(defensiveProfile(bronzong, 'Heatproof').fire, 1);   // Steel takes 2x
  assert.deepEqual(profileAbilities(bronzong).sort(), ['Heatproof', 'Levitate']);

  const shedinja = byName('Shedinja');             // Bug/Ghost
  const guarded = defensiveProfile(shedinja, 'Wonder Guard');
  for (const t of TYPES) {
    const chart = multiplier(t, shedinja.types);
    assert.equal(guarded[t], chart > 1 ? chart : 0, `Wonder Guard vs ${t}`);
  }

  const snorlax = byName('Snorlax');
  assert.equal(defensiveProfile(snorlax, 'Thick Fat').fire, 0.5);
  assert.equal(defensiveProfile(snorlax, 'Thick Fat').ice, 0.5);
  assert.equal(defensiveProfile(snorlax, 'Thick Fat').fighting, 2, 'Thick Fat is not a blanket');

  // Dry Skin cuts both ways, and both halves have to show.
  const paras = byName('Paras');                   // Bug/Grass, so Fire is 4x
  const dry = defensiveProfile(paras, 'Dry Skin');
  assert.equal(dry.water, 0);
  assert.equal(dry.fire, 5);

  // Solid Rock only touches what the chart made super effective - and Rhyperior
  // is Ground, so Lightning Rod has nothing left to absorb and is not a bender.
  const rhyperior = byName('Rhyperior');
  const blunted = defensiveProfile(rhyperior, 'Solid Rock');
  assert.equal(blunted.water, 3);                  // 4x, blunted by a quarter
  assert.equal(blunted.ground, 1.5);               // 2x, likewise blunted
  assert.equal(blunted.electric, 0);
  assert.equal(blunted.psychic, 1, 'a neutral row must not move');
  assert.ok(profileAbilities(rhyperior).includes('Solid Rock'));
  assert.ok(!profileAbilities(rhyperior).includes('Lightning Rod'),
    'Ground is already immune to Electric, so Lightning Rod changes nothing');
});

test('a spread says the same about each type as the damage formula does', () => {
  // The strongest move of each type, so nothing rounds down to zero on its own.
  const strongest = new Map(TYPES.map((t) => [t,
    moves.filter((m) => m.type === t).sort((a, b) => b.power - a.power)[0]]));
  const attacker = byName('Mew');
  const cases = [
    [byName('Bronzong'), 'Levitate'],
    [byName('Shedinja'), 'Wonder Guard'],
    [byName('Snorlax'), 'Thick Fat'],
    [byName('Paras'), 'Dry Skin'],
    [byName('Rhyperior'), 'Solid Rock'],
    [byName('Necrozma'), 'Prism Armor'],
  ];

  for (const [defender, ability] of cases) {
    const chart = defensiveProfile(defender);
    const bent = defensiveProfile(defender, ability);
    for (const type of TYPES) {
      const move = strongest.get(type);
      // Immunity is the only ability the attacker side of the pair can have
      // without changing anything - it does nothing to a damaging move here.
      const plain = calculate(attacker, move, defender, 0, { defender: 'Immunity' }).damage;
      const withIt = calculate(attacker, move, defender, 0, { defender: ability }).damage;
      const label = `${ability} vs ${move.name}`;
      if (bent[type] === chart[type]) assert.equal(withIt, plain, label);
      else if (bent[type] < chart[type]) assert.ok(withIt < plain, label);
      else assert.ok(withIt > plain, label);
    }
  }
});

/* ------------------------------------------------------------------ dex ID */

test('dex ID hides the Pokemon and offers four to choose from', () => {
  for (let i = 0; i < 200; i++) {
    const q = nextQuestion('dexid', all, []);
    assert.equal(q.mode, 'dexid');
    assert.equal(Object.keys(q.profile).length, TYPES.length, 'every type needs a row');
    assert.ok(q.options.some((p) => p.id === q.answer), 'the answer must be on offer');
  }
});

test('dex ID mostly drills the chart, but bends a spread often enough to learn', () => {
  // Only about one species in seven has an ability that moves a row, so a
  // uniform draw would bend about 4% of spreads. The generator picks the kind
  // of question first, the way Master picks a damage bracket first.
  const runs = 400;
  let bent = 0;
  for (let i = 0; i < runs; i++) if (nextQuestion('dexid', all, []).ability) bent++;
  assert.ok(bent > runs * 0.15, `an ability bent only ${bent} of ${runs} spreads`);
  assert.ok(bent < runs * 0.45, `an ability bent ${bent} of ${runs} spreads`);
});

test('dex ID respects the generation filter, answer and distractors alike', () => {
  for (let i = 0; i < 150; i++) {
    const q = nextQuestion('dexid', all, [1]);
    assert.equal(q.pokemon.gen, 1);
    for (const option of q.options) assert.equal(option.gen, 1, option.name);
  }
});

/* ------------------------------------------------------------------ master */

test('master only pairs an attacker with a move it can learn', () => {
  for (let i = 0; i < 400; i++) {
    const q = nextQuestion('master', all, []);
    assert.ok(learnsetOf(q.attacker.id).includes(q.move.id),
      `${q.attacker.name} cannot learn ${q.move.name}`);
    assert.ok(q.attacker.abilities.includes(q.abilities.attacker));
    assert.ok(q.defender.abilities.includes(q.abilities.defender));
  }
});

test('master answers spread across the whole slider, not just the low end', () => {
  const buckets = new Array(8).fill(0);
  const runs = 1200;
  for (let i = 0; i < runs; i++) {
    const q = nextQuestion('master', all, []);
    buckets[Math.min(7, Math.floor(q.answer / 12.5))]++;
  }
  // Uniform would be 150 each. Anything above half that is an even-enough
  // spread; the point is that no bracket is effectively unreachable and the
  // top one is not a dumping ground for every KO.
  buckets.forEach((n, i) => {
    assert.ok(n > runs / 8 / 2, `bucket ${i} (${i * 12.5}-${(i + 1) * 12.5}%) got only ${n}/${runs}`);
  });
});

test('master respects the generation filter on both sides', () => {
  for (let i = 0; i < 120; i++) {
    const q = nextQuestion('master', all, [1]);
    assert.equal(q.attacker.gen, 1);
    assert.equal(q.defender.gen, 1);
    assert.ok(q.move.gen <= 1, `${q.move.name} is a gen ${q.move.gen} move`);
  }
});

test('grading is by distance, and the streak needs 10 points or better', () => {
  assert.deepEqual(gradeGuess(50, 50), { delta: 0, label: 'Spot on', correct: true });
  assert.equal(gradeGuess(45, 50).label, 'Very close');
  assert.equal(gradeGuess(41, 50).label, 'Close enough');
  assert.equal(gradeGuess(30, 50).correct, false);
  assert.equal(gradeGuess(60, 50).delta, 10);
  assert.equal(gradeGuess(61, 50).correct, false);
});

/* ----------------------------------------------------------------- polish */

/* -------------------------------------------------------------- stat draft */

test('stat draft tiers match real Pokemon and BSTs in the dataset', () => {
  for (const mode of ['stathigh', 'statlow']) {
    const tiers = STAT_TIERS[mode];
    assert.equal(tiers.length, 4);
    for (const t of tiers) {
      const p = all.find((x) => x.id === t.pokemonId);
      assert.ok(p, `${mode} tier ${t.id} references missing #${t.pokemonId}`);
      assert.equal(p.name, t.name);
      const actualBst = p.stats.reduce((a, b) => a + b, 0);
      assert.equal(actualBst, t.bst, `${t.name} BST mismatch`);
    }
  }
  // High tiers strictly ascend; low tiers strictly descend.
  for (let i = 1; i < 4; i++) {
    assert.ok(STAT_TIERS.stathigh[i].bst > STAT_TIERS.stathigh[i - 1].bst);
    assert.ok(STAT_TIERS.statlow[i].bst < STAT_TIERS.statlow[i - 1].bst);
  }
});

test('stat draft keeps all 6 Pokemon unique, hides total until pick 6, and rerolls open slots', () => {
  for (const mode of ['stathigh', 'statlow']) {
    for (let run = 0; run < 100; run++) {
      let draft = nextQuestion(mode, all, []);
      const order = [2, 0, 5, 1, 4, 3];
      for (let step = 0; step < 6; step++) {
        const slot = order[step];
        const chosen = draft.offered[slot];
        draft = pickStatSlot(draft, slot);
        assert.equal(draft.picksMade, step + 1);
        assert.equal(draft.locked[slot].id, chosen.id);
        assert.equal(new Set(draft.offered.map((p) => p.id)).size, 6, 'all 6 slots must be unique');
        if (step < 5) {
          assert.equal(draft.complete, false);
          assert.equal(draft.total, null, 'total must stay hidden before pick 6');
        } else {
          assert.equal(draft.complete, true);
          const expected = draft.locked.reduce((s, p, i) => s + p.stats[i], 0);
          assert.equal(draft.total, expected);
        }
      }
      // Picking again after completion or on an already-locked slot is a no-op.
      assert.equal(pickStatSlot(draft, 0), draft);
    }
  }
});

test('stat draft respects the generation filter across every reroll', () => {
  for (const mode of ['stathigh', 'statlow']) {
    for (let run = 0; run < 40; run++) {
      let draft = nextQuestion(mode, all, [1]);
      for (let slot = 0; slot < 6; slot++) {
        for (const p of draft.offered) assert.equal(p.gen, 1, `${p.name} is gen ${p.gen}`);
        draft = pickStatSlot(draft, slot);
      }
    }
  }
});

test('stat draft grading enforces strict > for high and strict < for low', () => {
  const mk = (mode, total) => ({
    mode,
    direction: mode === 'stathigh' ? 'high' : 'low',
    total,
    locked: [],
  });
  // High: Arceus = 720 -> 720 loses (tie), 721 wins.
  assert.equal(evaluateStatDraft(mk('stathigh', 720), 'extreme').won, false);
  assert.equal(evaluateStatDraft(mk('stathigh', 720), 'extreme').margin, 0);
  assert.equal(evaluateStatDraft(mk('stathigh', 721), 'extreme').won, true);
  assert.equal(evaluateStatDraft(mk('stathigh', 721), 'easy').bestTierBeat.id, 'extreme');
  assert.equal(evaluateStatDraft(mk('stathigh', 500), 'easy').bestTierBeat, null);

  // Low: Magikarp = 200 -> 200 loses (tie), 199 wins.
  assert.equal(evaluateStatDraft(mk('statlow', 200), 'extreme').won, false);
  assert.equal(evaluateStatDraft(mk('statlow', 200), 'extreme').margin, 0);
  assert.equal(evaluateStatDraft(mk('statlow', 199), 'extreme').won, true);
  assert.equal(evaluateStatDraft(mk('statlow', 199), 'easy').bestTierBeat.id, 'extreme');
  assert.equal(evaluateStatDraft(mk('statlow', 400), 'easy').bestTierBeat, null);
});

test('rankStatPick ranks every pick against that round\'s offered options, including ties', () => {
  for (const mode of ['stathigh', 'statlow']) {
    let draft = nextQuestion(mode, all, []);
    const order = [3, 0, 5, 1, 4, 2];
    for (let step = 0; step < 6; step++) {
      draft = pickStatSlot(draft, order[step]);
    }
    for (let step = 0; step < 6; step++) {
      const slot = order[step];
      const info = rankStatPick(draft, slot);
      assert.ok(info);
      assert.equal(info.pickNumber, step + 1);
      assert.equal(info.totalOptions, 6 - step);
      assert.equal(info.ranked.length, 6 - step);
      assert.equal(info.chosen.slotIndex, slot);
      assert.equal(info.chosen.isChosen, true);
      assert.ok(info.rank >= 1 && info.rank <= 6 - step);
      assert.ok(info.diffFromBest >= 0);
      // Sorted in the right direction for the mode.
      for (let i = 1; i < info.ranked.length; i++) {
        if (mode === 'stathigh') assert.ok(info.ranked[i - 1].value >= info.ranked[i].value);
        else assert.ok(info.ranked[i - 1].value <= info.ranked[i].value);
      }
    }
  }

  // Competition ranking with ties: two tied for #1 -> next is #3.
  const synthetic = {
    mode: 'stathigh',
    direction: 'high',
    history: [{
      pickNumber: 1,
      chosenSlot: 2,
      options: [
        { slotIndex: 0, pokemon: byName('Mew'), value: 100 },
        { slotIndex: 1, pokemon: byName('Arceus'), value: 120 },
        { slotIndex: 2, pokemon: byName('Dragonite'), value: 100 },
        { slotIndex: 3, pokemon: byName('Ditto'), value: 48 },
      ],
    }],
  };
  const rHigh = rankStatPick(synthetic, 2);
  assert.deepEqual(rHigh.ranked.map((o) => o.rank), [1, 2, 2, 4]);
  assert.equal(rHigh.rank, 2);
  assert.equal(rHigh.diffFromBest, 20);

  // Low mode reverses the ranking order and puts the lowest stat at #1.
  const rLow = rankStatPick({ ...synthetic, mode: 'statlow', direction: 'low' }, 2);
  assert.deepEqual(rLow.ranked.map((o) => o.rank), [1, 2, 2, 4]);
  assert.equal(rLow.best.pokemon.name, 'Ditto');
  assert.equal(rLow.rank, 2);
  assert.equal(rLow.diffFromBest, 52);
});

/* ----------------------------------------------------------------- polish */

test('every mode names a Pokeball that balls.js knows how to draw', () => {
  for (const [key, mode] of Object.entries(MODES)) {
    assert.ok(mode.ball, `${key} has no ball`);
    assert.ok(ballLabel(mode.ball), `${key} names an unknown ball: ${mode.ball}`);
  }
  const used = Object.values(MODES).map((m) => m.ball);
  assert.equal(new Set(used).size, used.length, 'two modes share a ball');
});

test('movePool is cumulative up to the newest chosen generation', () => {
  assert.equal(movePool([]).length, moves.length);
  assert.ok(movePool([1]).every((m) => m.gen === 1));
  assert.ok(movePool([1]).length < movePool([3]).length);
  assert.equal(movePool([9]).length, moves.length);
});

test('no move whose type the player cannot infer is in the pool', () => {
  // Each of these is nominally Normal in the source data, but its real type
  // comes from IVs, a held item, the weather, the terrain, a form or a Tera
  // type — none of which the quiz shows. Ultra would be unanswerable and
  // Master would compute STAB against the wrong type.
  const unknowable = [
    'Hidden Power', 'Weather Ball', 'Terrain Pulse', 'Judgment', 'Techno Blast',
    'Multi-Attack', 'Ivy Cudgel', 'Revelation Dance', 'Aura Wheel', 'Raging Bull',
    'Tera Blast', 'Tera Starstorm',
  ];
  for (const name of unknowable) {
    assert.equal(moves.find((m) => m.name === name), undefined, `${name} is still in moves.json`);
  }
});

test('every move can be used by the damage formula', () => {
  for (const m of moves) {
    assert.ok(m.power > 0, `${m.name} has no power`);
    assert.ok(m.cls === 'physical' || m.cls === 'special', `${m.name} is ${m.cls}`);
    assert.ok(TYPES.includes(m.type), `${m.name} has type ${m.type}`);
  }
});

/* ------------------------------------------------------------------- daily */

test('daily rollover happens cleanly at midnight PST (UTC-8)', () => {
  const beforeMidnight = new Date('2026-12-12T07:59:59.000Z'); // 23:59:59 PST on Dec 11
  const atMidnight = new Date('2026-12-12T08:00:00.000Z');     // 00:00:00 PST on Dec 12

  assert.equal(pstDateKey(beforeMidnight), '2026-12-11');
  assert.equal(dailyNumber('2026-12-11'), 1);
  assert.equal(formatDailyDate('2026-12-11'), 'Dec 11, 2026');
  assert.equal(msUntilNextPstMidnight(beforeMidnight), 1000);
  assert.equal(formatCountdown(msUntilNextPstMidnight(beforeMidnight)), '00:00:01');

  assert.equal(pstDateKey(atMidnight), '2026-12-12');
  assert.equal(dailyNumber('2026-12-12'), 2);
  assert.equal(formatDailyDate('2026-12-12'), 'Dec 12, 2026');
  assert.equal(msUntilNextPstMidnight(atMidnight), 86_400_000);
  assert.equal(formatCountdown(msUntilNextPstMidnight(atMidnight)), '24:00:00');
});

test('generation pool normalization, labels, URL parsing and share links', () => {
  assert.deepEqual(normalizeGens([]), []);
  assert.deepEqual(normalizeGens([1, 2, 3, 4, 5, 6, 7, 8, 9]), []);
  assert.deepEqual(normalizeGens([3, 1, 3, 99, -1]), [1, 3]);

  assert.equal(gensKey([]), 'all');
  assert.equal(gensKey([1, 2, 3, 4, 5, 6, 7, 8, 9]), 'all');
  assert.equal(gensKey([3, 1]), '1,3');

  assert.equal(formatGensLabel([]), 'All Gens');
  assert.equal(formatGensLabel([1]), 'Gen I');
  assert.equal(formatGensLabel([1, 2, 3]), 'Gen I–III');
  assert.equal(formatGensLabel([1, 2, 5, 7, 8]), 'Gen I–II, V, VII–VIII');

  assert.deepEqual(parseGensParam('all'), []);
  assert.deepEqual(parseGensParam('3,1,2'), [1, 2, 3]);
  assert.equal(parseGensParam('nope'), null);
  assert.equal(parseGensParam(null), null);

  assert.equal(shareUrl('https://poketype.wibow.io/index.html?x=1#top', []), 'https://poketype.wibow.io/');
  assert.equal(shareUrl('https://poketype.wibow.io/', [1, 2, 3]), 'https://poketype.wibow.io/?gens=1,2,3');
});

test('Daily Effectiveness is deterministic per (day, gens) and isolated from Unlimited play', () => {
  const first = buildDailyEffectiveness('2026-12-11', all, []);
  // Play a bunch of unlimited questions to mutate module-level `recent` state.
  for (let i = 0; i < 40; i++) {
    for (const m of DAILY_EFFECTIVENESS_MODES) nextQuestion(m, all, []);
  }
  const second = buildDailyEffectiveness('2026-12-11', all, [1, 2, 3, 4, 5, 6, 7, 8, 9]);

  assert.deepEqual(first.questions.map((q) => q.mode), DAILY_EFFECTIVENESS_MODES);
  assert.deepEqual(first, second, 'all-9 gens and empty gens must produce identical dailies regardless of prior play');

  // Hard and Ultra should not pick the exact same defender species on the same day.
  for (let d = 1; d <= 20; d++) {
    const day = `2026-12-${String(d).padStart(2, '0')}`;
    const p = buildDailyEffectiveness(day, all, []);
    assert.notEqual(p.questions[2].pokemon.id, p.questions[3].pokemon.id, `${day} repeated Hard/Ultra species`);
  }

  // Different day -> different puzzle.
  const nextDay = buildDailyEffectiveness('2026-12-12', all, []);
  assert.notDeepEqual(
    first.questions.map((q) => [q.mode, q.answer, q.pokemon?.id, q.move?.id, q.attacker?.id ?? q.attacker]),
    nextDay.questions.map((q) => [q.mode, q.answer, q.pokemon?.id, q.move?.id, q.attacker?.id ?? q.attacker]),
  );

  // Generation filter changes the daily and restricts Hard, Ultra, Master to that gen.
  const gen1 = buildDailyEffectiveness('2026-12-11', all, [1]);
  assert.equal(gen1.gensKey, '1');
  assert.equal(gen1.questions[2].pokemon.gen, 1);
  assert.equal(gen1.questions[3].pokemon.gen, 1);
  assert.equal(gen1.questions[3].move.gen, 1);
  assert.equal(gen1.questions[4].attacker.gen, 1);
  assert.equal(gen1.questions[4].defender.gen, 1);
  assert.equal(gen1.questions[4].move.gen, 1);
});

test('Daily High Roll and Low Roll produce deterministic, order-fair 6x6 unique boards', () => {
  for (const mode of ['stathigh', 'statlow']) {
    const a = buildDailyStatDraft(mode, '2026-12-11', all, []);
    const b = buildDailyStatDraft(mode, '2026-12-11', all, []);
    assert.deepEqual(a.board.map((r) => r.map((p) => p.id)), b.board.map((r) => r.map((p) => p.id)));

    // All 36 board slots are unique Pokemon.
    const flatIds = a.board.flat().map((p) => p.id);
    assert.equal(flatIds.length, 36);
    assert.equal(new Set(flatIds).size, 36, `${mode}: duplicate Pokemon in 6x6 daily board`);

    // Order fairness: two players locking different slots on Turn 1 still see
    // the exact same Pokemon in every remaining open slot on Turn 2.
    const afterSlot0 = pickStatSlot(a, 0);
    const afterSlot5 = pickStatSlot(b, 5);
    for (const openSlot of [1, 2, 3, 4]) {
      assert.equal(afterSlot0.offered[openSlot].id, afterSlot5.offered[openSlot].id);
    }

    // Replaying picks restores identical completed draft + pick history.
    const picks = [2, 0, 5, 1, 4, 3];
    const replayed = replayDailyStatDraft(mode, '2026-12-11', all, [], picks);
    assert.equal(replayed.complete, true);
    assert.equal(replayed.history.length, 6);
    assert.equal(new Set(replayed.locked.map((p) => p.id)).size, 6);
    for (let s = 0; s < 6; s++) assert.ok(rankStatPick(replayed, s));

    // Every individual generation (including smallest, Gen VI = 72) yields 36 unique Pokemon from that gen.
    for (let gen = 1; gen <= 9; gen++) {
      const gDraft = buildDailyStatDraft(mode, '2026-12-11', all, [gen]);
      const gFlat = gDraft.board.flat();
      assert.equal(new Set(gFlat.map((p) => p.id)).size, 36);
      assert.ok(gFlat.every((p) => p.gen === gen), `${mode} gen ${gen} leaked another gen`);
    }
  }

  // High Roll and Low Roll on the same day use independent seeds.
  const high = buildDailyStatDraft('stathigh', '2026-12-11', all, []);
  const low = buildDailyStatDraft('statlow', '2026-12-11', all, []);
  assert.notDeepEqual(high.board[0].map((p) => p.id), low.board[0].map((p) => p.id));

  // Different days produce different boards.
  const highNext = buildDailyStatDraft('stathigh', '2026-12-12', all, []);
  assert.notDeepEqual(high.board[0].map((p) => p.id), highNext.board[0].map((p) => p.id));
});

test('Daily Effectiveness scoring and spoiler-free share formatting', () => {
  const puzzle = buildDailyEffectiveness('2026-12-11', all, []);
  const [easy, med, hard, ultra, master] = puzzle.questions;

  const rEasy = scoreEffectivenessTurn(easy, easy.answer);
  const rMed = scoreEffectivenessTurn(med, med.answer === 1 ? 2 : 1);
  const rHard = scoreEffectivenessTurn(hard, hard.answer);
  const rUltra = scoreEffectivenessTurn(ultra, ultra.answer);

  assert.equal(rEasy.points, 100);
  assert.equal(rEasy.emoji, '🟩');
  assert.equal(rMed.points, 0);
  assert.equal(rMed.emoji, '🟥');

  // Master scoring gradient.
  const exact = scoreEffectivenessTurn(master, master.answer);
  assert.equal(exact.points, 100);
  assert.equal(exact.emoji, '🟩');

  const off2Guess = master.answer >= 2 ? master.answer - 2 : master.answer + 2;
  const off2 = scoreEffectivenessTurn(master, off2Guess);
  assert.equal(off2.points, 94);
  assert.equal(off2.emoji, '🟩');

  const off8Guess = master.answer >= 8 ? master.answer - 8 : master.answer + 8;
  const off8 = scoreEffectivenessTurn(master, off8Guess);
  assert.equal(off8.points, 76);
  assert.equal(off8.emoji, '🟨');

  const off15Guess = master.answer >= 15 ? master.answer - 15 : master.answer + 15;
  const off15 = scoreEffectivenessTurn(master, off15Guess);
  assert.equal(off15.points, 0);
  assert.equal(off15.emoji, '🟥');

  const results = [rEasy, rMed, rHard, rUltra, off2];
  const sum = summarizeEffectiveness(results);
  assert.equal(sum.correctCount, 4);
  assert.equal(sum.totalPoints, 394);
  assert.equal(sum.grid, '🟩🟥🟩🟩🟩');

  const text = formatEffectivenessShare({
    dateKey: '2026-12-11',
    gens: [],
    results,
    url: 'https://poketype.wibow.io/',
  });
  assert.ok(text.includes('PokéType Daily #1 · Dec 11, 2026'));
  assert.ok(text.includes('Effectiveness (All Gens) — 4/5 · 394/500'));
  assert.ok(text.includes('🟩🟥🟩🟩🟩 (Master ±2%)'));
  assert.ok(text.includes('https://poketype.wibow.io/'));
  assert.ok(!text.includes(hard.pokemon.name), 'share text must not spoil Pokémon names');
  assert.ok(!text.includes(ultra.move.name), 'share text must not spoil move names');
});

test('Daily High Roll and Low Roll boss-ladder grading, pick grades, and share text', () => {
  const highDraft = replayDailyStatDraft('stathigh', '2026-12-11', all, [1], [0, 1, 2, 3, 4, 5]);
  const lowDraft = replayDailyStatDraft('statlow', '2026-12-11', all, [1], [0, 1, 2, 3, 4, 5]);
  const highSum = summarizeStatDraft(highDraft);
  const lowSum = summarizeStatDraft(lowDraft);

  assert.equal(highSum.choiceCount, 5);
  assert.equal(highSum.totalTiers, 4);
  assert.equal(highSum.clearedCount, STAT_TIERS.stathigh.filter((t) => highDraft.total > t.bst).length);
  assert.equal(highSum.pickGrades.length, 6);
  assert.equal(highSum.pickGrades[5].tier, 'final');
  assert.equal(highSum.pickGrades[5].emoji, '⬜');
  assert.equal(clearedTiers(highDraft).length, highSum.clearedCount);

  const highText = formatStatDraftShare({
    dateKey: '2026-12-11',
    gens: [1],
    draft: highDraft,
    url: 'https://poketype.wibow.io/',
  });
  assert.ok(highText.includes(`High Roll (Gen I) — ${highSum.total} BST`));
  assert.ok(highText.includes(`Bosses: ${highSum.bossGrid} (${highSum.clearedCount}/4)`));
  assert.ok(highText.includes(`Picks: ${highSum.pickGrid} (${highSum.optimalPicks}/5 optimal)`));
  assert.ok(highText.includes('https://poketype.wibow.io/?gens=1'));
  for (const p of highDraft.locked) {
    assert.ok(!highText.includes(p.name), `share text must not spoil ${p.name}`);
  }

  const lowText = formatStatDraftShare({
    dateKey: '2026-12-11',
    gens: [1],
    draft: lowDraft,
    url: 'https://poketype.wibow.io/',
  });
  assert.ok(lowText.includes(`Low Roll (Gen I) — ${lowSum.total} BST`));
  assert.ok(lowText.includes(`Bosses: ${lowSum.bossGrid} (${lowSum.clearedCount}/4)`));
  assert.ok(lowText.includes(`Picks: ${lowSum.pickGrid}`));

  const puzzle = buildDailyEffectiveness('2026-12-11', all, [1]);
  const results = puzzle.questions.map((q) => scoreEffectivenessTurn(q, q.answer));
  const combined = formatCombinedDailyShare({
    dateKey: '2026-12-11',
    gens: [1],
    effectivenessResults: results,
    stathighDraft: highDraft,
    statlowDraft: lowDraft,
    url: 'https://poketype.wibow.io/',
  });
  assert.ok(combined.includes('PokéType Daily #1 · Dec 11, 2026 (Gen I)'));
  assert.ok(combined.includes('Effectiveness: 5/5 · 500/500 🟩🟩🟩🟩🟩'));
  assert.ok(combined.includes(`High Roll: ${highSum.total} BST`));
  assert.ok(combined.includes(`Low Roll: ${lowSum.total} BST`));
  assert.ok(combined.includes('https://poketype.wibow.io/?gens=1'));
  assert.equal(Object.keys(DAILY_GAMES).length, 3);
});
