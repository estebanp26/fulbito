import {
  MODES,
  formation,
  keyboardAxes,
  tackleContact,
  defaultShape,
  presetPositions,
  movePosition,
  assignControllers,
} from './rules.mjs';
import {
  RADIUS,
  STEP,
  clamp,
  distance,
  createBall,
  kick,
  ballStep,
  dribbleBall,
} from './physics.mjs';
import { computeTeamAI } from './ai.mjs';
import { createRemoteBridge } from './remote.mjs';

const el = (id) => document.getElementById(id);
const canvas = el('pitch');
const ctx = canvas.getContext('2d');
const palette = ['#62dcff', '#ff9f63'];
const dark = ['#155777', '#8f412d'];
const padColors = ['#dafa64', '#fff2a5', '#eeabff', '#a1ffb8', '#d1afff', '#ffffff'];

const keys = new Set();
const keyboard = { id: 'keyboard', side: 0, x: 0, z: 0, pass: 0, shot: 0, change: 0, tackle: 0, held: false };
let kbMode = 'auto'; // 'auto' | '0' | '1' | 'off'
let kbEngaged = false;

const remotePads = new Map();
const controls = new Map();
const lastPasserBySide = { 0: null, 1: null };

let phase = 'intro';
let mode = 3;
let pitch = MODES[mode].field;
let restart = null;
let remaining = 180;
let freeze = 0;
let score = [0, 0];
let players = [];
let ball;
let width = 0;
let height = 0;
let lastSyncMs = 0;

const lineup = el('lineup');
const board = el('board');
const shapeSelect = el('shape');
const lineupSides = [...document.querySelectorAll('[data-lineup-side]')];
const pauseModal = el('pause-modal');
const storageKey = 'toque-local-lineups-v1';
let savedLineups = {};
let lineupSide = 0;

try {
  const saved = JSON.parse(localStorage.getItem(storageKey));
  if (saved && typeof saved === 'object' && !Array.isArray(saved)) savedLineups = saved;
} catch {
  /* El editor sigue funcionando sin almacenamiento local. */
}

function lineupKey(side) {
  return mode + ':' + side;
}

function currentLineup(side) {
  const saved = savedLineups[lineupKey(side)];
  if (
    saved &&
    Object.hasOwn(MODES[mode].shapes, saved.shape) &&
    Array.isArray(saved.positions) &&
    saved.positions.length === mode &&
    saved.positions.every((p) => p && Number.isFinite(p.depth) && Number.isFinite(p.lane))
  ) {
    return saved;
  }
  const shape = defaultShape(mode);
  return { shape, positions: presetPositions(mode, shape) };
}

function saveLineup(value) {
  savedLineups[lineupKey(lineupSide)] = value;
  try {
    localStorage.setItem(storageKey, JSON.stringify(savedLineups));
  } catch {
    /* Los cambios siguen aplicando en la sesión. */
  }
  reset();
}

function placeMarker(marker, point) {
  marker.style.left = 50 + point.lane * 43 + '%';
  marker.style.top = 7 + point.depth * 86 + '%';
}

function updatePosition(marker, index, target) {
  const current = currentLineup(lineupSide);
  const positions = movePosition(current.positions, index, target);
  if (positions === current.positions) return;
  saveLineup({ ...current, positions });
  placeMarker(marker, positions[index]);
}

function renderLineup() {
  const current = currentLineup(lineupSide);
  for (const button of lineupSides) {
    button.setAttribute('aria-pressed', Number(button.dataset.lineupSide) === lineupSide);
  }
  board.dataset.team = lineupSide;
  shapeSelect.replaceChildren(...Object.keys(MODES[mode].shapes).map((shape) => new Option(shape, shape)));
  shapeSelect.value = current.shape;
  board.replaceChildren(
    ...current.positions.map((point, index) => {
      const marker = document.createElement('button');
      const keeper = mode > 1 && index === 0;
      marker.type = 'button';
      marker.className = 'lineup-player';
      marker.textContent = keeper ? 'P' : String(index + 1);
      marker.setAttribute('aria-label', keeper ? 'Portero' : 'Futbolista ' + (index + 1));
      placeMarker(marker, point);
      marker.onpointerdown = (event) => {
        if (event.button === 0) marker.setPointerCapture(event.pointerId);
      };
      marker.onpointermove = (event) => {
        if (!marker.hasPointerCapture(event.pointerId)) return;
        const rect = board.getBoundingClientRect();
        updatePosition(marker, index, {
          lane: (((event.clientX - rect.left) / rect.width) * 100 - 50) / 43,
          depth: (((event.clientY - rect.top) / rect.height) * 100 - 7) / 86,
        });
      };
      marker.onkeydown = (event) => {
        const step = { ArrowUp: [-0.045, 0], ArrowDown: [0.045, 0], ArrowLeft: [0, -0.075], ArrowRight: [0, 0.075] }[
          event.key
        ];
        if (!step) return;
        event.preventDefault();
        const p = currentLineup(lineupSide).positions[index];
        updatePosition(marker, index, { depth: p.depth + step[0], lane: p.lane + step[1] });
      };
      return marker;
    })
  );
}

