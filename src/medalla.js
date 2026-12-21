// Medallas de la liga: el dibujo de cada rango, el bloque animado del resultado y las
// partículas. El dibujo es el del centro del PC (scripts/sistema-fisico/centro/liga.js)
// con los colores del celular. crest() y medal() son HTML puro y corren también en Node;
// solo playMedal() toca el navegador. El movimiento vive en app.css (sección «medallas»).

// Colores de metal por liga (Bronce … Maestro) y el segundo color de los destellos.
export const TIER = ['#c98a5e', '#b9c4d6', '#f0c05a', '#5fd4e6', '#4fd69c', '#8fa4ff', '#dd9bff'];
export const color = (rank) => TIER[rank?.tier] || '#8d8782';
const ACCENT = ['#c98a5e', '#b9c4d6', '#f0c05a', '#d8fbff', '#c9ffe9', '#e6e9ff', '#ffe2a1'];
const accent = (rank) => ACCENT[rank?.tier] || '#8d8782';
// Tono oscuro del degradado del escudo, por liga.
const DEEP = ['#88462d', '#5a7698', '#b36b16', '#2279aa', '#0e855e', '#5044ba', '#a249d7'];
const SHIELD = 'M100 19 151 58 143 105 100 145 57 105 49 58Z';

let sequence = 0;

/** Dibujo de la medalla de un rango (o sin rango). `size` es el ancho en px; el alto es el 80 %. */
export function crest(rank, size = 72) {
  const t = rank?.tier ?? -1;
  const metal = color(rank);
  const id = `mdl-${++sequence}`; // los ids no se repiten entre instancias
  const rim = `url(#${id}g)`;
  // Un lado y su reflejo; cada lado lleva su propio grupo animable para que abran simétricos.
  const paired = (paths) => `<g class="m-wing">${paths}</g><g transform="translate(200 0) scale(-1 1)"><g class="m-wing">${paths}</g></g>`;
  const wings = t < 3 ? '' : paired(`
    <path d="M71 63 5 39 27 76 52 86 23 80 46 108 64 114 49 115 86 137Z" fill="#203b56"/>
    <path d="M70 61 4 38 27 64 67 81 20 69 42 93 74 103 37 98 56 114 83 125Z" fill="${rim}"/>
    <path d="M4 38 68 60 70 71Z" fill="white" opacity=".7"/>
    ${t >= 4 ? `<path fill="${rim}" d="M74 72 31 20 34 42 60 63 51 60 64 83Z"/><path fill="currentColor" d="M48 42 43 23 63 40 65 54Z"/>` : ''}
    ${t >= 5 ? `<path fill="${rim}" d="M73 53 62 6 79 28 85 48Z M15 82 26 100 15 95 10 83Z"/>
      <path d="M29 111 67 128 86 147 56 135Z" fill="currentColor"/>` : ''}
    ${t >= 6 ? '<path fill="#ffdf9e" d="M7 27 10 12 27 34 29 41Z M43 17 41 5 53 16 53 25Z M32 120 67 145 53 143Z"/>' : ''}`);
  const crown = t >= 4 ? `<g class="m-crown"><path d="M79 24 88 8 100 19 112 8 121 24 100 38Z" fill="${rim}"/>
    <path d="M100 2 110 17 100 29 90 17Z" fill="${t === 6 ? '#ffe2a1' : 'currentColor'}" stroke="#e0ffff"/></g>` : '';
  const ornament = t < 1 ? '' : paired(`<path fill="${rim}" d="M70 77 32 58 41 75 68 91Z"/>
    ${t >= 2 ? `<path fill="${rim}" d="M75 102 43 86 54 104 87 121Z"/><path fill="currentColor" d="M59 46 42 37 50 55 62 59Z"/>` : ''}`);
  const core = t < 0 ? '<path fill="none" stroke="currentColor" stroke-width="3" d="M84 80H116"/>'
    : `<path d="M100 41 133 69 121 100 100 121 79 100 67 69Z" fill="currentColor" opacity=".89"/>
     <path d="M100 41 91 78 67 69ZM100 121 109 78 133 69Z" fill="white" opacity=".64"/>
     <path d="M67 69 91 78 100 121 79 100ZM100 41 109 78 133 69Z" fill="#0d1118" opacity=".46"/>
     <path d="M91 78 100 41 109 78 100 121Z" fill="${rim}"/>
     ${t >= 2 ? '<path fill="white" d="M100 56 107 73 123 78 107 82 100 103 93 82 77 78 93 73Z"/>' : ''}
     ${t >= 5 ? `<path fill="${t === 6 ? '#ffce6f' : '#7075ee'}" d="M100 67 105 78 100 90 95 78Z"/>` : ''}`;
  const height = Math.round(size * 80) / 100;
  return `<svg class="crest level-${t}" aria-hidden="true" width="${size}" height="${height}" viewBox="0 0 200 160" style="color:${metal}">
    <defs><linearGradient id="${id}g" x2=".2" y2="1">
    <stop stop-color="#fff"/><stop offset=".26" stop-color="${metal}"/><stop offset=".54" stop-color="${metal}"/>
    <stop offset=".78" stop-color="${DEEP[t] || '#4a4642'}"/>
    <stop offset="1" stop-color="${t === 6 ? '#ffe4aa' : metal}"/></linearGradient>
    <clipPath id="${id}c"><path d="${SHIELD}"/></clipPath></defs>
    ${t >= 3 ? '<circle class="m-ring" cx="100" cy="80" r="68" stroke="currentColor" opacity=".4" fill="none" stroke-dasharray="2 5"/>' : ''}
    ${t >= 5 ? '<circle class="m-ring" cx="100" cy="80" r="74" stroke="currentColor" opacity=".56" fill="none" stroke-dasharray="32 7"/>' : ''}
    ${t >= 3 ? wings : ornament}
    <path fill="${rim}" d="${SHIELD}"/>
    <path fill="#12161d" d="M100 30 144 62 136 101 100 135 64 101 56 62Z"/>
    <path fill="currentColor" opacity=".21" d="M100 31 142 63 136 101 100 135Z"/>
    <g class="m-core">${core}</g>${crown}
    ${t === 6 ? paired('<path d="M100 151 54 111 47 83 67 110 100 139Z" fill="#ffdc96"/>') : ''}
    <g clip-path="url(#${id}c)"><path class="m-shine" d="M-44 0H-10L-34 160H-68Z" fill="#fff" opacity=".4"/></g>
    </svg>`;
}

