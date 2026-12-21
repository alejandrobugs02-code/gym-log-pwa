// Estado de la aplicación. Mantiene todo en memoria (un historial de años son
// pocos MB) y persiste cada cambio en IndexedDB inmediatamente. Las lecturas
// nunca esperan a disco; las escrituras nunca esperan a la red.

import * as db from './db.js';
import {
  normalizeSet, newSession, closeSession, nextDayId, newId, localDate, slotOf, nextSetIndex, lastSessionSets,
} from './model.js';
import { CATALOG, DAY_BY_ID } from './catalog.js';
import { exerciseInfo, isFree, resolveId } from './library.js';
import {
  annulEvent, measurementEvent, recoveryEvent, sessionEvent, setEvent, toNdjson,
} from './event-log.js';
import { flushOutbox } from './sync.js';

export const APP_VERSION = '2.5.0';
export const EXPORT_SCHEMA = 1;

export function canonicalMeasurementType(type) {
  return ({ peso: 'weight', cintura: 'waist', sueno: 'sleep', pasos: 'steps' })[type] || type || 'weight';
}

const MEASUREMENT_UNITS = { weight: 'kg', waist: 'cm', sleep: 'h', steps: 'pasos', steps_week: 'pasos/día' };

// Localmente sueño y pasos conviven con peso y cintura (una cifra por día; el
// promedio semanal, una por semana fechada en su lunes), pero en el log
// compartido son `recuperacion`, no `medida`.
const RECOVERY_TYPES = new Set(['sleep', 'steps', 'steps_week']);

function logTipo(type) {
  return RECOVERY_TYPES.has(type) ? 'recuperacion' : 'medida';
}

// Un respaldo es un archivo de fuera: lo que se dibuja sin escapar tiene que ser número, id o fecha.
const SAFE_ID = /^[\w.:-]+$/;
const SAFE_DATE = /^\d{4}-\d{2}-\d{2}$/;
const numberOrNull = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));

function cleanSession(raw) {
  const planSnapshot = (Array.isArray(raw.planSnapshot) ? raw.planSnapshot : []).map((p) => ({
    ...p,
    ...Object.fromEntries(['sets', 'repMin', 'repMax', 'rir', 'restSec'].map((k) => [k, numberOrNull(p[k])])),
    ...(p.topRepMax ? { topRepMin: numberOrNull(p.topRepMin), topRepMax: numberOrNull(p.topRepMax) } : {}),
    ...(p.durationUnit ? { durationUnit: String(p.durationUnit).replace(/\W/g, '') } : {}),
  }));
  return { ...raw, planSnapshot };
}