el('lineups').onclick = () => {
  renderLineup();
  lineup.showModal();
};
el('lineup-close').onclick = el('lineup-done').onclick = () => lineup.close();
for (const button of lineupSides) {
  button.onclick = () => {
    lineupSide = Number(button.dataset.lineupSide);
    renderLineup();
  };
}
function applyShape() {
  const shape = shapeSelect.value;
  saveLineup({ shape, positions: presetPositions(mode, shape) });
  renderLineup();
}
shapeSelect.onchange = el('lineup-reset').onclick = applyShape;

function reset(kickoff = 0) {
  players = [0, 1].flatMap((side) =>
    formation(mode, side, currentLineup(side).positions).map((spot, i) => ({
      id: side * mode + i,
      number: i + 1,
      side,
      ...spot,
      homeX: spot.x,
      homeZ: spot.z,
      vx: 0,
      vz: 0,
      angle: side ? Math.PI : 0,
      gait: 0,
      kick: 0,
      cooldown: 0,
      tackle: 0,
      tackleCooldown: 0,
    }))
  );
  restart = null;
  ball = createBall();
  if (phase !== 'intro') {
    const taker = players.filter((p) => p.side === kickoff).at(-1);
    taker.x = kickoff ? 0.8 : -0.8;
    taker.z = 0;
  }
  for (const state of controls.values()) state.player = null;
  lastPasserBySide[0] = null;
  lastPasserBySide[1] = null;
}
reset();

function setNotice(message) {
  el('notice').textContent = message;
  el('notice').hidden = !message;
}

let previousScore = '';
function formatClock(sec) {
  const time = Math.max(0, Math.ceil(sec));
  return String(Math.floor(time / 60)).padStart(2, '0') + ':' + String(time % 60).padStart(2, '0');
}

function updateScore() {
  const signature = score.join(':') + ':' + Math.ceil(remaining);
  if (signature === previousScore) return;
  previousScore = signature;
  el('home-score').textContent = score[0];
  el('away-score').textContent = score[1];
  el('clock').textContent = formatClock(remaining);
}

function updateKbButton() {
  const btn = el('kb-side');
  if (!btn) return;
  if (kbMode === 'off') {
    btn.textContent = 'Teclado: Off';
  } else if (kbMode === '0') {
    btn.textContent = 'Teclado: Azul';
  } else if (kbMode === '1') {
    btn.textContent = 'Teclado: Naranja';
  } else {
    btn.textContent = remotePads.size > 0 ? 'Teclado: Auto' : 'Teclado: Azul';
  }
}

el('kb-side').onclick = () => {
  const order = ['auto', '0', '1', 'off'];
  kbMode = order[(order.indexOf(kbMode) + 1) % order.length];
  if (kbMode === '0' || kbMode === '1') {
    keyboard.side = Number(kbMode);
    kbEngaged = true;
  } else if (kbMode === 'off') {
    kbEngaged = false;
  }
  updateKbButton();
};

const remote = createRemoteBridge({
  onPresence(padsList) {
    const nextIds = new Set(padsList.map((p) => p.id));
    for (const id of remotePads.keys()) {
      if (!nextIds.has(id)) remotePads.delete(id);
    }
    for (const p of padsList) {
      const existing = remotePads.get(p.id);
      if (existing) {
        existing.side = p.side === 1 ? 1 : 0;
        existing.slot = p.slot;
      } else {
        remotePads.set(p.id, {
          id: p.id,
          slot: p.slot,
          side: p.side === 1 ? 1 : 0,
          x: 0,
          z: 0,
          held: false,
          pass: 0,
          shot: 0,
          change: 0,
          tackle: 0,
        });
      }
    }
    el('controls').hidden = remotePads.size > 0 && kbMode === 'off';
    updateKbButton();
  },
  onSide({ id, side }) {
    const pad = remotePads.get(id);
    if (pad) pad.side = side === 1 ? 1 : 0;
  },
  onAxis({ id, x, z }) {
    const pad = remotePads.get(id);
    if (!pad) return;
    pad.x = clamp(Number(x) || 0, -1, 1);
    pad.z = clamp(Number(z) || 0, -1, 1);
  },
  onButton({ id, b, p }) {
    if (b === 'PAUSE' && p) {
      if (phase === 'playing' || phase === 'paused') togglePause();
      return;
    }
    const pad = remotePads.get(id);
    if (!pad) return;
    if (b === 'PASS' && p && phase === 'playing') pad.pass++;
    if (b === 'CHANGE' && p && phase === 'playing') pad.change++;
    if (b === 'TACKLE' && p && phase === 'playing') pad.tackle++;
    if (b === 'SHOT') {
      if (p && phase === 'playing') {
        pad.held = true;
      } else {
        if (pad.held && phase === 'playing') pad.shot++;
        pad.held = false;
      }
    }
  },
  onPadDisconnected({ id }) {
    remotePads.delete(id);
    el('controls').hidden = false;
    updateKbButton();
  },
});

