const METERS_PER_SECOND_TO_KMH = 3.6;
const PILL_LOCKED = 'AUTO-STEER';
const PILL_FREE = 'FREE STEER';

export interface SpeedDisplay {
  update(speed: number): void;
  /** Shows the AUTO-STEER pill while Stick to roads is on; it reads FREE STEER while the car steers freely in a junction zone. */
  setRoadLock(on: boolean, free?: boolean): void;
}

export function createSpeedDisplay(): SpeedDisplay {
  const element = document.getElementById('speed')!;
  const pill = document.getElementById('road-pill')!;

  return {
    update(speed) {
      element.textContent = String(Math.round(Math.abs(speed) * METERS_PER_SECOND_TO_KMH));
    },
    setRoadLock(on, free = false) {
      pill.hidden = !on;
      const isFree = on && free;
      pill.classList.toggle('free', isFree);
      const text = isFree ? PILL_FREE : PILL_LOCKED;
      if (pill.textContent !== text) pill.textContent = text; // called every frame: write only on change
    },
  };
}
