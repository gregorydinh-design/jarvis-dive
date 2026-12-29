// JARVIS DIVE — Moteur de reconnaissance vocale hors ligne : TinyASR (WebAssembly, licence Apache 2.0).
// Enveloppe minimale de l'API C (voir voice/README.md). Aucun accès réseau, aucune dépendance au navigateur :
// tourne dans un Web Worker (voice-worker.js) et dans Node (tests).

// L'API sait aussi favoriser une liste de mots (« nitrox », « oxygène »…). Volontairement non utilisé :
// aux essais, elle faisait apparaître des « oxygène » jamais prononcés. L'analyseur corrige « itox » à la place.

const LANG = 'fr';

export class VoiceEngine {
  /** @param {{ wasm: BufferSource, model: Uint8Array, vad: Uint8Array }} files fichiers décompressés */
  constructor({ wasm, model, vad }) {
    this.x = new WebAssembly.Instance(new WebAssembly.Module(wasm), { env: { now: () => performance.now() / 1000 } }).exports;
    const a = this.#put(model);
    const v = this.#put(vad);
    this.models = this.#create((err, n) => this.x.tinyasr_load(a[0], a[1], v[0], v[1], err, n));
    this.#free(a);
    this.#free(v);
    this.session = 0;
  }

  #mem() { return new Uint8Array(this.x.memory.buffer); }
  #put(bytes) {
    const p = this.x.tinyasr_alloc(bytes.length);
    if (!p) throw new Error('Mémoire insuffisante');
    this.#mem().set(bytes, p);
    return [p, bytes.length];
  }
  #free([p, n]) { this.x.tinyasr_dealloc(p, n); }
  #cstr(s) { return this.#put(new TextEncoder().encode(`${s}\0`)); }
  #str(p) {
    const m = this.#mem();
    return new TextDecoder().decode(m.slice(p, m.indexOf(0, p)));
  }
  #create(make) {
    const err = this.x.tinyasr_alloc(512);
    this.#mem()[err] = 0;
    const p = make(err, 512);
    const message = this.#str(err);
    this.x.tinyasr_dealloc(err, 512);
    if (!p) throw new Error(message || 'TinyASR : échec du chargement');
    return p;
  }
  #withPcm(pcm, fn) {
    const bytes = pcm.length * 4;
    const p = this.x.tinyasr_alloc(bytes);
    new Float32Array(this.x.memory.buffer, p, pcm.length).set(pcm);
    try { return fn(p); } finally { this.x.tinyasr_dealloc(p, bytes); }
  }

  /** Démarre une écoute en direct (texte provisoire). */
  start() {
    this.cancel();
    const l = this.#cstr(LANG);
    this.session = this.#create((err, n) => this.x.tinyasr_session_new(this.models, l[0], this.x.tinyasr_clock(), 1, 0, err, n));
    this.#free(l);
    this.words = [];
    this.open = [];
  }

  /** Ajoute du son (mono, 16 kHz, Float32) et renvoie le texte provisoire. */
  push(pcm) {
    if (!this.session || !pcm.length) return this.partial();
    this.#read(JSON.parse(this.#withPcm(pcm, (p) => this.#str(this.x.tinyasr_session_push(this.session, p, pcm.length)))));
    return this.partial();
  }
  partial() { return joinWords([...(this.words || []), ...(this.open || [])]); }

  cancel() {
    if (this.session) this.x.tinyasr_session_free(this.session);
    this.session = 0;
  }

  /** Termine l'écoute et renvoie le texte définitif : lui seul est interprété. */
  finish() {
    if (!this.session) return '';
    this.#read(JSON.parse(this.#str(this.x.tinyasr_session_finish(this.session))));
    const text = joinWords(this.words);
    this.cancel();
    return text;
  }

  #read(events) {
    for (const e of events) {
      if (e.type === 'commit') { this.words.push(...e.words); this.open = []; }
      else if (e.type === 'replace') { this.words = e.words; this.open = []; }
      else if (e.type === 'partial') this.open = [...(e.open || []), ...(e.tail || [])];
    }
  }
}

function joinWords(words) {
  return words.map((w) => (w.join ? w.text : ` ${w.text}`)).join('').replace(/\s+/g, ' ').trim();
}
