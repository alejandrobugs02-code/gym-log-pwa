// Shell de la aplicación: enrutado por pestañas, render y eventos.
//
// El flujo que manda es el del gimnasio: abrir → ver el ejercicio → ver lo que
// hiciste la vez pasada → ajustar peso/reps → guardar → siguiente serie.
// La app solo registra: el análisis vive en el centro de control físico del PC.

import { createStore, APP_VERSION } from './store.js';
import { CATALOG, DAY_BY_ID } from './catalog.js';
import {
  GROUPS, exerciseFromText, exerciseInfo, exercisesOfGroup, freeExercises, isFree, loadLabel, searchExercises, substitutesFor,
} from './library.js';
import * as M from './model.js';
import {
  fmtNum, fmtSet, fmtDateShort, relDay, fmtClock, fmtElapsed,
  prescriptionLine, esc, summarizeSets, fmtHours, hoursFromParts, fmtSteps, stepsFromInput,
} from './format.js';
import {
  flushOutbox, getSyncState, onSyncChange, testSyncConnection, syncBadgeText, SYNC_STATUS, initSyncFromStore,
} from './sync.js';
import {
  beep, cancelRestPush, enablePush, keepScreenOn, pushPermission, scheduleRestPush, unlockAudio,
} from './rest-alert.js';
import { playLeague, stakes } from './liga.js';
import { leagueCard, leagueDetail, pointsChip, resultView, stakesCard } from './liga-view.js';
import { playMedal } from './medalla.js';
import { healViewport, installViewportFix } from './viewport-fix.js';

const store = createStore();
const view = document.getElementById('view');
const toastEl = document.getElementById('toast');
const restEl = document.getElementById('rest');
const restLabel = document.getElementById('restLabel');

const ui = {
  tab: 'hoy',
  openExercise: null,   // puesto abierto (id del ejercicio del plan)
  extraSet: null,       // puesto completo al que se le agrega otra serie
  draft: null,          // { slotId, exerciseId, setId?, weight, reps, rir, unit, load }
  sheet: null,          // hoja para elegir ejercicio
  saving: false,
  pickDay: null,        // día elegido en la pantalla de inicio
  openSession: null,
  askMachine: null,     // ejercicio al que se le vuelve a preguntar la máquina
  restEndsAt: null,
  restTotal: 0,
};

// --- utilidades de UI -------------------------------------------------------

let toastTimer = null;
function toast(msg, ms = 1900) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
}

function buzz(ms = 12) {
  if (navigator.vibrate) { try { navigator.vibrate(ms); } catch { /* opcional */ } }
}

function updateSyncBadge(syncState = getSyncState()) {
  const badgeEl = document.getElementById('syncBadge');
  if (badgeEl) {
    badgeEl.textContent = syncBadgeText(syncState.status);
    badgeEl.dataset.status = syncState.status;
    const titles = {
      [SYNC_STATUS.SYNCED]: 'Sincronizado con la nube',
      [SYNC_STATUS.SYNCING]: 'Sincronizando eventos con la nube...',
      [SYNC_STATUS.PENDING]: `${store.state.eventOutbox?.length || 0} eventos pendientes de sincronizar`,
      [SYNC_STATUS.ERROR]: `Error de sincronización: ${syncState.lastError || 'Desconocido'}`,
    };
    badgeEl.title = titles[syncState.status] || 'Sincronización';
  }

  const modalBadge = document.getElementById('syncModalBadge');
  const modalStatus = document.getElementById('syncModalStatusText');
  const modalDetail = document.getElementById('syncModalDetail');
  if (modalBadge) {
    modalBadge.textContent = syncBadgeText(syncState.status);
    modalBadge.dataset.status = syncState.status;
  }
  if (modalStatus) {
    const labels = {
      [SYNC_STATUS.SYNCED]: 'Sincronizado',
      [SYNC_STATUS.SYNCING]: 'Sincronizando...',
      [SYNC_STATUS.PENDING]: 'Pendiente de envío',
      [SYNC_STATUS.ERROR]: 'Error de sincronización',
    };
    modalStatus.textContent = labels[syncState.status] || 'Sincronización';
  }
  if (modalDetail) {
    if (syncState.status === SYNC_STATUS.ERROR && syncState.lastError) {
      modalDetail.textContent = syncState.lastError;
    } else {
      const n = store.state.eventOutbox?.length || 0;
      modalDetail.textContent = `${n} evento${n === 1 ? '' : 's'} en cola local`;
    }
  }
}

onSyncChange((state) => {
  updateSyncBadge(state);
  if (ui.tab === 'ajustes') render();
});

window.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    flushOutbox(store).catch(() => {});
  }
});

window.addEventListener('online', () => {
  flushOutbox(store).catch(() => {});
});

window.addEventListener('pagehide', () => {
  flushOutbox(store, { keepalive: true }).catch(() => {});
});

// --- puestos de la sesión ---------------------------------------------------
//
// Cada tarjeta es un «puesto»: un ejercicio del plan o uno agregado hoy. El
// puesto conserva su prescripción aunque se haga con otra máquina.

function slotsOf(session) {
  const extras = (session.extras || []).map((e) => ({
    ...e, extra: true, kind: 'peso', sets: 0, repMin: null, repMax: null, rir: null, restSec: 90,
  }));
  return [...(session.planSnapshot || []), ...extras];
}

function slotById(session, slotId) {
  return slotsOf(session).find((p) => p.exerciseId === slotId) || null;
}

/** Ejercicio que se está haciendo en el puesto: el del plan o su reemplazo de hoy. */
function activeExercise(session, p) {
  const swap = session.swaps?.[p.exerciseId];
  const picked = swap || p;
  const info = exerciseInfo(picked.exerciseId, picked.exerciseName);
  const last = isFree(info.id)
    ? lastCreated(store.state.sets.filter((s) => s.exerciseId === info.id && s.loadMode)) : null;
  return { ...info, load: info.load || last?.loadMode || null, swapped: Boolean(swap) };
}

/** Series del ejercicio en la última sesión ANTERIOR a la actual. */
function previousSets(exerciseId, currentSessionId, machine) {
  const past = store.state.sets.filter((s) => s.sessionId !== currentSessionId);
  return M.lastSessionSets(past, exerciseId, machine);
}

/** Referencia de la principal: la última vez en ese mismo día de rutina; si no hay, la última en cualquiera. */
function previousTopSets(exerciseId, session, machine) {
  const sameDay = new Set(store.state.sessions.filter((s) => s.dayId === session.dayId && s.id !== session.id).map((s) => s.id));
  const past = store.state.sets.filter((s) => sameDay.has(s.sessionId));
  const sets = M.lastSessionSets(past, exerciseId, machine);
  return sets.length ? sets : previousSets(exerciseId, session.id, machine);
}

/** Máquina de hoy en ese ejercicio: la respondida; si no, la de la última vez. */
function machineOf(session, exerciseId) {
  const answer = session.machines?.[exerciseId];
  return answer !== undefined ? answer : previousSets(exerciseId, session.id)[0]?.machine || null;
}

/** Pregunta pendiente: el peso de hoy saltó frente a la última vez y aún no dijo qué máquina es. */
function machineQuestion(session, ex, mine) {
  const own = mine.filter((s) => s.exerciseId === ex.id);
  if (!own.length) return null;
  const jump = M.loadJump(ex, previousSets(ex.id, session.id), own);
  const answered = session.machines?.[ex.id] !== undefined;
  if (ui.askMachine !== ex.id && (answered || !jump)) return answered ? { answered } : null;
  const past = store.state.sets.filter((s) => s.sessionId !== session.id);
  return { jump, known: M.knownMachines(past, ex.id).slice(0, 3) };
}

