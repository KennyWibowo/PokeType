// SPDX-License-Identifier: AGPL-3.0-or-later
import { TYPES, multiplier, verdictOf } from './types.js';
import { pool, movePool, attackerPool, moveById, learnsetOf, pickFresh, randomOf } from './data.js';
import {
  calculate, defensiveProfile, profileKey, profileAbilities, couldShowProfile,
} from './damage.js';

// `ball` names the icon in balls.js; `needs` lists the lazily-fetched datasets
// the mode cannot start without; `answers` selects the input the UI renders.
export const MODES = {
  easy: {
    title: 'Easy', ball: 'safari', answers: 'multiplier', needs: [], group: 'effect',
    name: 'Single type',
    blurb: 'One attacking type against one defending type.',
  },
  medium: {
    title: 'Medium', ball: 'poke', answers: 'multiplier', needs: [], group: 'effect',
    name: 'Dual type',
    blurb: 'Two defending types, so the multipliers stack — 4× and ¼× are in play.',
  },
  hard: {
    title: 'Hard', ball: 'great', answers: 'multiplier', needs: [], group: 'effect',
    name: 'Name the damage',
    blurb: 'Only the Pokémon is shown — recall its typing first.',
  },
  ultra: {
    title: 'Ultra', ball: 'ultra', answers: 'multiplier', needs: ['moves'], group: 'effect',
    name: 'Name the move',
    blurb: 'A move name, not a type. You need both halves from memory.',
  },
  master: {
    title: 'Master', ball: 'master', answers: 'slider', needs: ['moves', 'learnsets'], group: 'effect',
    name: 'Run the numbers',
    blurb: 'A real matchup with stat boosts. Guess how much HP it takes.',
  },
  typeid: {
    title: 'Type ID', ball: 'premier', answers: 'types', needs: [], group: 'typing',
    name: 'What type is it?',
    blurb: 'A Pokémon appears; pick its one or two types.',
  },
  dexid: {
    title: 'Dex ID', ball: 'timer', answers: 'pokemon', needs: [], group: 'typing',
    name: 'Which Pokémon is it?',
    blurb: 'A whole defensive spread — weaknesses, resistances, immunities, abilities included.',
  },
  stathigh: {
    title: 'High Roll', ball: 'luxury', answers: 'statdraft', needs: [], group: 'stats',
    name: 'Draft high stats',
    blurb: 'Draft six hidden base stats from random rolls to outscore Blastoise up to Arceus.',
  },
  statlow: {
    title: 'Low Roll', ball: 'dive', answers: 'statdraft', needs: [], group: 'stats',
    name: 'Draft low stats',
    blurb: 'Draft six hidden base stats from random rolls to stay below Pikachu down to Magikarp.',
  },
};

// Every multiplier a single defending type can produce, and every one a pair
// can. The UI renders exactly these as the answer buttons.
export const SINGLE_TYPE_MULTIPLIERS = [2, 1, 0.5, 0];
export const DUAL_TYPE_MULTIPLIERS = [4, 2, 1, 0.5, 0.25, 0];

// Uniform attacker sampling makes ~60% of questions neutral, which teaches very
// little. Aim for a multiplier first, then pick an attacking type that produces
// it. 4x and 0.25x are weighted below the common results on purpose: they should
// come up often enough to learn, not so often that the drill stops resembling
// the game.
const MULTIPLIER_WEIGHTS = new Map([
  [4, 0.12], [2, 0.22], [1, 0.24], [0.5, 0.22], [0.25, 0.12], [0, 0.08],
]);

/** Groups candidates by the multiplier they produce against `defenderTypes`. */
function groupByMultiplier(candidates, typeOf) {
  const groups = new Map();
  for (const candidate of candidates) {
    const mult = typeOf(candidate);
    if (!groups.has(mult)) groups.set(mult, []);
    groups.get(mult).push(candidate);
  }
  return groups;
}

/** Weighted pick of one group, renormalised over whichever groups exist. */
function pickWeighted(groups, rng = Math.random) {
  const keys = [...groups.keys()];
  const total = keys.reduce((sum, k) => sum + (MULTIPLIER_WEIGHTS.get(k) ?? 0.1), 0);
  let roll = rng() * total;
  for (const key of keys) {
    roll -= MULTIPLIER_WEIGHTS.get(key) ?? 0.1;
    if (roll <= 0) return randomOf(groups.get(key), rng);
  }
  return randomOf(groups.get(keys[keys.length - 1]), rng);
}

