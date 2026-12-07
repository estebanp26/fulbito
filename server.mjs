import fs from 'node:fs';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Tunnel, bin as cloudflaredBin, install as installCloudflared } from 'cloudflared';
import QRCode from 'qrcode';
import { WebSocket, WebSocketServer } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DIST_DIR = path.join(__dirname, 'dist');

const MAX_PADS = 22;
const VALID_BUTTONS = new Set(['PASS', 'SHOT', 'CHANGE', 'TACKLE', 'PAUSE']);
const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/control': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/game.mjs': ['game.mjs', 'text/javascript; charset=utf-8'],
  '/rules.mjs': ['rules.mjs', 'text/javascript; charset=utf-8'],
  '/physics.mjs': ['physics.mjs', 'text/javascript; charset=utf-8'],
  '/ai.mjs': ['ai.mjs', 'text/javascript; charset=utf-8'],
  '/remote.mjs': ['remote.mjs', 'text/javascript; charset=utf-8'],
  '/controller.mjs': ['controller.mjs', 'text/javascript; charset=utf-8'],
};

export function normalizeRoomCode(raw) {
  const cleaned = String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 16);
  return cleaned || 'DEFAULT';
}

export function getLocalLanIp() {
  if (process.env.LAN_HOST) return process.env.LAN_HOST;
  const nets = networkInterfaces();
  const candidates = [];
  const virtualPattern = /^(docker|br-|veth|virbr|tun|tap|wg|tailscale|zt)/i;

  for (const [ifaceName, addrs] of Object.entries(nets)) {
    if (!Array.isArray(addrs)) continue;
    for (const addr of addrs) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      let score = 0;
      if (!virtualPattern.test(ifaceName)) score += 100;
      if (/^192\.168\./.test(addr.address)) score += 30;
      else if (/^10\./.test(addr.address)) score += 20;
      else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(addr.address)) score += 10;
      candidates.push({ ip: addr.address, score });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.ip || '127.0.0.1';
}

function sendJson(ws, payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

async function waitForTunnelDns(url, attempts = 8) {
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(`${url}/favicon.ico`, { signal: AbortSignal.timeout(2000) });
      if (res.status === 204 || res.status === 200) return true;
    } catch {
      // Espera propagación DNS de trycloudflare
    }
    await new Promise((r) => setTimeout(r, 650));
  }
  return false;
}

