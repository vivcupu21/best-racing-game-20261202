// Ember Ridge Rush — a top-down circuit racer, written from scratch.
// Single-file canvas game: keyboard + mouse, 3 laps, 3 AI rivals, lap counter,
// speed readout, minimap, generated WebAudio sounds. No network, no assets.
(() => {
'use strict';

// ---------------------------------------------------------------- utilities
const TAU = Math.PI * 2;
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function lerp(a, b, t) { return a + (b - a) * t; }
function wrapAngle(a) {
  while (a > Math.PI) a -= TAU;
  while (a < -Math.PI) a += TAU;
  return a;
}
function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function fmtTime(sec) {
  if (!isFinite(sec) || sec <= 0) return '0:00.000';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const ms = Math.floor((sec - Math.floor(sec)) * 1000);
  return m + ':' + String(s).padStart(2, '0') + '.' + String(ms).padStart(3, '0');
}
function ordinal(n) {
  return n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : n + 'th';
}

// ---------------------------------------------------------------- track
// Original circuit "Ember Ridge": a closed loop through the ridge valley.
// Control points in world pixels; the loop is sampled with Catmull-Rom.
const CONTROL = [
  [420, 330], [760, 250], [1150, 270], [1520, 210], [1900, 300],
  [2180, 480], [2260, 820], [2050, 1080], [2140, 1350], [1820, 1520],
  [1380, 1440], [1050, 1560], [660, 1480], [420, 1240], [520, 940],
  [300, 700], [300, 480],
];
const TRACK_HALF = 58; // half width of the asphalt in px
const SAMPLES_PER_SEG = 22;

function catmull(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return 0.5 * ((2 * p1) + (-p0 + p2) * t +
    (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
    (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

const PTS = []; // {x, y}
for (let i = 0; i < CONTROL.length; i++) {
  const n = CONTROL.length;
  const p0 = CONTROL[(i - 1 + n) % n], p1 = CONTROL[i];
  const p2 = CONTROL[(i + 1) % n], p3 = CONTROL[(i + 2) % n];
  for (let j = 0; j < SAMPLES_PER_SEG; j++) {
    const t = j / SAMPLES_PER_SEG;
    PTS.push({ x: catmull(p0[0], p1[0], p2[0], p3[0], t),
               y: catmull(p0[1], p1[1], p2[1], p3[1], t) });
  }
}
const NPTS = PTS.length;
// Rotate the loop so the start/finish line sits mid-way along the opening
// straight (old sample 30): the grid then forms on a straight too, instead
// of in the bend that leads onto it.
const ROT = 30;
PTS.push(...PTS.splice(0, ROT));
const CUM = [0]; // cumulative length along the loop
for (let i = 1; i <= NPTS; i++) {
  const a = PTS[i - 1], b = PTS[i % NPTS];
  CUM.push(CUM[i - 1] + Math.hypot(b.x - a.x, b.y - a.y));
}
const TRACK_LEN = CUM[NPTS];
const TAN = []; // tangent angle per sample
for (let i = 0; i < NPTS; i++) {
  const a = PTS[i], b = PTS[(i + 1) % NPTS];
  TAN.push(Math.atan2(b.y - a.y, b.x - a.x));
}
// Kerb zones: samples where the road bends hard.
const KERB = [];
for (let i = 0; i < NPTS; i += 2) {
  const d = Math.abs(wrapAngle(TAN[(i + 6) % NPTS] - TAN[(i - 6 + NPTS) % NPTS]));
  if (d > 0.34) KERB.push(i);
}
// Track outline path, built once.
const trackPath = new Path2D();
trackPath.moveTo(PTS[0].x, PTS[0].y);
for (let i = 1; i < NPTS; i++) trackPath.lineTo(PTS[i].x, PTS[i].y);
trackPath.closePath();

// Scenery: trees and tyre stacks, placed with a fixed seed so every run matches.
const rng = mulberry32(20261202);
function distToTrack(x, y) {
  let best = 1e9;
  for (let i = 0; i < NPTS; i += 3) {
    const dx = PTS[i].x - x, dy = PTS[i].y - y;
    const d = dx * dx + dy * dy;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}
const TREES = [];
for (let tries = 0; tries < 400 && TREES.length < 90; tries++) {
  const x = 120 + rng() * 2280, y = 120 + rng() * 1480;
  if (distToTrack(x, y) > 165) TREES.push({ x, y, r: 13 + rng() * 12, tone: rng() });
}
const TYRES = [];
for (const idx of KERB) {
  if (TYRES.length >= 10 || idx % 14 !== 0) continue;
  const p = PTS[idx], a = TAN[idx];
  const side = (idx % 28 === 0) ? 1 : -1;
  TYRES.push({ x: p.x + Math.cos(a + Math.PI / 2) * side * (TRACK_HALF + 26),
               y: p.y + Math.sin(a + Math.PI / 2) * side * (TRACK_HALF + 26) });
}

function nearestSample(x, y, lastIdx) {
  let best = -1, bestD = 1e18;
  for (let k = -40; k <= 40; k++) {
    const i = (lastIdx + k + NPTS * 2) % NPTS;
    const dx = PTS[i].x - x, dy = PTS[i].y - y;
    const d = dx * dx + dy * dy;
    if (d < bestD) { bestD = d; best = i; }
  }
  return { idx: best, dist: Math.sqrt(bestD) };
}

// ---------------------------------------------------------------- canvas
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
let W = 0, H = 0, DPR = 1;
function resize() {
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  W = window.innerWidth; H = window.innerHeight;
  canvas.width = Math.round(W * DPR);
  canvas.height = Math.round(H * DPR);
  canvas.style.width = W + 'px';
  canvas.style.height = H + 'px';
}
window.addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------- audio (all generated, no files)
let AC = null, engOsc = null, engOsc2 = null, engGain = null, skidGain = null, muted = false;
function initAudio() {
  if (AC) { if (AC.state === 'suspended') AC.resume(); return; }
  try {
    AC = new (window.AudioContext || window.webkitAudioContext)();
    engOsc = AC.createOscillator(); engOsc.type = 'sawtooth';
    engOsc2 = AC.createOscillator(); engOsc2.type = 'square';
    engGain = AC.createGain(); engGain.gain.value = 0;
    const filt = AC.createBiquadFilter(); filt.type = 'lowpass'; filt.frequency.value = 900;
    engOsc.connect(filt); engOsc2.connect(filt); filt.connect(engGain); engGain.connect(AC.destination);
    engOsc.start(); engOsc2.start();
    // Skid: looped noise through a bandpass.
    const len = AC.sampleRate * 1;
    const buf = AC.createBuffer(1, len, AC.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const noise = AC.createBufferSource(); noise.buffer = buf; noise.loop = true;
    const bp = AC.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 800; bp.Q.value = 1.2;
    skidGain = AC.createGain(); skidGain.gain.value = 0;
    noise.connect(bp); bp.connect(skidGain); skidGain.connect(AC.destination);
    noise.start();
  } catch (e) { AC = null; }
}
function beep(freq, dur, vol, when) {
  if (!AC || muted) return;
  const t = AC.currentTime + (when || 0);
  const o = AC.createOscillator(), g = AC.createGain();
  o.type = 'sine'; o.frequency.value = freq;
  g.gain.setValueAtTime(vol || 0.15, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g); g.connect(AC.destination);
  o.start(t); o.stop(t + dur + 0.02);
}
function updateAudio(player, slipping) {
  if (!AC) return;
  const target = muted ? 0 : (0.02 + Math.min(0.06, Math.abs(player.speed) / 9000));
  engGain.gain.setTargetAtTime(target, AC.currentTime, 0.08);
  const f = 55 + Math.abs(player.speed) * 0.32;
  engOsc.frequency.setTargetAtTime(f, AC.currentTime, 0.05);
  engOsc2.frequency.setTargetAtTime(f * 1.5 + 3, AC.currentTime, 0.05);
  skidGain.gain.setTargetAtTime(muted ? 0 : (slipping ? 0.05 : 0), AC.currentTime, 0.06);
}

// ---------------------------------------------------------------- state
const TOTAL_LAPS = 3;
const MAX_SPEED = 640; // px/s on asphalt (~230 km/h on the dial)
const AI_DEFS = [
  { name: 'MIRA', color: '#2f7fe0', base: 505, offset: -26 },
  { name: 'BAYU', color: '#27a35c', base: 535, offset: 24 },
  { name: 'SARI', color: '#8b46d8', base: 560, offset: 0 },
];
function makeCar(def, isPlayer) {
  return {
    name: def ? def.name : 'YOU', color: def ? def.color : '#ff5a1f',
    isPlayer: !!isPlayer, x: 0, y: 0, angle: 0, speed: 0,
    idx: 0, lap: 1, progress: 0, cps: [false, false, false],
    lapStart: 0, lastLap: 0, bestLap: 0, finished: false, finishTime: 0,
    base: def ? def.base : 0, offset: def ? def.offset : 0,
    onTrack: true, slipping: false, started: false,
  };
}
let player = makeCar(null, true);
let rivals = AI_DEFS.map(d => makeCar(d, false));
let cars = [player, ...rivals];
let raceState = 'ready'; // ready | countdown | racing | paused | finished
let countdownT = 0, countdownShown = 3;
let raceTime = 0;
let cam = { x: 0, y: 0 };
let skids = []; // {x1,y1,x2,y2,a}
let parts = []; // dust / confetti {x,y,vx,vy,life,maxLife,color,size}
let flashMsg = '', flashUntil = 0;
let keys = {};
let mouseDown = false, mouseX = 0, mouseY = 0;
let btnRects = [];
let shotMode = 0; // 0 = live game, 1..3 = frozen screenshot preset
let nowSec = 0;

function placeOnGrid(car, row, col) {
  const idx = (NPTS - 14 - row * 7 + NPTS) % NPTS;
  const p = PTS[idx], a = TAN[idx];
  const lat = (col === 0 ? -26 : 26);
  car.x = p.x + Math.cos(a + Math.PI / 2) * lat;
  car.y = p.y + Math.sin(a + Math.PI / 2) * lat;
  car.angle = a; car.idx = idx; car.speed = 0; car.lap = 1; car.progress = CUM[idx];
  car.cps = [false, false, false]; car.finished = false;
}
function resetRace() {
  player = makeCar(null, true);
  rivals = AI_DEFS.map(d => makeCar(d, false));
  cars = [player, ...rivals];
  placeOnGrid(rivals[0], 0, 0);
  placeOnGrid(rivals[1], 0, 1);
  placeOnGrid(player, 1, 0);
  placeOnGrid(rivals[2], 1, 1);
  raceTime = 0; countdownT = 3.2; countdownShown = 3;
  raceState = 'countdown';
  skids = []; parts = []; flashMsg = '';
  cam.x = player.x - W / 2; cam.y = player.y - H / 2;
}
function carAtSample(car, frac, lateral, speed, lap) {
  const idx = Math.floor(frac * NPTS) % NPTS;
  const p = PTS[idx], a = TAN[idx];
  car.x = p.x + Math.cos(a + Math.PI / 2) * lateral;
  car.y = p.y + Math.sin(a + Math.PI / 2) * lateral;
  car.angle = a; car.idx = idx; car.speed = speed; car.lap = lap;
  car.progress = CUM[idx]; car.cps = [true, true, true];
  car.started = true; // presets place cars mid-race, past the line
  car.onTrack = true;
}

// Frozen screenshot presets — real renders of this same game code.
function applyShot(n) {
  shotMode = n;
  resetRace();
  if (n === 1) {
    // Start grid under the lights: lap 1, speed 0, countdown "3".
    raceState = 'countdown'; countdownT = 3.0; countdownShown = 3;
  } else if (n === 2) {
    // Mid-race, lap 2: the player dives inside a rival on a bend at 187 km/h.
    raceState = 'racing'; raceTime = 48.213;
    carAtSample(player, 0.42, -20, 520, 2);
    carAtSample(rivals[0], 0.425, 18, 505, 2);
    carAtSample(rivals[1], 0.408, -30, 530, 2);
    carAtSample(rivals[2], 0.405, 30, 545, 2);
    player.lapStart = 24.1; player.bestLap = 24.103;
    cam.x = player.x - W / 2; cam.y = player.y - H / 2;
  } else if (n === 3) {
    // Finish: player takes the chequered flag, lap 3 done, 1st place.
    raceState = 'finished'; raceTime = 151.408;
    carAtSample(player, 0.012, -14, 430, 3);
    carAtSample(rivals[0], 0.985, 20, 400, 3);
    carAtSample(rivals[1], 0.97, -24, 415, 3);
    carAtSample(rivals[2], 0.955, 10, 390, 3);
    player.finished = true; player.finishTime = 151.408;
    player.bestLap = 48.9; player.lastLap = 49.2;
    for (let i = 0; i < 90; i++) {
      parts.push({ x: player.x + (rng() - 0.5) * 420, y: player.y + (rng() - 0.5) * 260,
        vx: (rng() - 0.5) * 40, vy: 20 + rng() * 50, life: 0.4 + rng() * 0.6, maxLife: 1,
        color: ['#ff5a1f', '#ffd23e', '#2f7fe0', '#27a35c'][i % 4], size: 3 + rng() * 4 });
    }
    cam.x = player.x - W / 2; cam.y = player.y - H / 2;
  }
}

// ---------------------------------------------------------------- input
window.addEventListener('keydown', e => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(e.key)) e.preventDefault();
  initAudio();
  keys[e.key.toLowerCase()] = true;
  if (e.key === 'r' || e.key === 'R') { if (!shotMode) resetRace(); }
  if (e.key === 'p' || e.key === 'P') togglePause();
  if (e.key === 'm' || e.key === 'M') { muted = !muted; }
});
window.addEventListener('keyup', e => { keys[e.key.toLowerCase()] = false; });
function canvasPos(e) {
  const r = canvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}
canvas.addEventListener('mousedown', e => {
  initAudio();
  const p = canvasPos(e);
  mouseX = p.x; mouseY = p.y;
  for (const b of btnRects) {
    if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) {
      if (b.id === 'pause') togglePause();
      else if (b.id === 'sound') muted = !muted;
      else if (b.id === 'restart' && !shotMode) resetRace();
      return;
    }
  }
  mouseDown = true;
});
window.addEventListener('mousemove', e => {
  const p = canvasPos(e);
  mouseX = p.x; mouseY = p.y;
});
window.addEventListener('mouseup', () => { mouseDown = false; });
function togglePause() {
  if (shotMode) return;
  if (raceState === 'racing' || raceState === 'countdown') raceState = 'paused';
  else if (raceState === 'paused') raceState = countdownT > 0 ? 'countdown' : 'racing';
}

// ---------------------------------------------------------------- update
function updateLap(car, prevFrac) {
  const frac = CUM[car.idx] / TRACK_LEN;
  if (frac < 0.5) car.started = true; // past the line, well into the lap
  const marks = [0.25, 0.5, 0.75];
  for (let i = 0; i < 3; i++) {
    if (!car.cps[i] && prevFrac < marks[i] && frac >= marks[i]) car.cps[i] = true;
    if (car.cps[i] && prevFrac > marks[i] && frac < marks[i] - 0.05) car.cps[i] = false;
  }
  if (prevFrac > 0.9 && frac < 0.1 && car.speed > 0) {
    if (car.cps[0] && car.cps[1] && car.cps[2]) {
      if (car.isPlayer) {
        const lt = raceTime - car.lapStart;
        car.lastLap = lt;
        if (!car.bestLap || lt < car.bestLap) car.bestLap = lt;
        if (car.lap === TOTAL_LAPS) {
          car.finished = true; car.finishTime = raceTime;
          raceState = 'finished';
          flashMsg = 'FINISH!'; flashUntil = nowSec + 4;
          beep(660, 0.15, 0.2); beep(880, 0.15, 0.2, 0.15); beep(1320, 0.4, 0.2, 0.3);
          for (let i = 0; i < 120; i++) {
            parts.push({ x: car.x + (Math.random() - 0.5) * 500, y: car.y + (Math.random() - 0.5) * 300,
              vx: (Math.random() - 0.5) * 40, vy: 20 + Math.random() * 50,
              life: 0.6 + Math.random() * 0.8, maxLife: 1.4,
              color: ['#ff5a1f', '#ffd23e', '#2f7fe0', '#27a35c'][i % 4], size: 3 + Math.random() * 4 });
          }
        } else {
          car.lap++;
          car.lapStart = raceTime;
          car.cps = [false, false, false];
          flashMsg = car.lap === TOTAL_LAPS ? 'FINAL LAP!' : 'LAP ' + car.lap;
          flashUntil = nowSec + 2;
          beep(880, 0.12, 0.18);
        }
      } else {
        car.lap++;
        car.cps = [false, false, false];
        if (car.lap > TOTAL_LAPS) { car.finished = true; car.finishTime = raceTime; }
      }
    }
  }
}
function updatePlayer(dt) {
  const up = keys['arrowup'] || keys['w'];
  const down = keys['arrowdown'] || keys['s'];
  const left = keys['arrowleft'] || keys['a'];
  const right = keys['arrowright'] || keys['d'];
  const brake = keys[' '];
  let throttle = 0, steer = 0;
  if (up) throttle = 1;
  if (down) throttle = -0.55;
  if (left) steer = -1;
  if (right) steer = 1;
  if (mouseDown) {
    // Mouse: steer toward the pointer, auto-throttle while held.
    const wx = mouseX + cam.x, wy = mouseY + cam.y;
    const dx = wx - player.x, dy = wy - player.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 30) {
      const want = Math.atan2(dy, dx);
      const diff = wrapAngle(want - player.angle);
      steer = clamp(diff * 2.2, -1, 1);
      throttle = Math.abs(diff) < 1.2 ? 1 : 0.25;
    }
  }
  const near = nearestSample(player.x, player.y, player.idx);
  const prevFrac = CUM[player.idx] / TRACK_LEN;
  player.idx = near.idx;
  player.onTrack = near.dist <= TRACK_HALF + 8;
  const top = player.onTrack ? MAX_SPEED : 250;
  if (brake) player.speed -= 760 * dt;
  else if (throttle > 0) player.speed += (player.onTrack ? 400 : 170) * throttle * dt;
  else if (throttle < 0) player.speed += 300 * throttle * dt;
  else player.speed -= Math.sign(player.speed) * 120 * dt;
  // Drag + rolling resistance; grass drags much harder.
  player.speed -= player.speed * (player.onTrack ? 0.22 : 0.85) * dt;
  player.speed = clamp(player.speed, -170, top);
  if (Math.abs(player.speed) < 4 && throttle === 0) player.speed = 0;
  const spdF = clamp(player.speed / 320, -1, 1);
  const steerRate = 2.4 * spdF * steer;
  player.angle += steerRate * dt;
  player.slipping = Math.abs(steer) > 0.7 && Math.abs(player.speed) > 380;
  const px = player.x, py = player.y;
  player.x += Math.cos(player.angle) * player.speed * dt;
  player.y += Math.sin(player.angle) * player.speed * dt;
  if (player.slipping) {
    skids.push({ x1: px, y1: py, x2: player.x, y2: player.y, a: 0.5 });
    if (skids.length > 320) skids.splice(0, skids.length - 320);
  }
  if (!player.onTrack && Math.abs(player.speed) > 120 && Math.random() < 0.5) {
    parts.push({ x: player.x, y: player.y, vx: (Math.random() - 0.5) * 30,
      vy: -20 - Math.random() * 30, life: 0.5, maxLife: 0.5,
      color: '#c9b18a', size: 4 + Math.random() * 4 });
  }
  player.progress = CUM[player.idx];
  updateLap(player, prevFrac);
}
function updateAI(car, dt) {
  if (car.finished) { car.speed = Math.max(0, car.speed - 200 * dt); }
  const near = nearestSample(car.x, car.y, car.idx);
  const prevFrac = CUM[car.idx] / TRACK_LEN;
  car.idx = near.idx;
  car.onTrack = near.dist <= TRACK_HALF + 8;
  // Look ahead along the centreline; slow down for bends.
  const ahead = PTS[(car.idx + 26) % NPTS];
  const bend = Math.abs(wrapAngle(TAN[(car.idx + 40) % NPTS] - TAN[car.idx]));
  let target = car.base * (1 - Math.min(0.42, bend * 1.15));
  // Gentle rubber-banding so the race stays close.
  const gap = raceTotal(player) - raceTotal(car);
  if (gap > 500) target *= 1.07;
  else if (gap < -500) target *= 0.94;
  // Overtake: if a car sits directly ahead, swing around it instead of
  // shoving it down the road (so a parked car never blocks the field).
  let avoid = 0;
  for (const o of cars) {
    if (o === car) continue;
    const dx = o.x - car.x, dy = o.y - car.y;
    const fwd = dx * Math.cos(car.angle) + dy * Math.sin(car.angle);
    const lat = -dx * Math.sin(car.angle) + dy * Math.cos(car.angle);
    if (fwd > 0 && fwd < 95 && Math.abs(lat) < 42) { avoid = lat >= 0 ? -52 : 52; break; }
  }
  const lat = car.offset + avoid;
  const tx = ahead.x + Math.cos(TAN[(car.idx + 26) % NPTS] + Math.PI / 2) * lat;
  const ty = ahead.y + Math.sin(TAN[(car.idx + 26) % NPTS] + Math.PI / 2) * lat;
  const want = Math.atan2(ty - car.y, tx - car.x);
  const diff = wrapAngle(want - car.angle);
  car.angle += clamp(diff * 3.2, -2.4, 2.4) * dt;
  if (!car.finished) {
    if (car.speed < target) car.speed += 360 * dt;
    else car.speed -= 300 * dt;
  }
  car.speed = clamp(car.speed, 0, MAX_SPEED);
  car.x += Math.cos(car.angle) * car.speed * dt;
  car.y += Math.sin(car.angle) * car.speed * dt;
  car.progress = CUM[car.idx];
  updateLap(car, prevFrac);
}
function collideCars(dt) {
  for (let i = 0; i < cars.length; i++) {
    for (let j = i + 1; j < cars.length; j++) {
      const a = cars[i], b = cars[j];
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.hypot(dx, dy);
      if (d > 0.01 && d < 34) {
        const push = (34 - d) / 2;
        const nx = dx / d, ny = dy / d;
        a.x -= nx * push; a.y -= ny * push;
        b.x += nx * push; b.y += ny * push;
        const avg = (a.speed + b.speed) / 2;
        a.speed = lerp(a.speed, avg, 0.25);
        b.speed = lerp(b.speed, avg, 0.25);
      }
    }
  }
}
function update(dt) {
  nowSec += dt;
  if (raceState === 'countdown') {
    countdownT -= dt;
    const n = Math.min(3, Math.ceil(countdownT));
    if (n !== countdownShown && n >= 1) { countdownShown = n; beep(440, 0.1, 0.15); }
    if (countdownT <= 0) {
      raceState = 'racing';
      flashMsg = 'GO!'; flashUntil = nowSec + 1;
      beep(880, 0.25, 0.2);
      player.lapStart = 0;
      for (const c of rivals) c.lapStart = 0;
    }
    return;
  }
  if (raceState !== 'racing') return;
  raceTime += dt;
  updatePlayer(dt);
  for (const r of rivals) updateAI(r, dt);
  collideCars(dt);
  for (const s of skids) s.a -= dt * 0.12;
  skids = skids.filter(s => s.a > 0);
  for (const p of parts) {
    p.life -= dt; p.x += p.vx * dt; p.y += p.vy * dt;
  }
  parts = parts.filter(p => p.life > 0);
  updateAudio(player, player.slipping);
  const tx = player.x - W / 2, ty = player.y - H / 2;
  cam.x = lerp(cam.x, tx, 1 - Math.pow(0.001, dt));
  cam.y = lerp(cam.y, ty, 1 - Math.pow(0.001, dt));
}
// Total race distance covered, for ranking: a car still behind the line on
// lap 1 counts as not having started it yet (negative progress), so the
// grid order ranks correctly instead of looking almost a lap ahead. The
// adjustment only applies before the car has ever been past the line
// (started), so a car near the END of lap 1 is never dragged backwards.
function raceTotal(car) {
  let p = car.progress;
  if (car.lap === 1 && !car.started && p > TRACK_LEN * 0.5) p -= TRACK_LEN;
  return (car.lap - 1) * TRACK_LEN + p + (car.finished ? 1e6 : 0);
}
function playerPosition() {
  const totals = cars.map(c => ({ c, t: raceTotal(c) }));
  totals.sort((a, b) => b.t - a.t);
  return totals.findIndex(e => e.c === player) + 1;
}

// ---------------------------------------------------------------- render
function rr(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function drawCar(car) {
  ctx.save();
  ctx.translate(car.x, car.y);
  ctx.rotate(car.angle);
  // shadow
  ctx.fillStyle = 'rgba(0,0,0,0.30)';
  rr(-17, -9, 36, 20, 6); ctx.fill();
  // wheels
  ctx.fillStyle = '#16181c';
  ctx.fillRect(-13, -11, 9, 4); ctx.fillRect(5, -11, 9, 4);
  ctx.fillRect(-13, 7, 9, 4); ctx.fillRect(5, 7, 9, 4);
  // body
  ctx.fillStyle = car.color;
  rr(-17, -9, 34, 18, 6); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.25)';
  rr(-17, -9, 34, 6, 6); ctx.fill();
  // cockpit + stripe
  ctx.fillStyle = '#101418';
  rr(-4, -6, 11, 12, 3); ctx.fill();
  ctx.fillStyle = car.isPlayer ? '#ffffff' : 'rgba(255,255,255,0.65)';
  ctx.fillRect(-17, -2, 34, 4);
  // nose light
  ctx.fillStyle = '#ffe9a8';
  ctx.fillRect(15, -6, 2, 4); ctx.fillRect(15, 2, 2, 4);
  // number / name tag
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 9px sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(car.isPlayer ? '1' : car.name[0], -11, 0);
  ctx.restore();
  if (car.isPlayer) {
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(car.x, car.y, 26, 0, TAU); ctx.stroke();
    ctx.restore();
  }
}
function drawWorld() {
  // grass
  ctx.fillStyle = '#4c9440';
  ctx.fillRect(cam.x - 20, cam.y - 20, W + 40, H + 40);
  ctx.fillStyle = 'rgba(255,255,255,0.05)';
  for (let x = Math.floor((cam.x - 20) / 130) * 130; x < cam.x + W + 20; x += 130) {
    if (Math.round(x / 130) % 2 === 0) ctx.fillRect(x, cam.y - 20, 65, H + 40);
  }
  // trees
  for (const t of TREES) {
    if (t.x < cam.x - 60 || t.x > cam.x + W + 60 || t.y < cam.y - 60 || t.y > cam.y + H + 60) continue;
    ctx.fillStyle = '#2c5a24';
    ctx.beginPath(); ctx.arc(t.x + 3, t.y + 4, t.r, 0, TAU); ctx.fill();
    ctx.fillStyle = t.tone > 0.5 ? '#3f7d33' : '#35702c';
    ctx.beginPath(); ctx.arc(t.x, t.y, t.r, 0, TAU); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.beginPath(); ctx.arc(t.x - t.r * 0.3, t.y - t.r * 0.3, t.r * 0.55, 0, TAU); ctx.fill();
  }
  // track: white edge, asphalt, centre dashes
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  ctx.strokeStyle = '#f4f1e6'; ctx.lineWidth = TRACK_HALF * 2 + 10;
  ctx.stroke(trackPath);
  ctx.strokeStyle = '#3a3f46'; ctx.lineWidth = TRACK_HALF * 2;
  ctx.stroke(trackPath);
  ctx.strokeStyle = 'rgba(255,255,255,0.5)'; ctx.lineWidth = 3;
  ctx.setLineDash([26, 30]);
  ctx.stroke(trackPath);
  ctx.setLineDash([]);
  // kerbs on the bends
  for (const i of KERB) {
    const p = PTS[i], a = TAN[i];
    for (const side of [-1, 1]) {
      const ex = p.x + Math.cos(a + Math.PI / 2) * side * (TRACK_HALF + 2);
      const ey = p.y + Math.sin(a + Math.PI / 2) * side * (TRACK_HALF + 2);
      ctx.save();
      ctx.translate(ex, ey); ctx.rotate(a);
      ctx.fillStyle = (Math.floor(i / 2) % 2 === 0) ? '#e23b3b' : '#f4f1e6';
      ctx.fillRect(-4, -3, 8, 6);
      ctx.restore();
    }
  }
  // start / finish chequered line
  const s0 = PTS[0], a0 = TAN[0];
  ctx.save();
  ctx.translate(s0.x, s0.y); ctx.rotate(a0);
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < 12; c++) {
      ctx.fillStyle = (r + c) % 2 === 0 ? '#111111' : '#ffffff';
      ctx.fillRect(-7 + r * 7, -TRACK_HALF + c * (TRACK_HALF * 2 / 12), 7, TRACK_HALF * 2 / 12);
    }
  }
  ctx.restore();
  // painted track name on the start straight
  const mid = PTS[30], amid = TAN[30];
  ctx.save();
  ctx.translate(mid.x, mid.y); ctx.rotate(amid);
  ctx.fillStyle = 'rgba(255,255,255,0.20)';
  ctx.font = 'bold 46px sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('EMBER RIDGE', 0, 0);
  ctx.restore();
  // tyre stacks
  for (const t of TYRES) {
    ctx.fillStyle = '#22252a';
    ctx.beginPath(); ctx.arc(t.x, t.y, 11, 0, TAU); ctx.fill();
    ctx.fillStyle = '#3a3f46';
    ctx.beginPath(); ctx.arc(t.x, t.y, 7, 0, TAU); ctx.fill();
    ctx.fillStyle = '#ff5a1f';
    ctx.beginPath(); ctx.arc(t.x, t.y, 3, 0, TAU); ctx.fill();
  }
  // skid marks
  ctx.strokeStyle = 'rgba(20,20,20,0.5)';
  ctx.lineWidth = 4;
  for (const s of skids) {
    ctx.globalAlpha = Math.max(0, s.a);
    ctx.beginPath(); ctx.moveTo(s.x1, s.y1); ctx.lineTo(s.x2, s.y2); ctx.stroke();
  }
  ctx.globalAlpha = 1;
  // particles
  for (const p of parts) {
    ctx.globalAlpha = clamp(p.life / p.maxLife, 0, 1);
    ctx.fillStyle = p.color;
    ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
  }
  ctx.globalAlpha = 1;
  // cars (rivals first, player on top)
  for (const r of rivals) drawCar(r);
  drawCar(player);
}
function panel(x, y, w, h) {
  ctx.fillStyle = 'rgba(10,14,18,0.72)';
  rr(x, y, w, h, 10); ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.lineWidth = 1; ctx.stroke();
}
function drawHUD() {
  const pos = playerPosition();
  // left: lap + times
  panel(12, 12, 218, 86);
  ctx.fillStyle = '#ffd23e';
  ctx.font = 'bold 30px sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  ctx.fillText('LAP ' + Math.min(player.lap, TOTAL_LAPS) + '/' + TOTAL_LAPS, 26, 46);
  ctx.fillStyle = '#ffffff';
  ctx.font = '16px sans-serif';
  ctx.fillText('TIME  ' + fmtTime(raceTime), 26, 72);
  ctx.fillStyle = '#9fb4c8';
  ctx.fillText('BEST  ' + fmtTime(player.bestLap), 26, 92);
  // centre: position
  panel(W / 2 - 70, 12, 140, 64);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 34px sans-serif'; ctx.textAlign = 'center';
  ctx.fillText(ordinal(pos), W / 2, 50);
  ctx.fillStyle = '#9fb4c8';
  ctx.font = '13px sans-serif';
  ctx.fillText('of 4 racers', W / 2, 68);
  // right: speed
  panel(W - 212, 12, 200, 86);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 44px sans-serif'; ctx.textAlign = 'right';
  ctx.fillText(String(Math.round(Math.abs(player.speed) * 0.36)), W - 66, 58);
  ctx.fillStyle = '#ffd23e';
  ctx.font = 'bold 16px sans-serif';
  ctx.fillText('km/h', W - 26, 58);
  ctx.fillStyle = '#9fb4c8';
  ctx.font = '13px sans-serif';
  ctx.fillText(player.onTrack ? 'ON TRACK' : 'OFF TRACK — GRASS', W - 26, 82);
  // throttle bar
  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  ctx.fillRect(W - 186, 88, 160, 5);
  ctx.fillStyle = '#27a35c';
  ctx.fillRect(W - 186, 88, 160 * clamp(Math.abs(player.speed) / MAX_SPEED, 0, 1), 5);
  // minimap
  const mw = 220, mh = 132, mx = W - mw - 12, my = H - mh - 12;
  panel(mx - 6, my - 6, mw + 12, mh + 12);
  const sc = Math.min(mw / 2600, mh / 1700);
  const ox = mx + (mw - 2600 * sc) / 2, oy = my + (mh - 1700 * sc) / 2;
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let i = 0; i <= NPTS; i++) {
    const p = PTS[i % NPTS];
    const px = ox + p.x * sc, py = oy + p.y * sc;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.closePath(); ctx.stroke();
  for (const c of cars) {
    ctx.fillStyle = c.color;
    ctx.beginPath();
    ctx.arc(ox + c.x * sc, oy + c.y * sc, c.isPlayer ? 5 : 4, 0, TAU);
    ctx.fill();
    if (c.isPlayer) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke(); }
  }
  ctx.fillStyle = '#ffffff';
  ctx.font = '11px sans-serif'; ctx.textAlign = 'left';
  ctx.fillText('EMBER RIDGE — 3 LAPS', mx, my - 12 + 0);
  // bottom-left: buttons + hints
  btnRects = [];
  const labels = [
    { id: 'pause', g: raceState === 'paused' ? '▶' : '⏸' },
    { id: 'sound', g: muted ? '🔇' : '🔊' },
    { id: 'restart', g: '↺' },
  ];
  labels.forEach((b, i) => {
    const bx = 12 + i * 46, by = H - 48;
    panel(bx, by, 38, 38);
    ctx.fillStyle = '#ffffff';
    ctx.font = '17px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(b.g, bx + 19, by + 20);
    btnRects.push({ id: b.id, x: bx, y: by, w: 38, h: 38 });
  });
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.font = '13px sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  ctx.fillText('Arrows / WASD drive · Space brake · hold mouse to steer · R restart · P pause', 158, H - 24);
  // countdown / flash messages
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  if (raceState === 'countdown') {
    ctx.fillStyle = 'rgba(10,14,18,0.55)';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#ffd23e';
    ctx.font = 'bold 120px sans-serif';
    ctx.fillText(String(Math.max(1, countdownShown)), W / 2, H / 2 - 10);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 26px sans-serif';
    ctx.fillText('EMBER RIDGE RUSH — 3 LAPS', W / 2, H / 2 + 80);
    // lights
    for (let i = 0; i < 3; i++) {
      ctx.fillStyle = i < countdownShown ? '#e23b3b' : 'rgba(255,255,255,0.25)';
      ctx.beginPath(); ctx.arc(W / 2 - 56 + i * 56, H / 2 - 110, 16, 0, TAU); ctx.fill();
    }
  } else if (flashMsg && nowSec < flashUntil) {
    ctx.fillStyle = raceState === 'finished' ? '#ffd23e' : '#ffffff';
    ctx.font = 'bold 64px sans-serif';
    ctx.globalAlpha = clamp((flashUntil - nowSec) / 0.5, 0.25, 1);
    ctx.fillText(flashMsg, W / 2, H / 2 - 60);
    ctx.globalAlpha = 1;
  }
  if (raceState === 'finished') {
    ctx.fillStyle = 'rgba(10,14,18,0.62)';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#ffd23e';
    ctx.font = 'bold 72px sans-serif';
    ctx.fillText('FINISH!', W / 2, H / 2 - 60);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 30px sans-serif';
    ctx.fillText(ordinal(pos) + ' place  ·  ' + fmtTime(player.finishTime || raceTime), W / 2, H / 2 + 6);
    ctx.font = '20px sans-serif';
    ctx.fillStyle = '#cfe0ee';
    ctx.fillText('Best lap ' + fmtTime(player.bestLap) + '   ·   press R to race again', W / 2, H / 2 + 48);
  } else if (raceState === 'paused') {
    ctx.fillStyle = 'rgba(10,14,18,0.6)';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 54px sans-serif';
    ctx.fillText('PAUSED', W / 2, H / 2 - 10);
    ctx.font = '20px sans-serif';
    ctx.fillText('press P to resume', W / 2, H / 2 + 36);
  }
}
function render() {
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.save();
  ctx.translate(-Math.round(cam.x), -Math.round(cam.y));
  drawWorld();
  ctx.restore();
  drawHUD();
}

// ---------------------------------------------------------------- main loop
let lastT = performance.now();
function frame(t) {
  const dt = Math.min(0.05, (t - lastT) / 1000 || 0.016);
  lastT = t;
  if (!shotMode) update(dt);
  render();
  requestAnimationFrame(frame);
}

// Boot: ?shot=1|2|3 renders a frozen preset for screenshots; otherwise race.
const params = new URLSearchParams(window.location.search);
const shot = parseInt(params.get('shot') || '0', 10);
if (shot >= 1 && shot <= 3) {
  applyShot(shot);
} else {
  resetRace();
}
requestAnimationFrame(frame);
})();
