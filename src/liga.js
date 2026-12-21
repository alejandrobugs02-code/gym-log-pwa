// Liga: rango y puntos por sesión. Puro (sin DOM ni base de datos) y reproducible:
// todo se recalcula desde las series, así que corregir una serie corrige los puntos.
//
// Dos capas, como en un juego de clasificatorias:
//  1. Nivel real: el motor de fuerza de scripts/sistema-fisico/competicion.py, portado
//     aquí para que funcione sin señal. test/liga.test.mjs comprueba que den lo mismo.
//  2. Puntos de liga: cada sesión suma o resta al compararse con la vez anterior. El
//     nivel real tira de ellos: si vas por encima, ganas menos y pierdes más.
//
// centro.py incrusta este mismo archivo en el PC. No importar nada más que baremos.js.

import { BAREMOS } from './baremos.js';

export const AREAS = ['Pecho', 'Espalda', 'Hombros', 'Brazos', 'Pierna anterior', 'Cadena posterior'];
export const RANKS = ['Bronce', 'Plata', 'Oro', 'Platino', 'Esmeralda', 'Diamante', 'Maestro'];
const LIMITS = [0, 20, 40, 60, 80, 90, 95];
const DIV = ['IV', 'III', 'II', 'I'];
const WINDOW = 112;

// Área, subgrupo, tabla y qué peso usa la tabla. Igual que ANCHORS en competicion.py.
export const ANCHORS = {
  'press-inclinado-mancuernas': [0, 'pecho', 'incline-dumbbell-bench-press', 'mancuerna'],
  'jalon-pecho-neutro': [1, 'dorsal', 'lat-pulldown', 'pila'],
  'elevacion-lateral-mancuernas': [2, 'lateral', 'dumbbell-lateral-raise', 'mancuerna'],
  'curl-scott-barra-z': [3, 'biceps', 'preacher-curl', 'total'],
  'curl-martillo-mancuernas': [3, 'biceps', 'hammer-curl', 'mancuerna'],
  'curl-inclinado-mancuernas': [3, 'biceps', 'incline-dumbbell-curl', 'mancuerna'],
  'pushdown-triceps-cuerda': [3, 'triceps', 'tricep-rope-pushdown', 'pila'],
  'sentadilla-profunda-smith': [4, 'cuadriceps', 'smith-machine-squat', 'total'],
  'hack-squat': [4, 'cuadriceps', 'hack-squat', 'total'],
  'peso-muerto-rumano-mancuernas': [5, 'femoral', 'dumbbell-romanian-deadlift', 'mancuerna'],
};

// Las series anteriores al 20-dic-2026 no guardaban qué peso se anotó.
const LEGACY = {
  'rutina-6d-v3': {
    'press-inclinado-mancuernas': 'mancuerna',
    'curl-inclinado-mancuernas': 'mancuerna',
    'curl-martillo-mancuernas': 'mancuerna',
    'elevacion-lateral-mancuernas': 'mancuerna',
    'peso-muerto-rumano-mancuernas': 'total',
    'curl-scott-barra-z': 'total',
    'sentadilla-profunda-smith': 'total',
  },
};

// Reglas de juego de los puntos por sesión.
export const RULES = {
  perPercent: 8,     // puntos por cada 1 % de mejora media: una rep más en todo ≈ 20
  minExercises: 5,   // hacer un solo ejercicio no mueve el rango como una sesión entera
  capPercent: 6,     // tope por ejercicio, unas dos repeticiones: una máquina distinta no decide la sesión
  deadPercent: 0.75, // por debajo de esto es lo mismo
  newWeight: 1.5,    // un peso nunca hecho cuenta a favor aunque bajen las reps
  heavierDrop: -6,   // subir de peso no resta mientras la fuerza estimada no caiga más que esto
  pull: 200,         // puntos de distancia al nivel real que duplican o anulan el efecto
  maxDelta: 30,
};

const mix = (a, b, t) => a + t * (b - a);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const dayNumber = (iso) => {
  const [y, m, d] = String(iso).split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
};
export const daysBetween = (from, to) => dayNumber(to) - dayNumber(from);

export function estimatedMax(load, reps) {
  if (reps === 1) return load;
  const epley = load * (1 + reps / 30);
  if (reps >= 10) return epley;
  return mix((load * 36) / (37 - reps), epley, clamp((reps - 8) / 2, 0, 1));
}

// --- nivel real ---------------------------------------------------------------

