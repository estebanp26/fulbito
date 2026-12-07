import {MODES,formation,keyboardAxes,tackleContact,defaultShape,presetPositions,movePosition} from './rules.mjs';
import {RADIUS,STEP,clamp,distance,createBall,kick,ballStep} from './physics.mjs';

const el = id => document.getElementById(id);
const canvas = el('pitch');
const ctx = canvas.getContext('2d');
const palette = ['#62dcff','#ff9f63'];
const dark = ['#155777','#8f412d'];
const padColors = ['#dafa64','#fff2a5','#eeabff','#a1ffb8','#d1afff','#ffffff'];
const keys = new Set();
const keyboard = {id:'keyboard',side:0,x:0,z:0,pass:0,shot:0,change:0,tackle:0,held:false};
const controls = new Map();
let pads = [];
let room = null;
let pollBusy = false;
let roomBusy = false;
let phase = 'intro';
let mode = 3;
let pitch = MODES[mode].field;
let restart = null;
let remaining = 180;
let freeze = 0;
let score = [0,0];
let players = [];
let ball;
let width = 0;
let height = 0;
const lineup = el('lineup');
const board = el('board');
const shapeSelect = el('shape');
const lineupSides = [...document.querySelectorAll('[data-lineup-side]')];
const storageKey = 'toque-local-lineups-v1';
let savedLineups = {};
let lineupSide = 0;
try {
  const saved = JSON.parse(localStorage.getItem(storageKey));
  if (saved && typeof saved === 'object' && !Array.isArray(saved)) savedLineups = saved;
} catch { /* The editor is usable without browser storage. */ }

function lineupKey(side) {
  return mode + ':' + side;
}
function currentLineup(side) {
  const saved = savedLineups[lineupKey(side)];
  if (saved && Object.hasOwn(MODES[mode].shapes,saved.shape) && Array.isArray(saved.positions) &&
      saved.positions.length === mode && saved.positions.every(p => p && Number.isFinite(p.depth) && Number.isFinite(p.lane))) return saved;
  const shape = defaultShape(mode);
  return {shape,positions:presetPositions(mode,shape)};
}
function saveLineup(value) {
  savedLineups[lineupKey(lineupSide)] = value;
  try { localStorage.setItem(storageKey,JSON.stringify(savedLineups)); } catch { /* Session changes still apply. */ }
  reset();
}
function placeMarker(marker,point) {
  marker.style.left = (50+point.lane*43)+'%';
  marker.style.top = (7+point.depth*86)+'%';
}
function updatePosition(marker,index,target) {
  const current = currentLineup(lineupSide);
  const positions = movePosition(current.positions,index,target);
  if (positions === current.positions) return;
  saveLineup({...current,positions});
  placeMarker(marker,positions[index]);
}
function renderLineup() {
  const current = currentLineup(lineupSide);
  for (const button of lineupSides) button.setAttribute('aria-pressed',Number(button.dataset.lineupSide) === lineupSide);
  board.dataset.team = lineupSide;
  shapeSelect.replaceChildren(...Object.keys(MODES[mode].shapes).map(shape => new Option(shape,shape)));
  shapeSelect.value = current.shape;
  board.replaceChildren(...current.positions.map((point,index) => {
    const marker = document.createElement('button');
    const keeper = mode > 1 && index === 0;
    marker.type = 'button';
    marker.className = 'lineup-player';
    marker.textContent = keeper ? 'P' : String(index+1);
    marker.setAttribute('aria-label', keeper ? 'Portero' : 'Futbolista '+(index+1));
    placeMarker(marker,point);
    marker.onpointerdown = event => {
      if (event.button === 0) marker.setPointerCapture(event.pointerId);
    };
    marker.onpointermove = event => {
      if (!marker.hasPointerCapture(event.pointerId)) return;
      const rect = board.getBoundingClientRect();
      updatePosition(marker,index,{
        lane:((event.clientX-rect.left)/rect.width*100-50)/43,
        depth:((event.clientY-rect.top)/rect.height*100-7)/86
      });
    };
    marker.onkeydown = event => {
      const step = {ArrowUp:[-.045,0],ArrowDown:[.045,0],ArrowLeft:[0,-.075],ArrowRight:[0,.075]}[event.key];
      if (!step) return;
      event.preventDefault();
      const p = currentLineup(lineupSide).positions[index];
      updatePosition(marker,index,{depth:p.depth+step[0],lane:p.lane+step[1]});
    };
    return marker;
  }));
}
el('lineups').onclick = () => {
  renderLineup();
  lineup.showModal();
};
el('lineup-close').onclick = el('lineup-done').onclick = () => lineup.close();
for (const button of lineupSides) button.onclick = () => {
  lineupSide = Number(button.dataset.lineupSide);
  renderLineup();
};
function applyShape() {
  const shape = shapeSelect.value;
  saveLineup({shape,positions:presetPositions(mode,shape)});
  renderLineup();
}
shapeSelect.onchange = el('lineup-reset').onclick = applyShape;

