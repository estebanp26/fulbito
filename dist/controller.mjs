const params = new URLSearchParams(location.search);
const room = (params.get('mando') || params.get('room') || 'DEFAULT').toUpperCase();
const padId =
  sessionStorage.getItem('toque-pad-id') ||
  Array.from(crypto.getRandomValues(new Uint8Array(10)), (n) => n.toString(16).padStart(2, '0')).join('');
sessionStorage.setItem('toque-pad-id', padId);

const WS_URL = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host;

const led = document.getElementById('status-led');
const statusEl = document.getElementById('connection');
const slotText = document.getElementById('pad-slot-text');
const playerTag = document.getElementById('pad-player-tag');
const scorePill = document.getElementById('pad-score-pill');
const overlay = document.getElementById('pad-overlay');
const overlaySpin = document.getElementById('pad-overlay-spin');
const overlayTitle = document.getElementById('pad-overlay-title');
const overlayDesc = document.getElementById('pad-overlay-desc');

const stick = document.getElementById('stick');
const knob = stick.querySelector('i');
const sideButtons = [...document.querySelectorAll('[data-side]')];
const actionMap = new Map([
  ['change', 'CHANGE'],
  ['pass', 'PASS'],
  ['shot', 'SHOT'],
  ['tackle', 'TACKLE'],
  ['pad-pause', 'PAUSE'],
]);

let mySide = Number(sessionStorage.getItem('toque-pad-side') || 0) === 1 ? 1 : 0;
let mySlot = 1;
let ws = null;
let connected = false;
let pcPresent = false;
let roomFull = false;
let wakeLock = null;
let reconnectTimer = null;

let joyPointerId = null;
let lastAxisX = 0;
let lastAxisZ = 0;
const activePointers = new Map();
const pressedBtns = new Set();

async function requestWakeLock() {
  if (!('wakeLock' in navigator) || wakeLock) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => {
      wakeLock = null;
    });
  } catch {
    // Ignore if blocked or unsupported
  }
}

function vibrate(ms = 10) {
  if (navigator.vibrate) {
    try {
      navigator.vibrate(ms);
    } catch {
      // Ignore
    }
  }
}

function sendJson(payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function applySideVisuals(side) {
  mySide = side === 1 ? 1 : 0;
  try {
    sessionStorage.setItem('toque-pad-side', String(mySide));
  } catch {
    // Ignore
  }
  for (const btn of sideButtons) {
    btn.setAttribute('aria-pressed', String(Number(btn.dataset.side) === mySide));
  }
  document.body.dataset.team = String(mySide);
}

function setStatus() {
  if (roomFull) {
    overlaySpin.style.display = 'none';
    overlayTitle.textContent = 'Sala llena';
    overlayDesc.textContent = 'Ya se alcanzó el máximo de mandos conectados en este partido.';
    overlay.hidden = false;
    return;
  }

  const ok = connected && pcPresent;
  led.classList.toggle('online', ok);
  if (!connected) {
    statusEl.textContent = 'BUSCANDO…';
    overlayTitle.textContent = 'Conectando con el PC…';
    overlayDesc.textContent = 'Asegúrate de tener conexión o estar en la misma red Wi-Fi.';
  } else if (!pcPresent) {
    statusEl.textContent = 'ESPERANDO PC';
    overlayTitle.textContent = 'Esperando al computador…';
    overlayDesc.textContent = `Sala ${room} lista. Abre o vuelve al juego en el computador.`;
  } else {
    statusEl.textContent = 'CONECTADO';
  }
  overlaySpin.style.display = 'block';
  overlay.hidden = ok;
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, 900);
}

function connect() {
  if (roomFull) return;
  try {
    ws = new WebSocket(`${WS_URL}/ws?room=${encodeURIComponent(room)}`);
  } catch {
    scheduleReconnect();
    return;
  }

  ws.onopen = () => {
    connected = true;
    sendJson({ t: 'hello', role: 'pad', room, id: padId, side: mySide });
    sendJson({ t: 'axis', x: lastAxisX, z: lastAxisZ });
    setStatus();
  };

  ws.onmessage = (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }

    if (msg.t === 'presence' && msg.role === 'game') {
      pcPresent = msg.count > 0;
      setStatus();
    } else if (msg.t === 'slot') {
      mySlot = msg.slot || 1;
      slotText.textContent = `MANDO ${mySlot}`;
      if (msg.side === 0 || msg.side === 1) applySideVisuals(msg.side);
    } else if (msg.t === 'pad_meta') {
      if (msg.playerNumber) {
        playerTag.textContent = msg.hasBall ? `#${msg.playerNumber} · CON BALÓN` : `JUGADOR #${msg.playerNumber}`;
        playerTag.classList.toggle('has-ball', Boolean(msg.hasBall));
      } else {
        playerTag.textContent = mySide === 1 ? 'NARANJA' : 'AZUL';
        playerTag.classList.remove('has-ball');
      }
      if (msg.scoreText) scorePill.textContent = msg.scoreText;
    } else if (msg.t === 'full') {
      roomFull = true;
      setStatus();
    }
  };

  ws.onclose = () => {
    connected = false;
    pcPresent = false;
    setStatus();
    if (!roomFull) scheduleReconnect();
  };

  ws.onerror = () => {
    try {
      ws.close();
    } catch {
      // ignore
    }
  };
}

