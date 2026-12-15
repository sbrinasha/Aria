// Aria: paint in the air with your hands, and hear your strokes as music.
// Hand tracking: MediaPipe Hand Landmarker (runs fully in the browser).
// Sound: Web Audio API, no samples needed.

const $ = (s) => document.querySelector(s);

/* ---------- configuration ---------- */
const MP_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

const INKS = [
  { id: 'blue', name: 'Blue', instr: 'Glass bells', color: '#7d9fd6' },
  { id: 'gold', name: 'Gold', instr: 'Flute', color: '#e0b24a' },
  { id: 'rose', name: 'Rose', instr: 'Strings', color: '#d98a7a' },
  { id: 'sage', name: 'Sage', instr: 'Marimba', color: '#9cb58a' },
];
const SCALE = [0, 2, 4, 7, 9];          // major pentatonic: every note sounds good together
const BASE_MIDI = 60;                    // C4 is the lowest note
const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const W = 1280, H = 720;                 // drawing resolution
const CONN = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],[9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];

/* ---------- state ---------- */
const view = $('#view'), g = view.getContext('2d');
const paint = document.createElement('canvas'); paint.width = W; paint.height = H;
const pg = paint.getContext('2d');
const video = $('#video');

const settings = { mode: 'standing', seated: false, large: false, cues: true };
let ink = 1;
let landmarker = null, camOn = false, running = false, lastVideoTime = -1;
let crop = { sx: 0, sy: 0, sw: 1, sh: 1, vw: 1, vh: 1 };
let strokes = [];                        // { ink, pts: [{x,y,w}], events: [{t,midi,vel,pan,ink}] }
const hands = new Map();                 // 'Left' | 'Right' | 'mouse' -> hand state
let hud = [];                            // hands to draw this frame
let pulses = [];                         // expanding rings where notes played
const recent = [];                       // last notes for the strip
let detections = 0, fps = 0, fpsT = performance.now();
let hintTimer = 0;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const noteName = (m) => NAMES[m % 12] + (Math.floor(m / 12) - 1);
const freq = (m) => 440 * 2 ** ((m - 69) / 12);

/* ---------- pitch mapping ---------- */
function range() { return settings.seated ? { lo: 0.3, hi: 0.88 } : { lo: 0.14, hi: 0.92 }; }
function nDeg() { return settings.large ? 6 : 11; }            // 1 or 2 octaves (+ top note)
function yToDegree(y) {
  const { lo, hi } = range();
  const t = 1 - clamp((y / H - lo) / (hi - lo), 0, 1);
  return Math.round(t * (nDeg() - 1));
}
function degToMidi(d) { return BASE_MIDI + SCALE[d % 5] + 12 * Math.floor(d / 5); }
function degY(d) { const { lo, hi } = range(); return (hi - (d / (nDeg() - 1)) * (hi - lo)) * H; }

