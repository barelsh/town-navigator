import * as THREE from 'three';
import { canvasTexture } from '../town/facadeTextures.ts';

export const GROUND_TILE = 4;       // meters covered by one repeat of a detail texture
const EARTH_COLOR = [0xb5, 0x9a, 0x72];
const PATCH_CONTRAST = 0.08;        // ± brightness of the large light/dark patches
const PATCH_TILE = 70;              // meters: rough size of one patch
/** Mean of the grayscale surface textures (sRGB), so a vertex color divided by it still reads true. */
export const DETAIL_GRAY = 236;

function seeded(seed: number): () => number {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

/** Calls draw at the position and at its wrapped copies, so marks crossing an edge continue on the other side. */
function wrapped(x: number, y: number, size: number, margin: number, draw: (x: number, y: number) => void): void {
  for (const dx of [-size, 0, size]) for (const dy of [-size, 0, size]) {
    if (Math.abs(x + dx - size / 2) > size / 2 + margin || Math.abs(y + dy - size / 2) > size / 2 + margin) continue;
    draw(x + dx, y + dy);
  }
}

/**
 * Dry earth: a warm tan base with pebbles, speckles and a few hairline cracks. Its average stays
 * close to the base color, so from afar the ground keeps a flat look; up close it streams past the car.
 */
export function earthDetailTexture(anisotropy: number): THREE.CanvasTexture {
  const map = canvasTexture(512, 512, (c, s) => {
    const rand = seeded(5);
    c.fillStyle = `rgb(${EARTH_COLOR})`;
    c.fillRect(0, 0, s, s);
    for (let i = 0; i < 7000; i++) { // pebbles and speckles, ±16% around the base
      const x = rand() * s, y = rand() * s, radius = 0.6 + rand() * 1.6;
      const shade = 1 + (rand() * 2 - 1) * 0.16;
      c.fillStyle = `rgba(${EARTH_COLOR.map(v => Math.min(255, Math.round(v * shade)))}, 0.8)`;
      wrapped(x, y, s, radius, (px, py) => { c.beginPath(); c.arc(px, py, radius, 0, Math.PI * 2); c.fill(); });
    }
    c.strokeStyle = 'rgba(120, 96, 64, 0.35)'; // hairline cracks
    c.lineWidth = 1;
    for (let i = 0; i < 26; i++) {
      const x0 = rand() * s, y0 = rand() * s;
      const steps = Array.from({ length: 5 }, () => [(rand() - 0.5) * 22, (rand() - 0.5) * 22]);
      wrapped(x0, y0, s, 60, (px, py) => {
        c.beginPath();
        c.moveTo(px, py);
        let x = px, y = py;
        for (const [dx, dy] of steps) { x += dx; y += dy; c.lineTo(x, y); }
        c.stroke();
      });
    }
  });
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = anisotropy;
  return map;
}

/**
 * A fine grayscale detail texture for the surfaces, tinted per feature by vertex colors:
 * short blade strokes for natural ground, tiny stones and speckles for paved ground.
 */
export function surfaceDetailTexture(family: 'natural' | 'paved', anisotropy: number): THREE.CanvasTexture {
  const map = canvasTexture(256, 256, (c, s) => {
    const rand = seeded(family === 'natural' ? 7 : 13);
    c.fillStyle = `rgb(${DETAIL_GRAY},${DETAIL_GRAY},${DETAIL_GRAY})`;
    c.fillRect(0, 0, s, s);
    const gray = (shade: number) => { const v = Math.max(0, Math.min(255, Math.round(DETAIL_GRAY * shade))); return `rgba(${v},${v},${v}, 0.7)`; };
    if (family === 'natural') {
      for (let i = 0; i < 3000; i++) {
        const x = rand() * s, y = rand() * s;
        const length = 2 + rand() * 5, lean = (rand() - 0.5) * 0.8;
        c.strokeStyle = gray(1 + (rand() * 2 - 1) * 0.22);
        c.lineWidth = 1 + rand() * 0.6;
        wrapped(x, y, s, 8, (px, py) => {
          c.beginPath();
          c.moveTo(px, py);
          c.lineTo(px + Math.sin(lean) * length * 0.4, py - Math.cos(lean) * length);
          c.stroke();
        });
      }
    } else {
      for (let i = 0; i < 2600; i++) {
        const x = rand() * s, y = rand() * s, radius = 0.5 + rand() * 1.1;
        c.fillStyle = gray(1 + (rand() * 2 - 1) * 0.14);
        wrapped(x, y, s, radius, (px, py) => { c.beginPath(); c.arc(px, py, radius, 0, Math.PI * 2); c.fill(); });
      }
    }
  });
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = anisotropy;
  return map;
}

/**
 * Soft light and dark patches that tint the detail texture. They're computed per pixel from the
 * world position in the material's shader, so the ground can stay a 2-triangle plane.
 */
export function addGroundPatches(material: THREE.Material, contrast = PATCH_CONTRAST, tile = PATCH_TILE): void {
  material.onBeforeCompile = shader => {
    shader.uniforms.patchFrequency = { value: (2 * Math.PI) / tile };
    shader.uniforms.patchContrast = { value: contrast };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying highp vec2 vGroundXZ;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vGroundXZ = (modelMatrix * vec4(transformed, 1.0)).xz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying highp vec2 vGroundXZ;
        uniform float patchFrequency;
        uniform float patchContrast;`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        highp vec2 p = vGroundXZ * patchFrequency;
        float lawn = sin(p.x + sin(p.y * 0.7) * 1.3) * 0.5
          + sin(p.y * 1.3 + p.x * 0.4) * 0.35
          + sin((p.x + p.y) * 2.1) * 0.15;
        float shade = 1.0 + lawn * patchContrast;
        diffuseColor.rgb *= vec3(shade * 1.02, shade, shade * 0.97); // brighter patches lean slightly yellow`);
  };
  // Materials with different patch settings must not share a compiled program.
  material.customProgramCacheKey = () => `ground-patches-${contrast}-${tile}`;
}
