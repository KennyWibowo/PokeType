// SPDX-License-Identifier: AGPL-3.0-or-later
import { TYPES, VERDICT_LABEL, against, formatMultiplier, verdictOf } from './types.js';
import { loadPokemon, loadMoves, loadLearnsets, spriteUrl, GENERATIONS } from './data.js';
import {
  MODES, STAT_SLOTS, STAT_TIERS, isStatDraftMode,
  nextQuestion, pickStatSlot, evaluateStatDraft, rankStatPick, sameTypes, gradeGuess,
} from './quiz.js';
import {
  DAILY_GAMES, DAILY_EFFECTIVENESS_MODES,
  pstDateKey, dailyNumber, formatDailyDate, msUntilNextPstMidnight, formatCountdown,
  normalizeGens, gensKey, formatGensLabel, parseGensParam,
  buildDailyEffectiveness, replayDailyStatDraft,
  statSlotQuality, scoreEffectivenessTurn, summarizeEffectiveness, summarizeStatDraft,
  formatEffectivenessShare, formatStatDraftShare, formatCombinedDailyShare,
} from './daily.js';
import { pokeball } from './balls.js';
import { boostLabel, defensiveProfile, LEVEL, AVERAGE_ROLL } from './damage.js';

const BEST_KEY = 'poketype.best';
const GENS_KEY = 'poketype.gens';
const TIER_KEY = 'poketype.tier';
const DAILY_KEY = 'poketype.daily.v1';

const el = (id) => document.getElementById(id);
const dom = {
  home: el('home'), quiz: el('quiz'), dailySummary: el('daily-summary'), back: el('back'),
  tabDaily: el('tab-daily'), tabUnlimited: el('tab-unlimited'),
  homeDaily: el('home-daily'), homeUnlimited: el('home-unlimited'),
  dailyHeading: el('daily-heading'), dailyCountdown: el('daily-countdown'),
  dailyGrid: el('daily-grid'), dailyShareBar: el('daily-share-bar'),
  modesEffect: el('modes-effect'), modesTyping: el('modes-typing'), modesStats: el('modes-stats'),
  modeBanner: el('mode-banner'), dailyProgress: el('daily-progress'),
  streak: el('streak'), streakCurrent: el('streak-current'), streakBest: el('streak-best'),
  dailyHud: el('daily-hud'),
  genFilter: el('gen-filter'), subject: el('subject'), prompt: el('prompt'),
  defender: el('defender'), answers: el('answers'), result: el('result'),
  resultHeadline: el('result-headline'), resultDetail: el('result-detail'),
  next: el('next'), resultExtra: el('result-extra'),
};

const SHARE_ICON_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><path fill="currentColor" d="M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7a3.27 3.27 0 0 0 0-1.39l7.02-4.11A2.99 2.99 0 1 0 14 5a2.9 2.9 0 0 0 .09.7L7.06 9.81a3 3 0 1 0 0 4.38l7.12 4.16c-.05.21-.08.43-.08.65a2.92 2.92 0 1 0 2.9-2.92Z"/></svg>';
const SHORT_MODE_LABEL = { easy: 'Easy', medium: 'Med', hard: 'Hard', ultra: 'Ultra', master: 'Master' };

// localStorage is a convenience here, not a source of truth: a private window
// or blocked site data must not stop the game from starting.
function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* not fatal */
  }
}

function loadInitialGens() {
  try {
    const param = new URLSearchParams(window.location.search).get('gens');
    const parsed = parseGensParam(param);
    if (parsed !== null) return parsed;
  } catch {
    /* ignore malformed URLs */
  }
  return normalizeGens(readJSON(GENS_KEY, []));
}

function loadInitialTab() {
  try {
    const tab = new URLSearchParams(window.location.search).get('mode');
    if (tab === 'unlimited') return 'unlimited';
  } catch {
    /* ignore */
  }
  return 'daily';
}

function pruneDailyStore(store) {
  if (!store || typeof store !== 'object') return {};
  const todayMs = Date.parse(`${pstDateKey()}T00:00:00Z`);
  const cutoffMs = todayMs - 30 * 24 * 60 * 60 * 1000;
  const pruned = {};
  for (const [key, val] of Object.entries(store)) {
    const datePart = key.split(':')[0];
    const ms = Date.parse(`${datePart}T00:00:00Z`);
    if (Number.isFinite(ms) && ms >= cutoffMs) pruned[key] = val;
  }
  return pruned;
}

const state = {
  all: [],
  loaded: false,
  homeTab: loadInitialTab(),
  dailyDate: pstDateKey(),
  mode: null,
  daily: null,
  question: null,
  answered: false,
  streak: 0,
  best: readJSON(BEST_KEY, {}),
  gens: loadInitialGens(),
  tier: readJSON(TIER_KEY, { stathigh: 'extreme', statlow: 'extreme' }),
  dailyStore: pruneDailyStore(readJSON(DAILY_KEY, {})),
  selection: [],
  inspectedSlot: null,
};

// Elements built at render time. Kept here rather than looked up by id, so that
// getElementById is only ever used for things index.html actually declares.
const live = {};

/* ------------------------------------------------------------ small pieces */

/** Type names are stored lowercase; headings and prose need them capitalised. */
function cap(word) {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function clear(node) {
  node.replaceChildren();
}

function currentShareBaseUrl() {
  return `${window.location.origin}${window.location.pathname}`;
}

function dailyStorageKey(dateKey, gens) {
  return `${dateKey}:${gensKey(gens)}`;
}

function getDailyEntry(dateKey, gens) {
  return state.dailyStore[dailyStorageKey(dateKey, gens)] || {};
}

function saveDailyGameState(dateKey, gens, gameId, payload) {
  const key = dailyStorageKey(dateKey, gens);
  const existing = state.dailyStore[key] || {};
  state.dailyStore[key] = { ...existing, [gameId]: payload };
  state.dailyStore = pruneDailyStore(state.dailyStore);
  writeJSON(DAILY_KEY, state.dailyStore);
}

function isDailyEffectiveness() {
  return state.daily?.gameId === 'effectiveness';
}

function isDailyDraft() {
  return state.daily && isStatDraftMode(state.daily.gameId);
}

function typeChip(type, { size = '', state: chipState = '' } = {}) {
  const chip = document.createElement('span');
  chip.className = `type-chip type-${type} ${size} ${chipState}`.trim();
  chip.textContent = type;
  return chip;
}

function unknownChip(label = '?') {
  const chip = document.createElement('span');
  chip.className = 'type-chip type-unknown';
  chip.textContent = label;
  return chip;
}

function dexNumber(id) {
  return `#${String(id).padStart(4, '0')}`;
}

/** The sprite-and-name block used by every Pokémon-shaped question. */
function pokemonFigure(pokemon, { size = '', notes = [] } = {}) {
  const figure = document.createElement('figure');
  figure.className = `pokemon ${size}`.trim();
  const img = document.createElement('img');
  img.src = spriteUrl(pokemon.id);
  img.alt = pokemon.name;
  img.width = 96;
  img.height = 96;
  const caption = document.createElement('figcaption');
  caption.innerHTML = `<span class="dex">${dexNumber(pokemon.id)}</span>${pokemon.name}`;
  figure.append(img, caption);
  if (notes.length) {
    const row = document.createElement('span');
    row.className = 'pokemon-notes';
    for (const note of notes) {
      const tag = document.createElement('span');
      tag.className = 'pokemon-note';
      tag.textContent = note;
      row.append(tag);
    }
    figure.append(row);
  }
  return figure;
}

function pipRow(tiers) {
  const row = document.createElement('span');
  row.className = 'daily-pips';
  row.setAttribute('aria-hidden', 'true');
  for (const t of tiers) {
    const pip = document.createElement('span');
    pip.className = t ? `pip pip-${t}` : 'pip';
    row.append(pip);
  }
  return row;
}

async function copyToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* fall through */
    }
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

function makeShareButton(label, getText, fallbackContainer) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'primary-btn share-btn';
  btn.innerHTML = `${SHARE_ICON_SVG}<span>${label}</span>`;
  let timer = null;
  btn.addEventListener('click', async () => {
    const text = getText();
    btn.dataset.lastShared = text;
    const ok = await copyToClipboard(text);
    const span = btn.querySelector('span');
    if (ok) {
      btn.classList.add('copied');
      span.textContent = 'Copied to clipboard!';
      clearTimeout(timer);
      timer = setTimeout(() => {
        btn.classList.remove('copied');
        span.textContent = label;
      }, 2200);
    } else if (fallbackContainer) {
      let box = fallbackContainer.querySelector('.share-fallback');
      if (!box) {
        box = document.createElement('textarea');
        box.className = 'share-fallback';
        box.readOnly = true;
        box.setAttribute('aria-label', 'Shareable result text');
        fallbackContainer.append(box);
      }
      box.value = text;
      box.focus();
      box.select();
      span.textContent = 'Select & copy below';
    }
  });
  return btn;
}

/* -------------------------------------------------------------------- home */

function setHomeTab(tab) {
  state.homeTab = tab === 'unlimited' ? 'unlimited' : 'daily';
  const isDaily = state.homeTab === 'daily';
  dom.tabDaily.classList.toggle('active', isDaily);
  dom.tabDaily.setAttribute('aria-selected', String(isDaily));
  dom.tabUnlimited.classList.toggle('active', !isDaily);
  dom.tabUnlimited.setAttribute('aria-selected', String(!isDaily));
  dom.homeDaily.hidden = !isDaily;
  dom.homeUnlimited.hidden = isDaily;
}

function updateDailyHeading() {
  const num = dailyNumber(state.dailyDate);
  const dateLabel = formatDailyDate(state.dailyDate);
  const title = num >= 1 ? `Daily #${num} · ${dateLabel}` : `Daily · ${dateLabel}`;
  clear(dom.dailyHeading);
  const text = document.createElement('span');
  text.textContent = title;
  const pill = document.createElement('span');
  pill.className = 'pool-pill';
  pill.textContent = formatGensLabel(state.gens);
  dom.dailyHeading.append(text, pill);
}

