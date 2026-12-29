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

const ARTICLE_UNITS = 'heures?|hours?|minutes?|mins?|mn|metres?|meters?|m|h|litres?|liters?|bars?|virgule|point|sur|over';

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
  // « une plongée » : article, pas le nombre 1 (sinon la phrase est refusée pour un nombre inexpliqué)
  const numberNext = new RegExp(`^ ?(?:\\d|(?:${ARTICLE_UNITS}|${Object.keys(UNITS).join('|')})\\b)`);
  s = s.replace(new RegExp(`\\b(?:${Object.keys(UNITS).join('|')})\\b`, 'g'),
    (w, at, all) => (/^(?:un|une|one)$/.test(w) && !numberNext.test(all.slice(at + w.length)) ? w : String(UNITS[w])));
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
  s = s.replace(/\ba l aire\b/g, 'a l air'); // homophone
  // Heures : « une heure », « 1h30 », « une heure et demie » → minutes
  s = s.replace(/\b(\d{1,2})\s?(?:h|heures?|hours?)(?:\s?(?:(et demie?|and a half)|(et quart)|(\d{1,2})(?!\s?(?:m|metres?|meters?)\b)(?:\s?(?:minutes?|mins?|mn))?))?\b/g,
    (_, h, half, quarter, m) => `${60 * +h + (half ? 30 : quarter ? 15 : +(m || 0))} minutes`);
  // Dictée : « itox47 », « nitro 32 », « nitrocs 27 » → nitrox. Le nombre, lui, n'est jamais corrigé.
  s = s.replace(/\b(?:[a-z]{0,3}tr?ox|nitro[a-z]{0,3})\s?(\d{2})\b/g, 'nitrox $1');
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
// Mots admis juste avant une profondeur ou un temps absolu. Tout autre mot collé au nombre
// (« raj 5 minutes », « xyz47 à 12 mètres ») est peut-être une commande ou un gaz mal entendu.
const BEFORE_NUMBER = new Set(('a au de du des d en et est sur vers pour pendant dans avec le la les l un une je on fais fait faire pars part partir '
  + 'm metre metres meters mn min minute minutes met mets mettre moi me prepare optimal ideal best passe passer plonge plongee plonger descend descends descendre reste rester max maxi fond profondeur temps duree soit environ '
  + 'epave tombant roche recif site wreck reef do jusqu maintenant alors finalement plutot prevois planifie calcule simule jarvis non oui ok '
  + 'maximum maximale duree '
  + 'at to for the of dive diving depth time bottom go set make plan is about with and then stay down').split(' '));

// Une phrase ne règle le plan que si TOUS ses mots sont compris. « Le parking est à 200 mètres », « ne descends pas à
// 40 mètres », « la dernière fois, 45 mètres » contiennent un nombre valable, mais un mot qui en change le sens.
// Refuser une phrase correcte fait répéter ; accepter une phrase mal comprise fausse la plongée.
const KNOWN_WORDS = new Set([...BEFORE_NUMBER, ...(`
  j se met dp veut veulent respire respirer respirons bascule basculer fonds ben voila
  restera resterons resterai fera ferons ferai ira irons irai descendra descendrons descendrai plongera plongerons plongerai
  ce cette ca c qu que s si y ici mon ma mes notre nos nous vous tu te toi il faut soit sera serait puis ensuite bon bien d accord donc
  bonjour salut merci stp svp plait hey euh hum allez allons vas y va aller veux voudrais voudrait aimerais souhaite peux pourrais peut faudrait
  prends prendre prend prenons utilise utiliser choisis choisir garde garder ajoute ajouter ajoutes rajoute rajouter rajoutes regle regler change changer
  prepare preparer prevoir prevu planifier calculer simuler donne faisons partons plongeons restons descendons descente
  gaz gas melange deco decompression air oxygene nitrox trimix bloc blocs bouteille stage palier paliers switch
  profonde profondeur prof maximum maximale total totale duree autour peu pres vers jusque sous eau mer
  combien quel quelle quels quelles puis optimal peut on rester sans no stop
  this that it we i you me my our let s lets do want would like need please ok hi hello take use using set add change dive for around about
  gas mix deco air oxygen bottom long how can an a max maximum minimum total of on in
`).trim().split(/\s+/)]);

const MAX_TIME = /\b(?:temps (?:de )?(?:fond )?(?:max(?:imum|i)?|optimal|ideal)|combien de temps (?:je peux|on peut|peut on|puis je)|rester combien|(?:max(?:imum)?|optimal|best) bottom time|how long can (?:i|we)|sans palier|no stop|no deco)\b/;

