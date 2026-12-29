// JARVIS DIVE — Écoute avec la reconnaissance vocale du navigateur (Safari), quand la voix hors ligne n'est pas installée.
// Safari considère une pause comme la fin de la phrase. On écoute donc en continu, et c'est JARVIS qui décide
// de la fin : « terminé », un appui sur le bouton, ou un long silence.

import { waitAfter, withoutEndWord } from './end-word.js';

export const TIMES = {
  wait: waitAfter, // fin de phrase : « terminé », sinon un long silence
  nothing: 8000,  // rien d'entendu
  max: 45000,
  closing: 2500,  // sur iOS, « onend » n'arrive parfois jamais (bug WebKit 321436) : on n'attend pas plus
};

/** Texte complet entendu. Relu en entier à chaque fois : rien n'est perdu ni répété entre deux morceaux. */
export const fullText = (results) => [...results].map((r) => r[0].transcript.trim()).filter(Boolean).join(' ');

/**
 * Écoute une phrase. À appeler directement dans le geste de l'utilisateur (exigence d'iOS).
 * onEnd(text) ou onError(code) est appelé une seule fois ; text est vide si rien n'a été entendu.
 * @returns {{ stop: () => void }}
 */
export function listenBrowser(SR, langTag, { onPartial, onEnd, onError }, times = TIMES) {
  const sr = new SR();
  sr.lang = langTag;
  sr.interimResults = true;
  sr.continuous = true;
  let heard = '';
  let state = 'listening'; // listening → closing → over
  let error = null;
  let quiet = null;
  let limit = null;

  const over = () => {
    if (state === 'over') return;
    state = 'over';
    clearTimeout(quiet);
    clearTimeout(limit);
    if (error && !heard) onError(error); else onEnd(withoutEndWord(heard));
  };
  const stop = () => {
    if (state !== 'listening') return;
    state = 'closing';
    clearTimeout(quiet);
    clearTimeout(limit);
    limit = setTimeout(() => { over(); try { sr.abort(); } catch { /* déjà arrêté */ } }, times.closing);
    try { sr.stop(); } catch { over(); }
  };

  sr.onresult = (ev) => {
    if (state === 'over') return;
    const text = fullText(ev.results);
    if (!text || text === heard) return;
    heard = text;
    onPartial(heard);
    if (state !== 'listening') return;
    clearTimeout(quiet);
    quiet = setTimeout(stop, times.wait(heard));
  };
  sr.onerror = (ev) => { if (ev.error !== 'no-speech' && ev.error !== 'aborted') error = ev.error; };
  sr.onend = over;
  quiet = setTimeout(stop, times.nothing);
  limit = setTimeout(stop, times.max);
  try { sr.start(); } catch (e) { error = e.name || 'start'; setTimeout(over, 0); }
  return { stop };
}
