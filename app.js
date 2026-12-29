// JARVIS DIVE — Interface (le calcul est entièrement délégué au moteur)
import { planDive } from './engine/planner.js';
import { parseGas, defaultSwitchDepth, mod } from './engine/gases.js';
import { createEnvironment } from './engine/zhl16c.js';
import { contingencyPlans, withPreviousDive } from './engine/scenarios.js';
import { optimalBottomTime, OPTIMAL_LIMITS } from './engine/optimal.js';
import { detectLang, saveLang, makeT } from './i18n.js';
import { applyToolCalls, DEFAULT_CYLINDERS, DEFAULT_GASES } from './assistant/commands.js';
import { planSummary } from './assistant/summary.js';
import { interpret } from './assistant/conversation.js';
import { renderFacts } from './assistant/facts.js';
import { optimalText } from './assistant/optimal-text.js';
import { listenBrowser } from './assistant/safari-voice.js';
import * as llm from './assistant/llm-engine.js';
import * as voice from './assistant/voice.js';

const $ = (id) => document.getElementById(id);
const STORE_KEY = 'jarvis-dive:v3';
const NUM_FIELDS = ['depth', 'bottomTime', 'gfLow', 'gfHigh', 'descentRate', 'ascentRate', 'lastStop',
  'switchStopMin', 'ppO2Bottom', 'ppO2Deco', 'waterDensity', 'sacBottom', 'sacDeco',
  'reservePressure', 'minGasDivers', 'minGasStressFactor', 'minGasProblemMin', 'surfaceInterval', 'runtimeLimit', 'decoLimit'];
const CYL_BOTTOM = { vol: DEFAULT_CYLINDERS.bottom.volume, bar: DEFAULT_CYLINDERS.bottom.startPressure };
const CYL_DECO = { vol: DEFAULT_CYLINDERS.deco.volume, bar: DEFAULT_CYLINDERS.deco.startPressure };

let lang = detectLang();
let t = makeT(lang);
let previousDive = null; // configuration de la plongée n°1 (plongée successive)

const gasList = $('gases');
const tpl = $('gasRow');
const gfBtn = $('gfBtn');
const gfPanel = $('gfPanel');

const fmt = (x, d = 0) => Number(x).toFixed(d);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const rows = () => [...gasList.children];

const ppO2Deco = () => parseFloat($('ppO2Deco').value) || 1.6;
const ppO2Bottom = () => parseFloat($('ppO2Bottom').value) || 1.4;

// Quand la ppO2 déco change, les profondeurs de switch encore « automatiques » suivent la nouvelle MOD.
function refreshAutoSwitchDepths() {
  rows().forEach((row, i) => {
    if (i === 0) return;
    const d = row.querySelector('.gas-depth');
    if (d.dataset.auto !== '1') return;
    try { d.value = defaultSwitchDepth(parseGas(row.querySelector('.gas-mix').value), env(), ppO2Deco()); } catch { /* */ }
  });
}

function env() {
  return createEnvironment({ waterDensity: parseFloat($('waterDensity').value) || 1.03 });
}

// ---------- Gaz ----------
function addGasRow({ mix, depth, auto = true, vol, bar }) {
  const row = tpl.content.firstElementChild.cloneNode(true);
  const mixInput = row.querySelector('.gas-mix');
  const depthInput = row.querySelector('.gas-depth');
  const first = gasList.children.length === 0;
  const defCyl = first ? CYL_BOTTOM : CYL_DECO;
  row.cyl = { vol: vol ?? defCyl.vol, bar: bar ?? defCyl.bar };
  mixInput.value = mix;
  depthInput.value = depth;
  depthInput.dataset.auto = auto ? '1' : '0';
  mixInput.addEventListener('input', () => {
    if (depthInput.dataset.auto === '1') {
      try { depthInput.value = defaultSwitchDepth(parseGas(mixInput.value), env(), ppO2Deco()); } catch { /* saisie en cours */ }
    }
    refreshCylinderLabels();
    update();
  });
  depthInput.addEventListener('input', () => { depthInput.dataset.auto = '0'; update(); });
  row.querySelector('.gas-del').addEventListener('click', () => {
    row.remove();
    refreshRoles();
    renderCylinders();
    update();
  });
  gasList.appendChild(row);
  refreshRoles();
}

function refreshRoles() {
  rows().forEach((row, i) => {
    row.classList.toggle('bottom', i === 0);
    row.querySelector('.gas-role-name').textContent = i === 0 ? t('roleBottom') : t('roleDeco');
    row.querySelector('.gas-switch-label').textContent = t('switchLabel');
    row.querySelector('.gas-mix').setAttribute('aria-label', t('mixLabel'));
    row.querySelector('.gas-depth').setAttribute('aria-label', t('switchDepthLabel'));
    row.querySelector('.gas-del').setAttribute('aria-label', t('remove'));
    if (i === 0 && !row.contains(gfBtn)) row.append(gfBtn, gfPanel);
  });
}

// ---------- Blocs (réglages avancés) ----------
function cylinderTitle(i) {
  return i === 0 ? t('cylBottom') : t('cylDeco', { n: i });
}

function renderCylinders() {
  const box = $('cylinders');
  box.innerHTML = '';
  rows().forEach((row, i) => {
    const el = document.createElement('div');
    el.className = 'cyl';
    el.innerHTML = `
      <div class="cyl-name">${esc(cylinderTitle(i))}<small>${esc(row.querySelector('.gas-mix').value)}</small></div>
      <label>${esc(t('volume'))} <span class="unit">L</span><input class="cyl-vol" type="number" inputmode="decimal" min="1" step="1" value="${row.cyl.vol}"></label>
      <label>${esc(t('startPressure'))} <span class="unit">bar</span><input class="cyl-bar" type="number" inputmode="numeric" min="1" step="10" value="${row.cyl.bar}"></label>`;
    el.querySelector('.cyl-vol').addEventListener('input', (e) => { row.cyl.vol = parseFloat(e.target.value); update(); });
    el.querySelector('.cyl-bar').addEventListener('input', (e) => { row.cyl.bar = parseFloat(e.target.value); update(); });
    box.appendChild(el);
  });
}