// Verbes d'ajustement, avec leurs terminaisons dictées (« enlèves », « rajouter »)
const REMOVE = String.raw`(?:(?:enleve|retire|supprime|vire|jette|oublie)(?:s|r|z)?)`;
const LESS = String.raw`(?:(?:enleve|retire|supprime|diminue|baisse|ecourte|coupe)(?:s|r|z)?|redui(?:s|t|re|sez)|raccourci(?:s|r|t|ssez)?)`;
const MORE = String.raw`(?:(?:r?ajoute|augmente|prolonge|r?allonge)(?:s|r|z)?)`;
const LESS_WORD = new RegExp(`^(?:${LESS}|moins|minus|remove|reduce)`);
const PLAN_NOUNS = String.raw`(?:(?:le|la|l|mon|ma|notre|temps|duree|fond|plongee|profondeur|de|au|du)\s)*`;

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
 * @returns {{ calls: Array<{name, args}>, normalized: string, rejected?: string }}
 *   rejected : morceau de phrase non compris. Dans ce cas calls est vide : une phrase comprise à moitié
 *   n'est jamais appliquée, sinon le plan affiché ne serait pas celui que le plongeur croit avoir dicté.
 */
export function parseCommand(text, state = null) {
  let s = normalize(text);
  const calls = [];
  const reject = (part) => ({ calls: [], normalized: normalize(text).trim(), rejected: part.replace(/\s+/g, ' ').trim() });
  const blank = (m) => { s = s.replace(m, ' '.repeat(m.length)); };
  const each = (re, fn) => { for (const m of [...s.matchAll(re)]) { fn(m); blank(m[0]); } };

  // 0. Réglages qui contiennent des mètres ou des minutes sans parler de la profondeur ni du temps fond
  each(/\b(?:derniers? paliers?|last stop)\s(?:(?:a|de|en|at|to|sur|est|is)\s)*(\d{1,3})\s?(?:metres?|meters?|m)?\b/g,
    (m) => calls.push({ name: 'set_last_stop', args: { depth: +m[1] } }));
  each(/\b(?:intervalle(?: de)?(?: la)? surface|intervalle|surface interval)\s(?:(?:a|de|of|to|est|is)\s)*(\d{1,4})\s?(?:minutes?|mins?|mn)\b/g,
    (m) => calls.push({ name: 'set_surface_interval', args: { minutes: +m[1] } }));

  // Reste : mots des formules à trous (« retour … à 45 minutes »), contrôlés avec le reste de la phrase
  const inside = [];

  // 1. Retrait d'un gaz
  each(new RegExp(String.raw`\b(?:${REMOVE}|sans|pas de|pas d|remove|drop|without|no)\s(?:le\s|la\s|l\s|de\s|d\s|the\s)*${GAS}`, 'g'),
    (m) => calls.push({ name: 'remove_gas', args: { mix: gasFrom(m) } }));

  // 2. Ajustements relatifs de temps et de profondeur
  const sign = (w) => (LESS_WORD.test(w) ? -1 : 1);
  each(new RegExp(String.raw`\b(${MORE}|plus|add|${LESS}|moins|minus|remove|reduce)\s(?:${PLAN_NOUNS}de\s)?(\d{1,3})\s?${MIN}\b`, 'g'),
    (m) => calls.push({ name: 'set_dive', args: { add_time: sign(m[1]) * +m[2] } }));
  each(new RegExp(String.raw`\b(\d{1,3})\s?${MIN}\s(de plus|more|de moins|less)\b`, 'g'),
    (m) => calls.push({ name: 'set_dive', args: { add_time: (/moins|less/.test(m[2]) ? -1 : 1) * +m[1] } }));
  each(new RegExp(String.raw`\b(${MORE}|add|${LESS}|remove|reduce)\s(?:${PLAN_NOUNS}de\s)?(\d{1,3})\s?${MET}\b`, 'g'),
    (m) => calls.push({ name: 'set_dive', args: { add_depth: sign(m[1]) * +m[2] } }));
  each(new RegExp(String.raw`\b(\d{1,3})\s?${MET}\s(de plus|plus profond|deeper|more|de moins|moins profond|shallower|less)\b`, 'g'),
    (m) => calls.push({ name: 'set_dive', args: { add_depth: (/moins|shallower|less/.test(m[2]) ? -1 : 1) * +m[1] } }));
  each(/\b(plus profond|deeper|moins profond|shallower) de (\d{1,3})\s?(?:metres?|meters?|m)?\b/g,
    (m) => calls.push({ name: 'set_dive', args: { add_depth: (/moins|shallower/.test(m[1]) ? -1 : 1) * +m[2] } }));

  // « réduis le temps de fond à 15 minutes » : le verbe annonce une valeur, pas un écart
  each(new RegExp(String.raw`\b(?:${MORE}|${LESS})\s${PLAN_NOUNS}(?=(?:a|jusqu a)\s\d)`, 'g'), () => {});

  // 2b. Limite de runtime du DP : « runtime max 45 », « retour bateau à 45 minutes », « le DP veut qu'on sorte à 45 minutes »
  each(/\b(?:runtime (?:max(?:imum|i)?|maximal|limite)|runtime|retour (?:au |sur le |bateau)?(?:bateau )?|sortie (?:de l eau )?|sortir (?:de l eau )?|(?:on |je |qu on )(?:sorte?|soit sorti) (?:de l eau )?|remonter|back on the boat|back at the boat|max runtime)([a-z ]{0,20}?)\s(?:a|en|au bout de|at|in|de)?\s?(\d{1,3})\b(?!\s?(?:metres?|meters?|m)\b)\s?(?:minutes?|min|mn)?\b/g,
    (m) => { inside.push(m[1]); calls.push({ name: 'set_runtime_limit', args: { minutes: +m[2] } }); });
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
  // « nitrox 28 au fond, nitrox 70 à 12 mètres » : « au fond » se rapporte au gaz qui précède
  each(new RegExp(String.raw`\b${GAS}\s(?:(?:au|pour le|en gaz) fond|(?:for|at) the bottom)\b`, 'g'), (m) => {
    if (bottomSet) ambiguous = ambiguous || m[0];
    calls.push({ name: 'set_bottom_gas', args: { mix: gasFrom(m) } });
    bottomSet = true;
  });
  each(new RegExp(String.raw`\b(au fond\s|fond\s|bottom\s|deco\s)?${GAS}(?:\s(?:a partir de|des|a|au|at|@|switch a|switch at|from)\s?(\d{1,3})\s?(?:${MET})?)?\b`, 'g'),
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

  // Une taille ou un trajet, pas la plongée : « l'épave fait 60 mètres », « 90 mètres de long », « le site est à 30 minutes »
  const PLACE = '(?:epave|site|tombant|recif|roche|grotte|wreck|reef)';
  const elsewhere = s.match(new RegExp(String.raw`\b${PLACE} (?:fait|is) \d{1,3}\s?${MET}\b|\b${PLACE} (?:est|is) (?:a|at)?\s?\d{1,3}\s?${MIN}\b|\b\d{1,3}\s?${MET} (?:de )?(?:long|haut|large)\w*|\bsans (?!paliers?\b)[a-z ]*\d{1,3}\s?(?:${MET}|${MIN})\b`));
  if (elsewhere) return reject(elsewhere[0]);
  // « on part dans 20 minutes » est un délai ; « descends de 5 mètres » ne dit pas si c'est un écart ; « on a fait 35 mètres » est passé
  const unclear = s.match(new RegExp(String.raw`\b(?:dans|in) \d{1,3}\s?${MIN}\b|\b(?:descend\w*|go down|go deeper)(?: encore)? (?:de|by) \d{1,3}\s?${MET}\b|\b(?:on|il|elle) a (?:fait|plonge)\b|\bil (?:fait|reste|y a)\b|\bque \d{1,3}\b`));
  if (unclear) return reject(unclear[0]);

  // 6. Profondeur et temps absolus
  let unknownBefore = null;
  const checkBefore = (m) => {
    const before = s.slice(0, m.index).match(/([^\s-]+)\s?$/);
    if (before && !KNOWN_WORDS.has(before[1])) unknownBefore ||= `${before[1]} ${m[0].trim()}`;
  };
  each(new RegExp(String.raw`\b(?:profondeur|depth|a|at)?\s?(\d{1,3})\s?${MET}\b`, 'g'),
    (m) => { checkBefore(m); calls.push({ name: 'set_dive', args: { depth: +m[1] } }); });
  each(new RegExp(String.raw`\b(?:temps fond|temps|bottom time|time|pendant|for)?\s?(\d{1,3})\s?${MIN}\b`, 'g'),
    (m) => { checkBefore(m); calls.push({ name: 'set_dive', args: { bottom_time: +m[1] } }); });
  if (unknownBefore) return reject(unknownBefore);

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

  // 6e. Un mot inconnu, une négation ou une correction en cours de phrase (« nitrox 28, pardon, nitrox 30 »)
  if (calls.length) {
    const words = `${s} ${inside.join(' ')}`.split(/[^a-z]+/).filter(Boolean);
    const unknown = words.find((w) => !KNOWN_WORDS.has(w));
    if (unknown) return reject(unknown);
    // « on peut descendre à 40 mètres ? », « faut-il de l'oxygène » demandent un avis ; « tu peux mettre 40 mètres ? » est un ordre poli
    const plain = normalize(text);
    const asks = /\b(?:on peut|je peux|puis[ -]je|est[ -]ce qu\w*|can (?:i|we)|should (?:i|we))\b|-(?:il|elle|on|je|ils)\b/.test(plain) || /\?\s*$/.test(text);
    if (asks && !/\b(?:tu|vous|you)\b/.test(plain) && !MAX_TIME.test(plain)) return reject(plain);
    const restart = normalize(text).trim().match(/\S+ non \S+/);
    if (restart) return reject(restart[0]);
    // Deux gaz fond possibles dans la même phrase : on ne devine pas lequel est le bon
    const weak = calls.filter((c) => c.name === 'add_deco_gas' && c.args.switch_depth === undefined && !c.explicitDeco && o2Of(c.args.mix) < 40);
    if (weak.length && calls.some((c) => c.name === 'set_bottom_gas')) return reject(normalize(text));
  }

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