function reset(kickoff=0) {
  players = [0,1].flatMap(side => formation(mode,side,currentLineup(side).positions).map((spot,i) => ({
    id:side*mode+i,side,...spot,homeX:spot.x,homeZ:spot.z,vx:0,vz:0,angle:side ? Math.PI : 0,
    gait:0,kick:0,cooldown:0,tackle:0,tackleCooldown:0
  })));
  restart = null;
  ball = createBall();
  if (phase !== 'intro') {
    const taker = players.filter(p => p.side === kickoff).at(-1);
    taker.x = kickoff ? .8 : -.8;
    taker.z = 0;
  }
  for (const state of controls.values()) state.player = null;
}
reset();

function setNotice(message) {
  el('notice').textContent = message;
  el('notice').hidden = !message;
}
let previousScore = '';
function updateScore() {
  const signature = score.join(':') + ':' + Math.ceil(remaining);
  if (signature === previousScore) return;
  previousScore = signature;
  el('home-score').textContent = score[0];
  el('away-score').textContent = score[1];
  const time = Math.ceil(remaining);
  el('clock').textContent = String(Math.floor(time/60)).padStart(2,'0') + ':' + String(time%60).padStart(2,'0');
}
function start() {
  phase = 'playing';
  remaining = 180;
  freeze = 0;
  score = [0,0];
  reset();
  updateScore();
  setNotice('');
  el('intro').hidden = true;
  el('pause').hidden = false;
  el('menu').hidden = false;
  el('pause').textContent = 'Pausa';
}
el('start').onclick = start;
const formats = [...document.querySelectorAll('[data-mode]')];
for (const button of formats) button.onclick = () => {
  mode = Number(button.dataset.mode);
  pitch = MODES[mode].field;
  for (const option of formats) option.setAttribute('aria-pressed',option === button);
  el('start').textContent = 'Jugar ' + mode + 'v' + mode;
  reset();
};
el('menu').onclick = () => {
  phase = 'intro';
  score = [0,0];
  remaining = 180;
  freeze = 0;
  reset();
  updateScore();
  setNotice('');
  el('intro').hidden = false;
  el('menu').hidden = el('pause').hidden = true;
};
el('pause').onclick = () => {
  if (phase === 'ended') return start();
  phase = phase === 'playing' ? 'paused' : 'playing';
  el('pause').textContent = phase === 'paused' ? 'Continuar' : 'Pausa';
  setNotice(phase === 'paused' ? 'Pausa' : '');
};
const pair = el('pair');
const qr = el('qr');
const pairRetry = el('pair-retry');
const pairLink = el('pair-link');
el('close').onclick = () => pair.close();
async function pairPhones() {
  if (!pair.open) pair.showModal();
  if (room || roomBusy) return;
  roomBusy = true;
  pairRetry.hidden = pairLink.hidden = qr.hidden = true;
  el('pair-status').textContent = 'Preparando sala…';
  try {
    const response = await fetch('/api/room',{method:'POST',signal:AbortSignal.timeout(3000)});
    if (!response.ok) throw new Error('Sala');
    room = await response.json();
    pairLink.href = room.link;
    pairLink.textContent = room.link;
    pairLink.hidden = false;
    if (room.qr) {
      qr.src = room.qr;
      qr.hidden = false;
    }
    poll();
  } catch {
    pairRetry.hidden = false;
    el('pair-status').textContent = 'No se pudo crear la sala.';
  } finally {
    roomBusy = false;
  }
}
el('room').onclick = pairPhones;
pairRetry.onclick = pairPhones;
qr.onerror = () => { qr.hidden = true; };
async function poll() {
  if (!room || pollBusy) return;
  pollBusy = true;
  try {
    const response = await fetch('/api/pads?room='+room.room+'&host='+room.host,{signal:AbortSignal.timeout(800)});
    if (response.status === 404) {
      room = null;
      qr.hidden = pairLink.hidden = true;
      if (pair.open) void pairPhones();
    }
    if (!response.ok) throw new Error('Sala');
    pads = await response.json();
    const status = pads.length + (pads.length === 1 ? ' mando conectado' : ' mandos conectados') + ' · ' + mode + ' por lado';
    el('pair-status').textContent = qr.hidden ? status + '. Abre el enlace en tu celular.' : status;
    el('controls').hidden = pads.length > 0;
  } catch {
    pads = [];
    el('controls').hidden = false;
    if (!roomBusy) el('pair-status').textContent = 'Sala sin conexión.';
  } finally {
    pollBusy = false;
  }
}
setInterval(poll,30);
const gameKeys = new Set(['w','a','s','d','arrowup','arrowdown','arrowleft','arrowright','j','k','l',' ']);
window.addEventListener('keydown',event => {
  const key = event.key.toLowerCase();
  if (!gameKeys.has(key) || pair.open || lineup.open || event.ctrlKey || event.metaKey || event.altKey) return;
  event.preventDefault();
  keys.add(key);
  if (event.repeat || phase !== 'playing') return;
  if (key === 'j') keyboard.pass++;
  if (key === 'l') keyboard.change++;
  if (key === ' ') keyboard.tackle++;
  if (key === 'k') keyboard.held = true;
});
window.addEventListener('keyup',event => {
  const key = event.key.toLowerCase();
  keys.delete(key);
  if (key === 'k' && keyboard.held) {
    keyboard.held = false;
    if (phase === 'playing') keyboard.shot++;
  }
});
window.addEventListener('blur',() => { keys.clear(); keyboard.held = false; });