export function strengthIndex(ref, bw, strength) {
  const w = BAREMOS.bodyweights;
  if (bw === null || bw === undefined || bw < w[0] || bw > w[w.length - 1]) return null;
  const rows = BAREMOS.thresholds[ref];
  const i = Math.max(1, w.findIndex((x) => x >= bw));
  const t = (bw - w[i - 1]) / (w[i] - w[i - 1]);
  let prev = 0;
  let level = 0;
  for (let k = 0; k < BAREMOS.levels.length; k += 1) {
    const threshold = mix(rows[i - 1][k], rows[i][k], t);
    if (strength <= threshold) return mix(level, BAREMOS.levels[k], (strength - prev) / (threshold - prev));
    prev = threshold;
    level = BAREMOS.levels[k];
  }
  return level;
}

function scorePoints(score) {
  let k = 0;
  while (k < LIMITS.length - 1 && score >= LIMITS[k + 1]) k += 1;
  return k < RANKS.length - 1
    ? 400 * k + Math.floor((400 * (score - LIMITS[k])) / (LIMITS[k + 1] - LIMITS[k]))
    : 400 * k;
}

/** Para Diamante todas las áreas deben ser Platino; para Maestro, Esmeralda. */
function ceiling(weakest) {
  if (weakest === null || weakest === undefined) return Infinity;
  if (weakest < 60) return 1999;
  return weakest < 80 ? 2399 : Infinity;
}

/** Puntos acumulados → liga y división. */
export function rankOf(points) {
  const pts = Math.max(0, Math.round(points));
  const tier = Math.min(RANKS.length - 1, Math.floor(pts / 400));
  const top = tier === RANKS.length - 1;
  const rem = pts - tier * 400;
  return {
    pts,
    tier,
    label: RANKS[tier] + (top ? '' : ` ${DIV[Math.floor(rem / 100)]}`),
    progress: top ? 100 : rem % 100,
    missing: top ? null : 100 - (rem % 100),
  };
}

export const rankOfScore = (score) => (score === null ? null : rankOf(scorePoints(score)));

/** Descuento por días sin sesión registrada. Se levanta al volver a entrenar. */
export function decay(gap) {
  return 5 * clamp(gap - 14, 0, 7) + 10 * clamp(gap - 21, 0, 9);
}

/** Cada máquina de un ejercicio lleva su propio historial. */
const keyOf = (set) => (set.machine ? `${set.exerciseId}@${set.machine}` : set.exerciseId);

const modeOf = (set, session) => set.loadMode || LEGACY[session.release]?.[set.exerciseId] || null;

/** Mejor serie válida por ejercicio, día de rutina y fecha. */
function collectSamples(sessions, setsBySession) {
  const samples = new Map();
  for (const session of sessions) {
    for (const s of setsBySession.get(session.id)) {
      const anchor = ANCHORS[s.exerciseId];
      if (!anchor) continue;
      const mode = modeOf(s, session);
      let kg = s.kg;
      if (!(kg > 0) || !(s.reps >= 1 && s.reps <= 15) || s.rir === null || s.rir < 0 || s.rir > 2) continue;
      if (anchor[3] === 'mancuerna' && mode === 'total') kg /= 2;
      else if (mode !== anchor[3] && !(mode === null && anchor[3] === 'pila')) continue;
      const strength = estimatedMax(kg, s.reps);
      const key = `${keyOf(s)}|${session.dayId}`;
      if (!samples.has(key)) samples.set(key, { slug: s.exerciseId, machine: s.machine || null, series: [] });
      const { series } = samples.get(key);
      const last = series[series.length - 1];
      if (last?.date !== session.date) series.push({ date: session.date, strength });
      else if (strength > last.strength) last.strength = strength;
    }
  }
  return [...samples.values()];
}

/** Índice de cada una de las seis áreas en una fecha; null si falta información. */
function areasAt(samples, date, bw) {
  const selected = new Map();
  for (const { slug, machine, series } of samples) {
    const window = series.filter((s) => {
      const age = daysBetween(s.date, date);
      return age >= 0 && age < WINDOW;
    }).slice(-3);
    // Una máquina nueva vista una sola vez todavía no reemplaza a la de referencia.
    if (!window.length || (machine && window.length < 2)) continue;
    const [area, group, ref] = ANCHORS[slug];
    const key = area === 4 ? group : slug;
    const newest = window[window.length - 1].date;
    if (selected.has(key) && selected.get(key).date >= newest) continue;
    selected.set(key, { group, ref, date: newest, window });
  }
  const buckets = {};
  for (const { group, ref, window } of selected.values()) {
    if (window.length < 2) continue;
    const score = strengthIndex(ref, bw, median(window.map((s) => s.strength)));
    if (score !== null) (buckets[group] ||= []).push(score);
  }
  return AREAS.map((_, i) => {
    const groups = [...new Set(Object.values(ANCHORS).filter((a) => a[0] === i).map((a) => a[1]))];
    return groups.every((g) => buckets[g]) ? mean(groups.map((g) => mean(buckets[g]))) : null;
  });
}

