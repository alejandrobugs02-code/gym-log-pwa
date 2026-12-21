// Núcleo de dominio: funciones puras, sin IndexedDB ni DOM. Todo lo que aquí
// se prueba con `node --test` es lo que decide qué peso sugerir, qué se
// considera progreso y cómo se lee el historial.

export const LB_TO_KG = 0.45359237;

/**
 * UUIDv4 RFC 4122. El contrato del log compartido exige este formato para
 * session.id, set.id y measurement.id, así que el fallback (navegador sin
 * `crypto.randomUUID`: contexto no seguro, WebView antiguo) también lo cumple.
 * Implementación única: `event-log.js` la reutiliza en vez de duplicarla.
 */
export function uuid4() {
  if (globalThis.crypto && globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (globalThis.crypto && globalThis.crypto.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function newId() {
  return uuid4();
}

export function round(n, decimals = 2) {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

/** Fecha local YYYY-MM-DD (no UTC: entrenar 21:00 en Lima no debe contar como el día siguiente). */
export function localDate(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Suma días a una fecha YYYY-MM-DD sin pasar por UTC. */
export function addDays(date, days) {
  const [y, m, d] = String(date).split('-').map(Number);
  return localDate(new Date(y, m - 1, d + days));
}

/** Lunes (YYYY-MM-DD) de la semana de esa fecha, como la cuenta la app Salud en español. */
export function weekStart(date = localDate()) {
  const [y, m, d] = String(date).split('-').map(Number);
  const dow = new Date(y, m - 1, d).getDay();
  return addDays(date, -((dow + 6) % 7));
}

export function toKg(weight, unit) {
  const w = Number(weight) || 0;
  return unit === 'lb' ? round(w * LB_TO_KG, 3) : round(w, 3);
}

export function fromKg(kg, unit) {
  const v = Number(kg) || 0;
  return unit === 'lb' ? round(v / LB_TO_KG, 2) : round(v, 2);
}

/** Epley. Comparable entre series de distinto peso/reps del mismo ejercicio. */
export function epley1RM(weightKg, reps) {
  const w = Number(weightKg) || 0;
  const r = Number(reps) || 0;
  if (w <= 0 || r <= 0) return 0;
  return round(w * (1 + r / 30), 2);
}

/**
 * Normaliza una serie ANTES de guardarla. Nunca lanza ni rechaza: recorta a
 * rangos sanos y rellena lo que falte. Perder el registro de una serie real es
 * mucho peor que guardar un número atípico.
 */
export function normalizeSet(input = {}) {
  const unit = input.unit === 'lb' ? 'lb' : 'kg';
  const kind = ['peso', 'tiempo', 'peso_corporal'].includes(input.kind) ? input.kind : 'peso';

  const weight = clampNum(input.weight, 0, 1000, 0);
  const reps = Math.round(clampNum(input.reps, 0, 200, 0));
  const rir = input.rir === null || input.rir === undefined || input.rir === ''
    ? null
    : Math.round(clampNum(input.rir, 0, 10, 0));
  const duration = input.duration === null || input.duration === undefined || input.duration === ''
    ? null
    : clampNum(input.duration, 0, 100000, 0);

  const now = new Date();
  return {
    id: input.id || newId(),
    sessionId: input.sessionId || null,
    exerciseId: String(input.exerciseId || 'desconocido'),
    // Nombre denormalizado a propósito: si mañana el ejercicio sale de la
    // rutina, el historial sigue siendo legible sin depender del catálogo.
    exerciseName: input.exerciseName || String(input.exerciseId || 'desconocido'),
    // Ejercicio del plan al que reemplaza este; null si es el del plan o un extra.
    plannedExerciseId: input.plannedExerciseId ? String(input.plannedExerciseId) : null,
    // Qué número se anotó (por lado, por mancuerna, total…): ver library.js.
    loadMode: input.loadMode || null,
    // Máquina distinta de la de siempre para el mismo ejercicio ('maquina-2', …); null si es la de siempre.
    machine: input.machine ? String(input.machine).slice(0, 40) : null,
    setIndex: Math.max(1, Math.round(clampNum(input.setIndex, 1, 100, 1))),
    kind,
    weight,
    unit,
    weightKg: toKg(weight, unit),
    reps,
    rir,
    duration,
    durationUnit: input.durationUnit || null,
    isWarmup: Boolean(input.isWarmup),
    note: typeof input.note === 'string' ? input.note.slice(0, 500) : '',
    date: input.date || localDate(now),
    createdAt: input.createdAt || now.toISOString(),
    updatedAt: now.toISOString(),
    e1rm: kind === 'peso' ? epley1RM(toKg(weight, unit), reps) : 0,
  };
}

function clampNum(v, min, max, fallback) {
  const n = typeof v === 'string' ? Number(v.replace(',', '.')) : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * Crea una sesión con una COPIA del plan del día. Esta copia es lo que permite
 * cambiar la rutina más adelante sin invalidar ni reescribir entrenamientos ya
 * hechos: cada sesión conserva lo que estaba prescrito el día que se entrenó.
 */
export function newSession({ dayId, day, routineVersion, date, blockId }) {
  const now = new Date();
  return {
    id: newId(),
    date: date || localDate(now),
    dayId,
    dayLabel: day ? day.label : dayId,
    dayName: day ? day.name : '',
    routineVersion: routineVersion || 'desconocida',
    blockId: blockId || null,
    planSnapshot: day ? JSON.parse(JSON.stringify(day.plan)) : [],
    status: 'open',
    startedAt: now.toISOString(),
    endedAt: null,
    note: '',
  };
}

export function closeSession(session, status = 'completed') {
  return { ...session, status, endedAt: new Date().toISOString() };
}

/** Puesto que ocupa la serie en la sesión: el ejercicio del plan, aunque se hiciera otro. */
export function slotOf(set) {
  return set.plannedExerciseId || set.exerciseId;
}

/** Primer número de serie libre: borrar una intermedia no deja dos con el mismo número. */
export function nextSetIndex(sets) {
  const used = new Set(sets.map((s) => s.setIndex));
  let i = 1;
  while (used.has(i)) i += 1;
  return i;
}

/** Siguiente día de la secuencia. Calendario flexible: continúa donde quedó. */
export function nextDayId(sequence, lastDayId) {
  if (!sequence || !sequence.length) return null;
  if (!lastDayId) return sequence[0];
  const i = sequence.indexOf(lastDayId);
  if (i === -1) return sequence[0];
  return sequence[(i + 1) % sequence.length];
}

// --- Consultas de historial -------------------------------------------------

const byDateDesc = (a, b) => (a.date === b.date
  ? String(b.createdAt).localeCompare(String(a.createdAt))
  : String(b.date).localeCompare(String(a.date)));

/** Series del ejercicio en la última sesión en que se entrenó, en orden. Con `machine`, solo de esa máquina. */
export function lastSessionSets(sets, exerciseId, machine) {
  const mine = sets.filter((s) => s.exerciseId === exerciseId && !s.isWarmup
    && (machine === undefined || (s.machine || null) === machine));
  if (!mine.length) return [];
  const sorted = [...mine].sort(byDateDesc);
  const lastSessionId = sorted[0].sessionId;
  const lastDate = sorted[0].date;
  return mine
    .filter((s) => (lastSessionId ? s.sessionId === lastSessionId : s.date === lastDate))
    .sort((a, b) => a.setIndex - b.setIndex);
}

/** La serie más reciente de un ejercicio: el número que quieres ver en el gym. */
export function lastSet(sets, exerciseId) {
  const last = lastSessionSets(sets, exerciseId);
  return last.length ? last[last.length - 1] : null;
}

// Dos máquinas del mismo ejercicio no pesan igual. Mancuernas, barras y lastre sí pesan igual en todas partes.
const MACHINE_LOADS = ['pila', 'polea', 'lado'];
const MACHINE_NAME = /smith|prensa|hack|m[aá]quina/i;

/** ¿El peso saltó tanto que quizá es otra máquina? Más de un 25 % y de dos escalones a la vez. */
export function loadJump(exercise, previousSets, currentSets) {
  if (!exercise || !(MACHINE_LOADS.includes(exercise.load) || (exercise.load === 'total' && MACHINE_NAME.test(exercise.name)))) return null;
  const top = (sets) => Math.max(0, ...sets.filter((s) => s.kind === 'peso').map((s) => s.weightKg || 0));
  const [before, now] = [top(previousSets), top(currentSets)];
  if (!before || !now) return null;
  const ratio = now / before;
  if ((ratio <= 1.25 && ratio >= 0.8) || Math.abs(now - before) <= 2 * (exercise.stepKg || 2.5)) return null;
  return { before, now };
}

/** Máquinas ya usadas en un ejercicio, la más reciente primero, con el peso de su última vez. */
export function knownMachines(sets, exerciseId) {
  const mine = sets.filter((s) => s.exerciseId === exerciseId && !s.isWarmup);
  return [...new Set([...mine].sort(byDateDesc).map((s) => s.machine || null))].map((machine) => {
    const last = lastSessionSets(mine, exerciseId, machine);
    return { machine, set: last.reduce((a, b) => (b.weightKg > a.weightKg ? b : a)) };
  });
}

/** Nombre de la siguiente máquina nueva: la de siempre es la 1. */
export function newMachine(sets, exerciseId) {
  const used = new Set(sets.filter((s) => s.exerciseId === exerciseId).map((s) => s.machine));
  let n = 2;
  while (used.has(`maquina-${n}`)) n += 1;
  return `maquina-${n}`;
}

/**
 * Sugerencia de carga (doble progresión): sube el peso cuando llegas al tope
 * del rango con el RIR objetivo o menos; baja si te quedaste por debajo del
 * mínimo estando ya al fallo; si no, mismo peso buscando una repetición más.
 * Es una sugerencia editable, no una imposición.
 */
export function suggestNext(prescription, previousSets, exercise) {
  const step = (exercise && (prescription?.unitPref === 'lb' ? exercise.stepLb : exercise.stepKg)) || 2.5;
  const unit = (exercise && exercise.unit) || 'kg';

  if (!previousSets || !previousSets.length) {
    return { weight: null, reps: prescription?.repMin ?? null, unit, reason: 'primera-vez' };
  }

  const top = previousSets[previousSets.length - 1];
  const target = prescription?.rir ?? 1;
  const repMax = prescription?.repMax ?? top.reps;
  const repMin = prescription?.repMin ?? 1;
  const prevUnit = top.unit || unit;
  const prevStep = prevUnit === 'lb' ? (exercise?.stepLb || 5) : (exercise?.stepKg || 2.5);

  const allHitTop = previousSets.every((s) => s.reps >= repMax);
  const rirOk = top.rir === null || top.rir === undefined || top.rir <= target;

  if (allHitTop && rirOk) {
    return {
      weight: round(top.weight + prevStep, 2),
      reps: repMin,
      unit: prevUnit,
      reason: 'subir-peso',
    };
  }
  if (top.reps < repMin && (top.rir ?? 0) <= 0) {
    return {
      weight: Math.max(0, round(top.weight - prevStep, 2)),
      reps: repMin,
      unit: prevUnit,
      reason: 'bajar-peso',
    };
  }
  return {
    weight: top.weight,
    reps: Math.min(repMax, top.reps + 1),
    unit: prevUnit,
    reason: 'sumar-rep',
  };
}

// --- serie principal y bajadas ---------------------------------------------
//
// En un puesto con `topRepMax`, la primera serie es la principal (pesada) y las demás son bajadas:
// menos peso y el rango normal del puesto. El papel sale del orden, así que las series se guardan igual.

export const BACKOFF = { drop: 0.12, min: 0.08, max: 0.16 };

export const hasTopSet = (p) => Number(p?.topRepMax) > 0;

/** La principal de una sesión: la más pesada y, a igual peso, la de más repeticiones. */
export function topSetOf(sets) {
  return sets.reduce((a, b) => (!a || b.weightKg > a.weightKg || (b.weightKg === a.weightKg && b.reps > a.reps) ? b : a), null);
}

const stepOf = (exercise, unit) => (unit === 'lb' ? exercise?.stepLb || 5 : exercise?.stepKg || 2.5);

/** Peso de la próxima principal. next_load() en musculos.py aplica la misma regla en el panel. */
export function suggestTop(prescription, previousSets, exercise) {
  const { topRepMin: repMin, topRepMax: repMax } = prescription;
  const target = prescription.rir ?? 1;
  const top = topSetOf(previousSets || []);
  if (!top) return { weight: null, reps: repMin, unit: exercise?.unit || 'kg', reason: 'primera-vez' };
  const step = stepOf(exercise, top.unit);
  const rir = top.rir ?? target;
  // Llegó al tope con la reserva prevista: 8 con una en reserva o 9 al fallo son lo mismo.
  if (top.reps >= repMax && top.reps + rir >= repMax + target) {
    return { weight: round(top.weight + step, 2), reps: repMin, unit: top.unit, reason: 'subir-peso' };
  }
  if (top.reps < repMin && (top.rir ?? 0) <= 0) {
    return { weight: Math.max(0, round(top.weight - step, 2)), reps: repMin, unit: top.unit, reason: 'bajar-peso' };
  }
  return { weight: top.weight, reps: Math.min(repMax, top.reps + 1), unit: top.unit, reason: 'sumar-rep' };
}

/**
 * Peso de la bajada: un 12 % menos que la principal. Prefiere un peso que ya usó en ese equipo
 * (la placa existe) y, si no hay ninguno cerca, baja incrementos enteros.
 */
export function backoffWeight(top, exercise, usedSets = []) {
  if (!(top.weight > 0)) return top.weight;
  const drop = (weight) => 1 - weight / top.weight;
  const used = usedSets
    .filter((s) => s.unit === top.unit && drop(s.weight) >= BACKOFF.min && drop(s.weight) <= BACKOFF.max)
    .map((s) => s.weight)
    .sort((a, b) => Math.abs(drop(a) - BACKOFF.drop) - Math.abs(drop(b) - BACKOFF.drop) || a - b);
  if (used.length) return used[0];
  const step = stepOf(exercise, top.unit);
  return Math.max(0, round(top.weight - Math.max(1, Math.round((top.weight * BACKOFF.drop) / step)) * step, 2));
}

/**
 * Siguiente bajada. La primera sale de la principal de hoy; después, más de repMax repeticiones
 * sube un incremento (sin alcanzar la principal) y menos de repMin baja uno.
 */
export function suggestBackoff(prescription, todaySets, exercise, usedSets = []) {
  const { repMin, repMax } = prescription;
  const ordered = [...todaySets].sort((a, b) => a.setIndex - b.setIndex);
  const top = topSetOf(ordered);
  const last = ordered[ordered.length - 1];
  const middle = Math.round((repMin + repMax) / 2);
  const rir = prescription.rir ?? null;
  if (ordered.length === 1) {
    return { weight: backoffWeight(top, exercise, usedSets), reps: middle, unit: top.unit, rir };
  }
  const step = stepOf(exercise, last.unit);
  const heavier = round(last.weight + step, 2);
  if (last.reps > repMax && toKg(heavier, last.unit) < top.weightKg) {
    return { weight: heavier, reps: middle, unit: last.unit, rir };
  }
  if (last.reps < repMin && last.weight > step) {
    return { weight: round(last.weight - step, 2), reps: middle, unit: last.unit, rir };
  }
  return { weight: last.weight, reps: last.reps, unit: last.unit, rir: last.rir };
}

/**
 * Récords que bate `set` frente a las series anteriores del mismo ejercicio.
 * La primera vez que se hace un ejercicio no hay récord: no hay contra qué.
 * Devuelve [{ type: 'peso' | '1rm' | 'reps', value, before }].
 */
export function personalRecords(previous, set) {
  if (!set || set.isWarmup || set.kind !== 'peso') return [];
  const prev = previous.filter((s) => s.exerciseId === set.exerciseId && s.id !== set.id
    && !s.isWarmup && s.kind === 'peso' && (s.machine || null) === (set.machine || null)
    // 40 por lado y 80 en total no se comparan.
    && (!s.loadMode || !set.loadMode || s.loadMode === set.loadMode));
  if (!prev.length) return [];
  const out = [];
  const topWeight = Math.max(...prev.map((s) => s.weightKg || 0));
  if (set.weightKg > topWeight) out.push({ type: 'peso', value: set.weightKg, before: topWeight });
  const topE1rm = Math.max(...prev.map((s) => s.e1rm || 0));
  if ((set.e1rm || 0) > topE1rm + 0.05) out.push({ type: '1rm', value: set.e1rm, before: topE1rm });
  const sameOrHeavier = prev.filter((s) => s.weightKg >= set.weightKg);
  // «Más reps con ese peso» exige haberlo usado: la primera bajada con 28 kg no bate a la principal de 32.
  if (sameOrHeavier.some((s) => Math.abs(s.weightKg - set.weightKg) < 0.05)) {
    const topReps = Math.max(...sameOrHeavier.map((s) => s.reps || 0));
    if (set.reps > topReps) out.push({ type: 'reps', value: set.reps, before: topReps });
  }
  return out;
}