// Siete pedazos que juntos cubren todo el dibujo: polígono en % y centro del pedazo.
const SHARDS = [
  [[0, 0], [35, 0], [50, 45], [0, 40]],
  [[35, 0], [70, 0], [50, 45]],
  [[70, 0], [100, 0], [100, 45], [50, 45]],
  [[0, 40], [50, 45], [30, 100], [0, 100]],
  [[50, 45], [100, 45], [100, 80], [70, 70]],
  [[50, 45], [70, 70], [100, 80], [100, 100], [65, 100]],
  [[50, 45], [65, 100], [30, 100]],
];
const SPIN = [-28, 12, 34, -40, 26, -14, 18];

function shard(poly, i, rank) {
  const cx = poly.reduce((a, p) => a + p[0], 0) / poly.length;
  const cy = poly.reduce((a, p) => a + p[1], 0) / poly.length;
  const clip = poly.map(([x, y]) => `${x}% ${y}%`).join(',');
  const dx = Math.round((cx - 50) * 2.6 + (i % 2 ? 6 : -6));
  const dy = Math.round((cy - 45) * 1.3 + 8);
  return `<span class="medal-frag" style="clip-path:polygon(${clip});transform-origin:${cx.toFixed(1)}% ${cy.toFixed(1)}%;--dx:${dx}px;--dy:${dy}px;--rot:${SPIN[i]}deg">${crest(rank, 170)}</span>`;
}

const CRACKS = `<svg class="medal-cracks" viewBox="0 0 200 160" aria-hidden="true">
  <g fill="none" stroke-linejoin="round" stroke-linecap="round">
    <path stroke="#000" stroke-opacity=".55" stroke-width="4" d="M100 72 92 52 80 36 72 24M100 72 112 50 124 34 132 24M100 72 76 74 52 68 44 66M100 72 130 80 150 74 156 73M100 72 84 100 74 122 70 132M100 72 106 108 116 126 122 136M130 80 138 100 146 104"/>
    <path stroke="#fff" stroke-opacity=".9" stroke-width="1.6" d="M100 72 92 52 80 36 72 24M100 72 112 50 124 34 132 24M100 72 76 74 52 68 44 66M100 72 130 80 150 74 156 73M100 72 84 100 74 122 70 132M100 72 106 108 116 126 122 136M130 80 138 100 146 104"/>
  </g></svg>`;

/** Qué efecto toca: 'liga', 'division', 'up', 'down', 'flat' o 'static' (detalle). */
export function medalMode(before, after, kind) {
  if (!after || kind === 'static') return 'static';
  if (kind === 'down') return 'down';
  if (kind === 'flat') return 'flat';
  if (before && after.tier > before.tier) return 'liga';
  if (!before || Math.floor(after.pts / 100) > Math.floor(before.pts / 100)) return 'division';
  return 'up';
}

