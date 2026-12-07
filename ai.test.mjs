import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeTeamAI } from './dist/ai.mjs';
import { createBall, distance, FIELD } from './dist/physics.mjs';
import { formation, MODES } from './dist/rules.mjs';

function makeSquad(mode, side) {
  return formation(mode, side).map((spot, i) => ({
    id: side * mode + i,
    number: i + 1,
    side,
    ...spot,
    homeX: spot.x,
    homeZ: spot.z,
    vx: 0,
    vz: 0,
    angle: side ? Math.PI : 0,
  cooldown: 0,
    tackle: 0,
    tackleCooldown: 0,
  }));
}

test('full-team AI assigns active pressing, cover, and marking roles to all rival bots (no static bots)', () => {
  const mode = 5;
  const pitch = MODES[mode].field;
  const players = [...makeSquad(mode, 0), ...makeSquad(mode, 1)];
  // Blue forward has the ball deep in Orange half
  const carrier = players[4];
  carrier.x = 12;
  carrier.z = -3;
  // Another Blue attacker pushes forward on opposite wing
  players[3].x = 10;
  players[3].z = 6;

  const ball = { ...createBall(), x: 12.6, z: -3, owner: carrier.id, last: carrier.id, lastSide: 0 };
  const assigned = new Map([[carrier.id, { x: 1, z: 0 }]]);

  const decisions = computeTeamAI({ players, ball, pitch, mode, assigned, restart: null });
  const orangeOutfield = players.filter((p) => p.side === 1 && !p.keeper);

  // Every single Orange outfielder must receive an active tactical target away from its static home spot
  let activeMovedCount = 0;
  for (const bot of orangeOutfield) {
    const dec = decisions.get(bot.id);
    assert.ok(dec, `Missing decision for bot ${bot.id}`);
    const shiftFromHome = Math.hypot(dec.targetX - bot.homeX, dec.targetZ - bot.homeZ);
    if (shiftFromHome > 1.0) activeMovedCount++;
  }
  assert.equal(activeMovedCount, orangeOutfield.length);
  // At least one rival bot must target pressing the ball directly
  assert.ok(orangeOutfield.some((bot) => distance(decisions.get(bot.id) ? { x: decisions.get(bot.id).targetX, z: decisions.get(bot.id).targetZ } : bot, ball) < 1.5));
});

test('CPU teammates make forward attacking support runs when team has possession', () => {
  const mode = 5;
  const pitch = MODES[mode].field;
  const players = [...makeSquad(mode, 0), ...makeSquad(mode, 1)];
  const carrier = players[2];
  carrier.x = 4;
  carrier.z = 0;

  const ball = { ...createBall(), x: 4.58, z: 0, owner: carrier.id, last: carrier.id, lastSide: 0 };
  const assigned = new Map([[carrier.id, { x: 1, z: 0 }]]);

  const decisions = computeTeamAI({ players, ball, pitch, mode, assigned, restart: null });
  const blueOutfieldMates = players.filter((p) => p.side === 0 && !p.keeper && p.id !== carrier.id);

  // Support runners should push ahead of their homeX into open attacking lanes
  const forwardRunners = blueOutfieldMates.filter((mate) => decisions.get(mate.id).targetX > mate.homeX + 2.5);
  assert.ok(forwardRunners.length >= 2);
});

test('AI ball carrier shoots when in clear scoring range and passes under pressure', () => {
  const mode = 3;
  const pitch = MODES[mode].field;
  const players = [...makeSquad(mode, 0), ...makeSquad(mode, 1)];

  // Case 1: Orange striker has clear shot inside range
  const shooter = players[5];
  shooter.x = -pitch.length * 0.3;
  shooter.z = 1;
  players[1].z = 6; // Defender out of the shooting lane
  const ballShot = { ...createBall(), x: shooter.x - 0.58, z: 1, owner: shooter.id, last: shooter.id, lastSide: 1 };
  const shotDecisions = computeTeamAI({ players, ball: ballShot, pitch, mode, assigned: new Map(), restart: null });
  assert.equal(shotDecisions.get(shooter.id).wantShot, true);

  // Case 2: Orange carrier in midfield is closely pressed by Blue defender with an open teammate ahead
  shooter.x = 4;
  shooter.z = 0;
  players[1].x = 2.0; // Blue pressing defender right in front
  players[1].z = 0.2;
  players[4].x = -3; // Open Orange teammate upfield
  players[4].z = -6;
  const ballPass = { ...createBall(), x: 3.4, z: 0, owner: shooter.id, last: shooter.id, lastSide: 1 };
  const passDecisions = computeTeamAI({ players, ball: ballPass, pitch, mode, assigned: new Map(), restart: null });
  assert.equal(passDecisions.get(shooter.id).wantPass, true);
  assert.equal(passDecisions.get(shooter.id).passTarget, players[4].id);
});