el('room').onclick = () => remote.togglePanel();

function start() {
  phase = 'playing';
  remaining = 180;
  freeze = 0;
  score = [0, 0];
  kbEngaged = remotePads.size === 0 || kbMode === '0' || kbMode === '1';
  reset();
  updateScore();
  setNotice('');
  pauseModal.hidden = true;
  el('intro').hidden = true;
  el('pause').hidden = false;
  el('menu').hidden = false;
  el('pause').textContent = 'Pausa (Esc)';
  remote.setMatchActive(true);
}

function goToMenu() {
  phase = 'intro';
  score = [0, 0];
  remaining = 180;
  freeze = 0;
  keys.clear();
  keyboard.held = false;
  reset();
  updateScore();
  setNotice('');
  pauseModal.hidden = true;
  el('intro').hidden = false;
  el('menu').hidden = el('pause').hidden = true;
  remote.setMatchActive(false);
}

function togglePause(forcePaused) {
  if (phase === 'ended') {
    start();
    return;
  }
  if (phase !== 'playing' && phase !== 'paused') return;
  const nextPaused = typeof forcePaused === 'boolean' ? forcePaused : phase === 'playing';
  phase = nextPaused ? 'paused' : 'playing';
  keys.clear();
  keyboard.held = false;
  pauseModal.hidden = !nextPaused;
  el('pause').textContent = nextPaused ? 'Continuar (Esc)' : 'Pausa (Esc)';
  setNotice('');
  if (!nextPaused) remote.hidePanel();
}

el('start').onclick = start;
const formats = [...document.querySelectorAll('[data-mode]')];
for (const button of formats) {
  button.onclick = () => {
    mode = Number(button.dataset.mode);
    pitch = MODES[mode].field;
    for (const option of formats) option.setAttribute('aria-pressed', option === button);
    el('start').textContent = 'Jugar ' + mode + 'v' + mode;
    reset();
  };
}
el('menu').onclick = goToMenu;
el('pause').onclick = () => togglePause();
el('pause-resume').onclick = () => togglePause(false);
el('pause-restart').onclick = start;
el('pause-qr').onclick = () => remote.showPanel();
el('pause-menu').onclick = goToMenu;