/* ---------- audio ---------- */
let ac = null, master, verb, recDest;
function initAudio() {
  if (ac) { ac.resume(); return; }
  ac = new (window.AudioContext || window.webkitAudioContext)();
  master = ac.createGain(); master.gain.value = 0.85;
  const comp = ac.createDynamicsCompressor();
  master.connect(comp); comp.connect(ac.destination);
  recDest = ac.createMediaStreamDestination(); comp.connect(recDest);
  verb = ac.createConvolver();
  const len = ac.sampleRate * 2.5, buf = ac.createBuffer(2, len, ac.sampleRate);
  for (let c = 0; c < 2; c++) { const d = buf.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3; }
  verb.buffer = buf;
  const vg = ac.createGain(); vg.gain.value = 0.35; verb.connect(vg); vg.connect(master);
}
function env(node, t, a, peak, d) {
  node.gain.setValueAtTime(0.0001, t);
  node.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t + a);
  node.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
}
function osc(type, f, t, stop) { const o = ac.createOscillator(); o.type = type; o.frequency.value = f; o.start(t); o.stop(stop); return o; }
function route(node, pan, rv) {
  let out = node;
  if (ac.createStereoPanner) { const p = ac.createStereoPanner(); p.pan.value = pan; node.connect(p); out = p; }
  out.connect(master);
  const s = ac.createGain(); s.gain.value = rv; out.connect(s); s.connect(verb);
}
// n = { midi, vel (0–1), pan (-1–1), ink }
function playNote(n, t = ac.currentTime + 0.005, hold = 0) {
  const f = freq(n.midi), v = n.vel, out = ac.createGain();
  let rv = 0.3;
  switch (INKS[n.ink].id) {
    case 'blue': { // glass bells: a sine plus an inharmonic partial, long ring
      const d = 1.8 + hold, a = ac.createGain(), b = ac.createGain();
      osc('sine', f, t, t + d + 0.1).connect(a); osc('sine', f * 2.76, t, t + d + 0.1).connect(b);
      env(a, t, 0.004, 0.22 * v, d); env(b, t, 0.002, 0.07 * v, d * 0.4);
      a.connect(out); b.connect(out); rv = 0.6; break;
    }
    case 'gold': { // flute: soft triangle with breathy vibrato
      const d = 0.7 + hold, o = osc('triangle', f, t, t + d + 0.2);
      const lfo = osc('sine', 5.5, t, t + d + 0.2), lg = ac.createGain(); lg.gain.value = f * 0.007;
      lfo.connect(lg); lg.connect(o.frequency);
      const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2800;
      const a = ac.createGain(); o.connect(lp); lp.connect(a); env(a, t, 0.05, 0.28 * v, d);
      a.connect(out); rv = 0.3; break;
    }
    case 'rose': { // strings: two detuned saws through a filter, slow bow
      const d = 1.2 + hold, lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1200 + v * 1600;
      const a = ac.createGain();
      [-7, 7].forEach((c) => { const o = osc('sawtooth', f, t, t + d + 0.3); o.detune.value = c; o.connect(lp); });
      lp.connect(a); env(a, t, 0.12, 0.12 * v, d); a.connect(out); rv = 0.35; break;
    }
    default: { // marimba: short sine with a bright knock
      const d = 0.5 + hold * 0.3, a = ac.createGain(), b = ac.createGain();
      osc('sine', f, t, t + d + 0.1).connect(a); osc('sine', f * 4, t, t + 0.2).connect(b);
      env(a, t, 0.002, 0.3 * v, d); env(b, t, 0.001, 0.08 * v, 0.1);
      a.connect(out); b.connect(out); rv = 0.15;
    }
  }
  route(out, n.pan, rv);
}
function blip(f, gain, dur) {
  if (!ac) return;
  const t = ac.currentTime, a = ac.createGain();
  osc('sine', f, t, t + dur + 0.05).connect(a); env(a, t, 0.01, gain, dur); route(a, 0, 0.2);
}