function refreshCylinderLabels() {
  const els = [...$('cylinders').children];
  rows().forEach((row, i) => {
    const small = els[i] && els[i].querySelector('.cyl-name small');
    if (small) small.textContent = row.querySelector('.gas-mix').value;
  });
}

// ---------- GF ----------
function refreshGfButton() {
  gfBtn.innerHTML = `GF ${esc($('gfLow').value || '?')}/${esc($('gfHigh').value || '?')}<small>ppO2 ${esc($('ppO2Bottom').value || '?')} · ${esc($('ppO2Deco').value || '?')}</small>`;
  gfBtn.setAttribute('aria-label', `${gfBtn.textContent} — ${t('gfButton')}`);
}
gfBtn.addEventListener('click', () => {
  const open = gfPanel.hidden;
  gfPanel.hidden = !open;
  gfBtn.setAttribute('aria-expanded', String(open));
  if (open) $('gfLow').focus();
});

// ---------- Langue ----------
function applyLang() {
  document.documentElement.lang = lang;
  document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  document.querySelectorAll('[data-i18n-aria]').forEach((el) => el.setAttribute('aria-label', t(el.dataset.i18nAria)));
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder)));
  refreshVoiceButton();
  if (typeof refreshTalkButton === 'function') { refreshTalkButton(); refreshVoicePanel(); refreshLlmPanel(); }
  applyTheme(document.documentElement.getAttribute('data-theme') || 'dark');
  document.querySelectorAll('.lang button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === lang)));
  refreshRoles();
  renderCylinders();
  renderPrevious();
}

function errorText(e) {
  if (e && e.code && e.code.startsWith('x_')) {
    const p = { ...e.params };
    if (p.field) p.field = t('f_' + p.field);
    return t(e.code, p);
  }
  if (e && e.code === 'INVALID_SETTING') return t('e_INVALID_SETTING', { field: t('f_' + e.params.field) });
  return e && e.code ? t('e_' + e.code, e.params) : String(e && e.message ? e.message : e);
}

// ---------- Lecture de la configuration ----------
function readGases() {
  return rows().map((row, i) => {
    const mixInput = row.querySelector('.gas-mix');
    const depthInput = row.querySelector('.gas-depth');
    try {
      const gas = parseGas(mixInput.value, i === 0 ? null : parseFloat(depthInput.value));
      if (i > 0 && !(gas.switchDepth >= 0)) throw Object.assign(new Error('SWITCH_MISSING'), { code: 'SWITCH_MISSING', params: { gas: gas.name } });
      mixInput.classList.remove('invalid');
      return { ...gas, volume: row.cyl.vol, startPressure: row.cyl.bar };
    } catch (e) {
      mixInput.classList.add('invalid');
      throw e;
    }
  });
}

function readConfig() {
  const cfg = {};
  for (const f of NUM_FIELDS) cfg[f] = parseFloat($(f).value);
  cfg.gases = readGases();
  return cfg;
}

// ---------- Plongée successive ----------
function renderPrevious() {
  $('setPrev').hidden = !!previousDive;
  $('prevBox').hidden = !previousDive;
  if (!previousDive) return;
  $('prevDesc').textContent = t('prevDesc', {
    depth: previousDive.depth,
    time: previousDive.bottomTime,
    gases: previousDive.gases.map((g) => g.name).join(' + '),
    gf: `${previousDive.gfLow}/${previousDive.gfHigh}`,
  });
}

$('setPrev').addEventListener('click', () => {
  try {
    previousDive = readConfig();
    renderPrevious();
    update();
  } catch { /* configuration invalide : rien à enregistrer */ }
});
$('clearPrev').addEventListener('click', () => {
  previousDive = null;
  renderPrevious();
  update();
});

// ---------- Sauvegarde ----------
function save() {
  try {
    const data = { fields: {}, gases: [], previousDive };
    for (const f of NUM_FIELDS) data.fields[f] = $(f).value;
    data.gases = rows().map((row) => ({
      mix: row.querySelector('.gas-mix').value,
      depth: row.querySelector('.gas-depth').value,
      auto: row.querySelector('.gas-depth').dataset.auto === '1',
      vol: row.cyl.vol,
      bar: row.cyl.bar,
    }));
    localStorage.setItem(STORE_KEY, JSON.stringify(data));
  } catch { /* stockage indisponible : sans conséquence */ }
}

function restore() {
  let data = null;
  try { data = JSON.parse(localStorage.getItem(STORE_KEY)); } catch { data = null; }
  if (data && data.fields) for (const f of NUM_FIELDS) if (data.fields[f] != null && $(f)) $(f).value = data.fields[f];
  (data && data.gases && data.gases.length ? data.gases
    : DEFAULT_GASES.map((g) => ({ mix: g.mix, depth: g.switchDepth ?? '', vol: g.volume, bar: g.startPressure }))).forEach(addGasRow);
  previousDive = (data && data.previousDive) || null;
}

// ---------- Rendu ----------
const GAS_RED = '#e5484d';
const GAS_BLUE = '#3b8eea';
const DECO_DASH = ['', '6 4', '2 3'];

