import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {networkInterfaces} from 'node:os';
import {randomBytes} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const port = Number(process.env.PORT || 4173);
const rooms = new Map();
const root = new URL('./dist/', import.meta.url);
const files = {'/':['index.html','text/html'], '/style.css':['style.css','text/css'], '/game.mjs':['game.mjs','text/javascript'], '/rules.mjs':['rules.mjs','text/javascript'], '/physics.mjs':['physics.mjs','text/javascript'], '/controller.mjs':['controller.mjs','text/javascript']};
const key = () => randomBytes(12).toString('base64url');
function localAddress() {
  try {
    return Object.values(networkInterfaces()).flat().find(ip => ip.family === 'IPv4' && !ip.internal)?.address;
  } catch {
    return undefined;
  }
}
const lan = process.env.LAN_HOST || localAddress();
const run = promisify(execFile);
const send = (res, data, status = 200) => {
  res.writeHead(status, {'Content-Type':'application/json','Cache-Control':'no-store'});
  res.end(JSON.stringify(data));
};
async function body(req) {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 2048) throw new Error('Solicitud demasiado grande');
  }
  return JSON.parse(data || '{}');
}
const server = createServer(async (req,res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    if (files[path] && req.method === 'GET') {
      const [file,mime] = files[path];
      const data = await readFile(new URL(file, root));
      res.writeHead(200, {'Content-Type': mime + '; charset=utf-8'});
      return res.end(data);
    }
    if (path === '/api/room' && req.method === 'POST') {
      const room = key();
      const host = key();
      rooms.set(room, {host, pads:new Map(), seen:Date.now()});
      const link = 'http://' + (lan || 'localhost') + ':' + port + '/?mando=' + room;
      let qr = '';
      try {
        const {stdout} = await run('qrencode', ['-t','PNG','-o','-','-s','8',link], {encoding:'buffer',timeout:1000});
        qr = 'data:image/png;base64,' + stdout.toString('base64');
      } catch { /* The link can still be entered on the phone. */ }
      return send(res, {room,host,link,qr});
    }
    const room = rooms.get(url.searchParams.get('room'));
    if (!room) return send(res,{error:'Sala no disponible'},404);
    if (path === '/api/pads' && req.method === 'GET' && url.searchParams.get('host') === room.host) {
      room.seen = Date.now();
      const pads = [...room.pads.entries()].filter(([,p]) => Date.now()-p.seen < 1000)
        .map(([id,p]) => ({id,side:p.side,x:p.x,z:p.z,held:p.held,pass:p.pass,shot:p.shot,change:p.change,tackle:p.tackle}));
      return send(res,pads);
    }
    if (path === '/api/pad' && req.method === 'POST') {
      const input = await body(req);
      if (typeof input.id !== 'string' || !/^[a-zA-Z0-9-]{10,48}$/.test(input.id)) return send(res,{error:'Mando inválido'},400);
      for (const [id,pad] of room.pads) if (Date.now()-pad.seen > 10000) room.pads.delete(id);
      if (!room.pads.has(input.id) && room.pads.size >= 22) return send(res,{error:'Sala llena'},409);
      const axis = value => Math.max(-1,Math.min(1,Number(value) || 0));
      const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
      room.pads.set(input.id,{side:input.side === 1 ? 1 : 0,x:axis(input.x),z:axis(input.z),held:input.held === true,
        pass:count(input.pass),shot:count(input.shot),change:count(input.change),tackle:count(input.tackle),seen:Date.now()});
      return send(res,{ok:true});
    }
    send(res,{error:'Ruta no disponible'},404);
  } catch {
    if (!res.headersSent) send(res,{error:'Solicitud inválida'},400);
    else res.end();
  }
});
setInterval(() => {
  for (const [id,room] of rooms) if (Date.now()-room.seen > 600000) rooms.delete(id);
},60000).unref();
server.listen(port,'0.0.0.0',() => {
  console.log('Local http://localhost:' + port);
  if (lan) console.log('Red http://' + lan + ':' + port);
});