/* ---------- gestures ---------- */
function classify(p) {
  const palm = dist(p[0], p[9]) || 1;
  const ext = (tip, pip) => dist(p[tip], p[0]) > dist(p[pip], p[0]) * 1.12;
  const idx = ext(8, 6), mid = ext(12, 10), ring = ext(16, 14), pinky = ext(20, 18);
  if (dist(p[4], p[8]) < palm * 0.28) return 'pinch';
  if (idx && !ring && !pinky) return 'point';          // index (optionally with middle) up
  if (idx && mid && ring && pinky) return 'palm';
  if (!idx && !mid && !ring && !pinky) return 'fist';
  return 'other';
}
function newHand() {
  return { gesture: 'none', cand: 'none', candN: 0, tip: null, stroke: null, lastMidi: null, lastDeg: null,
    lastNoteT: 0, lastPt: null, lastPtT: 0, speed: 0, vel: 0.4, wrist: [], lastSwipe: 0, lastPinch: 0, ghostT: 0 };
}
function toPx(p) {   // normalized video coords -> mirrored canvas pixels
  return { x: W - ((p.x * crop.vw - crop.sx) / crop.sw) * W, y: ((p.y * crop.vh - crop.sy) / crop.sh) * H };
}
function handleHands(res, now) {
  const seen = new Set(), lms = res.landmarks || [];
  const max = settings.mode === 'one' ? 1 : 2;
  hud = [];
  for (let i = 0; i < Math.min(lms.length, max); i++) {
    const label = res.handednesses?.[i]?.[0]?.categoryName || 'h' + i;
    const key = label === 'Left' ? 'Right' : label === 'Right' ? 'Left' : label; // the view is mirrored
    if (seen.has(key)) continue;
    seen.add(key);
    updateHand(key, lms[i].map(toPx), now);
  }
  for (const [key, st] of hands) {
    if (key !== 'mouse' && !seen.has(key)) { endStroke(st); hands.delete(key); if (settings.cues) blip(392, 0.05, 0.12); }
  }
  updateStatus();
}
function updateHand(key, pts, now) {
  let st = hands.get(key);
  if (!st) { st = newHand(); hands.set(key, st); if (settings.cues) blip(1046, 0.04, 0.08); }
  const gest = classify(pts);
  if (gest === st.cand) st.candN++; else { st.cand = gest; st.candN = 1; }
  if (st.candN >= 3 && st.gesture !== gest) { onGesture(st, st.gesture, gest, now); st.gesture = gest; }

  const tip = pts[8];
  st.tip = st.tip ? { x: st.tip.x * 0.45 + tip.x * 0.55, y: st.tip.y * 0.45 + tip.y * 0.55 } : tip;

  // swipe an open palm to the left to undo
  st.wrist.push({ x: pts[0].x, t: now });
  while (st.wrist.length && now - st.wrist[0].t > 350) st.wrist.shift();
  if (st.gesture === 'palm' && now - st.lastSwipe > 1000 && st.wrist.length > 2 && st.wrist[0].x - pts[0].x > W * 0.25) {
    undo(); st.lastSwipe = now; st.wrist = []; flash('STROKE UNDONE');
  }

  if (st.gesture === 'point') paintMove(st, st.tip, now);
  if (st.gesture === 'palm' && settings.cues && now - st.ghostT > 750) { ghost(st.tip); st.ghostT = now; }
  hud.push({ pts, st });
}
function onGesture(st, from, to, now) {
  if (from === 'point') endStroke(st);
  if (to === 'point') beginStroke(st);
  if (to === 'pinch' && now - st.lastPinch > 700) { st.lastPinch = now; setInk((ink + 1) % INKS.length); }
  if (to === 'fist') holdChord(st);
  if (!hintTimer) setHint(defaultHint());
}
function ghost(p) { // a very quiet tone telling you which note your hand is on
  if (!ac || !p) return;
  const m = degToMidi(yToDegree(p.y)), t = ac.currentTime, a = ac.createGain();
  osc('sine', freq(m), t, t + 0.3).connect(a); env(a, t, 0.02, 0.035, 0.22); route(a, clamp(p.x / W * 2 - 1, -1, 1), 0.1);
}

