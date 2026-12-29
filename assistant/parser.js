// JARVIS DIVE — Analyseur de commandes (FR / EN), sans LLM, 100 % hors ligne.
// Transforme une phrase dictée en appels d'outils (voir commands.js). Déterministe et testé :
// sert de secours au LLM et de référence pour vérifier ce que le LLM propose.

const UNITS = {
  zero: 0, un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7, huit: 8, neuf: 9, dix: 10,
  onze: 11, douze: 12, treize: 13, quatorze: 14, quinze: 15, seize: 16,
  one: 1, two: 2, three: 3, four: 4, five: 5, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS = { vingt: 20, trente: 30, quarante: 40, cinquante: 50, soixante: 60, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60 };

function wordsToNumbers(s) {
  // "quarante-cinq", "quarante cinq", "vingt et un", "dix-huit", "forty five"
  s = s.replace(/\b(dix)[\s-](sept|huit|neuf)\b/g, (_, a, b) => String(10 + UNITS[b]));
  // « quatre-vingt-cinq » = 85, y compris dans « trente quatre-vingt-cinq » (30 puis 85). Sans trait d'union après
  // une dizaine (« trente quatre vingt cinq »), on ne peut pas trancher : la lecture habituelle (34, 25) est gardée.
  s = s.replace(/\b(soixante)[\s-](1[789])\b/g, (_, t, u) => String(60 + +u));
  s = s.replace(new RegExp(`(?<!-)\\bquatre(?:-vingts?|(?<!\\b(?:${Object.keys(TENS).join('|')}) quatre) vingts?)(?:[\\s-](1[789]|${Object.keys(UNITS).join('|')}))?\\b`, 'g'),
    (_, u) => String(80 + (u === undefined ? 0 : UNITS[u] ?? +u)));
  s = s.replace(new RegExp(`\\b(${Object.keys(TENS).join('|')})(?:[\\s-]et[\\s-]|[\\s-])(${Object.keys(UNITS).join('|')})\\b`, 'g'),
    (_, t, u) => String(TENS[t] + UNITS[u]));
  s = s.replace(new RegExp(`\\b(${Object.keys(TENS).join('|')})\\b`, 'g'), (_, t) => String(TENS[t]));
  s = s.replace(new RegExp(`\\b(${Object.keys(UNITS).join('|')})\\b`, 'g'), (w) => String(UNITS[w]));
  return s;
}

const APPROX = { dizaine: 10, quinzaine: 15, vingtaine: 20, trentaine: 30, quarantaine: 40, cinquantaine: 50, soixantaine: 60 };

export function normalize(text) {
  let s = String(text).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  s = s.replace(/[’']/g, ' ').replace(/[.,;:!?]/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/\be\s?a\s?n\b/g, 'ean').replace(/\bian\b/g, 'ean').replace(/\bo\s?2\b/g, 'o2');
  s = s.replace(/\b(?:une )?(dizaine|quinzaine|vingtaine|trentaine|quarantaine|cinquantaine|soixantaine)(?: de)?\b/g, (_, w) => String(APPROX[w]));
  s = s.replace(/\b(?:une )?demi[\s-]?heure\b|\bhalf an hour\b/g, '30 minutes');
  s = s.replace(/\b(?:un )?quart d heure\b/g, '15 minutes').replace(/\b(\d+|trois) 15 minutes\b/g, '45 minutes');
  s = s.replace(/\ban hour\b/g, '1 hour');
  s = wordsToNumbers(s);
  // Heures : « une heure », « 1h30 », « une heure et demie » → minutes
  s = s.replace(/\b(\d{1,2})\s?(?:h|heures?|hours?)(?:\s?(?:(et demie?|and a half)|(et quart)|(\d{1,2})(?!\s?(?:m|metres?|meters?)\b)(?:\s?(?:minutes?|mins?|mn))?))?\b/g,
    (_, h, half, quarter, m) => `${60 * +h + (half ? 30 : quarter ? 15 : +(m || 0))} minutes`);
  // Jargon : « au 32 », « du 50 » = nitrox (nombre 21 à 99 non suivi d'une unité)
  s = s.replace(/\b(au|du) (2[1-9]|[3-9]\d)\b(?!\s?(?:metres?|meters?|m\b|min|minutes?|mn\b|bars?|b\b|l\b|litres?|liters?|%))/g, '$1 ean$2');
  return ` ${s} `;
}

const GAS = String.raw`(?:(air)|(oxygene|oxygen|oxy|o2)|(?:nitrox|eanx|ean|nx)\s?(\d{2})|(?:trimix|tx|tmx)\s?(\d{1,2})\s?(?:\/|sur|over|\s)\s?(\d{1,2}))`;
const MIN = String.raw`(?:minutes?|mins?|mn)`;
const MET = String.raw`(?:metres?|meters?|m)`;

// Sujets autres que la profondeur maximale ou le temps fond, suivis (ou précédés) d'un nombre
const TOPIC = String.raw`(?:paliers?|stops?|surface|intervalle?|vitesse|speed|rate|remonte\w*|ascen[dt]\w*|ce matin|hier|tout a l heure|premiere plongee|plongee precedente|j ai (?:fait|plonge)|this morning|yesterday|previous dive|first dive|i did)`;
const OTHER_TOPIC = new RegExp(String.raw`\b${TOPIC}\b[^0-9]{0,30}\d+(?:\s?(?:${MET}|${MIN}))?\b|\b\d+\s?(?:${MET}|${MIN})\s(?:(?:de|du|d|des|au|aux|en|a|la|le|l|of|at|for|the)\s)*${TOPIC}\b`);
const MAX_TIME = /\b(?:temps (?:fond )?(?:max(?:imum|i)?|optimal)|combien de temps (?:je peux|on peut|peut on|puis je)|rester combien|max(?:imum)? bottom time|how long can (?:i|we)|sans palier|no stop|no deco)\b/;

// Mots admis juste avant une profondeur ou un temps. Tout autre mot est peut-être un ordre mal transcrit
// (« raj 5 minutes » pour « rajoute », « itox » pour « nitrox ») : la phrase est alors refusée.
const LINK_WORDS = new Set(`a au aux de du d des la le l les un une en et pour pendant sur vers dans avec est sera environ peu pres jusqu jusque
  at to for of in on the and is about around an`.split(/\s+/));
const KNOWN_WORDS = new Set(`m metre metres meter meters min mins mn minute minutes
  profondeur prof max maxi maximum temps duree fond plongee plonge plonges plonger plongeons descend descends descendre descendons descente
  reste restes rester restons va vais vas aller allons part pars partir partons fais fait faire fera faisons mets met mettre mettons
  passe passer passons regle regler change changer plan planifie planifier prevois prevoir prevu calcule calculer simule veux voudrais
  souhaite aimerais moi on je tu nous vous ca ce c epave tombant site recif grotte jarvis bonjour salut ok oui non alors donc puis ensuite mais
  plutot finalement total sous eau
  depth bottom time dive diving stay staying go going down descend set change plan make want i we it let s wreck reef deep please hello yes no
  then but actually instead rather do me
  optimal ideal best`.split(/\s+/));

/** Morceau « mot inconnu + nombre » à refuser, ou null. Un double espace marque un morceau déjà compris. */
function unknownBeforeNumber(s) {
  const glued = s.match(/\b[a-z]+\d{2,3}\b(?: (?:a|at) \d{1,3}(?: (?:metres?|meters?|m)\b)?)?/);
  if (glued) return glued[0];
  for (const m of s.matchAll(new RegExp(String.raw`\b\d{1,3}\s?(?:${MET}|${MIN})\b`, 'g'))) {
    const before = s.slice(0, m.index).split(/ {2,}/).pop().trim().split(/[ -]/).filter(Boolean);
    let k = before.length - 1;
    while (k >= 0 && LINK_WORDS.has(before[k])) k--;
    if (k >= 0 && !/^\d/.test(before[k]) && !KNOWN_WORDS.has(before[k])) return [...before.slice(k), m[0]].join(' ');
  }
  return null;
}

function editDistance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** « itox47 » ressemble à « nitrox 47 » : renvoie la phrase corrigée, à faire confirmer. Jamais appliquée d'office. */
function guessNitrox(s) {
  const gases = [];
  const text = s.replace(/\b([a-z]{3,9})\s?(\d{2})\b(?!\s?(?:metres?|meters?|m|minutes?|mins?|mn|bars?|b|litres?|liters?|l)\b)/g, (all, word, o2) => {
    if (word === 'nitrox' || +o2 < 21 || LINK_WORDS.has(word) || KNOWN_WORDS.has(word) || editDistance(word, 'nitrox') > 2) return all;
    gases.push({ heard: all, gas: `Nitrox ${o2}` });
    return `nitrox ${o2}`;
  });
  return gases.length ? { text: text.trim(), heard: gases.map((g) => g.heard).join(', '), gas: gases.map((g) => g.gas).join(', ') } : null;
}

const o2Of = (mix) => (mix === 'O2' ? 100 : mix === 'Air' ? 21 : parseInt(mix.replace(/^(EAN|TX)/, ''), 10));

function gasFrom(m, offset = 1) {
  if (m[offset]) return 'Air';
  if (m[offset + 1]) return 'O2';
  if (m[offset + 2]) return `EAN${m[offset + 2]}`;
  if (m[offset + 3]) return `TX${m[offset + 3]}/${m[offset + 4]}`;
  return null;
}

/**
 * @param {string} text phrase dictée
 * @param {object} state état courant (pour savoir quel gaz est au fond)
 * @returns {{ calls: Array<{name, args}>, normalized: string, rejected?: string, suggest?: {text, heard, gas} }}
 *   suggest : phrase corrigée à faire confirmer (« itox47 » → « nitrox 47 »), avec rejected.
 *   rejected : morceau de phrase non compris. Dans ce cas calls est vide : une phrase comprise à moitié
 *   n'est jamais appliquée, sinon le plan affiché ne serait pas celui que le plongeur croit avoir dicté.
 */
export function parseCommand(text, state = null) {
  let s = normalize(text);
  const calls = [];
  const reject = (part) => ({ calls: [], normalized: normalize(text).trim(), rejected: part.replace(/\s+/g, ' ').trim() });
  const blank = (m) => { s = s.replace(m, ' '.repeat(m.length)); };
  const each = (re, fn) => { for (const m of [...s.matchAll(re)]) { fn(m); blank(m[0]); } };

  // Gaz mal transcrit : on propose la correction seulement si elle rend toute la phrase claire
  const guess = guessNitrox(s);
  if (guess) {
    const fixed = parseCommand(guess.text, state);
    return { ...reject(guess.heard), ...(fixed.calls.length ? { suggest: guess } : {}) };
  }

  // 0. Réglages qui contiennent des mètres ou des minutes sans parler de la profondeur ni du temps fond
  each(/\b(?:derniers? paliers?|last stop)\s(?:(?:a|de|en|at|to|sur|est|is)\s)*(\d{1,3})\s?(?:metres?|meters?|m)?\b/g,
    (m) => calls.push({ name: 'set_last_stop', args: { depth: +m[1] } }));
  each(/\b(?:intervalle(?: de)?(?: la)? surface|intervalle|surface interval)\s(?:(?:a|de|of|to|est|is)\s)*(\d{1,4})\s?(?:minutes?|mins?|mn)\b/g,
    (m) => calls.push({ name: 'set_surface_interval', args: { minutes: +m[1] } }));

  // 1. Retrait d'un gaz
  each(new RegExp(String.raw`\b(?:enleve|retire|supprime|vire|jette|oublie|sans|pas de|pas d|remove|drop|without|no)\s(?:le\s|la\s|l\s|de\s|d\s|the\s)?${GAS}`, 'g'),
    (m) => calls.push({ name: 'remove_gas', args: { mix: gasFrom(m) } }));

  // 2. Ajustements relatifs de temps et de profondeur
  const sign = (w) => (/^(enleve|retire|moins|minus|remove|take|reduis|reduce)/.test(w) ? -1 : 1);
  each(new RegExp(String.raw`\b(ajoute|rajoute|plus|add|enleve|retire|moins|minus|remove|reduis|reduce)\s(?:de\s)?(\d{1,3})\s?${MIN}\b`, 'g'),
    (m) => calls.push({ name: 'set_dive', args: { add_time: sign(m[1]) * +m[2] } }));
  each(new RegExp(String.raw`\b(\d{1,3})\s?${MIN}\s(de plus|more|de moins|less)\b`, 'g'),
    (m) => calls.push({ name: 'set_dive', args: { add_time: (/moins|less/.test(m[2]) ? -1 : 1) * +m[1] } }));
  each(new RegExp(String.raw`\b(ajoute|rajoute|add|enleve|retire|remove)\s(\d{1,3})\s?${MET}\b`, 'g'),
    (m) => calls.push({ name: 'set_dive', args: { add_depth: sign(m[1]) * +m[2] } }));
  each(new RegExp(String.raw`\b(\d{1,3})\s?${MET}\s(de plus|plus profond|deeper|more|de moins|moins profond|shallower|less)\b`, 'g'),
    (m) => calls.push({ name: 'set_dive', args: { add_depth: (/moins|shallower|less/.test(m[2]) ? -1 : 1) * +m[1] } }));
  each(/\b(plus profond|deeper|moins profond|shallower) de (\d{1,3})\s?(?:metres?|meters?|m)?\b/g,
    (m) => calls.push({ name: 'set_dive', args: { add_depth: (/moins|shallower/.test(m[1]) ? -1 : 1) * +m[2] } }));

  // 2b. Limite de runtime du DP : « runtime max 45 », « retour bateau à 45 minutes », « le DP veut qu'on sorte à 45 minutes »
  each(/\b(?:runtime (?:max(?:imum|i)?|maximal|limite)|runtime|retour (?:au |sur le |bateau)?(?:bateau )?|sortie (?:de l eau )?|sortir (?:de l eau )?|(?:on |je |qu on )(?:sorte?|soit sorti) (?:de l eau )?|remonter|back on the boat|back at the boat|max runtime)(?:[a-z ]{0,20}?)\s(?:a|en|au bout de|at|in|de)?\s?(\d{1,3})\b(?!\s?(?:metres?|meters?|m)\b)\s?(?:minutes?|min|mn)?\b/g,
    (m) => calls.push({ name: 'set_runtime_limit', args: { minutes: +m[1] } }));
  each(/\b(?:pas de|sans|enleve la|retire la|no|remove the) (?:limite de runtime|limite|runtime limit|limit)\b/g,
    () => calls.push({ name: 'set_runtime_limit', args: { minutes: 0 } }));

  // 2c. ppO2 : « ppO2 fond 1,3 », « ppO2 déco 1,6 », « ppO2 max 1,4 » (sans précision = fond)
  //     (la virgule décimale devient une espace à la normalisation : « 1 3 » = 1,3)
  each(/\b(?:ppo2|p p o 2|pression partielle(?: d oxygene)?)(?:\s(?:max(?:imum|i)?|maximale))?(?:\s(?:au |du |de |en |pour le |pour la |sur le )?(fond|bottom|deco|decompression|paliers?))?(?:\s(?:max(?:imum|i)?|a|de|at|of))?\s(\d)(?:\s(\d{1,2}))?\b/g,
    (m) => {
      const v = m[3] ? +`${m[2]}.${m[3]}` : +m[2];
      const deco = m[1] && /deco|palier/.test(m[1]);
      calls.push({ name: 'set_ppo2', args: deco ? { deco: v } : { bottom: v } });
    });

  // 3. Gradient factors : "gf 30 85", "gf 30/85", "gf 30 sur 85", "gf 85"
  each(/\b(?:gf|gradient factors?|g f)\s(\d{1,3})(?:\s?(?:\/|sur|over|\s)\s?(\d{1,3}))?\b/g,
    (m) => calls.push({ name: 'set_gf', args: { low: +m[1], high: +(m[2] ?? m[1]) } }));

  let ambiguous = null;
  // 4. Blocs : "bloc fond bi 12", "bi 12", "bloc 15 litres 230 bars", "bloc ean50 7 litres"
  each(new RegExp(String.raw`\b(?:bloc|bouteille|cylinder|tank|stage)(?:\s(?:de\s|du\s|d\s)?(?:fond|bottom))?(?:\s(?:de\s|d\s|du\s)?${GAS})?(?:\s(?:en|de|of))?(?:\s(bi|twin|double|2\s?x)\s?(\d{1,2})|\s(\d{1,2})\s?(?:l|litres?|liters?)?)?(?:\s(?:a|at|gonfle a)?\s?(\d{2,3})\s?(?:b|bars?))?\b`, 'g'),
    (m) => {
      const gas = gasFrom(m) || 'bottom';
      const volume = m[7] ? 2 * +m[7] : m[8] ? +m[8] : undefined;
      const pressure = m[9] ? +m[9] : undefined;
      // « un stage de 50 » : gaz ou litres ? Un stage n'est jamais le bloc fond, et « 50 » sans unité est ambigu.
      if (gas === 'bottom' && (/\bstage\b/.test(m[0]) || (m[8] && +m[8] > 20 && !/\d\s?(?:l|litres?|liters?)\b/.test(m[0])))) {
        ambiguous = ambiguous || m[0];
        return;
      }
      if (volume !== undefined || pressure !== undefined) calls.push({ name: 'set_cylinder', args: { gas, volume, pressure } });
    });
  each(/\b(?:bi|twin|2\s?x)\s?(\d{1,2})\b(?:\s(?:a|at|gonfle a)?\s?(\d{2,3})\s?(?:b|bars?)\b)?/g, (m) => calls.push({ name: 'set_cylinder', args: { gas: 'bottom', volume: 2 * +m[1], pressure: m[2] ? +m[2] : undefined } }));

  // 4b. Bloc dicté juste après un gaz : « EAN50 à 21 en 7 litres », « à l'air en 15 litres », « nitrox 32 en bi 12 à 230 bars »
  for (const m of [...s.matchAll(new RegExp(String.raw`${GAS}((?:\s(?:a|at|@)\s?\d{1,3}\s?(?:${MET})?)?)(\s(?:en|de|avec|in|with)\s(?:un\s|une\s|a\s)?(?:(?:bi|twin|2\s?x)\s?(\d{1,2})|(\d{1,2})\s?(?:l|litres?|liters?))(?:\s(?:a|at)\s?(\d{2,3})\s?(?:b|bars?))?)\b`, 'g'))]) {
    const mix = gasFrom(m);
    const volume = m[8] ? 2 * +m[8] : +m[9];
    const pressure = m[10] ? +m[10] : undefined;
    calls.push({ name: 'set_cylinder', args: { gas: mix, volume, pressure }, pending: true });
    s = s.replace(m[7], ' '.repeat(m[7].length)); // on efface le bloc, le gaz et son switch restent pour l'étape 5
  }

  // 5. Gaz, avec profondeur de switch optionnelle : "ean47 a 12", "oxygene a 6 m", "o2 @ 6"
  const bottomName = state && state.gases && state.gases[0] ? String(state.gases[0].mix).toUpperCase() : null;
  let bottomSet = false;
  each(new RegExp(String.raw`\b(au fond\s|fond\s|bottom\s|deco\s)?${GAS}(?:\s(?:a|au|at|@|switch a|switch at|des|from)\s?(\d{1,3})\s?(?:${MET})?)?\b`, 'g'),
    (m) => {
      const role = (m[1] || '').trim();
      const mix = gasFrom(m, 2);
      const sw = m[7] !== undefined ? +m[7] : undefined;
      const isO2 = o2Of(mix) >= 40; // un mélange à 40 % d'O2 ou plus est un gaz de déco
      const toBottom = role === 'au fond' || role === 'fond' || role === 'bottom'
        || (!role && sw === undefined && !isO2 && !bottomSet && mix.toUpperCase() !== bottomName && !calls.some((c) => c.name === 'add_deco_gas'));
      if (toBottom) {
        calls.push({ name: 'set_bottom_gas', args: { mix } });
        bottomSet = true;
      } else if (!(sw === undefined && mix.toUpperCase() === bottomName)) {
        calls.push({ name: 'add_deco_gas', args: sw !== undefined ? { mix, switch_depth: sw } : { mix }, explicitDeco: role === 'deco' });
      } else {
        bottomSet = true; // gaz fond déjà en place, rien à changer
      }
    });

  // 5b. Garde-fous : des mètres ou des minutes dits à propos d'autre chose que la profondeur ou le temps fond
  if (ambiguous) return reject(ambiguous);
  const about = s.match(OTHER_TOPIC);
  if (about) return reject(about[0]);
  // Une question ne règle pas le plan : « combien de temps à 6 mètres ? » (sauf temps fond max, où la profondeur est une donnée)
  const ask = s.match(/\b(?:combien|quel(?:le)?s?|pourquoi|comment|how|what|which|why)\b.*/);
  if (ask && !MAX_TIME.test(s) && new RegExp(String.raw`\d\s?(?:${MET}|${MIN})\b`).test(ask[0])) return reject(ask[0]);

  const unknown = unknownBeforeNumber(s);
  if (unknown) return reject(unknown);

  // 6. Profondeur et temps absolus
  each(new RegExp(String.raw`\b(?:profondeur|depth|a|at)?\s?(\d{1,3})\s?${MET}\b`, 'g'),
    (m) => calls.push({ name: 'set_dive', args: { depth: +m[1] } }));
  each(new RegExp(String.raw`\b(?:temps fond|temps|bottom time|time|pendant|for)?\s?(\d{1,3})\s?${MIN}\b`, 'g'),
    (m) => calls.push({ name: 'set_dive', args: { bottom_time: +m[1] } }));

  // 6b. "EAN32 à 30 m" dit pour le gaz fond : un switch à la profondeur de la plongée (ou plus bas) n'a pas de sens
  if (!bottomSet) {
    const depthCall = calls.find((c) => c.name === 'set_dive' && c.args.depth !== undefined);
    const target = depthCall ? depthCall.args.depth : state && state.depth;
    // Un nitrox < 40 % d'O2 "à N m" qui n'est pas déjà un gaz de déco est un gaz fond (dire "déco EAN36 à 33" sinon).
    const knownDeco = (mix) => !!(state && state.gases && state.gases.slice(1).some((g) => String(g.mix).toUpperCase() === mix.toUpperCase()));
    const idx = calls.findIndex((c) => c.name === 'add_deco_gas' && c.args.switch_depth !== undefined && c.args.mix !== 'O2' && !c.explicitDeco
      && (target === undefined || target === null || c.args.switch_depth >= target || (o2Of(c.args.mix) < 40 && !knownDeco(c.args.mix))));
    if (idx >= 0) {
      const { mix, switch_depth: d } = calls[idx].args;
      calls.splice(idx, 1, { name: 'set_bottom_gas', args: { mix } });
      if (!depthCall) calls.push({ name: 'set_dive', args: { depth: d } });
    }
  }

  // 6c. Deux profondeurs ou deux temps différents : plongée à plusieurs niveaux, que le planificateur ne sait pas faire
  for (const key of ['depth', 'bottom_time']) {
    if (new Set(calls.filter((c) => c.name === 'set_dive' && c.args[key] !== undefined).map((c) => c.args[key])).size > 1) return reject(normalize(text));
  }
  // 6d. Un nombre resté inexpliqué : on n'applique rien plutôt qu'une partie de la phrase
  const left = s.match(/(?:\b[a-z]+ )?\b(?:\d+|cent|cents|hundred)\b(?:\s?(?:pour|a|au|at|et|m|metres?|min|minutes?|l|litres?|b|bars?|%|\/|\d+)\b)*/);
  if (left && calls.length) return reject(left[0]);

  // 7. Demande de lecture du plan
  if (/\b(lis|lire|lecture|donne|resume|read|plan|paliers|stops)\b/.test(s) && calls.length === 0) {
    calls.push({ name: 'get_plan', args: {} });
  }

  // Un bloc se règle après la création de son gaz ; un bloc « bottom » vise le gaz fond final.
  const ORDER = { set_bottom_gas: 0, remove_gas: 1, add_deco_gas: 1, set_dive: 2, set_gf: 2, set_runtime_limit: 2, set_ppo2: -1, set_last_stop: 2, set_surface_interval: 2, set_cylinder: 3, get_plan: 4 };
  const bottomMix = calls.find((c) => c.name === 'set_bottom_gas')?.args.mix;
  for (const c of calls) if (c.name === 'set_cylinder' && c.pending && bottomMix && c.args.gas === bottomMix) c.args.gas = 'bottom';
  // « 25 minutes, rajoute 5 minutes » : la valeur d'abord, l'ajout ensuite, sinon l'ajout serait écrasé.
  const rank = (c) => ORDER[c.name] + (c.args.add_time !== undefined || c.args.add_depth !== undefined ? 0.5 : 0);
  const sorted = calls.map((c, i) => ({ c, i })).sort((x, y) => (rank(x.c) - rank(y.c)) || (x.i - y.i)).map((x) => x.c);
  return { calls: sorted.map(({ name, args }) => ({ name, args: Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined)) })), normalized: normalize(text).trim() };
}
