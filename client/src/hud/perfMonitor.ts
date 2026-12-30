import type * as THREE from 'three';

const SAMPLE_INTERVAL = 1000;          // ms
const GRAPH_WIDTH = 150, GRAPH_HEIGHT = 28, STEP = 2; // CSS px; one sample every STEP px
const INK = '#17205c', RED = '#c8102e', BASE = '#8c93b5';
const MB = 1024 * 1024;

interface Meter {
  label: string;       // at the left of the row
  title: string;       // heading of the hint
  hint: string;
  limit: number;       // red line
  max: number;         // top of the graph
  lowIsBad?: boolean;  // FPS: the danger zone is under the line
  unit?: string;
}

export const METERS = {
  fps:        { label: 'FPS',   title: 'Frame rate', limit: 30,   max: 120,  lowIsBad: true,
                hint: 'Frames drawn per second. Below the line, driving feels choppy.' },
  ms:         { label: 'MS',    title: 'Frame time', limit: 16.7, max: 50,   unit: ' ms',
                hint: 'CPU time to update and draw the slowest frame of the last second, in ms. GPU time isn’t included.' },
  mb:         { label: 'MB',    title: 'JS memory', limit: 512,  max: 1024, unit: ' MB',
                hint: 'JavaScript memory in use (Chrome only). If it keeps climbing while you drive, something isn’t freed.' },
  calls:      { label: 'CALLS', title: 'Draw calls', limit: 1000, max: 2000,
                hint: 'Draw calls per frame, including shadows. Every visible mesh costs at least one, so fewer, bigger meshes are faster.' },
  kTri:       { label: 'kTRI',  title: 'Triangles', limit: 1000, max: 2000, unit: 'k',
                hint: 'Thousands of triangles drawn per frame, including shadows.' },
  geometries: { label: 'GEO',   title: 'Geometries', limit: 1000, max: 2000,
                hint: 'Geometries loaded on the GPU. It should stay flat while you drive.' },
  textures:   { label: 'TEX',   title: 'Textures', limit: 256,  max: 512,
                hint: 'Textures loaded on the GPU: facades, street names, icons. It should stay flat while you drive.' },
} satisfies Record<string, Meter>;

type MeterId = keyof typeof METERS;

export interface PerfMonitor {
  begin(): void;                 // start of the frame
  end(): void;                   // after the frame's render
  readonly visible: boolean;
  setVisible(visible: boolean): void;
}

export function createPerfMonitor(renderer: THREE.WebGLRenderer): PerfMonitor {
  renderer.info.autoReset = false; // render() resets after the shadow pass; reset per frame in begin()
  const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;

  const root = document.createElement('div');
  root.id = 'perf';
  root.hidden = true;
  const tip = document.createElement('div');
  tip.id = 'perf-tip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  document.body.append(root, tip);

  const rows = new Map<MeterId, (value: number) => void>();
  for (const id of Object.keys(METERS) as MeterId[]) {
    if (id === 'mb' && !memory) continue;
    const meter: Meter = METERS[id];
    const row = document.createElement('div');
    row.className = 'perf-row';
    const label = document.createElement('span');
    label.textContent = meter.label;
    const canvas = document.createElement('canvas');
    const now = document.createElement('b');
    const range = document.createElement('span');
    row.append(label, canvas, now, range);
    row.addEventListener('pointerenter', () => showTip(meter));
    row.addEventListener('pointerleave', () => { tip.hidden = true; });
    root.append(row);

    const values: number[] = [];
    let min = Infinity, max = -Infinity;
    rows.set(id, value => {
      values.push(value);
      if (values.length > GRAPH_WIDTH / STEP + 1) values.shift();
      min = Math.min(min, value);
      max = Math.max(max, value);
      const over = meter.lowIsBad ? value < meter.limit : value > meter.limit;
      row.classList.toggle('over', over);
      now.textContent = String(Math.round(value));
      range.textContent = `${Math.round(min)}–${Math.round(max)}`;
      drawGraph(canvas, values, meter, over);
    });
  }

  function showTip(meter: Meter): void {
    const title = document.createElement('b');
    title.textContent = meter.title;
    const limit = document.createElement('span');
    limit.className = 'lim';
    limit.textContent = `Red line: ${meter.lowIsBad ? 'under' : 'over'} ${meter.limit.toLocaleString('en')}${meter.unit ?? ''}`;
    tip.replaceChildren(title, meter.hint, limit);
    const panel = root.getBoundingClientRect();
    tip.style.left = `${panel.left}px`;
    tip.style.bottom = `${innerHeight - panel.top + 8}px`; // just above the whole list
    tip.hidden = false;
  }

  let frameStart = 0, frames = 0, slowest = 0, lastSample = performance.now();

  return {
    begin() {
      renderer.info.reset();
      frameStart = performance.now();
    },
    end() {
      const now = performance.now();
      frames++;
      slowest = Math.max(slowest, now - frameStart);
      if (now - lastSample < SAMPLE_INTERVAL) return;
      const { render, memory: gpu } = renderer.info;
      rows.get('fps')!((frames * 1000) / (now - lastSample));
      rows.get('ms')!(slowest);
      rows.get('mb')?.(memory!.usedJSHeapSize / MB);
      rows.get('calls')!(render.calls);
      rows.get('kTri')!(render.triangles / 1000);
      rows.get('geometries')!(gpu.geometries);
      rows.get('textures')!(gpu.textures);
      frames = 0;
      slowest = 0;
      lastSample = now;
    },
    get visible() { return !root.hidden; },
    setVisible(visible) {
      root.hidden = !visible;
      if (!visible) tip.hidden = true;
    },
  };
}

/** The samples as a filled line, newest at the right, with the limit in red. */
function drawGraph(canvas: HTMLCanvasElement, values: number[], meter: Meter, over: boolean): void {
  const dpr = window.devicePixelRatio || 1;
  const width = Math.round(GRAPH_WIDTH * dpr), height = Math.round(GRAPH_HEIGHT * dpr);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, GRAPH_WIDTH, GRAPH_HEIGHT);
  const top = Math.max(meter.max, ...values); // a value over the scale stretches it
  const x = (i: number) => GRAPH_WIDTH - (values.length - 1 - i) * STEP;
  const y = (value: number) => 1 + (1 - value / top) * (GRAPH_HEIGHT - 2);
  const line = (color: string, at: number) => {
    ctx.fillStyle = color;
    ctx.fillRect(0, Math.min(at, GRAPH_HEIGHT - 1), GRAPH_WIDTH, 1);
  };

  ctx.beginPath();
  values.forEach((value, i) => (i ? ctx.lineTo(x(i), y(value)) : ctx.moveTo(x(i), y(value))));
  ctx.strokeStyle = over ? RED : INK;
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.lineTo(x(values.length - 1), GRAPH_HEIGHT);
  ctx.lineTo(x(0), GRAPH_HEIGHT);
  ctx.closePath();
  ctx.globalAlpha = 0.28;
  ctx.fillStyle = over ? RED : INK;
  ctx.fill();
  ctx.globalAlpha = 1;
  line(BASE, GRAPH_HEIGHT - 1);
  line(RED, y(meter.limit));
}