const gameKeys = new Set(['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'j', 'k', 'l', ' ']);
window.addEventListener('keydown', (event) => {
  const key = event.key.toLowerCase();

  if (key === 'escape' || (key === 'p' && !event.ctrlKey && !event.metaKey && !event.altKey)) {
    if (lineup.open) return;
    if (phase === 'playing' || phase === 'paused') {
      event.preventDefault();
      togglePause();
    }
    return;
  }

  if (!gameKeys.has(key) || lineup.open || event.ctrlKey || event.metaKey || event.altKey) return;
  event.preventDefault();
  keys.add(key);

  if (kbMode !== 'off') kbEngaged = true;
  if (event.repeat || phase !== 'playing') return;
  if (key === 'j') keyboard.pass++;
  if (key === 'l') keyboard.change++;
  if (key === ' ') keyboard.tackle++;
  if (key === 'k') keyboard.held = true;
});

window.addEventListener('keyup', (event) => {
  const key = event.key.toLowerCase();
  keys.delete(key);
  if (key === 'k' && keyboard.held) {
    keyboard.held = false;
    if (phase === 'playing') keyboard.shot++;
  }
});

window.addEventListener('blur', () => {
  keys.clear();
  keyboard.held = false;
});

function buildInputs() {
  Object.assign(keyboard, keyboardAxes(keys));
  if (kbMode === '0') keyboard.side = 0;
  else if (kbMode === '1') keyboard.side = 1;
  else {
    const bluePads = [...remotePads.values()].filter((p) => p.side === 0).length;
    const orangePads = [...remotePads.values()].filter((p) => p.side === 1).length;
    keyboard.side = bluePads > orangePads && orangePads === 0 ? 1 : 0;
  }

  const pads = [...remotePads.values()];
  const includeKeyboard =
    kbMode !== 'off' && (pads.length === 0 || kbMode === '0' || kbMode === '1' || kbEngaged);
  return includeKeyboard ? [keyboard, ...pads] : pads;
}

function activeControllers(dt) {
  return assignControllers({
    inputs: buildInputs(),
    controls,
    players,
    ball,
    dt,
    lastPasserBySide,
    padColors,
    keyboardId: keyboard.id,
  });
}

let assigned = new Map();

function steer(player, x, z, dt, maxSpeed = 7.6) {
  player.tackleCooldown = Math.max(0, player.tackleCooldown - dt);
  if (player.tackle > 0) {
    x = Math.cos(player.tackleAngle) * 1.25;
    z = Math.sin(player.tackleAngle) * 1.25;
  }
  const magnitude = Math.hypot(x, z);
  const divisor = Math.max(1, magnitude);
  const response = 1 - Math.exp(-dt * (magnitude > 0.06 ? 16 : 20));
  const targetSpeed = player.tackle > 0 ? 9.2 : maxSpeed;
  player.vx += ((x / divisor) * targetSpeed - player.vx) * response;
  player.vz += ((z / divisor) * targetSpeed - player.vz) * response;
  player.x = clamp(player.x + player.vx * dt, -pitch.length / 2 + 0.3, pitch.length / 2 - 0.3);
  player.z = clamp(player.z + player.vz * dt, -pitch.width / 2 + 0.3, pitch.width / 2 - 0.3);
  if (magnitude > 0.065) {
    const desired = Math.atan2(z, x);
    const delta = Math.atan2(Math.sin(desired - player.angle), Math.cos(desired - player.angle));
    player.angle += delta * Math.min(1, dt * 22);
  }
  player.gait += Math.hypot(player.vx, player.vz) * dt * 2.9;
  player.kick = Math.max(0, player.kick - dt);
  player.cooldown = Math.max(0, player.cooldown - dt);
}

function strike(player, input, aiDecision = null) {
  const direction = player.side === 0 ? 1 : -1;
  const goalX = direction * pitch.length / 2;
  let angle = player.angle;
  let speed;
  let lift;
  let passTarget = null;

  if (input.shot) {
    if (aiDecision?.aimAngle !== undefined) {
      angle = aiDecision.aimAngle;
    } else {
      const goalAngle = Math.atan2(-ball.z, goalX - ball.x);
      const delta = Math.atan2(Math.sin(goalAngle - angle), Math.cos(goalAngle - angle));
      if (Math.abs(delta) < 1.32 || !assigned.has(player.id)) angle += delta * 0.72;
    }
    speed = 15 + (input.charge || 0) * 12;
    lift = 1.75 + (input.charge || 0) * 2.1;
  } else {
    let teammate = null;
    if (aiDecision?.passTarget !== undefined && aiDecision.passTarget !== null) {
      teammate = players.find((p) => p.id === aiDecision.passTarget) || null;
    }
    if (!teammate) {
      teammate = players
        .filter((p) => p.side === player.side && p !== player)
        .sort((a, b) => {
          const cost = (p) =>
            distance(p, player) + 4.5 * (1 - Math.cos(Math.atan2(p.z - ball.z, p.x - ball.x) - angle));
          return cost(a) - cost(b);
        })[0];
    }
    if (teammate) {
      angle = Math.atan2(teammate.z + teammate.vz * 0.2 - ball.z, teammate.x + teammate.vx * 0.2 - ball.x);
      passTarget = teammate.id;
    } else if (aiDecision?.aimAngle !== undefined) {
      angle = aiDecision.aimAngle;
    }
    speed = teammate ? clamp(distance(teammate, ball) * 1.35 + 3.8, 9, 23) : 9;
    lift = 0.35;
  }

  if (input.controllerId && !input.shot) {
    lastPasserBySide[player.side] = input.controllerId;
  }

  kick(ball, angle, speed, lift, player.id, {
    side: player.side,
    passTarget,
    inherit: 0.04,
  });
  restart = null;
  player.kick = 0.26;
  player.cooldown = 0.34;
}

function canStrike(player) {
  return !restart || player.side === restart.side;
}

function freeKick(victim, offender) {
  const direction = victim.side === 0 ? 1 : -1;
  ball = createBall();
  ball.x = clamp(victim.x, -pitch.length / 2 + 1.9, pitch.length / 2 - 1.9);
  ball.z = clamp(victim.z, -pitch.width / 2 + 1.9, pitch.width / 2 - 1.9);
  for (const player of players) {
    player.vx = player.vz = player.tackle = 0;
  }
  victim.x = ball.x - direction * 0.8;
  victim.z = ball.z;
  victim.angle = direction > 0 ? 0 : Math.PI;
  offender.x = ball.x + direction * 2.5;
  offender.z = clamp(ball.z + 1.5, -pitch.width / 2 + 0.3, pitch.width / 2 - 0.3);
  offender.x = clamp(offender.x, -pitch.length / 2 + 0.3, pitch.length / 2 - 0.3);
  const taker =
    assigned.has(victim.id)
      ? victim
      : players
          .filter((p) => p.side === victim.side && assigned.has(p.id))
          .sort((a, b) => distance(a, ball) - distance(b, ball))[0] || victim;
  if (taker !== victim) {
    victim.z = clamp(ball.z + 1.55, -pitch.width / 2 + 0.3, pitch.width / 2 - 0.3);
    taker.x = ball.x - direction * 0.8;
    taker.z = ball.z;
    taker.angle = victim.angle;
  }
  taker.cooldown = 0;
  restart = { side: victim.side, taker: taker.id };
  freeze = 1.25;
  setNotice(victim.side === 0 ? 'Falta · Tiro libre para Azul' : 'Falta · Tiro libre para Naranja');
}

function simulate(dt) {
  assigned = activeControllers(dt);
  if (phase !== 'playing') return;
  if (freeze > 0) {
    freeze -= dt;
    if (freeze <= 0) setNotice('');
    return;
  }
  remaining -= dt;
  if (remaining <= 0) {
    remaining = 0;
    phase = 'ended';
    setNotice(score[0] === score[1] ? 'Final · Empate' : score[0] > score[1] ? 'Final · Gana Azul' : 'Final · Gana Naranja');
    el('pause').textContent = 'Revancha';
    updateScore();
    return;
  }

  const aiDecisions = computeTeamAI({ players, ball, pitch, mode, assigned, restart });

  for (const player of players) {
    const input = assigned.get(player.id);
    if (input) {
      if (input.tackle && player.tackleCooldown === 0 && !restart) {
        player.tackle = 0.24;
        player.tackleCooldown = 0.95;
        player.tackleAngle = Math.hypot(input.x, input.z) > 0.12 ? Math.atan2(input.z, input.x) : player.angle;
      }
      steer(player, input.x, input.z, dt);
      const inRange = ball.owner === player.id || (distance(player, ball) < 1.65 && ball.y < 1.1);
      if ((input.shot || input.pass) && player.tackle === 0 && canStrike(player) && inRange && player.cooldown === 0) {
        strike(player, input);
      }
    } else {
      const dec = aiDecisions.get(player.id);
      if (dec) {
        if (dec.wantTackle && player.tackleCooldown === 0 && !restart) {
          player.tackle = 0.24;
          player.tackleCooldown = 0.95;
          player.tackleAngle = dec.aimAngle ?? player.angle;
        }
        const dx = dec.targetX - player.x;
        const dz = dec.targetZ - player.z;
        const dist = Math.hypot(dx, dz);
        const strength = dec.moveStrength ?? 0.85;
        const moveFactor = dist < 0.35 ? dist / 0.35 : 1;
        const sx = dist > 0.02 ? (dx / dist) * strength * moveFactor : 0;
        const sz = dist > 0.02 ? (dz / dist) * strength * moveFactor : 0;
        steer(player, sx, sz, dt, 7.35);

        const canReachBall = ball.owner === player.id || (distance(player, ball) < 1.18 && ball.y < 0.85);
        if (
          (dec.wantShot || dec.wantPass) &&
          player.tackle === 0 &&
          canStrike(player) &&
          canReachBall &&
          player.cooldown === 0
        ) {
          strike(
            player,
            { shot: dec.wantShot, pass: dec.wantPass, charge: dec.shotCharge || 0.3 },
            dec
          );
        }
      } else {
        steer(player, 0, 0, dt);
      }
    }

    if (player.tackle <= 0) continue;
    player.tackle = Math.max(0, player.tackle - dt);
    const contact = tackleContact(player, players, ball);
    if (!contact) continue;
    player.tackle = 0;
    if (contact.kind === 'foul') {
      freeKick(contact.opponent, player);
      return;
    }
    if (ball.owner !== null && ball.owner !== player.id) {
      const prevOwner = players.find((p) => p.id === ball.owner);
      if (prevOwner) prevOwner.cooldown = 0.55;
    }
    kick(ball, player.tackleAngle, 6.4, 0.3, player.id, { side: player.side, inherit: 0.08 });
    player.cooldown = 0.28;
  }

  if (restart) {
    for (const p of players) {
      if (p.side === restart.side) continue;
      const gap = distance(p, ball);
      if (gap >= 2.25) continue;
      const angle = gap > 0.01 ? Math.atan2(p.z - ball.z, p.x - ball.x) : p.angle;
      p.x = clamp(ball.x + Math.cos(angle) * 2.25, -pitch.length / 2 + 0.3, pitch.length / 2 - 0.3);
      p.z = clamp(ball.z + Math.sin(angle) * 2.25, -pitch.width / 2 + 0.3, pitch.width / 2 - 0.3);
    }
    updateScore();
    return;
  }

  for (let i = 0; i < players.length; i++) {
    for (let j = i + 1; j < players.length; j++) {
      const a = players[i];
      const b = players[j];
      const gap = distance(a, b);
      if (gap > 0.001 && gap < 0.83) {
        const amount = ((0.83 - gap) / gap) * 0.5;
        const x = (a.x - b.x) * amount;
        const z = (a.z - b.z) * amount;
        a.x += x;
        a.z += z;
        b.x -= x;
        b.z -= z;
      }
    }
  }

  let goal = null;
  const prevOwnerId = ball.owner;

  if (ball.owner !== null) {
    let carrier = players.find((p) => p.id === ball.owner) || null;
    if (!carrier || carrier.tackle > 0 || carrier.cooldown > 0) {
      ball.owner = null;
      carrier = null;
    } else {
      // Check standing challenge / dispossession by nearby opponent
      const stealer = players
        .filter((opp) => opp.side !== carrier.side && opp.cooldown === 0 && opp.tackle === 0)
        .find((opp) => {
          const dBall = distance(opp, ball);
          const dCarrier = distance(opp, carrier);
          const inFront =
            (opp.x - carrier.x) * Math.cos(carrier.angle) + (opp.z - carrier.z) * Math.sin(carrier.angle) > 0.15;
          return dBall < 0.62 || (dCarrier < 0.68 && inFront);
        });

      if (stealer) {
        carrier.cooldown = 0.42;
        carrier = stealer;
        ball.owner = stealer.id;
        ball.last = stealer.id;
        ball.lastSide = stealer.side;
        ball.passTarget = null;
      }

      goal = dribbleBall(ball, carrier, dt, pitch);
    }
  }

  if (ball.owner === null) {
    goal = ballStep(ball, dt, pitch);
    if (!goal) {
      for (const p of [...players].sort((a, b) => distance(a, ball) - distance(b, ball))) {
        if (ball.y > 0.85 || distance(p, ball) >= 0.94 || p.cooldown > 0 || p.tackle > 0) continue;
        const speed = Math.hypot(ball.vx, ball.vz);
        const friendlyPass = ball.lastSide === p.side && ball.last !== p.id;
        if ((friendlyPass && speed <= 24) || speed <= 13.5 || (p.keeper && speed <= 18.5)) {
          ball.owner = p.id;
          ball.last = p.id;
          ball.lastSide = p.side;
          ball.passTarget = null;
          ball.vx = p.vx;
          ball.vz = p.vz;
          ball.vy = 0;
          ball.y = RADIUS;
          if (p.keeper && speed > 9) p.cooldown = 0.22;
        } else {
          const gap = Math.max(0.001, distance(p, ball));
          const nx = (ball.x - p.x) / gap;
          const nz = (ball.z - p.z) / gap;
          const hit = (ball.vx - p.vx) * nx + (ball.vz - p.vz) * nz;
          if (hit < 0) {
            ball.vx = (ball.vx - hit * 1.45 * nx) * 0.55;
            ball.vz = (ball.vz - hit * 1.45 * nz) * 0.55;
          }
          ball.last = p.id;
          ball.lastSide = p.side;
          ball.passTarget = null;
          p.cooldown = 0.2;
        }
        break;
      }
    }
  }

  if (ball.owner !== prevOwnerId && ball.owner !== null) {
    assigned = activeControllers(0);
  }

  if (goal) {
    const side = goal === 'home' ? 0 : 1;
    score[side]++;
    setNotice(side === 0 ? '¡Gol de Azul!' : '¡Gol de Naranja!');
    reset(1 - side);
    freeze = 1.15;
  }
  updateScore();
}

function syncPadMetadata(now) {
  if (remotePads.size === 0 || now - lastSyncMs < 180) return;
  lastSyncMs = now;
  const scoreText = `${score[0]} - ${score[1]} · ${formatClock(remaining)}`;
  const payload = [];
  for (const pad of remotePads.values()) {
    const state = controls.get(pad.id);
    const p = state?.player !== null && state?.player !== undefined ? players.find((pl) => pl.id === state.player) : null;
    payload.push({
      id: pad.id,
      playerNumber: p ? (p.keeper ? 'POR' : p.number) : null,
      hasBall: Boolean(p && ball.owner === p.id),
      scoreText,
      phase,
    });
  }
  remote.syncPads(payload);
}

const cos = 0.78;
const sin = 0.626;
let cameraX = 0;
let cameraScale = 1;
let cameraDepth = 41;

function project(x, y, z) {
  const depth = cameraDepth + z * cos - y * sin;
  const scale = cameraScale / depth;
  return { x: width * 0.5 + (x - cameraX) * scale, y: height * 0.52 - (y * cos + z * sin) * scale, scale };
}

function path(vertices, fill, stroke, lineWidth = 1) {
  ctx.beginPath();
  for (const [i, v] of vertices.entries()) {
    const p = project(...v);
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  }
  if (fill) {
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    ctx.lineWidth = lineWidth;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }
}

function rectangle(x, z, x2, z2, color, stroke) {
  path(
    [
      [x, 0, z],
      [x2, 0, z],
      [x2, 0, z2],
      [x, 0, z2],
      [x, 0, z],
    ],
    color,
    stroke,
    1.35
  );
}

function ellipse(x, y, rx, ry, color, stroke) {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  if (color) {
    ctx.fillStyle = color;
    ctx.fill();
  }
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }
}

function line(a, b, color, size) {
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.strokeStyle = color;
  ctx.lineWidth = size;
  ctx.lineCap = 'round';
  ctx.stroke();
}

function field() {
  const sky = ctx.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, '#07120f');
  sky.addColorStop(0.52, '#1c3228');
  sky.addColorStop(1, '#070d0b');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);
  const L = pitch.length / 2;
  const W = pitch.width / 2;
  const scenery = Math.max(1, W / 11);
  for (let row = 9; row >= 0; row--) {
    const z = W + 3 + row * 1.1 * scenery;
    const y = row * 0.63 * scenery;
    path(
      [
        [-L - 13, y, z],
        [L + 13, y, z],
        [L + 13, y + 0.52, z + 0.84],
        [-L - 13, y + 0.52, z + 0.84],
      ],
      row % 2 ? '#1a2a26' : '#263731'
    );
    for (let i = 0; i < 68; i++) {
      if ((i * 7 + row * 11) % 13 < 4) continue;
      const p = project(-L - 11 + (i * (2 * L + 22)) / 68, y + 0.45, z);
      ellipse(
        p.x,
        p.y,
        Math.max(0.55, p.scale * 0.085),
        Math.max(0.6, p.scale * 0.097),
        ['#60827a', '#435c53', '#bac7ac', '#8a785e'][(i * 13 + row) % 4]
      );
    }
  }
  rectangle(-L - 6, -W - 4, L + 6, W + 3, '#243c34');
  rectangle(-L - 3, -W - 2, L + 3, W + 2, '#1d583c');
  for (let i = 0; i < 10; i++) {
    const x = -L + (i * 2 * L) / 10;
    rectangle(x, -W, x + (2 * L) / 10, W, i % 2 ? '#287e53' : '#2e8959');
  }
  for (let i = 0; i < 230; i++) {
    const x = ((i * 13.724) % (2 * L)) - L;
    const z = ((i * 7.953) % (2 * W)) - W;
    const p = project(x, 0, z);
    ctx.fillStyle = i % 2 ? '#e2ffe710' : '#061a1618';
    ctx.fillRect(p.x, p.y, Math.max(0.8, p.scale * 0.1), 1);
  }
  const white = '#e4f6def0';
  rectangle(-L, -W, L, W, null, white);
  path(
    [
      [0, 0, -W],
      [0, 0, W],
    ],
    null,
    white,
    1.6
  );
  const circle = Array.from({ length: 49 }, (_, i) => {
    const t = (i / 48) * Math.PI * 2;
    return [Math.cos(t) * Math.max(2.25, L * 0.15), 0, Math.sin(t) * Math.max(2.25, L * 0.15)];
  });
  path(circle, null, white, 1.5);
  const center = project(0, 0, 0);
  ellipse(center.x, center.y, center.scale * 0.105, center.scale * 0.07, white);
  for (const dir of [-1, 1]) {
    rectangle(dir * L, -pitch.goal * 0.85, dir * (L - L * 0.29), pitch.goal * 0.85, null, white);
    rectangle(dir * L, -pitch.goal * 0.6, dir * (L - L * 0.12), pitch.goal * 0.6, null, white);
    const dot = project(dir * (L - L * 0.22), 0, 0);
    ellipse(dot.x, dot.y, dot.scale * 0.1, dot.scale * 0.075, white);
  }
  for (let i = 0; i < 8; i++) {
    const x = -L - 4 + (i * (L + 4)) / 4;
    path(
      [
        [x, 0, W + 1.5],
        [x + (L + 4) / 4 - 0.15, 0, W + 1.5],
        [x + (L + 4) / 4 - 0.15, 0.75, W + 1.5],
        [x, 0.75, W + 1.5],
      ],
      i % 2 ? '#a8c34a' : '#162823'
    );
  }
}

