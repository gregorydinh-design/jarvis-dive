// JARVIS DIVE — Reconnaissance vocale hors ligne dans un fil séparé, pour ne pas figer l'écran.
import { VoiceEngine } from './voice-engine.js';

let engine = null;

self.onmessage = ({ data: m }) => {
  try {
    if (m.type === 'init') { engine = new VoiceEngine(m.files); postMessage({ type: 'ready' }); }
    else if (m.type === 'start') engine.start();
    else if (m.type === 'audio') postMessage({ type: 'partial', id: m.id, text: engine.push(m.pcm) });
    else if (m.type === 'stop') postMessage({ type: 'final', id: m.id, text: engine.finish() });
    else if (m.type === 'cancel') engine.cancel();
  } catch (e) {
    postMessage({ type: 'error', id: m.id, message: String((e && e.message) || e) });
  }
};