export function createAppServer(options = {}) {
  const tunnelState = {
    publicOrigin: null,
    status: options.enableTunnel ? 'starting' : 'disabled',
  };

  /** @type {Map<string, { game: WebSocket | null, pads: Map<string, { ws: WebSocket, slot: number, id: string, side: number }>, slotMeta: Map<string, object> }>} */
  const rooms = new Map();
  const wss = new WebSocketServer({ noServer: true });

  function getOrCreateRoom(code) {
    let room = rooms.get(code);
    if (!room) {
      room = {
        game: null,
        pads: new Map(),
        slotMeta: new Map(),
      };
      rooms.set(code, room);
    }
    return room;
  }

  function cleanupRoomIfEmpty(code) {
    const room = rooms.get(code);
    if (!room) return;
    if (!room.game && room.pads.size === 0) {
      rooms.delete(code);
    }
  }

  function findFreeSlot(room) {
    const used = new Set([...room.pads.values()].map((p) => p.slot));
    for (let s = 1; s <= MAX_PADS; s++) {
      if (!used.has(s)) return s;
    }
    return null;
  }

  function serializePads(room) {
    return [...room.pads.values()]
      .sort((a, b) => a.slot - b.slot)
      .map((p) => ({ id: p.id, slot: p.slot, side: p.side }));
  }

  function broadcastPresenceToGame(room) {
    if (!room.game) return;
    const pads = serializePads(room);
    sendJson(room.game, {
      t: 'presence',
      role: 'pad',
      count: pads.length,
      pads,
    });
  }

  function broadcastPresenceToPads(room) {
    const count = room.game && room.game.readyState === WebSocket.OPEN ? 1 : 0;
    for (const pad of room.pads.values()) {
      sendJson(pad.ws, { t: 'presence', role: 'game', count });
    }
  }

  function buildNetworkInfo(req) {
    const addr = server.address();
    const activePort =
      typeof addr === 'object' && addr ? addr.port : Number(options.port || process.env.PORT || 4173);
    const ip = getLocalLanIp();
    const hostPort = req?.headers?.host?.includes(':') ? req.headers.host.split(':')[1] : activePort;
    const effectivePort = Number(hostPort) || activePort;
    const lanControl = `http://${ip}:${effectivePort}/control`;
    const publicControl = tunnelState.publicOrigin ? `${tunnelState.publicOrigin}/control` : null;

    return {
      ip,
      port: effectivePort,
      control: publicControl || lanControl,
      lanControl,
      publicControl,
      tunnelStatus: tunnelState.status,
    };
  }

  function broadcastServerInfoToGames() {
    const info = buildNetworkInfo();
    for (const room of rooms.values()) {
      if (room.game && room.game.readyState === WebSocket.OPEN) {
        sendJson(room.game, {
          t: 'server_info',
          lanControl: info.lanControl,
          publicControl: info.publicControl,
          tunnelStatus: info.tunnelStatus,
        });
      }
    }
  }

  function setPublicTunnel(origin, status) {
    tunnelState.publicOrigin = origin ? origin.replace(/\/$/, '') : null;
    tunnelState.status = status;
    broadcastServerInfoToGames();
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const reqPath = url.pathname;

      if (reqPath === '/favicon.ico') {
        res.writeHead(204);
        return res.end();
      }

      if (reqPath === '/whoami' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify(buildNetworkInfo(req)));
      }

      if (reqPath === '/api/qr' && req.method === 'GET') {
        const text = String(url.searchParams.get('text') || '').trim();
        if (!text || text.length > 512) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end(JSON.stringify({ error: 'Parámetro text inválido o vacío' }));
        }
        try {
          const svg = await QRCode.toString(text, {
            type: 'svg',
            margin: 1,
            width: 220,
            errorCorrectionLevel: 'M',
            color: { dark: '#09090b', light: '#ffffff' },
          });
          res.writeHead(200, {
            'Content-Type': 'image/svg+xml; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          return res.end(svg);
        } catch {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end(JSON.stringify({ error: 'No se pudo generar el código QR' }));
        }
      }

      if (STATIC_FILES[reqPath] && req.method === 'GET') {
        const [file, mime] = STATIC_FILES[reqPath];
        const data = await readFile(path.join(DIST_DIR, file));
        res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' });
        return res.end(data);
      }

      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ error: 'Ruta no disponible' }));
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Error interno del servidor' }));
      } else {
        res.end();
      }
    }
  });

  server.on('upgrade', (req, socket, head) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      if (url.pathname !== '/ws') {
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req, url);
      });
    } catch {
      socket.destroy();
    }
  });

  wss.on('connection', (ws, _req, url) => {
    const queryRoom = normalizeRoomCode(url.searchParams.get('room'));
    ws.isAlive = true;
    ws.clientState = {
      roomCode: queryRoom,
      role: null,
      padId: null,
      slot: null,
    };

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      const state = ws.clientState;

      if (msg.t === 'hello') {
        const roomCode = normalizeRoomCode(msg.room || state.roomCode);
        state.roomCode = roomCode;
        const room = getOrCreateRoom(roomCode);

        if (msg.role === 'game') {
          if (room.game && room.game !== ws) {
            try {
              room.game.close(4000, 'Replaced by newer host');
            } catch {
              // ignore
            }
          }
          state.role = 'game';
          room.game = ws;
          const info = buildNetworkInfo();
          sendJson(ws, {
            t: 'server_info',
            lanControl: info.lanControl,
            publicControl: info.publicControl,
            tunnelStatus: info.tunnelStatus,
          });
          broadcastPresenceToGame(room);
          broadcastPresenceToPads(room);
          return;
        }

        if (msg.role === 'pad') {
          const padId =
            typeof msg.id === 'string' && /^[a-zA-Z0-9_-]{6,48}$/.test(msg.id)
              ? msg.id
              : `pad-${Math.random().toString(36).slice(2, 10)}`;

          if (state.role === 'pad' && state.padId === padId) {
            const existing = room.pads.get(padId);
            if (existing) {
              sendJson(ws, { t: 'slot', id: padId, slot: existing.slot, side: existing.side, maxPads: MAX_PADS });
              return;
            }
          }

          const existingPad = room.pads.get(padId);
          if (existingPad && existingPad.ws !== ws) {
            try {
              existingPad.ws.close(4002, 'Reconnected from same pad');
            } catch {
              // ignore
            }
            room.pads.delete(padId);
          }

          if (room.pads.size >= MAX_PADS) {
            sendJson(ws, { t: 'full', maxPads: MAX_PADS });
            ws.close(4001, 'Room full');
            return;
          }

          const slot = existingPad?.slot ?? findFreeSlot(room);
          if (slot === null) {
            sendJson(ws, { t: 'full', maxPads: MAX_PADS });
            ws.close(4001, 'Room full');
            return;
          }

          const side = msg.side === 1 ? 1 : 0;
          state.role = 'pad';
          state.padId = padId;
          state.slot = slot;
          room.pads.set(padId, { ws, slot, id: padId, side });

          sendJson(ws, { t: 'slot', id: padId, slot, side, maxPads: MAX_PADS });
          sendJson(ws, {
            t: 'presence',
            role: 'game',
            count: room.game && room.game.readyState === WebSocket.OPEN ? 1 : 0,
          });
          const meta = room.slotMeta.get(padId);
          if (meta) sendJson(ws, { t: 'pad_meta', ...meta });
          broadcastPresenceToGame(room);
          return;
        }
      }

      const room = rooms.get(state.roomCode);
      if (!room) return;

      if (msg.t === 'side' && state.role === 'pad' && state.padId) {
        const pad = room.pads.get(state.padId);
        if (!pad) return;
        pad.side = msg.side === 1 ? 1 : 0;
        sendJson(ws, { t: 'slot', id: pad.id, slot: pad.slot, side: pad.side, maxPads: MAX_PADS });
        if (room.game && room.game.readyState === WebSocket.OPEN) {
          sendJson(room.game, { t: 'side', id: pad.id, slot: pad.slot, side: pad.side });
          broadcastPresenceToGame(room);
        }
        return;
      }

      if (msg.t === 'btn' && state.role === 'pad' && state.padId) {
        const btn = String(msg.b || '').toUpperCase();
        if (!VALID_BUTTONS.has(btn)) return;
        const pad = room.pads.get(state.padId);
        if (!pad) return;
        if (room.game && room.game.readyState === WebSocket.OPEN) {
          sendJson(room.game, {
            t: 'btn',
            id: pad.id,
            slot: pad.slot,
            side: pad.side,
            b: btn,
            p: Boolean(msg.p),
          });
        }
        return;
      }

      if (msg.t === 'axis' && state.role === 'pad' && state.padId) {
        const rawX = Number(msg.x);
        const rawZ = Number(msg.z);
        if (!Number.isFinite(rawX) || !Number.isFinite(rawZ)) return;
        const pad = room.pads.get(state.padId);
        if (!pad) return;
        const x = Math.max(-1, Math.min(1, rawX));
        const z = Math.max(-1, Math.min(1, rawZ));
        if (room.game && room.game.readyState === WebSocket.OPEN) {
          sendJson(room.game, {
            t: 'axis',
            id: pad.id,
            slot: pad.slot,
            side: pad.side,
            x,
            z,
          });
        }
        return;
      }

      if (msg.t === 'sync' && state.role === 'game' && Array.isArray(msg.pads)) {
        for (const item of msg.pads) {
          if (!item || typeof item !== 'object' || typeof item.id !== 'string') continue;
          const pad = room.pads.get(item.id);
          if (!pad) continue;
          const cleanMeta = {
            id: item.id,
            slot: pad.slot,
            side: pad.side,
            playerNumber: item.playerNumber ?? null,
            hasBall: Boolean(item.hasBall),
            scoreText: String(item.scoreText || ''),
            phase: String(item.phase || ''),
          };
          room.slotMeta.set(item.id, cleanMeta);
          sendJson(pad.ws, { t: 'pad_meta', ...cleanMeta });
        }
      }
    });

    ws.on('close', () => {
      const state = ws.clientState;
      const room = rooms.get(state.roomCode);
      if (!room) return;

      if (state.role === 'game' && room.game === ws) {
        room.game = null;
        broadcastPresenceToPads(room);
      } else if (state.role === 'pad' && state.padId) {
        const current = room.pads.get(state.padId);
        if (current && current.ws === ws) {
          room.pads.delete(state.padId);
          if (room.game && room.game.readyState === WebSocket.OPEN) {
            sendJson(room.game, { t: 'pad_disconnected', id: state.padId, slot: current.slot });
          }
          broadcastPresenceToGame(room);
        }
      }
      cleanupRoomIfEmpty(state.roomCode);
    });

    ws.on('error', () => {
      try {
        ws.close();
      } catch {
        // ignore
      }
    });
  });

  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      if (client.isAlive === false) {
        client.terminate();
        continue;
      }
      client.isAlive = false;
      client.ping();
    }
  }, 25000);

  server.on('close', () => {
    clearInterval(heartbeat);
    wss.close();
  });

  return { server, wss, rooms, setPublicTunnel, buildNetworkInfo };
}

