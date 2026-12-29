// JARVIS DIVE — Tests du moteur (node tests/run.js)
import { createEnvironment, Tissues, loadSegment, ceilingPressure, PH2O, ZHL16C } from '../engine/zhl16c.js';
import { parseGas, mod, end, defaultSwitchDepth } from '../engine/gases.js';
import { cnsLimit } from '../engine/oxygen.js';
import { planDive, DEFAULTS } from '../engine/planner.js';
import { verifyPlan } from '../engine/verify.js';
import { readFileSync, readdirSync } from 'node:fs';
import { contingencyPlans, withPreviousDive, surfaceInterval, cnsAfterInterval } from '../engine/scenarios.js';
import { optimalBottomTime, OPTIMAL_LIMITS } from '../engine/optimal.js';
import { applyToolCalls, applyToolCall, TOOLS, DEFAULT_GASES } from '../assistant/commands.js';
import { parseCommand } from '../assistant/parser.js';
import { interpret } from '../assistant/conversation.js';
import { understand } from '../assistant/intents.js';
import { renderFacts } from '../assistant/facts.js';
import { optimalText } from '../assistant/optimal-text.js';
import { readDialog } from '../assistant/llm.js';
import { makeT } from '../i18n.js';

let failed = 0;
let passed = 0;
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`  ✔ ${name}${detail ? ' — ' + detail : ''}`); }
  else { failed++; console.log(`  ✘ ${name}${detail ? ' — ' + detail : ''}`); }
}
const close = (a, b, tol) => Math.abs(a - b) <= tol;

const env = createEnvironment();

console.log('\n1. Physique tissulaire');
{
  // Schreiner exact vs intégration numérique fine (descente 0 → 60 m en 3 min sur TX18/45)
  const gas = parseGas('18/45');
  const exact = loadSegment(new Tissues(env), env, 0, 60, 3, gas);
  const num = new Tissues(env);
  const n = 30000;
  for (let s = 0; s < n; s++) {
    const d = 60 * ((s + 0.5) / n);
    loadSegment(num, env, d, d, 3 / n, gas);
  }
  let maxErr = 0;
  for (let i = 0; i < 16; i++) maxErr = Math.max(maxErr, Math.abs(exact.n2[i] - num.n2[i]), Math.abs(exact.he[i] - num.he[i]));
  check('Schreiner = intégration numérique', maxErr < 1e-4, `écart max ${maxErr.toExponential(2)} bar`);

  // Saturation complète : 7 jours à 10 m à l'air
  const sat = loadSegment(new Tissues(env), env, 10, 10, 7 * 24 * 60, parseGas('Air'));
  const expected = (env.pressure(10) - PH2O) * 0.79;
  check('Saturation à 10 m', Math.abs(sat.n2[15] - expected) < 1e-3, `${sat.n2[15].toFixed(4)} vs ${expected.toFixed(4)}`);

  // Demi-période : compartiment 1 (5 min) à mi-chemin après 5 min
  const t = new Tissues(env);
  const p0 = t.n2[0];
  loadSegment(t, env, 30, 30, 5, parseGas('Air'));
  const pInsp = (env.pressure(30) - PH2O) * 0.79;
  check('Demi-période compartiment 1', close(t.n2[0], p0 + (pInsp - p0) / 2, 1e-9));

  // Surface, tissus à l'équilibre : aucun plafond
  check('Pas de plafond en surface', ceilingPressure(new Tissues(env), 0.3).pressure < env.surfacePressure);
  check('16 compartiments N2/He', ZHL16C.n2.ht.length === 16 && ZHL16C.he.a.length === 16);
}

console.log('\n2. Gaz et oxygène');
{
  const ean32 = parseGas('EAN32');
  check('MOD EAN32 @1.4', close(mod(ean32, 1.4, env), 33.3, 0.1), `${mod(ean32, 1.4, env).toFixed(2)} m`);
  check('Switch par défaut EAN50 = 21 m', defaultSwitchDepth(parseGas('EAN50'), env) === 21);
  check('Switch par défaut O2 = 6 m', defaultSwitchDepth(parseGas('O2'), env) === 6);
  check('END air 40 m (O2 narcotique) = 40 m', close(end(parseGas('Air'), 40, env), 40, 1e-6));
  check('END TX18/45 60 m ≈ 28 m', close(end(parseGas('18/45'), 60, env), 28, 1.5), `${end(parseGas('18/45'), 60, env).toFixed(1)} m`);
  check('Parse TX18/45', parseGas('tx18/45').name === 'TX18/45');
  check('Limite NOAA 1.4 = 150 min', cnsLimit(1.4) === 150);
  check('Limite NOAA 1.6 = 45 min', cnsLimit(1.6) === 45);
}

// Rejoue un plan minute par minute et vérifie qu'on ne passe jamais au-dessus du plafond.
function verifyNoCeilingViolation(plan, gases, cfg) {
  const t = new Tissues(env);
  const gfLow = cfg.gfLow / 100;
  const gfHigh = cfg.gfHigh / 100;
  const anchor = plan.gfAnchorDepth;
  const gfAt = (d) => (anchor ? Math.max(gfLow, Math.min(gfHigh, gfHigh - ((gfHigh - gfLow) * d) / anchor)) : gfHigh);
  let worst = -Infinity;
  for (const s of plan.segments) {
    if (s.duration <= 0) continue;
    const n = Math.max(1, Math.ceil(s.duration / 0.1));
    for (let k = 0; k < n; k++) {
      const a = s.from + ((s.to - s.from) * k) / n;
      const b = s.from + ((s.to - s.from) * (k + 1)) / n;
      loadSegment(t, env, a, b, s.duration / n, plan.gases[s.gasIndex]);
      if (s.kind === 'ascent' || s.kind === 'stop') {
        const c = env.depth(ceilingPressure(t, gfAt(b)).pressure);
        // En remontée on ne vérifie qu'aux points d'arrivée (paliers), comme le planificateur.
        if (k === n - 1) worst = Math.max(worst, c - b);
      }
    }
  }
  return worst;
}

function printPlan(title, plan) {
  console.log(`\n  ▸ ${title}`);
  for (const s of plan.stops) console.log(`     palier ${String(s.depth).padStart(2)} m  ${String(s.duration).padStart(3)} min  (${s.gas}, RT ${s.runtime.toFixed(1)})`);
  console.log(`     Runtime ${plan.runtime.toFixed(1)} min · TTS ${plan.tts.toFixed(1)} · Déco ${plan.decoTime} min · 1er palier ${plan.firstStop ?? '-'} m`);
  console.log(`     CNS ${plan.cns.toFixed(1)} % · OTU ${plan.otu.toFixed(0)} · NDL fin de fond ${plan.ndl} min`);
  console.log(`     Gaz : ${plan.gases.map((g) => `${g.name} ${g.liters} L`).join(' · ')}`);
  for (const w of plan.warnings) console.log(`     ⚠ [${w.level}] ${w.message}`);
}

console.log('\n3. Référence Subsurface (tests/testplan.cpp → testMetric, runtime attendu 109 min)');
{
  // TX15/45 79 m, 30 min RT, descente 23 m/min, GF 100/100, EAN36 @33 m, O2 @6 m,
  // remontée 30 ft/min, 10 ft/min dans les 6 derniers mètres, dernier palier 6 m, switch 1 min.
  const cfg = {
    depth: 79, bottomTime: 30,
    gases: [parseGas('15/45'), parseGas('EAN36', 33), parseGas('O2', 6)],
    gfLow: 100, gfHigh: 100,
    descentRate: 23, ascentRate: 9.144, ascentRateShallow: 3.048,
    lastStop: 6, switchStopMin: 1,
  };
  const plan = planDive(cfg);
  printPlan('TX15/45 79 m 30 min', plan);
  const tol = 0.01 * 109 + 1; // tolérance du test Subsurface : 1 % + 1 min
  check('Runtime ≈ 109 min (tolérance Subsurface)', close(plan.runtime, 109, tol), `${plan.runtime.toFixed(1)} min (±${tol.toFixed(1)})`);
  const sw = plan.segments.filter((s) => s.kind === 'switch');
  check('Switch EAN36 à 33 m puis O2 à 6 m', sw.length === 2 && sw[0].from === 33 && sw[1].from === 6);
  check('Aucune violation de plafond', verifyNoCeilingViolation(plan, cfg.gases, cfg) <= 1e-6);
}