for (const btn of sideButtons) {
  btn.addEventListener('click', () => {
    const nextSide = Number(btn.dataset.side) === 1 ? 1 : 0;
    applySideVisuals(nextSide);
    sendJson({ t: 'side', side: nextSide });
    vibrate(8);
  });
}

function emitAxis(nx, nz, force = false) {
  const rx = Math.abs(nx) < 0.12 ? 0 : Number(nx.toFixed(3));
  const rz = Math.abs(nz) < 0.12 ? 0 : Number(nz.toFixed(3));
  if (!force && Math.abs(rx - lastAxisX) < 0.025 && Math.abs(rz - lastAxisZ) < 0.025) {
    return;
  }
  lastAxisX = rx;
  lastAxisZ = rz;
  sendJson({ t: 'axis', x: rx, z: rz });
}

function updateStick(clientX, clientY) {
  const rect = stick.getBoundingClientRect();
  const radius = Math.max(24, rect.width * 0.32);
  let dx = clientX - (rect.left + rect.width / 2);
  let dz = clientY - (rect.top + rect.height / 2);
  const dist = Math.hypot(dx, dz);
  if (dist > radius) {
    dx = (dx / dist) * radius;
    dz = (dz / dist) * radius;
  }
  knob.style.transform = `translate3d(${dx.toFixed(1)}px, ${dz.toFixed(1)}px, 0)`;
  emitAxis(dx / radius, dz / radius);
}

function resetStick() {
  joyPointerId = null;
  stick.classList.remove('is-active');
  knob.style.transform = 'translate3d(0px, 0px, 0)';
  emitAxis(0, 0, true);
}

stick.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  requestWakeLock();
  if (joyPointerId !== null) return;
  joyPointerId = e.pointerId;
  stick.classList.add('is-active');
  try {
    stick.setPointerCapture(e.pointerId);
  } catch {
    // ignore
  }
  updateStick(e.clientX, e.clientY);
});

stick.addEventListener('pointermove', (e) => {
  if (e.pointerId !== joyPointerId) return;
  e.preventDefault();
  updateStick(e.clientX, e.clientY);
});

const endStick = (e) => {
  if (e.pointerId !== joyPointerId) return;
  resetStick();
};
stick.addEventListener('pointerup', endStick);
stick.addEventListener('pointercancel', endStick);
stick.addEventListener('lostpointercapture', endStick);

function pressAction(el, code) {
  if (pressedBtns.has(code)) return;
  pressedBtns.add(code);
  el.classList.add('is-pressed');
  vibrate(10);
  sendJson({ t: 'btn', b: code, p: true });
}

function releaseAction(el, code) {
  if (!pressedBtns.has(code)) return;
  pressedBtns.delete(code);
  el.classList.remove('is-pressed');
  sendJson({ t: 'btn', b: code, p: false });
}

for (const [domId, code] of actionMap.entries()) {
  const btn = document.getElementById(domId);
  if (!btn) continue;

  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    requestWakeLock();
    try {
      btn.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    activePointers.set(e.pointerId, { el: btn, code });
    pressAction(btn, code);
  });

  const onUp = (e) => {
    const entry = activePointers.get(e.pointerId);
    if (!entry) return;
    activePointers.delete(e.pointerId);
    releaseAction(entry.el, entry.code);
  };
  btn.addEventListener('pointerup', onUp);
  btn.addEventListener('pointercancel', onUp);
  btn.addEventListener('lostpointercapture', onUp);

  btn.addEventListener('click', (e) => {
    // Keyboard / accessibility click fallback when not triggered by touch pointer
    if (e.detail === 0 && !e.pointerType) {
      sendJson({ t: 'btn', b: code, p: true });
      setTimeout(() => sendJson({ t: 'btn', b: code, p: false }), 60);
    }
  });
}

function releaseAll() {
  resetStick();
  for (const { el, code } of activePointers.values()) {
    releaseAction(el, code);
  }
  activePointers.clear();
  for (const code of [...pressedBtns]) {
    const domId = [...actionMap.entries()].find(([, v]) => v === code)?.[0];
    releaseAction(domId ? document.getElementById(domId) : null, code);
  }
}

window.addEventListener('blur', releaseAll);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) releaseAll();
});
window.addEventListener('contextmenu', (e) => e.preventDefault());

document.addEventListener(
  'touchmove',
  (e) => {
    if (e.touches.length > 1) e.preventDefault();
  },
  { passive: false }
);
for (const evName of ['gesturestart', 'gesturechange', 'gestureend']) {
  document.addEventListener(evName, (e) => e.preventDefault(), { passive: false });
}

// Keepalive ligero cuando el stick está inclinado
setInterval(() => {
  if (connected && (lastAxisX !== 0 || lastAxisZ !== 0)) {
    sendJson({ t: 'axis', x: lastAxisX, z: lastAxisZ });
  }
}, 80);

applySideVisuals(mySide);
setStatus();
connect();
