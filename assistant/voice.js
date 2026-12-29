// JARVIS DIVE — Voix hors ligne (TinyASR) : installation, micro, écoute.
// Les fichiers (~33 Mo) ne sont téléchargés qu'à la demande de l'utilisateur, puis vivent dans leur propre cache :
// ils survivent aux mises à jour de l'app. Le son ne quitte jamais l'appareil et n'est pas enregistré.

import { waitAfter, withoutEndWord } from './end-word.js';

// Ce nom ne doit PAS commencer par « jarvis-dive-v » : le service worker efface ces caches à chaque version.
export const VOICE_CACHE = 'jarvis-voix-1';
export const FILES = [
  { key: 'wasm', path: 'voice/tinyasr.wasm', bytes: 885977, sha256: 'feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7' },
  { key: 'vad', path: 'voice/silero_vad.onnx.gz', bytes: 1936861, sha256: '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13' },
  { key: 'model', path: 'voice/fr-de.tzf.gz', bytes: 32274593, sha256: 'bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226' },
];
export const TOTAL_MB = Math.round(FILES.reduce((a, f) => a + f.bytes, 0) / 1048576);

const NOTHING_MS = 8000;   // arrêt si rien n'est dit
const MAX_MS = 45000;
const IDLE_MS = 60000;     // libère la mémoire (~90 Mo) après une minute sans parler
const FINAL_TIMEOUT_MS = 30000;

export const isSupported = () => typeof WebAssembly === 'object' && 'caches' in self && 'DecompressionStream' in self
  && 'AudioWorkletNode' in self && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

