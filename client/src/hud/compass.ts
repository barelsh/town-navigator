import * as THREE from 'three';

const COMPASS_POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

export interface Compass {
  update(heading: number): void;
}

export function createCompass(): Compass {
  const arrow = document.getElementById('compass-arrow')!;
  const reading = document.getElementById('compass-reading')!;

  return {
    update(heading) {
      // Car forward is (sin, cos) in (x, z) and north is -z, so bearing = 180° - heading.
      const bearing = THREE.MathUtils.euclideanModulo(180 - THREE.MathUtils.radToDeg(heading), 360);

      // North stays at the top, at the red dot; the arrow turns to the car's bearing.
      arrow.setAttribute('transform', `rotate(${bearing})`);

      const degrees = Math.round(bearing) % 360;
      reading.textContent = `${degrees}° ${COMPASS_POINTS[Math.round(bearing / 45) % 8]}`;
    },
  };
}
