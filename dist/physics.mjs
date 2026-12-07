export const FIELD = {length:34,width:22,goal:6.4,bar:2.45};
export const RADIUS = .24;
export const STEP = 1/120;
export const clamp = (n,low,high) => Math.max(low,Math.min(high,n));
export const distance = (a,b) => Math.hypot(a.x-b.x,a.z-b.z);
export const createBall = () => ({x:0,y:RADIUS,z:0,vx:0,vy:0,vz:0,spin:0,last:null});
function collidePost(ball,x,z,bar) {
  const dx = ball.x-x;
  const dz = ball.z-z;
  const gap = Math.hypot(dx,dz);
  const reach = RADIUS + .105;
  if (gap >= reach || gap < 1e-6 || ball.y > bar) return;
  const nx = dx/gap;
  const nz = dz/gap;
  ball.x = x + nx*reach;
  ball.z = z + nz*reach;
  const impact = ball.vx*nx + ball.vz*nz;
  if (impact >= 0) return;
  ball.vx -= 1.74*impact*nx;
  ball.vz -= 1.74*impact*nz;
}
export function kick(ball,angle,speed,lift,owner) {
  ball.vx = Math.cos(angle)*speed + ball.vx*.13;
  ball.vz = Math.sin(angle)*speed + ball.vz*.13;
  ball.vy = lift;
  ball.spin = Math.sin(angle)*.12;
  ball.last = owner;
}
export function ballStep(ball,dt,field=FIELD) {
  const air = ball.y > RADIUS+.005 || ball.vy > .24;
  const resistance = Math.exp(-dt*(air ? .19 : 1.18));
  const curve = ball.spin*dt;
  const vx = ball.vx;
  ball.vx = (vx-ball.vz*curve)*resistance;
  ball.vz = (ball.vz+vx*curve)*resistance;
  ball.spin *= Math.exp(-dt*(air ? .35 : 2));
  ball.vy -= 9.81*dt;
  ball.x += ball.vx*dt;
  ball.z += ball.vz*dt;
  ball.y += ball.vy*dt;
  if (ball.y < RADIUS) {
    ball.y = RADIUS;
    ball.vy = ball.vy < -1.12 ? -ball.vy*.47 : 0;
  }
  const end = Math.sign(ball.x)*field.length/2;
  if (Math.abs(ball.x-end) < .36) {
    collidePost(ball,end,-field.goal/2,field.bar);
    collidePost(ball,end,field.goal/2,field.bar);
  }
  const limit = field.length/2;
  if (Math.abs(ball.z) < field.goal/2 && Math.abs(Math.abs(ball.x)-limit) < RADIUS+.09) {
    const dy = ball.y-field.bar;
    const dx = ball.x-Math.sign(ball.x)*limit;
    const d = Math.hypot(dx,dy);
    if (d > 1e-6 && d < RADIUS+.09) {
      const nx = dx/d;
      const ny = dy/d;
      const impact = ball.vx*nx+ball.vy*ny;
      if (impact < 0) {
        ball.vx -= 1.7*impact*nx;
        ball.vy -= 1.7*impact*ny;
      }
      ball.x += nx*(RADIUS+.09-d);
      ball.y += ny*(RADIUS+.09-d);
    }
  }
  if (Math.abs(ball.x) > limit+RADIUS) {
    if (Math.abs(ball.z) < field.goal/2-RADIUS && ball.y < field.bar-RADIUS) return ball.x > 0 ? 'home' : 'away';
    ball.x = Math.sign(ball.x)*(limit+RADIUS);
    ball.vx *= -.65;
  }
  if (Math.abs(ball.z) > field.width/2+RADIUS) {
    ball.z = Math.sign(ball.z)*(field.width/2+RADIUS);
    ball.vz *= -.70;
  }
  return null;
}
