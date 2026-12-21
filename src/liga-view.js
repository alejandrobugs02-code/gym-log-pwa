// Pantallas de la liga: tarjeta de inicio, lo que está en juego, resultado de la sesión
// y detalle por músculo. Solo HTML; el cálculo vive en liga.js.

import { rankOf } from './liga.js';
import { esc, fmtDateShort, fmtNum, fmtSteps } from './format.js';
import { color, crest, medal, medalMode, MEDAL_WAIT } from './medalla.js';

const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');
const tone = (n) => (n > 0 ? 'up' : n < 0 ? 'down' : 'flat');
const arrow = (n) => ({ up: '▲', down: '▼', flat: '–' })[tone(n)];

/** Últimas sesiones con puntos, de la más antigua a la más reciente. */
const lastGames = (league, n = 5) => league.games.filter((g) => g.delta !== null).slice(-n);

export function pointsChip(game) {
  if (!game || game.delta === null) return '';
  return `<span class="lp ${tone(game.delta)}">${signed(game.delta)}</span>`;
}

const REASON = {
  clasificando: (l) => ['En clasificación', `${l.ready} de 6 zonas listas. Repite los ejercicios de referencia para recibir tu rango.`],
  inactivo: (l) => ['Por recalificar', `${l.gap} días sin registrar. Cierra una sesión y vuelve tu rango.`],
  pesaje: () => ['Falta tu peso', 'El rango compara tu fuerza con tu peso. Pésate y anótalo en Cuerpo.'],
};

export function leagueCard(league) {
  if (!league.games.length) return '';
  const rank = league.current;
  const recent = lastGames(league);
  const sum = recent.reduce((a, g) => a + g.delta, 0);
  // Estancado también es rojo: solo subir pinta verde.
  const trend = !recent.length ? 'flat' : sum > 0 ? 'up' : 'down';
  const [title, why] = rank ? [rank.label, ''] : REASON[league.blocked](league);
  const notes = [
    league.penalty && rank ? `<b class="down">−${league.penalty}</b> por ${league.gap} días sin registrar. Los recuperas al volver.` : '',
    rank && league.weightAge > 21 ? `Tu peso es de hace ${league.weightAge} días. Pésate para afinar el rango.` : '',
  ].filter(Boolean);
  return `
    <button class="card lg-card" data-action="open-league" type="button" aria-label="Ver mi liga">
      <span class="lg-top">
        ${crest(rank || league.demonstrated, 72)}
        <span class="lg-title">
          <span class="lg-rank" style="color:${color(rank)}">${title}</span>
          <span class="small muted">${rank ? (rank.missing ? `${rank.missing} para subir de división` : 'Rango máximo') : why}</span>
        </span>
        ${rank ? `<span class="lg-now nums">${rank.missing ? `${rank.progress}<small>/100</small>` : fmtSteps(rank.pts)}</span>` : ''}
      </span>
      ${rank ? `<span class="lg-bar"><i class="${trend}" style="width:${rank.progress}%"></i></span>` : ''}
      ${recent.length ? `<span class="lg-form"><span class="small muted">Últimas ${recent.length}</span>
        ${recent.map((g) => `<span class="lp ${tone(g.delta)}">${signed(g.delta)}</span>`).join('')}</span>` : ''}
      ${notes.map((n) => `<span class="lg-note small">${n}</span>`).join('')}
    </button>`;
}

const load = (r) => (r.weight || r.shown ? `${fmtNum(r.weight ?? r.shown)} ${r.unit} × ${r.reps}` : `${r.reps} reps`);

export function stakesCard(s) {
  if (!s) return '';
  const { challenge: c } = s;
  return `
    <div class="card lg-stakes">
      <div class="row"><span class="small muted">En juego hoy</span>
        <span class="right nums"><b class="up">${signed(s.up)}</b> <span class="muted">/</span> <b class="down">${signed(s.down)}</b></span></div>
      <div class="lg-challenge"><span class="tag">Reto</span><b>${esc(c.name)}</b><b class="lg-goal nums">${load(c)}${c.rir ? ` · RIR ${c.rir}` : ''}</b>
        <span class="small muted">El ${fmtDateShort(c.before.date)} hiciste ${load(c.before)}${c.ranked ? ' · cuenta para tu rango' : ''}</span></div>
    </div>`;
}