function renderDailyCards() {
  updateDailyHeading();
  clear(dom.dailyGrid);

  const dateKey = state.dailyDate;
  const normGens = normalizeGens(state.gens);
  const entry = getDailyEntry(dateKey, normGens);

  let completedCount = 0;
  let completedEffResults = null;
  let completedHighDraft = null;
  let completedLowDraft = null;

  for (const game of Object.values(DAILY_GAMES)) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = `daily-card${game.id === 'effectiveness' ? ' daily-card-featured' : ''}`;
    card.dataset.daily = game.id;
    card.disabled = !state.loaded;

    const top = document.createElement('span');
    top.className = 'daily-card-top';

    const idWrap = document.createElement('span');
    idWrap.className = 'daily-card-id';
    if (game.balls) {
      const balls = document.createElement('span');
      balls.className = 'daily-balls';
      for (const b of game.balls) balls.append(pokeball(b, 22));
      idWrap.append(balls);
    } else {
      idWrap.append(pokeball(game.ball, 30));
    }
    const rank = document.createElement('span');
    rank.className = `mode-rank rank-${game.id === 'effectiveness' ? 'master' : game.id}`;
    rank.textContent = game.badge;
    idWrap.append(rank);

    const status = document.createElement('span');
    status.className = 'daily-status status-play';
    status.textContent = 'Play';

    let foot = null;

    if (game.id === 'effectiveness') {
      const saved = entry.effectiveness;
      if (saved?.completed && Array.isArray(saved.results) && saved.results.length === DAILY_EFFECTIVENESS_MODES.length) {
        completedCount++;
        completedEffResults = saved.results;
        const s = summarizeEffectiveness(saved.results);
        card.classList.add('is-done');
        status.className = 'daily-status status-done';
        status.textContent = `${s.correctCount}/${s.totalRounds} · ${s.totalPoints} pts`;
        foot = document.createElement('span');
        foot.className = 'daily-card-foot';
        foot.append(pipRow(saved.results.map((r) => r.tier)));
        const outcome = document.createElement('span');
        outcome.className = `daily-card-outcome${s.correctCount === s.totalRounds ? ' is-good' : ''}`;
        outcome.textContent = 'Completed · tap to view & share';
        foot.append(outcome);
      } else if (saved?.guesses?.length > 0) {
        card.classList.add('is-progress');
        status.className = 'daily-status status-progress';
        status.textContent = `Round ${saved.guesses.length + 1}/5`;
        foot = document.createElement('span');
        foot.className = 'daily-card-foot';
        const tiers = DAILY_EFFECTIVENESS_MODES.map((_, i) => saved.results?.[i]?.tier || null);
        foot.append(pipRow(tiers));
        const outcome = document.createElement('span');
        outcome.className = 'daily-card-outcome';
        outcome.textContent = 'In progress · tap to resume';
        foot.append(outcome);
      }
    } else if (state.loaded) {
      const saved = entry[game.id];
      const picks = Array.isArray(saved?.picks) ? saved.picks : [];
      if (picks.length > 0) {
        const draft = replayDailyStatDraft(game.id, dateKey, state.all, normGens, picks);
        if (draft.complete) {
          completedCount++;
          if (game.id === 'stathigh') completedHighDraft = draft;
          else completedLowDraft = draft;
          const s = summarizeStatDraft(draft);
          card.classList.add('is-done');
          status.className = 'daily-status status-done';
          status.textContent = s.bestTierBeat
            ? `${s.total} · ${s.bestTierBeat.name}`
            : `${s.total} BST`;
          foot = document.createElement('span');
          foot.className = 'daily-card-foot';
          foot.append(pipRow(s.pickGrades.map((p) => p.tier)));
          const outcome = document.createElement('span');
          outcome.className = `daily-card-outcome${s.clearedCount > 0 ? ' is-good' : ''}`;
          outcome.textContent = `${s.clearedCount}/${s.totalTiers} bosses · ${s.optimalPicks}/${s.choiceCount} optimal`;
          foot.append(outcome);
        } else {
          card.classList.add('is-progress');
          status.className = 'daily-status status-progress';
          status.textContent = `${draft.picksMade}/6 locked`;
          foot = document.createElement('span');
          foot.className = 'daily-card-foot';
          foot.append(pipRow(STAT_SLOTS.map((s) => (draft.locked[s.index] ? 'mid' : null))));
          const outcome = document.createElement('span');
          outcome.className = 'daily-card-outcome';
          outcome.textContent = 'In progress · tap to resume';
          foot.append(outcome);
        }
      }
    }

    top.append(idWrap, status);

    const name = document.createElement('span');
    name.className = 'mode-name';
    name.textContent = game.id === 'effectiveness' ? `${game.title}: ${game.name}` : game.title;

    const blurb = document.createElement('span');
    blurb.className = 'mode-blurb';
    blurb.textContent = game.blurb;

    card.append(top, name, blurb);
    if (foot) card.append(foot);
    card.addEventListener('click', () => startDailyGame(game.id));
    dom.dailyGrid.append(card);
  }

  // Combined daily share bar once at least 2 daily games are complete.
  clear(dom.dailyShareBar);
  if (completedCount >= 2) {
    dom.dailyShareBar.hidden = false;
    dom.dailyShareBar.classList.toggle('all-complete', completedCount === 3);
    const copy = document.createElement('div');
    copy.className = 'daily-share-copy';
    const heading = document.createElement('strong');
    heading.textContent = completedCount === 3
      ? 'All 3 daily challenges complete!'
      : `${completedCount} of 3 daily challenges complete`;
    const sub = document.createElement('span');
    sub.textContent = `Share your combined ${formatGensLabel(normGens)} results.`;
    copy.append(heading, sub);

    const shareBtn = makeShareButton(
      completedCount === 3 ? 'Share All Results' : 'Share Daily Summary',
      () => formatCombinedDailyShare({
        dateKey,
        gens: normGens,
        effectivenessResults: completedEffResults,
        stathighDraft: completedHighDraft,
        statlowDraft: completedLowDraft,
        url: currentShareBaseUrl(),
      }),
      dom.dailyShareBar,
    );
    dom.dailyShareBar.append(copy, shareBtn);
  } else {
    dom.dailyShareBar.hidden = true;
  }
}

function renderModeCards() {
  clear(dom.modesEffect);
  clear(dom.modesTyping);
  clear(dom.modesStats);
  for (const [key, mode] of Object.entries(MODES)) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'mode-card';
    card.dataset.mode = key;
    card.disabled = !state.loaded;

    const head = document.createElement('span');
    head.className = 'mode-head';
    head.append(pokeball(mode.ball, 30));
    const rank = document.createElement('span');
    rank.className = `mode-rank rank-${key}`;
    rank.textContent = mode.title;
    head.append(rank);

    const name = document.createElement('span');
    name.className = 'mode-name';
    name.textContent = mode.name;

    const blurb = document.createElement('span');
    blurb.className = 'mode-blurb';
    blurb.textContent = mode.blurb;

    card.append(head, name, blurb);
    card.addEventListener('click', () => startMode(key));
    const grid = mode.group === 'typing'
      ? dom.modesTyping
      : mode.group === 'stats' ? dom.modesStats : dom.modesEffect;
    grid.append(card);
  }
}

function renderGenFilter() {
  clear(dom.genFilter);
  for (const gen of GENERATIONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'gen-chip';
    btn.dataset.gen = String(gen.id);
    btn.innerHTML = `<strong>${gen.label}</strong><span>${gen.region}</span>`;
    const active = state.gens.includes(gen.id);
    btn.setAttribute('aria-pressed', String(active));
    btn.classList.toggle('on', active);
    btn.addEventListener('click', () => {
      const next = state.gens.includes(gen.id)
        ? state.gens.filter((g) => g !== gen.id)
        : [...state.gens, gen.id].sort((a, b) => a - b);
      state.gens = normalizeGens(next);
      writeJSON(GENS_KEY, state.gens);
      // Keep URL query param in sync if the page was opened with ?gens=...
      try {
        const url = new URL(window.location.href);
        if (url.searchParams.has('gens')) {
          if (state.gens.length === 0) url.searchParams.delete('gens');
          else url.searchParams.set('gens', state.gens.join(','));
          window.history.replaceState(null, '', url);
        }
      } catch {
        /* ignore */
      }
      renderGenFilter();
      renderDailyCards();
    });
    dom.genFilter.append(btn);
  }
}

function showHome(targetTab = null) {
  if (targetTab) setHomeTab(targetTab);
  state.mode = null;
  state.daily = null;
  state.question = null;
  state.answered = false;
  state.inspectedSlot = null;
  state.dailyDate = pstDateKey();
  dom.home.hidden = false;
  dom.quiz.hidden = true;
  dom.dailySummary.hidden = true;
  dom.back.hidden = true;
  dom.streak.hidden = true;
  dom.dailyHud.hidden = true;
  dom.dailyProgress.hidden = true;
  document.title = 'PokéType — daily Pokémon type & stat challenges';
  renderDailyCards();
}

function tickDailyClock() {
  const now = new Date();
  const today = pstDateKey(now);
  const countdown = formatCountdown(msUntilNextPstMidnight(now));
  dom.dailyCountdown.textContent = `Resets in ${countdown} PST`;

  for (const node of document.querySelectorAll('.js-daily-countdown')) {
    const originDate = node.dataset.dailyDate;
    if (originDate && originDate !== today) {
      node.textContent = 'Today’s new daily puzzle is live!';
    } else {
      node.textContent = `Next daily in ${countdown} · resets midnight PST`;
    }
  }

  if (today !== state.dailyDate) {
    state.dailyDate = today;
    state.dailyStore = pruneDailyStore(state.dailyStore);
    if (!dom.home.hidden) renderDailyCards();
  }
}

/* ----------------------------------------------------------- daily startup */

async function ensureDatasets(needs, card) {
  if (!needs.length) return true;
  if (card) card.classList.add('loading');
  try {
    if (needs.includes('moves')) await loadMoves();
    if (needs.includes('learnsets')) await loadLearnsets();
  } catch (err) {
    if (card) {
      card.classList.remove('loading');
      card.classList.add('failed');
      const blurb = card.querySelector('.mode-blurb');
      if (blurb) blurb.textContent = `Could not load the data for this mode (${err.message}).`;
    }
    return false;
  }
  if (card) card.classList.remove('loading');
  return true;
}

