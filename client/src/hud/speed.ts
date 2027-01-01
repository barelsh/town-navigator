const METERS_PER_SECOND_TO_KMH = 3.6;

export interface SpeedDisplay {
  update(speed: number): void;
  setLimit(kmh: number): void;
  /** The Stick to roads button reads On or Off, and Free while a locked car steers freely in a junction zone. */
  setRoadLock(on: boolean, free?: boolean): void;
  /** Calls `toggle` when the Stick to roads button is clicked. */
  onRoadLockClick(toggle: () => void): void;
}

export function createSpeedDisplay(): SpeedDisplay {
  const element = document.getElementById('speed')!;
  const limit = document.getElementById('limit')!;
  const cell = document.getElementById('road-pill')!;
  const steering = document.getElementById('steering')!;
  let shown = '';

  return {
    update(speed) {
      const text = String(Math.round(Math.abs(speed) * METERS_PER_SECOND_TO_KMH));
      if (text !== shown) element.textContent = shown = text; // called every frame: write only on change
    },
    setLimit(kmh) {
      limit.textContent = String(kmh);
    },
    setRoadLock(on, free = false) {
      const isFree = on && free;
      cell.classList.toggle('free', isFree);
      const text = isFree ? 'Free' : on ? 'On' : 'Off';
      if (steering.textContent !== text) { // called every frame: write only on change
        steering.textContent = text;
        cell.setAttribute('aria-pressed', String(on));
      }
    },
    onRoadLockClick(toggle) {
      cell.addEventListener('mousedown', e => e.preventDefault()); // a click leaves the focus, and the keys, with the car
      cell.addEventListener('click', toggle);
    },
  };
}