function goal(dir) {
  const x = dir * pitch.length / 2;
  const back = x + dir * 1.56;
  const w = pitch.goal / 2;
  const h = pitch.bar;
  const mesh = '#e5f3e753';
  path(
    [
      [x, 0, -w],
      [back, 0, -w],
      [back, 0, w],
      [x, 0, w],
    ],
    '#0b241f40'
  );
  for (let j = 0; j <= 10; j++) {
    const z = -w + (j * w) / 5;
    path(
      [
        [back, 0, z],
        [back, h * 0.68, z],
        [x, h, z],
      ],
      null,
      mesh,
      0.7
    );
  }
  for (let j = 0; j <= 5; j++) {
    const f = j / 5;
    path(
      [
        [back, h * 0.68 * f, -w],
        [back, h * 0.68 * f, w],
      ],
      null,
      mesh,
      0.8
    );
    for (const z of [-w, w])
      path(
        [
          [x, h * f, z],
          [back, h * 0.68 * f, z],
        ],
        null,
        mesh,
        0.8
      );
  }
  path(
    [
      [x, 0, -w],
      [x, h, -w],
      [x, h, w],
      [x, 0, w],
    ],
    null,
    '#edf8f4',
    2.4
  );
  path(
    [
      [x, 0, -w],
      [back, 0, -w],
      [back, 0, w],
      [x, 0, w],
    ],
    null,
    '#b5d6cd',
    1.1
  );
}

