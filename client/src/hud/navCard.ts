// The navigation card in the top-right corner (TN-39, TN-46): the next turn with a countdown, the turn after it when it is
// close, and the distance and time left. Messages (calculating, rerouting, arrived, errors) replace the turn.
//
// The text refreshes 4 times a second, like the location readout, and the bar under the turn moves every frame. The card's
// elements stay: each part is rewritten only when its own text changes, so the bar, its pulse and the stop button aren't
// replaced under the driver's eyes (or finger) each time the distance ticks.

import { formatDistance, formatDuration, formatLength } from '../nav/routeProgress.ts';
import type { NavView } from '../nav/navigation.ts';
import { CROSS, glyphIcon } from './icons.ts';

const UPDATE_INTERVAL = 0.25; // s
const PULSE_AT = [150, 50];   // m before a maneuver
const NEAR = 500;             // m: the bar under the turn fills over this distance

export interface NavCard {
  update(dt: number, view: NavView): void;
}

export function createNavCard({ onStop }: { onStop(): void }): NavCard {
  const card = document.getElementById('nav-card')!;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let updateIn = 0;
  let pulseKey = '', pulseBand = 0;
  let filled = '';

  const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

  const stop = `<button class="nav-stop" type="button" aria-label="Stop navigation">${CROSS}</button>`;
  card.innerHTML = '<div class="nav-now" hidden></div><div class="nav-then" hidden></div><div class="nav-near" hidden><i></i></div>'
    + `<div class="nav-foot" hidden><div></div>${stop}</div>`
    + `<div class="nav-msg" hidden><span class="nav-glyph" aria-hidden="true"></span><span dir="auto"></span>${stop}</div>`;
  const part = (selector: string) => card.querySelector<HTMLElement>(selector)!;
  const now = part('.nav-now'), then = part('.nav-then'), near = part('.nav-near'), bar = part('.nav-near i');
  const foot = part('.nav-foot'), goal = part('.nav-foot div'), msg = part('.nav-msg');
  const msgGlyph = part('.nav-msg .nav-glyph'), msgText = part('.nav-msg [dir]');

  const written = new Map<HTMLElement, string>();
  const write = (element: HTMLElement, html: string) => {
    if (written.get(element) === html) return;
    written.set(element, html);
    element.innerHTML = html;
  };

  function render(view: NavView): void {
    if (view.kind === 'hidden') return;
    const turn = view.kind === 'turn';
    now.hidden = near.hidden = foot.hidden = !turn;
    then.hidden = !turn || !view.then;
    msg.hidden = turn;
    if (!turn) {
      write(msgGlyph, glyphIcon(view.glyph));
      write(msgText, esc(view.text));
      msg.classList.toggle('error', view.error);
      return;
    }
    const distance = formatDistance(view.distance);
    const road = view.road ? `<bdi class="nav-road">${esc(view.road)}</bdi>` : '';
    write(now, `<span class="nav-glyph" aria-hidden="true">${glyphIcon(view.glyph)}</span>`
      + `<div class="nav-dist${distance.length > 5 ? ' long' : ''}">${esc(distance)}</div>`
      + `<div class="nav-turn"><span class="nav-what">${esc(view.text)}${road && ' onto'}</span>${road}</div>`);
    if (view.then) write(then, `then <span aria-hidden="true">${glyphIcon(view.then.glyph)}</span><b>${esc(view.then.text)}</b>`);
    write(goal, `<bdi class="nav-dest">${esc(view.destination)}</bdi>`
      + `<span class="nav-left">${esc(formatLength(view.left))} · ${esc(formatDuration(view.eta))}</span>`);
  }

  card.addEventListener('click', e => {
    if ((e.target as HTMLElement).closest('.nav-stop')) onStop();
  });
  card.addEventListener('animationend', () => card.classList.remove('pulse')); // once per band: showing the bar again must not replay it

  return {
    update(dt, view) {
      updateIn -= dt;
      // Show and hide at once, and move the bar every frame; refresh the text 4 times a second.
      const visible = view.kind !== 'hidden';
      if (visible === card.hidden || updateIn <= 0) {
        updateIn = UPDATE_INTERVAL;
        render(view);
        card.hidden = !visible;
        card.classList.toggle('error', view.kind === 'message' && view.error);
      }
      if (view.kind !== 'turn') { pulseKey = ''; return; }
      const fill = `scaleX(${(1 - Math.min(Math.max(view.distance, 0), NEAR) / NEAR).toFixed(4)})`;
      if (fill !== filled) bar.style.transform = filled = fill;
      const band = PULSE_AT.filter(at => view.distance < at).length;
      if (view.key !== pulseKey) { pulseKey = view.key; pulseBand = band; return; } // a new maneuver: no pulse for being close already
      if (band > pulseBand) {
        pulseBand = band;
        if (!reducedMotion.matches) {
          card.classList.remove('pulse');
          void card.offsetWidth; // restart the animation
          card.classList.add('pulse');
        }
      }
    },
  };
}