console.log('\n4. Profil par défaut : Air (EAN21)');
{
  for (const [depth, time] of [[40, 20], [30, 25], [20, 40]]) {
    const cfg = { depth, bottomTime: time, gases: [parseGas('Air')], gfLow: 30, gfHigh: 85 };
    const plan = planDive(cfg);
    printPlan(`Air ${depth} m ${time} min GF 30/85`, plan);
    check(`Air ${depth} m : aucune violation de plafond`, verifyNoCeilingViolation(plan, cfg.gases, cfg) <= 1e-6);
  }
  // NDL air GF 100/100 depuis la surface (ordre de grandeur connu ZHL-16C)
  const ndl = (d) => planDive({ depth: d, bottomTime: d / 18 + 0.001, gases: [parseGas('Air')], gfLow: 100, gfHigh: 100 }).ndl;
  const n18 = ndl(18), n30 = ndl(30), n40 = ndl(40);
  console.log(`\n  NDL air GF100 : 18 m ${n18} min · 30 m ${n30} min · 40 m ${n40} min`);
  check('NDL air plausibles et décroissants', n18 > 45 && n18 < 70 && n30 > 12 && n30 < 22 && n40 > 5 && n40 < 12 && n18 > n30 && n30 > n40);
}

console.log('\n5. Cas réel validé : EAN27 + EAN47 @12 m (switch libre) + O2 @6 m, GF 30/85');
{
  const cfg = {
    depth: 40, bottomTime: 25,
    gases: [parseGas('EAN27'), parseGas('EAN47', 12), parseGas('O2', 6)],
    gfLow: 30, gfHigh: 85,
  };
  const plan = planDive(cfg);
  printPlan('EAN27 40 m 25 min', plan);
  const sw = plan.segments.filter((s) => s.kind === 'switch');
  check('Switch EAN47 à 12 m (pas au MOD) puis O2 à 6 m', sw.length === 2 && sw[0].from === 12 && sw[1].from === 6);
  check('Aucune violation de plafond', verifyNoCeilingViolation(plan, cfg.gases, cfg) <= 1e-6);
  // Un meilleur gaz de déco doit raccourcir la déco
  const airOnly = planDive({ ...cfg, gases: [parseGas('EAN27')] });
  check('Multi-gaz raccourcit la déco', plan.decoTime < airOnly.decoTime, `${plan.decoTime} vs ${airOnly.decoTime} min`);
  // GF plus conservateurs → déco plus longue
  const conservative = planDive({ ...cfg, gfLow: 20, gfHigh: 70 });
  check('GF 20/70 plus long que 30/85', conservative.runtime > plan.runtime);
}

console.log('\n6. Garde-fous');
{
  const p = planDive({ depth: 40, bottomTime: 20, gases: [parseGas('EAN32')] });
  check('Alerte ppO2 fond EAN32 à 40 m', p.warnings.some((w) => w.code === 'PPO2_BOTTOM'));
  const q = planDive({ depth: 40, bottomTime: 20, gases: [parseGas('Air'), parseGas('O2', 9)] });
  check('Pas d\'alerte O2 à 6 m (1.62 toléré)', !planDive({ depth: 40, bottomTime: 20, gases: [parseGas('Air'), parseGas('O2', 6)] }).warnings.some((w) => w.code === 'PPO2_SWITCH'));
  check('Alerte switch O2 à 9 m', q.warnings.some((w) => w.code === 'PPO2_SWITCH'));
  let threw = false;
  try { planDive({ depth: 60, bottomTime: 2, gases: [parseGas('Air')] }); } catch { threw = true; }
  check('Erreur si temps fond < descente', threw);
}

console.log('\n7. Blocs, réserve 50 bar, gaz minimum');
{
  const withCyl = (g, volume, startPressure) => ({ ...g, volume, startPressure });
  const cfg = { depth: 30, bottomTime: 25, gases: [withCyl(parseGas('Air'), 12, 200)], gfLow: 85, gfHigh: 85 };
  const p = planDive(cfg);
  const g = p.gases[0];
  check('Pression restante = départ − litres / volume', close(g.endPressure, 200 - g.liters / 12, 0.1), `${g.endPressure.toFixed(0)} bar`);
  // Gaz minimum à la main : 2 plongeurs × 20 L/min × 2, 1 min au fond + remontée sur le gaz fond
  let exp = env.pressure(30) * 1;
  p.segments.filter((s) => s.runtime > p.bottomEndRuntime + 1e-9 && s.kind !== 'switch')
    .forEach((s) => { exp += env.pressure((s.from + s.to) / 2) * s.duration; });
  check('Gaz minimum = 2 × SAC × 2 × exposition', close(p.minGas.liters, 2 * 20 * 2 * exp, 1), `${p.minGas.liters} L = ${p.minGas.bar.toFixed(0)} bar`);
  const small = planDive({ ...cfg, gases: [withCyl(parseGas('Air'), 7, 200)] });
  check('Alerte réserve < 50 bar (7 L)', small.warnings.some((w) => w.code === 'RESERVE'), `${small.gases[0].endPressure.toFixed(0)} bar`);
  check('Alerte gaz minimum (7 L)', small.warnings.some((w) => w.code === 'MIN_GAS'));
  check('Pas d\'alerte réserve avec bi 2×12', !planDive({ ...cfg, gases: [withCyl(parseGas('Air'), 24, 200)] }).warnings.some((w) => w.code === 'RESERVE'));
  const deco = planDive({ depth: 40, bottomTime: 25, gases: [withCyl(parseGas('EAN27'), 24, 200), withCyl(parseGas('EAN47', 12), 7, 200), withCyl(parseGas('O2', 6), 7, 200)] });
  check('Chaque bloc a sa pression restante', deco.gases.every((x) => Number.isFinite(x.endPressure)), deco.gases.map((x) => `${x.name} ${x.endPressure.toFixed(0)} bar`).join(' · '));
  check('Gaz minimum s\'arrête au premier switch', deco.minGas.liters < planDive({ ...cfg, depth: 40, bottomTime: 25, gases: [withCyl(parseGas('EAN27'), 24, 200)] }).minGas.liters);
}

console.log('\n8. Plans de secours et perte de gaz');
{
  const cfg = { depth: 40, bottomTime: 25, gases: [parseGas('EAN27'), parseGas('EAN47', 12), parseGas('O2', 6)] };
  const base = planDive(cfg);
  const sc = contingencyPlans(cfg);
  const get = (k, gas) => sc.find((x) => x.key === k && (!gas || x.gas === gas)).plan;
  check('+5 min plus long', get('PLUS_TIME').tts > base.tts, `DTR ${base.tts.toFixed(0)} → ${get('PLUS_TIME').tts.toFixed(0)}`);
  check('+3 m plus long', get('PLUS_DEPTH').tts > base.tts);
  check('+3 m +5 min le plus long', get('PLUS_BOTH').tts >= Math.max(get('PLUS_TIME').tts, get('PLUS_DEPTH').tts));
  check('Perte O2 plus longue', get('LOST_GAS', 'O2').decoTime > base.decoTime, `${base.decoTime} → ${get('LOST_GAS', 'O2').decoTime} min`);
  // Sans EAN47, on économise aussi la minute d'arrêt au switch : on compare à 1 min près.
  const lost47 = get('LOST_GAS', 'EAN47');
  check('Perte EAN47 : DTR au moins égale (à l\'arrêt de switch près)', lost47.tts >= base.tts - 1, `DTR ${base.tts.toFixed(1)} → ${lost47.tts.toFixed(1)} min`);
  check('5 scénarios (3 secours + 2 pertes)', sc.length === 5);
}

console.log('\n9. Plongée successive');
{
  const d1 = { depth: 40, bottomTime: 25, gases: [parseGas('Air')] };
  const d2 = { depth: 30, bottomTime: 25, gases: [parseGas('Air')] };
  const fresh = planDive(d2);
  const rep60 = planDive(withPreviousDive(d2, d1, 60).input);
  const rep180 = planDive(withPreviousDive(d2, d1, 180).input);
  const rep7d = planDive(withPreviousDive(d2, d1, 7 * 24 * 60).input);
  check('Successive (60 min) plus pénalisante que plongée seule', rep60.decoTime > fresh.decoTime, `${fresh.decoTime} → ${rep60.decoTime} min`);
  check('Intervalle plus long = moins de déco', rep180.decoTime <= rep60.decoTime, `${rep60.decoTime} → ${rep180.decoTime} min`);
  check('Après 7 jours = plongée seule', rep7d.decoTime === fresh.decoTime);
  check('CNS divisé par 2 en 90 min', close(cnsAfterInterval(40, 90), 20, 1e-9));
  const t = surfaceInterval(planDive(d1).tissuesAtSurface, env, 60);
  check('Désaturation en surface', t.n2[0] < planDive(d1).tissuesAtSurface.n2[0]);
}