export async function isInstalled() {
  if (!isSupported()) return false;
  try {
    const cache = await caches.open(VOICE_CACHE);
    return (await Promise.all(FILES.map((f) => cache.match(f.path)))).every(Boolean);
  } catch { return false; }
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Télécharge et vérifie chaque fichier. onProgress(0..1). Un fichier incomplet ou altéré n'est jamais gardé. */
export async function install(onProgress = () => {}) {
  const total = FILES.reduce((a, f) => a + f.bytes, 0);
  const cache = await caches.open(VOICE_CACHE);
  let done = 0;
  for (const f of FILES) {
    if (!(await cache.match(f.path))) {
      const res = await fetch(f.path, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = new Uint8Array(f.bytes);
      let n = 0;
      for (const reader = res.body.getReader(); ;) {
        const { done: end, value } = await reader.read();
        if (end) break;
        if (n + value.length > f.bytes) throw new Error('SIZE');
        buf.set(value, n);
        n += value.length;
        onProgress((done + n) / total);
      }
      if (n !== f.bytes || hex(await crypto.subtle.digest('SHA-256', buf)) !== f.sha256) throw new Error('CHECKSUM');
      await cache.put(f.path, new Response(buf, { headers: { 'Content-Type': 'application/octet-stream' } }));
    }
    done += f.bytes;
    onProgress(done / total);
  }
  // Demande à iOS de ne pas effacer ces fichiers ; il peut refuser.
  try { return !!(navigator.storage && navigator.storage.persist && await navigator.storage.persist()); } catch { return false; }
}

export async function uninstall() {
  release();
  await caches.delete(VOICE_CACHE);
}

// ---------- Fil de calcul ----------
let worker = null;
let loading = null;
let idleTimer = null;
let handler = () => {};

export function release() {
  clearTimeout(idleTimer);
  if (worker) worker.terminate();
  worker = null;
  loading = null;
}

async function readFile(f) {
  const res = await (await caches.open(VOICE_CACHE)).match(f.path);
  if (!res) throw new Error('NOT_INSTALLED');
  if (!f.path.endsWith('.gz')) return new Uint8Array(await res.arrayBuffer());
  return new Uint8Array(await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

function load() {
  clearTimeout(idleTimer);
  loading ||= (async () => {
    const files = {};
    for (const f of FILES) files[f.key] = await readFile(f);
    const w = new Worker(new URL('./voice-worker.js', import.meta.url), { type: 'module' });
    worker = w;
    await new Promise((resolve, reject) => {
      w.onerror = (e) => { reject(new Error(e.message || 'WORKER')); handler({ type: 'error', message: e.message || 'WORKER' }); };
      w.onmessage = ({ data }) => {
        if (data.type === 'ready') resolve();
        else if (data.type === 'error' && data.id === undefined) reject(new Error(data.message));
        else handler(data);
      };
      w.postMessage({ type: 'init', files }, FILES.map((f) => files[f.key].buffer));
    });
    return w;
  })().catch((e) => { release(); throw e; });
  return loading;
}

// ---------- Micro ----------
// Micro à sa fréquence propre, ramené à 16 kHz mono par morceaux de 40 ms.
const WORKLET = `class Capture extends AudioWorkletProcessor {
  constructor() { super(); this.r = sampleRate / 16000; this.t = 0; this.p = 0; this.q = 0; this.o = []; }
  process(inputs) {
    const c = inputs[0][0];
    if (!c) return true;
    const r = this.r, n = c.length, x = new Float32Array(n);
    for (let j = 0; j < n; j++) {
      const a = j > 0 ? c[j - 1] : this.p, d = j + 1 < n ? c[j + 1] : c[j];
      x[j] = r >= 2 ? (a + c[j] + d) / 3 : c[j];
    }
    let t = this.t;
    while (t < n - 1) { const k = Math.floor(t), a = k < 0 ? this.q : x[k]; this.o.push(a + (x[k + 1] - a) * (t - k)); t += r; }
    this.t = t - n; this.p = c[n - 1]; this.q = x[n - 1];
    if (this.o.length >= 640) { const o = Float32Array.from(this.o); this.o = []; this.port.postMessage(o, [o.buffer]); }
    return true;
  }
}
registerProcessor('jarvis-capture', Capture);`;

let seq = 0;

/**
 * Écoute une phrase. À appeler directement dans le geste de l'utilisateur (exigence d'iOS).
 * @param {{ onPartial: (text) => void, onEnd: (text) => void, onError: (Error) => void }} cb
 *   onEnd ou onError est appelé une seule fois, micro déjà coupé.
 * @returns {{ stop: () => void }}
 */
export function listen({ onPartial, onEnd, onError }) {
  const id = ++seq;
  const ctx = new AudioContext();
  let stream = null;
  let state = 'opening'; // opening → listening → finishing → over
  let last = '';
  let quiet = null;
  let limit = null;

  const closeMic = () => {
    clearTimeout(quiet);
    clearTimeout(limit);
    if (stream) stream.getTracks().forEach((track) => track.stop());
    stream = null;
    if (ctx.state !== 'closed') ctx.close().catch(() => {});
  };
  const over = (fn) => {
    if (state === 'over') return;
    state = 'over';
    closeMic();
    handler = () => {};
    idleTimer = setTimeout(release, IDLE_MS);
    fn();
  };
  const fail = (e) => over(() => { release(); onError(e); });
  const stop = () => {
    if (state === 'opening') { over(() => onEnd('')); return; }
    if (state !== 'listening') return;
    state = 'finishing';
    closeMic();
    limit = setTimeout(() => fail(new Error('TIMEOUT')), FINAL_TIMEOUT_MS);
    worker.postMessage({ type: 'stop', id });
  };

  (async () => {
    const [w, s] = await Promise.all([
      load(),
      navigator.mediaDevices.getUserMedia({ audio: true }).then((x) => { stream = x; if (state === 'over') closeMic(); return x; }),
    ]);
    if (state !== 'opening') { closeMic(); return; }
    await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' })));
    if (ctx.state === 'suspended') await ctx.resume();
    if (state !== 'opening') { closeMic(); return; }
    handler = (m) => {
      if (m.id !== undefined && m.id !== id) return; // réponse d'une écoute précédente
      if (m.type === 'error') fail(new Error(m.message));
      else if (m.type === 'final') over(() => { clearTimeout(limit); onEnd(withoutEndWord(m.text)); });
      else if (m.type === 'partial' && state === 'listening' && m.text !== last) {
        last = m.text;
        clearTimeout(quiet);
        quiet = setTimeout(stop, waitAfter(m.text));
        onPartial(m.text);
      }
    };
    w.postMessage({ type: 'start', id });
    state = 'listening';
    const node = new AudioWorkletNode(ctx, 'jarvis-capture');
    node.port.onmessage = ({ data }) => { if (state === 'listening') w.postMessage({ type: 'audio', id, pcm: data }, [data.buffer]); };
    ctx.createMediaStreamSource(s).connect(node);
    quiet = setTimeout(stop, NOTHING_MS);
    limit = setTimeout(stop, MAX_MS);
    onPartial('');
  })().catch(fail);

  return { stop };
}