function pickAttackingType(defenderTypes, rng = Math.random) {
  return pickWeighted(groupByMultiplier(TYPES, (t) => multiplier(t, defenderTypes)), rng);
}

function pickMove(defenderTypes, moves, rng = Math.random) {
  return pickWeighted(groupByMultiplier(moves, (m) => multiplier(m.type, defenderTypes)), rng);
}

// Real dual typings only, so Medium never asks about a combination no Pokémon
// has. Built once, on the first Medium question.
let dualTypings = null;

function realDualTypings(all) {
  if (!dualTypings) {
    const seen = new Map();
    for (const p of all) {
      if (p.types.length === 2) seen.set(p.types.join('/'), p.types);
    }
    dualTypings = [...seen.values()];
  }
  return dualTypings;
}

const recent = { easy: [], medium: [], hard: [], ultra: [], master: [], typeid: [], dexid: [] };

/* ------------------------------------------------------------------ master */

// Stat stages the attacker may arrive with. Wider than a typical turn-one
// matchup so the sampler below has room to reach every damage bracket.
const STAGES = [-2, -1, 0, 0, 1, 2, 3, 4];

const BUCKETS = 8;   // 12.5 percentage points each, across 0-100

function bucketOf(percent) {
  return Math.min(BUCKETS - 1, Math.floor(percent / (100 / BUCKETS)));
}

/**
 * A damage question aimed at an evenly-spread answer.
 *
 * Sampling attacker, move and defender at random is heavily bottom-weighted:
 * most attacks take a third of a health bar, and the tail that does not is
 * mostly an outright KO. So pick the *bracket* uniformly first and search for a
 * matchup that lands in it, keeping the closest miss as a fallback. The slider
 * is therefore worth reading in full, rather than "guess 30% and be roughly
 * right most of the time".
 */
function masterQuestion(gens, rng = Math.random, recentMap = recent) {
  const moves = movePool(gens);
  const moveIds = new Set(moves.map((m) => m.id));
  const attackers = attackerPool(gens, moveIds);
  const defenders = pool(gens);
  const target = Math.floor(rng() * BUCKETS);

  let fallback = null;
  let fallbackDistance = Infinity;

  for (let attempt = 0; attempt < 400; attempt++) {
    const attacker = randomOf(attackers, rng);
    const known = learnsetOf(attacker.id).filter((id) => moveIds.has(id));
    const move = moveById(randomOf(known, rng));
    const defender = randomOf(defenders, rng);
    if (defender.id === attacker.id) continue;
    const stage = randomOf(STAGES, rng);

    // One ability each, drawn from everything that Pokémon can actually have
    // (hidden slot included). Both are shown, so Levitate is a fair question
    // rather than a trick — and most draws are no-ops, which is the point:
    // you have to check.
    const abilities = {
      attacker: randomOf(attacker.abilities ?? [], rng),
      defender: randomOf(defender.abilities ?? [], rng),
    };

    const result = calculate(attacker, move, defender, stage, abilities);
    const question = {
      mode: 'master', attacker, move, defender, stage, abilities, result,
      answer: Math.round(result.percent),
    };

    const distance = Math.abs(bucketOf(result.percent) - target);
    if (distance === 0) {
      if (recentMap.master) {
        recentMap.master.push(attacker.id);
        if (recentMap.master.length > 12) recentMap.master.shift();
      }
      return question;
    }
    if (distance < fallbackDistance) {
      fallbackDistance = distance;
      fallback = question;
    }
  }
  return fallback;
}

/* ------------------------------------------------------------------ dex ID */

export const DEXID_OPTIONS = 4;

// How often the spread on screen has been bent by an ability rather than being
// the chart's own. Rare enough that the chart stays the thing being drilled;
// often enough that a Ground immunity on something that is not Flying has to be
// explained rather than dismissed as a bug.
const ABILITY_CHANCE = 0.3;

