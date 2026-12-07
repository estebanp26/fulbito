import {test} from 'node:test';
import assert from 'node:assert/strict';
import {formation,keyboardAxes,MODES,tackleContact,presetPositions,movePosition} from './dist/rules.mjs';
import {ballStep,createBall,kick,STEP} from './dist/physics.mjs';

test('vertical keys follow the broadcast camera', () => {
  for (const key of ['w','arrowup']) assert.equal(keyboardAxes(new Set([key])).z,1);
  for (const key of ['s','arrowdown']) assert.equal(keyboardAxes(new Set([key])).z,-1);
});
test('every mode has the selected number of players and its own goal line', () => {
  for (const mode of [1,3,5,11]) {
    const {field} = MODES[mode];
    for (const side of [0,1]) {
      const squad = formation(mode,side);
      assert.equal(squad.length,mode);
      assert.equal(squad.filter(p => p.keeper).length,Number(mode>1));
      for (const p of squad) {
        assert.ok(p.x*(side ? 1 : -1) > 0);
        assert.ok(Math.abs(p.x) < field.length/2 && Math.abs(p.z) < field.width/2);
      }
    }
    const ball = createBall();
    ball.x = field.length/2-.8;
    kick(ball,0,17,0,0);
    let goal = null;
    for (let i=0;i<24 && !goal;i++) goal = ballStep(ball,STEP,field);
    assert.equal(goal,'home');
  }
});
test('a tackle distinguishes hitting the ball first, hitting a rival, and missing', () => {
  const player = {x:0,z:0,angle:0,side:0};
  const opponent = {x:1,z:0,side:1};
  const ball = {...createBall(),x:.6};
  assert.equal(tackleContact(player,[opponent],ball).kind,'ball');
  ball.x = 2;
  assert.deepEqual(tackleContact(player,[opponent],ball),{kind:'foul',opponent});
  assert.equal(tackleContact(player,[{...opponent,side:0}],ball),null);
});

test('each preset fits its team and custom positions carry into both sides of the match', () => {
  for (const mode of [1,3,5,11]) {
    for (const shape of Object.keys(MODES[mode].shapes)) {
      assert.equal(presetPositions(mode,shape).length,mode);
    }
  }
  const original = presetPositions(11,'4–2–3–1');
  const adjusted = movePosition(original,10,{depth:.12,lane:.7});
  assert.notDeepEqual(adjusted,original);
  const home = formation(11,0,adjusted)[10];
  const away = formation(11,1,adjusted)[10];
  assert.equal(home.x,-away.x);
  assert.equal(home.z,17.5);
  assert.equal(movePosition(original,10,original[1]),original);
});