console.log('\n10. Commandes vocales : analyseur + outils');
{
  const base = { depth: 40, bottomTime: 20, gfLow: 85, gfHigh: 85, gases: [{ mix: 'Air', switchDepth: null, volume: 12, startPressure: 200 }] };
  const run = (text, st = base) => applyToolCalls(st, parseCommand(text, st).calls).state;
  const full = run('40 mètres 25 minutes EAN27, EAN47 à 12, oxygène à 6, GF 85 85');
  check('Phrase complète → formulaire', full.depth === 40 && full.bottomTime === 25 && full.gases.map((g) => `${g.mix}@${g.switchDepth ?? '-'}`).join(' ') === 'EAN27@- EAN47@12 O2@6',
    full.gases.map((g) => `${g.mix}@${g.switchDepth ?? '-'}`).join(' '));
  check('« ajoute 5 minutes »', run('ajoute 5 minutes', full).bottomTime === 30);
  check('« 3 mètres de plus »', run('3 mètres de plus', full).depth === 43);
  check('« enlève l\'EAN47 »', run('enlève l\'EAN47', full).gases.length === 2);
  check('« bloc fond bi 12 »', run('bloc fond bi 12', full).gases[0].volume === 24);
  check('« bloc de 15 litres à 230 bars »', (() => { const g = run('bloc de 15 litres à 230 bars').gases[0]; return g.volume === 15 && g.startPressure === 230; })());
  check('« GF 30 sur 85 »', (() => { const x = run('GF 30 sur 85'); return x.gfLow === 30 && x.gfHigh === 85; })());
  check('Nombres en lettres', (() => { const x = run('quarante-cinq mètres vingt-cinq minutes'); return x.depth === 45 && x.bottomTime === 25; })());
  check('« nitrox 32 à 30 mètres » = gaz fond', (() => { const x = run('nitrox 32 à 30 mètres 40 minutes'); return x.gases[0].mix === 'EAN32' && x.depth === 30 && x.bottomTime === 40; })());
  check('« EAN50 à 21 » = gaz de déco', run('EAN50 à 21').gases[1].switchDepth === 21);
  check('Anglais', (() => { const x = run('40 meters 25 minutes on EAN27, EAN50 at 21, oxygen at 6'); return x.gases.length === 3 && x.gases[0].mix === 'EAN27'; })());
  check('Trimix', run('trimix 18/45 à 60 m 20 min, EAN50 à 21, O2 à 6').gases[0].mix === 'TX18/45');
  const withO2 = { ...base, bottomTime: 18, gases: [...base.gases, { mix: 'O2', switchDepth: 6, volume: 7, startPressure: 200 }] };
  check('« une vingtaine de minutes »', run('on reste une vingtaine de minutes', withO2).bottomTime === 20);
  check('« une demi-heure »', run('35 mètres pendant une demi-heure', withO2).bottomTime === 30);
  check('« nitrox 50 pour la déco » = déco, pas fond', (() => { const x = run('mets-moi du nitrox 50 pour la déco', withO2); return x.gases[0].mix === 'Air' && x.gases[1].mix === 'EAN50' && x.gases[1].switchDepth === 21; })());
  check('« vire l\'oxy »', run('vire l\'oxy', withO2).gases.length === 1);
  check('« on part au 32 à 30 mètres » = EAN32 au fond', (() => { const x = run('on part au 32 à 30 mètres pour 40 minutes', withO2); return x.gases[0].mix === 'EAN32' && x.depth === 30 && x.bottomTime === 40; })());
  check('« 30 mètres » reste une profondeur', run('descends à 30 mètres', withO2).depth === 30);
  check('Gaz de déco triés par profondeur', run('EAN50 à 21', withO2).gases.map((g) => g.mix).join(' ') === 'Air EAN50 O2');
  // Validation : un outil hors limites est refusé et l'état n'est pas modifié
  let refused = false;
  try { applyToolCall(base, { name: 'set_dive', args: { depth: 400 } }); } catch (e) { refused = e.code === 'x_RANGE'; }
  check('Profondeur 400 m refusée', refused);
  refused = false;
  try { applyToolCall(base, { name: 'remove_gas', args: { mix: 'Air' } }); } catch (e) { refused = e.code === 'x_REMOVE_BOTTOM'; }
  check('Impossible de retirer le gaz fond', refused);
  check('11 outils exposés au LLM', TOOLS.length === 11);
  // Le plan issu d'une commande est identique au plan saisi à la main
  const fromVoice = planDive({ ...full, gases: full.gases.map((g) => ({ ...parseGas(g.mix, g.switchDepth), volume: g.volume, startPressure: g.startPressure })) });
  const byHand = planDive({ depth: 40, bottomTime: 25, gfLow: 85, gfHigh: 85, gases: [parseGas('EAN27'), parseGas('EAN47', 12), parseGas('O2', 6)] });
  check('Plan vocal = plan manuel', fromVoice.runtime === byHand.runtime && fromVoice.decoTime === byHand.decoTime);
}


console.log('\n11. Conversation : questions → faits calculés');
{
  const st = { depth: 40, bottomTime: 25, gfLow: 85, gfHigh: 85, gases: [{ mix: 'EAN27' }, { mix: 'EAN47', switchDepth: 12 }, { mix: 'O2', switchDepth: 6 }] };
  const input = { depth: 40, bottomTime: 25, gfLow: 85, gfHigh: 85, gases: [{ ...parseGas('EAN27'), volume: 24, startPressure: 200 }, { ...parseGas('EAN47', 12), volume: 7, startPressure: 200 }, { ...parseGas('O2', 6), volume: 7, startPressure: 200 }] };
  const plan = planDive(input);
  const ids = (q) => understand(q, st).facts.map((f) => f.id).join(',');
  check('« mon gaz fond tient ? »', ids('est-ce que mon gaz fond tient ?') === 'gas_bottom,min_gas');
  check('« palier le plus long ? »', ids('quel est le palier le plus long ?') === 'longest_stop');
  check('« et si je perds l\'oxy ? » = scénario, pas une commande', (() => { const u = understand("et si je perds l'oxy ?", st); return u.facts[0].id === 'lost_gas' && u.facts[0].gas === 'O2' && !u.calls.length; })());
  check('« et avec 10 minutes de plus ? » = scénario sans modifier', (() => { const u = understand('et avec 10 minutes de plus ?', st); return u.facts[0].minutes === 10 && !u.calls.length; })());
  check('« rajoute 5 minutes » = commande', (() => { const u = understand('rajoute 5 minutes', st); return u.calls.length === 1 && !u.facts.length; })());
  const txt = renderFacts([{ id: 'gas_bottom' }, { id: 'min_gas' }], { plan, input });
  check('Réponse gaz fond : bons chiffres, bon gaz', txt.includes('nitrox 27') && txt.includes(`${Math.round(plan.gases[0].endPressure)} bars`) && !txt.includes('nitrox 47'), txt);
  const lost = renderFacts([{ id: 'lost_gas', gas: 'O2' }], { plan, input });
  const ref = contingencyPlans(input).find((x) => x.gas === 'O2').plan;
  check('Réponse perte O2 = plan de secours du moteur', lost.includes(`${Math.round(ref.tts)} minutes`), lost);
  check('Alerte annoncée si réserve franchie', renderFacts([{ id: 'plus_time', minutes: 10 }], { plan, input }).includes('Attention'));
  check('Élision : « bars d\'air »', renderFacts([{ id: 'min_gas' }], { plan: planDive({ depth: 30, bottomTime: 20, gases: [{ ...parseGas('Air'), volume: 12, startPressure: 200 }] }), input: {} }).includes("d'air"));
  check('Alertes traduites en anglais', renderFacts([{ id: 'plus_time', minutes: 10 }], { plan, input, t: makeT('en') }, 'en').includes('bar left'));
  check('Note du LLM contenant un chiffre supprimée', readDialog('{"calls":[],"facts":[],"note":"il te reste 91 bars"}').note === '');
  check('Fait inconnu ignoré', readDialog('{"calls":[],"facts":[{"id":"hack"},{"id":"tts"}],"note":""}').facts.length === 1);
}

console.log('\n13. Plan complet dicté en une phrase');
{
  const st0 = { depth: 40, bottomTime: 20, gfLow: 85, gfHigh: 85, gases: [{ mix: 'Air', switchDepth: null, volume: 12, startPressure: 200 }] };
  const run = (q) => applyToolCalls(st0, parseCommand(q, st0).calls).state;
  const desc = (x) => `${x.depth}m ${x.bottomTime}min | ` + x.gases.map((g) => `${g.mix}@${g.switchDepth ?? '-'} ${g.volume}L ${g.startPressure}b`).join(' ; ');
  const a = run('plongée à 30 mètres max et 45 minutes, au nitrox 32 en bi 12 à 230 bars, EAN50 à 21 en 11 litres, oxygène à 6 en 7 litres');
  check('Tout en une phrase (gaz, switchs, blocs, pressions)', desc(a) === '30m 45min | EAN32@- 24L 230b ; EAN50@21 11L 200b ; O2@6 7L 200b', desc(a));
  const b = run('30 mètres 45 minutes EAN32, bloc fond bi 12 à 230 bars, bloc EAN50 11 litres, EAN50 à 21, oxygène à 6');
  check('Bloc d\'un gaz de déco dicté avant le gaz', b.gases.find((g) => g.mix === 'EAN50').volume === 11 && b.gases[0].startPressure === 230, desc(b));
  check('« à l\'air en 15 litres »', run("30 mètres 45 minutes à l'air en 15 litres").gases[0].volume === 15);
}