function machineBox(session, ex, mine) {
  const q = machineQuestion(session, ex, mine);
  if (!q) return '';
  const button = (machine, text) => `<button class="chip" data-action="set-machine" data-ex="${esc(ex.id)}" data-machine="${esc(machine)}" type="button">${esc(text)}</button>`;
  if (q.answered) {
    return `<div class="machine small muted"><span>${machineOf(session, ex.id) ? 'Otra máquina: tiene su propio historial' : 'La misma máquina'}</span>
      <button data-action="ask-machine" data-ex="${esc(ex.id)}" type="button">Cambiar</button></div>`;
  }
  const weight = (s) => `${fmtNum(s.weight)} ${s.unit}`;
  const one = q.known.length < 2;
  const today = lastCreated(mine.filter((s) => s.exerciseId === ex.id));
  return `<div class="machine ask" role="group" aria-label="¿Es la misma máquina?">
    <b>¿Es la misma máquina?</b>
    <span class="small muted">${q.known.length ? `La última vez, ${weight(q.known[0].set)}. Hoy, ${weight(today)}.` : ''}</span>
    <div class="chips">
      ${q.known.map(({ machine, set }) => button(machine || '', one ? 'La misma' : `La de ${weight(set)}`)).join('')}
      ${button('nueva', 'Otra')}
    </div></div>`;
}

function lastCreated(sets) {
  return sets.length ? sets.reduce((a, b) => (String(b.createdAt) >= String(a.createdAt) ? b : a)) : null;
}

// --- liga -------------------------------------------------------------------

let leagueCache = null;
store.subscribe(() => { leagueCache = null; });

/** Se recalcula desde las series al cambiar los datos o el día: corregir una serie corrige los puntos. */
function league() {
  const today = M.localDate();
  if (leagueCache?.today !== today) {
    const { sessions, sets } = store.state;
    const topSlots = new Set(sessions.flatMap((s) => (s.planSnapshot || [])
      .filter(M.hasTopSet).map((p) => `${s.id}|${p.exerciseId}`)));
    leagueCache = {
      today,
      result: playLeague({
        today,
        sessions: sessions.map((s) => ({
          id: s.id, date: s.date, dayId: s.dayId, release: s.routineVersion, startedAt: s.startedAt, status: s.status,
        })),
        sets: sets.filter((s) => !s.isWarmup && s.kind !== 'tiempo').map((s) => {
          const info = exerciseInfo(s.exerciseId, s.exerciseName);
          return {
            sessionId: s.sessionId, exerciseId: info.id, name: info.name, kg: s.weightKg, weight: s.weight, unit: s.unit,
            reps: s.reps, rir: s.rir ?? null, loadMode: s.loadMode, defaultMode: info.load, index: s.setIndex,
            machine: s.machine, top: topSlots.has(`${s.sessionId}|${M.slotOf(s)}`),
          };
        }),
        weights: store.measurementsOfType('weight').map((m) => ({ date: m.date, kg: m.value })),
      }),
    };
  }
  return leagueCache.result;
}

function stakesOf(day) {
  return stakes(league(), day.plan.map((p) => {
    const info = exerciseInfo(p.exerciseId);
    return {
      id: info.id, name: info.name, step: info.stepKg, top: M.hasTopSet(p),
      repMin: p.topRepMin ?? p.repMin, repMax: p.topRepMax ?? p.repMax,
    };
  }), day.id);
}

const gameOf = (sessionId) => league().games.find((g) => g.id === sessionId) || null;
const leagueEl = document.getElementById('league');

// Partículas de la medalla en curso; se detienen al cerrar, al tocar o al abrir otra pantalla.
let stopMedal = null;
function clearMedal() {
  stopMedal?.();
  stopMedal = null;
}

// Tocar el resultado (fuera de los botones) termina todo al instante.
function skipMedal() {
  clearMedal();
  for (const a of leagueEl.getAnimations({ subtree: true })) {
    if (a.effect?.getComputedTiming().iterations !== Infinity) a.finish();
  }
}
leagueEl.addEventListener('click', (ev) => { if (!ev.target.closest('button')) skipMedal(); });

function openLeague(html) {
  clearMedal();
  document.getElementById('leagueBody').innerHTML = html;
  leagueEl.classList.remove('hidden');
  leagueEl.scrollTop = 0;
  stopMedal = playMedal(leagueEl);
  // Dos cuadros: el primero pinta la barra donde estaba; el segundo la mueve.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    for (const bar of leagueEl.querySelectorAll('[data-to]')) bar.style.width = `${bar.dataset.to}%`;
  }));
}

function showResult(sessionId) {
  const game = gameOf(sessionId);
  if (game) openLeague(resultView(game, league()));
}

// --- pestaña ENTRENAR -------------------------------------------------------

function renderHoy() {
  const session = store.activeSession();
  return session ? renderSession(session) : renderIdle();
}

function renderIdle() {
  const dayId = ui.pickDay || store.suggestedDayId();
  const day = DAY_BY_ID[dayId];
  const last = [...store.state.sessions]
    .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))[0];

  const chips = CATALOG.days.map((d) => `
    <button class="chip ${d.id === dayId ? 'active' : ''}" data-action="pick-day" data-day="${d.id}" type="button">
      ${esc(d.label)}
    </button>`).join('');

  const plan = day.plan.map((p) => {
    const prev = M.lastSet(store.state.sets, p.exerciseId);
    return `<div class="row small plan-row">
      <span>${esc(exerciseInfo(p.exerciseId).name)}</span>
      <span class="right muted nums">${prev ? esc(fmtSet(prev)) : prescriptionLine(p)}</span>
    </div>`;
  }).join('');

  return `
    ${leagueCard(league())}
    <h1>${esc(day.label)}</h1>
    <p class="sub">${esc(day.name)} · ${day.plan.length} ejercicios${last ? `<br>Última sesión ${relDay(last.date)}: ${esc(last.dayLabel)}` : ''}</p>
    ${stakesCard(stakesOf(day))}
    <button class="btn-primary btn-big" data-action="start-session" data-day="${dayId}" type="button">
      Empezar ${esc(day.label)}
    </button>
    <div class="chips days">${chips}</div>
    <div class="card">${plan}</div>
  `;
}

function sessionMeta(session) {
  const n = store.setsOfSession(session.id).length;
  return `${fmtElapsed(session.startedAt)} · ${n} ${n === 1 ? 'serie' : 'series'}`;
}

function renderSession(session) {
  const done = store.setsOfSession(session.id);
  return `
    <div class="session-bar">
      <div class="grow">
        <div class="t">${esc(session.dayLabel)} · ${esc(session.dayName)}</div>
        <div class="m" id="elapsed">${sessionMeta(session)}</div>
      </div>
      <button data-action="finish-session" type="button">Terminar</button>
    </div>
    ${slotsOf(session).map((p) => exerciseCard(session, p, lastCreated(done))).join('')}
    <button class="btn-dashed" data-action="open-add" type="button">+ Agregar otro ejercicio</button>
    ${done.length === 0
      ? '<button class="btn-danger" data-action="discard-session" type="button" style="width:100%">Descartar sesión vacía</button>'
      : '<button class="btn-ghost" data-action="finish-session" type="button" style="width:100%">Terminar sesión</button>'}
  `;
}

function exerciseCard(session, p, latest) {
  const slotId = p.exerciseId;
  const ex = activeExercise(session, p);
  const mine = store.setsOfSlot(session.id, slotId);
  const isOpen = ui.openExercise === slotId;
  const complete = !p.extra && mine.length >= p.sets;
  const undo = latest && mine.some((s) => s.id === latest.id) ? latest.id : null;

  const dots = p.extra
    ? `<span class="muted small nums">${mine.length || ''}</span>`
    : Array.from({ length: Math.max(p.sets, mine.length) }, (_, i) => `<span class="dot ${i < mine.length ? 'on' : ''}"></span>`).join('');
  const line = p.extra ? 'Fuera del plan' : `${prescriptionLine(p)}${p.restSec ? ` · ${p.restSec} s` : ''}`;
  const swapLine = ex.swapped
    ? `<div class="ex-swap">En lugar de: ${esc(exerciseInfo(slotId).name)}</div>` : '';

  const head = `
    <div class="ex-head tappable" data-action="open-ex" data-ex="${esc(slotId)}">
      <div class="ex-title">
        <div class="ex-name" ${isOpen && !p.extra ? 'data-action="open-swap"' : ''}>${esc(ex.name)}</div>
        <div class="ex-presc">${line}<span class="dots">${dots}</span></div>
        ${swapLine}
      </div>
      ${isOpen && !p.extra ? '<button class="btn-swap" data-action="open-swap" type="button">⇄ Cambiar</button>' : ''}
      ${isOpen && p.extra && !mine.length ? '<button class="btn-swap" data-action="remove-extra" type="button">Quitar</button>' : ''}
    </div>`;

  let body;
  if (!isOpen) {
    body = mine.length
      ? `<div class="ex-done"><span>${esc(summarizeSets(mine))}</span>${undo ? undoButton(undo) : ''}</div>${
        // Al saltar al siguiente ejercicio la pregunta sin responder se queda a la vista.
        machineQuestion(session, ex, mine)?.known ? machineBox(session, ex, mine) : ''}` : '';
  } else {
    const editing = mine.find((s) => s.id === ui.draft?.setId);
    const showForm = editing || !complete || ui.extraSet === slotId;
    const formEx = editing ? exerciseInfo(editing.exerciseId, editing.exerciseName) : ex;
    body = lastLine(formEx, session, editing ? editing.machine : machineOf(session, ex.id), M.hasTopSet(p))
      + machineBox(session, ex, mine)
      + (showForm ? setForm(draftFor(session, p, ex, mine), formEx, p, mine) : '')
      // La más reciente arriba: «Deshacer» queda pegado al botón y el descanso no lo tapa.
      + setList([...mine].reverse(), { undo, activeId: ex.id, asking: Boolean(machineQuestion(session, ex, mine)?.known) })
      + (showForm ? '' : `<button class="btn-dashed" data-action="extra-set" data-ex="${esc(slotId)}" type="button">+ Otra serie</button>`);
  }
  return `<section class="card ${complete ? 'done' : ''} ${isOpen ? 'open' : ''}" data-card="${esc(slotId)}">${head}${body}</section>`;
}