function profileSvg(plan) {
  const W = 640, H = 200, L = 34, R = 96, T = 12, B = 24; // même marge droite que le graphe de pression : temps alignés
  const maxT = plan.runtime, maxD = plan.input.depth;
  const x = (v) => L + (v / maxT) * (W - L - R);
  const y = (d) => T + (d / maxD) * (H - T - B);
  const style = (i) => (i === 0 ? { c: GAS_RED, d: '' } : { c: GAS_BLUE, d: DECO_DASH[(i - 1) % DECO_DASH.length] });
  // Un tracé par portion respirée sur le même gaz
  const runs = [];
  let t0 = 0;
  plan.segments.forEach((sg) => {
    if (sg.duration <= 0) return;
    const start = sg.runtime - sg.duration;
    const last = runs[runs.length - 1];
    if (last && last.gi === sg.gasIndex) last.pts.push([sg.runtime, sg.to]);
    else runs.push({ gi: sg.gasIndex, pts: [[start, sg.from], [sg.runtime, sg.to]] });
    t0 = sg.runtime;
  });
  const area = [[0, 0], ...runs.flatMap((r) => r.pts)];
  const areaPath = area.map(([a, d], i) => `${i ? 'L' : 'M'}${x(a).toFixed(1)},${y(d).toFixed(1)}`).join(' ');
  const lines = runs.map(({ gi, pts }) => {
    const { c, d } = style(gi);
    const path = pts.map(([a, dd], i) => `${i ? 'L' : 'M'}${x(a).toFixed(1)},${y(dd).toFixed(1)}`).join(' ');
    return `<path d="${path}" fill="none" stroke="${c}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"${d ? ` stroke-dasharray="${d}"` : ''}/>`;
  }).join('');
  const switches = plan.segments.filter((sg) => sg.kind === 'switch').map((sg) => {
    const { c } = style(sg.gasIndex);
    return `<circle cx="${x(sg.runtime).toFixed(1)}" cy="${y(sg.from).toFixed(1)}" r="4" fill="${c}" stroke="#0d2233" stroke-width="2"/>
      <text x="${(x(sg.runtime) - 6).toFixed(1)}" y="${(y(sg.from) + 15).toFixed(1)}" text-anchor="end" font-size="10" fill="#c9dbe6">${esc(sg.gas)} ${sg.from} m</text>`;
  }).join('');
  const gridD = [0, Math.round(maxD / 2), maxD];
  const labels = plan.stops.map((st) => `<text x="${x(st.runtime - st.duration / 2).toFixed(1)}" y="${(y(st.depth) - 6).toFixed(1)}" text-anchor="middle" font-size="11" fill="#8fb0c4">${st.duration}'</text>`).join('');
  const used = [...new Set(runs.map((r) => r.gi))].sort((a, b) => a - b);
  const legend = used.map((i) => {
    const { c, d } = style(i);
    const g = plan.gases[i];
    return `<span class="lg"><svg width="22" height="8" aria-hidden="true"><line x1="1" x2="21" y1="4" y2="4" stroke="${c}" stroke-width="2.5"${d ? ` stroke-dasharray="${d}"` : ''}/></svg>${esc(g.name)}${i === 0 ? ` (${esc(t('roleBottom').toLowerCase())})` : ''}</span>`;
  }).join('') + (plan.segments.some((sg) => sg.kind === 'switch') ? `<span class="lg"><svg width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="4" fill="#c9dbe6"/></svg>${esc(t('switchLegend'))}</span>` : '');
  return `<div class="chart-title">${esc(t('profileAria'))} · ${fmt(maxT)} min</div>
    <div class="legend">${legend}</div>
    <svg class="profile" viewBox="0 0 ${W} ${H}" role="img" aria-label="${t('profileAria')}">
    ${gridD.map((d) => `<line x1="${L}" x2="${W - R}" y1="${y(d)}" y2="${y(d)}" stroke="#1f4663" stroke-width="1"/><text x="${L - 6}" y="${y(d) + 4}" text-anchor="end" font-size="11" fill="#6d8ea3">${d}</text>`).join('')}
    <path d="${areaPath} L${x(maxT)},${y(0)} Z" fill="rgba(143,176,196,0.08)"/>
    ${lines}
    ${switches}
    ${labels}
    <text x="${W - R}" y="${H - 6}" text-anchor="end" font-size="11" fill="#6d8ea3">${fmt(maxT)} min</text>
    <text x="${L - 6}" y="${H - 6}" text-anchor="end" font-size="10" fill="#6d8ea3">m</text>
  </svg>`;
}

// Pression des blocs au fil de la plongée, alignée sur le même axe de temps que le profil.
// Gaz fond en rouge, gaz de déco en bleu (trait plein puis pointillés), réserve en pointillés gris.

function pressureSvg(plan, reserve) {
  const tracks = plan.gases.map((g, i) => ({ g, i, pts: g.pressureTrack })).filter((x) => x.pts);
  if (!tracks.length) return '';
  const W = 640, H = 170, L = 34, R = 96, T = 10, B = 22;
  const maxT = plan.runtime;
  const maxP = Math.max(...tracks.map((x) => x.pts[0][1]));
  const x = (v) => L + (v / maxT) * (W - L - R);
  const y = (p) => T + (1 - Math.max(0, p) / maxP) * (H - T - B);
  const style = (i) => (i === 0 ? { c: GAS_RED, d: '' } : { c: GAS_BLUE, d: DECO_DASH[(i - 1) % DECO_DASH.length] });
  const grid = [0, Math.round(maxP / 2), maxP];
  // Étiquettes directes en bout de courbe, écartées si elles se chevauchent
  const ends = tracks.map((tr) => ({ ...tr, yEnd: y(tr.pts.at(-1)[1]) })).sort((a, b) => a.yEnd - b.yEnd);
  for (let k = 1; k < ends.length; k++) if (ends[k].yEnd - ends[k - 1].yEnd < 14) ends[k].yEnd = ends[k - 1].yEnd + 14;
  const lines = tracks.map(({ i, pts }) => {
    const { c, d } = style(i);
    const path = pts.map(([tt, p], k) => `${k ? 'L' : 'M'}${x(tt).toFixed(1)},${y(p).toFixed(1)}`).join(' ');
    return `<path d="${path}" fill="none" stroke="${c}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"${d ? ` stroke-dasharray="${d}"` : ''}/>`;
  }).join('');
  const labels = ends.map(({ g, i, pts, yEnd }) => {
    const p = pts.at(-1)[1];
    const low = p < reserve;
    return `<circle cx="${x(maxT).toFixed(1)}" cy="${y(p).toFixed(1)}" r="3" fill="${style(i).c}"/>
      <text x="${(x(maxT) + 8).toFixed(1)}" y="${(yEnd + 4).toFixed(1)}" font-size="11" fill="${low ? 'var(--danger)' : '#c9dbe6'}">${esc(g.name)} ${g.missingLiters > 0 ? `−${g.missingLiters} L` : fmt(Math.max(0, p))}</text>`;
  }).join('');
  const legend = tracks.map(({ g, i }) => {
    const { c, d } = style(i);
    return `<span class="lg"><svg width="22" height="8" aria-hidden="true"><line x1="1" x2="21" y1="4" y2="4" stroke="${c}" stroke-width="2"${d ? ` stroke-dasharray="${d}"` : ''}/></svg>${esc(g.name)}${i === 0 ? ` (${esc(t('roleBottom').toLowerCase())})` : ''}</span>`;
  }).join('') + `<span class="lg"><svg width="22" height="8" aria-hidden="true"><line x1="1" x2="21" y1="4" y2="4" stroke="#6d8ea3" stroke-width="1.5" stroke-dasharray="2 3"/></svg>${esc(t('reserveShort'))} ${reserve}</span>`;
  return `<div class="chart-title">${esc(t('pressureChart'))}</div>
    <div class="legend">${legend}</div>
    <svg class="profile pressure" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t('pressureChart'))}">
      ${grid.map((p) => `<line x1="${L}" x2="${W - R}" y1="${y(p)}" y2="${y(p)}" stroke="#1f4663" stroke-width="1"/><text x="${L - 6}" y="${y(p) + 4}" text-anchor="end" font-size="11" fill="#6d8ea3">${p}</text>`).join('')}
      ${reserve > 0 && reserve < maxP ? `<line x1="${L}" x2="${W - R}" y1="${y(reserve)}" y2="${y(reserve)}" stroke="#6d8ea3" stroke-width="1.5" stroke-dasharray="2 3"/>` : ''}
      ${lines}
      ${labels}
      <text x="${W - R}" y="${H - 5}" text-anchor="end" font-size="11" fill="#6d8ea3">${fmt(maxT)} min</text>
      <text x="${L - 6}" y="${H - 5}" text-anchor="end" font-size="10" fill="#6d8ea3">bar</text>
    </svg>`;
}