/* ---------- painting ---------- */
function beginStroke(st) {
  st.stroke = { ink, pts: [], events: [] }; strokes.push(st.stroke);
  st.lastPt = null; st.lastMidi = null; st.speed = 0;
}
function endStroke(st) {
  const s = st.stroke; st.stroke = null;
  if (s && s.pts.length < 2 && !s.events.length) { strokes.splice(strokes.indexOf(s), 1); }
}
function seg(ctx, a, b, w, color) {
  ctx.strokeStyle = color; ctx.lineWidth = w; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.globalAlpha = 0.92;
  ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); ctx.globalAlpha = 1;
}
function redraw() {
  pg.clearRect(0, 0, W, H);
  for (const s of strokes) for (let i = 1; i < s.pts.length; i++) seg(pg, s.pts[i - 1], s.pts[i], s.pts[i].w, INKS[s.ink].color);
}
function paintMove(st, p, now) {
  const s = st.stroke; if (!s || !p) return;
  const last = st.lastPt;
  if (last) {
    const d = dist(p, last); if (d < 2) return;
    st.speed = st.speed * 0.7 + (d / Math.max(1, now - st.lastPtT)) * 1000 * 0.3;   // px per second
  }
  st.vel = clamp(st.speed / 1400, 0.15, 1);
  const pt = { x: p.x, y: p.y, w: 8 + st.vel * 18 };
  s.pts.push(pt);
  if (last) seg(pg, last, pt, pt.w, INKS[s.ink].color);
  st.lastPt = pt; st.lastPtT = now;

  const deg = yToDegree(p.y), midi = degToMidi(deg), since = now - st.lastNoteT;
  if ((midi !== st.lastMidi && since > 70) || (since > 420 && st.speed > 120)) {
    const ev = { t: now, midi, vel: st.vel, pan: clamp(p.x / W * 2 - 1, -1, 1), ink: s.ink };
    s.events.push(ev); playNote(ev); noteFeedback(ev, deg, p, now);
    st.lastMidi = midi; st.lastDeg = deg; st.lastNoteT = now;
  }
}
function holdChord(st) {
  if (!ac) return;
  const d = st.lastDeg ?? (st.tip ? yToDegree(st.tip.y) : 2);
  const target = strokes[strokes.length - 1];
  const now = performance.now();
  [d, d + 2, d + 3].forEach((dd) => {
    const ev = { t: now, midi: degToMidi(dd), vel: 0.6, pan: 0, ink };
    playNote(ev, undefined, 1.6);
    if (target) target.events.push(ev);
  });
  flash('HOLDING CHORD');
}
function noteFeedback(ev, deg, p, now) {
  pulses.push({ x: p.x, y: p.y, color: INKS[ev.ink].color, t: now });
  recent.push({ h: 12 + (deg / (nDeg() - 1)) * 88, c: INKS[ev.ink].color });
  if (recent.length > 28) recent.shift();
  renderNotes();
  $('#noteName').textContent = noteName(ev.midi);
  $('#mH').style.width = (deg / (nDeg() - 1)) * 100 + '%';
  $('#mS').style.width = ev.vel * 100 + '%';
  $('#mP').style.width = (ev.pan + 1) * 50 + '%';
}
function undo() {
  const s = strokes.pop(); if (!s) return;
  for (const st of hands.values()) if (st.stroke === s) st.stroke = null;
  redraw();
}
function clearAll() {
  strokes = []; for (const st of hands.values()) st.stroke = null;
  recent.length = 0; renderNotes(); redraw();
}