async function startDailyGame(gameId) {
  const game = DAILY_GAMES[gameId];
  if (!game) return;
  const card = document.querySelector(`[data-daily="${gameId}"]`);
  const ok = await ensureDatasets(game.needs, card);
  if (!ok) return;

  const dateKey = pstDateKey();
  state.dailyDate = dateKey;
  const normGens = normalizeGens(state.gens);
  const entry = getDailyEntry(dateKey, normGens);

  dom.back.textContent = '← Daily';

  if (gameId === 'effectiveness') {
    const puzzle = buildDailyEffectiveness(dateKey, state.all, normGens);
    const savedGuesses = Array.isArray(entry.effectiveness?.guesses)
      ? entry.effectiveness.guesses.slice(0, DAILY_EFFECTIVENESS_MODES.length)
      : [];
    const results = savedGuesses.map((g, i) => scoreEffectivenessTurn(puzzle.questions[i], g));

    state.daily = {
      gameId: 'effectiveness',
      dateKey,
      number: puzzle.number,
      gens: normGens,
      gensKey: puzzle.gensKey,
      questions: puzzle.questions,
      step: results.length,
      results,
    };

    if (results.length >= DAILY_EFFECTIVENESS_MODES.length) {
      showDailyEffectivenessSummary();
      return;
    }
    askDailyEffectivenessStep();
    return;
  }

  // Daily High Roll or Low Roll (one shared board per day & pool, graded across all 4 bosses).
  const savedPicks = Array.isArray(entry[gameId]?.picks) ? entry[gameId].picks.slice(0, STAT_SLOTS.length) : [];
  const draft = replayDailyStatDraft(gameId, dateKey, state.all, normGens, savedPicks);

  state.mode = gameId;
  state.daily = {
    gameId,
    dateKey,
    number: dailyNumber(dateKey),
    gens: normGens,
    gensKey: draft.gensKey,
    picks: savedPicks,
  };
  state.question = draft;
  state.answered = draft.complete;
  state.selection = [];
  state.inspectedSlot = null;

  dom.home.hidden = true;
  dom.dailySummary.hidden = true;
  dom.quiz.hidden = false;
  dom.back.hidden = false;
  dom.streak.hidden = true;
  dom.dailyHud.hidden = false;
  dom.dailyProgress.hidden = true;
  dom.result.hidden = true;
  dom.resultExtra.hidden = true;
  clear(dom.resultExtra);
  clear(dom.defender);
  dom.defender.className = 'defender';

  const numLabel = state.daily.number >= 1 ? `Daily #${state.daily.number}` : 'Daily';
  document.title = `PokéType — ${numLabel} ${game.title}`;
  clear(dom.modeBanner);
  dom.modeBanner.append(pokeball(game.ball, 22));
  const label = document.createElement('span');
  label.textContent = `${numLabel} · ${game.title} · ${formatGensLabel(normGens)}`;
  dom.modeBanner.append(label);

  updateDailyHud();
  renderStatDraft();
  if (draft.complete) {
    showDailyStatDraftResult(draft);
  }
}

function updateDailyHud() {
  if (!state.daily) return;
  if (isDailyEffectiveness()) {
    const d = state.daily;
    const round = Math.min(d.step + 1, DAILY_EFFECTIVENESS_MODES.length);
    const pts = d.results.reduce((s, r) => s + r.points, 0);
    dom.dailyHud.innerHTML = `<span class="hud-muted">${round}/5</span><strong>${pts} pts</strong>`;
    return;
  }
  if (isDailyDraft() && state.question) {
    const q = state.question;
    dom.dailyHud.innerHTML = q.complete
      ? `<strong>${q.total} BST</strong>`
      : `<span class="hud-muted">Draft</span><strong>${q.picksMade}/6</strong>`;
  }
}

function renderDailyProgress() {
  clear(dom.dailyProgress);
  if (!isDailyEffectiveness()) {
    dom.dailyProgress.hidden = true;
    return;
  }
  const d = state.daily;
  dom.dailyProgress.hidden = false;
  DAILY_EFFECTIVENESS_MODES.forEach((modeKey, idx) => {
    const step = document.createElement('div');
    step.className = 'progress-step';
    step.dataset.step = String(idx);
    const res = d.results[idx];
    if (res) {
      step.classList.add(`is-${res.tier}`);
    } else if (idx === d.step) {
      step.classList.add('is-current');
    }
    step.append(pokeball(MODES[modeKey].ball, 16));
    const lbl = document.createElement('span');
    lbl.textContent = SHORT_MODE_LABEL[modeKey];
    step.append(lbl);
    dom.dailyProgress.append(step);
  });
}

function askDailyEffectivenessStep() {
  const d = state.daily;
  const q = d.questions[d.step];
  state.mode = q.mode;
  state.question = q;
  state.answered = false;
  state.selection = [];
  state.inspectedSlot = null;

  dom.home.hidden = true;
  dom.dailySummary.hidden = true;
  dom.quiz.hidden = false;
  dom.back.hidden = false;
  dom.streak.hidden = true;
  dom.dailyHud.hidden = false;
  dom.result.hidden = true;
  dom.resultExtra.hidden = true;
  clear(dom.resultExtra);
  dom.next.hidden = false;

  const isLast = d.step === DAILY_EFFECTIVENESS_MODES.length - 1;
  if (isLast) {
    dom.next.innerHTML = 'See Daily Score <span class="key-hint">↵</span>';
  } else {
    const nextTitle = MODES[DAILY_EFFECTIVENESS_MODES[d.step + 1]].title;
    dom.next.innerHTML = `Next: ${nextTitle} <span class="key-hint">↵</span>`;
  }

  const numLabel = d.number >= 1 ? `Daily #${d.number}` : 'Daily';
  document.title = `PokéType — ${numLabel} ${MODES[q.mode].title}`;
  clear(dom.modeBanner);
  dom.modeBanner.append(pokeball(MODES[q.mode].ball, 22));
  const label = document.createElement('span');
  label.textContent = `${numLabel} · ${MODES[q.mode].title} · ${MODES[q.mode].name}`;
  dom.modeBanner.append(label);

  updateDailyHud();
  renderDailyProgress();
  renderQuestion(q);
}

/* ----------------------------------------------------- daily effectiveness */

function describeMatchup(q) {
  if (q.mode === 'master') {
    return `${q.attacker.name} (${q.move.name}) → ${q.defender.name}`;
  }
  const defTypes = q.defenderTypes.map(cap).join(' / ');
  if (q.mode === 'ultra') {
    return `${q.move.name} (${cap(q.attacker)}) → ${q.pokemon.name} (${defTypes})`;
  }
  if (q.mode === 'hard') {
    return `${cap(q.attacker)} → ${q.pokemon.name} (${defTypes})`;
  }
  return `${cap(q.attacker)} → ${defTypes}`;
}

function describeTurnAnswer(r) {
  if (r.mode === 'master') {
    const off = r.delta === 0 ? 'exact' : `±${r.delta}%`;
    return `You: ${r.guess}% · Actual: ${r.actual}% (${off} · ${r.label})`;
  }
  if (r.correct) return `Answered ${formatMultiplier(r.actual)}`;
  return `You: ${formatMultiplier(r.guess)} · Actual: ${formatMultiplier(r.actual)}`;
}

function unfinishedDailyButtons(excludeGameId, dateKey, gens) {
  const entry = getDailyEntry(dateKey, gens);
  const buttons = [];
  for (const game of Object.values(DAILY_GAMES)) {
    if (game.id === excludeGameId) continue;
    const done = game.id === 'effectiveness'
      ? Boolean(entry.effectiveness?.completed)
      : (entry[game.id]?.picks?.length || 0) >= STAT_SLOTS.length;
    if (!done) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'secondary-btn';
      btn.dataset.nextDaily = game.id;
      btn.textContent = `Play ${game.title} →`;
      btn.addEventListener('click', () => startDailyGame(game.id));
      buttons.push(btn);
    }
  }
  return buttons;
}