console.log('\n14. Runtime max imposé par le DP');
{
  const c = (g, v, b = 200) => ({ ...g, volume: v, startPressure: b });
  const input = { depth: 30, bottomTime: 45, gfLow: 85, gfHigh: 85, runtimeLimit: 45, gases: [c(parseGas('EAN32'), 24, 230), c(parseGas('EAN50', 21), 11), c(parseGas('O2', 6), 7)] };
  check('Alerte si le runtime dépasse la limite', planDive(input).warnings.some((w) => w.code === 'RUNTIME_LIMIT'));
  const m = optimalBottomTime(input);
  check('Temps fond max respecte la limite, pas une minute de plus', planDive({ ...input, bottomTime: m.max }).runtime <= 45 && planDive({ ...input, bottomTime: m.max + 1 }).runtime > 45, `${m.max} min, limité par ${m.limits[0].code}`);
  check('Pas d\'alerte au temps fond max', !planDive({ ...input, bottomTime: m.max }).warnings.some((w) => w.code === 'RUNTIME_LIMIT'));
  const g = optimalBottomTime({ depth: 40, bottomTime: 20, gases: [c(parseGas('Air'), 12)] });
  check('Sans limite DP : limité par le gaz', ['MIN_GAS', 'RESERVE'].includes(g.limits[0].code) && !planDive({ depth: 40, bottomTime: g.max, gases: [c(parseGas('Air'), 12)] }).warnings.some((w) => w.code === 'MIN_GAS' || w.code === 'RESERVE'), `${g.max} min`);
  const st0 = { depth: 30, bottomTime: 45, gfLow: 85, gfHigh: 85, runtimeLimit: null, gases: [{ mix: 'Air', switchDepth: null, volume: 12, startPressure: 200 }] };
  const said = (q) => applyToolCalls(st0, parseCommand(q, st0).calls).state;
  check('« retour bateau à 45 minutes » = limite, pas le temps fond', (() => { const x = said('retour bateau à 45 minutes'); return x.runtimeLimit === 45 && x.bottomTime === 45; })());
  check('« runtime max 50 »', said('runtime max 50').runtimeLimit === 50);
  check('« 30 mètres 25 minutes, sortie à 45 minutes »', (() => { const x = said('30 mètres 25 minutes, sortie à 45 minutes'); return x.bottomTime === 25 && x.runtimeLimit === 45; })());
  check('« pas de limite »', said('pas de limite').runtimeLimit === null);
  check('« combien de temps je peux rester au fond ? » → temps fond max', understand('combien de temps je peux rester au fond ?', st0).facts.map((f) => f.id).join() === 'max_bottom');
  const txt = renderFacts([{ id: 'max_bottom' }], { plan: planDive(input), input });
  check('Réponse vocale temps fond max', txt.includes(`${m.max} minutes`) && txt.includes('45 minutes'), txt);
}

console.log('\n15. Courbe de pression des blocs');
{
  const c = (g, v) => ({ ...g, volume: v, startPressure: 200 });
  const p = planDive({ depth: 40, bottomTime: 25, gases: [c(parseGas('EAN27'), 24), c(parseGas('EAN47', 12), 7), c(parseGas('O2', 6), 7)] });
  const tr = p.gases.map((g) => g.pressureTrack);
  check('Chaque bloc a sa courbe', tr.every((x) => x && x.length >= 2));
  check('Départ à la pression de gonflage', tr.every((x) => x[0][0] === 0 && x[0][1] === 200));
  check('Arrivée = pression restante affichée', p.gases.every((g) => Math.abs(g.pressureTrack.at(-1)[1] - g.endPressure) < 1e-9));
  check('Courbe jamais croissante', tr.every((x) => x.every((pt, k) => k === 0 || pt[1] <= x[k - 1][1] + 1e-9)));
  const sw = p.segments.find((s) => s.kind === 'switch' && s.gas === 'O2').runtime;
  check('O2 plein jusqu\'au switch', tr[2].filter(([t]) => t <= sw - 1e-9).every(([, b]) => b === 200));
  check('Gaz fond stable après le switch', tr[0].filter(([t]) => t >= sw).every(([, b]) => Math.abs(b - p.gases[0].endPressure) < 1e-9));
}

console.log('\n16. ppO2 fond et ppO2 déco séparées');
{
  const st0 = { depth: 40, bottomTime: 20, gfLow: 85, gfHigh: 85, ppO2Bottom: 1.4, ppO2Deco: 1.6, gases: [{ mix: 'Air', switchDepth: null, volume: 12, startPressure: 200 }] };
  const said = (q, st = st0) => applyToolCalls(st, parseCommand(q, st).calls).state;
  check('« ppO2 fond 1,3 »', said('ppO2 fond 1,3').ppO2Bottom === 1.3);
  check('« ppO2 déco 1,5 »', said('ppO2 déco 1,5').ppO2Deco === 1.5);
  check('« ppO2 1,2 » = fond', said('ppO2 1,2').ppO2Bottom === 1.2);
  check('« ppO2 déco 1,5, EAN50 » : switch à la MOD 1.5 (18 m)', said('ppO2 déco 1,5, EAN50').gases[1]?.switchDepth === 18, JSON.stringify(said('ppO2 déco 1,5, EAN50').gases));
  check('EAN50 à ppO2 1.6 : switch 21 m', said('EAN50').gases[1].switchDepth === 21);
  let refused = false;
  try { said('ppO2 fond 2'); } catch (e) { refused = e.code === 'x_RANGE'; }
  check('ppO2 fond 2 bar refusée', refused);
  const p13 = planDive({ depth: 30, bottomTime: 20, ppO2Bottom: 1.3, gases: [parseGas('EAN36')] });
  check('Alerte fond selon la ppO2 fond réglée (EAN36 à 30 m > 1.3)', p13.warnings.some((w) => w.code === 'PPO2_BOTTOM'));
  const p15 = planDive({ depth: 40, bottomTime: 20, ppO2Deco: 1.5, gases: [parseGas('Air'), parseGas('EAN50', 21)] });
  check('Alerte switch selon la ppO2 déco réglée (EAN50 à 21 m > 1.5)', p15.warnings.some((w) => w.code === 'PPO2_SWITCH'));
}

console.log('\n12. Compréhension hybride');
{
  const st = { depth: 40, bottomTime: 25, gfLow: 85, gfHigh: 85, gases: [{ mix: 'EAN27' }, { mix: 'O2', switchDepth: 6 }] };
  let llmCalled = 0;
  const fakeLlm = async () => { llmCalled++; return '{"calls":[],"facts":[{"id":"tts"}],"note":""}'; };
  const a1 = await interpret('rajoute 5 minutes', st, [], fakeLlm);
  check('Analyseur d\'abord : pas d\'appel au LLM si la phrase est comprise', a1.source === 'parser' && llmCalled === 0);
  const a2 = await interpret('bon alors, ça sort quand cette histoire ?', st, [], fakeLlm);
  check('LLM seulement pour une phrase non comprise', a2.source === 'llm' && llmCalled === 1 && a2.facts[0].id === 'tts');
  const a3 = await interpret('blabla', st, [], async () => { throw new Error('boom'); });
  check('LLM en panne : pas de plantage', a3.source === 'parser');
}