// Réticule commun aux deux graphes : toucher ou survoler affiche l'instant, la profondeur et la pression de chaque bloc.
function pointAt(pts, tt) {
  for (let k = 1; k < pts.length; k++) {
    const [t0, v0] = pts[k - 1];
    const [t1, v1] = pts[k];
    if (tt <= t1 + 1e-9) return t1 === t0 ? v1 : v0 + ((tt - t0) / (t1 - t0)) * (v1 - v0);
  }
  return pts.at(-1)[1];
}

function attachCrosshair(plan) {
  const svgs = [...document.querySelectorAll('#result svg.profile')];
  const tip = document.getElementById('chartTip');
  if (!svgs.length || !tip) return;
  const depthPts = [[0, 0], ...plan.segments.filter((s) => s.duration > 0).map((s) => [s.runtime, s.to])];
  const tracks = plan.gases.filter((g) => g.pressureTrack);
  const show = (ev) => {
    const svg = ev.currentTarget;
    const vb = svg.viewBox.baseVal;
    const r = svg.getBoundingClientRect();
    const L = 34, R = 96;
    const px = ((ev.clientX - r.left) / r.width) * vb.width;
    const tt = Math.min(plan.runtime, Math.max(0, ((px - L) / (vb.width - L - R)) * plan.runtime));
    svgs.forEach((sv) => {
      const R2 = 96;
      const xx = L + (tt / plan.runtime) * (sv.viewBox.baseVal.width - L - R2);
      let ln = sv.querySelector('.xhair');
      if (!ln) { ln = document.createElementNS('http://www.w3.org/2000/svg', 'line'); ln.setAttribute('class', 'xhair'); sv.appendChild(ln); }
      ln.setAttribute('x1', xx); ln.setAttribute('x2', xx); ln.setAttribute('y1', 6); ln.setAttribute('y2', sv.viewBox.baseVal.height - 20);
    });
    tip.hidden = false;
    tip.innerHTML = `<b>${fmt(tt)} min</b> · ${fmt(pointAt(depthPts, tt))} m`
      + tracks.map((g) => ` · ${esc(g.name)} ${fmt(Math.max(0, pointAt(g.pressureTrack, tt)))} bar`).join('');
  };
  const hide = () => { tip.hidden = true; svgs.forEach((sv) => sv.querySelector('.xhair')?.remove()); };
  svgs.forEach((sv) => {
    sv.addEventListener('pointermove', show);
    sv.addEventListener('pointerdown', show);
    sv.addEventListener('pointerleave', hide);
  });
}

const isLow = (g, reserve) => Number.isFinite(g.endPressure) && g.endPressure < reserve;
// « 0 bar » laisserait croire que le bloc suffit tout juste : on affiche les litres manquants.
const leftText = (g) => (g.missingLiters > 0 ? t('missing', { liters: g.missingLiters }) : `${fmt(Math.max(0, g.endPressure))} bar`);

function updateBadges(plan, reserve) {
  rows().forEach((row, i) => {
    const badge = row.querySelector('.gas-left');
    const g = plan && plan.gases[i];
    if (!g || !Number.isFinite(g.endPressure)) { badge.textContent = ''; badge.classList.remove('low'); return; }
    badge.textContent = leftText(g);
    badge.classList.toggle('low', isLow(g, reserve));
  });
}

function stopsCompact(plan) {
  return plan.stops.map((s) => `${s.depth}m ${s.duration}'`).join(' · ') || '—';
}