function showDailyEffectivenessSummary() {
  const d = state.daily;
  const summary = summarizeEffectiveness(d.results);
  const numLabel = d.number >= 1 ? `Daily #${d.number}` : 'Daily';

  state.mode = null;
  state.question = null;
  state.answered = false;

  dom.home.hidden = true;
  dom.quiz.hidden = true;
  dom.dailySummary.hidden = false;
  dom.back.hidden = false;
  dom.back.textContent = '← Daily';
  dom.streak.hidden = true;
  dom.dailyHud.hidden = false;
  dom.dailyHud.innerHTML = `<span class="hud-muted">${summary.correctCount}/${summary.totalRounds}</span><strong>${summary.totalPoints} pts</strong>`;
  document.title = `PokéType — ${numLabel} Score: ${summary.correctCount}/5`;

  clear(dom.dailySummary);
  const stack = document.createElement('div');
  stack.className = 'summary-stack';

  // Hero score card
  const hero = document.createElement('section');
  hero.className = 'summary-hero card';

  const kicker = document.createElement('div');
  kicker.className = 'summary-kicker';
  kicker.textContent = `${numLabel} · ${formatDailyDate(d.dateKey)} · ${formatGensLabel(d.gens)}`;

  const title = document.createElement('h2');
  title.className = 'summary-title';
  title.textContent = 'Effectiveness Complete';

  const scoreRow = document.createElement('div');
  scoreRow.className = 'summary-score-row';
  const big = document.createElement('strong');
  big.className = `summary-big${summary.correctCount === summary.totalRounds ? ' is-perfect' : ''}`;
  big.textContent = `${summary.correctCount} / ${summary.totalRounds}`;
  const pts = document.createElement('span');
  pts.className = 'summary-pts';
  pts.innerHTML = `${summary.totalPoints} <span>/ ${summary.maxPoints} pts</span>`;
  scoreRow.append(big, pts);

  const tiles = document.createElement('div');
  tiles.className = 'summary-tiles';
  d.results.forEach((r) => {
    const tile = document.createElement('div');
    tile.className = `summary-tile is-${r.tier}`;
    tile.append(pokeball(MODES[r.mode].ball, 24));
    const lbl = document.createElement('span');
    lbl.className = 'summary-tile-label';
    lbl.textContent = SHORT_MODE_LABEL[r.mode];
    const score = document.createElement('span');
    score.className = 'summary-tile-pts';
    score.textContent = r.mode === 'master' ? `±${r.delta}%` : (r.correct ? '+100' : '0');
    tile.append(lbl, score);
    tiles.append(tile);
  });

  const actions = document.createElement('div');
  actions.className = 'summary-actions';
  const shareBtn = makeShareButton(
    'Share Score',
    () => formatEffectivenessShare({
      dateKey: d.dateKey,
      gens: d.gens,
      results: d.results,
      url: currentShareBaseUrl(),
    }),
    hero,
  );
  const hubBtn = document.createElement('button');
  hubBtn.type = 'button';
  hubBtn.className = 'secondary-btn';
  hubBtn.textContent = '← Daily Hub';
  hubBtn.addEventListener('click', () => showHome('daily'));
  actions.append(shareBtn, hubBtn);

  const countdown = document.createElement('p');
  countdown.className = 'summary-countdown js-daily-countdown';
  countdown.dataset.dailyDate = d.dateKey;
  countdown.textContent = `Next daily in ${formatCountdown(msUntilNextPstMidnight())} · resets midnight PST`;

  hero.append(kicker, title, scoreRow, tiles, actions, countdown);
  stack.append(hero);

  // Round-by-round breakdown
  const breakdown = document.createElement('section');
  breakdown.className = 'summary-breakdown card';
  const bTitle = document.createElement('h3');
  bTitle.className = 'summary-section-title';
  bTitle.textContent = 'Round breakdown';
  const list = document.createElement('div');
  list.className = 'summary-list';

  d.questions.forEach((q, idx) => {
    const r = d.results[idx];
    const row = document.createElement('div');
    row.className = `summary-row is-${r.tier}`;
    row.append(pokeball(MODES[q.mode].ball, 26));

    const main = document.createElement('div');
    main.className = 'summary-row-main';
    const topLine = document.createElement('div');
    topLine.className = 'summary-row-top';
    const badge = document.createElement('span');
    badge.className = `mode-rank rank-${q.mode}`;
    badge.textContent = MODES[q.mode].title;
    const matchup = document.createElement('span');
    matchup.textContent = describeMatchup(q);
    topLine.append(badge, matchup);

    const sub = document.createElement('div');
    sub.className = 'summary-row-sub';
    sub.textContent = describeTurnAnswer(r);
    main.append(topLine, sub);

    const ptsEl = document.createElement('span');
    ptsEl.className = 'summary-row-pts';
    ptsEl.textContent = r.points > 0 ? `+${r.points}` : '0';

    row.append(main, ptsEl);
    list.append(row);
  });
  breakdown.append(bTitle, list);
  stack.append(breakdown);

  // Next daily / Unlimited prompt
  const moreBtns = unfinishedDailyButtons('effectiveness', d.dateKey, d.gens);
  const nextCard = document.createElement('section');
  nextCard.className = 'summary-next card';
  const nextTitle = document.createElement('h3');
  nextTitle.className = 'summary-section-title';
  nextTitle.textContent = moreBtns.length ? 'More daily challenges' : 'Keep playing';
  const nextRow = document.createElement('div');
  nextRow.className = 'action-row';
  for (const b of moreBtns) nextRow.append(b);
  const unlBtn = document.createElement('button');
  unlBtn.type = 'button';
  unlBtn.className = 'secondary-btn';
  unlBtn.textContent = 'Practice in Unlimited';
  unlBtn.addEventListener('click', () => showHome('unlimited'));
  nextRow.append(unlBtn);
  nextCard.append(nextTitle, nextRow);
  stack.append(nextCard);

  dom.dailySummary.append(stack);
}

/* ----------------------------------------------------------- unlimited quiz */

async function startMode(mode) {
  const card = document.querySelector(`.mode-card[data-mode="${mode}"]`);
  const ok = await ensureDatasets(MODES[mode].needs, card);
  if (!ok) return;

  state.daily = null;
  state.mode = mode;
  state.streak = 0;
  dom.home.hidden = true;
  dom.dailySummary.hidden = true;
  dom.quiz.hidden = false;
  dom.back.hidden = false;
  dom.back.textContent = '← Modes';
  dom.streak.hidden = false;
  dom.dailyHud.hidden = true;
  dom.dailyProgress.hidden = true;
  dom.resultExtra.hidden = true;
  clear(dom.resultExtra);
  document.title = `PokéType — ${MODES[mode].title}`;

  clear(dom.modeBanner);
  dom.modeBanner.append(pokeball(MODES[mode].ball, 22));
  const label = document.createElement('span');
  label.textContent = `${MODES[mode].title} · ${MODES[mode].name}`;
  dom.modeBanner.append(label);

  renderStreak();
  ask();
}

function activeTierId(mode = state.mode) {
  if (isDailyDraft()) return 'extreme';
  const tiers = STAT_TIERS[mode];
  const saved = state.tier?.[mode];
  return tiers?.some((t) => t.id === saved) ? saved : 'extreme';
}

function bestKey() {
  return isStatDraftMode(state.mode) ? `${state.mode}:${activeTierId()}` : state.mode;
}

function renderStreak() {
  const best = state.best[bestKey()] || 0;
  dom.streakCurrent.textContent = String(state.streak);
  dom.streakBest.textContent = String(best);
  dom.streak.classList.toggle('hot', state.streak >= 5);
}

function ask() {
  state.question = nextQuestion(state.mode, state.all, state.gens);
  state.answered = false;
  state.selection = [];
  state.inspectedSlot = null;
  dom.result.hidden = true;
  dom.resultExtra.hidden = true;
  clear(dom.resultExtra);
  dom.next.hidden = false;
  dom.next.innerHTML = 'Next <span class="key-hint">↵</span>';
  renderQuestion(state.question);
}

function renderQuestion(q) {
  clear(dom.subject);
  clear(dom.defender);
  dom.defender.className = 'defender';   // Dex ID swaps it for a spread

  if (q.mode === 'master') return askMaster(q);
  if (q.mode === 'dexid') return askDexid(q);
  if (isStatDraftMode(q.mode)) return askStatDraft(q);

  if (q.pokemon) dom.subject.append(pokemonFigure(q.pokemon));

  if (q.mode === 'typeid') {
    dom.prompt.textContent = 'What type is it?';
    dom.defender.append(unknownChip('select 1 or 2 types'));
    renderTypeGrid();
    return;
  }

  dom.prompt.innerHTML = attackPrompt(q);
  if (q.pokemon) {
    dom.defender.append(unknownChip('typing hidden'));
  } else {
    for (const t of q.defenderTypes) dom.defender.append(typeChip(t, { size: 'big' }));
  }
  renderMultiplierButtons(q.options);
}

function advanceQuiz() {
  if (isDailyEffectiveness()) {
    state.daily.step += 1;
    if (state.daily.step < DAILY_EFFECTIVENESS_MODES.length) {
      askDailyEffectivenessStep();
    } else {
      showDailyEffectivenessSummary();
    }
    return;
  }
  if (isDailyDraft()) return;
  ask();
}

/** The sentence above the answers, for every effectiveness mode but Master. */
function attackPrompt(q) {
  const target = q.pokemon
    ? q.pokemon.name
    : `a Pokémon of this type${q.defenderTypes.length > 1 ? 's' : ''}`;
  // Ultra names the move and withholds its type — that is the whole mode.
  const source = q.move
    ? `<span class="move-name">${q.move.name}</span>`
    : `A <span class="type-inline type-${q.attacker}">${q.attacker}</span> move`;
  return `${source} hits ${target}${q.pokemon ? '.' : ':'}`;
}

function renderMultiplierButtons(options) {
  clear(dom.answers);
  dom.answers.className = `answers multipliers count-${options.length}`;
  options.forEach((mult, i) => {
    const verdict = verdictOf(mult);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `answer-btn verdict-${verdict}`;
    btn.dataset.multiplier = String(mult);
    btn.innerHTML = `<span class="key-hint">${i + 1}</span>`
      + `<span class="answer-mult">${formatMultiplier(mult)}</span>`
      + `<span class="answer-verdict">${VERDICT_LABEL[verdict]}</span>`;
    btn.addEventListener('click', () => answerMultiplier(mult));
    dom.answers.append(btn);
  });
}

function renderTypeGrid() {
  clear(dom.answers);
  dom.answers.className = 'answers type-grid';
  for (const type of TYPES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `type-chip type-${type} selectable`;
    btn.dataset.type = type;
    btn.textContent = type;
    btn.setAttribute('aria-pressed', 'false');
    btn.addEventListener('click', () => toggleType(type));
    dom.answers.append(btn);
  }
  live.check = document.createElement('button');
  live.check.type = 'button';
  live.check.className = 'primary-btn check-btn';
  live.check.textContent = 'Check';
  live.check.disabled = true;
  live.check.addEventListener('click', answerTypes);
  dom.answers.append(live.check);
}

function toggleType(type) {
  if (state.answered) return;
  if (state.selection.includes(type)) {
    state.selection = state.selection.filter((t) => t !== type);
  } else if (state.selection.length < 2) {
    state.selection = [...state.selection, type];
  } else {
    // Third pick replaces the oldest, so the grid never feels stuck.
    state.selection = [state.selection[1], type];
  }
  for (const btn of dom.answers.querySelectorAll('[data-type]')) {
    const on = state.selection.includes(btn.dataset.type);
    btn.classList.toggle('picked', on);
    btn.setAttribute('aria-pressed', String(on));
  }
  live.check.disabled = state.selection.length === 0;
}

/* ------------------------------------------------------------------ master */