function lastLine(ex, session, machine, top) {
  // Con serie principal enseña la misma sesión de la que sale el peso propuesto.
  const prev = top ? previousTopSets(ex.id, session, machine || null) : previousSets(ex.id, session.id, machine || null);
  const note = isFree(ex.id) ? '<div class="small muted">Escrito por ti · la IA lo identifica después</div>' : '';
  if (!prev.length) {
    return `<div class="ex-last muted"><span class="tag">Última vez</span>Primera vez ${machine ? 'en esta máquina' : 'con este ejercicio'}${note}</div>`;
  }
  return `<div class="ex-last"><span class="tag">Última vez · ${relDay(prev[0].date)}</span>${esc(summarizeSets(prev))}${note}</div>`;
}

/** El borrador vive en `ui`: botones, teclado y guardado leen el mismo estado. */
function draftFor(session, p, ex, mine) {
  if (!ui.draft || ui.draft.slotId !== p.exerciseId || (!ui.draft.setId && ui.draft.exerciseId !== ex.id)) {
    ui.draft = buildDraft(session, p, ex, mine);
  }
  return ui.draft;
}

/** Valores iniciales: repetir lo de esta sesión o sugerir según la vez pasada. */
function buildDraft(session, p, ex, mine) {
  const base = { slotId: p.exerciseId, exerciseId: ex.id, setId: null, load: ex.load };
  const own = mine.filter((s) => s.exerciseId === ex.id);
  const last = lastCreated(own);
  const machine = machineOf(session, ex.id);
  if (last && M.hasTopSet(p)) {
    const used = store.state.sets.filter((s) => s.exerciseId === ex.id && (s.machine || null) === machine);
    return { ...base, ...M.suggestBackoff(p, own, ex, used) };
  }
  if (last) return { ...base, weight: last.weight, reps: last.reps, rir: last.rir, unit: last.unit };
  const sug = M.hasTopSet(p)
    ? M.suggestTop(p, previousTopSets(ex.id, session, machine), ex)
    : M.suggestNext(p, previousSets(ex.id, session.id, machine), ex);
  return {
    ...base,
    weight: sug.weight ?? (ex.load === 'lastre' ? 0 : null),
    reps: sug.reps ?? p.repMin,
    rir: p.rir ?? null,
    unit: sug.unit || ex.unit,
  };
}

function editDraft(s) {
  return {
    slotId: M.slotOf(s),
    exerciseId: s.exerciseId,
    setId: s.id,
    load: s.loadMode || exerciseInfo(s.exerciseId).load,
    weight: s.weight,
    reps: s.kind === 'tiempo' ? (s.duration ?? s.reps) : s.reps,
    rir: s.rir,
    unit: s.unit,
  };
}

function numberOf(value) {
  const text = String(value ?? '').trim().replace(',', '.');
  return text === '' || !Number.isFinite(Number(text)) ? null : Number(text);
}

/** El botón dice exactamente lo que va a quedar guardado. */
function saveLabel(d, isTime) {
  const weight = numberOf(d.weight);
  const reps = numberOf(d.reps);
  if (!isTime && weight === null) return 'Anota el peso';
  if (!reps) return isTime ? 'Anota la duración' : 'Anota las reps';
  const verb = d.setId ? 'Corregir a' : 'Guardar';
  if (isTime) return `${verb} ${fmtNum(reps)}`;
  return d.load === 'lastre' && !weight
    ? `${verb} ${reps} reps` : `${verb} ${fmtNum(weight)} ${d.unit} × ${reps}`;
}

/** Qué serie toca en un puesto con serie principal, y cuánto baja el peso. */
function roleLine(d, p, mine) {
  if (d.setId || !M.hasTopSet(p)) return '';
  const own = mine.filter((s) => s.exerciseId === d.exerciseId);
  if (!own.length) return `<div class="role"><b>Serie principal</b><span>${p.topRepMin} a ${p.topRepMax} reps</span></div>`;
  const top = M.topSetOf(own);
  const kg = M.toKg(numberOf(d.weight) || 0, d.unit);
  const drop = top.weightKg > 0 ? Math.round(100 * (1 - kg / top.weightKg)) : 0;
  return `<div class="role"><b>Bajada</b><span>${p.repMin} a ${p.repMax} reps${drop > 0 ? ` · ${drop} % menos que la principal` : ''}</span></div>`;
}

function setForm(d, ex, p, mine = []) {
  const isTime = p.kind === 'tiempo';
  const step = d.unit === 'lb' ? ex.stepLb : ex.stepKg;
  const stepper = (field, id, label, delta, mode, value) => `
    <div>
      <label for="${id}">${label}</label>
      <div class="stepper">
        <button data-action="step" data-field="${field}" data-delta="${-delta}" type="button" aria-label="Bajar">−</button>
        <input id="${id}" inputmode="${mode}" enterkeyhint="done" autocomplete="off" value="${esc(value ?? '')}" placeholder="—">
        <button data-action="step" data-field="${field}" data-delta="${delta}" type="button" aria-label="Subir">+</button>
      </div>
    </div>`;

  const loadChips = isFree(d.exerciseId) && !isTime ? `
    <label>¿Qué peso estás anotando?</label>
    <div class="chips" style="margin-bottom:12px">
      ${[['lado', 'Cada lado'], ['total', 'Total'], ['pila', 'El de la máquina'], ['mancuerna', 'Cada mancuerna']].map(([id, name]) => (
        `<button class="chip ${d.load === id ? 'active' : ''}" data-action="set-load" data-load="${id}" type="button">${name}</button>`)).join('')}
    </div>` : '';

  const rir = isTime ? '' : `
    <div class="rir-row" role="group" aria-label="Repeticiones en reserva">
      <span class="muted small">RIR</span>
      ${[0, 1, 2, 3, 4].map((r) => `<button class="chip ${d.rir === r ? 'active' : ''}" data-action="set-rir" data-rir="${d.rir === r ? '' : r}" type="button" aria-pressed="${d.rir === r}">${r}</button>`).join('')}
      <button class="chip" data-action="toggle-unit" type="button">en ${d.unit === 'kg' ? 'lb' : 'kg'}</button>
    </div>`;

  return `
    <div class="logger">
      ${roleLine(d, p, mine)}
      ${loadChips}
      <div class="field-pair">
        ${isTime ? '' : stepper('weight', 'f-weight', loadLabel(d.load, d.unit), step, 'decimal', d.weight)}
        ${stepper('reps', 'f-reps', isTime ? `Duración (${p.durationUnit || 'min'})` : 'Repeticiones', 1, 'numeric', d.reps)}
      </div>
      ${rir}
      <button class="btn-primary btn-big" id="saveSet" data-action="save-set" type="button">${esc(saveLabel(d, isTime))}</button>
      ${d.setId ? `
      <div class="btn-row" style="margin-top:8px">
        <button class="btn-ghost" data-action="cancel-edit" type="button">Cancelar</button>
        <button class="btn-danger" data-action="del-set" data-id="${esc(d.setId)}" type="button">Borrar serie</button>
      </div>` : ''}
    </div>`;
}

