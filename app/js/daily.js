// SPDX-License-Identifier: AGPL-3.0-or-later
// Daily "-dle" engine: midnight PST (UTC-8) reset, deterministic PRNG keyed by
// (date, generation pool, game), collective scoring, and spoiler-free sharing.
import { GENERATIONS, pool } from './data.js';
import {
  STAT_SLOTS, STAT_TIERS, isStatDraftMode,
  nextQuestion, pickStatSlot, evaluateStatDraft, rankStatPick, gradeGuess,
} from './quiz.js';

// Fixed UTC-8 (PST): every daily puzzle is an exact 24-hour window with zero
// DST ambiguity and identical behaviour across browsers and Node runtimes.
export const PST_OFFSET_MS = -8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// Daily #1 starts on 2026-12-11 PST.
export const DAILY_EPOCH = '2026-12-11';

export const DAILY_EFFECTIVENESS_MODES = ['easy', 'medium', 'hard', 'ultra', 'master'];

export const DAILY_GAMES = {
  effectiveness: {
    id: 'effectiveness',
    title: 'Effectiveness',
    badge: '5 Rounds',
    ball: 'master',
    balls: ['safari', 'poke', 'great', 'ultra', 'master'],
    needs: ['moves', 'learnsets'],
    name: 'Easy → Master',
    blurb: 'Five escalating rounds in one run — from a single-type hit up to a full damage calc.',
  },
  stathigh: {
    id: 'stathigh',
    title: 'High Roll',
    badge: 'Daily Draft',
    ball: 'luxury',
    needs: [],
    name: 'High Roll',
    blurb: 'Draft six hidden base stats to climb from Blastoise (> 530) up to Arceus (> 720).',
  },
  statlow: {
    id: 'statlow',
    title: 'Low Roll',
    badge: 'Daily Draft',
    ball: 'dive',
    needs: [],
    name: 'Low Roll',
    blurb: 'Draft six hidden base stats to duck under Pikachu (< 320) down to Magikarp (< 200).',
  },
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const VALID_GEN_IDS = new Set(GENERATIONS.map((g) => g.id));
const GEN_LABEL = new Map(GENERATIONS.map((g) => [g.id, g.label]));

/* ----------------------------------------------------------- PST date/time */

/** Current calendar date in fixed PST (UTC-8), as "YYYY-MM-DD". */
export function pstDateKey(now = new Date()) {
  const ms = now instanceof Date ? now.getTime() : Number(now);
  return new Date(ms + PST_OFFSET_MS).toISOString().slice(0, 10);
}

function utcMidnightOf(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

/** 1-based puzzle number since DAILY_EPOCH (may be <= 0 for pre-epoch dates). */
export function dailyNumber(dateKey) {
  return Math.floor((utcMidnightOf(dateKey) - utcMidnightOf(DAILY_EPOCH)) / DAY_MS) + 1;
}

/** Locale-independent display date: "2026-12-11" -> "Dec 11, 2026". */
export function formatDailyDate(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

/** Milliseconds until the next 00:00:00 PST (1 .. 86_400_000). */
export function msUntilNextPstMidnight(now = new Date()) {
  const ms = now instanceof Date ? now.getTime() : Number(now);
  const pstMs = ms + PST_OFFSET_MS;
  const elapsed = ((pstMs % DAY_MS) + DAY_MS) % DAY_MS;
  return DAY_MS - elapsed;
}

/** Formats a remaining duration in ms as "HH:MM:SS". */
export function formatCountdown(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

/* ------------------------------------------------------- generation filter */

/**
 * Canonical generation list: sorted unique valid ids, collapsing "all 9
 * selected" to `[]` because pool([]) and pool([1..9]) are identical.
 */
export function normalizeGens(gens) {
  if (!Array.isArray(gens) || gens.length === 0) return [];
  const unique = [...new Set(gens.map(Number).filter((g) => VALID_GEN_IDS.has(g)))].sort((a, b) => a - b);
  return unique.length === GENERATIONS.length ? [] : unique;
}

/** Canonical string key for seeding and storage: "all" or "1,2,3". */
export function gensKey(gens) {
  const norm = normalizeGens(gens);
  return norm.length === 0 ? 'all' : norm.join(',');
}

/** Compact human label: "All Gens", "Gen I", "Gen I–III", "Gen I–II, V". */
export function formatGensLabel(gens) {
  const norm = normalizeGens(gens);
  if (norm.length === 0) return 'All Gens';
  const parts = [];
  let start = norm[0];
  let prev = norm[0];
  for (let i = 1; i <= norm.length; i++) {
    const cur = norm[i];
    if (cur === prev + 1) {
      prev = cur;
      continue;
    }
    parts.push(start === prev ? GEN_LABEL.get(start) : `${GEN_LABEL.get(start)}–${GEN_LABEL.get(prev)}`);
    start = cur;
    prev = cur;
  }
  return `Gen ${parts.join(', ')}`;
}

/** Parses a `?gens=` query parameter into a normalized list, or null if absent/invalid. */
export function parseGensParam(raw) {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim().toLowerCase();
  if (!trimmed || trimmed === 'all') return [];
  const parsed = trimmed.split(',').map((s) => Number(s.trim())).filter((n) => VALID_GEN_IDS.has(n));
  if (parsed.length === 0) return null;
  return normalizeGens(parsed);
}

/** Builds a clean link back to the game, preserving any active generation filter. */
export function shareUrl(baseUrl, gens) {
  const clean = String(baseUrl || 'https://poketype.wibow.io/')
    .split('#')[0]
    .split('?')[0]
    .replace(/index\.html$/i, '');
  const withSlash = clean.endsWith('/') ? clean : `${clean}/`;
  const norm = normalizeGens(gens);
  return norm.length === 0 ? withSlash : `${withSlash}?gens=${norm.join(',')}`;
}

/* ------------------------------------------------------ deterministic PRNG */

function cyrb128(str) {
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (let i = 0; i < str.length; i++) {
    const k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

/** Seeded PRNG (cyrb128 + sfc32) returning floats in [0, 1). */
export function createRng(seed) {
  let [a, b, c, d] = cyrb128(String(seed));
  return function rng() {
    a |= 0; b |= 0; c |= 0; d |= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
}

export function dailySeed(dateKey, gens, gameId, extra = '') {
  return `poketype:v1:${dateKey}:${gensKey(gens)}:${gameId}${extra ? `:${extra}` : ''}`;
}

/* ----------------------------------------------------- daily game builders */

/**
 * Generates today's deterministic 5-round Effectiveness run (Easy -> Master).
 * Uses an isolated `recent` tracker so Unlimited play never affects the daily
 * puzzle, and shares the Pokemon tracker between Hard and Ultra so they do not
 * ask about the exact same species on the same day.
 */
export function buildDailyEffectiveness(dateKey, all, gens = []) {
  const norm = normalizeGens(gens);
  const rng = createRng(dailySeed(dateKey, norm, 'effectiveness'));
  const pokeRecent = [];
  const isolatedRecent = {
    easy: [],
    medium: [],
    hard: pokeRecent,
    ultra: pokeRecent,
    master: [],
  };
  const questions = DAILY_EFFECTIVENESS_MODES.map((mode) =>
    nextQuestion(mode, all, norm, { rng, recent: isolatedRecent }));
  return {
    gameId: 'effectiveness',
    dateKey,
    number: dailyNumber(dateKey),
    gens: norm,
    gensKey: gensKey(norm),
    questions,
  };
}

/**
 * Builds today's deterministic 6-round x 6-slot board for High Roll or
 * Low Roll. Drawing 36 distinct species (minimum single-gen pool is 72 in
 * Gen VI) guarantees two properties at once:
 *   1. Everyone sees the exact same slot offers on each round regardless of
 *      which slot they locked on earlier turns.
 *   2. No species can ever repeat across locked or offered slots.
 */
export function buildDailyStatDraft(mode, dateKey, all, gens = []) {
  if (!isStatDraftMode(mode)) throw new Error(`not a stat draft mode: ${mode}`);
  const norm = normalizeGens(gens);
  const rng = createRng(dailySeed(dateKey, norm, mode));
  const candidates = pool(norm).slice();
  const slots = STAT_SLOTS.length;
  const totalNeeded = slots * slots;

  // Partial Fisher-Yates for 36 unique Pokemon from the filtered pool.
  const drawCount = Math.min(totalNeeded, candidates.length);
  for (let i = 0; i < drawCount; i++) {
    const j = i + Math.floor(rng() * (candidates.length - i));
    [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
  }
  const board = [];
  for (let round = 0; round < slots; round++) {
    board.push(candidates.slice(round * slots, (round + 1) * slots));
  }
  const draft = nextQuestion(mode, all, norm, { rng, board });
  return {
    ...draft,
    dateKey,
    number: dailyNumber(dateKey),
    gensKey: gensKey(norm),
  };
}

/** Restores a daily Stat Draft (in progress or complete) by replaying picks. */
export function replayDailyStatDraft(mode, dateKey, all, gens = [], picks = []) {
  let draft = buildDailyStatDraft(mode, dateKey, all, gens);
  for (const slot of picks) {
    draft = pickStatSlot(draft, slot);
  }
  return draft;
}

/* --------------------------------------------------------- scoring & share */

/** Semantic quality bucket used both by UI stat bars and share emojis. */
export function statSlotQuality(value, direction) {
  if (direction === 'high') {
    if (value >= 100) return 'good';
    if (value >= 70) return 'mid';
    return 'bad';
  }
  if (value <= 45) return 'good';
  if (value <= 70) return 'mid';
  return 'bad';
}

const QUALITY_EMOJI = { good: '🟩', mid: '🟨', bad: '🟥' };

/**
 * Scores one turn of Daily Effectiveness.
 * - Easy / Medium / Hard / Ultra: 100 pts if exact, 0 if wrong.
 * - Master: 100 - 3 * delta pts if within 10 points (70..100), 0 if > 10 off.
 *   That guarantees 5/5 (470..500) always outscores 4/5 (<= 400) while still
 *   rewarding slider precision up to a perfect 500/500.
 */
export function scoreEffectivenessTurn(question, guess) {
  if (question.mode === 'master') {
    const numericGuess = Number(guess);
    const { delta, label, correct } = gradeGuess(numericGuess, question.answer);
    const points = correct ? 100 - delta * 3 : 0;
    const emoji = delta <= 3 ? '🟩' : correct ? '🟨' : '🟥';
    const tier = delta <= 3 ? 'good' : correct ? 'mid' : 'bad';
    return {
      mode: 'master',
      guess: numericGuess,
      actual: question.answer,
      delta,
      label,
      correct,
      points,
      emoji,
      tier,
    };
  }
  const numericGuess = Number(guess);
  const correct = numericGuess === question.answer;
  return {
    mode: question.mode,
    guess: numericGuess,
    actual: question.answer,
    correct,
    points: correct ? 100 : 0,
    emoji: correct ? '🟩' : '🟥',
    tier: correct ? 'good' : 'bad',
  };
}

export function summarizeEffectiveness(results) {
  const correctCount = results.filter((r) => r.correct).length;
  const totalPoints = results.reduce((sum, r) => sum + r.points, 0);
  const maxPoints = DAILY_EFFECTIVENESS_MODES.length * 100;
  const grid = results.map((r) => r.emoji).join('');
  const master = results.find((r) => r.mode === 'master') || null;
  return { correctCount, totalRounds: DAILY_EFFECTIVENESS_MODES.length, totalPoints, maxPoints, grid, master };
}

const PICK_TIER_EMOJI = { good: '🟩', mid: '🟨', bad: '🟥', final: '⬜' };

/**
 * Grades a completed daily High Roll / Low Roll draft across the full 4-boss
 * ladder (Blastoise -> Arceus / Pikachu -> Magikarp) AND grades each
 * individual pick in chronological order against that turn's offered options.
 */
export function summarizeStatDraft(draft) {
  const tiers = STAT_TIERS[draft.mode];
  const evaluation = evaluateStatDraft(draft, 'extreme');
  const total = evaluation.total;
  const isHigh = draft.direction === 'high';
  const beats = (bst) => (isHigh ? total > bst : total < bst);

  const cleared = tiers.filter((t) => beats(t.bst));
  const clearedCount = cleared.length;
  const bestTierBeat = cleared[clearedCount - 1] || null;
  const nextTier = tiers[clearedCount] || null;
  const marginToNext = nextTier
    ? (isHigh ? total - nextTier.bst : nextTier.bst - total)
    : evaluation.margin;
  const bossGrid = tiers.map((t) => (beats(t.bst) ? '🟩' : '⬛')).join('');

  // Individual pick grades in draft order (Pick 1 -> Pick 6).
  const pickGrades = [];
  let optimalPicks = 0;
  let choiceCount = 0;
  const history = Array.isArray(draft.history) ? draft.history : [];
  for (const h of history) {
    const info = rankStatPick(draft, h.chosenSlot);
    if (!info) continue;
    let pickTier;
    if (info.totalOptions === 1) {
      pickTier = 'final';
    } else {
      choiceCount++;
      if (info.rank === 1) {
        optimalPicks++;
        pickTier = 'good';
      } else if (info.rank === 2 && info.totalOptions > 2) {
        pickTier = 'mid';
      } else {
        pickTier = 'bad';
      }
    }
    pickGrades.push({
      pickNumber: info.pickNumber,
      slotIndex: info.chosenSlot,
      rank: info.rank,
      totalOptions: info.totalOptions,
      value: info.chosen.value,
      diffFromBest: info.diffFromBest,
      pokemon: info.chosen.pokemon,
      tier: pickTier,
      emoji: PICK_TIER_EMOJI[pickTier],
    });
  }

  const qualities = STAT_SLOTS.map((s) =>
    statSlotQuality(draft.locked[s.index].stats[s.index], draft.direction));
  const grid = qualities.map((q) => QUALITY_EMOJI[q]).join('');
  const pickGrid = pickGrades.map((p) => p.emoji).join('');

  return {
    ...evaluation,
    mode: draft.mode,
    direction: draft.direction,
    tiers,
    cleared,
    clearedCount,
    totalTiers: tiers.length,
    bestTierBeat,
    nextTier,
    marginToNext,
    bossGrid,
    pickGrades,
    pickGrid,
    optimalPicks,
    choiceCount,
    qualities,
    grid,
  };
}

function dailyHeader(dateKey) {
  const num = dailyNumber(dateKey);
  const dateStr = formatDailyDate(dateKey);
  return num >= 1 ? `PokéType Daily #${num} · ${dateStr}` : `PokéType Daily · ${dateStr}`;
}

export function formatEffectivenessShare({ dateKey, gens = [], results, url }) {
  const s = summarizeEffectiveness(results);
  const poolLabel = formatGensLabel(gens);
  const masterNote = s.master ? ` (Master ±${s.master.delta}%)` : '';
  return [
    dailyHeader(dateKey),
    `Effectiveness (${poolLabel}) — ${s.correctCount}/${s.totalRounds} · ${s.totalPoints}/${s.maxPoints}`,
    `${s.grid}${masterNote}`,
    shareUrl(url, gens),
  ].join('\n');
}

function statDraftRankLabel(summary) {
  const { clearedCount, totalTiers, bestTierBeat, nextTier, direction } = summary;
  const isHigh = direction === 'high';
  if (clearedCount === totalTiers) {
    return isHigh ? `🏆 Beat ${bestTierBeat.name}!` : `🏆 Under ${bestTierBeat.name}!`;
  }
  if (bestTierBeat) {
    return isHigh ? `Beat ${bestTierBeat.name}` : `Under ${bestTierBeat.name}`;
  }
  return isHigh ? `Below ${nextTier.name}` : `Above ${nextTier.name}`;
}

export function formatStatDraftShare({ dateKey, gens = [], draft, url }) {
  const s = summarizeStatDraft(draft);
  const gameTitle = DAILY_GAMES[draft.mode].title;
  const poolLabel = formatGensLabel(gens);
  const rankLabel = statDraftRankLabel(s);
  const picksNote = s.choiceCount > 0 ? ` (${s.optimalPicks}/${s.choiceCount} optimal)` : '';
  return [
    dailyHeader(dateKey),
    `${gameTitle} (${poolLabel}) — ${s.total} BST · ${rankLabel}`,
    `Bosses: ${s.bossGrid} (${s.clearedCount}/${s.totalTiers})`,
    `Picks: ${s.pickGrid}${picksNote}`,
    shareUrl(url, gens),
  ].join('\n');
}

export function formatCombinedDailyShare({
  dateKey, gens = [], effectivenessResults = null, stathighDraft = null, statlowDraft = null, url,
}) {
  const poolLabel = formatGensLabel(gens);
  const lines = [`${dailyHeader(dateKey)} (${poolLabel})`];
  if (effectivenessResults && effectivenessResults.length === DAILY_EFFECTIVENESS_MODES.length) {
    const s = summarizeEffectiveness(effectivenessResults);
    lines.push(`Effectiveness: ${s.correctCount}/${s.totalRounds} · ${s.totalPoints}/${s.maxPoints} ${s.grid}`);
  }
  for (const draft of [stathighDraft, statlowDraft]) {
    if (!draft?.complete) continue;
    const s = summarizeStatDraft(draft);
    const gameTitle = DAILY_GAMES[draft.mode].title;
    const rankLabel = statDraftRankLabel(s);
    lines.push(`${gameTitle}: ${s.total} BST · ${rankLabel} (${s.clearedCount}/${s.totalTiers}) · ${s.pickGrid}`);
  }
  lines.push(shareUrl(url, gens));
  return lines.join('\n');
}

/** Returns the list of cleared tiers for a completed stat draft (easiest to hardest). */
export function clearedTiers(draft) {
  const tiers = STAT_TIERS[draft.mode];
  const total = draft.total ?? draft.locked.reduce((sum, p, i) => sum + p.stats[i], 0);
  return tiers.filter((t) => (draft.direction === 'high' ? total > t.bst : total < t.bst));
}