/** Fisher-Yates, so the answer is not always in the same slot. */
function shuffle(list, rng = Math.random) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Three Pokémon that could not be showing this spread — checked against every
 * ability each of them can have, not just the chart, because the ability in
 * play is not shown. Without that, a spread with Ground at 0x could equally be
 * the Flying type sat next to it or the Levitate one, and the question would
 * have two right answers.
 *
 * Typings that overlap the answer's are preferred: four unrelated Pokémon turn
 * this into a recognition test, where three near misses make it a chart one. One
 * that shares *both* types is normally rejected by the check above, since it
 * produces the same spread - but when an ability has bent the answer's, it is
 * rejected only if it could hold an ability that bends its own the same way.
 */
function pickDistractors(target, key, candidates, rng = Math.random) {
  const related = candidates.filter((p) => p.types.some((t) => target.types.includes(t)));
  const chosen = [];
  const taken = new Set([target.id]);

  for (const list of [related, candidates]) {
    for (let attempt = 0; attempt < 300 && chosen.length < DEXID_OPTIONS - 1; attempt++) {
      const p = randomOf(list, rng);
      if (!p || taken.has(p.id) || couldShowProfile(p, key)) continue;
      taken.add(p.id);
      chosen.push(p);
    }
    if (chosen.length === DEXID_OPTIONS - 1) break;
  }
  return chosen;
}

// profileAbilities walks the chart once per ability, and the sampler below asks
// about the same 1025 species on every question. Memoise it by dex number.
const benderCache = new Map();

function bendersOf(pokemon) {
  if (!benderCache.has(pokemon.id)) benderCache.set(pokemon.id, profileAbilities(pokemon));
  return benderCache.get(pokemon.id);
}

/**
 * A defensive spread, and four Pokémon one of which has it.
 *
 * The kind of spread is picked before the Pokémon is, the way every other mode
 * picks its result first: only about one species in seven has an ability that
 * bends its spread, so drawing one at random and then asking whether it has one
 * would make the bent rows a curiosity rather than something you learn to watch
 * for.
 *
 * The ability itself is deliberately not part of the question. Being told
 * "Levitate" hands over the answer in a word; leaving it out makes the odd row
 * the clue — something here is immune to Ground and none of the four is Flying,
 * so which of them can hold the ability that does that? The result panel names
 * it either way.
 */
function dexidQuestion(gens, rng = Math.random, recentMap = recent) {
  const candidates = pool(gens);
  const benders = rng() < ABILITY_CHANCE
    ? candidates.filter((p) => bendersOf(p).length > 0)
    : [];

  const pokemon = pickFresh(benders.length > 0 ? benders : candidates, recentMap.dexid, 12, rng);
  const ability = benders.length > 0 ? randomOf(bendersOf(pokemon), rng) : null;
  const profile = defensiveProfile(pokemon, ability);

  return {
    mode: 'dexid',
    pokemon,
    ability,
    profile,
    options: shuffle([pokemon, ...pickDistractors(pokemon, profileKey(profile), candidates, rng)], rng),
    answer: pokemon.id,
  };
}

/* -------------------------------------------------------------- stat draft */

export const STAT_SLOTS = [
  { index: 0, key: 'hp',  short: 'HP',      label: 'HP' },
  { index: 1, key: 'atk', short: 'Atk',     label: 'Attack' },
  { index: 2, key: 'def', short: 'Def',     label: 'Defense' },
  { index: 3, key: 'spa', short: 'Sp. Atk', label: 'Sp. Atk' },
  { index: 4, key: 'spd', short: 'Sp. Def', label: 'Sp. Def' },
  { index: 5, key: 'spe', short: 'Spe',     label: 'Speed' },
];

// Difficulty tiers ordered easiest to hardest. Each target is a real species in
// pokemon.json; tests verify the ids and BSTs stay in sync with the dataset.
export const STAT_TIERS = {
  stathigh: [
    { id: 'easy',    label: 'Easy',    pokemonId: 9,   name: 'Blastoise', bst: 530 },
    { id: 'medium',  label: 'Medium',  pokemonId: 149, name: 'Dragonite', bst: 600 },
    { id: 'hard',    label: 'Hard',    pokemonId: 150, name: 'Mewtwo',    bst: 680 },
    { id: 'extreme', label: 'Extreme', pokemonId: 493, name: 'Arceus',    bst: 720 },
  ],
  statlow: [
    { id: 'easy',    label: 'Easy',    pokemonId: 25,  name: 'Pikachu',   bst: 320 },
    { id: 'medium',  label: 'Medium',  pokemonId: 132, name: 'Ditto',     bst: 288 },
    { id: 'hard',    label: 'Hard',    pokemonId: 399, name: 'Bidoof',    bst: 250 },
    { id: 'extreme', label: 'Extreme', pokemonId: 129, name: 'Magikarp',  bst: 200 },
  ],
};