function weightAt(weights, date) {
  const past = weights.filter((w) => w.kg > 0 && w.date <= date);
  if (!past.length) return { bw: null, date: null };
  const last = past.reduce((a, w) => (w.date > a ? w.date : a), past[0].date);
  return { bw: median(past.filter((w) => daysBetween(w.date, last) < 7).map((w) => w.kg)), date: last };
}

/** Nivel real en una fecha: { pts, weakest } o null si falta algún área. */
function levelAt(samples, date, bw) {
  const scores = areasAt(samples, date, bw);
  if (scores.includes(null)) return { scores, level: null };
  const weakest = Math.min(...scores);
  return { scores, level: { pts: Math.min(scorePoints(mean(scores)), ceiling(weakest)), weakest } };
}

// --- puntos por sesión --------------------------------------------------------

/** Fuerza de una serie. Hasta dos repeticiones en reserva cuentan: dejar una no es retroceder. */
function setStrength(s, bw) {
  const load = s.mode === 'lastre' ? s.load + (bw || 65) : s.load;
  return load > 0 && s.reps > 0 ? estimatedMax(load, s.reps + Math.min(2, s.rir || 0)) : 0;
}

/** Bloque de un ejercicio en una sesión, con el peso en la unidad en que se compara. */
function blockOf(sets, session) {
  const rows = sets.map((s) => {
    const mode = modeOf(s, session);
    const half = ANCHORS[s.exerciseId]?.[3] === 'mancuerna' && mode === 'total';
    return {
      load: half ? s.kg / 2 : s.kg,
      reps: s.reps,
      rir: s.rir,
      mode: half ? 'mancuerna' : (mode || (s.defaultMode === 'lastre' ? 'lastre' : null)),
      shown: half && s.weight ? s.weight / 2 : (s.weight ?? s.kg),
      unit: s.unit || 'kg',
    };
  });
  return { date: session.date, dayId: session.dayId, rows, top: sets.some((s) => s.top) };
}

const bestRow = (block, bw) => block.rows.reduce((a, b) => (setStrength(b, bw) > setStrength(a, bw) ? b : a));

/** Compara un bloque con el anterior del mismo ejercicio. Devuelve { percent, kind }. */
export function compareBlocks(now, before, bw, topLoad = Infinity) {
  if (!before) return { percent: 0, kind: 'nuevo' };
  const [a, b] = [now.rows[0].mode, before.rows[0].mode];
  if (a && b && a !== b) return { percent: 0, kind: 'otra-medida' };
  // Series iguales contra principal y bajadas: el reparto cambió, no la fuerza.
  if (Boolean(now.top) !== Boolean(before.top)) return { percent: 0, kind: 'esquema' };
  const k = Math.min(3, now.rows.length, before.rows.length);
  const top = (block) => mean(block.rows.map((r) => setStrength(r, bw)).sort((x, y) => y - x).slice(0, k));
  const [n, p] = [top(now), top(before)];
  if (!(n > 0 && p > 0)) return { percent: 0, kind: 'sin-dato' };
  // Un salto así no es fuerza: cambió qué peso se anota o se escribió mal.
  if (n / p > 1.6 || n / p < 0.6) return { percent: 0, kind: 'otra-medida' };
  const raw = 100 * (n / p - 1);
  // Doble progresión: al subir de peso caen las reps. Es lo que manda la rutina, no un retroceso.
  const heaviest = (block) => Math.max(...block.rows.map((r) => r.load));
  if (heaviest(now) > heaviest(before) && raw >= RULES.heavierDrop) {
    if (heaviest(now) > topLoad && raw < RULES.newWeight) return { percent: RULES.newWeight, kind: 'peso-nuevo' };
    if (raw < RULES.deadPercent) return { percent: 0, kind: 'mas-peso' };
  }
  if (Math.abs(raw) < RULES.deadPercent) return { percent: 0, kind: 'igual' };
  return { percent: clamp(raw, -RULES.capPercent, RULES.capPercent), kind: raw > 0 ? 'sube' : 'baja' };
}

/** Porcentajes por ejercicio → puntos, según la distancia entre la liga y el nivel real. */
export function sessionPoints(percents, points, level) {
  const base = RULES.perPercent / Math.max(RULES.minExercises, percents.length);
  const raw = base * percents.reduce((a, b) => a + b, 0);
  const gap = level === null || level === undefined ? 0 : (points - level) / RULES.pull;
  const factor = clamp(raw >= 0 ? 1 - gap : 1 + gap, 0.3, 1.7);
  const delta = Math.round(clamp(raw * factor, -RULES.maxDelta, RULES.maxDelta));
  return { delta: delta || 0, scale: raw * factor ? (base * factor * delta) / (raw * factor) : 0 };
}