/* ---------- drawing the view ---------- */
function updateCrop() {
  const vw = video.videoWidth, vh = video.videoHeight; if (!vw) return;
  const target = W / H;
  let sw = vw, sh = vh;
  if (vw / vh > target) sw = vh * target; else sh = vw / target;
  crop = { sx: (vw - sw) / 2, sy: (vh - sh) / 2, sw, sh, vw, vh };
}
function pill(x, y, w, h) {
  const r = h / 2; g.beginPath(); g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.arc(x + w - r, y + r, r, -Math.PI / 2, Math.PI / 2);
  g.lineTo(x + r, y + h); g.arc(x + r, y + r, r, Math.PI / 2, Math.PI * 1.5); g.closePath();
}
function dyn(v) { return v < 0.3 ? 'p' : v < 0.5 ? 'mp' : v < 0.75 ? 'mf' : 'f'; }
function drawTip(st) {
  if (!st.tip) return;
  const { x, y } = st.tip, c = INKS[st.stroke ? st.stroke.ink : ink].color;
  g.lineWidth = 3; g.strokeStyle = c; g.beginPath(); g.arc(x, y, 22, 0, Math.PI * 2); g.stroke();
  g.globalAlpha = 0.5; g.lineWidth = 1.5; g.beginPath(); g.arc(x, y, 36, 0, Math.PI * 2); g.stroke(); g.globalAlpha = 1;
  if (st.lastMidi != null) {
    const text = `${noteName(st.lastMidi)} · ${INKS[st.stroke ? st.stroke.ink : ink].instr} · ${dyn(st.vel)}`;
    g.font = '20px "Courier Prime", monospace';
    const w = g.measureText(text).width + 36, bx = x + w + 50 > W ? x - w - 40 : x + 40, by = y - 62;
    g.fillStyle = '#f8f7f0'; pill(bx, by, w, 40); g.fill();
    g.fillStyle = '#2a2924'; g.textBaseline = 'middle'; g.fillText(text, bx + 18, by + 21);
  }
}
function render(now) {
  if (camOn && video.videoWidth) {
    g.save(); g.translate(W, 0); g.scale(-1, 1);
    g.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, W, H);
    g.restore(); g.fillStyle = 'rgba(38,37,33,.62)'; g.fillRect(0, 0, W, H);
  } else { g.fillStyle = '#34332e'; g.fillRect(0, 0, W, H); }

  // pitch guide lines
  const active = [...hands.values()].filter((s) => s.gesture === 'point' && s.lastDeg != null).map((s) => s.lastDeg);
  g.font = '17px "Courier Prime", monospace'; g.textBaseline = 'middle';
  for (let d = 0; d < nDeg(); d++) {
    const y = degY(d), on = active.includes(d);
    g.strokeStyle = on ? 'rgba(248,247,240,.45)' : 'rgba(248,247,240,.12)'; g.lineWidth = 1; g.setLineDash([4, 8]);
    g.beginPath(); g.moveTo(64, y); g.lineTo(W, y); g.stroke(); g.setLineDash([]);
    g.fillStyle = on ? '#f8f7f0' : 'rgba(248,247,240,.55)'; g.fillText(noteName(degToMidi(d)), 18, y);
  }

  g.drawImage(paint, 0, 0);

  pulses = pulses.filter((p) => now - p.t < 650);
  for (const p of pulses) {
    const k = (now - p.t) / 650; g.globalAlpha = 1 - k; g.strokeStyle = p.color; g.lineWidth = 3;
    g.beginPath(); g.arc(p.x, p.y, 10 + k * 40, 0, Math.PI * 2); g.stroke(); g.globalAlpha = 1;
  }

  for (const h of hud) {
    g.strokeStyle = 'rgba(248,247,240,.85)'; g.lineWidth = 3; g.lineCap = 'round';
    g.beginPath(); for (const [a, b] of CONN) { g.moveTo(h.pts[a].x, h.pts[a].y); g.lineTo(h.pts[b].x, h.pts[b].y); } g.stroke();
    g.fillStyle = '#f8f7f0'; for (const p of h.pts) { g.beginPath(); g.arc(p.x, p.y, 5, 0, Math.PI * 2); g.fill(); }
    if (h.st.gesture === 'point') drawTip(h.st);
  }
  const ms = hands.get('mouse'); if (ms && ms.gesture === 'point') drawTip(ms);
}
function loop(now) {
  if (camOn && landmarker && video.readyState >= 2 && video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime; updateCrop();
    try { handleHands(landmarker.detectForVideo(video, now), now); detections++; } catch (e) { console.warn(e); }
  }
  if (now - fpsT > 1000) { fps = Math.round(detections * 1000 / (now - fpsT)); detections = 0; fpsT = now; updateStatus(); }
  render(now);
  requestAnimationFrame(loop);
}