const LIFT_NOTE = {
  nuevo: 'Primera vez: puntúa desde la próxima',
  igual: 'Igual que la vez anterior',
  'peso-nuevo': 'Peso que nunca habías hecho',
  'mas-peso': 'Subiste de peso: no resta',
  esquema: 'Cambió el reparto de series: puntúa desde la próxima vez',
  'otra-medida': 'Otra máquina u otra forma de anotar el peso: no cuenta',
  'sin-dato': 'Sin peso anotado: no cuenta',
};

function liftRow(l) {
  const compare = l.before ? `${load(l.before)} → ${load(l.now)}` : load(l.now);
  // La serie mostrada es la mejor; los puntos usan hasta tres.
  const note = (l.kind === 'nuevo' && l.machine ? 'Otra máquina: puntúa desde la próxima vez en ella' : LIFT_NOTE[l.kind]) || '';
  return `<div class="lg-lift">
    <span class="lp ${tone(l.points || 0)}">${l.points === undefined ? '·' : signed(l.points)}</span>
    <span><b>${esc(l.name)}</b><span class="small muted nums">${compare}${note ? `<br>${note}` : ''}</span></span>
  </div>`;
}

function verdict(game) {
  if (game.placed) return ['Clasificado', 'up', `Empiezas en ${game.after.label}`];
  if (game.delta === null) return ['En clasificación', 'flat', 'Todavía faltan zonas para darte un rango'];
  const [was, is] = [game.before, game.after];
  const step = (r) => Math.floor(r.pts / 100);
  if (step(is) > step(was)) return ['Victoria', 'up', `¡Ascendiste a ${is.label}!`];
  if (step(is) < step(was)) return ['Derrota', 'down', `Bajaste a ${is.label}`];
  if (game.delta > 0) return ['Victoria', 'up', is.missing ? `A ${is.missing} de la siguiente división` : 'Rango máximo'];
  if (game.delta < 0) return ['Derrota', 'down', 'Recupéralo la próxima vez que toque este día'];
  return ['Empate', 'flat', 'Lo mismo que la vez anterior'];
}

export function resultView(game, league) {
  const [title, kind, line] = verdict(game);
  const { before, after } = game;
  const fx = medalMode(before, after, kind);
  // Al cambiar de división la barra arranca desde el borde por el que entró.
  const moved = before && after && Math.floor(before.pts / 100) !== Math.floor(after.pts / 100);
  const from = !before ? 0 : moved ? (after.pts > before.pts ? 0 : 100) : before.progress;
  const lifts = [...game.lifts].sort((a, b) => Math.abs(b.points || 0) - Math.abs(a.points || 0));
  const count = (k) => game.lifts.filter((l) => tone(l.points || 0) === k).length;
  const ahead = after && game.level !== null ? after.pts - game.level : 0;
  const pull = Math.abs(ahead) < 40 ? '' : ahead > 0
    ? 'Vas por encima de tu nivel real: subir cuesta más hasta que lo confirmes.'
    : 'Vas por debajo de tu nivel real: ganas más por sesión hasta alcanzarlo.';
  return `
    <div class="lg-result ${kind}" data-fx="${fx}" style="--wait:${MEDAL_WAIT[fx]}s">
      <div class="lg-verdict">${title}</div>
      ${game.delta === null ? '' : `<div class="lg-delta nums">${signed(game.delta)}</div>`}
      ${after ? medal(before, after, kind) : ''}
      ${after ? `<div class="lg-rank big" style="color:${color(after)}">${after.label}</div>` : ''}
      <div class="lg-line">${line}</div>
      ${after ? `<div class="lg-bar big"><i class="${kind}" style="width:${from}%" data-to="${after.progress}"></i></div>
        <div class="small muted nums">${after.missing ? `${after.progress} / 100` : `${fmtSteps(after.pts)} puntos`}</div>` : ''}
      ${after && game.restored ? `<div class="lg-line small up">+${game.restored} devueltos: ya no estás inactivo</div>` : ''}
    </div>
    ${game.delta === null ? '' : `<div class="lg-count nums"><span class="up">▲ ${count('up')} mejor</span><span class="muted">– ${count('flat')} igual</span><span class="down">▼ ${count('down')} peor</span></div>`}
    <div class="card">${lifts.map(liftRow).join('')}</div>
    ${after ? `<p class="small muted">Nivel real según tu fuerza confirmada: <b>${rankOf(game.level).label}</b>. ${pull}</p>` : ''}
    ${league.weightAge > 21 ? `<p class="small muted">Tu último peso es de hace ${league.weightAge} días. Anótalo en Cuerpo.</p>` : ''}`;
}