function askMaster(q) {
  const matchup = document.createElement('div');
  matchup.className = 'matchup';
  matchup.append(pokemonFigure(q.attacker, {
    size: 'small',
    notes: [q.abilities.attacker, boostLabel(q.stage, q.move.cls)],
  }));

  const middle = document.createElement('div');
  middle.className = 'matchup-move';
  middle.innerHTML = `<span class="move-name">${q.move.name}</span>`
    // The move's base power is deliberately absent: recalling it is part of
    // the question at this rung. The damage class stays, because which defence
    // applies is a separate thing to know. Both are revealed in the breakdown.
    + `<span class="move-meta">${q.move.cls === 'physical' ? 'Physical' : 'Special'}</span>`
    + '<span class="matchup-arrow" aria-hidden="true">▶</span>';
  matchup.append(middle);

  matchup.append(pokemonFigure(q.defender, {
    size: 'small',
    notes: [q.abilities.defender, `${q.result.hp} HP`],
  }));
  dom.subject.append(matchup);

  dom.prompt.innerHTML = `How much of <strong>${q.defender.name}</strong>'s HP does that take?`
    + `<span class="assumptions">level ${LEVEL} · 31 IVs · no EVs · neutral nature`
    + ` · ${AVERAGE_ROLL} damage roll · abilities count · no items, weather or screens</span>`;
  renderSlider(q);
}

function renderSlider(q) {
  clear(dom.answers);
  dom.answers.className = 'answers slider-panel';

  const bar = document.createElement('div');
  bar.className = 'hp-bars';
  bar.innerHTML = `
    <span class="bar-label">your guess</span>
    <span class="hp-track"><span class="hp-fill hp-guess"></span></span>
    <span class="bar-label bar-actual" hidden>actual</span>
    <span class="hp-track hp-track-actual" hidden><span class="hp-fill hp-actual"></span></span>`;
  live.hpGuess = bar.querySelector('.hp-guess');
  live.hpActual = bar.querySelector('.hp-actual');
  live.actualLabel = bar.querySelector('.bar-actual');
  live.actualTrack = bar.querySelector('.hp-track-actual');

  const readout = document.createElement('div');
  readout.className = 'slider-readout';
  readout.innerHTML = '<strong class="slider-value">50%</strong>'
    + `<span class="slider-hp">of ${q.result.hp} HP</span>`;
  live.sliderValue = readout.querySelector('.slider-value');
  live.sliderHp = readout.querySelector('.slider-hp');

  live.slider = document.createElement('input');
  live.slider.type = 'range';
  live.slider.min = '0';
  live.slider.max = '100';
  live.slider.value = '50';
  live.slider.className = 'hp-slider';
  live.slider.setAttribute('aria-label', `Percentage of ${q.defender.name}'s HP removed`);
  live.slider.addEventListener('input', updateSlider);

  live.lock = document.createElement('button');
  live.lock.type = 'button';
  live.lock.className = 'primary-btn';
  live.lock.textContent = 'Lock it in';
  live.lock.addEventListener('click', answerSlider);

  dom.answers.append(bar, readout, live.slider, live.lock);
  updateSlider();
}

function updateSlider() {
  const value = Number(live.slider.value);
  live.hpGuess.style.width = `${value}%`;
  live.sliderValue.textContent = `${value}%`;
  live.sliderHp.textContent = `≈ ${Math.round((value / 100) * state.question.result.hp)} of ${state.question.result.hp} HP`;
}

function recordDailyEffectivenessAnswer(q, guess) {
  const d = state.daily;
  const turnResult = scoreEffectivenessTurn(q, guess);
  d.results[d.step] = turnResult;
  const guesses = d.results.map((r) => r.guess);
  const completed = d.results.length >= DAILY_EFFECTIVENESS_MODES.length;
  saveDailyGameState(d.dateKey, d.gens, 'effectiveness', {
    guesses,
    results: d.results,
    completed,
  });
  updateDailyHud();
  renderDailyProgress();
  return turnResult;
}

function answerSlider() {
  if (state.answered) return;
  const q = state.question;
  const guess = Number(live.slider.value);
  const { delta, label, correct } = gradeGuess(guess, q.answer);
  let turnPts = null;
  if (isDailyEffectiveness()) {
    state.answered = true;
    turnPts = recordDailyEffectivenessAnswer(q, guess).points;
  } else {
    scoreAnswer(correct);
  }

  live.slider.disabled = true;
  live.lock.hidden = true;
  live.actualLabel.hidden = false;
  live.actualTrack.hidden = false;
  live.hpActual.style.width = `${q.answer}%`;
  live.hpActual.classList.toggle('over', q.answer >= 100);
  dom.answers.classList.add('answered');

  const { result, move } = q;
  const stat = move.cls === 'physical' ? 'Atk' : 'Sp. Atk';
  const against_ = move.cls === 'physical' ? 'Def' : 'Sp. Def';
  const detail = [
    result.power === move.power
      ? `${move.name} ${move.power} BP`
      : `${move.name} ${move.power} → ${result.power} BP`,
    `${stat} ${result.attackStat} vs ${against_} ${result.defenseStat}`,
    `STAB ${formatMultiplier(result.stab)}`,
    `${cap(move.type)} ${formatMultiplier(result.effectiveness)}`,
    result.damage >= result.hp
      ? `${result.damage} damage to ${result.hp} HP — a KO`
      : `${result.damage} of ${result.hp} HP`,
    ...result.notes,
  ].join(' · ');

  const ptsPrefix = turnPts !== null ? `+${turnPts} pts · ` : '';
  showResult(correct, detail, {
    headline: `${label} — it takes ${q.answer}%`,
    sub: `${ptsPrefix}you said ${guess}%, ${delta === 0 ? 'exactly right' : `${delta} point${delta === 1 ? '' : 's'} off`}`,
  });
}

/* ------------------------------------------------------------------ dex ID */

// The heading for each row of the spread. A value the chart alone cannot reach
// falls back to its side of neutral: an ability has bent it, and the exact
// multiplier is printed beside the heading anyway.
const SPREAD_LABELS = new Map([
  [4, 'Doubly weak against'],
  [2, 'Weak against'],
  [1, 'Normal damage'],
  [0.5, 'Resistant to'],
  [0.25, 'Very resistant to'],
  [0, 'Immune'],
]);

function spreadLabel(mult) {
  return SPREAD_LABELS.get(mult) ?? (mult > 1 ? 'Weak against' : 'Resistant to');
}

/** The whole defensive spread, one row per multiplier, strongest first. */
function spreadTable(profile) {
  const table = document.createElement('div');
  table.className = 'spread';

  const rows = new Map();
  for (const type of TYPES) {
    if (!rows.has(profile[type])) rows.set(profile[type], []);
    rows.get(profile[type]).push(type);
  }

  for (const mult of [...rows.keys()].sort((a, b) => b - a)) {
    const row = document.createElement('div');
    row.className = `spread-row verdict-${verdictOf(mult)}`;
    const label = document.createElement('span');
    label.className = 'spread-label';
    label.innerHTML = `${spreadLabel(mult)} <em>${formatMultiplier(mult)}</em>`;
    const chips = document.createElement('span');
    chips.className = 'spread-types';
    for (const type of rows.get(mult)) chips.append(typeChip(type));
    row.append(label, chips);
    table.append(row);
  }
  return table;
}

function askDexid(q) {
  dom.prompt.innerHTML = 'Which Pokémon has this type effectiveness?'
    // Saying an ability may be in play is the fair half of hiding which one:
    // without the warning, a row the chart cannot explain looks like a bug.
    + '<span class="assumptions">an ability may be bending the chart —'
    + ' only one of the four can produce this spread</span>';
  dom.defender.className = 'defender spread-panel';
  dom.defender.append(spreadTable(q.profile));
  renderPokemonOptions(q.options);
}

function renderPokemonOptions(options) {
  clear(dom.answers);
  dom.answers.className = 'answers pokemon-options';
  options.forEach((pokemon, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'answer-btn pokemon-option';
    btn.dataset.pokemon = String(pokemon.id);

    const hint = document.createElement('span');
    hint.className = 'key-hint';
    hint.textContent = String(i + 1);
    const img = document.createElement('img');
    img.src = spriteUrl(pokemon.id);
    img.alt = '';            // the name is right underneath it
    img.width = 96;
    img.height = 96;
    const name = document.createElement('span');
    name.className = 'option-name';
    name.textContent = pokemon.name;

    btn.append(hint, img, name);
    btn.addEventListener('click', () => answerPokemon(pokemon));
    dom.answers.append(btn);
  });
}

/** Which rows the ability moved, so the odd multiplier explains itself. */
function abilityEffect(q) {
  const chart = defensiveProfile(q.pokemon);
  const moved = TYPES
    .filter((t) => chart[t] !== q.profile[t])
    .map((t) => `${cap(t)} ${formatMultiplier(chart[t])} → ${formatMultiplier(q.profile[t])}`);
  // Wonder Guard moves thirteen rows at once; listing them all would bury the
  // one thing worth reading, which is that the ability did it.
  return moved.length > 3 ? `${moved.length} of the 18 rows move` : moved.join(', ');
}

function answerPokemon(chosen) {
  if (state.answered) return;
  const q = state.question;
  const correct = chosen.id === q.answer;
  scoreAnswer(correct);

  for (const btn of dom.answers.querySelectorAll('[data-pokemon]')) {
    btn.disabled = true;
    const id = Number(btn.dataset.pokemon);
    if (id === q.answer) btn.classList.add('correct');
    else if (id === chosen.id) btn.classList.add('wrong');
    else btn.classList.add('faded');
  }

  const typing = q.pokemon.types.map(cap).join(' / ');
  showResult(correct, q.ability
    ? `${q.pokemon.name} is ${typing}, and ${q.ability} does the rest — ${abilityEffect(q)}.`
    : `${q.pokemon.name} is ${typing}, and that alone is the whole spread.`,
  { headline: `${q.pokemon.name} — ${typing}` });
}

/* -------------------------------------------------------------- stat draft */

function statQualityClass(value, direction) {
  return `stat-${statSlotQuality(value, direction)}`;
}

function askStatDraft() {
  dom.next.innerHTML = 'Play again <span class="key-hint">↵</span>';
  renderStatDraft();
}

