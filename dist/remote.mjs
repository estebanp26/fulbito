// Puente WebSocket de control remoto por celular (estilo pato-criollo).
// Soporta túnel HTTPS público (cualquier red / datos móviles) y red WiFi local.

const WS_URL = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host;

function getOrCreateRoomCode() {
  try {
    let room = sessionStorage.getItem('toqueLocalRoom');
    if (!room) {
      const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      room = '';
      for (let i = 0; i < 5; i++) {
        room += chars[Math.floor(Math.random() * chars.length)];
      }
      sessionStorage.setItem('toqueLocalRoom', room);
    }
    return room;
  } catch {
    return 'FULB1';
  }
}

function isLocalHost() {
  const h = location.hostname;
  return (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '' ||
    /^192\.168\./.test(h) ||
    /^10\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(h)
  );
}

export function createRemoteBridge({ onButton, onAxis, onSide, onPresence, onPadDisconnected }) {
  const room = getOrCreateRoomCode();
  const roomQuery = '?room=' + encodeURIComponent(room);

  let ws = null;
  let connectedPads = [];
  let matchActive = false;
  let forceVisible = false;

  const netState = {
    mode: 'auto', // 'auto' | 'public' | 'lan'
    lanControl: null,
    publicControl: null,
    tunnelStatus: 'disabled',
  };

  const ui = {
    panel: null,
    qrImg: null,
    urlEl: null,
    modeSwitch: null,
    btnPublic: null,
    btnLan: null,
    netNote: null,
    led: null,
    text: null,
    padsEl: null,
    collapseBtn: null,
  };

  function getActiveControlUrl() {
    const fallback = location.origin.replace(/\/$/, '') + '/control' + roomQuery;
    if (!isLocalHost()) return fallback;

    const lan = netState.lanControl ? netState.lanControl + roomQuery : fallback;
    const pub = netState.publicControl ? netState.publicControl + roomQuery : null;

    if (netState.mode === 'lan') return lan;
    if (pub) return pub;
    return lan;
  }

  function refreshQrDisplay() {
    if (!ui.panel) return;
    const url = getActiveControlUrl();
    const expectedQr = '/api/qr?text=' + encodeURIComponent(url);
    if (ui.qrImg && ui.qrImg.getAttribute('src') !== expectedQr) {
      ui.qrImg.setAttribute('src', expectedQr);
    }
    if (ui.urlEl) {
      ui.urlEl.textContent = url;
      ui.urlEl.href = url;
    }

    if (ui.modeSwitch) {
      const showSwitch = isLocalHost() && (netState.publicControl || netState.tunnelStatus === 'starting');
      ui.modeSwitch.style.display = showSwitch ? 'grid' : 'none';
      const usingPublic = Boolean(netState.publicControl) && netState.mode !== 'lan';
      ui.btnPublic.classList.toggle('active', usingPublic);
      ui.btnPublic.disabled = !netState.publicControl;
      ui.btnLan.classList.toggle('active', !usingPublic);
    }

    if (ui.netNote) {
      if (!isLocalHost()) {
        ui.netNote.textContent = 'Enlace público activo';
      } else if (netState.publicControl && netState.mode !== 'lan') {
        ui.netNote.textContent = 'Cualquier red / datos móviles';
      } else if (netState.tunnelStatus === 'starting') {
        ui.netNote.textContent = 'Abriendo enlace internet…';
      } else {
        ui.netNote.textContent = 'Solo misma red WiFi local';
      }
    }
  }

  function applyServerInfo(info) {
    if (!info) return;
    if (info.lanControl) netState.lanControl = info.lanControl;
    if (info.publicControl !== undefined) netState.publicControl = info.publicControl;
    if (info.tunnelStatus) netState.tunnelStatus = info.tunnelStatus;
    refreshQrDisplay();
  }

  function updatePanelStatus() {
    if (!ui.panel) return;
    const count = connectedPads.length;
    ui.led.classList.toggle('on', count > 0);
    ui.text.textContent =
      count === 0
        ? 'Sin celulares'
        : count === 1
          ? '1 celular conectado'
          : `${count} celulares conectados`;

    if (ui.padsEl) {
      if (count === 0) {
        const empty = document.createElement('span');
        empty.className = 'rp-slot empty';
        empty.textContent = 'Escanea para unirte';
        ui.padsEl.replaceChildren(empty);
      } else {
        ui.padsEl.replaceChildren(
          ...connectedPads.map((pad) => {
            const chip = document.createElement('span');
            chip.className = `rp-slot active side-${pad.side}`;
            chip.textContent = `M${pad.slot} · ${pad.side === 1 ? 'NJA' : 'AZL'}`;
            return chip;
          })
        );
      }
    }
  }

  function updateVisibility() {
    if (!ui.panel) return;
    const hidden = matchActive && !forceVisible;
    ui.panel.classList.toggle('hidden-during-round', hidden);
  }

  function buildPanel() {
    const panel = document.createElement('aside');
    panel.id = 'remote-panel';
    panel.setAttribute('aria-label', 'Panel QR para conectar celulares');

    panel.innerHTML = `
      <div class="rp-header">
        <div class="rp-title">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="5" y="2" width="14" height="20" rx="2" ry="2"></rect>
            <line x1="12" y1="18" x2="12.01" y2="18"></line>
          </svg>
          <span>CONTROL EN TU CELULAR</span>
        </div>
        <button type="button" id="remote-collapse" aria-label="Plegar panel QR">-</button>
      </div>
      <div class="rp-body">
        <div class="rp-mode-switch" id="rp-mode-switch" style="display:none">
          <button type="button" class="rp-mode-btn" id="rp-mode-public">INTERNET</button>
          <button type="button" class="rp-mode-btn" id="rp-mode-lan">WIFI LOCAL</button>
        </div>
        <div class="rp-qr">
          <img id="rp-qr-img" alt="Código QR para conectar celular" src="" />
        </div>
        <div class="rp-net-note" id="rp-net-note"></div>
        <a class="rp-url" id="rp-url" target="_blank" rel="noopener"></a>
        <div class="rp-slots" id="rp-pads" aria-label="Mandos conectados"></div>
        <div class="rp-status">
          <span id="remote-led"></span>
          <span id="remote-status-text">Sin celulares</span>
        </div>
      </div>
    `;

    document.body.appendChild(panel);

    ui.panel = panel;
    ui.qrImg = panel.querySelector('#rp-qr-img');
    ui.urlEl = panel.querySelector('#rp-url');
    ui.modeSwitch = panel.querySelector('#rp-mode-switch');
    ui.btnPublic = panel.querySelector('#rp-mode-public');
    ui.btnLan = panel.querySelector('#rp-mode-lan');
    ui.netNote = panel.querySelector('#rp-net-note');
    ui.led = panel.querySelector('#remote-led');
    ui.text = panel.querySelector('#remote-status-text');
    ui.padsEl = panel.querySelector('#rp-pads');
    ui.collapseBtn = panel.querySelector('#remote-collapse');

    ui.btnPublic.addEventListener('click', () => {
      if (!netState.publicControl) return;
      netState.mode = 'public';
      refreshQrDisplay();
    });

    ui.btnLan.addEventListener('click', () => {
      netState.mode = 'lan';
      refreshQrDisplay();
    });

    ui.collapseBtn.addEventListener('click', () => {
      if (matchActive && forceVisible) {
        forceVisible = false;
        updateVisibility();
        return;
      }
      const collapsed = panel.classList.toggle('collapsed');
      ui.collapseBtn.textContent = collapsed ? 'QR' : '-';
    });

    refreshQrDisplay();
    updatePanelStatus();
    updateVisibility();
  }

  function connect() {
    try {
      ws = new WebSocket(WS_URL + '/ws?room=' + encodeURIComponent(room));
    } catch {
      setTimeout(connect, 1200);
      return;
    }

    ws.onopen = () => {
      ws.send(JSON.stringify({ t: 'hello', role: 'game', room }));
    };

    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }

      if (msg.t === 'server_info') {
        applyServerInfo(msg);
      } else if (msg.t === 'btn' && onButton) {
        onButton(msg);
      } else if (msg.t === 'axis' && onAxis) {
        onAxis(msg);
      } else if (msg.t === 'side' && onSide) {
        onSide(msg);
      } else if (msg.t === 'pad_disconnected' && onPadDisconnected) {
        onPadDisconnected(msg);
      } else if (msg.t === 'presence' && msg.role === 'pad') {
        connectedPads = Array.isArray(msg.pads) ? msg.pads : [];
        updatePanelStatus();
        if (onPresence) onPresence(connectedPads);
      }
    };

    ws.onclose = () => {
      const prev = connectedPads.slice();
      connectedPads = [];
      updatePanelStatus();
      if (onPresence) onPresence([]);
      if (onPadDisconnected) prev.forEach((p) => onPadDisconnected(p));
      setTimeout(connect, 1200);
    };

    ws.onerror = () => {
      try {
        ws.close();
      } catch {
        // ignore
      }
    };
  }

  buildPanel();
  if (isLocalHost()) {
    fetch('/whoami')
      .then((r) => r.json())
      .then((info) => applyServerInfo(info))
      .catch(() => {});
  }
  connect();

  return {
    room,
    getConnectedPads: () => connectedPads.slice(),
    setMatchActive(active) {
      matchActive = Boolean(active);
      if (!matchActive) forceVisible = false;
      updateVisibility();
    },
    togglePanel() {
      if (matchActive) {
        forceVisible = !forceVisible;
        if (forceVisible) ui.panel.classList.remove('collapsed');
        ui.collapseBtn.textContent = '-';
        updateVisibility();
      } else {
        const collapsed = ui.panel.classList.toggle('collapsed');
        ui.collapseBtn.textContent = collapsed ? 'QR' : '-';
      }
    },
    showPanel() {
      if (matchActive) forceVisible = true;
      ui.panel.classList.remove('collapsed');
      ui.collapseBtn.textContent = '-';
      updateVisibility();
    },
    hidePanel() {
      forceVisible = false;
      updateVisibility();
    },
    syncPads(padsMeta) {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ t: 'sync', pads: padsMeta }));
      }
    },
  };
}
