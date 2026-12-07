import {clamp, distance, FIELD} from './physics.mjs';

export const MODES = {
  1: {field:{...FIELD,length:24,width:16,goal:4.4,bar:2.05}, shapes:{'Libre':[[.40,1]]}},
  3: {field:FIELD, shapes:{'1–1':[[.65,1],[.24,1]],'0–2':[[.31,2]]}},
  5: {field:{...FIELD,length:48,width:30,goal:6.7}, shapes:{
    '2–1–1':[[.68,2],[.43,1],[.21,1]],'2–2':[[.67,2],[.28,2]],'1–2–1':[[.70,1],[.47,2],[.20,1]]
  }},
  11: {field:{...FIELD,length:78,width:50,goal:7.32}, shapes:{
    '4–3–3':[[.71,4],[.46,3],[.21,3]],'4–4–2':[[.71,4],[.44,4],[.21,2]],
    '3–5–2':[[.73,3],[.46,5],[.21,2]],'4–2–3–1':[[.74,4],[.55,2],[.34,3],[.14,1]],
    '5–3–2':[[.72,5],[.44,3],[.20,2]]
  }}
};

export function defaultShape(mode) {
  return Object.keys(MODES[mode].shapes)[0];
}

export function presetPositions(mode, shape=defaultShape(mode)) {
  const rows = MODES[mode].shapes[shape] ?? MODES[mode].shapes[defaultShape(mode)];
  const positions = mode > 1 ? [{depth:.91,lane:0}] : [];
  for (const [depth,count] of rows) {
    for (let i=0;i<count;i++) {
      const lane = (2*i-count+1)/(count+1);
      positions.push({depth:depth + (count > 1 ? Math.abs(lane)*.10 : 0),lane});
    }
  }
  return positions;
}

export function movePosition(positions,index,target) {
  if (!positions[index] || !target || !Number.isFinite(target.depth) || !Number.isFinite(target.lane)) return positions;
  const minimumDepth = positions.length > 1 && index === 0 ? .64 : .06;
  const point = {depth:clamp(target.depth,minimumDepth,.96),lane:clamp(target.lane,-.92,.92)};
  if (positions.some((p,i) => i !== index && Math.hypot(p.depth-point.depth,p.lane-point.lane) < .12)) return positions;
  return positions.map((p,i) => i === index ? point : p);
}

export function formation(mode,side,positions) {
  const {field} = MODES[mode];
  const valid = Array.isArray(positions) && positions.length === mode &&
    positions.every(p => p && Number.isFinite(p.depth) && Number.isFinite(p.lane));
  return (valid ? positions : presetPositions(mode)).map(({depth,lane},i) => ({
    x:(side ? 1 : -1)*clamp(depth,.06,.96)*field.length/2,
    z:clamp(lane,-.92,.92)*field.width/2,
    keeper:mode > 1 && i === 0
  }));
}

export function keyboardAxes(keys) {
  return {
    x: Number(keys.has('d') || keys.has('arrowright'))-Number(keys.has('a') || keys.has('arrowleft')),
    z: Number(keys.has('w') || keys.has('arrowup'))-Number(keys.has('s') || keys.has('arrowdown'))
  };
}

export function tackleContact(player, opponents, ball) {
  const angle = player.tackleAngle ?? player.angle;
  const foot = {x:player.x+Math.cos(angle)*.58,z:player.z+Math.sin(angle)*.58};
  const opponent = opponents.filter(p => p.side !== player.side && distance(p,foot) < .78)
    .sort((a,b) => distance(a,foot)-distance(b,foot))[0];
  const ballGap = ball.y < .68 ? distance(ball,foot) : Infinity;
  if (ballGap <= .57 && (!opponent || ballGap <= distance(opponent,foot)-.07)) return {kind:'ball'};
  if (opponent) return {kind:'foul',opponent};
  return null;
}

export function assignControllers({ inputs, controls, players, ball, dt, lastPasserBySide, padColors, keyboardId }) {
  for (const id of controls.keys()) {
    if (!inputs.some((input) => input.id === id)) controls.delete(id);
  }

  const validPlayerIds = new Set(players.map((p) => p.id));
  const occupied = new Set();

  for (const input of inputs) {
    let state = controls.get(input.id);
    if (!state || state.side !== input.side) {
      state = {
        side: input.side,
        player: null,
        charge: 0,
        pass: input.pass,
        shot: input.shot,
        change: input.change,
        tackle: input.tackle,
      };
      controls.set(input.id, state);
    }
    if (state.player !== null && !validPlayerIds.has(state.player)) {
      state.player = null;
    }
    if (state.player !== null) occupied.add(state.player);
  }

  for (const input of inputs) {
    const state = controls.get(input.id);
    if (state.change !== input.change || state.player === null) {
      const candidates = players
        .filter((p) => p.side === state.side && !occupied.has(p.id))
        .sort((a, b) => distance(a, ball) - distance(b, ball));
      if (candidates.length) {
        occupied.delete(state.player);
        state.player = candidates[0].id;
        occupied.add(state.player);
      }
    }
  }

  // Auto-switch: when a teammate gains possession of the ball and is not yet controlled by a human
  const carrier = ball.owner !== null ? players.find((p) => p.id === ball.owner) || null : null;
  if (carrier && !occupied.has(carrier.id)) {
    const sideInputs = inputs.filter((input) => controls.get(input.id)?.side === carrier.side);
    if (sideInputs.length > 0) {
      const preferredId = lastPasserBySide?.[carrier.side];
      let chosen = sideInputs.find((input) => input.id === preferredId);
      if (!chosen) {
        chosen = [...sideInputs].sort((a, b) => {
          const pa = players.find((p) => p.id === controls.get(a.id)?.player);
          const pb = players.find((p) => p.id === controls.get(b.id)?.player);
          return (pa ? distance(pa, carrier) : Infinity) - (pb ? distance(pb, carrier) : Infinity);
        })[0];
      }
      if (chosen) {
        const chosenState = controls.get(chosen.id);
        occupied.delete(chosenState.player);
        chosenState.player = carrier.id;
        occupied.add(carrier.id);
      }
    }
  }

  const assigned = new Map();
  for (const [index, input] of inputs.entries()) {
    const state = controls.get(input.id);
    const charge = state.charge;
    state.charge = input.held ? Math.min(0.75, charge + dt) : 0;
    if (state.player !== null) {
      assigned.set(state.player, {
        controllerId: input.id,
        x: input.x,
        z: input.id === keyboardId ? input.z : -input.z,
        tackle: state.tackle !== input.tackle,
        pass: state.pass !== input.pass,
        shot: state.shot !== input.shot,
        charge,
        color: padColors[index % padColors.length],
      });
    }
    Object.assign(state, {
      pass: input.pass,
      shot: input.shot,
      change: input.change,
      tackle: input.tackle,
    });
  }
  return assigned;
}
