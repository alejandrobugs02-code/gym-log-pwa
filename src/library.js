// Biblioteca de ejercicios de la app: los de la rutina más los sustitutos.
// Los datos los genera compile-routine.py en exercises.js; aquí solo se consultan.

import { EXERCISE_BY_ID } from './catalog.js';
import { LIBRARY } from './exercises.js';

export const GROUPS = LIBRARY.groups;
export const FREE_PREFIX = 'libre-';

const BY_ID = Object.fromEntries(LIBRARY.exercises.map((ex) => [ex.id, ex]));

// Qué número se anota. Se muestra siempre junto al campo: 40 por lado y 80 en
// total son la misma serie y mezclarlos arruina cualquier comparación.
const LOAD_LABEL = {
  lado: 'por lado, solo discos',
  mancuerna: 'por mancuerna',
  total: 'en total',
  pila: 'que marca la máquina',
  polea: 'por polea',
  lastre: 'añadidos, 0 si nada',
};

export function loadLabel(mode, unit = 'kg') {
  const name = unit === 'lb' ? 'Lb' : 'Kg';
  return LOAD_LABEL[mode] ? `${name} ${LOAD_LABEL[mode]}` : name;
}

/** Sin tildes ni signos: «Jalón (ancho)» y «jalon ancho» son lo mismo. */
export function normalizeName(text) {
  return String(text ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/** Id vigente: resuelve ids antiguos de la rutina y máquinas ya identificadas. */
export function resolveId(id) {
  return LIBRARY.aliases[id] || EXERCISE_BY_ID[id]?.id || id;
}

export function isFree(id) {
  return String(id).startsWith(FREE_PREFIX);
}

/** Ficha de un ejercicio. Nunca falla: uno desconocido conserva su nombre. */
export function exerciseInfo(id, fallbackName) {
  const key = resolveId(id);
  const lib = BY_ID[key];
  const planned = EXERCISE_BY_ID[key];
  return {
    id: key,
    name: lib?.name || planned?.name || fallbackName || key,
    group: lib?.group || null,
    load: lib?.load || null,
    unit: planned?.unit || 'kg',
    stepKg: lib?.stepKg || planned?.stepKg || 2.5,
    stepLb: lib?.stepLb || planned?.stepLb || 5,
  };
}

/**
 * Texto escrito por el usuario → ejercicio. Si ya existe con ese nombre se usa
 * ese; si no, un id `libre-…` que la IA identifica después (sustitutos.md).
 */
export function exerciseFromText(text) {
  const name = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const key = normalizeName(name);
  if (!key) return null;
  const known = LIBRARY.exercises.find((ex) => normalizeName(ex.name) === key);
  if (known) return { exerciseId: known.id, exerciseName: known.name };
  const id = resolveId(`${FREE_PREFIX}${key.replace(/ /g, '-').slice(0, 60).replace(/-$/, '')}`);
  return { exerciseId: id, exerciseName: BY_ID[id]?.name || name };
}

/** Sustitutos de un ejercicio del plan: primero los que más ha usado ahí. */
export function substitutesFor(slotId, sets, currentId = null) {
  const slot = resolveId(slotId);
  const sessions = new Map();
  const names = new Map();
  for (const s of sets) {
    if (!s.plannedExerciseId || resolveId(s.plannedExerciseId) !== slot) continue;
    const id = resolveId(s.exerciseId);
    if (!sessions.has(id)) sessions.set(id, new Set());
    sessions.get(id).add(s.sessionId);
    names.set(id, s.exerciseName);
  }
  const ids = [...new Set([...(LIBRARY.substitutes[slot] || []), ...sessions.keys()])]
    .filter((id) => id !== slot && id !== currentId);
  const uses = (id) => sessions.get(id)?.size || 0;
  // sort es estable: con los mismos usos manda el orden de sustitutos.md.
  return ids.sort((a, b) => uses(b) - uses(a))
    .map((id) => ({ ...exerciseInfo(id, names.get(id)), uses: uses(id) }));
}

/** Máquinas escritas a mano que siguen sin identificar, sin repetir. */
export function freeExercises(sets) {
  const seen = new Map();
  for (const s of sets) {
    const id = resolveId(s.exerciseId);
    if (isFree(id)) seen.set(id, exerciseInfo(id, s.exerciseName));
  }
  return [...seen.values()];
}

export function searchExercises(query, sets = []) {
  const words = normalizeName(query).split(' ').filter(Boolean);
  if (!words.length) return [];
  return [...freeExercises(sets), ...LIBRARY.exercises].filter((ex) => {
    const text = normalizeName(`${ex.name} ${GROUPS[ex.group] || ''}`);
    return words.every((w) => text.includes(w));
  });
}

export function exercisesOfGroup(group) {
  return LIBRARY.exercises.filter((ex) => ex.group === group);
}