export function createStore() {
  const listeners = new Set();
  const state = {
    ready: false,
    sets: [],
    sessions: [],
    measurements: [],
    eventOutbox: [],
    activeSessionId: null,
    catalog: CATALOG,
  };

  let conn = null;

  function emit() {
    for (const fn of listeners) fn(state);
  }

  // Las escrituras que tocan la cola van de una en una: la sincronización no
  // puede guardar ni enviar un evento cuya serie todavía no está en disco.
  let queue = Promise.resolve();
  const inOrder = (task) => {
    const run = queue.then(task);
    queue = run.catch(() => {});
    return run;
  };

  return {
    state,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    async init(indexedDBImpl) {
      conn = await db.openDb(indexedDBImpl);
      const [sets, sessions, measurements, activeSessionId, lastExportAt, eventOutbox, syncEndpoint, syncToken] = await Promise.all([
        db.getAll(conn, db.STORES.sets),
        db.getAll(conn, db.STORES.sessions),
        db.getAll(conn, db.STORES.measurements),
        db.getMeta(conn, 'activeSessionId', null),
        db.getMeta(conn, 'lastExportAt', null),
        db.getMeta(conn, 'eventOutbox', []),
        db.getMeta(conn, 'syncEndpoint', ''),
        db.getMeta(conn, 'syncToken', ''),
      ]);
      // Una máquina escrita a mano que ya se identificó se junta con su ejercicio
      // real. Solo en memoria: lo guardado conserva lo que se escribió.
      state.sets = sets.map((s) => {
        const id = resolveId(s.exerciseId);
        return s.exerciseId.startsWith('libre-') && id !== s.exerciseId
          ? { ...s, exerciseId: id, exerciseName: exerciseInfo(id).name } : s;
      });
      state.sessions = sessions;
      state.measurements = measurements.map((row) => ({
        ...row,
        type: canonicalMeasurementType(row.type),
      }));
      const migratedMeasurements = state.measurements.filter((row, index) => (
        row.type !== measurements[index].type
      ));
      await db.putMany(conn, db.STORES.measurements, migratedMeasurements);
      state.lastExportAt = lastExportAt;
      state.eventOutbox = Array.isArray(eventOutbox) ? eventOutbox : [];
      state.syncEndpoint = syncEndpoint || '';
      state.syncToken = syncToken || '';
      // Solo se considera activa si la sesión existe y sigue abierta.
      const active = sessions.find((s) => s.id === activeSessionId);
      state.activeSessionId = active && active.status === 'open' ? activeSessionId : null;
      state.ready = true;
      emit();
      return state;
    },

    async queueEvent(item) {
      await inOrder(async () => {
        state.eventOutbox.push(item);
        await db.setMeta(conn, 'eventOutbox', state.eventOutbox);
      });
      // Auto-sincronización transparente en segundo plano
      flushOutbox(this).catch(() => {});
      return item;
    },

    /**
     * `plan` calcula filas, eventos y estado nuevo; se escriben en una transacción
     * y solo entonces pasan a la memoria. Un fallo no deja nada a medias ni por enviar.
     */
    async commit(plan) {
      const result = await inOrder(async () => {
        const { changes, events, next, value } = plan();
        const eventOutbox = [...state.eventOutbox, ...events];
        await db.writeAll(conn, [...changes, { store: db.STORES.meta, put: { key: 'eventOutbox', value: eventOutbox } }]);
        Object.assign(state, next, { eventOutbox });
        return value;
      });
      flushOutbox(this).catch(() => {});
      emit();
      return result;
    },

    async removeEventsFromOutbox(eventIds) {
      const idSet = new Set(eventIds);
      await inOrder(async () => {
        state.eventOutbox = state.eventOutbox.filter((e) => !idSet.has(e.id));
        await db.setMeta(conn, 'eventOutbox', state.eventOutbox);
      });
      emit();
    },

    async getSyncConfig() {
      const [endpoint, token] = await Promise.all([
        db.getMeta(conn, 'syncEndpoint', state.syncEndpoint || ''),
        db.getMeta(conn, 'syncToken', state.syncToken || ''),
      ]);
      return { endpoint: endpoint || '', token: token || '' };
    },

    async setSyncConfig({ endpoint, token }) {
      state.syncEndpoint = endpoint ? String(endpoint).trim() : '';
      state.syncToken = token ? String(token).trim() : '';
      await Promise.all([
        db.setMeta(conn, 'syncEndpoint', state.syncEndpoint),
        db.setMeta(conn, 'syncToken', state.syncToken),
      ]);
      emit();
      try {
        flushOutbox(this).catch(() => {});
      } catch (_) { /* noop */ }
    },

    eventLogExport() {
      return {
        count: state.eventOutbox.length,
        ndjson: toNdjson(state.eventOutbox),
      };
    },

    // --- sesiones ---

    activeSession() {
      return state.sessions.find((s) => s.id === state.activeSessionId) || null;
    },

    /** Último día entrenado en cualquier sesión cerrada o abierta. */
    suggestedDayId() {
      const done = state.sessions
        .filter((s) => s.status !== 'discarded')
        .sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));
      const last = done.length ? done[done.length - 1] : null;
      if (last && last.status === 'open') return last.dayId;
      return nextDayId(CATALOG.sequence, last ? last.dayId : null);
    },

    async startSession(dayId) {
      const existing = this.activeSession();
      if (existing) return existing;
      const session = newSession({
        dayId,
        day: DAY_BY_ID[dayId],
        routineVersion: CATALOG.routineVersion,
      });
      state.sessions.push(session);
      state.activeSessionId = session.id;
      await db.put(conn, db.STORES.sessions, session);
      await db.setMeta(conn, 'activeSessionId', session.id);
      const logEvent = sessionEvent(session);
      session.logRef = logEvent.id;
      await db.put(conn, db.STORES.sessions, session);
      await this.queueEvent(logEvent);
      emit();
      return session;
    },

    /** Reabre una sesión cerrada (olvidaste una serie al terminar). */
    async reopenSession(sessionId) {
      const i = state.sessions.findIndex((s) => s.id === sessionId);
      if (i === -1) return null;
      const previous = state.sessions[i];
      state.sessions[i] = { ...previous, status: 'open', endedAt: null };
      const logEvent = sessionEvent(state.sessions[i], { op: 'corregir', ref: previous.logRef || previous.id });
      state.sessions[i].logRef = logEvent.id;
      state.activeSessionId = sessionId;
      await db.put(conn, db.STORES.sessions, state.sessions[i]);
      await db.setMeta(conn, 'activeSessionId', sessionId);
      await this.queueEvent(logEvent);
      emit();
      return state.sessions[i];
    },

    async finishSession(status = 'completed') {
      const session = this.activeSession();
      if (!session) return null;
      const closed = closeSession(session, status);
      const logEvent = sessionEvent(closed, { op: 'corregir', ref: session.logRef || session.id });
      closed.logRef = logEvent.id;
      const i = state.sessions.findIndex((s) => s.id === session.id);
      state.sessions[i] = closed;
      state.activeSessionId = null;
      await db.put(conn, db.STORES.sessions, closed);
      await db.setMeta(conn, 'activeSessionId', null);
      await this.queueEvent(logEvent);
      emit();
      return closed;
    },

    /** Descarta una sesión vacía sin dejar basura en el historial. */
    async discardSession(sessionId) {
      const setsOfSession = state.sets.filter((s) => s.sessionId === sessionId);
      if (setsOfSession.length) return false;
      const session = state.sessions.find((s) => s.id === sessionId);
      state.sessions = state.sessions.filter((s) => s.id !== sessionId);
      if (state.activeSessionId === sessionId) state.activeSessionId = null;
      await db.del(conn, db.STORES.sessions, sessionId);
      await db.setMeta(conn, 'activeSessionId', state.activeSessionId);
      if (session) await this.queueEvent(annulEvent({ tipo: 'sesion', fecha: session.date, ref: session.logRef || session.id }));
      emit();
      return true;
    },

    async updateSession(sessionId, changes) {
      const updated = await inOrder(async () => {
        const i = state.sessions.findIndex((s) => s.id === sessionId);
        if (i === -1) return null;
        state.sessions[i] = { ...state.sessions[i], ...changes };
        await db.put(conn, db.STORES.sessions, state.sessions[i]);
        return state.sessions[i];
      });
      emit();
      return updated;
    },

    /**
     * Cambia el ejercicio de un puesto del plan solo en esta sesión; `null` vuelve
     * al del plan. El plan guardado no se toca: el cambio viaja en cada serie.
     */
    async swapExercise(sessionId, slotId, exercise) {
      const session = state.sessions.find((s) => s.id === sessionId);
      if (!session) return null;
      const swaps = { ...(session.swaps || {}) };
      if (exercise && exercise.exerciseId !== slotId) swaps[slotId] = exercise;
      else delete swaps[slotId];
      return this.updateSession(sessionId, { swaps });
    },

    /**
     * Respuesta a «¿es la misma máquina?»: `machine` null es la de siempre. Marca las series de hoy
     * de ese ejercicio en una sola escritura; las siguientes la heredan de la sesión.
     */
    async setMachine(sessionId, exerciseId, machine) {
      const session = state.sessions.find((s) => s.id === sessionId);
      if (!session) return;
      const machines = { ...(session.machines || {}), [exerciseId]: machine };
      const changed = this.setsOfExerciseInSession(sessionId, exerciseId).filter((s) => (s.machine || null) !== machine);
      if (changed.length) await this.saveSets(changed.map(({ id }) => ({ id, machine })), { id: sessionId, machines });
      else await this.updateSession(sessionId, { machines });
    },

    /** Agrega (o quita) un ejercicio fuera del plan en esta sesión. */
    async setExtras(sessionId, extras) {
      return this.updateSession(sessionId, { extras });
    },

    /** Pasa series ya guardadas a otro ejercicio: se anotaron antes de cambiarlo. */
    async reassignSets(setIds, slotId, exercise) {
      const { exerciseId, exerciseName, loadMode = null } = exercise;
      const { sessionId } = state.sets.find((s) => s.id === setIds[0]) || {};
      const session = state.sessions.find((s) => s.id === sessionId);
      const plan = session?.planSnapshot || [];
      // La misma máquina que heredarán las siguientes: la respondida hoy o la de la última vez.
      const answer = session?.machines?.[exerciseId];
      const machine = answer !== undefined ? answer
        : lastSessionSets(state.sets.filter((s) => s.sessionId !== sessionId), exerciseId)[0]?.machine || null;
      // Un ejercicio agregado hoy no reemplaza nada del plan: simplemente pasa a ser otro.
      const extra = plan.length > 0 && !plan.some((p) => p.exerciseId === slotId);
      const newSlot = extra ? exerciseId : slotId;
      const taken = newSlot === slotId ? [] : [...this.setsOfSlot(sessionId, newSlot)];
      const inputs = setIds.map((id) => {
        const previous = state.sets.find((s) => s.id === id);
        const input = {
          id, exerciseId, exerciseName, machine,
          // En una máquina escrita a mano él eligió qué peso anotaba: identificarla no lo cambia.
          loadMode: (isFree(previous.exerciseId) && previous.loadMode) || loadMode,
          plannedExerciseId: exerciseId === newSlot ? null : newSlot,
        };
        if (newSlot !== slotId) {
          input.setIndex = nextSetIndex(taken);
          taken.push(input);
        }
        return input;
      });
      let updated = null;
      if (setIds.length && extra && session.extras) {
        const rest = session.extras.filter((e) => e.exerciseId !== slotId && e.exerciseId !== exerciseId);
        const planned = plan.some((p) => p.exerciseId === exerciseId);
        updated = { id: session.id, extras: planned ? rest : [...rest, { exerciseId, exerciseName }] };
      }
      return this.saveSets(inputs, updated);
    },

    async setSessionNote(sessionId, note) {
      return this.updateSession(sessionId, { note: String(note || '').slice(0, 2000) });
    },

    // --- series ---

    setsOfSession(sessionId) {
      return state.sets
        .filter((s) => s.sessionId === sessionId)
        .sort((a, b) => a.setIndex - b.setIndex || String(a.createdAt).localeCompare(String(b.createdAt)));
    },

    setsOfExerciseInSession(sessionId, exerciseId) {
      return this.setsOfSession(sessionId).filter((s) => s.exerciseId === exerciseId);
    },

    /** Series de un puesto del plan, se hayan hecho con ese ejercicio o con un sustituto. */
    setsOfSlot(sessionId, slotId) {
      return this.setsOfSession(sessionId).filter((s) => slotOf(s) === slotId);
    },

    /** Guarda una serie. Nunca falla por validación: normaliza y persiste. */
    async saveSet(input) {
      const [set] = await this.saveSets([input]);
      return set;
    },

    /** Varias series (y los cambios de su sesión, si hay) en una sola escritura. */
    async saveSets(inputs, sessionPatch = null) {
      if (!inputs.length) return [];
      return this.commit(() => {
        const events = [];
        const rows = inputs.map((input) => {
          const previous = state.sets.find((s) => s.id === input.id);
          // Corregir una serie antigua cambia lo escrito y conserva su fecha y su hora.
          const merged = previous ? { ...previous, ...input } : input;
          const exercise = exerciseInfo(merged.exerciseId, merged.exerciseName);
          const set = normalizeSet({ ...merged, exerciseName: exercise.name });
          set.canonicalExerciseId = exercise.id;
          set.routineVersion = input.routineVersion || previous?.routineVersion
            || this.activeSession()?.routineVersion || CATALOG.routineVersion;
          const logEvent = setEvent(set, previous
            ? { op: 'corregir', ref: previous.logRef || previous.id }
            : {});
          set.logRef = logEvent.id;
          events.push(logEvent);
          return set;
        });
        const current = sessionPatch && state.sessions.find((s) => s.id === sessionPatch.id);
        const session = current ? { ...current, ...sessionPatch } : null;
        const byId = new Map(rows.map((r) => [r.id, r]));
        const known = new Set(state.sets.map((s) => s.id));
        return {
          events,
          value: rows,
          changes: [
            ...rows.map((put) => ({ store: db.STORES.sets, put })),
            ...(session ? [{ store: db.STORES.sessions, put: session }] : []),
          ],
          next: {
            sets: [...state.sets.map((s) => byId.get(s.id) || s), ...rows.filter((r) => !known.has(r.id))],
            ...(session ? { sessions: state.sessions.map((s) => (s.id === session.id ? session : s)) } : {}),
          },
        };
      });
    },

    async deleteSet(setId) {
      if (!state.sets.some((s) => s.id === setId)) return;
      await this.commit(() => {
        const previous = state.sets.find((s) => s.id === setId);
        return {
          changes: [{ store: db.STORES.sets, del: setId }],
          events: previous
            ? [annulEvent({ tipo: 'serie', fecha: previous.date, ref: previous.logRef || previous.id })] : [],
          next: { sets: state.sets.filter((s) => s.id !== setId) },
        };
      });
    },

    // --- medidas corporales ---

    async saveMeasurement({ type, value, unit, date, note }) {
      const canonicalType = canonicalMeasurementType(type);
      const row = {
        id: newId(),
        type: canonicalType,
        value: Number(String(value).replace(',', '.')) || 0,
        unit: unit || MEASUREMENT_UNITS[canonicalType] || 'kg',
        date: date || localDate(),
        note: String(note || '').slice(0, 300),
        createdAt: new Date().toISOString(),
      };
      // Una medida por tipo y día: re-pesarse el mismo día corrige, no duplica.
      const dupe = state.measurements.find((m) => m.type === row.type && m.date === row.date);
      if (dupe) {
        row.id = dupe.id;
        row.createdAt = dupe.createdAt;
        state.measurements = state.measurements.map((m) => (m.id === dupe.id ? row : m));
      } else {
        state.measurements.push(row);
      }
      const toEvent = RECOVERY_TYPES.has(canonicalType) ? recoveryEvent : measurementEvent;
      const logEvent = toEvent(row, dupe
        ? { op: 'corregir', ref: dupe.logRef || dupe.id }
        : {});
      row.logRef = logEvent.id;
      await db.put(conn, db.STORES.measurements, row);
      await this.queueEvent(logEvent);
      emit();
      return row;
    },

    async deleteMeasurement(id) {
      const previous = state.measurements.find((m) => m.id === id);
      state.measurements = state.measurements.filter((m) => m.id !== id);
      await db.del(conn, db.STORES.measurements, id);
      if (previous) await this.queueEvent(annulEvent({ tipo: logTipo(previous.type), fecha: previous.date, ref: previous.logRef || previous.id }));
      emit();
    },

    measurementsOfType(type) {
      const canonicalType = canonicalMeasurementType(type);
      return state.measurements
        .filter((m) => canonicalMeasurementType(m.type) === canonicalType)
        .sort((a, b) => String(a.date).localeCompare(String(b.date)));
    },

    // --- respaldo / integración con el vault ---

    /**
     * Estado del respaldo. El único riesgo serio del diseño local-first es
     * perder el teléfono sin haber exportado, así que la app tiene que decirlo
     * en vez de confiar en que el usuario se acuerde.
     */
    backupStatus(now = Date.now()) {
      const last = state.lastExportAt;
      const pending = state.sessions.filter((s) => (
        s.status !== 'open' && (!last || String(s.startedAt) > String(last))
      )).length;
      const days = last ? Math.floor((now - new Date(last).getTime()) / 86400000) : null;
      // Con 6 días de rutina, 4 sesiones son ~4-5 días de entrenamiento.
      const overdue = pending >= 4 || (pending > 0 && days !== null && days >= 7);
      return { pending, days, lastExportAt: last, never: !last, overdue };
    },

    async markExported(when = new Date().toISOString()) {
      state.lastExportAt = when;
      await db.setMeta(conn, 'lastExportAt', when);
      emit();
      return when;
    },

    exportData() {
      return {
        schema: EXPORT_SCHEMA,
        appVersion: APP_VERSION,
        exportedAt: new Date().toISOString(),
        routineVersion: CATALOG.routineVersion,
        counts: {
          sessions: state.sessions.length,
          sets: state.sets.length,
          measurements: state.measurements.length,
        },
        sessions: state.sessions,
        sets: state.sets,
        measurements: state.measurements,
        eventOutbox: state.eventOutbox,
      };
    },

    /**
     * Importa un respaldo fusionando por id: reimportar el mismo archivo no
     * duplica nada y nunca borra lo que ya existe en el dispositivo.
     */
    async importData(payload) {
      if (!payload || typeof payload !== 'object') throw new Error('Archivo inválido');
      const report = { sessions: 0, sets: 0, measurements: 0, skipped: 0 };

      const mergeInto = async (arr, incoming, storeName, normalize) => {
        const byId = new Map(arr.map((x) => [x.id, x]));
        const toPut = [];
        for (const raw of incoming || []) {
          if (!raw || !SAFE_ID.test(raw.id) || (raw.date && !SAFE_DATE.test(raw.date))) { report.skipped += 1; continue; }
          if (byId.has(raw.id)) { report.skipped += 1; continue; }
          const row = normalize ? normalize(raw) : raw;
          byId.set(row.id, row);
          arr.push(row);
          toPut.push(row);
        }
        await db.putMany(conn, storeName, toPut);
        return toPut.length;
      };

      report.sessions = await mergeInto(state.sessions, payload.sessions, db.STORES.sessions, cleanSession);
      report.sets = await mergeInto(state.sets, payload.sets, db.STORES.sets,
        (r) => normalizeSet({ ...r, createdAt: r.createdAt }));
      report.measurements = await mergeInto(
        state.measurements,
        payload.measurements,
        db.STORES.measurements,
        (row) => ({ ...row, value: Number(row.value) || 0, type: canonicalMeasurementType(row.type) }),
      );

      emit();
      return report;
    },

    async wipe() {
      await db.clearAll(conn);
      state.sets = [];
      state.sessions = [];
      state.measurements = [];
      state.eventOutbox = [];
      state.activeSessionId = null;
      emit();
    },
  };
}
