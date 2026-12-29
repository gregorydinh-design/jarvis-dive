// JARVIS DIVE — Fin de dictée, commune à Safari et à la voix hors ligne.
// Une pause ne dit pas si la phrase est finie. « Terminé » le dit ; un appui sur le bouton aussi.
// Le silence n'est qu'un filet de sécurité, assez long pour laisser le temps de réfléchir.

export const SILENCE_MS = 6000;
export const END_WORD_MS = 600; // le mot doit rester le dernier : « terminé » suivi d'autre chose ne coupe pas

// « terminé » et « terminer » se prononcent pareil : la dictée peut écrire l'un ou l'autre.
const END_WORD = /(?:^|[\s,.;:!?])(?:c['’\s]?est\s+)?(?:termin(?:é|e|ée|ee|és|ées|er|ez)|finished|done)[\s.,;:!?…]*$/iu;

export const hasEndWord = (text) => END_WORD.test(String(text).normalize('NFC'));
export const withoutEndWord = (text) => String(text).normalize('NFC').replace(END_WORD, '').trim();
/** Durée à attendre après ce texte avant de le traiter. */
export const waitAfter = (text) => (hasEndWord(text) ? END_WORD_MS : SILENCE_MS);