console.log('\n17. Vérificateur indépendant');
{
  const code = (over) => { try { planDive({ depth: 40, bottomTime: 25, gases: [parseGas('Air')], ...over }); return 'ACCEPTÉ'; } catch (e) { return e.code; } };
  // Régression : une case GF vide donnait un plan sans aucun palier (0 min au lieu de 25)
  check('GF vide refusé', code({ gfLow: NaN }) === 'INVALID_GF' && code({ gfHigh: NaN }) === 'INVALID_GF');
  const fields = ['descentRate', 'ascentRate', 'lastStop', 'switchStopMin', 'ppO2Bottom', 'ppO2Deco', 'waterDensity', 'surfacePressure',
    'sacBottom', 'sacDeco', 'reservePressure', 'minGasDivers', 'minGasStressFactor', 'minGasProblemMin', 'initialCns'];
  const leaks = fields.filter((f) => code({ [f]: NaN }) !== 'INVALID_SETTING' || code({ [f]: undefined }) !== 'INVALID_SETTING');
  check('Tout réglage vide refusé', leaks.length === 0, leaks.join(', ') || `${fields.length} réglages`);
  check('Vitesse nulle ou négative refusée', code({ ascentRate: 0 }) === 'INVALID_SETTING' && code({ ascentRate: -9 }) === 'INVALID_SETTING' && code({ descentRate: 0 }) === 'INVALID_SETTING');
  let nan = false;
  try { const x = new Tissues(env); x.n2[3] = NaN; ceilingPressure(x, 0.85); } catch (e) { nan = e.code === 'INVALID_STATE'; }
  check('Plafond NaN = erreur, jamais « pas de plafond »', nan);
  let interval = false;
  try { const d = { depth: 30, bottomTime: 25, gases: [parseGas('Air')] }; withPreviousDive(d, d, NaN); } catch (e) { interval = e.code === 'INVALID_SETTING'; }
  check('Intervalle de surface vide refusé', interval);

  // Sabotages : chaque altération d'un plan correct doit être détectée
  const input = { depth: 45, bottomTime: 30, gfLow: 30, gfHigh: 85, gases: [parseGas('EAN27'), parseGas('EAN47', 12), parseGas('O2', 6)] };
  const cfg = { ...DEFAULTS, ...input };
  const good = planDive(input);
  check('Plan correct accepté', verifyPlan(good, cfg).ok, `GF en surface ${good.verification.surfaceGf.toFixed(1)}`);
  // Décale les runtimes et la synthèse pour que seul le défaut visé subsiste
  const rebuild = (p) => {
    let time = 0;
    for (const s of p.segments) { time += s.duration; s.runtime = time; }
    p.runtime = time;
    p.tts = time - cfg.bottomTime;
    p.stops = p.segments.filter((s) => s.kind === 'stop').map((s) => ({ depth: s.from, duration: s.duration, runtime: s.runtime, gas: s.gas }));
  };
  const sabotage = (name, expected, change, sync = true) => {
    const p = structuredClone({ ...good, verification: null });
    change(p);
    if (sync) rebuild(p);
    const codes = verifyPlan(p, cfg).violations.map((v) => v.code);
    check(`Sabotage détecté : ${name}`, codes.includes(expected), codes.join(', ') || 'ACCEPTÉ');
  };
  const lastStop = (p) => p.segments.filter((s) => s.kind === 'stop').at(-1);
  const firstStop = (p) => p.segments.find((s) => s.kind === 'stop');
  sabotage('1 min de moins au dernier palier', 'GF', (p) => { lastStop(p).duration -= 1; });
  sabotage('premier palier raccourci', 'GF', (p) => { firstStop(p).duration = 0; });
  sabotage('paliers supprimés', 'GF', (p) => { p.segments = p.segments.filter((s) => s.kind !== 'stop'); });
  sabotage('ancrage des GF trop profond', 'ANCHOR', (p) => { p.gfAnchorDepth = 39; });
  sabotage('oxygène respiré à 12 m', 'GAS_TOO_DEEP', (p) => { p.segments.forEach((s) => { if (s.gas === 'EAN47') s.gasIndex = 2; }); });
  sabotage('gaz fond remplacé', 'GAS_LIST', (p) => { p.gases[0].o2 = 0.32; });
  sabotage('remontée trop rapide', 'ASCENT_RATE', (p) => { p.segments.find((s) => s.kind === 'ascent').duration /= 2; });
  sabotage('profondeur max sous-estimée', 'MAX_DEPTH', (p) => { p.segments.forEach((s) => { if (s.from === 45) s.from = 42; if (s.to === 45) s.to = 42; }); });
  sabotage('temps fond sous-estimé', 'BOTTOM_TIME', (p) => { p.segments.find((s) => s.kind === 'bottom').duration -= 5; });
  sabotage('segment manquant', 'DEPTH_JUMP', (p) => { p.segments.splice(p.segments.findIndex((s) => s.kind === 'ascent'), 1); });
  sabotage('palier affiché différent du palier calculé', 'STOPS', (p) => { p.stops[0] = { ...p.stops[0], duration: p.stops[0].duration + 1 }; }, false);
  sabotage('runtime affiché faux', 'RUNTIME', (p) => { p.runtime -= 2; }, false);
  sabotage('durée NaN', 'SEGMENT', (p) => { lastStop(p).duration = NaN; }, false);
  sabotage('tissus de fin de plongée faussés', 'TISSUES', (p) => { p.tissuesAtSurface.n2[4] -= 0.1; }, false);

  // Balayage : profils pseudo-aléatoires reproductibles, successives comprises
  let seed = 20261229;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const randomDive = () => {
    const gfLow = pick([10, 20, 30, 50, 70, 85, 100]);
    const gases = [parseGas(pick(['Air', 'EAN27', 'EAN32', '18/45']))];
    if (rnd() < 0.5) gases.push(parseGas(pick(['EAN47', 'EAN50']), pick([12, 15, 20, 21])));
    if (rnd() < 0.5) gases.push(parseGas('O2', pick([3, 6])));
    return { depth: pick([12, 18, 21, 25, 30, 33, 40, 41.5, 45, 50, 57, 60]), bottomTime: 5 + Math.floor(rnd() * 50), gases, gfLow,
      gfHigh: pick([70, 80, 85, 95, 100].filter((x) => x >= gfLow)), lastStop: pick([3, 6]), ascentRate: pick([3, 6, 9, 10, 18]), switchStopMin: pick([0, 1, 3]) };
  };
  let accepted = 0;
  const rejected = [];
  for (let k = 0; k < 2000; k++) {
    let dive = randomDive();
    try {
      if (k % 4 === 0) dive = withPreviousDive(dive, randomDive(), pick([30, 60, 180])).input;
      planDive(dive);
      accepted++;
    } catch (e) { if (!['EXCESSIVE_DECO'].includes(e.code)) rejected.push(`${e.code} ${JSON.stringify(e.params)}`); }
  }
  check('2000 profils aléatoires : aucun plan refusé par le vérificateur', rejected.length === 0, rejected[0] || `${accepted} acceptés, ${2000 - accepted} en déco excessive`);

  // Hors ligne : un module du moteur absent du cache empêcherait l'app de démarrer sans réseau
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  const missing = readdirSync(new URL('../engine/', import.meta.url)).filter((f) => !sw.includes(`'engine/${f}'`));
  check('Tous les modules du moteur sont en cache hors ligne', missing.length === 0, missing.join(', '));
}

console.log('\n18. Comparaison avec Subsurface 6.0.5873 (relevés du 29/12/2026)');
{
  // Plans saisis à la main dans le planificateur de Subsurface : descente 18 m/min, remontée 9 m/min,
  // eau de mer 1,03, 1013 mbar, dernier palier 6 m, switch 1 min, temps fond descente comprise.
  // Subsurface affiche des minutes entières et cale la fin des paliers sur une minute ronde du runtime ;
  // JARVIS arrondit chaque palier à la minute supérieure : 1 min d'écart par palier est donc normale.
  const parse = (txt) => Object.fromEntries(txt.split(' ').map((x) => x.split(':').map(Number)));
  const format = (stops) => stops.map((s) => `${s.depth}:${s.duration}`).join(' ');
  const compare = (name, dive, { subsurface, runtime, jarvis }) => {
    const plan = planDive({ lastStop: 6, ...dive });
    const mine = parse(format(plan.stops));
    const theirs = parse(subsurface);
    const depths = [...new Set([...Object.keys(mine), ...Object.keys(theirs)])];
    const gap = Math.max(...depths.map((d) => Math.abs((mine[d] || 0) - (theirs[d] || 0))));
    check(`${name} : paliers JARVIS inchangés`, format(plan.stops) === jarvis, format(plan.stops));
    check(`${name} : au plus 1 min d'écart par palier`, gap <= 1, `Subsurface ${subsurface}`);
    return plan.runtime - runtime;
  };
  const same = (name, dive, ref) => {
    const diff = compare(name, { gfLow: 85, gfHigh: 85, ...dive }, ref);
    check(`${name} : runtime à 1 min près`, Math.abs(diff) <= 1, `écart ${diff.toFixed(1)} min`);
  };
  const EAN27 = parseGas('EAN27'), EAN47 = parseGas('EAN47', 12), O2 = parseGas('O2', 6);

  same('Air 40 m 25 min', { depth: 40, bottomTime: 25, gases: [parseGas('Air')] },
    { subsurface: '9:2 6:32', runtime: 63, jarvis: '9:2 6:32' });
  same('EAN27/47/O2 40 m 25 min (cas réel)', { depth: 40, bottomTime: 25, gases: [EAN27, EAN47, O2] },
    { subsurface: '12:1 6:6', runtime: 37, jarvis: '12:1 6:7' });
  same('EAN27/47/O2 40 m 40 min', { depth: 40, bottomTime: 40, gases: [EAN27, EAN47, O2] },
    { subsurface: '12:1 9:4 6:16', runtime: 65, jarvis: '12:1 9:3 6:16' });
  same('EAN27/47 sans O2 40 m 40 min', { depth: 40, bottomTime: 40, gases: [EAN27, EAN47] },
    { subsurface: '12:1 9:4 6:31', runtime: 80, jarvis: '12:1 9:3 6:31' });

  // GF bas < GF haut : JARVIS interpole le GF selon la profondeur (Baker), Subsurface trace une droite
  // entre les pressions tolérées, plus stricte entre le premier palier et la surface. Écart attendu.
  const diff = compare('Air/EAN50/O2 50 m 25 min GF 30/70',
    { depth: 50, bottomTime: 25, gfLow: 30, gfHigh: 70, gases: [parseGas('Air'), parseGas('EAN50', 21), O2] },
    { subsurface: '24:1 21:1 18:1 15:3 12:4 9:5 6:16', runtime: 61, jarvis: '21:1 18:1 15:2 12:3 9:5 6:15' });
  check('GF 30/70 : JARVIS plus court de 4 min au plus (interpolation des GF)', diff <= 0 && diff >= -4, `écart ${diff.toFixed(1)} min`);
}

