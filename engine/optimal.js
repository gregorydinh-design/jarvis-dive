// JARVIS DIVE — Temps de fond optimal : le plus long temps fond (minutes entières) qui respecte
// toutes les limites de sécurité, pour une profondeur, des gaz et des blocs donnés.
//
// Chaque durée essayée passe par planDive (donc par le vérificateur indépendant). La recherche part
// du temps fond le plus court et s'arrête à la première durée refusée : toutes les durées plus
// courtes que l'optimum sont donc acceptées elles aussi.
import { planDive, DEFAULTS } from './planner.js';

/** Limites propres à ce calcul ; les autres viennent des réglages du plan. */
export const OPTIMAL_LIMITS = Object.freeze({
  cns: 80,   // %, seuil d'alerte déjà utilisé par le planificateur
  otu: 300,  // repère journalier prudent pour plusieurs jours de plongée
  upTo: 180, // min, plus long temps fond essayé
});

// Dépendent de la profondeur et des gaz, pas du temps : aucune durée ne les corrige.
const BLOCKING = ['PPO2_BOTTOM', 'PPO2_SWITCH', 'PPO2_MAX', 'HYPOXIC'];
const EPS = 1e-9;

/** Limites dépassées par un plan : [{ code, gas?, lost?, value, limit }] ; vide si tout est respecté. */
function exceeded(plan, input, cfg) {
  const out = [];
  if (cfg.runtimeLimit > 0 && plan.runtime > cfg.runtimeLimit + EPS) out.push({ code: 'RUNTIME', value: plan.runtime, limit: cfg.runtimeLimit });
  if (cfg.decoLimit > 0 && plan.decoTime > cfg.decoLimit + EPS) out.push({ code: 'DECO', value: plan.decoTime, limit: cfg.decoLimit });
  // Écrit sous la forme !(x >= limite) : une pression non calculable est un refus.
  if (!plan.minGas.ok) out.push({ code: 'MIN_GAS', gas: plan.gases[0].name, value: plan.minGas.pressureAtBottomEnd, limit: plan.minGas.bar });
  for (const g of plan.gases) {
    if (!(g.endPressure >= cfg.reservePressure)) out.push({ code: 'RESERVE', gas: g.name, value: g.endPressure, limit: cfg.reservePressure });
  }
  if (!(plan.cns <= OPTIMAL_LIMITS.cns)) out.push({ code: 'CNS', value: plan.cns, limit: OPTIMAL_LIMITS.cns });
  if (!(plan.otu <= OPTIMAL_LIMITS.otu)) out.push({ code: 'OTU', value: plan.otu, limit: OPTIMAL_LIMITS.otu });
  if (out.length) return out;

  // Perte d'un gaz de déco : on doit pouvoir finir la déco sur les gaz restants. La réserve sert à cela,
  // elle peut donc être entamée, mais aucun bloc ne doit être vide.
  for (let i = 1; i < input.gases.length; i++) {
    const lost = plan.gases[i].name;
    let fallback;
    try {
      fallback = planDive({ ...input, bottomTime: plan.input.bottomTime, gases: input.gases.filter((_, j) => j !== i) });
    } catch {
      out.push({ code: 'LOST_GAS', lost, gas: null, value: null, limit: 0 });
      continue;
    }
    const empty = fallback.gases.find((g) => !(g.endPressure >= 0));
    if (empty) out.push({ code: 'LOST_GAS', lost, gas: empty.name, value: empty.endPressure, limit: 0 });
  }
  return out;
}

/**
 * @param {object} input entrée de planDive (bottomTime ignoré), plus decoLimit (min de paliers, facultatif)
 * @returns {{ status, max, plan, limits, tried, noStop }}
 *   status : 'ok'          → max (min), plan correspondant ; limits = ce qui bloque une minute plus tard
 *            'capped'      → aucune limite atteinte à OPTIMAL_LIMITS.upTo
 *            'none'        → même le temps fond le plus court dépasse limits
 *            'blocked'     → gaz inadapté à la profondeur ; limits = alertes du plan ({ code, params })
 *            'no_cylinder' → un bloc n'est pas renseigné : gaz non vérifiable, donc aucune réponse
 *   tried  : dernière durée essayée, celle qui dépasse limits
 *   noStop : plus long temps fond ≤ max permettant une remontée directe en surface (null s'il n'y en a pas)
 * Une entrée invalide lève la même erreur que planDive.
 */
export function optimalBottomTime(input) {
  const cfg = { ...DEFAULTS, ...input };
  const result = { status: 'none', max: null, plan: null, limits: [], tried: null, noStop: null };
  const shortest = Math.max(1, Math.ceil(cfg.depth / cfg.descentRate - EPS));
  const at = (t) => planDive({ ...input, bottomTime: t });

  let plan = at(Number.isFinite(shortest) ? shortest : 1); // entrée invalide : l'erreur du moteur remonte
  const blocking = plan.warnings.filter((w) => BLOCKING.includes(w.code));
  if (blocking.length) return { ...result, status: 'blocked', limits: blocking };
  if (!input.gases.every((g) => g.volume > 0 && g.startPressure > 0)) return { ...result, status: 'no_cylinder' };

  let directAscent = true;
  for (let t = shortest; t <= OPTIMAL_LIMITS.upTo; t++) {
    result.tried = t;
    if (t > shortest) {
      try { plan = at(t); } catch (e) { return { ...result, limits: [{ code: 'PLAN', value: null, limit: null, reason: e.code }] }; }
    }
    const limits = exceeded(plan, input, cfg);
    if (limits.length) return { ...result, limits };
    result.status = 'ok';
    result.max = t;
    result.plan = plan;
    // Jugé sur le gaz fond seul : avec un gaz de déco, l'arrêt au switch peut masquer un palier obligatoire.
    if (directAscent) {
      directAscent = planDive({ ...input, bottomTime: t, gases: input.gases.slice(0, 1) }).stops.length === 0;
      if (directAscent) result.noStop = t;
    }
  }
  return { ...result, status: result.max === null ? 'none' : 'capped' };
}
