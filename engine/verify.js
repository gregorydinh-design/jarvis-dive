// JARVIS DIVE — Vérificateur indépendant : rejoue un plan terminé et le refuse au moindre écart.
//
// Ce module n'importe volontairement RIEN du planificateur ni de zhl16c.js : il a sa propre table
// de coefficients, sa propre intégration (Haldane par petits pas, et non Schreiner) et contrôle
// directement le GF atteint par chaque compartiment, au lieu d'inverser la formule en plafond.
// Une erreur introduite d'un seul côté fait donc diverger les deux calculs.
//
// Règle générale : tout ce qui n'est pas démontré correct est refusé. Les comparaisons sont écrites
// sous la forme !(x <= limite) pour qu'un NaN soit un refus, jamais un feu vert.

// [demi-période N2, a N2, b N2, demi-période He, a He, b He] — ZHL-16C, compartiment 1 = 1b.
const TABLE = [
  [5.0, 1.1696, 0.5578, 1.88, 1.6189, 0.4770],
  [8.0, 1.0000, 0.6514, 3.02, 1.3830, 0.5747],
  [12.5, 0.8618, 0.7222, 4.72, 1.1919, 0.6527],
  [18.5, 0.7562, 0.7825, 6.99, 1.0458, 0.7223],
  [27.0, 0.6200, 0.8126, 10.21, 0.9220, 0.7582],
  [38.3, 0.5043, 0.8434, 14.48, 0.8205, 0.7957],
  [54.3, 0.4410, 0.8693, 20.53, 0.7305, 0.8279],
  [77.0, 0.4000, 0.8910, 29.11, 0.6502, 0.8553],
  [109.0, 0.3750, 0.9092, 41.20, 0.5950, 0.8757],
  [146.0, 0.3500, 0.9222, 55.19, 0.5545, 0.8903],
  [187.0, 0.3295, 0.9319, 70.69, 0.5333, 0.8997],
  [239.0, 0.3065, 0.9403, 90.34, 0.5189, 0.9073],
  [305.0, 0.2835, 0.9477, 115.29, 0.5181, 0.9122],
  [390.0, 0.2610, 0.9544, 147.42, 0.5176, 0.9171],
  [498.0, 0.2480, 0.9602, 188.24, 0.5172, 0.9217],
  [635.0, 0.2327, 0.9653, 240.03, 0.5119, 0.9267],
];

const WATER_VAPOUR = 0.0627;
const G = 9.80665;
const STEP = 0.05;            // min, pas d'intégration pendant les changements de profondeur
export const GF_TOLERANCE = 0.001; // 0,1 point de GF : marge numérique, sans effet pratique
const TIME_TOLERANCE = 1e-6;  // min
const DEPTH_TOLERANCE = 1e-6; // m

/**
 * Rejoue `plan` et contrôle qu'il respecte les réglages complets `cfg` (défauts inclus).
 * Renvoie { ok, violations: [{ code, ... }], maxGfExcess, surfaceGf }.
 *   maxGfExcess : plus grand écart (GF atteint − GF autorisé), en points ; négatif = marge.
 */
