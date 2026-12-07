const room = new URLSearchParams(location.search).get('mando');
const id = sessionStorage.getItem('pad-id') || Array.from(crypto.getRandomValues(new Uint8Array(12)), n => n.toString(16).padStart(2,'0')).join('');
sessionStorage.setItem('pad-id', id);
const input = {id,side:0,x:0,z:0,held:false,pass:0,shot:0,change:0,tackle:0};
const status = document.querySelector('#connection');
const stick = document.querySelector('#stick');
const knob = stick.firstElementChild;
let pointer = null;
let sending = false;
const sides = [...document.querySelectorAll('[data-side]')];
function select(side) {
  input.side = side;
  for (const button of sides) button.setAttribute('aria-pressed',Number(button.dataset.side) === side);
}
for (const button of sides) button.onclick = () => select(Number(button.dataset.side));
select(0);
function move(event) {
  const rect = stick.getBoundingClientRect();
  const radius = rect.width * .32;
  const x = (event.clientX-rect.left-rect.width/2)/radius;
  const z = (event.clientY-rect.top-rect.height/2)/radius;
  const magnitude = Math.max(1,Math.hypot(x,z));
  input.x = x/magnitude;
  input.z = z/magnitude;
  knob.style.transform = 'translate(' + input.x*radius + 'px,' + input.z*radius + 'px)';
}
function release() {
  pointer = null;
  input.x = 0;
  input.z = 0;
  input.held = false;
  knob.style.transform = '';
}
stick.onpointerdown = event => {
  if (pointer !== null) return;
  pointer = event.pointerId;
  stick.setPointerCapture(pointer);
  move(event);
};
stick.onpointermove = event => { if (event.pointerId === pointer) move(event); };
for (const name of ['pointerup','pointercancel','lostpointercapture']) {
  stick.addEventListener(name,event => { if (event.pointerId === pointer) release(); });
}
for (const action of ['pass','change','tackle']) {
  document.querySelector('#'+action).onclick = () => { input[action]++; };
}
const shot = document.querySelector('#shot');
shot.onpointerdown = event => {
  shot.setPointerCapture(event.pointerId);
  input.held = true;
};
shot.onpointerup = () => {
  if (input.held) input.shot++;
  input.held = false;
};
shot.onpointercancel = () => { input.held = false; };
shot.onclick = event => { if (event.detail === 0 && !event.pointerType) input.shot++; };
window.addEventListener('blur',release);
document.addEventListener('visibilitychange',() => { if (document.hidden) release(); });
async function send() {
  if (sending) return;
  sending = true;
  try {
    const response = await fetch('/api/pad?room='+encodeURIComponent(room),{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input),
      signal:AbortSignal.timeout(1500)
    });
    status.textContent = response.ok ? 'Conectado' : response.status === 409 ? 'Sala llena' : 'Sala no disponible';
  } catch {
    status.textContent = 'Reconectando…';
  } finally {
    sending = false;
  }
}
setInterval(send,30);
send();