/** Series del mismo ejercicio guardadas antes que `set` (de esta sesión o anteriores). */
function setsBefore(set) {
  return store.state.sets.filter((s) => s.exerciseId === set.exerciseId
    && s.id !== set.id && String(s.createdAt) < String(set.createdAt));
}

function recordText(r) {
  if (r.type === 'peso') return `peso ${fmtNum(r.value)} kg (antes ${fmtNum(r.before)})`;
  if (r.type === '1rm') return `1RM est. ${fmtNum(r.value)} kg (antes ${fmtNum(r.before)})`;
  return `${r.value} reps con ese peso (antes ${r.before})`;
}

function undoButton(id) {
  return `<button data-action="undo-set" data-id="${esc(id)}" type="button">Deshacer</button>`;
}

/** La última serie se deshace; las demás se corrigen (y se borran desde ahí). */
function setList(sets, { undo = null, activeId = null, asking = false } = {}) {
  if (!sets.length) return '';
  return `<div class="setlist">${sets.map((s) => {
    const other = activeId && s.exerciseId !== activeId ? `<div class="small muted">${esc(s.exerciseName)}</div>` : '';
    const record = !asking && M.personalRecords(setsBefore(s), s).length ? '<span class="pr record">récord</span>' : '';
    return `
    <div class="setrow ${ui.draft?.setId === s.id ? 'editing' : ''}">
      <span class="idx">${s.setIndex}</span>
      <span class="val">${esc(fmtSet(s))}${other}</span>
      ${record}
      <button data-action="edit-set" data-id="${esc(s.id)}" type="button">Editar</button>
      ${s.id === undo ? undoButton(s.id) : ''}
    </div>`;
  }).join('')}</div>`;
}

// --- hoja para elegir ejercicio ---------------------------------------------

const sheetEl = document.getElementById('sheet');
const sheetBody = document.getElementById('sheetBody');

/**
 * mode 'swap': cambia el ejercicio de un puesto de la sesión abierta.
 * mode 'move': pasa a otro ejercicio series ya guardadas (Registros).
 * mode 'add':  agrega un ejercicio fuera del plan.
 */
function openSheet(ctx) {
  readDraftFromInputs();
  const group = exerciseInfo(ctx.currentId).group || exerciseInfo(ctx.slotId).group || Object.keys(GROUPS)[0];
  ui.sheet = { group, query: '', ...ctx };
  document.getElementById('sheetTitle').textContent = ctx.mode === 'add' ? 'Agregar ejercicio' : 'Cambiar por';
  sheetBody.innerHTML = `
    <input id="sheetQuery" type="text" enterkeyhint="done" autocomplete="off" autocorrect="off" placeholder="✎ Buscar o escribir otra máquina" aria-label="Buscar o escribir otra máquina">
    <div id="sheetList"></div>`;
  renderSheetList();
  sheetEl.classList.remove('hidden');
  sheetBody.scrollTop = 0;
}

function closeSheet() {
  ui.sheet = null;
  sheetEl.classList.add('hidden');
}

function optionRow(ex, hint = '') {
  const prev = previousSets(ex.id, ui.sheet.sessionId);
  const detail = prev.length
    ? `Última vez, ${relDay(prev[0].date)}: ${summarizeSets(prev)}`
    : (ex.load ? loadLabel(ex.load) : 'Sin registro previo');
  return `
    <button class="option" data-action="pick-exercise" data-ex="${esc(ex.id)}" data-name="${esc(ex.name)}" type="button">
      <span class="ex-name">${esc(ex.name)}</span>
      <span class="small muted">${hint ? `${esc(hint)} · ` : ''}${esc(detail)}</span>
    </button>`;
}

function renderSheetList() {
  const s = ui.sheet;
  const list = document.getElementById('sheetList');
  const sets = store.state.sets;

  if (s.query.trim()) {
    const written = exerciseFromText(s.query);
    const found = searchExercises(s.query, sets).filter((ex) => ex.id !== s.currentId);
    const isNew = written && written.exerciseId !== s.currentId && !found.some((ex) => ex.id === written.exerciseId);
    list.innerHTML = `
      ${found.map((ex) => optionRow(ex)).join('')}
      ${isNew ? `
        <button class="option write" data-action="pick-exercise" data-ex="${esc(written.exerciseId)}" data-name="${esc(written.exerciseName)}" type="button">
          <span class="ex-name">Usar «${esc(written.exerciseName)}»</span>
          <span class="small muted">Se guarda con ese nombre y la IA lo identifica después</span>
        </button>` : ''}`;
    return;
  }

  const top = s.slotId ? substitutesFor(s.slotId, sets, s.currentId).slice(0, 3) : [];
  const back = s.slotId && s.currentId !== s.slotId ? optionRow(exerciseInfo(s.slotId), 'El del plan') : '';
  const shown = new Set([s.currentId, s.slotId, ...top.map((ex) => ex.id)]);
  const written = freeExercises(sets);
  const rest = (s.group === 'escritos' ? written : exercisesOfGroup(s.group)).filter((ex) => !shown.has(ex.id));
  const groups = [...Object.entries(GROUPS), ...(written.length ? [['escritos', 'Escritos por ti']] : [])];

  list.innerHTML = `
    ${back}
    ${top.map((ex) => optionRow(ex, ex.uses ? `Usado ${ex.uses} ${ex.uses === 1 ? 'vez' : 'veces'}` : '')).join('')}
    ${s.canMove ? `
      <label class="check"><input type="checkbox" id="sheetMove" ${s.move ? 'checked' : ''}>
        ${s.canMove === 1 ? 'También la serie que ya guardé hoy' : `También las ${s.canMove} series que ya guardé hoy`}</label>` : ''}
    <h2>${top.length ? 'Más ejercicios' : 'Por músculo'}</h2>
    <div class="chips scroll">${groups.map(([id, name]) => (
      `<button class="chip ${id === s.group ? 'active' : ''}" data-action="sheet-group" data-group="${id}" type="button">${esc(name)}</button>`)).join('')}</div>
    <div style="height:10px"></div>
    ${rest.map((ex) => optionRow(ex)).join('')}`;
}

/** La casilla se redibuja con la lista: su estado se guarda antes. */
function rememberMove() {
  const box = document.getElementById('sheetMove');
  if (box) ui.sheet.move = box.checked;
}

async function pickExercise(id, name) {
  const s = ui.sheet;
  const session = store.state.sessions.find((x) => x.id === s.sessionId);
  const info = exerciseInfo(id, name);
  const picked = { exerciseId: info.id, exerciseName: info.name };

  if (s.mode === 'add') {
    const taken = slotsOf(session).find((p) => p.exerciseId === info.id || activeExercise(session, p).id === info.id);
    if (!taken) await store.setExtras(session.id, [...(session.extras || []), picked]);
    else toast('Ese ejercicio ya está en la sesión');
    ui.openExercise = taken ? taken.exerciseId : info.id;
    ui.extraSet = null;
  } else {
    const setIds = s.setIds || (s.move
      ? store.setsOfSlot(session.id, s.slotId).filter((x) => x.exerciseId === s.currentId).map((x) => x.id) : []);
    await store.reassignSets(setIds, s.slotId, { ...picked, loadMode: info.load });
    if (s.mode === 'swap') await store.swapExercise(session.id, s.slotId, picked);
  }
  ui.draft = null;
  closeSheet();
  render();
}

// --- pestaña REGISTROS ------------------------------------------------------

function sessionCard(s) {
  const n = store.setsOfSession(s.id).length;
  return `
    <div class="card tappable" data-action="view-session" data-id="${esc(s.id)}">
      <div class="ex-name row">${esc(s.dayLabel)} · ${esc(s.dayName)}<span class="right">${pointsChip(gameOf(s.id))}</span></div>
      <div class="ex-presc">${relDay(s.date)} · ${n} ${n === 1 ? 'serie' : 'series'}${s.status === 'open' ? ' · en curso' : ''}</div>
    </div>`;
}