function selectStatTier(tierId) {
  if (isDailyDraft()) return;
  if (activeTierId() === tierId) return;
  state.tier[state.mode] = tierId;
  writeJSON(TIER_KEY, state.tier);
  state.streak = 0;
  renderStreak();
  if (state.answered) {
    ask();
  } else {
    renderStatDraft();
  }
}

function renderStatDraft() {
  const q = state.question;
  const tiers = STAT_TIERS[q.mode];
  const tierId = activeTierId(q.mode);
  const tier = tiers.find((t) => t.id === tierId) || tiers[tiers.length - 1];
  const isHigh = q.direction === 'high';
  const comparison = isHigh ? '>' : '<';
  const daily = isDailyDraft();
  const dailySummary = daily && q.complete ? summarizeStatDraft(q) : null;
  const evaluation = !daily && q.complete ? evaluateStatDraft(q, tier.id) : null;

  clear(dom.subject);

  if (daily) {
    // 4-boss achievement ladder: grades the finished draft from Blastoise -> Arceus
    // (or Pikachu -> Magikarp) rather than locking into a single tier upfront.
    const clearedIds = new Set(dailySummary ? dailySummary.cleared.map((t) => t.id) : []);
    const achievedId = dailySummary?.bestTierBeat?.id || null;
    const ladder = document.createElement('div');
    ladder.className = 'boss-ladder';
    for (const t of tiers) {
      const cell = document.createElement('div');
      cell.className = 'boss-step';
      cell.dataset.tier = t.id;
      if (q.complete) {
        if (t.id === achievedId) cell.classList.add('is-cleared', 'is-achieved');
        else if (clearedIds.has(t.id)) cell.classList.add('is-cleared');
        else cell.classList.add('is-missed');
      } else if (t.id === 'extreme') {
        cell.classList.add('is-top');
      }
      const img = document.createElement('img');
      img.src = spriteUrl(t.pokemonId);
      img.alt = t.name;
      img.width = 48;
      img.height = 48;
      const nameEl = document.createElement('strong');
      nameEl.textContent = t.name;
      const bstEl = document.createElement('span');
      bstEl.className = 'boss-bst';
      bstEl.textContent = `${comparison} ${t.bst}`;
      cell.append(img, nameEl, bstEl);
      ladder.append(cell);
    }
    dom.subject.append(ladder);

    const summaryRow = document.createElement('div');
    summaryRow.className = 'draft-summary-row';
    if (dailySummary) {
      const bossChip = document.createElement('span');
      bossChip.className = `pokemon-note draft-total ${dailySummary.clearedCount > 0 ? 'is-good' : 'is-bad'}`;
      if (dailySummary.bestTierBeat) {
        const verb = isHigh ? 'Beat' : 'Under';
        bossChip.textContent = `${verb} ${dailySummary.bestTierBeat.name} (${dailySummary.clearedCount}/${dailySummary.totalTiers})`;
      } else {
        bossChip.textContent = `0/${dailySummary.totalTiers} bosses`;
      }
      const totalChip = document.createElement('span');
      totalChip.className = 'pokemon-note';
      totalChip.textContent = `Team total ${dailySummary.total} BST`;
      const picksChip = document.createElement('span');
      picksChip.className = 'pokemon-note';
      picksChip.textContent = `${dailySummary.optimalPicks}/${dailySummary.choiceCount} optimal picks`;
      summaryRow.append(bossChip, totalChip, picksChip);
    } else {
      const rangeChip = document.createElement('span');
      rangeChip.className = 'pokemon-note';
      rangeChip.textContent = isHigh
        ? `Climb ${tiers[0].name} (${tiers[0].bst}) → ${tiers[tiers.length - 1].name} (${tiers[tiers.length - 1].bst})`
        : `Drop ${tiers[0].name} (${tiers[0].bst}) → ${tiers[tiers.length - 1].name} (${tiers[tiers.length - 1].bst})`;
      const progChip = document.createElement('span');
      progChip.className = 'pokemon-note';
      progChip.textContent = `${q.picksMade} / 6 locked`;
      summaryRow.append(rangeChip, progChip);
    }
    dom.subject.append(summaryRow);
  } else {
    // 4-tier selector pills inside unlimited mode.
    const picker = document.createElement('div');
    picker.className = 'tier-picker';
    for (const t of tiers) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `tier-btn${t.id === tier.id ? ' on' : ''}`;
      btn.dataset.tier = t.id;
      btn.setAttribute('aria-pressed', String(t.id === tier.id));
      btn.innerHTML = `<strong>${t.label}</strong><span>${t.name} · ${t.bst}</span>`;
      btn.addEventListener('click', () => selectStatTier(t.id));
      picker.append(btn);
    }
    dom.subject.append(picker);

    // Target Pokémon banner: sprite, goal, and progress/revealed total.
    const target = document.createElement('div');
    target.className = 'draft-target';

    const img = document.createElement('img');
    img.src = spriteUrl(tier.pokemonId);
    img.alt = tier.name;
    img.width = 96;
    img.height = 96;

    const info = document.createElement('div');
    info.className = 'draft-target-info';
    const goal = document.createElement('div');
    goal.className = 'draft-goal';
    goal.innerHTML = isHigh
      ? `Beat <strong>${tier.name}</strong>`
      : `Stay below <strong>${tier.name}</strong>`;
    const meta = document.createElement('div');
    meta.className = 'draft-meta';
    const goalChip = document.createElement('span');
    goalChip.className = 'pokemon-note';
    goalChip.textContent = `Target ${comparison} ${tier.bst} BST`;
    const progressChip = document.createElement('span');
    if (evaluation) {
      progressChip.className = `pokemon-note draft-total ${evaluation.won ? 'is-good' : 'is-bad'}`;
      progressChip.textContent = `Team total ${evaluation.total}`;
    } else {
      progressChip.className = 'pokemon-note';
      progressChip.textContent = `${q.picksMade} / 6 locked`;
    }
    meta.append(goalChip, progressChip);
    info.append(goal, meta);
    target.append(img, info);
    dom.subject.append(target);
  }

  // Round prompt (never reveals any stat until all 6 are locked).
  const finalRoll = q.picksMade === STAT_SLOTS.length - 1;
  const openSlotIndex = q.locked.findIndex((p) => !p);
  if (q.complete) {
    if (dailySummary) {
      dom.prompt.innerHTML = `All 6 base stats revealed — total <strong>${dailySummary.total}</strong> BST.`
        + '<span class="assumptions">tap any Pokémon or pick pill to inspect how your choice ranked against that round\'s options</span>';
    } else {
      dom.prompt.innerHTML = `All 6 base stats revealed — total ${evaluation.total} vs ${comparison} ${tier.bst}.`
        + '<span class="assumptions">tap any Pokémon below to see how your pick ranked against that round\'s options</span>';
    }
  } else if (finalRoll) {
    const slot = STAT_SLOTS[openSlotIndex];
    const finalMon = q.offered[openSlotIndex];
    dom.prompt.innerHTML = `Final slot (<strong>${slot.label}</strong>) — lock in <strong>${finalMon.name}</strong> to reveal all 6 stats.`;
  } else {
    const goalWord = isHigh ? 'highest' : 'lowest';
    dom.prompt.innerHTML = `Pick ${q.picksMade + 1} of 6 — choose the <strong>${goalWord}</strong> base stat.`
      + '<span class="assumptions">remaining slots reroll after each pick · stats stay hidden until all 6 are locked</span>';
  }

  // Six stat slot cards.
  clear(dom.answers);
  dom.answers.className = 'answers stat-grid';
  STAT_SLOTS.forEach((slot) => {
    const mon = q.offered[slot.index];
    const isLocked = Boolean(q.locked[slot.index]);
    const isFinal = !q.complete && finalRoll && !isLocked;
    const isInspected = q.complete && state.inspectedSlot === slot.index;
    const pickInfo = q.complete ? rankStatPick(q, slot.index) : null;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'stat-slot';
    if (q.complete) {
      btn.classList.add('revealed');
      if (isInspected) btn.classList.add('inspected');
      btn.setAttribute('aria-pressed', String(isInspected));
    } else if (isLocked) {
      btn.classList.add('locked');
    } else if (isFinal) {
      btn.classList.add('final-slot');
    }
    btn.dataset.slot = String(slot.index);
    btn.dataset.pokemon = String(mon.id);
    btn.disabled = !q.complete && isLocked;

    const head = document.createElement('span');
    head.className = 'stat-slot-head';
    const key = document.createElement('span');
    key.className = 'key-hint';
    key.textContent = String(slot.index + 1);
    const statLabel = document.createElement('span');
    statLabel.className = 'stat-slot-label';
    statLabel.textContent = slot.label;
    head.append(key, statLabel);

    if (q.complete && pickInfo) {
      const tag = document.createElement('span');
      if (pickInfo.totalOptions === 1) {
        tag.className = 'stat-tag tag-locked';
        tag.textContent = 'Final';
      } else {
        const cls = pickInfo.rank === 1
          ? 'tag-rank-best'
          : pickInfo.rank === 2 && pickInfo.totalOptions > 2 ? 'tag-rank-mid' : 'tag-rank-low';
        tag.className = `stat-tag ${cls}`;
        tag.textContent = `#${pickInfo.rank}/${pickInfo.totalOptions}`;
      }
      head.append(tag);
    } else if (!q.complete && isLocked) {
      const tag = document.createElement('span');
      tag.className = 'stat-tag tag-locked';
      tag.textContent = 'Locked';
      head.append(tag);
    } else if (isFinal) {
      const tag = document.createElement('span');
      tag.className = 'stat-tag tag-final';
      tag.textContent = 'Final';
      head.append(tag);
    }

    const sprite = document.createElement('img');
    sprite.src = spriteUrl(mon.id);
    sprite.alt = '';
    sprite.width = 96;
    sprite.height = 96;

    const name = document.createElement('span');
    name.className = 'option-name';
    name.textContent = mon.name;

    const footer = document.createElement('span');
    footer.className = 'stat-slot-value';
    if (q.complete) {
      const val = mon.stats[slot.index];
      const qual = statQualityClass(val, q.direction);
      const pct = Math.min(100, Math.round((val / 180) * 100));
      footer.classList.add(qual);
      const num = document.createElement('strong');
      num.className = 'stat-num';
      num.textContent = String(val);
      const bar = document.createElement('span');
      bar.className = 'stat-bar';
      const fill = document.createElement('span');
      fill.className = 'stat-bar-fill';
      fill.style.width = `${pct}%`;
      bar.append(fill);
      footer.append(num, bar);
    } else if (isLocked) {
      footer.classList.add('stat-hidden');
      footer.textContent = '???';
    } else if (isFinal) {
      footer.classList.add('stat-cue');
      footer.textContent = 'Lock & reveal';
    } else {
      footer.classList.add('stat-cue');
      footer.textContent = `Pick ${slot.short}`;
    }

    btn.append(head, sprite, name, footer);
    btn.addEventListener('click', () => {
      if (q.complete) inspectStatSlot(slot.index);
      else chooseStatSlot(slot.index);
    });
    dom.answers.append(btn);
  });

  if (q.complete && state.inspectedSlot !== null) {
    const panel = renderPickReview(q, state.inspectedSlot);
    if (panel) dom.answers.append(panel);
  }

  if (finalRoll && !q.complete) {
    live.reveal = document.createElement('button');
    live.reveal.type = 'button';
    live.reveal.className = 'primary-btn reveal-btn';
    live.reveal.innerHTML = 'Lock in &amp; Reveal <span class="key-hint">↵</span>';
    live.reveal.addEventListener('click', () => chooseStatSlot(openSlotIndex));
    dom.answers.append(live.reveal);
  }
}