/** Reparte los puntos entre ejercicios en enteros que suman exactamente el total. */
function share(percents, { delta, scale }) {
  const exact = percents.map((p) => p * scale);
  const whole = exact.map(Math.floor);
  let left = delta - whole.reduce((a, b) => a + b, 0);
  const order = exact.map((v, i) => [v - whole[i], i]).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) {
    if (left <= 0) break;
    whole[i] += 1;
    left -= 1;
  }
  return whole;
}

/** Historial por ejercicio: primero la vez anterior del mismo día de rutina. */
function createMemory() {
  const byExercise = new Map();
  const latest = new Map();
  return {
    /** Historial de la última máquina usada en ese ejercicio. */
    keyFor: (exerciseId) => latest.get(exerciseId) || exerciseId,
    before(id, dayId) {
      const list = byExercise.get(id)?.blocks || [];
      return list.findLast((b) => b.dayId === dayId) || list[list.length - 1] || null;
    },
    top: (id) => byExercise.get(id)?.top ?? Infinity,
    add(id, block, exerciseId = id) {
      // Una serie sin peso anotado no borra la referencia buena.
      if (!block.rows.some((r) => setStrength(r) > 0)) return;
      const entry = byExercise.get(id) || { blocks: [], top: 0 };
      entry.blocks.push(block);
      entry.top = Math.max(entry.top, ...block.rows.map((r) => r.load));
      byExercise.set(id, entry);
      latest.set(exerciseId, id);
    },
  };
}

/**
 * Recorre todas las sesiones y devuelve la liga.
 *
 * sessions: { id, date, dayId, release, startedAt, status }
 * sets:     { sessionId, exerciseId, name, kg, weight, unit, reps, rir, loadMode, defaultMode, index, machine, top }
 *           top: esa sesión pedía serie principal y bajadas en ese puesto
 * weights:  { date, kg }
 */
export function playLeague({ sessions, sets, weights, today }) {
  const setsBySession = new Map();
  for (const s of sets) {
    if (!(s.reps > 0)) continue;
    if (!setsBySession.has(s.sessionId)) setsBySession.set(s.sessionId, []);
    setsBySession.get(s.sessionId).push(s);
  }
  for (const list of setsBySession.values()) list.sort((a, b) => a.index - b.index);
  const played = sessions
    .filter((s) => s.status === 'completed' && s.date <= today && setsBySession.has(s.id))
    .sort((a, b) => a.date.localeCompare(b.date) || String(a.startedAt).localeCompare(String(b.startedAt)));

  const memory = createMemory();
  const samples = collectSamples(played, setsBySession);
  const games = [];
  let points = null;
  let real = null; // nivel real antes de la sesión: es lo que se conocía al empezar
  let state = { scores: AREAS.map(() => null), level: null };

  played.forEach((session, i) => {
    const { bw } = weightAt(weights, session.date);
    const groups = new Map();
    for (const s of setsBySession.get(session.id)) {
      const key = keyOf(s);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(s);
    }
    const lifts = [...groups].map(([id, list]) => {
      const block = blockOf(list, session);
      const before = memory.before(id, session.dayId);
      const result = compareBlocks(block, before, bw, memory.top(id));
      return {
        id,
        exerciseId: list[0].exerciseId,
        machine: list[0].machine || null,
        name: list[0].name,
        ...result,
        now: bestRow(block, bw),
        before: before && { ...bestRow(before, bw), date: before.date },
        block,
      };
    });
    for (const lift of lifts) {
      memory.add(lift.id, lift.block, lift.exerciseId);
      delete lift.block;
    }

    state = levelAt(samples, session.date, bw);
    const previous = i ? played[i - 1].date : null;
    const idle = previous ? daysBetween(previous, session.date) : 0;
    const game = { id: session.id, date: session.date, dayId: session.dayId, lifts, idle, restored: decay(idle), before: null, after: null, delta: null };
    if (points === null) {
      // Clasificación inicial: el primer rango es el nivel real, sin regalar ni quitar puntos.
      if (state.level) {
        points = state.level.pts;
        game.placed = true;
        game.after = rankOf(points);
      }
    } else {
      const percents = lifts.map((l) => l.percent);
      const result = sessionPoints(percents, points, real);
      const next = clamp(points + result.delta, 0, state.level ? ceiling(state.level.weakest) : Infinity);
      game.before = rankOf(points);
      game.delta = next - points;
      game.after = rankOf(next);
      share(percents, result).forEach((n, k) => { lifts[k].points = n; });
      points = next;
    }
    if (state.level) real = state.level.pts;
    game.level = real;
    games.push(game);
  });

  const last = played[played.length - 1] || null;
  const gap = last ? Math.max(0, daysBetween(last.date, today)) : null;
  const weight = weightAt(weights, today);
  const weightAge = weight.date ? daysBetween(weight.date, today) : null;
  const penalty = gap === null ? 0 : decay(gap);
  const reference = weightAt(weights, last?.date || today);
  const monthAgo = last && areasAt(samples, shiftDate(last.date, -28), reference.bw);
  let blocked = null;
  if (points === null) blocked = 'clasificando';
  else if (gap > 30) blocked = 'inactivo';
  else if (weightAge === null || weightAge > 90) blocked = 'pesaje';

  return {
    games,
    points,
    level: real,
    demonstrated: points === null ? null : rankOf(points),
    current: points === null || blocked ? null : rankOf(points - penalty),
    blocked,
    gap,
    penalty,
    weightAge,
    best: games.reduce((a, g) => (g.after && (!a || g.after.pts > a.after.pts) ? g : a), null),
    areas: AREAS.map((name, i) => {
      const score = state.scores[i];
      const old = monthAgo ? monthAgo[i] : null;
      return {
        name,
        score,
        rank: rankOfScore(score),
        change: score === null || old === null ? null : scorePoints(score) - scorePoints(old),
      };
    }),
    ready: state.scores.filter((s) => s !== null).length,
    memory,
    bw: weight.bw,
  };
}