console.log('\n19. Sécurité : une phrase ambiguë ne modifie jamais le plan');
{
  const st = { depth: 40, bottomTime: 25, gfLow: 85, gfHigh: 85, lastStop: 3, repetitive: false, surfaceInterval: 60,
    gases: [{ mix: 'EAN27', switchDepth: null, volume: 24, startPressure: 200 }, { mix: 'EAN47', switchDepth: 12, volume: 7, startPressure: 200 }] };
  const rejected = [
    'palier de sécurité 3 minutes à 5 mètres', '3 minutes de palier à 5 mètres', 'ajoute 2 minutes au palier de 6 mètres',
    'ajoute un stage de 50', 'ajoute un stage de 7 litres', 'bloc de 50', 'mets moi 45 mètres 30 minutes air, 50 à 21 et oxy à 6',
    'remonte à 30 mètres après 10 minutes', 'remonter à 30 mètres', 'vitesse de remontée 9 mètres par minute',
    "j'ai fait une plongée ce matin à 30 mètres 40 minutes", '30 minutes à 40 mètres puis 10 minutes à 20 mètres',
    'combien de temps à 6 mètres ?', '32,5 mètres 20 minutes', 'cent dix mètres 20 minutes', '40 mètres 25 minutes, 32 pour cent',
    'safety stop 3 minutes at 5 meters', 'first dive 30 meters 40 minutes',
  ];
  for (const q of rejected) {
    const u = understand(q, st);
    check(`Refusée : « ${q} »`, !u.calls.length && !!u.rejected, u.rejected || JSON.stringify(u.calls));
  }
  const said = (q, s = st) => { const u = understand(q, s); if (u.rejected) throw new Error(`refusée : ${u.rejected}`); return applyToolCalls(s, u.calls).state; };
  const ls = said('dernier palier à 6 mètres');
  check('« dernier palier à 6 mètres » règle le dernier palier, pas la profondeur', ls.lastStop === 6 && ls.depth === 40);
  const mix = said('40 mètres 30 minutes, dernier palier à 6 mètres');
  check('Profondeur, temps et dernier palier dans la même phrase', mix.depth === 40 && mix.bottomTime === 30 && mix.lastStop === 6);
  const dp = said("le DP veut qu'on sorte à 45 minutes");
  check('« le DP veut qu\'on sorte à 45 minutes » = limite, pas le temps fond', dp.runtimeLimit === 45 && dp.bottomTime === 25);
  const code = (q, s = st) => { try { said(q, s); return 'OK'; } catch (e) { return e.code; } };
  check('Dernier palier à 5 m refusé', code('dernier palier à 5 mètres') === 'x_LAST_STOP');
  check('Intervalle sans plongée successive : refusé, temps fond inchangé', code('intervalle de surface 90 minutes') === 'x_NOT_REPETITIVE');
  const si = said('intervalle de surface 1h30', { ...st, repetitive: true });
  check('« intervalle de surface 1h30 » = 90 min, temps fond inchangé', si.surfaceInterval === 90 && si.bottomTime === 25);
  check('« une heure et quart » = 75 min', said('30 mètres une heure et quart').bottomTime === 75);
  check('« un quart d\'heure » = 15 min', said("30 mètres un quart d'heure").bottomTime === 15);
  check('« combien de temps je peux rester à 30 mètres ? » : profondeur prise en compte', said('combien de temps je peux rester à 30 mètres ?').depth === 30);

  // LLM : un nombre jamais prononcé est refusé, et une phrase ambiguë ne lui est pas confiée
  const llm = (out) => async () => JSON.stringify({ calls: [], facts: [], note: '', ...out });
  const wrong = await interpret('allez on tente trente-deux sous la quille', st, [], llm({ calls: [{ name: 'set_dive', args: { depth: 60 } }] }));
  check('LLM : nombre inventé refusé', !wrong.calls.length && !!wrong.rejected);
  const good = await interpret('allez on tente trente-deux sous la quille', st, [], llm({ calls: [{ name: 'set_dive', args: { depth: 32 } }] }));
  check('LLM : nombre prononcé accepté', good.calls.length === 1 && !good.rejected);
  let called = false;
  await interpret('palier de sécurité 3 minutes à 5 mètres', st, [], async () => { called = true; return '{}'; });
  check('LLM non consulté pour une phrase refusée', !called);
}

console.log('\n20. Sécurité : hypoxie et manque de gaz');
{
  const c = (g, v) => ({ ...g, volume: v, startPressure: 200 });
  const has = (p, code) => p.warnings.some((w) => w.code === code && w.level === 'danger');
  const hyp = (m) => has(planDive({ depth: 60, bottomTime: 15, gases: [parseGas(m)] }), 'HYPOXIC');
  check('TX10/70 : alerte d\'hypoxie', hyp('10/70'));
  check('TX15/45 : alerte d\'hypoxie', hyp('15/45'));
  check('TX18/45 et air : pas d\'alerte', !hyp('18/45') && !hyp('Air'));

  const input = { depth: 90, bottomTime: 20, gases: [c(parseGas('10/70'), 24), c(parseGas('EAN50', 21), 12), c(parseGas('O2', 6), 12)] };
  const p = planDive(input);
  const g = p.gases[0];
  check('Litres manquants = besoin − contenu du bloc', g.missingLiters > 0 && Math.abs(g.missingLiters - (g.liters - 4800)) <= 1, `${g.missingLiters} L`);
  check('Pression brute négative conservée', g.endPressure < 0);
  check('Bloc suffisant : 0 L manquant', p.gases[1].missingLiters === 0);
  for (const lang of ['fr', 'en']) {
    const txt = renderFacts([{ id: 'summary' }], { plan: p, input, t: makeT(lang) }, lang);
    check(`Résumé vocal (${lang}) : hypoxie et manque annoncés`, txt.includes(String(g.missingLiters)) && /hypox/.test(txt), txt);
    const all = renderFacts([{ id: 'gas_all' }], { plan: p, input, t: makeT(lang) }, lang);
    check(`Gaz (${lang}) : litres manquants, pas « 0 bar »`, all.includes(String(g.missingLiters)) && !/ 0 bar/.test(all), all);
  }
  const low = planDive({ depth: 40, bottomTime: 25, gases: [c(parseGas('Air'), 18)] });
  check('Sous la réserve sans manque : alerte de réserve inchangée', low.gases[0].missingLiters === 0 && low.warnings.some((w) => w.code === 'RESERVE' && !w.key));
}

console.log('\n21. Dictée réelle (transcriptions de reconnaissance vocale)');
{
  const st = { depth: 40, bottomTime: 25, gfLow: 85, gfHigh: 85, gases: [{ mix: 'EAN27', switchDepth: null }] };
  const json = (q) => JSON.stringify(understand(q, st).calls);
  // Régression : « Itox47 à 12 mètres » était compris « profondeur 12 m »
  check('« Itox47 à 12 mètres. Oxygène à 6 mètres. » = gaz de déco, pas une profondeur', json('Itox47 à 12 mètres. Oxygène à 6 mètres.')
    === '[{"name":"add_deco_gas","args":{"mix":"EAN47","switch_depth":12}},{"name":"add_deco_gas","args":{"mix":"O2","switch_depth":6}}]');
  const full = understand('40 mètres, 25 minutes, Nitrox 27. Itox47 à 12 mètres. Oxygène à 6 mètres.', st).calls;
  check('Plongée complète dictée d\'un bloc : 40 m et 2 gaz de déco', full.filter((c) => c.args.depth !== undefined).map((c) => c.args.depth).join() === '40' && full.filter((c) => c.name === 'add_deco_gas').length === 2);
  check('« Gradient factor. 30, 85. »', json('Gradient factor. 30, 85.') === '[{"name":"set_gf","args":{"low":30,"high":85}}]');
  for (const q of ['Raj 5 minutes.', '32 mètres ou 32.', 'Xyz47 à 12 mètres.', 'Itox à 12 mètres.']) {
    const r = understand(q, st);
    check(`« ${q} » : rien appliqué, on fait répéter`, r.calls.length === 0 && !!r.rejected, r.rejected);
  }
  const ok = ['40 mètres 25 minutes nitrox 27', 'on descend sur l\'épave à 42 mètres et on y reste une vingtaine de minutes', 'let\'s do 35 meters for half an hour', '32 mètres au 32'];
  const wrong = ok.filter((q) => !understand(q, st).calls.length);
  check('Les phrases correctes passent toujours', wrong.length === 0, wrong.join(' ; '));
}