function renderPlayer(p) {
  const base = project(p.x, 0, p.z);
  const selection = assigned.get(p.id);
  const s = base.scale;
  ellipse(base.x + s * 0.21, base.y + s * 0.13, s * 0.62, s * 0.27, '#01170f58');
  if (selection) {
    ellipse(base.x, base.y, s * 0.57, s * 0.27, '#05181265', selection.color);
    if (selection.charge > 0) {
      ctx.fillStyle = '#051812';
      ctx.fillRect(base.x - s * 0.55, base.y + s * 0.47, s * 1.1, 4);
      ctx.fillStyle = selection.color;
      ctx.fillRect(base.x - s * 0.55, base.y + s * 0.47, (s * 1.1 * selection.charge) / 0.75, 4);
    }
  }
  const running = clamp(Math.hypot(p.vx, p.vz) / 7.6, 0, 1);
  const dx = Math.cos(p.angle);
  const dz = Math.sin(p.angle);
  const joint = (side, y, forward) => project(p.x - dz * side + dx * forward, y, p.z + dx * side + dz * forward);
  const sliding = p.tackle > 0;
  const bob = sliding ? -0.4 : Math.abs(Math.sin(p.gait)) * 0.11 * running;
  const skin = ['#be7f57', '#915631', '#d4a674'][p.id % 3];
  for (const side of [-1, 1]) {
    const stride =
      sliding ? 0.68 : Math.sin(p.gait) * side * 0.46 * running + (side === 1 ? Math.sin((p.kick / 0.26) * Math.PI) * 0.75 : 0);
    const hip = joint(side * 0.22, 0.87 + bob, 0);
    const knee = joint(side * 0.22, 0.43 + Math.max(0, stride) * 0.17, stride * 0.48);
    const toe = joint(side * 0.25, 0.11 + Math.max(0, -stride) * 0.28, stride);
    line(hip, knee, dark[p.side], s * 0.24);
    line(knee, toe, '#e0f1df', s * 0.15);
    line(toe, { x: toe.x + dx * s * 0.155, y: toe.y - dz * s * 0.07 }, '#102124', s * 0.14);
  }
  const top = joint(0, 1.42 + bob, 0.11 * running);
  const bottom = joint(0, 0.88 + bob, 0);
  for (const side of [-1, 1]) {
    const shoulder = joint(side * 0.34, 1.42 + bob, 0);
    const forearm = joint(side * 0.44, 1.08 + bob, Math.sin(p.gait) * side * 0.19 * running);
    line(shoulder, forearm, skin, s * 0.15);
    const sleeve = joint(side * 0.38, 1.28 + bob, 0);
    line(shoulder, sleeve, palette[p.side], s * 0.22);
  }
  line(top, bottom, palette[p.side], s * 0.6);
  line({ x: top.x, y: top.y + s * 0.12 }, { x: top.x, y: bottom.y - s * 0.08 }, '#ffffff32', s * 0.1);
  const head = joint(0, 1.77 + bob, 0.13 * running);
  ellipse(head.x, head.y, s * 0.207, s * 0.236, skin);
  ellipse(head.x - s * 0.023, head.y - s * 0.126, s * 0.19, s * 0.095, '#221e1b');
  if (selection) {
    ctx.beginPath();
    ctx.moveTo(head.x, head.y - s * 0.42);
    ctx.lineTo(head.x - 5, head.y - s * 0.42 - 7);
    ctx.lineTo(head.x + 5, head.y - s * 0.42 - 7);
    ctx.closePath();
    ctx.fillStyle = selection.color;
    ctx.fill();
  }
}