function activeControllers(dt) {
  Object.assign(keyboard,keyboardAxes(keys));
  const inputs = pads.length ? pads : [keyboard];
  for (const id of controls.keys()) if (!inputs.some(input => input.id === id)) controls.delete(id);
  const occupied = new Set();
  for (const input of inputs) {
    let state = controls.get(input.id);
    if (!state || state.side !== input.side) {
      state = {side:input.side,player:null,charge:0,pass:input.pass,shot:input.shot,change:input.change,tackle:input.tackle};
      controls.set(input.id,state);
    }
    if (state.player !== null) occupied.add(state.player);
  }
  const assigned = new Map();
  for (const [index,input] of inputs.entries()) {
    const state = controls.get(input.id);
    if (state.change !== input.change || state.player === null) {
      const candidates = players.filter(p => p.side === state.side && !occupied.has(p.id))
        .sort((a,b) => distance(a,ball)-distance(b,ball));
      if (candidates.length) {
        occupied.delete(state.player);
        state.player = candidates[0].id;
        occupied.add(state.player);
      }
    }
    const charge = state.charge;
    state.charge = input.held ? Math.min(.75,charge+dt) : 0;
    if (state.player !== null) assigned.set(state.player,{
      x:input.x,z:input.id === keyboard.id ? input.z : -input.z,tackle:state.tackle !== input.tackle,pass:state.pass !== input.pass,shot:state.shot !== input.shot,charge,color:padColors[index%padColors.length]
    });
    Object.assign(state,{pass:input.pass,shot:input.shot,change:input.change,tackle:input.tackle});
  }
  return assigned;
}
let assigned = new Map();
function steer(player,x,z,dt) {
  player.tackleCooldown = Math.max(0,player.tackleCooldown-dt);
  if (player.tackle > 0) {
    x = Math.cos(player.tackleAngle)*1.25;
    z = Math.sin(player.tackleAngle)*1.25;
  }
  const magnitude = Math.hypot(x,z);
  const divisor = Math.max(1,magnitude);
  const response = 1-Math.exp(-dt*(magnitude > .06 ? 16 : 20));
  player.vx += (x/divisor*(player.tackle > 0 ? 9.2 : 7.6)-player.vx)*response;
  player.vz += (z/divisor*(player.tackle > 0 ? 9.2 : 7.6)-player.vz)*response;
  player.x = clamp(player.x+player.vx*dt,-pitch.length/2+.3,pitch.length/2-.3);
  player.z = clamp(player.z+player.vz*dt,-pitch.width/2+.3,pitch.width/2-.3);
  if (magnitude > .065) {
    const desired = Math.atan2(z,x);
    const delta = Math.atan2(Math.sin(desired-player.angle),Math.cos(desired-player.angle));
    player.angle += delta*Math.min(1,dt*22);
  }
  player.gait += Math.hypot(player.vx,player.vz)*dt*2.9;
  player.kick = Math.max(0,player.kick-dt);
  player.cooldown = Math.max(0,player.cooldown-dt);
}
function strike(player,input) {
  const direction = player.side === 0 ? 1 : -1;
  const goalX = direction*pitch.length/2;
  let angle = player.angle;
  let speed;
  let lift;
  if (input.shot) {
    const goalAngle = Math.atan2(-ball.z,goalX-ball.x);
    const delta = Math.atan2(Math.sin(goalAngle-angle),Math.cos(goalAngle-angle));
    if (Math.abs(delta) < 1.32 || !assigned.has(player.id)) angle += delta*.72;
    speed = 15+input.charge*12;
    lift = 1.75+input.charge*2.1;
  } else {
    const teammate = players.filter(p => p.side === player.side && p !== player)
      .sort((a,b) => {
        const cost = p => distance(p,player)+4*(1-Math.cos(Math.atan2(p.z-ball.z,p.x-ball.x)-angle));
        return cost(a)-cost(b);
      })[0];
    if (teammate) angle = Math.atan2(teammate.z+teammate.vz*.22-ball.z,teammate.x+teammate.vx*.22-ball.x);
    speed = teammate ? clamp(distance(teammate,ball)*1.4+3,8,24) : 8;
    lift = .6;
  }
  kick(ball,angle,speed,lift,player.id);
  restart = null;
  player.kick = .26;
  player.cooldown = .44;
}
function canStrike(player) {
  return !restart || player.side === restart.side;
}
function freeKick(victim,offender) {
  const direction = victim.side === 0 ? 1 : -1;
  ball = createBall();
  ball.x = clamp(victim.x,-pitch.length/2+1.9,pitch.length/2-1.9);
  ball.z = clamp(victim.z,-pitch.width/2+1.9,pitch.width/2-1.9);
  for (const player of players) {
    player.vx = player.vz = player.tackle = 0;
  }
  victim.x = ball.x-direction*.8;
  victim.z = ball.z;
  victim.angle = direction > 0 ? 0 : Math.PI;
  offender.x = ball.x+direction*2.5;
  offender.z = clamp(ball.z+1.5,-pitch.width/2+.3,pitch.width/2-.3);
  offender.x = clamp(offender.x,-pitch.length/2+.3,pitch.length/2-.3);
  const taker = assigned.has(victim.id) ? victim : players.filter(p => p.side === victim.side && assigned.has(p.id))
    .sort((a,b) => distance(a,ball)-distance(b,ball))[0] || victim;
  if (taker !== victim) {
    victim.z = clamp(ball.z+1.55,-pitch.width/2+.3,pitch.width/2-.3);
    taker.x = ball.x-direction*.8;
    taker.z = ball.z;
    taker.angle = victim.angle;
  }
  taker.cooldown = 0;
  restart = {side:victim.side,taker:taker.id};
  freeze = 1.25;
  setNotice(victim.side === 0 ? 'Falta · Tiro libre para Azul' : 'Falta · Tiro libre para Naranja');
}
function playCPU(player,chase,dt) {
  const direction = player.side === 0 ? 1 : -1;
  const goalX = direction*pitch.length/2;
  const freeKickTaker = restart?.taker === player.id;
  const keeperChase = player.keeper && Math.abs(ball.x+goalX) < 3.5 && Math.abs(ball.z) < pitch.goal*.62;
  const pursue = freeKickTaker || (!restart && (chase || keeperChase));
  let targetX = player.homeX+ball.x*(mode === 11 ? .31 : .4);
  let targetZ = player.homeZ+ball.z*.24;
  if (player.keeper) {
    targetX = player.homeX;
    targetZ = clamp(player.homeZ+clamp(ball.z*.45,-pitch.goal*.42,pitch.goal*.42),-pitch.width*.46,pitch.width*.46);
  }
  if (pursue) {
    targetX = ball.x+ball.vx*.13;
    targetZ = ball.z+ball.vz*.13;
  }
  const x = targetX-player.x;
  const z = targetZ-player.z;
  const damping = Math.max(1.1,Math.hypot(x,z));
  steer(player,x/damping*.81,z/damping*.81,dt);
  if (!pursue || distance(player,ball) >= 1.15 || player.cooldown !== 0 || ball.y >= .82) return;
  const hasShot = Math.abs(goalX-ball.x) < pitch.length*.29;
  if (hasShot || freeKickTaker || keeperChase) {
    strike(player,{shot:hasShot,charge:.25});
  } else if (Math.hypot(ball.vx,ball.vz) < 2.6) {
    if (mode > 1 && (player.id%2 === 0 || Math.abs(ball.z) > pitch.width*.32)) {
      strike(player,{shot:false,charge:0});
    } else {
      player.angle = Math.atan2(-ball.z*.26,direction*4);
      const guide = Math.min(1,dt*13);
      ball.vx += (Math.cos(player.angle)*5-ball.vx)*guide;
      ball.vz += (Math.sin(player.angle)*5-ball.vz)*guide;
    }
  }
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
    setNotice(score[0] === score[1] ? 'Final · Empate' : score[0]>score[1] ? 'Final · Gana Azul' : 'Final · Gana Naranja');
    el('pause').textContent = 'Revancha';
    updateScore();
    return;
  }
  const chasers = [0,1].map(side => players.filter(p => p.side === side && !p.keeper)
    .sort((a,b) => distance(a,ball)-distance(b,ball))[0]);
  for (const player of players) {
    const input = assigned.get(player.id);
    if (input) {
      if (input.tackle && player.tackleCooldown === 0 && !restart) {
        player.tackle = .24;
        player.tackleCooldown = .95;
        player.tackleAngle = Math.hypot(input.x,input.z) > .12 ? Math.atan2(input.z,input.x) : player.angle;
      }
      steer(player,input.x,input.z,dt);
      if ((input.shot || input.pass) && player.tackle === 0 && canStrike(player) &&
          distance(player,ball) < 1.75 && ball.y < 1.1 && player.cooldown === 0) strike(player,input);
    } else {
      playCPU(player,chasers[player.side] === player,dt);
    }
    if (player.tackle <= 0) continue;
    player.tackle = Math.max(0,player.tackle-dt);
    const contact = tackleContact(player,players,ball);
    if (!contact) continue;
    player.tackle = 0;
    if (contact.kind === 'foul') {
      freeKick(contact.opponent,player);
      return;
    }
    kick(ball,player.tackleAngle,6.4,.3,player.id);
    player.cooldown = .28;
  }
  if (restart) {
    for (const p of players) {
      if (p.side === restart.side) continue;
      const gap = distance(p,ball);
      if (gap >= 2.25) continue;
      const angle = gap > .01 ? Math.atan2(p.z-ball.z,p.x-ball.x) : p.angle;
      p.x = clamp(ball.x+Math.cos(angle)*2.25,-pitch.length/2+.3,pitch.length/2-.3);
      p.z = clamp(ball.z+Math.sin(angle)*2.25,-pitch.width/2+.3,pitch.width/2-.3);
    }
    updateScore();
    return;
  }
  for (let i=0;i<players.length;i++) for (let j=i+1;j<players.length;j++) {
    const a = players[i];
    const b = players[j];
    const gap = distance(a,b);
    if (gap > .001 && gap < .83) {
      const amount = (.83-gap)/gap*.5;
      const x = (a.x-b.x)*amount;
      const z = (a.z-b.z)*amount;
      a.x += x; a.z += z; b.x -= x; b.z -= z;
    }
  }
  for (const p of [...players].sort((a,b) => distance(a,ball)-distance(b,ball))) {
    if (ball.y > .76 || distance(p,ball) >= .96 || p.cooldown > 0) continue;
    const speed = Math.hypot(ball.vx,ball.vz);
    if (speed > 8.5) {
      const gap = Math.max(.001,distance(p,ball));
      const nx = (ball.x-p.x)/gap;
      const nz = (ball.z-p.z)/gap;
      const hit = (ball.vx-p.vx)*nx+(ball.vz-p.vz)*nz;
      if (hit < 0) {
        ball.vx -= hit*1.08*nx;
        ball.vz -= hit*1.08*nz;
      }
    } else {
      const targetX = p.x+Math.cos(p.angle)*.79;
      const targetZ = p.z+Math.sin(p.angle)*.79;
      const response = Math.min(1,dt*13);
      ball.vx += (p.vx+(targetX-ball.x)*7-ball.vx)*response;
      ball.vz += (p.vz+(targetZ-ball.z)*7-ball.vz)*response;
      ball.last = p.id;
    }
    break;
  }
  const goal = ballStep(ball,dt,pitch);
  if (goal) {
    const side = goal === 'home' ? 0 : 1;
    score[side]++;
    setNotice(side === 0 ? '¡Gol de Azul!' : '¡Gol de Naranja!');
    reset(1-side);
    freeze = 1.15;
  }
  updateScore();
}
const cos = .78;
const sin = .626;
let cameraX = 0;
let cameraScale = 1;
let cameraDepth = 41;
function project(x,y,z) {
  const depth = cameraDepth+z*cos-y*sin;
  const scale = cameraScale/depth;
  return {x:width*.5+(x-cameraX)*scale,y:height*.52-(y*cos+z*sin)*scale,scale};
}
function path(vertices,fill,stroke,lineWidth=1) {
  ctx.beginPath();
  for (const [i,v] of vertices.entries()) {
    const p = project(...v);
    if (i === 0) ctx.moveTo(p.x,p.y); else ctx.lineTo(p.x,p.y);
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
function rectangle(x,z,x2,z2,color,stroke) {
  path([[x,0,z],[x2,0,z],[x2,0,z2],[x,0,z2],[x,0,z]],color,stroke,1.35);
}
function ellipse(x,y,rx,ry,color,stroke) {
  ctx.beginPath();
  ctx.ellipse(x,y,rx,ry,0,0,Math.PI*2);
  if (color) {ctx.fillStyle = color;ctx.fill();}
  if (stroke) {ctx.strokeStyle = stroke;ctx.lineWidth = 1.6;ctx.stroke();}
}
function line(a,b,color,size) {
  ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);
  ctx.strokeStyle=color;ctx.lineWidth=size;ctx.lineCap='round';ctx.stroke();
}
function field() {
  const sky = ctx.createLinearGradient(0,0,0,height);
  sky.addColorStop(0,'#07120f');
  sky.addColorStop(.52,'#1c3228');
  sky.addColorStop(1,'#070d0b');
  ctx.fillStyle = sky;
  ctx.fillRect(0,0,width,height);
  const L = pitch.length/2;
  const W = pitch.width/2;
  const scenery = Math.max(1,W/11);
  for (let row=9;row>=0;row--) {
    const z = W+3+row*1.1*scenery;
    const y = row*.63*scenery;
    path([[-L-13,y,z],[L+13,y,z],[L+13,y+.52,z+.84],[-L-13,y+.52,z+.84]],row%2 ? '#1a2a26' : '#263731');
    for (let i=0;i<68;i++) {
      if ((i*7+row*11)%13 < 4) continue;
      const p = project(-L-11+i*(2*L+22)/68,y+.45,z);
      ellipse(p.x,p.y,Math.max(.55,p.scale*.085),Math.max(.6,p.scale*.097),['#60827a','#435c53','#bac7ac','#8a785e'][(i*13+row)%4]);
    }
  }
  rectangle(-L-6,-W-4,L+6,W+3,'#243c34');
  rectangle(-L-3,-W-2,L+3,W+2,'#1d583c');
  for (let i=0;i<10;i++) {
    const x = -L+i*2*L/10;
    rectangle(x,-W,x+2*L/10,W,i%2 ? '#287e53' : '#2e8959');
  }
  for (let i=0;i<230;i++) {
    const x = (i*13.724)%(2*L)-L;
    const z = (i*7.953)%(2*W)-W;
    const p = project(x,0,z);
    ctx.fillStyle = i%2 ? '#e2ffe710' : '#061a1618';
    ctx.fillRect(p.x,p.y,Math.max(.8,p.scale*.10),1);
  }
  const white = '#e4f6def0';
  rectangle(-L,-W,L,W,null,white);
  path([[0,0,-W],[0,0,W]],null,white,1.6);
  const circle = Array.from({length:49},(_,i) => {
    const t = i/48*Math.PI*2;
    return [Math.cos(t)*Math.max(2.25,L*.15),0,Math.sin(t)*Math.max(2.25,L*.15)];
  });
  path(circle,null,white,1.5);
  const center = project(0,0,0);
  ellipse(center.x,center.y,center.scale*.105,center.scale*.07,white);
  for (const dir of [-1,1]) {
    rectangle(dir*L,-pitch.goal*.85,dir*(L-L*.29),pitch.goal*.85,null,white);
    rectangle(dir*L,-pitch.goal*.60,dir*(L-L*.12),pitch.goal*.60,null,white);
    const dot = project(dir*(L-L*.22),0,0);
    ellipse(dot.x,dot.y,dot.scale*.10,dot.scale*.075,white);
  }
  for (let i=0;i<8;i++) {
    const x = -L-4+i*(L+4)/4;
    path([[x,0,W+1.5],[x+(L+4)/4-.15,0,W+1.5],[x+(L+4)/4-.15,.75,W+1.5],[x,.75,W+1.5]],i%2 ? '#a8c34a' : '#162823');
  }
}
function goal(dir) {
  const x = dir*pitch.length/2;
  const back = x+dir*1.56;
  const w = pitch.goal/2;
  const h = pitch.bar;
  const mesh = '#e5f3e753';
  path([[x,0,-w],[back,0,-w],[back,0,w],[x,0,w]],'#0b241f40');
  for (let j=0;j<=10;j++) {
    const z = -w+j*w/5;
    path([[back,0,z],[back,h*.68,z],[x,h,z]],null,mesh,.7);
  }
  for (let j=0;j<=5;j++) {
    const f = j/5;
    path([[back,h*.68*f,-w],[back,h*.68*f,w]],null,mesh,.8);
    for (const z of [-w,w]) path([[x,h*f,z],[back,h*.68*f,z]],null,mesh,.8);
  }
  path([[x,0,-w],[x,h,-w],[x,h,w],[x,0,w]],null,'#edf8f4',2.4);
  path([[x,0,-w],[back,0,-w],[back,0,w],[x,0,w]],null,'#b5d6cd',1.1);
}
function renderPlayer(p) {
  const base = project(p.x,0,p.z);
  const selection = assigned.get(p.id);
  const s = base.scale;
  ellipse(base.x+s*.21,base.y+s*.13,s*.62,s*.27,'#01170f58');
  if (selection) {
    ellipse(base.x,base.y,s*.57,s*.27,'#05181265',selection.color);
    if (selection.charge > 0) {
      ctx.fillStyle = '#051812';
      ctx.fillRect(base.x-s*.55,base.y+s*.47,s*1.1,4);
      ctx.fillStyle = selection.color;
      ctx.fillRect(base.x-s*.55,base.y+s*.47,s*1.1*selection.charge/.75,4);
    }
  }
  const running = clamp(Math.hypot(p.vx,p.vz)/7.6,0,1);
  const dx = Math.cos(p.angle);
  const dz = Math.sin(p.angle);
  const joint = (side,y,forward) => project(p.x-dz*side+dx*forward,y,p.z+dx*side+dz*forward);
  const sliding = p.tackle > 0;
  const bob = sliding ? -.40 : Math.abs(Math.sin(p.gait))*.11*running;
  const skin = ['#be7f57','#915631','#d4a674'][p.id%3];
  for (const side of [-1,1]) {
    const stride = sliding ? .68 : Math.sin(p.gait)*side*.46*running+(side===1 ? Math.sin(p.kick/.26*Math.PI)*.75 : 0);
    const hip = joint(side*.22,.87+bob,0);
    const knee = joint(side*.22,.43+Math.max(0,stride)*.17,stride*.48);
    const toe = joint(side*.25,.11+Math.max(0,-stride)*.28,stride);
    line(hip,knee,dark[p.side],s*.24);
    line(knee,toe,'#e0f1df',s*.15);
    line(toe,{x:toe.x+dx*s*.155,y:toe.y-dz*s*.07},'#102124',s*.14);
  }
  const top = joint(0,1.42+bob,.11*running);
  const bottom = joint(0,.88+bob,0);
  for (const side of [-1,1]) {
    const shoulder = joint(side*.34,1.42+bob,0);
    const forearm = joint(side*.44,1.08+bob,Math.sin(p.gait)*side*.19*running);
    line(shoulder,forearm,skin,s*.15);
    const sleeve = joint(side*.38,1.28+bob,0);
    line(shoulder,sleeve,palette[p.side],s*.22);
  }
  line(top,bottom,palette[p.side],s*.60);
  line({x:top.x, y:top.y+s*.12},{x:top.x,y:bottom.y-s*.08},'#ffffff32',s*.10);
  const head = joint(0,1.77+bob,.13*running);
  ellipse(head.x,head.y,s*.207,s*.236,skin);
  ellipse(head.x-s*.023,head.y-s*.126,s*.19,s*.095,'#221e1b');
  if (selection) {
    ctx.beginPath();
    ctx.moveTo(head.x,head.y-s*.42);
    ctx.lineTo(head.x-5,head.y-s*.42-7);
    ctx.lineTo(head.x+5,head.y-s*.42-7);
    ctx.closePath();
    ctx.fillStyle = selection.color;
    ctx.fill();
  }
}
function renderBall() {
  const p = project(ball.x,ball.y,ball.z);
  const shadow = project(ball.x,0,ball.z);
  ellipse(shadow.x,shadow.y,shadow.scale*.30,shadow.scale*.14,'#07160c80');
  const radius = Math.max(3,p.scale*RADIUS);
  const material = ctx.createRadialGradient(p.x-radius*.34,p.y-radius*.40,0,p.x,p.y,radius);
  material.addColorStop(0,'#fffdec');
  material.addColorStop(.68,'#e8f3e7');
  material.addColorStop(1,'#889d98');
  ellipse(p.x,p.y,radius,radius,material,'#213b30');
  const t = (ball.x+ball.z)*1.3;
  ellipse(p.x+Math.cos(t)*radius*.35,p.y+Math.sin(t)*radius*.34,radius*.27,radius*.20,'#344b43');
}
function render() {
  const rect = canvas.getBoundingClientRect();
  width = rect.width;
  height = rect.height;
  const ratio = Math.min(devicePixelRatio || 1,2);
  if (canvas.width !== Math.round(width*ratio) || canvas.height !== Math.round(height*ratio)) {
    canvas.width = Math.round(width*ratio);
    canvas.height = Math.round(height*ratio);
  }
  ctx.setTransform(ratio,0,0,ratio,0,0);
  const pan = pitch.length*.05;
  cameraX += ((phase === 'intro' ? -pan*.8 : clamp(ball.x*.105,-pan,pan))-cameraX)*.1;
  cameraDepth = 41*pitch.length/34;
  cameraScale = Math.min(width*.89,height*1.56);
  field();
  goal(-1);
  goal(1);
  const objects = players.map(p => ({z:p.z,paint:() => renderPlayer(p)}));
  objects.push({z:ball.z,paint:renderBall});
  objects.sort((a,b) => b.z-a.z);
  for (const object of objects) object.paint();
  const shade = ctx.createLinearGradient(0,0,0,height);
  shade.addColorStop(0,'#060e0e53');
  shade.addColorStop(.4,'#060e0e00');
  shade.addColorStop(.78,'#060e0e00');
  shade.addColorStop(1,'#060e0e75');
  ctx.fillStyle = shade;
  ctx.fillRect(0,0,width,height);
}
let last = performance.now();
let accumulator = 0;
function frame(now) {
  accumulator += Math.min(.05,(now-last)/1000);
  last = now;
  while (accumulator >= STEP) {
    simulate(STEP);
    accumulator -= STEP;
  }
  render();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
