import type { Vector3 } from 'three';

const UPDATE_INTERVAL = 0.25; // seconds
const HOLD = 1;               // seconds a new name must last before it shows: crossing a junction reads the side street for a moment
const HOLD_NONE = 2.5;        // seconds without a name before the last one goes away: a roundabout's ring has none
const JUMP = 50;              // meters: the car was moved (Go to, a new starting point), so the name changes at once

export interface StreetReadout {
  update(dt: number, carPosition: Vector3): void;
}

export function createStreetReadout(findStreet: (x: number, z: number) => string | null): StreetReadout {
  const readout = document.getElementById('street')!;
  let updateIn = 0;
  let shown: string | null = null, pending: string | null = null, pendingFor = 0;
  let lastX = Infinity, lastZ = Infinity;

  return {
    update(dt, carPosition) {
      updateIn -= dt;
      if (updateIn > 0) return;
      updateIn = UPDATE_INTERVAL;

      const { x, z } = carPosition, name = findStreet(x, z);
      const jumped = Math.hypot(x - lastX, z - lastZ) > JUMP;
      lastX = x;
      lastZ = z;
      pendingFor = name === pending ? pendingFor + UPDATE_INTERVAL : 0;
      pending = name;
      if (name === shown || (shown !== null && !jumped && pendingFor < (name ? HOLD : HOLD_NONE))) return;
      shown = name;
      readout.hidden = !name;
      if (name) readout.textContent = name;
    },
  };
}