function inspectStatSlot(slotIndex) {
  if (!state.question?.complete) return;
  state.inspectedSlot = state.inspectedSlot === slotIndex ? null : slotIndex;
  renderStatDraft();
  for (const pill of dom.resultExtra.querySelectorAll('.pick-grade-pill')) {
    pill.classList.toggle('is-inspected', Number(pill.dataset.slot) === state.inspectedSlot);
  }
}

function renderPickReview(q, slotIndex) {
  const info = rankStatPick(q, slotIndex);
  if (!info) return null;

  const isHigh = q.direction === 'high';
  const chosenSlot = STAT_SLOTS[slotIndex];
  const bestSlot = STAT_SLOTS[info.best.slotIndex];
  const tiedFirst = info.ranked.filter((r) => r.rank === 1).length > 1;

  const panel = document.createElement('section');
  panel.className = 'pick-review card';
  panel.dataset.inspectedSlot = String(slotIndex);

  const head = document.createElement('div');
  head.className = 'pick-review-head';

  const titleWrap = document.createElement('div');
  titleWrap.className = 'pick-review-title-wrap';
  const kicker = document.createElement('div');
  kicker.className = 'pick-review-kicker';
  kicker.textContent = `Pick ${info.pickNumber} of 6 · ${chosenSlot.label}`;

  const verdict = document.createElement('p');
  verdict.className = 'pick-review-verdict';
  if (info.totalOptions === 1) {
    verdict.textContent = `${info.chosen.pokemon.name} (${info.chosen.value}) was the only option remaining on the final roll.`;
  } else if (info.rank === 1) {
    verdict.classList.add('is-good');
    verdict.textContent = tiedFirst
      ? `Tied for best pick (#1 of ${info.totalOptions}) — ${info.chosen.pokemon.name} (${info.chosen.value}).`
      : `Best pick (#1 of ${info.totalOptions}) — ${info.chosen.pokemon.name} (${info.chosen.value}).`;
  } else {
    const dirWord = isHigh ? 'higher' : 'lower';
    verdict.textContent = `Ranked #${info.rank} of ${info.totalOptions} — ${info.best.pokemon.name}'s ${bestSlot.label} (${info.best.value}) was ${info.diffFromBest} ${dirWord}.`;
  }
  titleWrap.append(kicker, verdict);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'pick-review-close';
  closeBtn.setAttribute('aria-label', 'Close pick breakdown');
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', () => {
    state.inspectedSlot = null;
    renderStatDraft();
    for (const pill of dom.resultExtra.querySelectorAll('.pick-grade-pill')) {
      pill.classList.remove('is-inspected');
    }
  });

  head.append(titleWrap, closeBtn);
  panel.append(head);

  const list = document.createElement('div');
  list.className = 'pick-review-list';
  for (const opt of info.ranked) {
    const optSlot = STAT_SLOTS[opt.slotIndex];
    const row = document.createElement('div');
    row.className = 'pick-option';
    if (opt.isChosen) row.classList.add('is-chosen');
    else if (opt.rank === 1 && info.totalOptions > 1) row.classList.add('is-best');

    const rankEl = document.createElement('span');
    rankEl.className = 'pick-rank';
    rankEl.textContent = `#${opt.rank}`;

    const sprite = document.createElement('img');
    sprite.src = spriteUrl(opt.pokemon.id);
    sprite.alt = '';
    sprite.width = 48;
    sprite.height = 48;

    const main = document.createElement('div');
    main.className = 'pick-option-main';
    const topLine = document.createElement('div');
    topLine.className = 'pick-option-name-row';
    const nameEl = document.createElement('strong');
    nameEl.textContent = opt.pokemon.name;
    topLine.append(nameEl);
    if (opt.isChosen) {
      const badge = document.createElement('span');
      badge.className = 'stat-tag tag-chosen';
      badge.textContent = 'Your pick';
      topLine.append(badge);
    } else if (opt.rank === 1 && info.totalOptions > 1) {
      const badge = document.createElement('span');
      badge.className = 'stat-tag tag-rank-best';
      badge.textContent = 'Best';
      topLine.append(badge);
    }
    const statSub = document.createElement('span');
    statSub.className = 'pick-option-stat';
    statSub.textContent = optSlot.label;
    main.append(topLine, statSub);

    const valWrap = document.createElement('div');
    valWrap.className = `pick-option-val ${statQualityClass(opt.value, q.direction)}`;
    const valNum = document.createElement('strong');
    valNum.textContent = String(opt.value);
    const bar = document.createElement('span');
    bar.className = 'stat-bar';
    const fill = document.createElement('span');
    fill.className = 'stat-bar-fill';
    fill.style.width = `${Math.min(100, Math.round((opt.value / 180) * 100))}%`;
    bar.append(fill);
    valWrap.append(valNum, bar);

    row.append(rankEl, sprite, main, valWrap);
    list.append(row);
  }

  panel.append(list);
  return panel;
}

function statDraftHeadlineAndDetail(draft, tierId, { includeOptimal = false } = {}) {
  const res = evaluateStatDraft(draft, tierId);
  const { total, tier, won, margin, bestTierBeat } = res;
  const isHigh = draft.direction === 'high';
  let headline;
  if (won) {
    headline = isHigh
      ? `Victory — ${total} beats ${tier.name} (${tier.bst})`
      : `Victory — ${total} stays under ${tier.name} (${tier.bst})`;
  } else if (margin === 0) {
    const needed = isHigh ? tier.bst + 1 : tier.bst - 1;
    headline = `Tied ${tier.name} (${tier.bst}) — needed ${needed}`;
  } else {
    headline = isHigh
      ? `Short by ${Math.abs(margin)} — ${total} vs ${tier.name} (${tier.bst})`
      : `Over by ${Math.abs(margin)} — ${total} vs ${tier.name} (${tier.bst})`;
  }

  const parts = STAT_SLOTS.map((s) => `${s.short} ${draft.locked[s.index].stats[s.index]}`);
  const tiers = STAT_TIERS[draft.mode];
  const currentIdx = tiers.findIndex((t) => t.id === tier.id);
  const bestIdx = bestTierBeat ? tiers.findIndex((t) => t.id === bestTierBeat.id) : -1;
  let extra = '';
  if (bestTierBeat && bestIdx > currentIdx) {
    extra = isHigh
      ? ` · Also beats ${bestTierBeat.name} (${bestTierBeat.bst})!`
      : ` · Also stays under ${bestTierBeat.name} (${bestTierBeat.bst})!`;
  } else if (!won && bestTierBeat) {
    extra = isHigh
      ? ` · Still beats ${bestTierBeat.name} (${bestTierBeat.bst}).`
      : ` · Still stays under ${bestTierBeat.name} (${bestTierBeat.bst}).`;
  }

  let prefix = '';
  if (includeOptimal) {
    const s = summarizeStatDraft(draft, tierId);
    prefix = `${s.optimalPicks}/${s.choiceCount} optimal picks · `;
  }

  return { won, headline, detail: `${prefix}${parts.join(' + ')} = ${total}${extra}` };
}