console.log('\n22. Voix hors ligne');
{
  const { FILES, VOICE_CACHE } = await import('../assistant/voice.js');
  const { createHash } = await import('node:crypto');
  const { gunzipSync } = await import('node:zlib');
  const raw = Object.fromEntries(FILES.map((f) => [f.key, readFileSync(new URL(`../${f.path}`, import.meta.url))]));
  check('Taille et empreinte des fichiers', FILES.every((f) => raw[f.key].length === f.bytes && createHash('sha256').update(raw[f.key]).digest('hex') === f.sha256));
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  check('Une mise à jour de l\'app n\'efface pas la voix', !VOICE_CACHE.startsWith('jarvis-dive-v') && sw.includes("url.pathname.includes('/voice/')"));
  const missing = readdirSync(new URL('../assistant/', import.meta.url)).filter((f) => !sw.includes(`'assistant/${f}'`));
  check('Tous les modules de l\'assistant sont en cache hors ligne', missing.length === 0, missing.join(', '));
  const { VoiceEngine } = await import('../assistant/voice-engine.js');
  const e = new VoiceEngine({ wasm: raw.wasm, model: new Uint8Array(gunzipSync(raw.model)), vad: new Uint8Array(gunzipSync(raw.vad)) });
  e.start();
  for (let i = 0; i < 50; i++) e.push(new Float32Array(640));
  check('Le moteur vocal se charge ; silence = aucun texte', e.finish() === '');
}

console.log('\n23. Dictée coupée par une pause (iPhone, 29/12/2026)');
{
  const st = { depth: 30, bottomTime: 20, gfLow: 85, gfHigh: 85, gases: [{ mix: 'Air', switchDepth: null, volume: 12, startPressure: 200 }] };
  const said = (q) => { const u = understand(q, st); if (u.rejected) throw new Error(`refusée : ${u.rejected}`); return applyToolCalls(st, u.calls).state; };
  const desc = (x) => `${x.depth} ${x.bottomTime} ${x.gfLow}/${x.gfHigh} ${x.gases.map((g) => `${g.mix}@${g.switchDepth ?? '-'}`).join(' ')}`;
  const tryDesc = (q) => { try { return desc(said(q)); } catch (e) { return e.message; } };
  for (const q of ['OK prépare-moi', 'Prépare-moi une', '40 mètres et', '40 mètres, 25 minutes, nitrox', 'rajoute', 'oxygène à']) {
    const u = understand(q, st);
    check(`Phrase coupée : « ${q} » ne change rien et ne répond pas`, u.unfinished && !u.calls.length && !u.facts.length);
  }
  check('« OK » seul ne lit pas le plan', understand('OK', st).facts.length === 0);
  check('« est-ce que tout est ok ? » reste une question', understand('est-ce que tout est ok ?', st).facts.some((f) => f.id === 'alerts'));
  const want = '40 25 85/85 EAN27@-';
  for (const q of ['OK prépare-moi une plongée à 40 mètres, 25 minutes, nitrox 27', 'prépare-moi une plongée de 25 minutes à 40 mètres au nitrox 27', 'mets-moi 40 mètres, 25 minutes, nitrox 27']) check(`« ${q} »`, tryDesc(q) === want, tryDesc(q));
  check('« une heure » = 60 min, « vingt et une minutes » = 21 min', said('une heure').bottomTime === 60 && said('vingt et une minutes').bottomTime === 21);
  check('« 40 mètres, 25 minutes, rajoute 5 minutes » = 30 min', said('40 mètres, 25 minutes, rajoute 5 minutes').bottomTime === 30);
  check('« 25 minutes, enlève 5 minutes » = 20 min', said('25 minutes, enlève 5 minutes').bottomTime === 20);
  check('« 40 mètres, 3 mètres de plus » = 43 m', said('40 mètres, 3 mètres de plus').depth === 43);
  check('« GF trente quatre-vingt-cinq » = 30/85', tryDesc('GF trente quatre-vingt-cinq') === '30 20 30/85 Air@-');
  check('« quatre-vingt-dix minutes », « soixante-dix-sept minutes »', said('quatre-vingt-dix minutes').bottomTime === 90 && said('soixante-dix-sept minutes').bottomTime === 77);
  check('« nitrox trente-quatre, vingt-cinq minutes » reste 34 et 25', tryDesc('nitrox trente-quatre, vingt-cinq minutes') === '30 25 85/85 EAN34@-');

  const { hasEndWord, withoutEndWord } = await import('../assistant/end-word.js');
  check('« terminé », « terminer », « c\'est terminé. » finissent la dictée', ['40 mètres terminé', '40 mètres, terminer', '40 mètres. C\'est terminé.', '40 mètres Terminée'].every((x) => hasEndWord(x) && /^40 mètres[.,]?$/.test(withoutEndWord(x))));
  check('Le mot de fin ne compte qu\'à la fin, et entier', !hasEndWord('terminé à 40 mètres') && !hasEndWord('interminé') && !hasEndWord('40 mètres'));

  // Safari simulé : sessions de reconnaissance avec des résultats livrés en morceaux
  const { listenBrowser } = await import('../assistant/safari-voice.js');
  const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
  const times = { wait: (x) => (hasEndWord(x) ? 20 : 150), nothing: 120, max: 2000, closing: 60 };
  const session = async (script, { deaf = false } = {}) => {
    let sr;
    const seen = { ends: [], errors: [], continuous: null };
    class FakeSR {
      start() { sr = this; seen.continuous = this.continuous; }
      stop() { if (!deaf) setTimeout(() => this.onend(), 5); }
      abort() { seen.aborted = true; }
    }
    const l = listenBrowser(FakeSR, 'fr-FR', { onPartial: () => {}, onEnd: (x) => seen.ends.push(x), onError: (e) => seen.errors.push(e) }, times);
    const say = (...parts) => sr.onresult({ resultIndex: parts.length - 1, results: parts.map((x) => Object.assign([{ transcript: x }], { isFinal: true })) });
    await script({ say, sr: () => sr, stop: l.stop, seen });
    await sleep(320);
    return seen;
  };
  const paused = await session(async ({ say, seen }) => {
    say('OK prépare-moi'); await sleep(80);
    seen.early = seen.ends.length;
    say('OK prépare-moi', ' une plongée à 40 mètres'); await sleep(80);
    say('OK prépare-moi', ' une plongée à 40 mètres', ' 25 minutes nitrox 27 terminé');
  });
  check('Pause après « prépare-moi » : la phrase entière arrive, une seule fois', paused.continuous === true && paused.early === 0 && paused.ends.length === 1 && tryDesc(paused.ends[0]) === want, paused.ends.join(' | '));
  const silent = await session(async ({ say }) => { say('40 mètres 25 minutes'); });
  check('Sans « terminé », un long silence finit la phrase', silent.ends.join() === '40 mètres 25 minutes');
  const tapped = await session(async ({ say, stop }) => { say('40 mètres'); stop(); });
  check('Appui sur le bouton : phrase traitée', tapped.ends.join() === '40 mètres');
  const stuck = await session(async () => {}, { deaf: true });
  check('Safari muet qui ne se ferme pas : écoute terminée quand même', stuck.ends.length === 1 && stuck.ends[0] === '' && stuck.aborted);
  const denied = await session(async ({ sr }) => { sr().onerror({ error: 'not-allowed' }); sr().onend(); });
  check('Micro refusé : erreur signalée une fois', denied.errors.join() === 'not-allowed' && !denied.ends.length);
  const swTxt = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  check('Modules de dictée en cache hors ligne', ['safari-voice', 'end-word', 'voice'].every((f) => swTxt.includes(`'assistant/${f}.js'`)));
}

