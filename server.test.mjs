import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { createAppServer, normalizeRoomCode, getLocalLanIp } from './server.mjs';

test('normalizeRoomCode and getLocalLanIp sanitize inputs and resolve IPv4', () => {
  assert.equal(normalizeRoomCode(' ab-12! '), 'AB-12');
  assert.equal(normalizeRoomCode(''), 'DEFAULT');
  const ip = getLocalLanIp();
  assert.match(ip, /^\d+\.\d+\.\d+\.\d+$/);
});

test('server serves SVG QR codes, /whoami info, and relays WebSocket pad controls', async () => {
  const { server } = createAppServer({ port: 0, enableTunnel: false });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const whoRes = await fetch(`${baseUrl}/whoami`);
    assert.equal(whoRes.status, 200);
    const who = await whoRes.json();
    assert.ok(who.lanControl.endsWith('/control'));

    const qrRes = await fetch(`${baseUrl}/api/qr?text=${encodeURIComponent(who.lanControl + '?room=TEST1')}`);
    assert.equal(qrRes.status, 200);
    assert.match(qrRes.headers.get('content-type'), /image\/svg\+xml/);
    const svg = await qrRes.text();
    assert.ok(svg.includes('<svg'));

    const badQr = await fetch(`${baseUrl}/api/qr`);
    assert.equal(badQr.status, 400);

    // WebSocket game + pad relay check
    const gameWs = new WebSocket(`ws://127.0.0.1:${port}/ws?room=TEST1`);
    const padWs = new WebSocket(`ws://127.0.0.1:${port}/ws?room=TEST1`);

    const gameMsgs = [];
    const padMsgs = [];
    gameWs.on('message', (data) => gameMsgs.push(JSON.parse(String(data))));
    padWs.on('message', (data) => padMsgs.push(JSON.parse(String(data))));

    await Promise.all([
      new Promise((r) => gameWs.once('open', r)),
      new Promise((r) => padWs.once('open', r)),
    ]);

    gameWs.send(JSON.stringify({ t: 'hello', role: 'game', room: 'TEST1' }));
    padWs.send(JSON.stringify({ t: 'hello', role: 'pad', room: 'TEST1', id: 'phone-test-1', side: 1 }));
    await new Promise((r) => setTimeout(r, 80));

    padWs.send(JSON.stringify({ t: 'axis', x: 0.75, z: -0.5 }));
    padWs.send(JSON.stringify({ t: 'btn', b: 'PASS', p: true }));
    await new Promise((r) => setTimeout(r, 80));

    assert.ok(padMsgs.some((m) => m.t === 'slot' && m.side === 1));
    assert.ok(padMsgs.some((m) => m.t === 'presence' && m.role === 'game' && m.count === 1));
    assert.ok(gameMsgs.some((m) => m.t === 'axis' && m.x === 0.75 && m.z === -0.5));
    assert.ok(gameMsgs.some((m) => m.t === 'btn' && m.b === 'PASS' && m.p === true));

    gameWs.close();
    padWs.close();
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