function showDailyStatDraftResult(draft) {
  const d = state.daily;
  const s = summarizeStatDraft(draft);
  const isHigh = draft.direction === 'high';
  const passed = s.clearedCount > 0;

  let headline;
  if (s.clearedCount === s.totalTiers) {
    headline = isHigh
      ? `Top Rank — ${s.total} beats ${s.bestTierBeat.name} (${s.bestTierBeat.bst})!`
      : `Top Rank — ${s.total} stays under ${s.bestTierBeat.name} (${s.bestTierBeat.bst})!`;
  } else if (s.bestTierBeat) {
    const verb = isHigh ? 'Beat' : 'Under';
    const gap = s.marginToNext === 0
      ? `tied ${s.nextTier.name}`
      : isHigh
        ? `${Math.abs(s.marginToNext)} short of ${s.nextTier.name}`
        : `${Math.abs(s.marginToNext)} over ${s.nextTier.name}`;
    headline = `${verb} ${s.bestTierBeat.name} (${s.clearedCount}/${s.totalTiers}) — ${s.total} BST · ${gap}`;
  } else if (s.marginToNext === 0) {
    const needed = isHigh ? s.nextTier.bst + 1 : s.nextTier.bst - 1;
    headline = `Tied ${s.nextTier.name} (${s.nextTier.bst}) — needed ${needed}`;
  } else {
    headline = isHigh
      ? `${s.total} BST — ${Math.abs(s.marginToNext)} short of ${s.nextTier.name} (${s.nextTier.bst})`
      : `${s.total} BST — ${Math.abs(s.marginToNext)} over ${s.nextTier.name} (${s.nextTier.bst})`;
  }

  const parts = STAT_SLOTS.map((slot) => `${slot.short} ${draft.locked[slot.index].stats[slot.index]}`);
  const detail = `${s.optimalPicks}/${s.choiceCount} optimal picks · ${parts.join(' + ')} = ${s.total}`;

  dom.next.hidden = true;
  clear(dom.resultExtra);
  dom.resultExtra.hidden = false;

  // Individual pick grades in draft order (clickable to open that round's review).
  const pickStrip = document.createElement('div');
  pickStrip.className = 'pick-grade-strip';
  for (const p of s.pickGrades) {
    const slot = STAT_SLOTS[p.slotIndex];
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = `pick-grade-pill is-${p.tier}`;
    if (state.inspectedSlot === p.slotIndex) pill.classList.add('is-inspected');
    pill.dataset.slot = String(p.slotIndex);
    const labelEl = document.createElement('span');
    labelEl.textContent = `P${p.pickNumber} · ${slot.short}`;
    const rankEl = document.createElement('strong');
    rankEl.textContent = p.totalOptions === 1 ? 'Final' : `#${p.rank}/${p.totalOptions}`;
    pill.append(labelEl, rankEl);
    pill.addEventListener('click', () => inspectStatSlot(p.slotIndex));
    pickStrip.append(pill);
  }

  const actions = document.createElement('div');
  actions.className = 'action-row';
  const shareBtn = makeShareButton(
    'Share Score',
    () => formatStatDraftShare({
      dateKey: d.dateKey,
      gens: d.gens,
      draft,
      url: currentShareBaseUrl(),
    }),
    dom.resultExtra,
  );
  const hubBtn = document.createElement('button');
  hubBtn.type = 'button';
  hubBtn.className = 'secondary-btn';
  hubBtn.textContent = '← Daily Hub';
  hubBtn.addEventListener('click', () => showHome('daily'));
  actions.append(shareBtn, hubBtn);

  for (const btn of unfinishedDailyButtons(d.gameId, d.dateKey, d.gens)) {
    actions.append(btn);
  }

  const countdown = document.createElement('p');
  countdown.className = 'summary-countdown js-daily-countdown';
  countdown.dataset.dailyDate = d.dateKey;
  countdown.textContent = `Next daily in ${formatCountdown(msUntilNextPstMidnight())} · resets midnight PST`;

  dom.resultExtra.append(pickStrip, actions, countdown);
  showResult(passed, detail, { headline, focusNext: false });
}

function chooseStatSlot(slotIndex) {
  if (state.answered) return;
  const before = state.question;
  if (!before || before.complete || before.locked[slotIndex]) return;

  const next = pickStatSlot(before, slotIndex);
  state.question = next;

  if (isDailyDraft()) {
    state.daily.picks.push(slotIndex);
    saveDailyGameState(state.daily.dateKey, state.daily.gens, state.daily.gameId, {
      picks: state.daily.picks.slice(),
      completed: next.complete,
    });
    updateDailyHud();
    if (!next.complete) {
      renderStatDraft();
      return;
    }
    state.answered = true;
    renderStatDraft();
    showDailyStatDraftResult(next);
    return;
  }

  if (!next.complete) {
    renderStatDraft();
    return;
  }

  const tierId = activeTierId(next.mode);
  const { won, headline, detail } = statDraftHeadlineAndDetail(next, tierId);
  scoreAnswer(won);
  renderStatDraft();
  showResult(won, detail, { headline });
}

/* ----------------------------------------------------------------- scoring */

function scoreAnswer(correct) {
  state.answered = true;
  state.streak = correct ? state.streak + 1 : 0;
  const key = bestKey();
  if (state.streak > (state.best[key] || 0)) {
    state.best[key] = state.streak;
    writeJSON(BEST_KEY, state.best);
  }
  renderStreak();
}

function answerMultiplier(chosen) {
  if (state.answered) return;
  const q = state.question;
  const correct = chosen === q.answer;
  if (isDailyEffectiveness()) {
    state.answered = true;
    recordDailyEffectivenessAnswer(q, chosen);
  } else {
    scoreAnswer(correct);
  }

  for (const btn of dom.answers.querySelectorAll('[data-multiplier]')) {
    btn.disabled = true;
    if (Number(btn.dataset.multiplier) === q.answer) btn.classList.add('correct');
    else if (Number(btn.dataset.multiplier) === chosen) btn.classList.add('wrong');
  }

  // Reveal whatever the question withheld — the move's type, the defender's
  // typing, or both. Easy and Medium hid nothing, so leave their chips alone.
  if (q.move || q.pokemon) {
    clear(dom.defender);
    if (q.move) {
      dom.defender.append(typeChip(q.move.type, { size: 'big' }));
      const arrow = document.createElement('span');
      arrow.className = 'reveal-arrow';
      arrow.textContent = '→';
      dom.defender.append(arrow);
    }
    for (const t of q.defenderTypes) dom.defender.append(typeChip(t, { size: 'big' }));
  }

  showResult(correct, effectivenessDetail(q), {
    headline: `${VERDICT_LABEL[q.verdict]} — ${formatMultiplier(q.multiplier)}`,
  });
}

function answerTypes() {
  if (state.answered || state.selection.length === 0) return;
  const q = state.question;
  const correct = sameTypes(state.selection, q.answer);
  scoreAnswer(correct);

  live.check.hidden = true;
  for (const btn of dom.answers.querySelectorAll('[data-type]')) {
    btn.disabled = true;
    const isAnswer = q.answer.includes(btn.dataset.type);
    const picked = state.selection.includes(btn.dataset.type);
    if (isAnswer) btn.classList.add('correct');
    else if (picked) btn.classList.add('wrong');
    else btn.classList.add('faded');
  }

  clear(dom.defender);
  for (const t of q.answer) dom.defender.append(typeChip(t, { size: 'big' }));
  showResult(correct, `${q.pokemon.name} is ${q.answer.map(cap).join(' / ')}.`, {
    headline: q.answer.map(cap).join(' / '),
  });
}

/** "Fire → Grass 2× · Poison 1× = 2×" — the arithmetic behind the verdict. */
function effectivenessDetail(q) {
  const parts = q.defenderTypes.map((t) => `${cap(t)} ${formatMultiplier(against(q.attacker, t))}`);
  const sum = q.defenderTypes.length > 1
    ? `${parts.join(' · ')} = ${formatMultiplier(q.multiplier)}`
    : parts[0];
  const source = q.move ? `${q.move.name} (${cap(q.attacker)})` : cap(q.attacker);
  return `${source} → ${sum}`;
}

function showResult(correct, detail, { headline, sub = '', focusNext = true }) {
  dom.result.classList.toggle('is-correct', correct);
  dom.result.classList.toggle('is-wrong', !correct);
  const rawHeadline = state.question.mode === 'master' || isStatDraftMode(state.question.mode);
  dom.resultHeadline.textContent = rawHeadline
    ? headline
    : `${correct ? 'Correct' : 'Not quite'} — ${headline}`;
  dom.resultDetail.textContent = sub ? `${sub} · ${detail}` : detail;
  dom.result.hidden = false;
  if (focusNext && !dom.next.hidden) dom.next.focus({ preventScroll: true });
}

/* ------------------------------------------------------------------ wiring */

dom.tabDaily.addEventListener('click', () => setHomeTab('daily'));
dom.tabUnlimited.addEventListener('click', () => setHomeTab('unlimited'));
dom.back.addEventListener('click', () => showHome(state.daily ? 'daily' : 'unlimited'));
dom.next.addEventListener('click', advanceQuiz);

document.addEventListener('keydown', (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (!dom.dailySummary.hidden) {
    if (event.key === 'Escape') showHome('daily');
    return;
  }
  if (!state.mode) return;
  if (state.answered && (event.key === 'Enter' || event.key === ' ')) {
    if (isDailyDraft()) return;
    event.preventDefault();
    advanceQuiz();
    return;
  }
  if (event.key === 'Escape') {
    showHome(state.daily ? 'daily' : 'unlimited');
    return;
  }
  if (state.answered) {
    if (isStatDraftMode(state.question?.mode)) {
      const slot = Number(event.key) - 1;
      if (slot >= 0 && slot < STAT_SLOTS.length) inspectStatSlot(slot);
    }
    return;
  }
  if (state.question.mode === 'master') {
    if (event.key === 'Enter') {
      event.preventDefault();
      answerSlider();
    }
    return;
  }
  if (isStatDraftMode(state.question.mode)) {
    if ((event.key === 'Enter' || event.key === ' ') && state.question.picksMade === STAT_SLOTS.length - 1) {
      event.preventDefault();
      const openIdx = state.question.locked.findIndex((p) => !p);
      if (openIdx >= 0) chooseStatSlot(openIdx);
      return;
    }
    const slot = Number(event.key) - 1;
    if (slot >= 0 && slot < STAT_SLOTS.length) chooseStatSlot(slot);
    return;
  }
  if (state.question.mode === 'dexid') {
    const pick = Number(event.key) - 1;
    const options = state.question.options;
    if (pick >= 0 && pick < options.length) answerPokemon(options[pick]);
    return;
  }
  if (state.question.mode === 'typeid') return;
  const index = Number(event.key) - 1;
  const options = state.question.options;
  if (index >= 0 && index < options.length) answerMultiplier(options[index]);
});

setHomeTab(state.homeTab);
renderDailyCards();
renderModeCards();
tickDailyClock();
setInterval(tickDailyClock, 1000);

loadPokemon()
  .then((all) => {
    state.all = all;
    state.loaded = true;
    renderGenFilter();
    renderDailyCards();
    renderModeCards();
  })
  .catch((err) => {
    const banner = document.createElement('p');
    banner.className = 'load-error';
    banner.textContent = `Could not start: ${err.message}.`;
    dom.home.prepend(banner);
    dom.genFilter.textContent = '';
  });