export function verifyPlan(plan, cfg) {
  const violations = [];
  const fail = (code, details = {}) => { if (violations.length < 20) violations.push({ code, ...details }); };

  const barPerMetre = (cfg.waterDensity * 1000 * G) / 1e5;
  const ambient = (d) => cfg.surfacePressure + d * barPerMetre;
  const gfLow = cfg.gfLow / 100;
  const gfHigh = cfg.gfHigh / 100;
  const anchor = plan.gfAnchorDepth;

  // GF autorisé : GF bas au premier palier et plus profond, GF haut en surface.
  // Sans premier palier, toute la remontée doit tenir dans le GF bas.
  const allowedGf = (d) => {
    if (anchor === null) return gfLow;
    return d >= anchor ? gfLow : gfHigh + (gfLow - gfHigh) * (d / anchor);
  };

  // ---------- État initial ----------
  const n2 = [];
  const he = [];
  for (let i = 0; i < 16; i++) {
    n2.push(cfg.initialTissues ? cfg.initialTissues.n2[i] : (cfg.surfacePressure - WATER_VAPOUR) * 0.79);
    he.push(cfg.initialTissues ? cfg.initialTissues.he[i] : 0);
  }

  const breathe = (d, minutes, gas) => {
    const alveolar = ambient(d) - WATER_VAPOUR;
    const inN2 = alveolar * (1 - gas.o2 - gas.he);
    const inHe = alveolar * gas.he;
    for (let i = 0; i < 16; i++) {
      n2[i] += (inN2 - n2[i]) * (1 - Math.pow(2, -minutes / TABLE[i][0]));
      he[i] += (inHe - he[i]) * (1 - Math.pow(2, -minutes / TABLE[i][3]));
    }
  };

  /** GF le plus élevé parmi les 16 compartiments si on se trouvait à la profondeur d. */
  const reachedGf = (d) => {
    const pa = ambient(d);
    let worst = -Infinity;
    for (let i = 0; i < 16; i++) {
      const p = n2[i] + he[i];
      const a = (TABLE[i][1] * n2[i] + TABLE[i][4] * he[i]) / p;
      const b = (TABLE[i][2] * n2[i] + TABLE[i][5] * he[i]) / p;
      const gf = (p - pa) / (a + pa / b - pa);
      if (!Number.isFinite(gf)) return NaN;
      if (gf > worst) worst = gf;
    }
    return worst;
  };

  let maxGfExcess = -Infinity;
  let gfReported = false;
  const checkGf = (d, time) => {
    const reached = reachedGf(d);
    const allowed = d <= DEPTH_TOLERANCE && anchor !== null ? gfHigh : allowedGf(d);
    const excess = reached - allowed;
    if (!(excess <= maxGfExcess)) maxGfExcess = excess;
    if (!(excess <= GF_TOLERANCE) && !gfReported) {
      gfReported = true; // un seul signalement : le premier point fautif suffit à refuser
      fail('GF', { depth: d, time, gf: reached * 100, allowed: allowed * 100 });
    }
  };

  // ---------- Gaz : le plan utilise bien ceux demandés ----------
  if (plan.gases.length !== cfg.gases.length) fail('GAS_LIST');
  plan.gases.forEach((g, i) => {
    const asked = cfg.gases[i];
    if (!asked) return;
    const frac = (x) => (x > 1 ? x / 100 : x || 0);
    if (!(Math.abs(g.o2 - frac(asked.o2)) <= 1e-4) || !(Math.abs((g.he || 0) - frac(asked.he)) <= 1e-4)) fail('GAS_LIST', { gas: g.name });
  });

  // ---------- Relecture segment par segment ----------
  const flagged = (codes) => plan.warnings.some((w) => codes.includes(w.code));
  let depth = 0;
  let time = 0;
  let deepest = 0;
  let ascending = false;
  let anchorSeen = false;
  let gasIndex = 0;
  const stops = [];

  // Le premier palier fixe la pente des GF : placé trop profond, il autoriserait trop de sursaturation.
  // Il n'est justifié que si le GF bas interdisait de monter au palier suivant.
  const checkAnchor = () => {
    anchorSeen = true;
    let next = (Math.ceil(anchor / cfg.stopStep - 1e-9) - 1) * cfg.stopStep;
    if (next < cfg.lastStop) next = 0;
    if (!(reachedGf(next) > gfLow - GF_TOLERANCE)) fail('ANCHOR', { depth: anchor });
  };

  for (const s of plan.segments) {
    const gas = plan.gases[s.gasIndex];
    if (!gas || !Number.isFinite(s.from) || !Number.isFinite(s.to) || !Number.isFinite(s.duration) || s.duration < 0) {
      fail('SEGMENT', { time });
      break;
    }
    if (!(Math.abs(s.from - depth) <= DEPTH_TOLERANCE)) fail('DEPTH_JUMP', { time, depth: s.from });
    if (s.gasIndex !== gasIndex && s.kind !== 'switch') fail('GAS_CHANGE', { time, gas: gas.name });
    gasIndex = s.gasIndex;

    if (s.kind === 'switch') {
      if (s.duration !== 0 || s.from !== s.to) fail('SEGMENT', { time });
      continue;
    }

    if (s.kind === 'descent' || s.kind === 'bottom') {
      if (ascending || s.to < s.from) fail('ORDER', { time });
    } else if (s.kind === 'ascent' || s.kind === 'stop') {
      if (!ascending) {
        ascending = true;
        if (!(Math.abs(time - cfg.bottomTime) <= TIME_TOLERANCE)) fail('BOTTOM_TIME', { time });
        if (!(Math.abs(depth - cfg.depth) <= DEPTH_TOLERANCE)) fail('MAX_DEPTH', { depth });
      }
      if (s.kind === 'stop' ? s.to !== s.from : !(s.to < s.from)) fail('ORDER', { time });
    } else fail('SEGMENT', { time });

    if (ascending && anchor !== null && !anchorSeen && depth <= anchor + DEPTH_TOLERANCE) checkAnchor();

    // Vitesse de remontée
    if (s.kind === 'ascent') {
      const shallow = s.from <= cfg.shallowDepth + DEPTH_TOLERANCE;
      const limit = shallow ? cfg.ascentRateShallow || cfg.ascentRate : cfg.ascentRate;
      if (!((s.from - s.to) / s.duration <= limit * (1 + 1e-6))) fail('ASCENT_RATE', { time, depth: s.from });
    }

    // Gaz : jamais plus profond que le switch choisi, et toute ppO2 trop haute doit être signalée
    const maxDepth = Math.max(s.from, s.to);
    const pp = gas.o2 * ambient(maxDepth);
    if (s.gasIndex > 0) {
      if (!(maxDepth <= gas.switchDepth + DEPTH_TOLERANCE)) fail('GAS_TOO_DEEP', { time, depth: maxDepth, gas: gas.name });
      if (!(pp <= cfg.ppO2Deco + cfg.ppO2Tolerance + 1e-6) && !flagged(['PPO2_SWITCH', 'PPO2_MAX'])) fail('PPO2', { time, gas: gas.name });
    } else if (!(pp <= cfg.ppO2Bottom + 1e-6) && !flagged(['PPO2_BOTTOM'])) fail('PPO2', { time, gas: gas.name });

    // Tissus, avec contrôle du GF à chaque pas de la remontée
    const moving = s.from !== s.to;
    const n = moving ? Math.max(1, Math.ceil(s.duration / STEP)) : 1;
    if (ascending) checkGf(s.from, time);
    for (let k = 0; k < n; k++) {
      breathe(s.from + ((s.to - s.from) * (k + 0.5)) / n, s.duration / n, gas);
      if (ascending) checkGf(s.from + ((s.to - s.from) * (k + 1)) / n, time + (s.duration * (k + 1)) / n);
    }

    if (s.kind === 'stop') stops.push([s.from, s.duration]);
    depth = s.to;
    time += s.duration;
    deepest = Math.max(deepest, depth);
    if (!(Math.abs(s.runtime - time) <= TIME_TOLERANCE)) fail('RUNTIME', { time });
  }

  // ---------- Contrôles d'ensemble ----------
  if (!(Math.abs(depth) <= DEPTH_TOLERANCE) || !ascending) fail('NOT_SURFACED', { depth });
  if (!(Math.abs(deepest - cfg.depth) <= DEPTH_TOLERANCE)) fail('MAX_DEPTH', { depth: deepest });
  if (!(Math.abs(plan.runtime - time) <= TIME_TOLERANCE)) fail('RUNTIME', { time });
  if (!(Math.abs(plan.tts - (time - cfg.bottomTime)) <= TIME_TOLERANCE)) fail('RUNTIME', { time });
  if (anchor !== null && !anchorSeen) fail('ANCHOR', { depth: anchor });
  // Les paliers affichés sont ceux qui viennent d'être vérifiés
  if (plan.stops.length !== stops.length || plan.stops.some((s, i) => s.depth !== stops[i][0] || s.duration !== stops[i][1])) fail('STOPS');
  // Tissus transmis à la plongée successive
  for (let i = 0; i < 16; i++) {
    const t = plan.tissuesAtSurface;
    if (!(Math.abs(t.n2[i] - n2[i]) <= 1e-3) || !(Math.abs(t.he[i] - he[i]) <= 1e-3)) { fail('TISSUES', { compartment: i + 1 }); break; }
  }

  return { ok: violations.length === 0, violations, maxGfExcess: maxGfExcess * 100, surfaceGf: reachedGf(0) * 100 };
}