/* ---------- interface ---------- */
let lastStatus = '';
function updateStatus() {
  const cam = [...hands.keys()].filter((k) => k !== 'mouse');
  let text;
  if (!camOn) text = 'MOUSE MODE · PRESS AND DRAG';
  else if (!cam.length) text = 'NO HAND · RAISE ONE HAND';
  else if (cam.length === 1) text = `${cam[0].toUpperCase()} HAND TRACKED · ${fps} FPS`;
  else text = `TWO HANDS TRACKED · ${fps} FPS`;
  if (text !== lastStatus) { lastStatus = text; $('#statusText').textContent = text; $('#status').classList.toggle('ok', camOn && cam.length > 0); }
}
function defaultHint() {
  const gs = [...hands.values()].map((s) => s.gesture);
  if (gs.includes('point')) return 'PAINTING';
  if (gs.includes('fist')) return 'HOLDING CHORD';
  if (gs.includes('palm')) return 'BRUSH LIFTED';
  return camOn ? 'POINT TO PAINT' : 'DRAG TO PAINT';
}
function setHint(t) { $('#hint').textContent = t; }
function flash(t) { setHint(t); clearTimeout(hintTimer); hintTimer = setTimeout(() => { hintTimer = 0; setHint(defaultHint()); }, 1400); }

const notesEl = $('#notes');
notesEl.innerHTML = '<i></i>'.repeat(28);
function renderNotes() {
  const bars = notesEl.children, off = 28 - recent.length;
  for (let i = 0; i < 28; i++) {
    const n = recent[i - off];
    bars[i].style.height = n ? n.h + '%' : '4%';
    bars[i].style.background = n ? n.c : '#dcd9cd';
  }
}

const inksEl = $('#inks');
inksEl.innerHTML = INKS.map((k, i) => `<button class="ink" data-i="${i}" aria-pressed="${i === ink}" title="Shortcut: ${i + 1}">
  <span class="sw" style="background:${k.color}"></span><span class="nm"><b>${k.name}</b><small>${k.instr}</small></span></button>`).join('');
inksEl.addEventListener('click', (e) => { const b = e.target.closest('.ink'); if (b) setInk(+b.dataset.i); });
function setInk(i) {
  ink = i;
  inksEl.querySelectorAll('.ink').forEach((b) => b.setAttribute('aria-pressed', +b.dataset.i === i));
  $('#instr').textContent = INKS[i].instr;
  for (const st of hands.values()) if (st.stroke) { endStroke(st); beginStroke(st); }   // continue in the new colour
  flash(`${INKS[i].name.toUpperCase()} · ${INKS[i].instr.toUpperCase()}`);
  if (ac) blip(freq(degToMidi(4)), 0.05, 0.1);
}

/* mouse and touch painting (works alongside the camera) */
function pointerPos(e) { const r = view.getBoundingClientRect(); return { x: (e.clientX - r.left) * W / r.width, y: (e.clientY - r.top) * H / r.height }; }
view.addEventListener('pointerdown', (e) => {
  initAudio(); view.setPointerCapture(e.pointerId);
  let st = hands.get('mouse'); if (!st) { st = newHand(); hands.set('mouse', st); }
  st.gesture = 'point'; st.tip = pointerPos(e); beginStroke(st); paintMove(st, st.tip, performance.now()); setHint('PAINTING');
});
view.addEventListener('pointermove', (e) => {
  const st = hands.get('mouse'); if (!st || st.gesture !== 'point') return;
  st.tip = pointerPos(e); paintMove(st, st.tip, performance.now());
});
const pointerEnd = () => { const st = hands.get('mouse'); if (st && st.gesture === 'point') { endStroke(st); st.gesture = 'none'; setHint(defaultHint()); } };
view.addEventListener('pointerup', pointerEnd);
view.addEventListener('pointercancel', pointerEnd);