export function isStatDraftMode(mode) {
  return mode === 'stathigh' || mode === 'statlow';
}

/**
 * Draws one unique Pokémon for every unlocked slot, excluding anything already
 * locked in, so no species appears twice on screen or in the finished team.
 */
function rollOpenSlots(candidates, locked, rng = Math.random) {
  const taken = new Set(locked.filter(Boolean).map((p) => p.id));
  const available = candidates.filter((p) => !taken.has(p.id));
  const openCount = locked.filter((p) => !p).length;
  const copy = available.slice();
  const drawn = [];
  for (let i = 0; i < openCount; i++) {
    const j = i + Math.floor(rng() * (copy.length - i));
    [copy[i], copy[j]] = [copy[j], copy[i]];
    drawn.push(copy[i]);
  }
  let cursor = 0;
  return locked.map((p) => (p || drawn[cursor++]));
}

function statDraftQuestion(mode, gens, { rng = Math.random, board = null } = {}) {
  const locked = Array(STAT_SLOTS.length).fill(null);
  return {
    mode,
    direction: mode === 'stathigh' ? 'high' : 'low',
    gens: gens ? gens.slice() : [],
    board,
    locked,
    offered: board ? board[0].slice() : rollOpenSlots(pool(gens), locked, rng),
    history: [],
    picksMade: 0,
    complete: false,
    total: null,
  };
}

/** Locks the offered Pokémon for `slotIndex` and rerolls all open slots. */
export function pickStatSlot(draft, slotIndex, rng = Math.random) {
  if (draft.complete) return draft;
  if (slotIndex < 0 || slotIndex >= STAT_SLOTS.length) return draft;
  if (draft.locked[slotIndex]) return draft;

  // Record every open option offered on this turn so the post-reveal screen
  // can rank the player's choice against what else they could have picked.
  const options = [];
  for (let i = 0; i < STAT_SLOTS.length; i++) {
    if (!draft.locked[i]) {
      const pokemon = draft.offered[i];
      options.push({ slotIndex: i, pokemon, value: pokemon.stats[i] });
    }
  }
  const history = [...(draft.history || []), {
    pickNumber: draft.picksMade + 1,
    chosenSlot: slotIndex,
    options,
  }];

  const locked = draft.locked.slice();
  locked[slotIndex] = draft.offered[slotIndex];
  const picksMade = draft.picksMade + 1;
  const complete = picksMade === STAT_SLOTS.length;
  let offered;
  if (complete) {
    offered = locked.slice();
  } else if (draft.board) {
    const row = draft.board[picksMade];
    offered = locked.map((p, i) => (p || row[i]));
  } else {
    offered = rollOpenSlots(pool(draft.gens), locked, rng);
  }
  const total = complete
    ? locked.reduce((sum, p, i) => sum + p.stats[i], 0)
    : null;

  return { ...draft, locked, offered, history, picksMade, complete, total };
}

/**
 * Ranks the choice made for `slotIndex` against all open options offered on
 * that turn. Ties share the better rank (standard competition ranking).
 */
export function rankStatPick(draft, slotIndex) {
  const entry = draft.history?.find((h) => h.chosenSlot === slotIndex);
  if (!entry) return null;

  const isHigh = draft.direction === 'high';
  const sorted = entry.options.slice().sort((a, b) => {
    const diff = isHigh ? b.value - a.value : a.value - b.value;
    if (diff !== 0) return diff;
    if (a.slotIndex === slotIndex) return -1;
    if (b.slotIndex === slotIndex) return 1;
    return a.slotIndex - b.slotIndex;
  });

  const ranked = sorted.map((opt, idx) => ({
    ...opt,
    isChosen: opt.slotIndex === slotIndex,
    rank: idx + 1,
  }));
  for (let i = 1; i < ranked.length; i++) {
    if (ranked[i].value === ranked[i - 1].value) {
      ranked[i].rank = ranked[i - 1].rank;
    }
  }

  const chosen = ranked.find((r) => r.isChosen);
  const best = ranked[0];
  const diffFromBest = isHigh ? best.value - chosen.value : chosen.value - best.value;

  return {
    pickNumber: entry.pickNumber,
    chosenSlot: slotIndex,
    totalOptions: ranked.length,
    rank: chosen.rank,
    diffFromBest,
    chosen,
    best,
    ranked,
  };
}