function contingencyTable(cfg) {
  const scenarios = contingencyPlans(cfg);
  const body = scenarios.map((sc) => {
    const label = esc(t('sc_' + sc.key, sc));
    if (sc.error) return `<tr class="sc-danger"><td>${label}</td><td colspan="3" class="low">${esc(errorText(sc.error))}</td></tr>`;
    const p = sc.plan;
    const withCyl = p.gases.filter((g) => Number.isFinite(g.endPressure));
    const lowest = withCyl.reduce((m, g) => (!m || g.endPressure < m.endPressure ? g : m), null);
    const danger = p.warnings.some((w) => w.level === 'danger');
    const lowCell = lowest
      ? `<td class="num ${isLow(lowest, cfg.reservePressure) ? 'low' : ''}">${leftText(lowest)}<span class="sc-stops">${esc(lowest.name)}</span></td>`
      : '<td class="num">—</td>';
    return `<tr class="${danger ? 'sc-danger' : ''}"><td>${label}<span class="sc-stops">${esc(stopsCompact(p))}</span></td>
      <td class="num">${fmt(p.tts)}</td><td class="num">${fmt(p.runtime)}</td>${lowCell}</tr>`;
  }).join('');
  return `<table><thead><tr><th>${t('scenario')}</th><th class="num">${t('tts').replace(' min', '')}</th><th class="num">Runtime</th><th class="num">${t('minLeft')}</th></tr></thead><tbody>${body}</tbody></table>`;
}

// Temps de fond optimal : résultat, ce qui l'arrête, et les limites vérifiées
function optimalBox(cfg) {
  const o = optimalBottomTime(cfg);
  const chosen = o.max !== null && cfg.bottomTime === o.max;
  const button = o.max === null ? '' : `<button type="button" class="primary" data-optimal="${o.max}"${chosen ? ' disabled' : ''}>${esc(t(chosen ? 'o_used' : 'o_use', { n: o.max }))}</button>`;
  const rules = [
    t('o_rule_reserve', { reserve: cfg.reservePressure }),
    t('o_rule_minGas', { divers: cfg.minGasDivers, stress: cfg.minGasStressFactor, problem: cfg.minGasProblemMin }),
    ...(cfg.gases.length > 1 ? [t('o_rule_lost')] : []),
    t('o_rule_oxygen', OPTIMAL_LIMITS),
    ...(cfg.runtimeLimit > 0 ? [t('o_rule_runtime', { limit: cfg.runtimeLimit })] : []),
    cfg.decoLimit > 0 ? t('o_rule_deco', { limit: cfg.decoLimit }) : t('o_rule_noDeco'),
  ];
  return `<section class="optimal${o.max === null || cfg.bottomTime > o.max ? ' low' : ''}">
    <div class="optimal-head"><h3>${esc(t('o_title'))}</h3>${o.max === null ? '' : `<b>${o.max} min</b>`}${button}</div>
    <p>${esc(optimalText(o, cfg.bottomTime, t))}</p>
    <details><summary>${esc(t('o_rules'))}</summary><ul>${rules.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></details>
  </section>`;
}

function render(plan, cfg) {
  const e = env();
  const stopRows = [];
  for (const s of plan.segments) {
    if (s.kind === 'switch') stopRows.push(`<tr class="switch"><td colspan="4">${esc(t('switchRow', { gas: s.gas, depth: s.from }))}</td></tr>`);
    if (s.kind === 'stop') stopRows.push(`<tr><td>${s.from} m</td><td class="num">${s.duration} min</td><td class="num">${fmt(s.runtime)}</td><td>${esc(s.gas)}</td></tr>`);
  }
  const stopsTable = stopRows.length
    ? `<table><thead><tr><th>${t('stop')}</th><th class="num">${t('duration')}</th><th class="num">Runtime</th><th>${t('gas')}</th></tr></thead><tbody>${stopRows.join('')}</tbody></table>`
    : `<p class="meta">${t('noStop', { ndl: plan.ndl, gf: cfg.gfHigh })}</p>`;

  const pb = cfg.ppO2Bottom || 1.4;
  const pd = cfg.ppO2Deco || 1.6;
  const gasTable = `<table><thead><tr><th>${t('gas')}</th><th class="num">MOD ${pb}/${pd}</th><th class="num">${t('consumption')}</th><th class="num">${t('left')}</th></tr></thead><tbody>${
    plan.gases.map((g) => `<tr><td>${esc(g.name)}</td><td class="num">${fmt(mod(g, pb, e))}/${fmt(mod(g, pd, e))} m</td><td class="num">${g.liters} L</td>
      <td class="num ${isLow(g, cfg.reservePressure) ? 'low' : 'ok'}">${Number.isFinite(g.endPressure) ? leftText(g) : '—'}</td></tr>`).join('')
  }</tbody></table>`;

  const mg = plan.minGas;
  const minGasLine = mg.bar != null
    ? `<p class="mingas ${mg.ok ? '' : 'low'}">${t('minGasLine', {
      gas: esc(plan.gases[0].name), divers: cfg.minGasDivers, stress: cfg.minGasStressFactor,
      liters: mg.liters, bar: fmt(mg.bar), pressure: fmt(Math.max(0, mg.pressureAtBottomEnd)),
    })}</p>`
    : '';

  const warnings = plan.warnings.length
    ? `<ul class="warnings">${plan.warnings.map((w) => `<li class="${w.level}">${esc(w.params ? t('w_' + (w.key || w.code), w.params) : w.message)}</li>`).join('')}</ul>`
    : '';

  // Plan irréalisable : il reste lisible pour comprendre, mais ne doit pas ressembler à un plan à suivre.
  const impossible = plan.warnings.some((w) => w.code === 'HYPOXIC' || w.key === 'GAS_SHORT');
  const banner = impossible ? `<p class="impossible-banner" role="alert">${esc(t('impossible'))}</p>` : '';

  $('result').classList.toggle('impossible', impossible);
  $('result').innerHTML = `
    <h2>${t('plan')} · ${cfg.depth} m / ${cfg.bottomTime} min · GF ${cfg.gfLow}/${cfg.gfHigh}</h2>
    ${banner}
    ${optimalBox(cfg)}
    <div class="tiles">
      <div class="tile hero"><b>${fmt(plan.runtime)}</b><span>${t('runtime')}</span></div>
      <div class="tile"><b>${fmt(plan.tts)}</b><span>${t('tts')}</span></div>
      <div class="tile"><b>${plan.decoTime}</b><span>${t('stopsMin')}</span></div>
      <div class="tile"><b>${plan.firstStop ?? '—'}</b><span>${t('firstStop')}</span></div>
      <div class="tile"><b>${fmt(plan.cns)}%</b><span>CNS · ${fmt(plan.otu)} OTU</span></div>
      ${plan.minGas.bar != null
    ? `<div class="tile ${plan.minGas.ok ? '' : 'low'}"><b>${fmt(Math.max(0, plan.minGas.pressureAtBottomEnd))}</b><span>${t('liftoff')}<br>min ${fmt(plan.minGas.bar)}</span></div>`
    : `<div class="tile"><b>${fmt(plan.otu)}</b><span>OTU</span></div>`}
    </div>
    ${plan.repetitive ? `<p class="meta">${esc(t('repetNote'))}</p>` : ''}
    ${warnings}
    <div class="chart-tip" id="chartTip" hidden></div>
    ${profileSvg(plan)}
    ${pressureSvg(plan, cfg.reservePressure)}
    <h3>${t('stops')}</h3>
    <div class="stops-wrap">${stopsTable}</div>
    <h3>${t('gases')}</h3>
    ${gasTable}
    ${minGasLine}
    <h3>${t('contingency')}</h3>
    ${contingencyTable(cfg)}
    <p class="meta">${t('meta', { end: fmt(plan.endBottom), rho: fmt(plan.densityBottom, 1), pp: fmt(plan.maxPpO2, 2) })}</p>`;
}