document.addEventListener('keydown', (e) => {
  if ($('#perform').hidden || e.target.closest('input, textarea, select') || e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k >= '1' && k <= '4') setInk(+k - 1);
  else if (k === 'z') { undo(); flash('STROKE UNDONE'); }
  else if (k === 'c') { clearAll(); flash('CLEARED'); }
  else if (k === 'h') { initAudio(); holdChord(hands.get('mouse') || [...hands.values()][0] || newHand()); }
  else if (k === 'r') toggleRec();
  else if (k === 's') saveToGallery();
});

$('#undoBtn').addEventListener('click', () => { undo(); flash('STROKE UNDONE'); });
$('#clearBtn').addEventListener('click', () => { clearAll(); flash('CLEARED'); });
$('#recBtn').addEventListener('click', toggleRec);
$('#saveBtn').addEventListener('click', saveToGallery);

/* settings */
function syncSettings() {
  settings.seated = $('#optSeated').checked; settings.large = $('#optLarge').checked; settings.cues = $('#optCues').checked;
}
['#optSeated', '#optLarge', '#optCues'].forEach((s) => $(s).addEventListener('change', syncSettings));
$('#modes').addEventListener('click', (e) => {
  const b = e.target.closest('.mode'); if (!b) return;
  settings.mode = b.dataset.mode;
  document.querySelectorAll('.mode').forEach((m) => m.setAttribute('aria-pressed', m === b));
  $('#optSeated').checked = settings.mode === 'seated'; syncSettings();
});

/* ---------- start ---------- */
function showPerform() {
  $('#start').hidden = true; $('#perform').hidden = false; $('#gallery').hidden = false;
  $('#instr').textContent = INKS[ink].instr; renderNotes(); renderGallery(); updateStatus(); setHint(defaultHint());
  if (!running) { running = true; requestAnimationFrame(loop); }
  view.focus({ preventScroll: true });
}
async function startCamera() {
  const btn = $('#startBtn'), msg = $('#startMsg');
  initAudio(); btn.disabled = true; msg.style.color = 'var(--soft)';
  let stream = null;
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('no camera API'), { name: 'NoCameraAPI' });
    msg.textContent = 'Asking for the camera…';
    stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' }, audio: false });
    video.srcObject = stream; await video.play();
    msg.textContent = 'Loading hand tracking (about 8 MB, first time only)…';
    const vision = await import(`${MP_URL}/vision_bundle.mjs`);
    const files = await vision.FilesetResolver.forVisionTasks(`${MP_URL}/wasm`);
    const make = (delegate) => vision.HandLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: MODEL_URL, delegate }, runningMode: 'VIDEO', numHands: 2,
      minHandDetectionConfidence: 0.6, minTrackingConfidence: 0.5,
    });
    try { landmarker = await make('GPU'); } catch { landmarker = await make('CPU'); }
    camOn = true; msg.textContent = ''; showPerform();
  } catch (e) {
    console.error(e);
    if (stream) stream.getTracks().forEach((t) => t.stop());
    msg.style.color = '';
    msg.textContent = e.name === 'NotAllowedError' ? 'The camera permission was declined. Allow it in your browser’s address bar and try again, or use mouse or touch instead.'
      : e.name === 'NotFoundError' ? 'No camera was found. You can still play with mouse or touch.'
      : e.name === 'NoCameraAPI' ? 'This page needs to be opened over https (or localhost) to use the camera.'
      : 'Hand tracking could not start. Check your internet connection, or use mouse or touch instead.';
  } finally { btn.disabled = false; }
}
$('#startBtn').addEventListener('click', startCamera);
$('#mouseBtn').addEventListener('click', () => { initAudio(); showPerform(); });
$('#navPerform').addEventListener('click', (e) => { if ($('#perform').hidden) { e.preventDefault(); $('#startBtn').focus(); } });