/** Segundos que esperan el rango, la línea y la barra a que la medalla nueva esté. */
export const MEDAL_WAIT = { liga: 1.5, division: 0.45, up: 0.3, down: 0, flat: 0, static: 0 };

/** Bloque de la medalla del resultado. `kind`: 'up', 'down', 'flat' o 'static'. */
export function medal(before, after, kind = 'static') {
  const fx = medalMode(before, after, kind);
  const t = after?.tier ?? -1;
  const old = fx === 'liga' ? `
    <div class="medal-box medal-old">${crest(before, 170)}${CRACKS}</div>
    <div class="medal-box medal-frags" aria-hidden="true">${SHARDS.map((p, i) => shard(p, i, before)).join('')}</div>` : '';
  return `<div class="medal" data-fx="${fx}" data-tier="${t}" data-c="${color(after)}" data-c2="${accent(after)}"
    style="--c:${color(after)};--c2:${accent(after)};--aura:${(0.18 + 0.05 * Math.max(t, 0)).toFixed(2)}">
    <span class="medal-aura"></span><span class="medal-wave"></span><span class="medal-wave w2"></span>${old}
    <div class="medal-box medal-art">${crest(after, 170)}</div><span class="medal-flash"></span>
  </div>`;
}

const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

// Tamaño y retraso de la ráfaga según el efecto. Crece con la liga.
const BURST = {
  up: { base: 14, per: 1, delay: 0.1, power: 1 },
  division: { base: 30, per: 3, delay: 0.15, power: 1.15 },
  liga: { base: 56, per: 5, delay: 1.1, power: 1.3 },
};

// Aire del canvas por encima y por debajo de la medalla; el mismo que .medal-sparks en app.css.
const AIR = 70;

/**
 * Lanza la ráfaga de partículas del resultado (solo navegador). Dibuja en un canvas propio,
 * limitado a la zona de la medalla, y lo elimina al terminar. Devuelve la función que lo
 * detiene y limpia al instante.
 */
export function playMedal(root) {
  const el = root?.querySelector?.('.medal');
  const cfg = el && BURST[el.dataset.fx];
  if (!cfg || reduced()) return () => {};
  const tier = Number(el.dataset.tier) || 0;
  const palette = tier >= 3 ? [el.dataset.c, el.dataset.c2, '#ffffff'] : [el.dataset.c, el.dataset.c, '#ffffff'];
  let canvas = null;
  let raf = 0;
  let timer = 0;
  let guard = 0;
  let done = false;

  const stop = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    clearTimeout(guard);
    cancelAnimationFrame(raf);
    canvas?.remove();
  };

  const start = () => {
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height) { stop(); return; }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas = document.createElement('canvas');
    canvas.className = 'medal-sparks';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.width = Math.round(box.width * dpr);
    const height = box.height + AIR * 2;
    canvas.height = Math.round(height * dpr);
    el.appendChild(canvas);
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    const n = cfg.base + cfg.per * tier;
    const parts = Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.6;
      const v = (70 + Math.random() * 130) * cfg.power;
      return {
        x: box.width / 2 + Math.cos(a) * 20, y: height / 2 + Math.sin(a) * 14,
        vx: Math.cos(a) * v, vy: Math.sin(a) * v - 50,
        life: 0.9 + Math.random() * 0.9, age: 0,
        r: 1.4 + Math.random() * (1.6 + tier * 0.2),
        c: palette[i % palette.length], spark: i % 3 === 0,
      };
    });
    let last = 0;
    const frame = (now) => {
      const dt = last ? Math.min((now - last) / 1000, 0.05) : 0.016;
      last = now;
      ctx.clearRect(0, 0, box.width, height);
      let alive = 0;
      for (const p of parts) {
        p.age += dt;
        if (p.age >= p.life) continue;
        alive += 1;
        p.vy += 300 * dt;
        p.vx *= 1 - 1.1 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        const k = p.age / p.life;
        ctx.globalAlpha = k < 0.3 ? 1 : 1 - (k - 0.3) / 0.7;
        ctx.fillStyle = p.c;
        ctx.beginPath();
        if (p.spark) {
          const s = p.r * 2.2;
          ctx.moveTo(p.x, p.y - s); ctx.lineTo(p.x + s * 0.45, p.y); ctx.lineTo(p.x, p.y + s); ctx.lineTo(p.x - s * 0.45, p.y);
          ctx.closePath();
        } else {
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        }
        ctx.fill();
      }
      if (alive) raf = requestAnimationFrame(frame); else stop();
    };
    raf = requestAnimationFrame(frame);
  };

  timer = setTimeout(start, cfg.delay * 1000);
  guard = setTimeout(stop, cfg.delay * 1000 + 3500); // red de seguridad si la pestaña se duerme
  return stop;
}
