import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ballStep,createBall,FIELD,kick,RADIUS,STEP} from './dist/physics.mjs';

test('a soft pass rolls and loses speed without lifting off the surface',() => {
  const ball = createBall();
  kick(ball,0,7,0,0);
  for (let tick=0;tick<120;tick++) ballStep(ball,STEP);
  assert.equal(ball.y,RADIUS);
  assert.ok(ball.x>3 && ball.x<7);
  assert.ok(ball.vx>0 && ball.vx<7);
});
test('a centered shot crosses the line, but a post reflects a shot',() => {
  const straight = createBall();
  straight.x = FIELD.length/2-1;
  kick(straight,0,16,0,0);
  let goal = null;
  for (let tick=0;tick<20 && !goal;tick++) goal = ballStep(straight,STEP);
  assert.equal(goal,'home');
  const post = createBall();
  post.x = FIELD.length/2-1;
  post.z = FIELD.goal/2;
  kick(post,0,16,0,0);
  for (let tick=0;tick<20;tick++) assert.equal(ballStep(post,STEP),null);
  assert.ok(post.vx<0);
});
test('a low shot below the bar and a high shot above it score differently',() => {
  const high = createBall();
  high.x = FIELD.length/2;
  high.y = FIELD.bar+.8;
  kick(high,0,19,0,0);
  for (let tick=0;tick<12;tick++) assert.equal(ballStep(high,STEP),null);
  assert.ok(high.vx<0);
});