let lastPlan = null;
let lastInput = null; // entrée exacte du planificateur (plongée successive incluse), pour les scénarios

function update() {
  refreshGfButton();
  save();
  let cfg = null;
  try {
    cfg = readConfig();
    if (previousDive) cfg = withPreviousDive(cfg, previousDive, cfg.surfaceInterval).input;
    const plan = planDive(cfg);
    lastPlan = plan;
    lastInput = cfg;
    updateBadges(plan, cfg.reservePressure);
    render(plan, cfg);
    attachCrosshair(plan);
  } catch (e) {
    lastPlan = null;
    lastInput = null;
    updateBadges(null, 0);
    $('result').classList.remove('impossible');
    // Temps fond vide ou trop court : le temps optimal reste calculable, car il n'en dépend pas.
    let box = '';
    if (cfg) { try { box = optimalBox(cfg); } catch { /* même erreur que le plan, déjà affichée */ } }
    $('result').innerHTML = `<h2>${t('plan')}</h2><p class="error">${esc(errorText(e))}</p>${box}`;
  }
}

// ---------- Commandes (dictée iOS ou texte) ----------
// État « métier » du formulaire, lu et écrit par les outils (assistant/commands.js).
function getState() {
  return {
    depth: parseFloat($('depth').value),
    bottomTime: parseFloat($('bottomTime').value),
    gfLow: parseFloat($('gfLow').value),
    gfHigh: parseFloat($('gfHigh').value),
    runtimeLimit: parseFloat($('runtimeLimit').value) || null,
    ppO2Bottom: ppO2Bottom(),
    ppO2Deco: ppO2Deco(),
    lastStop: parseFloat($('lastStop').value),
    repetitive: !!previousDive,
    surfaceInterval: parseFloat($('surfaceInterval').value),
    gases: rows().map((row, i) => ({
      mix: row.querySelector('.gas-mix').value,
      switchDepth: i === 0 ? null : parseFloat(row.querySelector('.gas-depth').value),
      volume: row.cyl.vol,
      startPressure: row.cyl.bar,
    })),
  };
}

function setState(st) {
  $('depth').value = st.depth;
  $('bottomTime').value = st.bottomTime;
  $('gfLow').value = st.gfLow;
  $('gfHigh').value = st.gfHigh;
  $('runtimeLimit').value = st.runtimeLimit || '';
  if (st.lastStop) $('lastStop').value = st.lastStop;
  if (st.repetitive && Number.isFinite(st.surfaceInterval)) $('surfaceInterval').value = st.surfaceInterval;
  if (st.ppO2Bottom) $('ppO2Bottom').value = st.ppO2Bottom;
  if (st.ppO2Deco) $('ppO2Deco').value = st.ppO2Deco;
  $('gfHolder').append(gfBtn, gfPanel); // mis à l'abri avant de reconstruire les lignes
  gasList.innerHTML = '';
  st.gases.forEach((g, i) => addGasRow({
    mix: g.mix, depth: i === 0 ? '' : g.switchDepth, auto: false, vol: g.volume, bar: g.startPressure,
  }));
  renderCylinders();
}

let voiceOn = (() => { try { return localStorage.getItem('jarvis-dive:voice') !== '0'; } catch { return true; } })();
function refreshVoiceButton() {
  const b = $('cmdVoice');
  b.setAttribute('aria-pressed', String(voiceOn));
  b.setAttribute('aria-label', voiceOn ? t('cmdVoiceOn') : t('cmdVoiceOff'));
  b.textContent = voiceOn ? '🔊' : '🔇';
}

