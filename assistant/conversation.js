// JARVIS DIVE — Compréhension hybride d'une phrase.
// 1. L'analyseur sans LLM d'abord : instantané, hors ligne, testé.
// 2. Le LLM seulement si l'analyseur ne comprend rien (phrase très libre), et s'il est chargé.
// Dans les deux cas, la sortie est la même : { calls, facts, note } — JARVIS applique, calcule et parle.

import { understand } from './intents.js';
import { buildDialogMessages, readDialog } from './llm.js';
import { normalize } from './parser.js';

/** Vrai si chaque nombre proposé par le LLM a bien été prononcé (« bi 12 » → 24 L admis). */
export function numbersWereSaid(calls, said) {
  const heard = new Set((normalize(said).match(/\d+/g) || []).map(Number));
  const ok = (n) => heard.has(Math.abs(n)) || (heard.has(Math.trunc(n)) && heard.has(Math.round((n % 1) * 10)));
  return calls.every(({ name, args }) => Object.entries(args || {}).every(([key, v]) => {
    if (name === 'set_runtime_limit' && Number(v) === 0) return true;
    if (key === 'volume' && ok(Number(v) / 2)) return true;
    if (typeof v === 'number' || (typeof v === 'string' && /^-?\d+(?:\.\d+)?$/.test(v))) return ok(Number(v));
    if (/^(?:O2|EAN100)$/i.test(v)) return true;
    return (String(v).match(/\d+/g) || []).every((n) => ok(+n));
  }));
}

/** « oui », « oui c'est ça », « yes » : rien d'autre dans la phrase, sinon ce n'est pas une simple confirmation. */
export const isYes = (said) => /^(?:oui|ouais|yes|yep|ok|d accord|c est ca|exact|exactement|confirme|je confirme|correct)(?: (?:oui|c est ca|exact|jarvis|merci|please))*$/.test(normalize(said).trim());

/**
 * @param {string} said phrase du plongeur
 * @param {object} state état du formulaire (voir commands.js)
 * @param {Array} history derniers échanges [{ said, out }]
 * @param {Function|null} llmDialog async (messages) => texte JSON, ou null si pas de LLM
 * @param {object|null} pending correction proposée à la phrase précédente ({ text }), appliquée si le plongeur dit oui
 */
export async function interpret(said, state, history = [], llmDialog = null, pending = null) {
  const parsed = understand(pending && isYes(said) ? pending.text : said, state);
  // Phrase comprise à moitié ou ambiguë : rien n'est modifié, et le LLM n'a pas à deviner.
  if (parsed.rejected) return { ...parsed, note: '', source: 'parser', ms: 0 };
  if (parsed.calls.length || parsed.facts.length) return { ...parsed, note: '', source: 'parser', ms: 0 };
  if (!llmDialog) return { ...parsed, note: '', source: 'parser', ms: 0 };
  const t0 = Date.now();
  try {
    const out = readDialog(await llmDialog(buildDialogMessages(said, state, history)));
    if (!numbersWereSaid(out.calls, said)) return { calls: [], facts: [], note: '', rejected: String(said).trim(), source: 'llm', ms: Date.now() - t0 };
    return { ...out, source: 'llm', ms: Date.now() - t0 };
  } catch {
    return { ...parsed, note: '', source: 'parser', ms: Date.now() - t0 };
  }
}