function shiftDate(iso, days) {
  return new Date((dayNumber(iso) + days) * 86400000).toISOString().slice(0, 10);
}

/**
 * Lo que está en juego un día: puntos si haces una repetición más en todo y si haces
 * una menos, y el reto: el ejercicio del área más floja de los que cuentan para el rango.
 *
 * plan: [{ id, name, repMin, repMax, step, top }]
 */
export function stakes(league, plan, dayId) {
  const known = plan.map((p) => ({ ...p, before: league.memory.before(league.memory.keyFor(p.id), dayId) }))
    // Al estrenar la serie principal no hay contra qué comparar todavía.
    .filter((p) => p.before && Boolean(p.top) === Boolean(p.before.top));
  if (league.points === null || !known.length) return null;
  const shifted = (p, by) => ({
    ...p.before,
    rows: p.before.rows.map((r) => ({ ...r, reps: Math.max(1, r.reps + by) })),
  });
  const total = (by) => sessionPoints(
    plan.map((p) => {
      const hit = known.find((k) => k.id === p.id);
      return hit ? compareBlocks(shifted(hit, by), hit.before, league.bw).percent : 0;
    }),
    league.points,
    league.level,
  ).delta;

  const areaScore = (id) => (ANCHORS[id] ? league.areas[ANCHORS[id][0]].score ?? 0 : 101);
  const pick = known.reduce((a, b) => (areaScore(b.id) < areaScore(a.id) ? b : a));
  // Con serie principal el reto es esa serie, aunque una bajada larga estime más fuerza.
  const best = pick.top ? pick.before.rows.reduce((a, b) => (b.load > a.load ? b : a)) : bestRow(pick.before, league.bw);
  // Con el tope de reps toca subir de peso, pero solo si cabe en el rango superar lo de la vez anterior.
  let { reps } = best;
  let weight = best.shown;
  if (pick.repMax && reps >= pick.repMax && best.unit === 'kg') {
    const target = setStrength(best, league.bw) * (1 + RULES.deadPercent / 100);
    const heavier = { ...best, load: best.load + pick.step };
    const needed = Array.from({ length: pick.repMax - pick.repMin + 1 }, (_, i) => pick.repMin + i)
      .find((n) => setStrength({ ...heavier, reps: n }, league.bw) > target);
    if (needed) {
      weight += pick.step;
      reps = needed - 1;
    }
  }
  return {
    up: total(1),
    down: total(-1),
    known: known.length,
    challenge: {
      id: pick.id,
      name: pick.name,
      weight,
      reps: reps + 1,
      // Con la misma reserva que la vez anterior: llegar al fallo por una repetición más es lo mismo.
      rir: Math.min(2, best.rir || 0),
      unit: best.unit,
      before: { weight: best.shown, reps: best.reps, unit: best.unit, date: pick.before.date },
      ranked: Boolean(ANCHORS[pick.id]),
    },
  };
}