// Synthèse vocale. Sur iPhone, Safari ne parle que si la voix a été « déverrouillée » par un appui :
// on prononce un texte vide au premier toucher, ensuite les réponses (qui arrivent après un calcul) passent.
let speechUnlocked = false;
let currentUtterance = null; // référence gardée : sinon Safari peut interrompre la lecture
function unlockSpeech() {
  if (speechUnlocked || !('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(' ');
  u.volume = 0;
  window.speechSynthesis.speak(u);
  speechUnlocked = true;
}
['touchend', 'click', 'keydown'].forEach((ev) => document.addEventListener(ev, unlockSpeech, { capture: true, passive: true }));

function pickVoice(code) {
  const voices = window.speechSynthesis.getVoices();
  return voices.find((v) => v.lang === code && v.localService) || voices.find((v) => v.lang === code)
    || voices.find((v) => v.lang && v.lang.startsWith(code.slice(0, 2))) || null;
}

function speak(text) {
  if (!voiceOn || !('speechSynthesis' in window) || !text) return;
  const synth = window.speechSynthesis;
  const go = () => {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang === 'fr' ? 'fr-FR' : 'en-US';
    const v = pickVoice(u.lang);
    if (v) u.voice = v;
    u.rate = 1;
    currentUtterance = u;
    synth.speak(u);
  };
  if (synth.speaking || synth.pending) {
    synth.cancel();
    setTimeout(go, 80); // iOS : un speak() juste après cancel() est parfois ignoré
  } else {
    go();
  }
}

// ---------- Parler à JARVIS ----------
// Compréhension hybride (analyseur, puis LLM optionnel) → outils validés → moteur → réponse lue à voix haute.
let convHistory = [];

// Nombres surlignés dans ce qui a été entendu : c'est ce qu'il faut relire.
const withNumbers = (text) => esc(text).replace(/&[^;]+;|\d+(?:[.,/]\d+)*/g, (m) => (m[0] === '&' ? m : `<b>${m}</b>`));

/** Ajoute une ligne au terminal. cls : « me » (entendu), « jarvis » (réponse), « jarvis err » (à corriger). */
function bubble(cls, text, meta = '') {
  const log = $('convLog');
  log.querySelector('.term-hint')?.remove();
  $('termLive').insertAdjacentHTML('beforebegin', `<p class="term-line ${cls}">${cls === 'me' ? withNumbers(text) : esc(text)}${meta ? `<small> [${esc(meta)}]</small>` : ''}</p>`);
  while (log.children.length > 41) log.firstElementChild.remove();
  log.scrollTop = log.scrollHeight; // dernier échange visible, sans pousser la page
}

/** Transcription en direct, sur la dernière ligne du terminal. */
function showLive(text) {
  $('termLiveText').innerHTML = withNumbers(text);
  $('convLog').scrollTop = $('convLog').scrollHeight;
}

async function converse(text, { voice = true } = {}) {
  const said = String(text || '').trim();
  if (!said) return;
  bubble('me', said);
  const llmFn = llm.isLoaded() ? (messages) => llm.dialog(messages) : null;
  if (llmFn) $('cmdInput').placeholder = t('thinking');
  const u = await interpret(said, getState(), convHistory, llmFn);
  $('cmdInput').placeholder = t('cmdPlaceholder');
  const parts = [];
  let isError = false;
  if (u.calls.length) {
    try {
      const { state, changes } = applyToolCalls(getState(), u.calls);
      setState(state);
      update();
      if (changes.length) parts.push(t('understood', { list: changes.map((c) => t(c.code, c.params)).join(', ') }));
    } catch (e) {
      parts.push(t('cannot', { error: errorText(e) }));
      isError = true;
    }
  }
  if (u.unfinished) { parts.push(t('unfinished', { text: said })); isError = true; }
  else if (u.rejected) { parts.push(t('rejected', { text: u.rejected })); isError = true; }
  if (u.note) parts.push(u.note);
  const facts = u.facts.length ? u.facts : (u.calls.length && !isError ? [{ id: 'summary' }] : []);
  if (facts.length) {
    if (lastPlan && lastInput) parts.push(renderFacts(facts, { plan: lastPlan, input: lastInput, reserve: lastInput.reservePressure, t }, lang));
    else { parts.push($('result').innerText.split('\n').slice(1).join(' ')); isError = true; }
  }
  if (!parts.length) { parts.push(t('notUnderstood')); isError = true; }
  const reply = parts.join(' ');
  convHistory = [...convHistory, { said, out: { calls: u.calls, facts: u.facts, note: u.note || '' } }].slice(-3);
  bubble(`jarvis${isError ? ' err' : ''}`, reply, `${t('src_' + u.source)}${u.ms ? ` · ${(u.ms / 1000).toFixed(1)} s` : ''}`);
  if (voice) speak(reply);
}

$('cmdForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('cmdInput').value;
  $('cmdInput').value = '';
  $('cmdInput').blur();
  converse(v);
});
$('cmdRead').addEventListener('click', () => { if (lastPlan) speak(planSummary(lastPlan, t, { spoken: true })); });
$('cmdVoice').addEventListener('click', () => {
  voiceOn = !voiceOn;
  try { localStorage.setItem('jarvis-dive:voice', voiceOn ? '1' : '0'); } catch { /* sans conséquence */ }
  if (!voiceOn && 'speechSynthesis' in window) window.speechSynthesis.cancel();
  refreshVoiceButton();
});

// Bouton « Parler » : voix hors ligne (TinyASR, français) si elle est installée, sinon reconnaissance de Safari,
// sinon micro du clavier.
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null; // { stop() } pendant une écoute
let voiceInstalled = false;
let voiceBusy = false; // installation en cours
const useOfflineVoice = () => voiceInstalled && lang === 'fr';

function refreshTalkButton() {
  const label = $('talkLabel');
  const usable = useOfflineVoice() || !!SR;
  $('talk').disabled = !usable;
  label.textContent = !usable ? t('talkUnavailable') : rec ? t(rec.opening ? 'talkOpening' : 'talkListening') : t('talkBtn');
  $('talk').classList.toggle('on', !!rec);
  $('termRec').hidden = !rec || !!rec.opening;
}

function refreshVoicePanel(info = null) {
  const supported = voice.isSupported();
  $('offlineVoice').hidden = lang !== 'fr';
  $('voiceInstall').disabled = !supported || voiceBusy;
  $('voiceInstall').textContent = t(voiceInstalled ? 'voiceRemove' : 'voiceInstall', { mb: voice.TOTAL_MB });
  $('voiceInfo').textContent = info ?? t(!supported ? 'voiceUnsupported' : voiceInstalled ? 'voiceReady' : 'voiceNotInstalled');
}
$('voiceInstall').addEventListener('click', async () => {
  if (rec || voiceBusy) return;
  voiceBusy = true;
  let info = null;
  try {
    if (voiceInstalled) await voice.uninstall();
    else {
      refreshVoicePanel(t('voiceProgress', { pct: 0 }));
      const kept = await voice.install((p) => { $('voiceInfo').textContent = t('voiceProgress', { pct: Math.floor(p * 100) }); });
      info = t(kept ? 'voiceReady' : 'voiceReadyNotKept');
    }
  } catch (e) { info = t('voiceFailed', { error: e.message }); }
  voiceBusy = false;
  voiceInstalled = await voice.isInstalled();
  refreshVoicePanel(info);
  refreshTalkButton();
});
voice.isInstalled().then((ok) => { voiceInstalled = ok; refreshVoicePanel(); refreshTalkButton(); });

function listenOffline() {
  const done = () => { rec = null; showLive(''); refreshTalkButton(); };
  rec = voice.listen({
    onPartial: (text) => { if (rec) rec.opening = false; showLive(text); refreshTalkButton(); },
    onEnd: (text) => { done(); if (text) converse(text); else bubble('jarvis err', t('voiceNothing')); },
    onError: (e) => { done(); bubble('jarvis err', t('voiceError', { error: e.name === 'NotAllowedError' ? t('voiceDenied') : e.message })); },
  });
  rec.opening = true;
}

function listenSafari() {
  const done = () => { rec = null; showLive(''); refreshTalkButton(); };
  rec = listenBrowser(SR, lang === 'fr' ? 'fr-FR' : 'en-US', {
    onPartial: showLive,
    onEnd: (text) => { done(); if (text) converse(text); else bubble('jarvis err', t('srNothing')); },
    onError: (error) => { done(); bubble('jarvis err', t('srError', { error })); },
  });
}

$('talk').addEventListener('click', () => {
  if (rec) { rec.stop(); return; }
  if (!useOfflineVoice() && !SR) return;
  if ('speechSynthesis' in window) window.speechSynthesis.cancel(); // coupe JARVIS et débloque la voix (geste)
  if (useOfflineVoice()) listenOffline(); else listenSafari();
  refreshTalkButton();
});

// LLM optionnel
function refreshLlmPanel(info = null) {
  const loaded = llm.isLoaded();
  $('llmBtn').classList.toggle('on', loaded);
  $('llmBtn').textContent = loaded ? `🧠 ${llm.MODELS.find((m) => m.id === llm.currentModel()).label}` : '🧠 LLM';
  $('llmLoad').textContent = loaded ? t('llmUnload') : t('llmLoad');
  const sel = $('llmModel');
  if (!sel.options.length) llm.MODELS.forEach((m) => sel.add(new Option(`${m.label} · ${m.size}`, m.id)));
  if (info !== null) $('llmInfo').textContent = info;
  else if (!llm.isAvailable()) { $('llmInfo').textContent = t('llmNoGpu'); $('llmLoad').disabled = true; }
  else {
    const crash = llm.lastCrash();
    const m = llm.MODELS.find((x) => x.id === sel.value);
    $('llmInfo').textContent = loaded ? t('llmReady', { model: m.label })
      : crash ? t('llmCrashed', { model: crash.model }) : t('llmFirstTime', { size: m.size });
  }
}
$('llmBtn').addEventListener('click', () => {
  const open = $('llmPanel').hidden;
  $('llmPanel').hidden = !open;
  $('llmBtn').setAttribute('aria-expanded', String(open));
  refreshLlmPanel();
});
$('llmModel').addEventListener('change', () => refreshLlmPanel());
$('llmLoad').addEventListener('click', async () => {
  const btn = $('llmLoad');
  btn.disabled = true;
  try {
    if (llm.isLoaded()) { await llm.unloadModel(); refreshLlmPanel(); return; }
    refreshLlmPanel(t('llmLoading'));
    await llm.loadModel($('llmModel').value, (p, text) => {
      $('llmBar').style.width = `${Math.round(p * 100)}%`;
      $('llmInfo').textContent = text;
    });
    refreshLlmPanel();
  } catch (e) {
    refreshLlmPanel(e.message === 'LIB' ? t('llmNoLib') : e.message === 'WebGPU' ? t('llmNoGpu') : t('llmFailed', { error: e.message }));
  } finally {
    btn.disabled = !llm.isAvailable();
  }
});

// ---------- Thème clair « Saint-Malo » / sombre « récif » ----------
const THEME_KEY = 'jarvis-dive:theme';
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const btn = $('themeBtn');
  btn.textContent = theme === 'light' ? '🌙' : '☀️';
  btn.setAttribute('aria-label', theme === 'light' ? t('themeDark') : t('themeLight'));
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'light' ? '#dff5ef' : '#07141f');
}
$('themeBtn').addEventListener('click', () => {
  const next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
  try { localStorage.setItem(THEME_KEY, next); } catch { /* sans conséquence */ }
  applyTheme(next);
});
// Sans choix manuel, l'app suit le réglage clair/sombre de l'iPhone.
if (window.matchMedia) {
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', (e) => {
    let saved = null;
    try { saved = localStorage.getItem(THEME_KEY); } catch { /* */ }
    if (!saved) applyTheme(e.matches ? 'light' : 'dark');
  });
}

