import {test} from 'node:test';
import assert from 'node:assert/strict';
import {formation,keyboardAxes,MODES,tackleContact,presetPositions,movePosition,assignControllers} from './dist/rules.mjs';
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

test('assignControllers auto-switches control when a teammate gains possession', () => {
  const players = [
    {id:0,side:0,x:-12,z:0,keeper:true},
    {id:1,side:0,x:-4,z:-2,keeper:false},
    {id:2,side:0,x:3,z:2,keeper:false},
    {id:3,side:1,x:12,z:0,keeper:true},
  ];
  const ball = {...createBall(),x:-4,z:-2,owner:1};
  const controls = new Map();
  const kb = {id:'keyboard',side:0,x:0,z:0,held:false,pass:0,shot:0,change:0,tackle:0};
  const padColors = ['#dafa64','#fff2a5'];

  // Initially controls player 1
  let assigned = assignControllers({
    inputs:[kb], controls, players, ball, dt:1/60, lastPasserBySide:{0:null,1:null}, padColors, keyboardId:'keyboard'
  });
  assert.ok(assigned.has(1));

  // Teammate 2 receives pass and gains ball.owner
  ball.x = 3;
  ball.z = 2;
  ball.owner = 2;
  assigned = assignControllers({
    inputs:[kb], controls, players, ball, dt:1/60, lastPasserBySide:{0:'keyboard',1:null}, padColors, keyboardId:'keyboard'
  });
  assert.ok(assigned.has(2));
  assert.ok(!assigned.has(1));
});

test('assignControllers switches only the passing human without stealing another human teammate', () => {
  const players = [
    {id:0,side:0,x:-12,z:0,keeper:true},
    {id:1,side:0,x:-3,z:-3,keeper:false},
    {id:2,side:0,x:-2,z:3,keeper:false},
    {id:3,side:0,x:5,z:0,keeper:false},
  ];
  const ball = {...createBall(),x:5,z:0,owner:null};
  const controls = new Map([
    ['pad-a',{side:0,player:1,charge:0,pass:0,shot:0,change:0,tackle:0}],
    ['pad-b',{side:0,player:2,charge:0,pass:0,shot:0,change:0,tackle:0}],
  ]);
  const inputs = [
    {id:'pad-a',side:0,x:0,z:0,held:false,pass:1,shot:0,change:0,tackle:0},
    {id:'pad-b',side:0,x:0,z:0,held:false,pass:0,shot:0,change:0,tackle:0},
  ];
  ball.owner = 3;
  const assigned = assignControllers({
    inputs, controls, players, ball, dt:1/60, lastPasserBySide:{0:'pad-a',1:null}, padColors:['#dafa64','#fff2a5'], keyboardId:'keyboard'
  });
  assert.equal(controls.get('pad-a').player, 3);
  assert.equal(controls.get('pad-b').player, 2);
  assert.ok(assigned.has(3));
  assert.ok(assigned.has(2));
});