async function startPublicTunnel(port, setPublicTunnel) {
  try {
    if (!fs.existsSync(cloudflaredBin)) {
      console.log('Instalando binario de cloudflared para túnel HTTPS...');
      await installCloudflared(cloudflaredBin);
    }

    const activeTunnel = Tunnel.quick(`http://127.0.0.1:${port}`, { '--protocol': 'http2' });
    let resolvedUrl = null;

    activeTunnel.on('url', async (url) => {
      resolvedUrl = url;
      await waitForTunnelDns(url);
      setPublicTunnel(url, 'ready');
      console.log(`  Internet (cualquier red / datos): ${url}/control`);
    });

    activeTunnel.on('error', (err) => {
      if (!resolvedUrl) {
        setPublicTunnel(null, 'unavailable');
        console.warn('Túnel público no disponible, usando red local:', err?.message || err);
      }
    });

    activeTunnel.on('exit', () => {
      if (!resolvedUrl) {
        setPublicTunnel(null, 'unavailable');
      }
    });

    return activeTunnel;
  } catch (err) {
    setPublicTunnel(null, 'unavailable');
    console.warn('No se pudo iniciar túnel público, usando red local:', err?.message || err);
    return null;
  }
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isEntrypoint) {
  const port = Number(process.env.PORT || 4173);
  const enableTunnel = !process.env.RENDER && process.env.NO_TUNNEL !== '1';
  const { server, setPublicTunnel } = createAppServer({ port, enableTunnel });
  let tunnelProc = null;

  server.listen(port, '0.0.0.0', async () => {
    const lanIp = getLocalLanIp();
    console.log('Toque Local servidor activo:');
    console.log(`  PC local: http://localhost:${port}`);
    console.log(`  WiFi LAN: http://${lanIp}:${port}/control`);
    if (enableTunnel) {
      console.log('  Abriendo túnel HTTPS público para conectar desde cualquier red...');
      tunnelProc = await startPublicTunnel(port, setPublicTunnel);
    }
  });

  const shutdown = () => {
    if (tunnelProc) {
      try {
        tunnelProc.stop();
      } catch {
        // ignore
      }
    }
    server.close(() => process.exit(0));
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
