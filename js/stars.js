/*
 * Finanšu pārvaldnieks (BudzetsIMT)
 * Copyright (c) 2026 Mārtiņš Barons. Visas tiesības paturētas.
 * Skatīt LICENSE failu repozitorija saknē.
 */
// Zvaigžņu fons tēmai "Cool dark": ritināšanas parallax, mirgošana un telefona
// sasvēršana (datorā — pele). "Zvaigžņu efekti" izslēgti vai sistēmā samazinātas
// animācijas → zvaigznes stāv nekustīgas un neviens klausītājs nav piesiets.
const TILE_W = 390, TILE_H = 520, TILT_PX = 55;

// [ātrums, zvaigžņu skaits, rādiuss px, necaurspīdīgums, mirgošanas ilgums s, aizture s]
const LAYERS = [
  [0.08, 60, 1,   0.35],
  [0.22, 26, 1.4, 0.55],
  [0.45, 10, 2,   0.9],
  [0.12, 7,  1.6, 0.95, 2.2, 0],
  [0.12, 7,  1.4, 0.95, 3.1, 1],
  [0.30, 5,  2,   0.95, 2.7, 0.5],
  [0.30, 5,  1.8, 0.95, 3.8, 2],
];

let sky = null, moving = false, queued = false, tx = 0, ty = 0;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

function build(){
  // Fiksēta sēkla — zvaigznes ir tajās pašās vietās katrā atvēršanas reizē.
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const el = document.createElement('div');
  el.id = 'sky';
  el.setAttribute('aria-hidden', 'true');
  LAYERS.forEach(([speed, count, r, alpha, dur, delay]) => {
    const dots = [];
    for(let i = 0; i < count; i++){
      const x = Math.round(2 + rnd() * (TILE_W - 4)), y = Math.round(2 + rnd() * (TILE_H - 4));
      dots.push(`radial-gradient(${r}px ${r}px at ${x}px ${y}px, rgba(244,236,208,${alpha}), transparent 100%)`);
    }
    const layer = document.createElement('i');
    layer.dataset.speed = speed;
    layer.style.backgroundImage = dots.join(',');
    if(dur){
      layer.className = 'tw';
      layer.style.setProperty('--d', dur + 's');
      layer.style.setProperty('--dl', '-' + delay + 's');
    }
    el.appendChild(layer);
  });
  return el;
}

function draw(){
  queued = false;
  if(!sky) return;
  for(const l of sky.children){
    const s = Number(l.dataset.speed);
    l.style.transform = moving
      ? `translate3d(${tx * s}px, ${-(window.scrollY * s) % TILE_H + ty * s}px, 0)`
      : '';
  }
}
function schedule(){
  if(!queued){ queued = true; requestAnimationFrame(draw); }
}

const clamp = v => Math.max(-1, Math.min(1, v));
function setTilt(x, y){ tx = clamp(x) * TILT_PX; ty = clamp(y) * TILT_PX; schedule(); }
function onTilt(e){
  if(e.gamma === null || e.beta === null) return;
  // 45° ir ierasts leņķis, kādā tur telefonu — tas ir "miera" stāvoklis.
  setTilt(-e.gamma / 30, -(e.beta - 45) / 30);
}
function onMouse(e){
  if(e.pointerType !== 'mouse') return;
  setTilt((0.5 - e.clientX / window.innerWidth) * 2, (0.5 - e.clientY / window.innerHeight) * 2);
}

function setMoving(on){
  if(on === moving) return;
  moving = on;
  const fn = on ? 'addEventListener' : 'removeEventListener';
  window[fn]('scroll', schedule, { passive: true });
  window[fn]('deviceorientation', onTilt);
  window[fn]('pointermove', onMouse, { passive: true });
  if(!on){ tx = 0; ty = 0; }
}

let wanted = { active: false, effects: true };
function update(){
  const { active, effects } = wanted;
  if(active && !sky){ sky = build(); document.body.prepend(sky); }
  const animate = active && effects && !reducedMotion.matches;
  // Fonā esošai lietotnei sensorus neklausāmies.
  setMoving(animate && !document.hidden);
  if(!active){ sky?.remove(); sky = null; return; }
  sky.classList.toggle('still', !animate);
  draw();
}

export function setStars(options){ wanted = options; update(); }

document.addEventListener('visibilitychange', update);
reducedMotion.addEventListener?.('change', update);
