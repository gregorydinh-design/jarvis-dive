// JARVIS DIVE — Phrase du temps de fond optimal, commune à l'écran et à la voix.
import { OPTIMAL_LIMITS } from '../engine/optimal.js';

// Arrondi dans le sens du dépassement : 49,6 bar pour 50 s'affiche « 49 », jamais « 50 sous 50 ».
function reason(l, t) {
  if (l.params) return t('w_' + (l.key || l.code), l.params);
  if (l.code === 'LOST_GAS' && !l.gas) return t('o_LOST_GAS_noplan', l);
  if (l.code === 'MIN_GAS') return t('o_MIN_GAS', { ...l, value: Math.max(0, Math.floor(l.value)), limit: Math.ceil(l.limit) });
  return t('o_' + l.code, { ...l, value: Math.ceil(l.value) });
}

/**
 * @param {object} o résultat de optimalBottomTime
 * @param {number} planned temps fond prévu (comparé à l'optimum s'il est renseigné)
 * @param {(key: string, params?: object) => string} t traduction
 */
export function optimalText(o, planned, t, { spoken = false } = {}) {
  const reasons = o.limits.map((l) => reason(l, t)).join(t('o_and'));
  if (o.status === 'blocked') return t('o_blocked', { reasons });
  if (o.status === 'no_cylinder') return t('o_no_cylinder');
  if (o.status === 'none') return t('o_none', { n: o.tried, reasons });
  const parts = [];
  if (o.status === 'capped') parts.push(t('o_capped', { n: OPTIMAL_LIMITS.upTo }));
  else {
    if (spoken) parts.push(t('o_max', { n: o.max })); // à l'écran, le nombre est déjà affiché en grand
    parts.push(t('o_at', { n: o.tried, reasons }));
  }
  if (o.noStop !== null && o.noStop < o.max) parts.push(t('o_noStop', { n: o.noStop }));
  if (planned > o.max) parts.push(t('o_over', { planned, diff: Math.round((planned - o.max) * 10) / 10 }));
  return parts.join(' ');
}