function renderRegistros() {
  if (ui.openSession) return renderSessionDetail(ui.openSession);
  const sessions = [...store.state.sessions]
    .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
  return `
    <h1>Registros</h1>
    <p class="sub">Toca una sesión para corregirla.</p>
    ${sessions.map(sessionCard).join('') || '<div class="empty">Todavía no hay sesiones.</div>'}`;
}

function renderSessionDetail(id) {
  const s = store.state.sessions.find((x) => x.id === id);
  if (!s) { ui.openSession = null; return renderRegistros(); }
  const groups = new Map();
  for (const set of store.setsOfSession(id)) {
    const key = `${M.slotOf(set)}|${set.exerciseId}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(set);
  }
  const blocks = [...groups.values()].map((list) => {
    const [first] = list;
    const ex = exerciseInfo(first.exerciseId, first.exerciseName);
    const editing = list.find((x) => x.id === ui.draft?.setId);
    return `
    <div class="card">
      <div class="ex-head">
        <div class="ex-title">
          <div class="ex-name">${esc(ex.name)}</div>
          ${first.plannedExerciseId ? `<div class="ex-swap">En lugar de: ${esc(exerciseInfo(first.plannedExerciseId).name)}</div>` : ''}
        </div>
        <button class="btn-swap" data-action="move-sets" data-id="${esc(first.id)}" type="button">⇄ Cambiar</button>
      </div>
      ${setList(list)}
      ${editing ? setForm(ui.draft, ex, editing) : ''}
    </div>`;
  }).join('');

  return `
    <button class="btn-ghost" data-action="close-session-detail" type="button" style="margin-bottom:12px">‹ Registros</button>
    <h1>${esc(s.dayLabel)} · ${esc(s.dayName)}</h1>
    <p class="sub">${fmtDateShort(s.date)} · ${relDay(s.date)}</p>
    ${gameOf(s.id) ? `<button class="btn-ghost lg-open" data-action="open-result" data-id="${esc(s.id)}" type="button">Ver puntos de la sesión ${pointsChip(gameOf(s.id))}</button>` : ''}
    ${blocks || '<div class="empty">Sesión sin series.</div>'}
    ${s.status !== 'open' && !store.activeSession() ? `<button class="btn-ghost" data-action="reopen-session" data-id="${esc(s.id)}" type="button" style="width:100%">Reabrir para agregar series</button>` : ''}
  `;
}

// --- pestaña CUERPO ---------------------------------------------------------

function renderCuerpo() {
  const today = M.localDate();
  const rows = Object.fromEntries(['weight', 'waist', 'sleep', 'steps'].map((t) => [t, store.measurementsOfType(t)]));
  const todayValue = (type) => rows[type].find((m) => m.date === today)?.value ?? '';
  const lastValue = (type, format, empty) => (rows[type].length ? format(rows[type][rows[type].length - 1].value) : empty);
  const sleep = todayValue('sleep');
  const minutes = sleep === '' ? 0 : Math.round(sleep * 60);
  const thisWeek = M.weekStart(today);
  const weekName = ['Esta semana', 'Semana pasada', `Semana del ${fmtDateShort(M.addDays(thisWeek, -14))}`];

  return `
    <h1>Cuerpo</h1>
    <p class="sub">Llena solo lo que tengas. Guardar otra vez hoy corrige lo de hoy.</p>
    <div class="card">
      <div class="field-pair">
        <div>
          <label for="m-peso">Peso (kg)</label>
          <input id="m-peso" inputmode="decimal" enterkeyhint="done" value="${todayValue('weight')}" placeholder="${lastValue('weight', fmtNum, '—')}">
        </div>
        <div>
          <label for="m-cintura">Cintura (cm)</label>
          <input id="m-cintura" inputmode="decimal" enterkeyhint="done" value="${todayValue('waist')}" placeholder="${lastValue('waist', fmtNum, '—')}">
        </div>
      </div>
      <label for="m-sueno-h">Sueño de anoche</label>
      <div class="field-pair">
        <div class="unit-input">
          <input id="m-sueno-h" inputmode="numeric" enterkeyhint="next" value="${sleep === '' ? '' : Math.floor(minutes / 60)}" placeholder="7" aria-label="Horas dormidas">
          <span>h</span>
        </div>
        <div class="unit-input">
          <input id="m-sueno-min" inputmode="numeric" enterkeyhint="done" value="${sleep === '' ? '' : minutes % 60}" placeholder="30" aria-label="Minutos dormidos">
          <span>min</span>
        </div>
      </div>
      <label for="m-pasos">Pasos</label>
      <div class="field-pair">
        <input id="m-pasos" inputmode="numeric" enterkeyhint="done" value="${todayValue('steps')}" placeholder="${lastValue('steps', fmtSteps, '10.000')}">
        <select id="m-pasos-dia" aria-label="Día de los pasos">
          <option value="${today}">de hoy</option>
          <option value="${M.addDays(today, -1)}">de ayer</option>
        </select>
      </div>
      <button class="btn-primary" data-action="save-measures" type="button">Guardar</button>
    </div>

    <details class="card">
      <summary>Anotar el promedio de pasos de una semana</summary>
      <p class="muted small">Está en el iPhone, en Salud → Pasos → S.</p>
      <div class="field-pair">
        <select id="m-pasos-semana" aria-label="Semana del promedio">
          ${weekName.map((name, i) => `<option value="${M.addDays(thisWeek, -7 * i)}">${name}</option>`).join('')}
        </select>
        <div class="unit-input">
          <input id="m-pasos-prom" inputmode="numeric" enterkeyhint="done" placeholder="7.500" aria-label="Promedio diario de la semana">
          <span>/día</span>
        </div>
      </div>
      <button data-action="save-steps-week" type="button" style="width:100%">Guardar promedio</button>
    </details>

    ${recentMeasures()}
  `;
}

const MEASURE_TEXT = {
  weight: (v) => `Peso ${fmtNum(v)} kg`,
  waist: (v) => `Cintura ${fmtNum(v)} cm`,
  sleep: (v) => `Sueño ${fmtHours(v)}`,
  steps: (v) => `${fmtSteps(v)} pasos`,
  steps_week: (v) => `Promedio semanal ${fmtSteps(v)}/día`,
};

function recentMeasures() {
  const rows = store.state.measurements
    .filter((m) => MEASURE_TEXT[m.type])
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 12);
  if (!rows.length) return '';
  return `
    <h2>Últimos registros</h2>
    <div class="card">${rows.map((m) => `
      <div class="row small plan-row">
        <span class="muted">${fmtDateShort(m.date)}</span>
        <span class="nums">${MEASURE_TEXT[m.type](m.value)}</span>
        <button class="right btn-mini" data-action="del-measure" data-id="${esc(m.id)}" type="button">Borrar</button>
      </div>`).join('')}
    </div>`;
}

// --- pestaña AJUSTES --------------------------------------------------------

function renderAjustes() {
  const s = store.state;
  const b = store.backupStatus();
  const syncState = getSyncState();
  const outboxCount = s.eventOutbox?.length || 0;

  const syncStateText = {
    [SYNC_STATUS.SYNCED]: 'Todo sincronizado',
    [SYNC_STATUS.SYNCING]: 'Sincronizando con la nube...',
    [SYNC_STATUS.PENDING]: `${outboxCount} evento${outboxCount === 1 ? '' : 's'} pendiente${outboxCount === 1 ? '' : 's'}`,
    [SYNC_STATUS.ERROR]: 'Error en la sincronización',
  }[syncState.status] || 'Sincronización lista';

  const syncDetail = syncState.status === SYNC_STATUS.ERROR && syncState.lastError
    ? syncState.lastError
    : (s.syncEndpoint ? `Conectado a ${esc(s.syncEndpoint.replace(/^https?:\/\//, ''))}` : 'Sin configurar aún');

  return `
    <h1>Ajustes</h1>
    <p class="sub">Gym ${APP_VERSION} · rutina ${esc(CATALOG.routineVersion)}</p>

    <div class="stats">
      <div class="stat"><div class="n">${s.sessions.length}</div><div class="l">sesiones</div></div>
      <div class="stat"><div class="n">${s.sets.length}</div><div class="l">series</div></div>
      <div class="stat"><div class="n">${s.measurements.length}</div><div class="l">medidas</div></div>
    </div>

    <h2>Sincronización en segundo plano</h2>
    <div class="card">
      <div class="row">
        <span style="font-size:1.6rem">${syncBadgeText(syncState.status)}</span>
        <div class="ex-title">
          <div class="ex-name">${syncStateText}</div>
          <div class="ex-presc">${syncDetail}</div>
        </div>
      </div>
      <div style="height:12px"></div>
      <div class="row" style="gap:8px">
        <button class="btn-primary" data-action="open-sync-modal" type="button" style="flex:1">Configurar</button>
        <button data-action="manual-sync" type="button" style="flex:1">Sincronizar</button>
      </div>
    </div>

    <h2>Aviso de descanso en el reloj</h2>
    <div class="card">
      ${restAlertCard()}
    </div>

    <h2>Respaldo de emergencia (Manual)</h2>
    <div class="card">
      <div class="ex-name">${b.never ? 'Sin exportaciones manuales recientes' : `Último respaldo manual: ${relDay(b.lastExportAt.slice(0, 10))}`}</div>
      <div class="ex-presc">Exporta una copia JSON de emergencia o importa un respaldo previo en este dispositivo.</div>
      <div style="height:10px"></div>
      <button class="btn-primary" data-action="export" type="button">⬇ Exportar copia (JSON)</button>
      <div style="height:8px"></div>
      <button data-action="import" type="button" style="width:100%">⬆ Importar copia</button>
      <input type="file" id="importFile" accept="application/json,.json" class="hidden">
      <p class="small muted" style="margin-top:8px">Importar fusiona por id: nunca duplica ni borra lo que ya tienes.</p>
    </div>

    <h2>App anterior</h2>
    <div class="card">
      <p class="small muted">Si entrenaste con Gym Log v2 y quedaron series sin sincronizar en este dispositivo, se pueden recuperar. Es solo lectura: no toca los datos antiguos.</p>
      <div style="height:10px"></div>
      <button data-action="rescue" type="button" style="width:100%">Buscar y recuperar series antiguas</button>
    </div>

    <h2>Rutina</h2>
    <div class="card">
      <p class="small muted"><b>${esc(CATALOG.releaseId)}</b>. Para cambiarla, pídeselo a tu agente en el PC. Lo que ya registraste no se altera.</p>
      ${CATALOG.days.map((d) => `<div class="row small" style="padding:5px 0"><span>${esc(d.label)} · ${esc(d.name)}</span><span class="right muted">${d.plan.length} ej.</span></div>`).join('')}
    </div>

    <h2>Zona peligrosa</h2>
    <div class="card">
      <button class="btn-danger" data-action="wipe" type="button" style="width:100%">Borrar todos los datos de este dispositivo</button>
      <p class="small muted" style="margin-top:8px">Exporta antes. Esto no se puede deshacer.</p>
    </div>
  `;
}

function restAlertCard() {
  const perm = pushPermission();
  if (perm === 'unsupported') {
    return '<p class="small muted">Este navegador no admite avisos. En el iPhone, abre Gym desde su ícono en la pantalla de inicio.</p>';
  }
  if (perm === 'granted') {
    return `
      <div class="ex-name">Activado</div>
      <div class="ex-presc">Al terminar cada descanso llega una notificación; con el iPhone bloqueado, el Apple Watch te toca la muñeca.</div>
      <div style="height:10px"></div>
      <button data-action="test-push" type="button" style="width:100%">Probar: aviso en 10 s</button>`;
  }
  return `
    <div class="ex-name">${perm === 'denied' ? 'Notificaciones bloqueadas' : 'Desactivado'}</div>
    <div class="ex-presc">${perm === 'denied'
      ? 'Actívalas en Configuración → Notificaciones → Gym y vuelve aquí.'
      : 'El iPhone no deja vibrar a una web: el aviso llega como notificación desde gym-sync y el Apple Watch la reenvía.'}</div>
    <div style="height:10px"></div>
    <button class="btn-primary" data-action="enable-push" type="button" style="width:100%">Activar aviso</button>`;
}

// --- render + eventos -------------------------------------------------------

const VIEWS = { hoy: renderHoy, historial: renderRegistros, cuerpo: renderCuerpo, ajustes: renderAjustes };

let scrolledFor = null;

function render() {
  if (!store.state.ready) { view.innerHTML = '<div class="empty">Cargando…</div>'; return; }
  view.innerHTML = VIEWS[ui.tab]();
  keepScreenOn(Boolean(store.activeSession()));
  document.body.classList.toggle('training', ui.tab === 'hoy' && Boolean(store.activeSession()));
  // Cambiar de pestaña o abrir un día cambia el alto del documento: ahí iOS 26 deja las
  // barras fijas a media pantalla (viewport-fix.js).
  requestAnimationFrame(healViewport);
  for (const b of document.querySelectorAll('.tab')) {
    b.classList.toggle('active', b.dataset.tab === ui.tab);
  }

  // Al abrir (o auto-avanzar a) un ejercicio, tráelo a la vista. Sin esto el
  // avance automático deja al usuario mirando la tarjeta anterior.
  if (ui.tab === 'hoy' && ui.openExercise !== scrolledFor) {
    scrolledFor = ui.openExercise;
    const card = ui.openExercise && document.querySelector(`[data-card="${CSS.escape(ui.openExercise)}"]`);
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  if (ui.tab !== 'hoy') scrolledFor = null;
}

function readDraftFromInputs() {
  if (!ui.draft) return;
  const w = document.getElementById('f-weight');
  const r = document.getElementById('f-reps');
  if (w) ui.draft.weight = w.value === '' ? null : w.value;
  if (r) ui.draft.reps = r.value === '' ? null : r.value;
}

function draftKind() {
  const saved = store.state.sets.find((s) => s.id === ui.draft.setId);
  if (saved) return saved.kind;
  return slotById(store.activeSession(), ui.draft.slotId)?.kind || 'peso';
}

async function saveDraft(d, kind) {
  unlockAudio();
  const values = {
    weight: d.weight, unit: d.unit, rir: d.rir, loadMode: d.load,
    reps: d.reps, ...(kind === 'tiempo' ? { duration: d.reps } : {}),
  };
  if (d.setId) {
    await store.saveSet({ id: d.setId, ...values });
    buzz(18);
    toast('Serie corregida');
    ui.draft = null;
    render();
    return;
  }

  const session = store.activeSession();
  const p = slotById(session, d.slotId);
  const ex = activeExercise(session, p);
  const saved = await store.saveSet({
    ...values,
    sessionId: session.id,
    exerciseId: ex.id,
    exerciseName: ex.name,
    plannedExerciseId: ex.swapped ? p.exerciseId : null,
    machine: machineOf(session, ex.id),
    setIndex: M.nextSetIndex(store.setsOfSlot(session.id, p.exerciseId)),
    kind,
    durationUnit: p.durationUnit || null,
  });

  buzz(18);
  // Con el peso muy distinto y sin saber qué máquina es, todavía no hay récord que celebrar.
  const asking = Boolean(machineQuestion(session, ex, store.setsOfSlot(session.id, p.exerciseId))?.known);
  const records = asking ? [] : M.personalRecords(setsBefore(saved), saved);
  if (records.length) {
    buzz([40, 60, 40]);
    toast(`Récord: ${records.map(recordText).join(' · ')}`, 3500);
  }
  if (p.restSec) startRest(p.restSec);

  // Ejercicio completo → salta al siguiente pendiente. Una serie de más no mueve nada.
  const count = (q) => store.setsOfSlot(session.id, q.exerciseId).length;
  if (!p.extra && count(p) >= p.sets && ui.extraSet !== p.exerciseId) {
    const next = slotsOf(session).find((q) => !q.extra && count(q) < q.sets);
    ui.openExercise = next ? next.exerciseId : null;
    // Si la serie queda a la vista no hace falta avisar; al saltar de tarjeta, sí.
    if (!records.length) toast(next ? `Guardada: ${fmtSet(saved)}` : 'Todos los ejercicios completos');
  }
  ui.extraSet = null;
  ui.draft = null;
  render();
}

document.addEventListener('click', async (ev) => {
  const tab = ev.target.closest('.tab');
  if (tab) {
    ui.tab = tab.dataset.tab;
    ui.openSession = null;
    ui.draft = null;
    render();
    return;
  }

  const el = ev.target.closest('[data-action]');
  if (!el) return;
  const { action } = el.dataset;

  switch (action) {
    case 'pick-day':
      ui.pickDay = el.dataset.day;
      render();
      break;

    case 'start-session': {
      const session = await store.startSession(el.dataset.day);
      ui.pickDay = null;
      // Abre directo el primer ejercicio: una pulsación menos para empezar.
      ui.openExercise = session.planSnapshot[0]?.exerciseId || null;
      ui.draft = null;
      render();
      break;
    }

    case 'open-ex': {
      const id = el.dataset.ex;
      ui.openExercise = ui.openExercise === id ? null : id;
      ui.extraSet = null;
      ui.draft = null;
      render();
      break;
    }

    case 'step': {
      readDraftFromInputs();
      const field = el.dataset.field;
      const delta = Number(el.dataset.delta);
      const cur = Number(String(ui.draft[field] ?? 0).replace(',', '.')) || 0;
      ui.draft[field] = Math.max(0, M.round(cur + delta, 2));
      buzz(8);
      render();
      break;
    }

    case 'set-rir':
      readDraftFromInputs();
      ui.draft.rir = el.dataset.rir === '' ? null : Number(el.dataset.rir);
      render();
      break;

    case 'toggle-unit': {
      readDraftFromInputs();
      const from = ui.draft.unit;
      const to = from === 'kg' ? 'lb' : 'kg';
      // Convierte el valor visible para no perder la carga ya escrita.
      const w = Number(String(ui.draft.weight ?? 0).replace(',', '.')) || 0;
      ui.draft.weight = w ? M.fromKg(M.toKg(w, from), to) : ui.draft.weight;
      ui.draft.unit = to;
      render();
      break;
    }

    case 'set-load':
      readDraftFromInputs();
      ui.draft.load = el.dataset.load;
      render();
      break;

    case 'set-machine': {
      const session = store.activeSession();
      const { ex, machine } = el.dataset;
      const past = store.state.sets.filter((s) => s.sessionId !== session.id);
      readDraftFromInputs();
      ui.askMachine = null;
      await store.setMachine(session.id, ex, machine === 'nueva' ? M.newMachine(past, ex) : machine || null);
      buzz(8);
      toast(machineOf(session, ex) === null ? 'Misma máquina' : 'Otra máquina: historial aparte, sin quitar puntos');
      render();
      break;
    }

    case 'ask-machine':
      readDraftFromInputs();
      ui.askMachine = el.dataset.ex;
      render();
      break;

    case 'extra-set':
      ui.extraSet = el.dataset.ex;
      ui.draft = null;
      render();
      break;

    case 'open-swap': {
      const session = store.activeSession();
      const p = slotById(session, ui.openExercise);
      const current = activeExercise(session, p);
      const canMove = store.setsOfSlot(session.id, p.exerciseId).filter((s) => s.exerciseId === current.id).length;
      openSheet({ mode: 'swap', sessionId: session.id, slotId: p.exerciseId, currentId: current.id, canMove, move: false });
      break;
    }

    case 'open-add':
      openSheet({ mode: 'add', sessionId: store.activeSession().id });
      break;

    // Registros: todas las series de ese bloque se hicieron en otra máquina.
    case 'move-sets': {
      const first = store.state.sets.find((s) => s.id === el.dataset.id);
      const slotId = M.slotOf(first);
      const setIds = store.setsOfSlot(first.sessionId, slotId)
        .filter((s) => s.exerciseId === first.exerciseId).map((s) => s.id);
      openSheet({ mode: 'move', sessionId: first.sessionId, slotId, currentId: first.exerciseId, setIds });
      break;
    }

    case 'sheet-group':
      rememberMove();
      ui.sheet.group = el.dataset.group;
      renderSheetList();
      break;

    case 'pick-exercise':
      rememberMove();
      await pickExercise(el.dataset.ex, el.dataset.name);
      break;

    case 'close-sheet': closeSheet(); break;

    case 'remove-extra': {
      const session = store.activeSession();
      await store.setExtras(session.id, session.extras.filter((e) => e.exerciseId !== ui.openExercise));
      ui.openExercise = null;
      ui.draft = null;
      render();
      break;
    }

    case 'save-set': {
      readDraftFromInputs();
      const d = ui.draft;
      const kind = draftKind();
      const isTime = kind === 'tiempo';
      // Falta un dato: lleva al campo en vez de guardar una serie con cero.
      if (!isTime && numberOf(d.weight) === null) { document.getElementById('f-weight').focus(); break; }
      if (!numberOf(d.reps)) { document.getElementById('f-reps').focus(); break; }
      // Un toque doble no debe guardar dos veces la misma serie.
      if (ui.saving) break;
      ui.saving = true;
      try {
        await saveDraft(d, kind);
      } finally {
        ui.saving = false;
      }
      break;
    }

    case 'edit-set': {
      const s = store.state.sets.find((x) => x.id === el.dataset.id);
      if (!s) break;
      if (ui.tab === 'hoy') ui.openExercise = M.slotOf(s);
      ui.draft = editDraft(s);
      render();
      break;
    }

    case 'cancel-edit':
      ui.draft = null;
      render();
      break;

    // Deshacer devuelve los valores al formulario: casi siempre se guarda de nuevo, corregida.
    case 'undo-set': {
      const s = store.state.sets.find((x) => x.id === el.dataset.id);
      if (!s) break;
      await store.deleteSet(s.id);
      stopRest();
      const slotId = M.slotOf(s);
      const session = store.activeSession();
      const p = slotById(session, slotId);
      // La serie vuelve al formulario con la máquina en la que se hizo.
      if (p && !p.extra && activeExercise(session, p).id !== s.exerciseId) {
        await store.swapExercise(session.id, slotId, { exerciseId: s.exerciseId, exerciseName: s.exerciseName });
      }
      ui.openExercise = slotId;
      ui.extraSet = store.setsOfSlot(s.sessionId, slotId).length >= (p?.sets || 0) ? slotId : null;
      ui.draft = { ...editDraft(s), setId: null };
      toast('Serie deshecha');
      render();
      break;
    }

    case 'del-set':
      if (!confirm('¿Borrar esta serie?')) break;
      await store.deleteSet(el.dataset.id);
      ui.draft = null;
      toast('Serie borrada');
      render();
      break;

    case 'finish-session': {
      const session = store.activeSession();
      const n = store.setsOfSession(session.id).length;
      if (n === 0) {
        await store.discardSession(session.id);
        toast('Sesión vacía descartada');
      } else {
        await store.finishSession();
      }
      ui.openExercise = null;
      ui.draft = null;
      ui.pickDay = null;
      stopRest();
      render();
      if (n) showResult(session.id);
      break;
    }

    case 'open-result': showResult(el.dataset.id); break;
    case 'open-league': openLeague(leagueDetail(league())); break;
    case 'close-league': clearMedal(); leagueEl.classList.add('hidden'); break;

    case 'discard-session':
      await store.discardSession(store.activeSession().id);
      ui.openExercise = null;
      toast('Sesión descartada');
      render();
      break;

    case 'view-session':
      ui.draft = null;
      ui.openSession = el.dataset.id;
      ui.tab = 'historial';
      render();
      break;

    case 'close-session-detail':
      ui.openSession = null;
      ui.draft = null;
      render();
      break;

    case 'reopen-session':
      await store.reopenSession(el.dataset.id);
      ui.openSession = null;
      ui.tab = 'hoy';
      toast('Sesión reabierta');
      render();
      break;

    case 'save-measures': {
      const peso = document.getElementById('m-peso').value.trim();
      const cintura = document.getElementById('m-cintura').value.trim();
      let n = 0;
      if (peso !== '') { await store.saveMeasurement({ type: 'weight', value: peso, unit: 'kg' }); n += 1; }
      if (cintura !== '') { await store.saveMeasurement({ type: 'waist', value: cintura, unit: 'cm' }); n += 1; }
      const sueno = hoursFromParts(
        document.getElementById('m-sueno-h').value,
        document.getElementById('m-sueno-min').value,
      );
      if (sueno !== null) { await store.saveMeasurement({ type: 'sleep', value: sueno, unit: 'h' }); n += 1; }
      const pasos = stepsFromInput(document.getElementById('m-pasos').value);
      if (pasos !== null) {
        await store.saveMeasurement({ type: 'steps', value: pasos, date: document.getElementById('m-pasos-dia').value });
        n += 1;
      }
      toast(n ? 'Registro guardado' : 'Nada que guardar');
      render();
      break;
    }

    case 'save-steps-week': {
      const prom = stepsFromInput(document.getElementById('m-pasos-prom').value);
      if (prom === null) { toast('Escribe el promedio diario de la semana'); break; }
      await store.saveMeasurement({ type: 'steps_week', value: prom, date: document.getElementById('m-pasos-semana').value });
      toast('Promedio semanal guardado');
      render();
      break;
    }

    case 'enable-push': {
      const res = await enablePush(store);
      toast(res.ok ? 'Aviso activado' : `Error: ${res.error}`, res.ok ? 1900 : 4000);
      render();
      break;
    }

    case 'test-push':
      scheduleRestPush(store, Date.now() + 10000);
      toast('Bloquea el iPhone: en 10 s debe llegar el aviso', 3500);
      break;

    case 'del-measure':
      await store.deleteMeasurement(el.dataset.id);
      render();
      break;

    case 'export': await exportBackup(); render(); break;

    case 'go-backup':
      ui.tab = 'ajustes';
      render();
      document.querySelector('[data-action="export"]')?.scrollIntoView({ block: 'center' });
      break;

    case 'rescue': {
      const { readLegacy } = await import('./rescue.js');
      const legacy = await readLegacy();
      if (!legacy) { toast('No se encontraron datos de la app anterior'); break; }
      const r = await store.importData(legacy);
      toast(r.sets ? `Recuperadas ${r.sets} series` : 'Ya estaban recuperadas');
      render();
      break;
    }

    case 'import': document.getElementById('importFile').click(); break;

    case 'wipe':
      if (confirm('¿Borrar TODAS las sesiones, series y medidas de este dispositivo? Exporta antes: no se puede deshacer.')) {
        await store.wipe();
        toast('Datos borrados');
        render();
      }
      break;

    case 'open-sync-modal': {
      const cfg = await store.getSyncConfig();
      const ep = document.getElementById('syncEndpointInput');
      const tk = document.getElementById('syncTokenInput');
      if (ep) ep.value = cfg.endpoint || '';
      if (tk) tk.value = cfg.token || '';
      document.getElementById('syncModal')?.classList.remove('hidden');
      updateSyncBadge();
      break;
    }

    case 'close-sync-modal':
      document.getElementById('syncModal')?.classList.add('hidden');
      break;

    case 'save-sync-config': {
      const endpoint = document.getElementById('syncEndpointInput')?.value.trim() || '';
      const token = document.getElementById('syncTokenInput')?.value.trim() || '';
      await store.setSyncConfig({ endpoint, token });
      toast('Ajustes de sincronización guardados');
      document.getElementById('syncModal')?.classList.add('hidden');
      const res = await flushOutbox(store, { force: true });
      if (res.ok && res.sent > 0) toast(`✓ ${res.sent} eventos sincronizados`);
      break;
    }

    case 'test-sync': {
      const endpoint = document.getElementById('syncEndpointInput')?.value.trim() || '';
      const token = document.getElementById('syncTokenInput')?.value.trim() || '';
      if (!endpoint || !token) {
        toast('Ingresa endpoint y token para probar');
        break;
      }
      toast('Probando conexión...');
      const res = await testSyncConnection(endpoint, token);
      if (res.ok) {
        toast('✓ Conexión exitosa con el servidor');
      } else {
        toast(`Error: ${res.error}`);
      }
      break;
    }

    case 'manual-sync': {
      toast('Sincronizando...');
      const res = await flushOutbox(store, { force: true });
      if (res.ok) {
        toast(res.sent > 0 ? `✓ Sincronizados ${res.sent} eventos` : '✓ Todo al día (0 pendientes)');
      } else {
        toast(`Error: ${res.error || res.reason}`);
      }
      break;
    }

    default: break;
  }
});

document.addEventListener('change', async (ev) => {
  if (ev.target.id === 'importFile' && ev.target.files.length) {
    try {
      const text = await ev.target.files[0].text();
      const report = await store.importData(JSON.parse(text));
      toast(`Importado: ${report.sets} series, ${report.sessions} sesiones`);
      render();
    } catch (err) {
      toast('No se pudo importar: archivo inválido');
    }
    ev.target.value = '';
  }
});

// Escribir solo toca el texto del botón o la lista: rehacer la pantalla cerraría el teclado.
document.addEventListener('input', (ev) => {
  if (ev.target.id === 'sheetQuery') {
    rememberMove();
    ui.sheet.query = ev.target.value;
    renderSheetList();
  }
  if (ev.target.id === 'f-weight' || ev.target.id === 'f-reps') {
    readDraftFromInputs();
    document.getElementById('saveSet').textContent = saveLabel(ui.draft, draftKind() === 'tiempo');
  }
});

// Al tocar un número se selecciona entero: se escribe el nuevo sin borrar el anterior.
document.addEventListener('focusin', (ev) => {
  if (ev.target.id === 'f-weight' || ev.target.id === 'f-reps') ev.target.setSelectionRange(0, ev.target.value.length);
});

// Enter en un campo numérico guarda la serie: registrar sin soltar el teléfono.
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Enter') return;
  if (ev.target.id === 'f-weight' || ev.target.id === 'f-reps') {
    ev.preventDefault();
    ev.target.blur();
    document.querySelector('[data-action="save-set"]')?.click();
  }
});

async function exportBackup() {
  const data = store.exportData();
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `gym-${M.localDate()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  await store.markExported();
  toast(`Exportadas ${data.counts.sets} series`);
}

// --- temporizador de descanso ----------------------------------------------

let restTimer = null;
function startRest(seconds) {
  ui.restEndsAt = Date.now() + seconds * 1000;
  scheduleRestPush(store, ui.restEndsAt);
  restEl.classList.remove('hidden');
  tickRest();
  clearInterval(restTimer);
  restTimer = setInterval(tickRest, 250);
}

/** ±15 s sobre el descanso en curso; el aviso del reloj se reagenda. */
function adjustRest(deltaSec) {
  if (!ui.restEndsAt) return;
  ui.restEndsAt = Math.max(Date.now() + 5000, ui.restEndsAt + deltaSec * 1000);
  scheduleRestPush(store, ui.restEndsAt);
  tickRest();
}

function tickRest() {
  if (!ui.restEndsAt) return;
  const left = (ui.restEndsAt - Date.now()) / 1000;
  if (left <= 0) {
    restLabel.textContent = '0:00';
    // Con la app a la vista: pitido (y vibración donde exista). Con el iPhone
    // bloqueado, el aviso lo da el push que ya agendó gym-sync.
    beep();
    buzz([60, 40, 60]);
    stopRest({ fromTimer: true });
    return;
  }
  restLabel.textContent = fmtClock(left);
}

function stopRest({ fromTimer = false } = {}) {
  if (!fromTimer && ui.restEndsAt) cancelRestPush(store);
  clearInterval(restTimer);
  restTimer = null;
  ui.restEndsAt = null;
  restEl.classList.add('hidden');
}

document.getElementById('restSkip').addEventListener('click', () => stopRest());
document.getElementById('restMinus').addEventListener('click', () => adjustRest(-15));
document.getElementById('restPlus').addEventListener('click', () => adjustRest(15));

// Cronómetro de la sesión: actualiza solo ese nodo, sin re-render completo
// (un re-render mientras escribes borraría lo que estás tecleando).
setInterval(() => {
  const s = store.activeSession();
  const node = document.getElementById('elapsed');
  if (!s || !node) return;
  node.textContent = sessionMeta(s);
}, 1000);

// --- arranque ---------------------------------------------------------------

installViewportFix();
store.subscribe(() => {});
store.init()
  .then(() => {
    initSyncFromStore(store);
    render();
    updateSyncBadge();
    flushOutbox(store).catch(() => {});
  })
  .catch((err) => {
    view.innerHTML = `<div class="empty">No se pudo abrir la base de datos local.<br><span class="small">${esc(err.message)}</span></div>`;
  });

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* sin offline, la app igual funciona */ });
  });
}