function trail(games) {
  const pts = games.filter((g) => g.after).map((g) => g.after.pts);
  if (pts.length < 2) return '';
  const lo = Math.min(...pts);
  const span = Math.max(...pts) - lo || 1;
  const path = pts.map((v, i) => `${((i / (pts.length - 1)) * 316 + 2).toFixed(1)},${(62 - ((v - lo) / span) * 56).toFixed(1)}`).join(' ');
  return `<svg class="lg-trail" viewBox="0 0 320 68" role="img" aria-label="Puntos por sesión, de ${Math.min(...pts)} a ${Math.max(...pts)}">
    <polyline points="${path}" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`;
}

export function leagueDetail(league) {
  const rank = league.current || league.demonstrated;
  const { best } = league;
  return `
    <div class="lg-result">
      ${rank ? medal(null, rank, 'static') : ''}
      <div class="lg-rank big" style="color:${color(rank)}">${league.current ? rank.label : REASON[league.blocked](league)[0]}</div>
      ${rank ? `<div class="small muted nums">${fmtSteps(rank.pts)} puntos${league.current ? '' : ` · último rango: ${rank.label}`}</div>` : ''}
    </div>
    <h2>Por músculo</h2>
    <div class="card">${league.areas.map((a) => ({ ...a, move: Math.abs(a.change || 0) < 10 ? 0 : a.change })).map((a) => `
      <div class="lg-area">
        <span>${a.name}</span>
        <span class="lg-bar"><i style="width:${Math.max(3, a.score || 0)}%;background:${color(a.rank)}"></i></span>
        <b style="color:${color(a.rank)}">${a.rank?.label || 'Sin datos'}</b>
        <span class="lp ${tone(a.move)}" title="Cambio en cuatro semanas">${arrow(a.move)}</span>
      </div>`).join('')}
      <p class="small muted">La flecha compara con cuatro semanas antes de tu última sesión.</p>
    </div>
    ${best ? `<h2>Tu recorrido</h2>
    <div class="card">${trail(league.games)}
      <p class="small muted">Mejor momento: <b>${best.after.label}</b>, ${fmtSteps(best.after.pts)} puntos, el ${fmtDateShort(best.date)}.</p></div>` : ''}
    <h2>Cómo se juega</h2>
    <div class="card small lg-rules">
      <p>Cada ejercicio se compara con la última vez que lo hiciste ese mismo día de rutina. Una repetición más en todo da unos 15 a 20 puntos; una menos quita algo parecido.</p>
      <p>Subir de peso no resta aunque caigan un poco las repeticiones. Hasta dos repeticiones en reserva cuentan como hechas.</p>
      <p>Si el peso salta mucho, la app pregunta si es la misma máquina. Con «Otra» empieza un historial aparte y esa sesión no quita puntos por ella.</p>
      <p>Tu nivel real sale de tus ejercicios de referencia y tu peso. Si tus puntos se alejan de él, los siguientes tiran de vuelta.</p>
      <p>Desde el día 15 sin registrar pierdes 5 por día y desde el 22, 10. Con más de 30 días el rango queda por recalificar.</p>
    </div>`;
}