/* ---------- recording ---------- */
let rec = null, recChunks = [], recStart = 0, recTick = 0;
function download(url, name) { const a = document.createElement('a'); a.href = url; a.download = name; document.body.append(a); a.click(); a.remove(); }
function stamp() { const d = new Date(), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; }
function toggleRec() {
  if (rec) { rec.stop(); return; }
  if (!window.MediaRecorder || !view.captureStream) { flash('RECORDING NOT SUPPORTED HERE'); return; }
  initAudio();
  const stream = view.captureStream(30);
  recDest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
  const mime = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'].find((t) => MediaRecorder.isTypeSupported(t));
  rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  recChunks = [];
  rec.ondataavailable = (e) => { if (e.data.size) recChunks.push(e.data); };
  rec.onstop = () => {
    const type = rec.mimeType || 'video/webm';
    download(URL.createObjectURL(new Blob(recChunks, { type })), `aria-${stamp()}.${type.includes('mp4') ? 'mp4' : 'webm'}`);
    rec = null; clearInterval(recTick); $('#recBadge').hidden = true;
    $('#recBtn').setAttribute('aria-pressed', 'false'); $('#recBtn').textContent = 'Record'; flash('VIDEO SAVED');
  };
  rec.start(1000); recStart = performance.now();
  $('#recBadge').hidden = false; $('#recBtn').setAttribute('aria-pressed', 'true'); $('#recBtn').textContent = 'Stop';
  const tick = () => { const s = Math.floor((performance.now() - recStart) / 1000); $('#recTime').textContent = `REC ${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
  tick(); recTick = setInterval(tick, 500);
}

/* ---------- gallery (kept in this browser) ---------- */
const GKEY = 'ariaGallery.v1';
let gallery = [];
try { gallery = JSON.parse(localStorage.getItem(GKEY) || '[]'); } catch { gallery = []; }
function persist() {
  while (true) {
    try { localStorage.setItem(GKEY, JSON.stringify(gallery)); return; }
    catch { if (gallery.length <= 1) return; gallery.pop(); }
  }
}
function saveToGallery() {
  if (!strokes.some((s) => s.pts.length > 1)) { flash('PAINT SOMETHING FIRST'); return; }
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d'); x.fillStyle = '#efede4'; x.fillRect(0, 0, W, H); x.drawImage(paint, 0, 0);
  const evs = strokes.flatMap((s) => s.events).sort((a, b) => a.t - b.t).slice(0, 2000);
  const t0 = evs.length ? evs[0].t : 0;
  gallery.unshift({
    id: Date.now(), img: c.toDataURL('image/jpeg', 0.86), date: new Date().toLocaleString(),
    events: evs.map((e) => ({ t: Math.round(e.t - t0), midi: e.midi, vel: +e.vel.toFixed(2), pan: +e.pan.toFixed(2), ink: e.ink })),
  });
  gallery = gallery.slice(0, 12); persist(); renderGallery(); flash('SAVED TO GALLERY');
}
function renderGallery() {
  $('#galleryEmpty').hidden = gallery.length > 0;
  $('#galleryList').innerHTML = gallery.map((it) => `<div class="gcard" data-id="${it.id}">
    <img src="${it.img}" alt="A saved painting">
    <div class="meta">${String(it.date).replace(/[<>&"]/g, '')} · ${it.events.length} notes</div>
    <div class="row"><button class="btn" data-act="play">Play melody</button><button class="btn" data-act="dl">Download</button><button class="btn" data-act="rm">Remove</button></div>
  </div>`).join('');
}
$('#galleryList').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const id = +b.closest('.gcard').dataset.id, it = gallery.find((x) => x.id === id); if (!it) return;
  if (b.dataset.act === 'play') { initAudio(); const t = ac.currentTime + 0.1; it.events.forEach((ev) => playNote(ev, t + ev.t / 1000)); }
  if (b.dataset.act === 'dl') download(it.img, `aria-${id}.jpg`);
  if (b.dataset.act === 'rm') { gallery = gallery.filter((x) => x.id !== id); persist(); renderGallery(); }
});