console.log('\n24. Une phrase qui ne règle pas la plongée ne change rien');
{
  const st = { depth: 40, bottomTime: 20, gfLow: 85, gfHigh: 85, gases: [{ mix: 'Air', switchDepth: null, volume: 12, startPressure: 200 }] };
  const desc = (x) => `${x.depth} ${x.bottomTime} ${x.gases.map((g) => `${g.mix}@${g.switchDepth ?? '-'}`).join(' ')}`;
  const lines = readFileSync(new URL('./phrases-refus.txt', import.meta.url), 'utf8').split(/\r?\n/).filter((l) => /^[+-]\|/.test(l)).map((l) => l.split('|'));
  const got = (q) => { const u = understand(q, st); return u.calls.length ? desc(applyToolCalls(st, u.calls).state) : 'rien'; };
  const miss = (k) => lines.filter((l) => l[0] === k && got(l[1]) !== (k === '+' ? l[2] : 'rien')).map((l) => `« ${l[1]} » → ${got(l[1])}`);
  const count = (k) => lines.filter((l) => l[0] === k).length;
  check('Hors sujet, négation, avis, passé, délai : rien n\'est appliqué', count('-') > 80 && miss('-').length === 0, miss('-').join(' ; ') || `${count('-')} phrases`);
  check('Vraies demandes : bon réglage', count('+') > 50 && miss('+').length === 0, miss('+').join(' ; ') || `${count('+')} phrases`);
  const st2 = { ...st, gases: [...st.gases, { mix: 'O2', switchDepth: 6, volume: 7, startPressure: 200 }] };
  check('« Enlèves l\'oxygène », « retirer l\'oxygène » le retirent', ['Enlèves l\'oxygène', 'retirer l\'oxygène'].every((q) => applyToolCalls(st2, understand(q, st2).calls).state.gases.length === 1));
  check('Question qui cite un gaz : réponse, sans ajouter le gaz', (() => { const u = understand('et la toxicité de l\'oxygène ?', st); return !u.calls.length && u.facts.some((f) => f.id === 'oxygen'); })());
}

console.log('\n25. Temps de fond optimal');
{
  const c = (g, v, b = 200) => ({ ...g, volume: v, startPressure: b });
  const EAN27 = parseGas('EAN27'), EAN47 = parseGas('EAN47', 12), O2 = parseGas('O2', 6);
  const real = { depth: 40, lastStop: 6, gases: [c(EAN27, 24, 230), c(EAN47, 11), c(O2, 7)] };
  const codes = (o) => o.limits.map((l) => l.code).join();
  // Contrôle indépendant de optimal.js : tout est relu dans le plan.
  const safe = (input, time) => {
    const p = planDive({ ...input, bottomTime: time });
    const lost = input.gases.slice(1).every((_, k) => planDive({ ...input, bottomTime: time, gases: input.gases.filter((__, j) => j !== k + 1) }).gases.every((g) => g.endPressure >= 0));
    return p.minGas.ok && p.gases.every((g) => g.endPressure >= 50) && p.cns <= 80 && p.otu <= 300 && lost
      && !(p.runtime > (input.runtimeLimit || Infinity)) && !(p.decoTime > (input.decoLimit || Infinity));
  };
  const cases = [
    ['Air 40 m, 12 L', { depth: 40, gases: [c(parseGas('Air'), 12)] }, 'MIN_GAS'],
    ['Air 20 m, 15 L', { depth: 20, gases: [c(parseGas('Air'), 15)] }, 'RESERVE'],
    ['Cas réel, bi 12 à 200 bar', { ...real, gases: [c(EAN27, 24), c(EAN47, 7), c(O2, 7)] }, 'RESERVE'],
    ['Cas réel, bi 12 à 230 bar', real, 'CNS'],
    ['Cas réel, 10 min de paliers au plus', { ...real, decoLimit: 10 }, 'DECO'],
    ['Cas réel, sortie à 40 min', { ...real, runtimeLimit: 40 }, 'RUNTIME'],
    ['Perte de l\'oxygène, petit bloc EAN47', { ...real, gases: [c(EAN27, 40, 230), c(EAN47, 3), c(O2, 7)] }, 'LOST_GAS'],
  ];
  for (const [name, input, code] of cases) {
    const o = optimalBottomTime(input);
    let allBefore = o.max !== null;
    for (let x = 3; x <= o.max; x++) if (!safe(input, x)) allBefore = false;
    check(`${name} : sûr jusqu'à l'optimum, refusé une minute après`, allBefore && !safe(input, o.max + 1), `${o.max} min`);
    check(`${name} : limite annoncée`, codes(o).split(',').includes(code), codes(o));
  }
  check('Le temps fond saisi ne change pas le résultat', optimalBottomTime({ ...real, bottomTime: NaN }).max === optimalBottomTime({ ...real, bottomTime: 90 }).max);
  const ns = optimalBottomTime(real).noStop;
  check('Temps sans palier obligatoire', planDive({ ...real, gases: [real.gases[0]], bottomTime: ns }).stops.length === 0 && planDive({ ...real, gases: [real.gases[0]], bottomTime: ns + 1 }).stops.length > 0, `${ns} min`);
  check('ppO2 trop haute : aucun temps proposé', (() => { const o = optimalBottomTime({ depth: 40, gases: [c(parseGas('EAN40'), 24)] }); return o.status === 'blocked' && o.max === null; })());
  check('Bloc non renseigné : aucun temps proposé', ['', NaN, undefined, 0].every((v) => { const o = optimalBottomTime({ depth: 40, gases: [{ ...parseGas('Air'), volume: v, startPressure: 200 }] }); return o.status === 'no_cylinder' && o.max === null; }));
  check('Bloc bien trop petit : aucun temps proposé', (() => { const o = optimalBottomTime({ depth: 40, gases: [c(parseGas('Air'), 5)] }); return o.status === 'none' && o.max === null && o.limits.length > 0; })());
  check('Aucune limite atteinte : plafond signalé', (() => { const o = optimalBottomTime({ depth: 6, gases: [c(parseGas('Air'), 100)] }); return o.status === 'capped' && o.max === OPTIMAL_LIMITS.upTo; })());
  check('Entrée invalide : erreur, pas de résultat', [{ depth: NaN }, { depth: 0 }, { descentRate: NaN }, { descentRate: 0 }, { reservePressure: NaN }, { gfLow: NaN }].every((x) => { try { optimalBottomTime({ ...real, ...x }); return false; } catch (e) { return !!e.code; } }));
  check('Gaz hypoxique en surface : aucun temps proposé', (() => { const o = optimalBottomTime({ depth: 60, gases: [c(parseGas('10/70'), 24)] }); return o.status === 'blocked' && o.limits.some((l) => l.code === 'HYPOXIC'); })());
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const field = (id) => Number(html.match(new RegExp(`id="${id}"[^>]* value="([^"]+)"`))[1]);
  const first = { depth: field('depth'), gases: DEFAULT_GASES.map((g) => ({ ...parseGas(g.mix, g.switchDepth), volume: g.volume, startPressure: g.startPressure })) };
  check('Plongée ouverte par défaut (air 15 L, EAN50 11 L à 200 bar) : temps fond dans les limites', DEFAULT_GASES.map((g) => `${g.mix}@${g.switchDepth} ${g.volume}L ${g.startPressure}`).join() === 'Air@null 15L 200,EAN50@21 11L 200' && planDive({ ...first, bottomTime: field('bottomTime') }).warnings.every((w) => w.level !== 'danger') && field('bottomTime') <= optimalBottomTime(first).max, `${field('bottomTime')} min pour ${optimalBottomTime(first).max} min au plus`);
  const own = optimalBottomTime({ depth: 40, lastStop: 6, gases: [c(EAN27, 15), c(EAN47, 7), c(O2, 7)] });
  check('Cas réel avec un 15 L à 200 bar : 17 min, arrêté par le gaz minimum', own.max === 17 && codes(own) === 'MIN_GAS', `${own.max} min`);
  const second = withPreviousDive(real, { ...real, bottomTime: 25 }, 60).input;
  check('Plongée successive : temps plus court', optimalBottomTime(second).max < optimalBottomTime(real).max, `${optimalBottomTime(second).max} min`);
  // Phrases : chaque cas, dans les deux langues, sans clé ni paramètre manquant
  const all = [...cases.map((x) => x[1]), { depth: 40, gases: [c(parseGas('EAN40'), 24)] }, { depth: 40, gases: [parseGas('Air')] }, { depth: 40, gases: [c(parseGas('Air'), 5)] }, { depth: 6, gases: [c(parseGas('Air'), 100)] }];
  for (const l of ['fr', 'en']) {
    const txt = all.map((x) => optimalText(optimalBottomTime(x), 100, makeT(l)));
    check(`Phrases complètes (${l})`, txt.every((x) => x.length > 20 && !/o_|w_|NaN|undefined|null|\{| ,|  /.test(x)), txt[3]);
  }
  const st0 = { depth: 40, bottomTime: 20, gfLow: 85, gfHigh: 85, gases: [{ mix: 'Air', switchDepth: null, volume: 12, startPressure: 200 }] };
  const ids = (q) => understand(q, st0).facts.map((f) => f.id).join();
  check('« quel est le temps de fond optimal ? »', ids('quel est le temps de fond optimal ?') === 'max_bottom' && ids('temps fond optimal') === 'max_bottom' && ids('best bottom time') === 'max_bottom');
  const asked = understand('quel est le temps de fond optimal à 30 mètres ?', st0);
  check('« … optimal à 30 mètres ? » : profondeur prise en compte', !asked.rejected && asked.calls.length === 1 && asked.calls[0].args.depth === 30 && asked.facts.some((f) => f.id === 'max_bottom'), JSON.stringify(asked));
}

console.log(`\n${passed} réussis, ${failed} échoué(s)\n`);
process.exit(failed ? 1 : 0);