/** Grades a finished draft against the selected tier (strict > or <). */
export function evaluateStatDraft(draft, tierId) {
  const tiers = STAT_TIERS[draft.mode];
  const tier = tiers.find((t) => t.id === tierId) || tiers[tiers.length - 1];
  const total = draft.total ?? draft.locked.reduce((sum, p, i) => sum + p.stats[i], 0);
  const beats = (bst) => (draft.direction === 'high' ? total > bst : total < bst);
  const won = beats(tier.bst);
  let bestTierBeat = null;
  for (const t of tiers) {
    if (beats(t.bst)) bestTierBeat = t;
  }
  const margin = draft.direction === 'high' ? total - tier.bst : tier.bst - total;
  return { total, tier, won, margin, bestTierBeat };
}

/* --------------------------------------------------------------- questions */

/**
 * Builds the next question. `all` is the full dataset, `gens` the generation
 * filter. Modes with a `needs` list require those datasets to be loaded first.
 * `options` may pass a seeded `rng`, an isolated `recent` map, or a pre-rolled
 * `board` (used by daily puzzles so unlimited play never perturbs the daily).
 */
export function nextQuestion(mode, all, gens, options = {}) {
  const { rng = Math.random, recent: recentMap = recent, board = null } = options;

  if (mode === 'typeid') {
    const pokemon = pickFresh(pool(gens), recentMap.typeid, 12, rng);
    return { mode, pokemon, answer: pokemon.types };
  }
  if (mode === 'master') {
    return masterQuestion(gens, rng, recentMap);
  }
  if (mode === 'dexid') {
    return dexidQuestion(gens, rng, recentMap);
  }
  if (isStatDraftMode(mode)) {
    return statDraftQuestion(mode, gens, { rng, board });
  }

  let pokemon = null;
  let defenderTypes;
  if (mode === 'easy') {
    defenderTypes = [pickFresh(TYPES, recentMap.easy, 6, rng)];
  } else if (mode === 'medium') {
    defenderTypes = pickFresh(realDualTypings(all), recentMap.medium, 12, rng).slice();
  } else {
    pokemon = pickFresh(pool(gens), recentMap[mode], 12, rng);
    defenderTypes = pokemon.types;
  }

  // Ultra names a move and nothing else — the attacking type has to come from
  // knowing the move, the defending type from knowing the Pokémon.
  const move = mode === 'ultra' ? pickMove(defenderTypes, movePool(gens), rng) : null;
  const attacker = move ? move.type : pickAttackingType(defenderTypes, rng);
  const mult = multiplier(attacker, defenderTypes);

  return {
    mode, attacker, move, defenderTypes, pokemon,
    multiplier: mult,
    verdict: verdictOf(mult),
    answer: mult,
    options: defenderTypes.length > 1 || mode !== 'easy'
      ? DUAL_TYPE_MULTIPLIERS
      : SINGLE_TYPE_MULTIPLIERS,
  };
}

/** Type ID is order-independent: Grass/Poison and Poison/Grass both count. */
export function sameTypes(a, b) {
  return a.length === b.length && [...a].sort().join() === [...b].sort().join();
}

// How far a Master guess may be from the real figure, in percentage points.
export const GRADES = [
  { within: 3, label: 'Spot on' },
  { within: 6, label: 'Very close' },
  { within: 10, label: 'Close enough' },
];

export function gradeGuess(guess, actual) {
  const delta = Math.abs(guess - actual);
  const grade = GRADES.find((g) => delta <= g.within);
  return { delta, label: grade ? grade.label : 'Too far off', correct: Boolean(grade) };
}