// ---------- Démarrage ----------
restore();
applyLang();
document.querySelectorAll('.lang button').forEach((b) => b.addEventListener('click', () => {
  lang = b.dataset.lang;
  t = makeT(lang);
  saveLang(lang);
  applyLang();
  update();
}));
$('addGas').addEventListener('click', () => {
  const mix = gasList.children.length === 1 ? 'EAN50' : 'O2';
  addGasRow({ mix, depth: defaultSwitchDepth(parseGas(mix), env(), ppO2Deco()) });
  renderCylinders();
  update();
});
$('ppO2Deco').addEventListener('input', refreshAutoSwitchDepths);
$('result').addEventListener('click', (e) => {
  const b = e.target.closest('[data-optimal]');
  if (!b) return;
  $('bottomTime').value = b.dataset.optimal;
  update();
});
for (const f of NUM_FIELDS) $(f).addEventListener('input', update);
update();

// Lien de commande : …/jarvis-dive/?cmd=40 mètres 25 minutes (Raccourcis / Siri)
(() => {
  const params = new URLSearchParams(location.search);
  const cmd = params.get('cmd');
  if (!cmd) return;
  converse(cmd, { voice: false }); // Safari bloque la voix sans appui : bouton « Lire » disponible
  history.replaceState(null, '', location.pathname);
})();

// Hors ligne
const setOffline = () => { $('offline').hidden = navigator.onLine; };
window.addEventListener('online', setOffline);
window.addEventListener('offline', setOffline);
setOffline();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