function renderBall() {
  const p = project(ball.x, ball.y, ball.z);
  const shadow = project(ball.x, 0, ball.z);
  ellipse(shadow.x, shadow.y, shadow.scale * 0.3, shadow.scale * 0.14, '#07160c80');
  const radius = Math.max(3, p.scale * RADIUS);
  const material = ctx.createRadialGradient(p.x - radius * 0.34, p.y - radius * 0.4, 0, p.x, p.y, radius);
  material.addColorStop(0, '#fffdec');
  material.addColorStop(0.68, '#e8f3e7');
  material.addColorStop(1, '#889d98');
  ellipse(p.x, p.y, radius, radius, material, '#213b30');
  const t = (ball.x + ball.z) * 1.3;
  ellipse(p.x + Math.cos(t) * radius * 0.35, p.y + Math.sin(t) * radius * 0.34, radius * 0.27, radius * 0.2, '#344b43');
}

function render() {
  const rect = canvas.getBoundingClientRect();
  width = rect.width;
  height = rect.height;
  const ratio = Math.min(devicePixelRatio || 1, 2);
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
  }
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  const pan = pitch.length * 0.05;
  cameraX += ((phase === 'intro' ? -pan * 0.8 : clamp(ball.x * 0.105, -pan, pan)) - cameraX) * 0.1;
  cameraDepth = (41 * pitch.length) / 34;
  cameraScale = Math.min(width * 0.89, height * 1.56);
  field();
  goal(-1);
  goal(1);
  const objects = players.map((p) => ({ z: p.z, paint: () => renderPlayer(p) }));
  objects.push({ z: ball.z, paint: renderBall });
  objects.sort((a, b) => b.z - a.z);
  for (const object of objects) object.paint();
  const shade = ctx.createLinearGradient(0, 0, 0, height);
  shade.addColorStop(0, '#060e0e53');
  shade.addColorStop(0.4, '#060e0e00');
  shade.addColorStop(0.78, '#060e0e00');
  shade.addColorStop(1, '#060e0e75');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, width, height);
}

let last = performance.now();
let accumulator = 0;

function frame(now) {
  accumulator += Math.min(0.05, (now - last) / 1000);
  last = now;
  while (accumulator >= STEP) {
    simulate(STEP);
    accumulator -= STEP;
  }
  syncPadMetadata(now);
  render();
  requestAnimationFrame(frame);
}

updateKbButton();
requestAnimationFrame(frame);
