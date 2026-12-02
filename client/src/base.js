// Base (tableau) : colonnes typées, lignes modifiables sur place, vues (tri, filtres, colonnes masquées), export CSV.
// Les droits viennent du serveur (`canWrite`) ; ici on ne fait qu'afficher et envoyer. Aucune valeur n'est insérée comme HTML.
import { api } from './api.js';
import { h, debounce, uid } from './util.js';
import { icon } from './icons.js';
import { store } from './store.js';
import { session } from './session.js';
import { pagePath } from './urls.js';
import { closePopover, confirmModal, openMenu, openModal, openPopover, pageIcon, toast } from './ui.js';
import {
  DATE_FILTER_TYPES, NO_TEMPLATE_TYPES, OPERATORS, READ_ONLY_TYPES, applyView, opKind, dayNum, descendantsOf, flattenTree, fmtDate, fmtRollup, fold, isDateCol, isoDay,
  OPTION_COLORS, STATUS_GROUPS, doneOptionIds, mailtoHref, optionGroup, rangeOf, safeEmail, safePhone, safeUrl, telHref, textOf, urlLabel,
} from './base-model.js';
import { SCALES, timelineEl } from './timeline.js';
import { calendarEl } from './calendar.js';
import { CHART_GROUP_TYPES, chartConfig, chartEl, openChartWizard } from './chart.js';
import { crumbsFor, setView, topbar } from './views.js';
import { openAutomations, runMessage } from './automations.js';
import { openForms } from './forms.js';
import { readOnlyNotice } from './read-only.js';
import * as A from './actions.js';
import { pageIn, slideIn } from './motion.js';
import { MAX_CARD_FIELDS, boardEl, cardFieldsPopover, groupSelect } from './board.js';

/** Type propre à l'application pour le glisser d'une ligne du tableau (un texte glissé d'ailleurs n'est jamais pris pour une ligne). */
const ROW_TYPE = 'application/x-notabene-row';

const main = () => document.getElementById('main');
const PAGE_SIZE = 300;
// Bloc intégré à une page : moins de lignes (et de cartes par colonne) d'un coup, « Afficher plus » ensuite.
const EMBED_PAGE = 25;
// Tableau : bornes de la largeur d'une colonne (mêmes que le serveur) et pas du réglage au clavier.
const MIN_COL_W = 80;
const MAX_COL_W = 800;
const COL_STEP = 20;

export const TYPE_LABELS = {
  text: 'Texte', number: 'Nombre', date: 'Date', select: 'Sélection', multi_select: 'Multi-sélection',
  status: 'Statut', checkbox: 'Case à cocher', person: 'Personne', page_link: 'Lien vers une page', formula: 'Formule',
  relation: 'Relation', rollup: 'Cumul', url: 'Adresse web', email: 'Courriel', phone: 'Téléphone', date_range: 'Plage de dates',
  unique_id: 'Identifiant unique', created_time: 'Date de création', updated_time: 'Date de modification', created_by: 'Créé par', updated_by: 'Modifié par',
};
const MAX_TEMPLATES = 20;
const ROLLUP_FNS = { count: 'Nombre de liens', sum: 'Somme', avg: 'Moyenne', min: 'Minimum', max: 'Maximum', percent_checked: 'Pourcentage coché' };
const MAX_LINKS = 50;
const MAX_BLOCKERS = 10;
const PICK_SHOWN = 200;
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;
const COLORS = OPTION_COLORS;
// replaceChildren transforme null, false et les tableaux en texte : on aplatit et on écarte avant.
const put = (el, ...parts) => el.replaceChildren(...parts.flat(Infinity).filter(Boolean));

export async function showBase(initial) {
  const crumbsEl = h('nav', { class: 'crumbs', 'aria-label': 'Fil d’Ariane' });
  const wrap = h('div', { class: 'page-wrap bt-wrap' });
  main().replaceChildren(topbar(crumbsEl, []), h('div', { class: 'scroller' }, wrap));
  document.title = `${initial.title || 'Base'} · BeNote`;
  const mounted = mountBase(wrap, { baseId: initial.id, crumbsEl });
  setView({ kind: 'base', id: initial.id, destroy: mounted.destroy, onStore: mounted.onStore });
  await mounted.ready;
}

/**
 * Rend une base (onglets des vues, barre d'outils, tableau, Kanban, calendrier, chronologie, graphique) dans `el`.
 * `embedded` : bloc intégré à une page (barre d'outils réduite, onglets en état local, calendrier, chronologie et graphique en lecture
 * seule, ligne ouverte dans un panneau latéral). Les droits restent ceux de la base (`canWrite` du serveur).
 * @param {HTMLElement} el
 * @param {{ baseId: string, viewId?: string | null, embedded?: boolean, crumbsEl?: HTMLElement | null, firstLoad?: (() => Promise<any>) | null }} o
 * @returns {{ destroy: () => void, onStore: () => void, ready: Promise<void> }}
 */
export function mountBase(el, { baseId, viewId = null, embedded = false, crumbsEl = null, firstLoad = null }) {
  const id = baseId;
  const pageSize = embedded ? EMBED_PAGE : PAGE_SIZE;
  let data = null;
  let activeView = viewId;
  let shown = pageSize;
  let editing = false;
  const laneShown = new Map(); // cartes affichées par colonne (Kanban)
  let pendingFocus = null; // cellule à refocaliser après le rendu qui suit une saisie
  let destroyed = false;
  let lastOwnWrite = 0; // les écritures de cet écran reviennent aussi par le flux : on n'y réagit pas
  let localConfigs = {}; // lecteurs : réglages de vue gardés en mémoire seulement
  let loadSeq = 0; // numéro du dernier chargement (le graphique se relit après chaque chargement)
  // Sous-éléments repliés et état de la chronologie (défilement, présentation) : gardés d'un rendu à l'autre.
  const tree = { collapsed: new Set(), tl: {}, cal: {} };
  const targets = new Map(); // bases liées par une relation, lues à la demande

  const body = h('div', { class: embedded ? 'bt-body bb-body' : 'bt-body' });
  // Annonce aux lecteurs d'écran (déplacement d'une carte) : la région vit hors du tableau, que chaque rendu reconstruit.
  const live = h('div', { class: 'sr-only', role: 'status', 'aria-live': 'polite' });
  let announceTimer = null;
  const announce = (text) => { live.textContent = ''; clearTimeout(announceTimer); announceTimer = setTimeout(() => { live.textContent = text; }, 50); };
  el.append(body, live);

  const canWrite = () => !!data?.canWrite;
  const props = () => data.properties;
  const propById = (pid) => props().find((p) => p.id === pid);
  const view = () => data.views.find((v) => v.id === activeView) ?? data.views[0];
  // Une colonne supprimée par quelqu'un d'autre ne doit rester ni dans un filtre ni dans un tri.
  const config = () => {
    const c = localConfigs[view().id] ?? view().config;
    const known = (pid) => !!propById(pid);
    if (c.type === 'calendar') {
      // Début : une colonne Date ou une Plage de dates ; fin : une colonne Date (une plage porte déjà sa fin).
      const dated = (pid) => propById(pid)?.type === 'date';
      return {
        type: 'calendar', mode: c.mode === 'week' ? 'week' : 'month',
        ...(isDateCol(propById(c.dateId)) ? { dateId: c.dateId } : {}), ...(dated(c.endId) && propById(c.dateId)?.type !== 'date_range' ? { endId: c.endId } : {}),
        sort: c.sort.filter((x) => known(x.propertyId)), filters: c.filters.filter((x) => known(x.propertyId)), hidden: c.hidden.filter(known),
      };
    }
    if (c.type === 'timeline') {
      const groupable = (pid) => { const p = pid && propById(pid); return !!p && (p.type === 'select' || p.type === 'status'); };
      return {
        type: 'timeline', scale: SCALES[c.scale] ? c.scale : 'week',
        ...(groupable(c.groupBy) ? { groupBy: c.groupBy } : {}), ...(groupable(c.colorBy) ? { colorBy: c.colorBy } : {}),
        sort: c.sort.filter((x) => known(x.propertyId)), filters: c.filters.filter((x) => known(x.propertyId)), hidden: c.hidden.filter(known),
      };
    }
    if (c.type === 'chart') {
      return { ...chartConfig(props(), c), sort: [], filters: c.filters.filter((x) => known(x.propertyId)), hidden: [] };
    }
    const group = c.groupBy && propById(c.groupBy);
    const board = c.type === 'kanban' && group && (group.type === 'select' || group.type === 'status');
    const cards = board && Array.isArray(c.cardFields) ? { cardFields: c.cardFields.filter(known).slice(0, MAX_CARD_FIELDS) } : {};
    // Colonnes masquées : options encore présentes de la colonne de rangement (ou « Sans valeur »), sans doublon.
    const hiddenGroups = board && Array.isArray(c.hiddenGroups)
      ? { hiddenGroups: [...new Set(c.hiddenGroups.filter((x) => x === '' || group.options.some((o) => o.id === x)))] } : {};
    // Tableau : largeurs (colonnes existantes, entiers bornés) et colonnes qui reviennent à la ligne, sans doublon.
    const widths = !board && c.widths && typeof c.widths === 'object'
      ? Object.fromEntries(Object.entries(c.widths).filter(([k, w]) => known(k) && Number.isInteger(w) && w >= MIN_COL_W && w <= MAX_COL_W)) : null;
    const table = board ? {} : {
      ...(widths && Object.keys(widths).length ? { widths } : {}),
      ...(Array.isArray(c.wrap) && c.wrap.some(known) ? { wrap: [...new Set(c.wrap.filter(known))] } : {}),
    };
    return { type: board ? 'kanban' : 'table', ...(board ? { groupBy: c.groupBy } : {}), ...cards, ...hiddenGroups, ...table, sort: c.sort.filter((x) => known(x.propertyId)), filters: c.filters.filter((x) => known(x.propertyId)), hidden: c.hidden.filter(known) };
  };
  const fail = (err) => toast(err?.message || 'Une erreur est survenue', { kind: 'error' });

  async function load(silent = false) {
    let next;
    try {
      // Bloc intégré : le premier chargement peut venir d'un cache partagé par les blocs de la page (copie : chaque vue modifie ses données).
      next = loadSeq === 0 && firstLoad ? structuredClone(await firstLoad()) : await api.get(`/bases/${id}`);
    } catch (err) {
      if (destroyed) return;
      // Bloc intégré : neutre (ni titre ni cellule) ; pleine page : message explicite.
      if (!silent && embedded) body.replaceChildren(h('div', { class: 'embed-card' }, h('p', { class: 'muted' }, 'Base introuvable, ou vous n’y avez pas accès.')));
      else if (!silent) { body.replaceChildren(h('div', { class: 'empty big' }, h('h2', null, 'Base introuvable'), h('p', { class: 'muted' }, err.status === 404 ? 'Elle a été supprimée, ou vous n’y avez pas accès.' : 'Impossible de la charger.'))); }
      return;
    }
    if (destroyed) return;
    data = next;
    loadSeq += 1;
    targets.clear();
    for (const [vid, cfg] of pendingConfigs) { const v = data.views.find((x) => x.id === vid); if (v) v.config = cfg; }
    if (!data.views.some((v) => v.id === activeView)) activeView = data.views[0]?.id ?? null;
    render();
    if (loadSeq === 1 && !embedded) pageIn(body, { y: 0 }); // arrivée sur la base seulement, pas aux rechargements
  }

  const visibleRows = () => applyView(props(), data.rows, config());

  // ---- Vue : enregistrement (écrivains) ou mémoire locale (lecteurs) ----
  // Un envoi différé par vue : passer à une autre vue pendant l'attente ne perd pas le réglage de la première.
  const saveTimers = new Map();
  const pendingConfigs = new Map(); // réglages de vue pas encore enregistrés
  // Attente d'enregistrement par vue : le graphique, calculé par le serveur sur la vue enregistrée, ne se relit qu'après.
  const saveWaits = new Map();
  function saveConfig(viewId) {
    clearTimeout(saveTimers.get(viewId));
    let wait = saveWaits.get(viewId);
    if (!wait) {
      /** @type {(v?: any) => void} */
      let resolve = () => {};
      const promise = new Promise((r) => { resolve = r; });
      wait = { promise, resolve };
      saveWaits.set(viewId, wait);
    }
    const w = wait;
    saveTimers.set(viewId, setTimeout(async () => {
      saveTimers.delete(viewId);
      // Le réglage envoyé est celui choisi ici : un rechargement survenu entre-temps ne le remplace pas par l'ancien.
      const cfg = pendingConfigs.get(viewId);
      pendingConfigs.delete(viewId);
      try {
        if (cfg && !destroyed) { lastOwnWrite = Date.now(); await api.patch(`/bases/${id}/views/${viewId}`, { config: cfg }); }
      } catch (err) { fail(err); load(true); } finally {
        if (!saveTimers.has(viewId) && saveWaits.get(viewId) === w) { saveWaits.delete(viewId); w.resolve(); }
      }
    }, 500));
  }
  const whenSaved = (viewId) => saveWaits.get(viewId)?.promise ?? Promise.resolve();
  function setConfig(next) {
    if (canWrite()) { view().config = next; pendingConfigs.set(view().id, next); saveConfig(view().id); } else localConfigs[view().id] = next;
    render();
  }
  // Bloc intégré : calendrier, chronologie et graphique sont en lecture seule ; leurs réglages (période, échelle) restent en mémoire.
  const setLocalConfig = (next) => { localConfigs[view().id] = next; render(); };

  // ---- Cellules ----
  const badge = (p, oid) => {
    const o = p.options.find((x) => x.id === oid);
    return o && h('span', { class: `bt-badge c-${o.color}` }, o.name);
  };
  /**
   * Lien d'une cellule Adresse web, Courriel ou Téléphone : construit par le DOM, schémas http, https, mailto et tel seulement.
   * Une valeur qui ne passe pas le contrôle s'affiche en texte brut, jamais en lien.
   */
  function linkOf(p, v) {
    if (typeof v !== 'string' || !v) return null;
    const href = p.type === 'url' ? safeUrl(v)?.href : p.type === 'email' ? mailtoHref(v) : telHref(v);
    if (!href) return h('span', { class: 'bt-raw' }, v);
    const label = p.type === 'url' ? urlLabel(v) : v;
    return h('a', {
      class: 'bt-link', href, rel: 'noopener noreferrer nofollow', target: p.type === 'url' ? '_blank' : null,
      title: p.type === 'url' ? v : null, onClick: (e) => e.stopPropagation(),
    }, label, p.type === 'url' && h('span', { class: 'sr-only' }, ' (nouvel onglet)'));
  }
  function display(p, v) {
    if (v === undefined || v === null) return null;
    switch (p.type) {
      case 'select': case 'status': return badge(p, v);
      case 'multi_select': return h('span', { class: 'bt-badges' }, v.map((x) => badge(p, x)));
      case 'person': case 'created_by': case 'updated_by': return v?.name ? h('span', { class: 'bt-person' }, v.name) : null;
      case 'page_link': return h('a', { class: 'bt-link', href: pagePath({ id: v.id, title: v.title }), onClick: (e) => e.stopPropagation() }, v.title || 'Sans titre');
      case 'date': case 'created_time': case 'updated_time': return fmtDate(v);
      case 'url': case 'email': case 'phone': return linkOf(p, v);
      case 'date_range': case 'unique_id': return textOf(p, v) || null;
      case 'number': return String(v);
      case 'formula': return typeof v === 'boolean' ? (v ? 'oui' : 'non') : String(v);
      case 'relation': return Array.isArray(v) && v.length ? h('span', { class: 'bt-badges' }, v.map((x) => h('span', { class: 'bt-rel' }, x.title || 'Sans titre'))) : null;
      case 'rollup': return fmtRollup(p, v) || null;
      default: return String(v);
    }
  }
  const titleProp = () => props()[0];
  const titleOf = (row) => (row ? textOf(titleProp(), row.values[titleProp().id]) || 'Sans titre' : '');
  const rowById = (rid) => data.rows.find((r) => r.id === rid);

  /** Base liée par une relation (lecture avec les droits de la personne connectée), gardée jusqu'au prochain chargement. */
  function targetBase(tid) {
    if (tid === id) return Promise.resolve(data);
    if (!targets.has(tid)) {
      const pr = api.get(`/bases/${tid}`);
      pr.catch(() => targets.delete(tid));
      targets.set(tid, pr);
    }
    return targets.get(tid);
  }

  /** Modification d'une ligne (valeurs, parent, « Bloqué par ») ; les lignes décalées par les dépendances reviennent avec la réponse. */
  async function patchRow(row, body) {
    lastOwnWrite = Date.now();
    try {
      const res = await api.patch(`/bases/${id}/rows/${row.id}`, body);
      const merge = (r) => { const i = data.rows.findIndex((x) => x.id === r?.id); if (i >= 0) data.rows[i] = r; };
      merge(res?.row ?? res);
      // Ordre manuel : la ligne prend sa place localement (le serveur a renuméroté les positions dans le même ordre).
      if (body.after !== undefined) {
        const from = data.rows.findIndex((x) => x.id === row.id);
        if (from >= 0) {
          const [moved] = data.rows.splice(from, 1);
          data.rows.splice(body.after === null ? 0 : data.rows.findIndex((x) => x.id === body.after) + 1, 0, moved);
        }
      }
      const shifted = Array.isArray(res?.shifted) ? res.shifted : [];
      shifted.forEach(merge);
      if (shifted.length) announce(`${plural(shifted.length, 'ligne décalée', 'lignes décalées')} par les dépendances`);
    } catch (err) {
      editing = false;
      fail(err);
      await load(true);
      return false;
    }
    editing = false;
    render();
    // Un cumul peut dépendre de la ligne modifiée (relation vers cette même base) : relecture discrète.
    if (props().some((p) => p.type === 'rollup')) reloadSoon();
    return true;
  }
  const commit = (row, p, value) => patchRow(row, { values: { [p.id]: value } });
  /** Ordre manuel possible : écriture permise et vue sans tri (un tri imposerait son propre ordre). */
  const canReorder = () => canWrite() && !config().sort.length;
  /**
   * Ordre manuel : `after` à envoyer pour placer `row` juste avant (`before`) ou juste après `target`, dans l'ordre de la base.
   * undefined si la ligne est déjà à cette place.
   */
  function afterFor(row, target, before) {
    const list = data.rows.filter((r) => r.id !== row.id);
    const i = list.findIndex((r) => r.id === target.id);
    if (i < 0) return undefined;
    const after = before ? (i > 0 ? list[i - 1].id : null) : target.id;
    const cur = data.rows.findIndex((r) => r.id === row.id);
    return after === (cur > 0 ? data.rows[cur - 1].id : null) ? undefined : after;
  }
  /** Déplace `row` avant ou après `target` (et change ses cellules `values` dans la même requête, s'il y en a). */
  function reorder(row, target, before, values = null) {
    const after = target ? afterFor(row, target, before) : undefined;
    if (after === undefined && !values) return;
    if (after !== undefined) announce(`« ${titleOf(row)} » placé ${before ? 'avant' : 'après'} « ${titleOf(target)} »`);
    patchRow(row, { ...(values ? { values } : {}), ...(after !== undefined ? { after } : {}) });
  }
  /** Lignes sœurs visibles (même parent) d'une ligne, dans l'ordre affiché. */
  const siblingsOf = (row) => visibleRows().filter((r) => (r.parentId ?? null) === (row.parentId ?? null) || !data.settings?.subitems);
  /** « Monter » / « Descendre » au clavier : échange avec la ligne sœur voisine. */
  function stepRow(row, dir) {
    const sib = siblingsOf(row);
    const i = sib.findIndex((r) => r.id === row.id);
    const target = sib[i + dir];
    if (!target) return;
    pendingFocus = { rowId: row.id, more: true };
    reorder(row, target, dir < 0);
  }

  // ---- Page de contenu d'une ligne : créée à la demande par qui peut écrire, seulement lue sinon ----
  const opening = new Set(); // lignes en cours d'ouverture, pour ignorer un double clic
  async function openRow(row) {
    if (opening.has(row.id)) return;
    opening.add(row.id);
    try {
      const path = `/bases/${id}/rows/${row.id}/page`;
      const { pageId } = canWrite() ? await api.post(path) : await api.get(path);
      if (destroyed) return;
      if (pageId) A.go(`/p/${pageId}`);
      else toast('Cette ligne n’a pas encore de page de contenu.');
    } catch (err) { fail(err); } finally { opening.delete(row.id); }
  }
  /** Bouton « Ouvrir » d'une ligne (texte visible repris dans le libellé accessible) ; dans un bloc intégré, ouvre le panneau latéral. */
  const openBtn = (row, cls = 'bt-open-row') => h('button', {
    class: cls, type: 'button',
    'aria-label': embedded ? `Ouvrir ${titleOf(row)} dans un panneau` : `Ouvrir la page de ${titleOf(row)}`,
    title: embedded ? 'Ouvrir la ligne dans un panneau latéral' : 'Ouvrir la page de contenu de la ligne',
    onClick: (e) => { e.stopPropagation(); closePopover(); if (embedded) openPanel(row, /** @type {HTMLElement} */ (e.currentTarget)); else openRow(row); },
  }, icon('file', 13), 'Ouvrir');

  // ---- Panneau latéral d'une ligne (bloc intégré) : titre, propriétés modifiables, lien vers la page de contenu ----
  /** @type {{ rowId: string, el: HTMLElement, content: HTMLElement, opener: HTMLElement | null } | null} */
  let panel = null;
  const panelTitleId = `bb-panel-${uid()}`;
  function closePanel() {
    if (!panel) return;
    const { el: pEl, opener } = panel;
    panel = null;
    pEl.remove();
    if (opener?.isConnected) opener.focus();
  }
  function openPanel(row, opener) {
    if (panel?.rowId === row.id) { /** @type {HTMLElement | null} */ (panel.el.querySelector('.bb-panel-close'))?.focus(); return; }
    const keepOpener = panel?.opener ?? null;
    if (panel) { panel.el.remove(); panel = null; }
    const content = h('div', { class: 'bb-panel-body' });
    const pEl = h('aside', { class: 'bb-panel', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': panelTitleId }, content);
    pEl.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.defaultPrevented && !editing) { e.preventDefault(); closePanel(); } });
    document.body.append(pEl);
    panel = { rowId: row.id, el: pEl, content, opener: opener ?? keepOpener };
    paintPanel();
    slideIn(pEl, { x: 24 });
    /** @type {HTMLElement | null} */ (pEl.querySelector('.bb-panel-close'))?.focus();
  }
  function paintPanel() {
    if (!panel) return;
    const row = rowById(panel.rowId);
    if (!row) { closePanel(); return; }
    put(panel.content,
      h('div', { class: 'bb-panel-head' },
        h('h2', { class: 'bb-panel-title', id: panelTitleId }, titleOf(row)),
        h('button', { class: 'icon-btn bb-panel-close', type: 'button', 'aria-label': 'Fermer le panneau', title: 'Fermer (Échap)', onClick: closePanel }, icon('x', 16))),
      h('p', { class: 'muted bb-panel-base' }, `Ligne de ${store.page(id)?.title ?? data.page.title ?? 'la base'}`),
      h('table', { class: 'bt-table bb-props', 'aria-label': `Propriétés de ${titleOf(row)}` }, h('tbody', null, props().map((p) => h('tr', { 'data-row': row.id },
        h('th', { scope: 'row', class: 'bb-prop-name' }, p.name), cellEl(row, p))))),
      buttonsEl(row),
      h('div', { class: 'bb-panel-foot' }, h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => openRow(row) }, icon('file', 14), 'Ouvrir en pleine page')));
  }

  // ---- Boutons de ligne (automatisations) : visibles et utilisables par qui peut modifier la base, avec ses propres droits ----
  const rowButtons = () => (canWrite() && Array.isArray(data.buttons) ? data.buttons : []);
  const running = new Set(); // boutons en cours (ligne et bouton), pour ignorer un double clic
  async function runButton(btn, row) {
    const key = `${btn.id}:${row.id}`;
    if (running.has(key)) return;
    running.add(key);
    lastOwnWrite = Date.now();
    try {
      const r = await api.post(`/bases/${id}/automations/${btn.id}/run`, { rowId: row.id });
      const i = data.rows.findIndex((x) => x.id === row.id);
      if (r?.row && i >= 0) data.rows[i] = r.row;
      toast(runMessage(btn.label, r), { kind: r?.status === 'ok' ? '' : 'error' });
      render();
      // Une action a pu ajouter des lignes ou toucher d'autres cellules (cumuls) : relecture discrète.
      reloadSoon();
    } catch (err) {
      fail(err);
      // Bouton désactivé entre-temps, ou ligne supprimée : la liste à jour vient du serveur.
      if (err?.status === 404 || err?.status === 409) load(true);
    } finally { running.delete(key); }
  }
  /** Boutons d'une ligne, chacun nommé avec la ligne pour les lecteurs d'écran ; la clé de focus survit au rendu. */
  const buttonsEl = (row, extraClass = '', before = null) => rowButtons().length > 0 && h('div', { class: `bt-buttons ${extraClass}`, role: 'group', 'aria-label': `Boutons de ${titleOf(row)}` },
    rowButtons().map((b) => h('button', {
      class: 'btn btn-ghost btn-sm bt-run', type: 'button', 'data-focus-key': `run-${b.id}-${row.id}`, 'aria-label': `${b.label} (${titleOf(row)})`,
      onClick: () => { before?.(); runButton(b, row); },
    }, icon('wand', 13), b.label)));

  /**
   * Choix de plusieurs lignes (relation, « Bloqué par ») : recherche, cases à cocher, plafond.
   * @param {HTMLElement} anchor @param {{ title: string, items: { id: string, label: string }[], chosen: Set<string>, max: number, onApply: (ids: string[]) => void }} o
   */
  function rowChooser(anchor, { title, items, chosen, max, onApply }) {
    const q = h('input', { class: 'input', type: 'search', placeholder: 'Rechercher', 'aria-label': `Rechercher (${title})`, maxlength: '60' });
    const list = h('div', { class: 'bt-pick', role: 'group', 'aria-label': title });
    const status = h('p', { class: 'muted bt-pad', role: 'status' });
    // Les lignes déjà choisies à l'ouverture d'abord (ordre fixe ensuite : cocher ne déplace rien).
    const first = new Set(chosen);
    const ordered = [...items].sort((a, b) => Number(first.has(b.id)) - Number(first.has(a.id)));
    const draw = () => {
      const term = fold(q.value.trim());
      const found = ordered.filter((it) => !term || fold(it.label).includes(term));
      const full = chosen.size >= max;
      put(list, found.length ? found.slice(0, PICK_SHOWN).map((it) => {
        const cb = h('input', { type: 'checkbox', id: `bt-pick-${it.id}`, disabled: full && !chosen.has(it.id) });
        cb.checked = chosen.has(it.id);
        cb.addEventListener('change', () => { if (cb.checked) chosen.add(it.id); else chosen.delete(it.id); draw(); document.getElementById(cb.id)?.focus(); });
        return h('label', { class: 'menu-item', for: cb.id }, cb, h('span', { class: 'menu-label' }, it.label));
      }) : h('p', { class: 'muted bt-pad' }, items.length ? 'Aucune ligne ne correspond.' : 'Aucune ligne disponible.'));
      status.textContent = `${chosen.size} sur ${max} au plus${found.length > PICK_SHOWN ? ` ; ${found.length} résultats, affinez la recherche` : ''}`;
    };
    q.addEventListener('input', draw);
    draw();
    openPopover(anchor, h('div', { class: 'bt-pop' }, q, list, status, h('div', { class: 'bt-pop-foot' },
      h('button', { class: 'btn btn-primary btn-sm', onClick: () => { closePopover(); onApply([...chosen]); } }, 'Appliquer'))), { className: 'bt-popover' });
    q.focus();
  }
  // Un menu fermé sans choix (clic ailleurs, Échap) ramène l'affichage normal.
  const watchClose = () => {
    const watch = setInterval(() => { if (!document.querySelector('.popover:not([inert])')) { clearInterval(watch); if (editing) { editing = false; render(); } } }, 200);
  };

  async function editRelation(cell, row, p) {
    let target;
    try { target = await targetBase(p.config.targetId); } catch (err) { editing = false; fail(err); render(); return; }
    if (destroyed) return;
    const tp = target.properties.find((x) => x.type === 'text');
    const items = target.rows.filter((r) => r.id !== row.id).map((r) => ({ id: r.id, label: (tp ? textOf(tp, r.values[tp.id]) : '') || 'Sans titre' }));
    rowChooser(cell, {
      title: `Lignes de ${p.config.targetTitle || 'la base liée'}`, items, max: data.limits?.links ?? MAX_LINKS,
      chosen: new Set((row.values[p.id] ?? []).map((x) => x.id)),
      onApply: (ids) => commit(row, p, ids.length ? ids : null),
    });
    watchClose();
  }

  function editBlockers(cell, row) {
    editing = true;
    pendingFocus = { rowId: row.id, propId: '__blocked' };
    // Les cycles (A bloque B qui bloque A) sont refusés par le serveur, avec un message.
    rowChooser(cell, {
      title: `Bloqué par (${titleOf(row)})`, max: data.limits?.blockers ?? MAX_BLOCKERS,
      items: data.rows.filter((r) => r.id !== row.id).map((r) => ({ id: r.id, label: titleOf(r) })),
      chosen: new Set(row.blockedBy ?? []),
      onApply: (ids) => patchRow(row, { blockedBy: ids }),
    });
    watchClose();
  }

  /** @param {{ value: string, label: string }[]} items @param {(v: string | null) => void} onPick @param {{ none?: string }} [opts] */
  function pickerList(items, onPick, { none } = /** @type {{ none?: string }} */ ({})) {
    return h('div', { class: 'bt-pick' }, none && h('button', { class: 'menu-item', onClick: () => onPick(null) }, h('span', { class: 'menu-label muted' }, none)),
      items.map((it) => h('button', { class: 'menu-item', onClick: () => onPick(it.value) }, h('span', { class: 'menu-label' }, it.label))));
  }

  /** Plage de dates : deux champs date étiquetés (début obligatoire, fin facultative, jamais avant le début). */
  function editRange(cell, row, p) {
    const r = rangeOf(row.values[p.id]);
    const sIn = h('input', { class: 'input', type: 'date', id: `bt-rs-${row.id}` });
    const eIn = h('input', { class: 'input', type: 'date', id: `bt-re-${row.id}` });
    sIn.value = r?.start ?? '';
    eIn.value = r?.end ?? '';
    const err = h('p', { class: 'notice warning', role: 'alert', hidden: true });
    const form = h('form', { class: 'bt-pop', 'aria-label': `${p.name} (${titleOf(row)})` },
      h('div', { class: 'field' }, h('label', { for: sIn.id }, 'Début'), sIn),
      h('div', { class: 'field' }, h('label', { for: eIn.id }, 'Fin (facultative)'), eIn),
      err,
      h('div', { class: 'bt-pop-foot bt-pop-foot-split' },
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => { closePopover(); commit(row, p, null); } }, 'Effacer'),
        h('button', { class: 'btn btn-primary btn-sm', type: 'submit' }, 'Enregistrer')));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const s = dayNum(sIn.value);
      const en = dayNum(eIn.value);
      if (s === null && en === null) { closePopover(); commit(row, p, null); return; }
      if (s === null) { err.textContent = 'Indiquez une date de début.'; err.hidden = false; sIn.focus(); return; }
      if (en !== null && en < s) { err.textContent = 'La fin ne peut pas précéder le début.'; err.hidden = false; eIn.focus(); return; }
      closePopover();
      commit(row, p, { start: isoDay(s), end: en === null ? null : isoDay(en) });
    });
    openPopover(cell, form, { className: 'bt-popover' });
    sIn.focus();
  }

  function editCell(cell, row, p) {
    if (!canWrite()) return;
    const v = row.values[p.id];
    editing = true;
    pendingFocus = { rowId: row.id, propId: p.id, inPanel: !!panel?.el.contains(cell) };
    const done = () => { editing = false; render(); };
    switch (p.type) {
      case 'text': editText(cell, row, p, v, done); break;
      case 'number': case 'date': {
        const input = h('input', {
          class: 'input bt-input', type: p.type === 'text' ? 'text' : p.type, maxlength: p.type === 'text' ? '2000' : null,
          step: p.type === 'number' ? 'any' : null, 'aria-label': p.name,
        });
        input.value = v === undefined ? '' : String(v);
        let finished = false;
        const save = () => {
          if (finished) return;
          finished = true;
          const raw = input.value.trim();
          const next = raw === '' ? null : p.type === 'number' ? Number(raw) : raw;
          if (p.type === 'number' && next !== null && !Number.isFinite(next)) { done(); return; }
          if ((next ?? undefined) === v) done(); else commit(row, p, next);
        };
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); save(); }
          if (e.key === 'Escape') { e.preventDefault(); finished = true; done(); }
        });
        input.addEventListener('blur', save);
        cell.replaceChildren(input);
        input.focus();
        input.select?.();
        break;
      }
      case 'select': case 'status': {
        const sel = h('select', { class: 'input bt-input', 'aria-label': p.name },
          h('option', { value: '' }, '—'), p.options.map((o) => h('option', { value: o.id }, o.name)));
        sel.value = v ?? '';
        sel.addEventListener('change', () => commit(row, p, sel.value || null));
        sel.addEventListener('blur', () => setTimeout(() => { if (editing && document.activeElement !== sel) done(); }, 120));
        sel.addEventListener('keydown', (e) => { if (e.key === 'Escape') done(); });
        cell.replaceChildren(sel);
        sel.focus();
        break;
      }
      case 'multi_select': {
        const chosen = new Set(v ?? []);
        const list = h('div', { class: 'bt-pick' }, p.options.length ? p.options.map((o) => {
          const cb = h('input', { type: 'checkbox', id: `bt-${row.id}-${o.id}` });
          cb.checked = chosen.has(o.id);
          cb.addEventListener('change', () => { if (cb.checked) chosen.add(o.id); else chosen.delete(o.id); });
          return h('label', { class: 'menu-item', for: cb.id }, cb, badge(p, o.id));
        }) : h('p', { class: 'muted bt-pad' }, 'Aucune option. Ajoutez-en depuis le menu de la colonne.'));
        const pop = openPopover(cell, h('div', null, list, h('div', { class: 'bt-pop-foot' },
          h('button', { class: 'btn btn-primary btn-sm', onClick: () => { closePopover(); commit(row, p, chosen.size ? [...chosen] : null); } }, 'Appliquer'))));
        pop.querySelector('input')?.focus();
        break;
      }
      case 'person': {
        const q = h('input', { class: 'input', type: 'search', placeholder: 'Rechercher une personne', 'aria-label': 'Rechercher une personne', maxlength: '40' });
        const results = h('div', null);
        const run = debounce(async () => {
          try {
            const { items } = await api.get(`/pages/${id}/mentionable?q=${encodeURIComponent(q.value.trim())}`);
            results.replaceChildren(pickerList(items.map((u) => ({ value: u.id, label: u.name })), (uid) => { closePopover(); commit(row, p, uid); }, { none: 'Personne' }));
          } catch (err) { fail(err); }
        }, 200);
        q.addEventListener('input', run);
        openPopover(cell, h('div', { class: 'bt-pop' }, q, results));
        run();
        q.focus();
        break;
      }
      case 'page_link': {
        const q = h('input', { class: 'input', type: 'search', placeholder: 'Rechercher une page', 'aria-label': 'Rechercher une page', maxlength: '60' });
        const results = h('div', null);
        const run = debounce(async () => {
          const term = q.value.trim();
          try {
            const items = term ? (await api.get(`/search?q=${encodeURIComponent(term)}&limit=10`)).items.filter((x) => x.id !== id) : [];
            results.replaceChildren(pickerList(items.map((x) => ({ value: x.id, label: x.title || 'Sans titre' })), (pid) => { closePopover(); commit(row, p, pid); }, { none: 'Aucune page' }));
          } catch (err) { fail(err); }
        }, 250);
        q.addEventListener('input', run);
        openPopover(cell, h('div', { class: 'bt-pop' }, q, results));
        run();
        q.focus();
        break;
      }
      case 'url': case 'email': case 'phone': {
        const kind = { url: ['url', '2000', 'url'], email: ['email', '254', 'email'], phone: ['tel', '30', 'tel'] }[p.type];
        const input = h('input', { class: 'input bt-input', type: kind[0], maxlength: kind[1], inputmode: kind[2], autocomplete: 'off', spellcheck: 'false', 'aria-label': p.name });
        input.value = typeof v === 'string' ? v : '';
        let finished = false;
        const save = () => {
          if (finished) return;
          finished = true;
          let next = input.value.trim() || null;
          // Une adresse sans schéma (« exemple.fr/page ») reçoit https:// ; tout autre schéma est refusé.
          if (next && p.type === 'url' && !/^[a-z][a-z0-9+.-]*:/i.test(next)) next = `https://${next}`;
          const ok = next === null || (p.type === 'url' ? !!safeUrl(next) : p.type === 'email' ? !!safeEmail(next) : !!safePhone(next));
          if (!ok) {
            toast(p.type === 'url' ? 'Adresse web invalide : http ou https seulement, sans identifiants.' : p.type === 'email' ? 'Adresse de courriel invalide.' : 'Numéro invalide : chiffres, +, parenthèses, tirets, points et espaces (5 à 30 caractères).', { kind: 'error' });
            done();
            return;
          }
          if ((next ?? undefined) === v) done(); else commit(row, p, next);
        };
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); save(); }
          if (e.key === 'Escape') { e.preventDefault(); finished = true; done(); }
        });
        input.addEventListener('blur', save);
        cell.replaceChildren(input);
        input.focus();
        input.select?.();
        break;
      }
      case 'date_range': editRange(cell, row, p); break;
      case 'relation': editRelation(cell, row, p); break;
      default: break;
    }
    // Un menu fermé sans choix (clic ailleurs, Échap) ramène l'affichage normal.
    if (['multi_select', 'person', 'page_link', 'date_range'].includes(p.type)) {
      const watch = setInterval(() => { if (!document.querySelector('.popover:not([inert])')) { clearInterval(watch); if (editing) done(); } }, 200);
    }
  }

  /**
   * Cellule texte : zone de plusieurs lignes posée par-dessus la cellule. Entrée valide, Maj+Entrée passe à la ligne,
   * Échap annule ; quitter la zone enregistre.
   */
  function editText(cell, row, p, v, done) {
    const area = h('textarea', { class: 'input bt-input bt-textarea', maxlength: '2000', rows: '4', 'aria-label': `${p.name} (Entrée pour valider, Maj+Entrée pour aller à la ligne, Échap pour annuler)` });
    area.value = typeof v === 'string' ? v : '';
    let finished = false;
    const save = () => {
      if (finished) return;
      finished = true;
      const raw = area.value.replace(/\r\n?/g, '\n').trim();
      const next = raw === '' ? null : raw;
      if ((next ?? undefined) === v) done(); else commit(row, p, next);
    };
    area.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finished = true; done(); }
    });
    area.addEventListener('blur', save);
    cell.classList.add('bt-editing');
    cell.append(area);
    area.focus();
    area.select();
  }

  // Une colonne calculée (formule, cumul) ne se modifie pas ; une relation vers une base illisible non plus.
  const editable = (p) => canWrite() && !READ_ONLY_TYPES.has(p.type) && (p.type !== 'relation' || p.config?.targetTitle != null);
  const LINK_TYPES = new Set(['url', 'email', 'phone']);

  /** @param {any} row @param {any} p @param {any[] | null} [prefix] éléments placés avant la valeur (arborescence des sous-éléments) */
  function cellEl(row, p, prefix = null) {
    const v = row.values[p.id];
    const wrap = (td, ...inner) => { if (prefix) td.append(h('div', { class: 'bt-tree' }, prefix, inner)); else td.append(...inner.filter((x) => x != null)); return td; };
    if (p.type === 'checkbox') {
      const cb = h('input', { type: 'checkbox', 'aria-label': p.name, disabled: !canWrite() });
      cb.checked = v === true;
      cb.addEventListener('change', () => commit(row, p, cb.checked ? true : null));
      // Le libellé autour de la case agrandit sa zone de clic sur écran tactile (voir mobile.css).
      return wrap(h('td', { class: 'bt-cell bt-check' }), h('label', { class: 'bt-check-hit' }, cb));
    }
    const content = display(p, v);
    const td = h('td', { class: `bt-cell bt-t-${p.type}` });
    // Lien rempli : le lien et le bouton de modification sont deux éléments distincts (pas de lien dans un bouton).
    if (editable(p) && LINK_TYPES.has(p.type) && content) {
      return wrap(td, h('div', { class: 'bt-linkcell' }, content,
        h('button', { class: 'icon-btn bt-cell-btn bt-cell-edit', 'data-prop': p.id, 'aria-label': `Modifier ${p.name} (${v})`, title: `Modifier ${p.name}`, onClick: () => editCell(td, row, p) }, icon('pencil', 13))));
    }
    if (editable(p)) {
      const shownText = textOf(p, v);
      const btn = h('button', { class: 'bt-cell-btn', 'data-prop': p.id, 'aria-label': shownText ? `${shownText} (modifier ${p.name})` : `Modifier ${p.name}`, title: p.type === 'text' && shownText ? shownText : null, onClick: () => editCell(td, row, p) }, content ?? h('span', { class: 'bt-placeholder' }, ' '));
      return wrap(td, btn);
    }
    if (p.type === 'text' && typeof v === 'string' && v) td.title = v;
    return wrap(td, prefix ? h('span', { class: 'bt-tree-text' }, content ?? '') : content ?? '');
  }

  /** Première cellule d'une ligne : son contenu, puis le bouton « Ouvrir » (page de contenu de la ligne). */
  function withOpen(td, row) {
    td.classList.add('bt-has-open');
    td.replaceChildren(h('div', { class: 'bt-open-wrap' }, h('div', { class: 'bt-open-main' }, ...td.childNodes), openBtn(row)));
    return td;
  }

  /** Cellule « Bloqué par » (réglage Dépendances de la base). */
  function blockedCell(row) {
    const names = (row.blockedBy ?? []).map((b) => rowById(b)).filter(Boolean).map(titleOf);
    const content = names.length ? h('span', { class: 'bt-badges' }, names.map((n) => h('span', { class: 'bt-rel' }, n))) : null;
    const td = h('td', { class: 'bt-cell bt-t-blocked' });
    if (!canWrite()) { td.append(content ?? ''); return td; }
    td.append(h('button', {
      class: 'bt-cell-btn', 'data-prop': '__blocked', 'aria-label': names.length ? `Bloqué par ${names.join(', ')} (modifier)` : 'Modifier Bloqué par',
      onClick: () => editBlockers(td, row),
    }, content ?? h('span', { class: 'bt-placeholder' }, ' ')));
    return td;
  }

  // ---- Colonnes ----
  function propertyForm(existing) {
    const name = h('input', { class: 'input', maxlength: '60', 'aria-label': 'Nom de la colonne' });
    name.value = existing?.name ?? '';
    const type = h('select', { class: 'input', 'aria-label': 'Type', disabled: !!existing }, Object.entries(TYPE_LABELS).map(([k, l]) => h('option', { value: k }, l)));
    type.value = existing?.type ?? 'text';
    const formula = h('textarea', { id: 'bt-formula', class: 'input bt-formula-input', rows: '3', maxlength: '500', spellcheck: 'false', 'aria-describedby': 'bt-formula-help bt-formula-error', placeholder: 'prop("Prix") * prop("Quantité")' });
    formula.value = existing?.formula ?? '';
    const formulaHelp = h('p', { id: 'bt-formula-help', class: 'muted bt-formula-help' }, 'Lisez une colonne avec prop("Nom"). Opérateurs : + - * / % == != < > <= >= && || !. Fonctions : if, round, floor, ceil, abs, min, max, length, upper, lower, concat, contains, isEmpty, number, text, dateDiff, year, month, day, weekday (1 = lundi), dateAdd(date, jours), formatDate(date, "JJ/MM/AAAA"), listCount(prop("Étiquettes")), listHas(prop("Étiquettes"), "option"), regexTest(texte, motif), regexExtract(texte, motif), regexReplace(texte, motif, remplacement). Motifs simples : littéraux, ., [a-z], \\d \\w \\s, ^ $, |, ( ), * + ? ; le remplacement est littéral. Une plage de dates est lue par son début. Une cellule vide donne un résultat vide.');
    const errorEl = h('p', { id: 'bt-formula-error', class: 'notice warning', role: 'alert', hidden: true });
    const formulaBox = h('div', { class: 'field' }, h('label', { for: 'bt-formula' }, 'Formule'), formula, errorEl, formulaHelp);

    // Relation : base cible choisie à la création (elle ne change plus ensuite), relation double facultative.
    const bases = store.spaces.flatMap((sp) => store.pagesIn(sp.id)).filter((pg) => pg.kind === 'base')
      .sort((a, b) => (a.id === id ? -1 : b.id === id ? 1 : (a.title || '').localeCompare(b.title || '', 'fr')));
    if (!bases.some((b) => b.id === id)) bases.unshift({ id, title: data.page.title });
    const target = h('select', { id: 'bt-rel-target', class: 'input' }, bases.map((b) => h('option', { value: b.id }, b.id === id ? `${b.title || 'Sans titre'} (cette base)` : b.title || 'Sans titre')));
    const twoWay = h('input', { type: 'checkbox', id: 'bt-rel-two' });
    const relationBox = h('div', { class: 'stack' }, existing
      ? h('p', { class: 'muted' }, existing.type === 'relation' ? `Base liée : ${existing.config?.targetTitle ?? 'inaccessible pour vous'}. La base liée ne peut pas être changée.` : '')
      : [h('div', { class: 'field' }, h('label', { for: target.id }, 'Base liée'), target),
        h('label', { class: 'zip-check', for: twoWay.id }, twoWay, h('span', null, h('strong', null, 'Relation double'),
          h('span', { class: 'muted' }, 'Ajoute aussi une colonne dans la base liée, qui montre les liens dans l’autre sens. Il faut pouvoir modifier la base liée.')))]);

    // Cumul : relation de cette base, colonne de la base liée, calcul.
    const relations = props().filter((x) => x.type === 'relation' && x.id !== existing?.id);
    const rollRel = h('select', { id: 'bt-roll-rel', class: 'input' }, relations.map((x) => h('option', { value: x.id }, x.name)));
    const rollProp = h('select', { id: 'bt-roll-prop', class: 'input' });
    const rollFn = h('select', { id: 'bt-roll-fn', class: 'input' });
    const rollNote = h('p', { class: 'muted bt-formula-help', role: 'status' });
    let targetProps = [];
    const drawFns = () => {
      const tp = targetProps.find((x) => x.id === rollProp.value);
      const allowed = !tp ? ['count'] : tp.type === 'number' ? ['count', 'sum', 'avg', 'min', 'max'] : tp.type === 'checkbox' ? ['count', 'percent_checked'] : ['count'];
      const keep = allowed.includes(rollFn.value) ? rollFn.value : (allowed.includes(existing?.config?.fn) ? existing.config.fn : allowed[1] ?? 'count');
      rollFn.replaceChildren(...allowed.map((k) => h('option', { value: k }, ROLLUP_FNS[k])));
      rollFn.value = keep;
    };
    const loadTargetProps = async (first) => {
      const rel = propById(rollRel.value);
      targetProps = [];
      rollProp.replaceChildren(h('option', { value: '' }, 'Aucune (compter les liens)'));
      rollNote.textContent = '';
      if (rel) {
        try {
          const t = await targetBase(rel.config.targetId);
          targetProps = t.properties.filter((x) => x.type === 'number' || x.type === 'checkbox');
          rollProp.append(...targetProps.map((x) => h('option', { value: x.id }, `${x.name} (${TYPE_LABELS[x.type]})`)));
        } catch { rollNote.textContent = 'La base liée n’est pas lisible : seul le nombre de liens est possible.'; }
      }
      if (first && existing?.config?.targetPropertyId && targetProps.some((x) => x.id === existing.config.targetPropertyId)) rollProp.value = existing.config.targetPropertyId;
      drawFns();
    };
    rollRel.addEventListener('change', () => loadTargetProps(false));
    rollProp.addEventListener('change', drawFns);
    if (existing?.type === 'rollup' && relations.some((x) => x.id === existing.config?.relationId)) rollRel.value = existing.config.relationId;
    const rollupBox = h('div', { class: 'stack' }, relations.length
      ? [h('div', { class: 'field' }, h('label', { for: rollRel.id }, 'Relation'), rollRel),
        h('div', { class: 'field' }, h('label', { for: rollProp.id }, 'Colonne de la base liée'), rollProp),
        h('div', { class: 'field' }, h('label', { for: rollFn.id }, 'Calcul'), rollFn), rollNote,
        h('p', { class: 'muted bt-formula-help' }, 'Somme, moyenne, minimum et maximum portent sur une colonne Nombre ; le pourcentage, sur une Case à cocher. Seules les lignes que vous pouvez lire comptent.')]
      : h('p', { class: 'notice warning' }, 'Ajoutez d’abord une colonne Relation : un cumul calcule sur les lignes liées.'));
    // Identifiant unique : préfixe facultatif (8 lettres, chiffres ou tirets au plus) ; les numéros sont attribués par le serveur.
    const prefix = h('input', { id: 'bt-uid-prefix', class: 'input', maxlength: '8', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'bt-uid-help', placeholder: 'PRJ' });
    prefix.value = existing?.config?.prefix ?? '';
    const otherUid = props().some((x) => x.type === 'unique_id' && x.id !== existing?.id);
    const uidBox = h('div', { class: 'stack' }, otherUid && !existing
      ? h('p', { class: 'notice warning' }, 'Cette base a déjà une colonne Identifiant unique : une seule est permise.')
      : [h('div', { class: 'field' }, h('label', { for: prefix.id }, 'Préfixe (facultatif)'), prefix),
        h('p', { id: 'bt-uid-help', class: 'muted bt-formula-help' }, 'Lettres, chiffres ou tirets, 8 au plus. Chaque ligne reçoit un numéro qui ne change plus et n’est jamais réutilisé, même après suppression ; les lignes existantes sont numérotées dans l’ordre.')]);
    const READ_ONLY_NOTE = { created_time: 'Date de création de la ligne, tenue par le serveur.', updated_time: 'Date de la dernière modification de la ligne, tenue par le serveur.', created_by: 'Personne qui a créé la ligne, tenue par le serveur.', updated_by: 'Dernière personne qui a modifié la ligne, tenue par le serveur.' };
    const noteBox = h('p', { class: 'muted bt-formula-help', role: 'status' });
    const isRelation = () => type.value === 'relation';
    const isRollup = () => type.value === 'rollup';
    let rollupLoaded = false;
    const showLinked = () => {
      relationBox.hidden = !isRelation();
      rollupBox.hidden = !isRollup();
      uidBox.hidden = type.value !== 'unique_id';
      noteBox.textContent = READ_ONLY_NOTE[type.value] ?? '';
      if (isRollup() && !rollupLoaded && relations.length) { rollupLoaded = true; loadTargetProps(true); }
    };
    const optionsHost = h('div', { class: 'bt-options' });
    // Groupes explicites dès l'ouverture : une ancienne base (sans groupe enregistré) garde ceux déduits de la place des options.
    let opts = (existing?.options ?? []).map((o, i, all) => ({ ...o, ...(existing?.type === 'status' ? { group: optionGroup(all, i) } : {}) }));
    const hasOptions = () => ['select', 'multi_select', 'status'].includes(type.value);
    const isFormula = () => type.value === 'formula';
    const showFormula = () => { formulaBox.hidden = !isFormula(); };
    const drawOptions = () => {
      optionsHost.replaceChildren();
      if (!hasOptions()) return;
      optionsHost.append(h('div', { class: 'muted bt-opt-title' }, 'Options'));
      opts.forEach((o, i) => {
        const n = h('input', { class: 'input', maxlength: '40', 'aria-label': `Option ${i + 1}` });
        n.value = o.name;
        n.addEventListener('input', () => { o.name = n.value; });
        const c = h('select', { class: 'input bt-color', 'aria-label': `Couleur de l’option ${i + 1}` }, Object.entries(COLORS).map(([k, l]) => h('option', { value: k }, l)));
        c.value = o.color;
        c.addEventListener('change', () => { o.color = c.value; });
        // Statut : groupe de l'option (le groupe « Terminé » compte pour la progression et les tâches).
        const g = type.value === 'status' && h('select', { class: 'input bt-opt-group', 'aria-label': `Groupe de l’option ${i + 1}` },
          Object.entries(STATUS_GROUPS).map(([k, l]) => h('option', { value: k }, l)));
        if (g) { if (!STATUS_GROUPS[o.group]) o.group = i === opts.length - 1 ? 'done' : i === 0 ? 'todo' : 'doing'; g.value = o.group; g.addEventListener('change', () => { o.group = g.value; }); }
        optionsHost.append(h('div', { class: 'row bt-opt' }, h('span', { class: `bt-dot c-${o.color}` }), n, c, g,
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': `Retirer l’option ${i + 1}`, onClick: () => { opts.splice(i, 1); drawOptions(); } }, icon('x', 14))));
      });
      optionsHost.append(h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => { opts.push({ name: '', color: 'gray', group: 'doing' }); drawOptions(); } }, icon('plus', 14), 'Ajouter une option'));
    };
    type.addEventListener('change', () => { showFormula(); showLinked(); if (type.value === 'status' && !opts.length) opts = [{ name: 'À faire', color: 'gray', group: 'todo' }, { name: 'En cours', color: 'blue', group: 'doing' }, { name: 'Terminé', color: 'green', group: 'done' }]; drawOptions(); });
    drawOptions();
    showFormula();
    showLinked();
    const el = h('div', { class: 'stack' },
      h('label', { class: 'field' }, h('span', null, 'Nom'), name),
      h('label', { class: 'field' }, h('span', null, 'Type'), type),
      optionsHost, formulaBox, relationBox, rollupBox, uidBox, noteBox);
    const payload = () => ({
      name: name.value.trim(),
      ...(existing ? {} : { type: type.value }),
      ...(isFormula() ? { formula: formula.value.trim() } : {}),
      ...(isRelation() && !existing ? { config: { targetId: target.value, twoWay: twoWay.checked } } : {}),
      ...(isRollup() && relations.length ? { config: { relationId: rollRel.value, targetPropertyId: rollProp.value || null, fn: rollFn.value || 'count' } } : {}),
      // Préfixe : envoyé à la création, puis seulement s'il change.
      ...(type.value === 'unique_id' && (!existing || prefix.value.trim() !== (existing.config?.prefix ?? '')) ? { config: prefix.value.trim() ? { prefix: prefix.value.trim() } : {} } : {}),
      ...(hasOptions() ? { options: opts.filter((o) => o.name.trim()).map((o) => ({ ...(o.id ? { id: o.id } : {}), name: o.name.trim(), color: o.color, ...(type.value === 'status' && STATUS_GROUPS[o.group] ? { group: o.group } : {}) })) } : {}),
    });
    // Le message d'erreur s'affiche près du champ et est annoncé aux lecteurs d'écran ; le focus y revient.
    const showError = (msg) => { errorEl.textContent = msg; errorEl.hidden = false; if (isFormula()) formula.focus(); else toast(msg, { kind: 'error' }); };
    return { el, payload, focus: () => name.focus(), showError };
  }

  function openPropertyDialog(existing) {
    const f = propertyForm(existing);
    const m = openModal({
      title: existing ? 'Modifier la colonne' : 'Nouvelle colonne',
      body: f.el,
      actions: [{ label: 'Annuler' }, {
        label: existing ? 'Enregistrer' : 'Ajouter', primary: true,
        onClick: async () => {
          const payload = f.payload();
          if (!payload.name) { toast('Donnez un nom à la colonne', { kind: 'error' }); return false; }
          if (payload.type === 'rollup' && !payload.config) { toast('Ajoutez d’abord une colonne Relation', { kind: 'error' }); return false; }
          if (payload.type === 'unique_id' && props().some((x) => x.type === 'unique_id')) { toast('Une seule colonne Identifiant unique par base', { kind: 'error' }); return false; }
          const pre = /** @type {any} */ (payload).config?.prefix;
          if (pre && !/^[A-Za-z0-9-]{1,8}$/.test(pre)) { toast('Préfixe : 8 lettres, chiffres ou tirets au plus', { kind: 'error' }); return false; }
          try {
            if (existing) await api.patch(`/bases/${id}/properties/${existing.id}`, payload);
            else await api.post(`/bases/${id}/properties`, payload);
          } catch (err) { f.showError(err?.message || 'Une erreur est survenue'); return false; }
          await load(true);
        },
      }],
    });
    f.focus();
    return m;
  }

  function propertyMenu(anchor, p) {
    const c = /** @type {any} */ (config());
    const sorted = c.sort.find((s) => s.propertyId === p.id);
    const sortBy = (dir) => setConfig({ ...c, sort: [{ propertyId: p.id, dir }, ...c.sort.filter((s) => s.propertyId !== p.id)].slice(0, 3) });
    const sorts = [
      { label: 'Trier de A à Z', icon: 'chevrons', checked: sorted?.dir === 'asc', onClick: () => sortBy('asc') },
      { label: 'Trier de Z à A', icon: 'chevrons', checked: sorted?.dir === 'desc', onClick: () => sortBy('desc') },
    ];
    const layout = [
      { label: 'Retour à la ligne', icon: 'edit', checked: !!c.wrap?.includes(p.id), onClick: () => toggleWrap(p) },
      c.widths?.[p.id] && { label: 'Largeur par défaut', icon: 'width', onClick: () => setWidth(p, null) },
    ];
    // Bloc intégré : les colonnes se gèrent en pleine page, seuls le tri et l'affichage sont proposés ici.
    if (embedded) { openMenu(anchor, [...sorts, ...layout]); return; }
    openMenu(anchor, [
      ...sorts,
      ...layout,
      { label: 'Masquer la colonne', icon: 'eye', onClick: () => setConfig({ ...c, hidden: [...c.hidden, p.id] }) },
      canWrite() && { sep: true },
      canWrite() && { label: p.type === 'rollup' ? 'Renommer, modifier le calcul' : p.type === 'unique_id' ? 'Renommer, modifier le préfixe' : ['select', 'multi_select', 'status'].includes(p.type) ? 'Renommer, modifier les options' : p.type === 'formula' ? 'Renommer, modifier la formule' : 'Renommer', icon: 'pencil', onClick: () => openPropertyDialog(p) },
      canWrite() && {
        label: 'Supprimer la colonne', icon: 'trash', danger: true,
        onClick: async () => {
          if (!await confirmModal({ title: 'Supprimer la colonne', message: `La colonne « ${p.name} » et toutes ses valeurs seront supprimées.`, confirm: 'Supprimer', danger: true })) return;
          try { await api.del(`/bases/${id}/properties/${p.id}`); await load(true); } catch (err) { fail(err); }
        },
      },
    ]);
  }

  // ---- Lignes ----
  async function addRow(values = {}, parentId = null, templateId = null) {
    lastOwnWrite = Date.now();
    try {
      const res = await api.post(`/bases/${id}/rows`, { values, ...(parentId ? { parentId } : {}), ...(templateId ? { templateId } : {}) });
      const row = res?.row ?? res;
      data.rows.push(row);
      if (parentId) tree.collapsed.delete(parentId);
      const type = config().type;
      pendingFocus = { rowId: row.id, card: type === 'kanban' };
      render();
      if (type === 'table') body.querySelector(`tr[data-row="${row.id}"] .bt-cell-btn`)?.focus();
      else announce(type === 'kanban' ? 'Carte ajoutée' : parentId ? 'Sous-élément ajouté' : 'Ligne ajoutée');
      return row;
    } catch (err) { fail(err); return null; }
  }
  async function removeRow(row) {
    const kids = descendantsOf(data.rows, row.id).size;
    const message = kids ? `Cette ligne et ${plural(kids, 'sous-élément', 'sous-éléments')} seront supprimés définitivement.` : 'Cette ligne sera supprimée définitivement.';
    if (!await confirmModal({ title: 'Supprimer la ligne', message, confirm: 'Supprimer', danger: true })) return;
    try {
      await api.post(`/bases/${id}/rows/delete`, { ids: [row.id] });
      // Les sous-éléments partent avec la ligne ; les dépendances qui la visaient sont nettoyées par le serveur.
      if (kids || data.settings?.dependencies) await load(true);
      else { data.rows = data.rows.filter((r) => r.id !== row.id); render(); }
    } catch (err) { fail(err); await load(true); }
  }

  /** Choix de l'élément parent : toute ligne sauf elle-même et ses descendants. */
  function chooseParent(anchor, row) {
    const banned = descendantsOf(data.rows, row.id);
    banned.add(row.id);
    const q = h('input', { class: 'input', type: 'search', placeholder: 'Rechercher une ligne', 'aria-label': 'Rechercher l’élément parent', maxlength: '60' });
    const results = h('div', null);
    const draw = () => {
      const term = fold(q.value.trim());
      const items = data.rows.filter((r) => !banned.has(r.id) && (!term || fold(titleOf(r)).includes(term))).slice(0, PICK_SHOWN);
      results.replaceChildren(pickerList(items.map((r) => ({ value: r.id, label: titleOf(r) })), (pid) => {
        closePopover();
        if (pid) tree.collapsed.delete(pid);
        patchRow(row, { parentId: pid });
      }, { none: 'Premier niveau (aucun parent)' }));
    };
    q.addEventListener('input', draw);
    draw();
    openPopover(anchor, h('div', { class: 'bt-pop' }, q, results), { className: 'bt-popover' });
    q.focus();
  }

  /** Entrées « Monter » / « Descendre » d'un menu de ligne (absentes si la vue est triée). */
  function moveItems(row) {
    if (!canReorder()) return [];
    const sib = siblingsOf(row);
    const i = sib.findIndex((r) => r.id === row.id);
    return [
      { label: 'Monter', disabled: i <= 0, onClick: () => stepRow(row, -1) },
      { label: 'Descendre', disabled: i < 0 || i >= sib.length - 1, onClick: () => stepRow(row, 1) },
      { sep: true },
    ];
  }

  function rowMenu(anchor, row) {
    const subitems = !!data.settings?.subitems;
    openMenu(anchor, [
      subitems && { label: 'Ajouter un sous-élément', icon: 'plus', disabled: data.rows.length >= data.limits.rows, onClick: () => addRow({}, row.id) },
      subitems && { label: 'Placer sous un autre élément', icon: 'move', onClick: () => chooseParent(anchor, row) },
      subitems && row.parentId && { label: 'Remonter au premier niveau', icon: 'chevrons', onClick: () => patchRow(row, { parentId: null }) },
      subitems && { sep: true },
      ...moveItems(row),
      { label: 'Enregistrer comme modèle', icon: 'copy', disabled: templates().length >= templateCap(), onClick: () => saveAsTemplate(row) },
      { sep: true },
      { label: 'Supprimer la ligne', icon: 'trash', danger: true, onClick: () => removeRow(row) },
    ]);
  }

  // ---- Modèles de ligne : valeurs de départ d'une nouvelle ligne (sans colonne calculée, liée ni attribuée par le serveur) ----
  const templates = () => (Array.isArray(data.rowTemplates) ? data.rowTemplates : []);
  const templateCap = () => data.limits?.templates ?? MAX_TEMPLATES;
  /** Valeurs d'une ligne présentée, remises au format d'écriture (personne et page : identifiant). */
  function templateValues(row) {
    const out = {};
    for (const p of props()) {
      if (NO_TEMPLATE_TYPES.has(p.type)) continue;
      const v = row.values[p.id];
      if (v === undefined || v === null) continue;
      out[p.id] = (p.type === 'person' || p.type === 'page_link') && typeof v === 'object' ? v.id : v;
    }
    return out;
  }
  function templateName(initial, title, onSave) {
    const input = h('input', { class: 'input', maxlength: '60', 'aria-label': 'Nom du modèle' });
    input.value = initial;
    openModal({ title, body: input, actions: [{ label: 'Annuler' }, {
      label: 'Enregistrer', primary: true,
      onClick: async () => {
        const name = input.value.trim();
        if (!name) { toast('Donnez un nom au modèle', { kind: 'error' }); input.focus(); return false; }
        return onSave(name);
      },
    }] });
    input.focus();
    input.select();
  }
  function saveAsTemplate(row, after) {
    templateName(titleOf(row).slice(0, 60), 'Enregistrer comme modèle', async (name) => {
      lastOwnWrite = Date.now();
      try { await api.post(`/bases/${id}/row-templates`, { name, values: templateValues(row) }); } catch (err) { fail(err); return false; }
      await load(true);
      announce(`Modèle « ${name} » enregistré`);
      after?.();
    });
  }
  function templatesMenu(anchor) {
    const list = templates();
    const full = data.rows.length >= data.limits.rows;
    openMenu(anchor, [
      list.length ? { heading: 'Nouvelle ligne depuis un modèle' } : { heading: 'Aucun modèle' },
      ...list.map((t) => ({ label: t.name, icon: 'plus', disabled: full, onClick: () => addRow({}, null, t.id) })),
      { sep: true },
      { label: 'Gérer les modèles', icon: 'settings', onClick: () => manageTemplates() },
    ]);
  }
  /** Gestion : créer depuis une ligne existante, renommer, supprimer. */
  function manageTemplates() {
    const host = h('div', { class: 'stack bt-templates' });
    const rowSel = h('select', { id: 'bt-tpl-row', class: 'input' });
    const draw = () => {
      const list = templates();
      const rowsList = data.rows.slice(0, PICK_SHOWN);
      rowSel.replaceChildren(...rowsList.map((r) => h('option', { value: r.id }, titleOf(r))));
      put(host,
        list.length ? h('ul', { class: 'bt-tpl-list', 'aria-label': 'Modèles de ligne' }, list.map((t) => h('li', { class: 'bt-tpl' },
          h('span', { class: 'bt-tpl-name' }, t.name),
          h('button', { class: 'btn btn-ghost btn-sm', type: 'button', 'aria-label': `Renommer le modèle ${t.name}`, onClick: () => templateName(t.name, 'Renommer le modèle', async (name) => {
            try { await api.patch(`/bases/${id}/row-templates/${t.id}`, { name }); } catch (err) { fail(err); return false; }
            await load(true);
            draw();
          }) }, icon('pencil', 14), 'Renommer'),
          h('button', { class: 'btn btn-ghost btn-sm danger', type: 'button', 'aria-label': `Supprimer le modèle ${t.name}`, onClick: async () => {
            try { await api.del(`/bases/${id}/row-templates/${t.id}`); } catch (err) { fail(err); return; }
            await load(true);
            announce(`Modèle « ${t.name} » supprimé`);
            draw();
            /** @type {HTMLElement | null} */ (host.querySelector('button, select'))?.focus();
          } }, icon('trash', 14), 'Supprimer'))))
          : h('p', { class: 'muted' }, 'Aucun modèle pour le moment.'),
        rowsList.length && list.length < templateCap()
          ? h('div', { class: 'row bt-tpl-new' },
            h('div', { class: 'field' }, h('label', { for: rowSel.id }, 'Créer un modèle depuis la ligne'), rowSel),
            h('button', { class: 'btn btn-primary btn-sm', type: 'button', onClick: () => { const r = rowById(rowSel.value); if (r) saveAsTemplate(r, draw); } }, 'Créer'))
          : h('p', { class: 'muted' }, list.length >= templateCap() ? `Au plus ${templateCap()} modèles par base.` : 'Ajoutez une ligne pour en faire un modèle.'),
        h('p', { class: 'muted bt-formula-help' }, 'Un modèle reprend les valeurs de la ligne, sauf les formules, cumuls, relations, identifiants et colonnes tenues par le serveur. Il s’applique avec le bouton « Modèles de ligne » à côté de « Nouvelle ligne ».'));
    };
    draw();
    openModal({ title: 'Modèles de ligne', body: host, actions: [{ label: 'Fermer' }] });
    /** @type {HTMLElement | null} */ (host.querySelector('button, select'))?.focus();
  }

  // ---- Réglages de la base : sous-éléments, dépendances, colonnes de la chronologie ----
  function openSettings() {
    const st = data.settings ?? {};
    const dates = props().filter((p) => p.type === 'date');
    // Début : une colonne Date ou une Plage de dates (qui porte alors aussi la fin).
    const starts = props().filter(isDateCol);
    const sub = h('input', { type: 'checkbox', id: 'bt-set-sub' });
    sub.checked = !!st.subitems;
    const dep = h('input', { type: 'checkbox', id: 'bt-set-dep' });
    dep.checked = !!st.dependencies;
    const start = h('select', { id: 'bt-set-start', class: 'input' }, h('option', { value: '' }, 'Aucune'), starts.map((p) => h('option', { value: p.id }, p.type === 'date_range' ? `${p.name} (plage)` : p.name)));
    start.value = starts.some((p) => p.id === st.startPropertyId) ? st.startPropertyId : '';
    const end = h('select', { id: 'bt-set-end', class: 'input', 'aria-describedby': 'bt-set-end-help' }, h('option', { value: '' }, 'Aucune (barre d’un jour)'), dates.map((p) => h('option', { value: p.id }, p.name)));
    end.value = dates.some((p) => p.id === st.endPropertyId) ? st.endPropertyId : '';
    const endHelp = h('p', { id: 'bt-set-end-help', class: 'muted bt-formula-help' });
    const syncEnd = () => {
      const range = propById(start.value)?.type === 'date_range';
      if (range) end.value = '';
      end.disabled = range;
      endHelp.textContent = range ? 'Une plage de dates porte déjà sa fin.' : '';
    };
    start.addEventListener('change', syncEnd);
    syncEnd();
    const err = h('p', { class: 'notice warning', role: 'alert', hidden: true });
    const check = (cb, title, text) => h('label', { class: 'zip-check', for: cb.id }, cb, h('span', null, h('strong', null, title), h('span', { class: 'muted' }, text)));
    openModal({
      title: 'Réglages de la base',
      body: h('div', { class: 'stack' },
        check(sub, 'Sous-éléments', 'Une ligne peut contenir d’autres lignes, affichées en retrait (quatre niveaux au plus). Supprimer une ligne supprime ses sous-éléments.'),
        check(dep, 'Dépendances', 'Colonne « Bloqué par » : une ligne bloquée commence au plus tôt le lendemain de la fin de ce qui la bloque ; elle est décalée automatiquement.'),
        h('div', { class: 'field' }, h('label', { for: start.id }, 'Colonne de début (chronologie)'), start),
        h('div', { class: 'field' }, h('label', { for: end.id }, 'Colonne de fin (chronologie)'), end, endHelp),
        !starts.length && h('p', { class: 'muted' }, 'Ajoutez une colonne Date ou Plage de dates pour utiliser la chronologie.'),
        err),
      actions: [{ label: 'Annuler' }, {
        label: 'Enregistrer', primary: true,
        onClick: async () => {
          if (end.value && !start.value) { err.textContent = 'Choisissez une colonne de début avant une colonne de fin.'; err.hidden = false; start.focus(); return false; }
          if (end.value && end.value === start.value) { err.textContent = 'Les colonnes de début et de fin doivent être différentes.'; err.hidden = false; end.focus(); return false; }
          try {
            await api.patch(`/bases/${id}/settings`, { subitems: sub.checked, dependencies: dep.checked, startPropertyId: start.value || null, endPropertyId: end.value || null });
          } catch (e) { err.textContent = e?.message || 'Une erreur est survenue'; err.hidden = false; return false; }
          await load(true);
        },
      }],
    });
    sub.focus();
  }

  // ---- Barre d'outils : vues, filtres, tri, colonnes ----
  function filterPopover(anchor) {
    const host = h('div', { class: 'bt-pop bt-filters' });
    const draw = () => {
      const c = config();
      put(host,
        c.filters.length ? null : h('p', { class: 'muted bt-pad' }, 'Aucun filtre.'),
        c.filters.map((f, i) => {
          const p = propById(f.propertyId);
          const col = h('select', { class: 'input', 'aria-label': 'Colonne' }, props().map((x) => h('option', { value: x.id }, x.name)));
          col.value = f.propertyId;
          const ops = OPERATORS[opKind(p.type)];
          const op = h('select', { class: 'input', 'aria-label': 'Condition' }, ops.map(([k, l]) => h('option', { value: k }, l)));
          op.value = f.op;
          const update = (patch) => { const next = c.filters.map((x, j) => (j === i ? { ...x, ...patch } : x)); setConfig({ ...c, filters: next }); draw(); };
          col.addEventListener('change', () => { const np = propById(col.value); update({ propertyId: np.id, op: OPERATORS[opKind(np.type)][0][0], value: null }); });
          op.addEventListener('change', () => update({ op: op.value }));
          let valueEl = null;
          if (f.op !== 'empty' && f.op !== 'notempty') {
            if (p.type === 'checkbox') {
              valueEl = h('select', { class: 'input', 'aria-label': 'Valeur' }, h('option', { value: 'true' }, 'coché'), h('option', { value: 'false' }, 'non coché'));
              valueEl.value = String(f.value === true);
              valueEl.addEventListener('change', () => update({ value: valueEl.value === 'true' }));
            } else if (['select', 'status', 'multi_select'].includes(p.type)) {
              valueEl = h('select', { class: 'input', 'aria-label': 'Valeur' }, p.options.map((o) => h('option', { value: o.id }, o.name)));
              valueEl.value = f.value ?? p.options[0]?.id ?? '';
              if (f.value == null && p.options[0]) queueMicrotask(() => update({ value: p.options[0].id }));
              valueEl.addEventListener('change', () => update({ value: valueEl.value }));
            } else {
              valueEl = h('input', { class: 'input', type: p.type === 'number' ? 'number' : DATE_FILTER_TYPES.has(p.type) ? 'date' : 'text', maxlength: '200', 'aria-label': 'Valeur', step: p.type === 'number' ? 'any' : null });
              valueEl.value = f.value ?? '';
              valueEl.addEventListener('change', () => update({ value: p.type === 'number' ? (valueEl.value === '' ? null : Number(valueEl.value)) : valueEl.value }));
            }
          }
          return h('div', { class: 'row bt-filter' }, col, op, valueEl,
            h('button', { class: 'icon-btn', 'aria-label': 'Retirer le filtre', onClick: () => { setConfig({ ...c, filters: c.filters.filter((_, j) => j !== i) }); draw(); } }, icon('x', 14)));
        }),
        h('div', { class: 'bt-pop-foot' }, h('button', {
          class: 'btn btn-ghost btn-sm', disabled: c.filters.length >= 10,
          onClick: () => { const p = props()[0]; setConfig({ ...c, filters: [...c.filters, { propertyId: p.id, op: OPERATORS[opKind(p.type)][0][0], value: ['select', 'status', 'multi_select'].includes(p.type) ? p.options[0]?.id ?? null : p.type === 'checkbox' ? true : '' }] }); draw(); },
        }, icon('plus', 14), 'Ajouter un filtre')));
    };
    draw();
    openPopover(anchor, host, { className: 'bt-popover' });
  }

  function sortPopover(anchor) {
    const host = h('div', { class: 'bt-pop bt-filters' });
    const draw = () => {
      const c = config();
      put(host,
        c.sort.length ? null : h('p', { class: 'muted bt-pad' }, 'Aucun tri.'),
        c.sort.map((s, i) => {
          const col = h('select', { class: 'input', 'aria-label': 'Colonne' }, props().map((x) => h('option', { value: x.id }, x.name)));
          col.value = s.propertyId;
          const dir = h('select', { class: 'input', 'aria-label': 'Sens' }, h('option', { value: 'asc' }, 'croissant'), h('option', { value: 'desc' }, 'décroissant'));
          dir.value = s.dir;
          const update = (patch) => { setConfig({ ...c, sort: c.sort.map((x, j) => (j === i ? { ...x, ...patch } : x)) }); draw(); };
          col.addEventListener('change', () => update({ propertyId: col.value }));
          dir.addEventListener('change', () => update({ dir: dir.value }));
          return h('div', { class: 'row bt-filter' }, col, dir,
            h('button', { class: 'icon-btn', 'aria-label': 'Retirer le tri', onClick: () => { setConfig({ ...c, sort: c.sort.filter((_, j) => j !== i) }); draw(); } }, icon('x', 14)));
        }),
        h('div', { class: 'bt-pop-foot' }, h('button', {
          class: 'btn btn-ghost btn-sm', disabled: c.sort.length >= 3,
          onClick: () => { const used = new Set(c.sort.map((s) => s.propertyId)); const p = props().find((x) => !used.has(x.id)) ?? props()[0]; setConfig({ ...c, sort: [...c.sort, { propertyId: p.id, dir: 'asc' }] }); draw(); },
        }, icon('plus', 14), 'Ajouter un tri')));
    };
    draw();
    openPopover(anchor, host, { className: 'bt-popover' });
  }

  function columnsPopover(anchor) {
    const c = config();
    const host = h('div', { class: 'bt-pick' }, props().map((p) => {
      const cb = h('input', { type: 'checkbox', id: `bt-col-${p.id}` });
      cb.checked = !c.hidden.includes(p.id);
      cb.addEventListener('change', () => { const cur = config(); setConfig({ ...cur, hidden: cb.checked ? cur.hidden.filter((x) => x !== p.id) : [...cur.hidden, p.id] }); });
      return h('label', { class: 'menu-item', for: cb.id }, cb, h('span', { class: 'menu-label' }, p.name));
    }));
    openPopover(anchor, host, { className: 'bt-popover' });
  }

  function viewTabs() {
    return h('div', { class: 'bt-views' }, h('div', { class: 'bt-tabs', role: 'tablist', 'aria-label': 'Vues' }, data.views.map((v) => {
      const active = v.id === view().id;
      return h('button', {
        class: `bt-view${active ? ' active' : ''}`, role: 'tab', 'aria-selected': String(active),
        // Bloc intégré : changer d'onglet est un état local (le document de la page n'est pas modifié).
        onClick: (e) => { if (active && canWrite() && !embedded) viewMenu(e.currentTarget, v); else { activeView = v.id; shown = pageSize; render(); } },
      }, v.name, active && canWrite() && !embedded && icon('chevron', 12));
    })), canWrite() && !embedded && data.views.length < 10 && h('button', {
      class: 'icon-btn', 'aria-label': 'Nouvelle vue', title: 'Nouvelle vue',
      onClick: (e) => {
        const groupable = props().find((p) => p.type === 'status' || p.type === 'select');
        const dated = props().find(isDateCol);
        const chartable = props().some((p) => CHART_GROUP_TYPES.has(p.type));
        const create = async (name, config) => {
          try { const v = await api.post(`/bases/${id}/views`, { name, config }); activeView = v.id; await load(true); } catch (err) { fail(err); }
        };
        openMenu(e.currentTarget, [
          { label: 'Nouveau tableau', icon: 'table', onClick: () => create(`Vue ${data.views.length + 1}`, { type: 'table', sort: [], filters: [], hidden: [] }) },
          { label: groupable ? 'Nouveau Kanban' : 'Kanban : ajoutez une colonne Statut ou Sélection', icon: 'layers', disabled: !groupable, onClick: () => create('Kanban', { type: 'kanban', groupBy: groupable.id, sort: [], filters: [], hidden: [] }) },
          {
            label: dated ? 'Nouvelle chronologie' : 'Chronologie : ajoutez une colonne Date', icon: 'calendar', disabled: !dated,
            onClick: async () => {
              // Sans colonne de début réglée, la première colonne Date de la base sert de début.
              if (!propById(data.settings?.startPropertyId)) {
                try { await api.patch(`/bases/${id}/settings`, { startPropertyId: dated.id }); } catch (err) { fail(err); return; }
              }
              create('Chronologie', { type: 'timeline', scale: 'week', sort: [], filters: [], hidden: [] });
            },
          },
          { label: dated ? 'Nouveau calendrier' : 'Calendrier : ajoutez une colonne Date', icon: 'calendar', disabled: !dated, onClick: () => create('Calendrier', { type: 'calendar', mode: 'month', sort: [], filters: [], hidden: [] }) },
          {
            label: chartable ? 'Nouveau graphique' : 'Graphique : ajoutez une colonne à regrouper', icon: 'layers', disabled: !chartable,
            onClick: () => openChartWizard({ properties: props(), config: null, onSave: (cfg) => create('Graphique', { ...cfg, sort: [], filters: [], hidden: [] }) }),
          },
        ]);
      },
    }, icon('plus', 15)));
  }

  function viewMenu(anchor, v) {
    openMenu(anchor, [
      {
        label: 'Renommer la vue', icon: 'pencil',
        onClick: () => {
          const input = h('input', { class: 'input', maxlength: '60', 'aria-label': 'Nom de la vue' });
          input.value = v.name;
          openModal({ title: 'Renommer la vue', body: input, actions: [{ label: 'Annuler' }, {
            label: 'Enregistrer', primary: true,
            onClick: async () => { const name = input.value.trim(); if (!name) return false; try { await api.patch(`/bases/${id}/views/${v.id}`, { name }); await load(true); } catch (err) { fail(err); return false; } },
          }] });
          input.focus();
        },
      },
      data.views.length > 1 && {
        label: 'Supprimer la vue', icon: 'trash', danger: true,
        onClick: async () => { try { await api.del(`/bases/${id}/views/${v.id}`); await load(true); } catch (err) { fail(err); } },
      },
    ]);
  }

  // ---- Progression : lignes terminées (option du groupe « terminé » du statut, ou case cochée), recalculée après chaque écriture ----
  function progressEl() {
    const pr = data.progress;
    if (!pr) return null;
    const p = propById(pr.propertyId);
    let done = pr.done;
    let total = pr.total;
    if (p && (p.type === 'status' || p.type === 'checkbox')) {
      const doneIds = doneOptionIds(p);
      total = data.rows.length;
      done = data.rows.filter((r) => (p.type === 'status' ? doneIds.includes(r.values[p.id]) : r.values[p.id] === true)).length;
    }
    if (!total) return null;
    const pct = Math.round((done / total) * 100);
    const label = `${done} sur ${total} terminées`;
    return h('div', { class: 'bt-progress' },
      h('div', { class: 'bt-progress-bar', role: 'progressbar', 'aria-label': label, 'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': String(done), 'aria-valuetext': `${label} (${pct} %)` },
        h('span', { class: 'bt-progress-fill', style: { width: `${pct}%` } })),
      h('span', { class: 'bt-progress-text', 'aria-hidden': 'true' }, `${label} (${pct} %)`));
  }

  // ---- Débordement horizontal (tableau, Kanban) : classes sur le cadre, qui dessine une ombre sur le bord où il reste à voir ----
  let watched = null;
  const overflowObs = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (watched) paintOverflow(watched); }) : null;
  function paintOverflow(el) {
    const frame = el.parentElement;
    if (!frame) return;
    const max = el.scrollWidth - el.clientWidth;
    const over = max > 1;
    frame.classList.toggle('overflowing', over);
    frame.classList.toggle('more-left', over && el.scrollLeft > 1);
    frame.classList.toggle('more-right', over && el.scrollLeft < max - 1);
  }
  function watchOverflow(el) {
    overflowObs?.disconnect();
    watched = el;
    if (!el) return;
    el.addEventListener('scroll', () => paintOverflow(el), { passive: true });
    overflowObs?.observe(el);
    if (el.firstElementChild) overflowObs?.observe(el.firstElementChild);
    paintOverflow(el);
  }
  /** Écran étroit : mêmes conditions que la règle CSS qui masque les boutons de la barre d'outils. */
  const narrow = () => window.matchMedia('(max-width: 640px)').matches;
  /** Téléchargement depuis le menu « Plus ». */
  const download = (href) => { const a = h('a', { href, download: '', hidden: true }); document.body.append(a); a.click(); a.remove(); };

  // ---- Largeur des colonnes et retour à la ligne (tableau, par vue) ----
  /**
   * Largeur réglée d'une colonne, appliquée par propriété DOM (CSSOM : permis par la CSP, aucun attribut style écrit).
   * @param {HTMLElement} cell @param {any} p @param {any} c
   */
  function colLayout(cell, p, c) {
    const w = c.widths?.[p.id];
    if (w) { cell.style.width = `${w}px`; cell.style.minWidth = `${w}px`; cell.style.maxWidth = `${w}px`; }
    if (c.wrap?.includes(p.id)) cell.classList.add('bt-wrapped');
    return cell;
  }
  const colWidth = (th) => Math.round(th.getBoundingClientRect().width);
  const setValueNow = (r, w) => { r.setAttribute('aria-valuenow', String(w)); r.setAttribute('aria-valuetext', `${w} pixels`); };
  const clampW = (w) => Math.min(MAX_COL_W, Math.max(MIN_COL_W, Math.round(w)));
  function setWidth(p, w) {
    const c = /** @type {any} */ (config());
    const widths = { ...(c.widths ?? {}) };
    if (w == null) delete widths[p.id]; else widths[p.id] = clampW(w);
    const { widths: _old, ...rest } = c;
    setConfig(Object.keys(widths).length ? { ...rest, widths } : rest);
  }
  function toggleWrap(p) {
    const c = /** @type {any} */ (config());
    const wrap = c.wrap?.includes(p.id) ? c.wrap.filter((x) => x !== p.id) : [...(c.wrap ?? []), p.id];
    const { wrap: _old, ...rest } = c;
    setConfig(wrap.length ? { ...rest, wrap } : rest);
  }
  /** Poignée sur le bord droit de l'en-tête : glisser (souris, doigt) ou flèches gauche et droite (Maj : pas plus grand). */
  /** @param {any} p */
  function resizeHandle(p) {
    const handle = h('span', {
      class: 'bt-resize', role: 'separator', tabindex: '0', 'aria-orientation': 'vertical', 'data-focus-key': `resize-${p.id}`,
      'aria-label': `Largeur de la colonne ${p.name}`, 'aria-valuemin': String(MIN_COL_W), 'aria-valuemax': String(MAX_COL_W),
      title: 'Glisser pour changer la largeur, double-clic pour revenir à la largeur par défaut',
    });
    handle.addEventListener('keydown', (e) => {
      const th = /** @type {HTMLElement} */ (handle.closest('th'));
      const step = e.shiftKey ? COL_STEP * 5 : COL_STEP;
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); setWidth(p, colWidth(th) + (e.key === 'ArrowRight' ? step : -step)); }
      else if (e.key === 'Home') { e.preventDefault(); setWidth(p, null); }
    });
    handle.addEventListener('dblclick', () => setWidth(p, null));
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const th = /** @type {HTMLTableCellElement} */ (handle.closest('th'));
      const index = th.cellIndex;
      const start = e.clientX;
      const from = colWidth(th);
      let w = from;
      handle.setPointerCapture(e.pointerId);
      handle.classList.add('active');
      // Pendant le glissement : largeur appliquée en direct à l'en-tête et aux cellules de la colonne, enregistrée au lâcher.
      const cells = () => [th, ...[...(th.closest('table')?.tBodies[0]?.rows ?? [])].map((r) => /** @type {HTMLElement} */ (r.cells[index])).filter(Boolean)];
      const move = (ev) => {
        w = clampW(from + ev.clientX - start);
        for (const cell of cells()) { cell.style.width = `${w}px`; cell.style.minWidth = `${w}px`; cell.style.maxWidth = `${w}px`; }
        setValueNow(handle, w);
      };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
        handle.classList.remove('active');
        if (w !== from) setWidth(p, w);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    });
    return handle;
  }

  // ---- Ordre manuel des lignes du tableau : poignée à glisser (souris) ; au clavier, « Monter » / « Descendre » du menu de ligne ----
  /** Poignée de glisser d'une ligne : décorative pour les lecteurs d'écran (le clavier passe par le menu de la ligne). */
  function rowHandle(row) {
    const el = h('span', { class: 'bt-row-drag', draggable: 'true', title: 'Glisser pour déplacer la ligne', 'aria-hidden': 'true' }, icon('grip', 14));
    el.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData(ROW_TYPE, JSON.stringify({ baseId: id, rowId: row.id }));
      e.dataTransfer.effectAllowed = 'move';
      el.closest('tr')?.classList.add('dragging');
    });
    el.addEventListener('dragend', () => el.closest('tr')?.classList.remove('dragging'));
    return el;
  }
  /** Dépôt d'une ligne : indicateur au-dessus ou au-dessous de la ligne survolée (seulement une ligne sœur, même parent). */
  function rowDropZone(tbody) {
    let mark = null;
    const clear = () => { mark?.classList.remove('bt-drop-before', 'bt-drop-after'); mark = null; };
    const spot = (e) => {
      const tr = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest?.('tr[data-row]'));
      const target = tr && rowById(tr.dataset.row);
      if (!tr || !target) return null;
      const r = tr.getBoundingClientRect();
      return { tr, target, before: e.clientY < r.top + r.height / 2 };
    };
    tbody.addEventListener('dragover', (e) => {
      if (!e.dataTransfer.types.includes(ROW_TYPE)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const s = spot(e);
      clear();
      if (!s) return;
      mark = s.tr;
      mark.classList.add(s.before ? 'bt-drop-before' : 'bt-drop-after');
    });
    tbody.addEventListener('dragleave', (e) => { if (!tbody.contains(/** @type {Node | null} */ (e.relatedTarget))) clear(); });
    tbody.addEventListener('drop', (e) => {
      clear();
      if (!e.dataTransfer.types.includes(ROW_TYPE)) return;
      e.preventDefault();
      let drag = null;
      try { drag = JSON.parse(e.dataTransfer.getData(ROW_TYPE)); } catch { /* donnée étrangère */ }
      const row = drag?.baseId === id ? rowById(drag.rowId) : null;
      const s = spot(e);
      if (!row || !s || s.target.id === row.id) return;
      // Sous-éléments : l'ordre ne change qu'entre lignes sœurs, jamais le parent.
      if (data.settings?.subitems && (s.target.parentId ?? null) !== (row.parentId ?? null)) { toast('Déposez la ligne parmi ses lignes sœurs (même parent)'); return; }
      reorder(row, s.target, s.before);
    });
  }

  // ---- Rendu ----
  /** Kanban (voir board.js) avec l'état et les actions de cette vue. */
  const board = (c, rows) => boardEl({
    baseId: id, data, rows, config: c, canWrite: canWrite(), laneShown, pageSize,
    display, openBtn, editCell, commit, announce, canReorder: canReorder(), reorder,
    focusMore: (rowId) => { pendingFocus = { rowId, more: true }; }, rowButtons, runButton, removeRow, addRow,
    focusCard: (rowId) => { pendingFocus = { rowId, card: true }; },
    focusLane: (key) => { pendingFocus = { lane: key }; },
    saveOptions, setConfig,
    rerender: () => render(),
  });
  /** Options de la colonne de rangement modifiées depuis le Kanban (renommer, couleur, groupe, ordre, ajout, suppression). */
  async function saveOptions(p, options, message) {
    lastOwnWrite = Date.now();
    try { await api.patch(`/bases/${id}/properties/${p.id}`, { options }); } catch (err) { pendingFocus = null; fail(err); await load(true); return false; }
    announce(message);
    await load(true);
    return true;
  }
  const viewCtx = { properties: props, config, setConfig };

  function render() {
    if (destroyed || !data) return;
    const c = config();
    const cols = props().filter((p) => !c.hidden.includes(p.id));
    const rows = visibleRows();
    const page = data.page;
    if (crumbsEl) crumbsEl.replaceChildren(...crumbsFor({ ...page, ...(store.page(id) ?? {}) }));

    const filtersOn = c.filters.length;
    const subitems = !!data.settings?.subitems;
    const deps = !!data.settings?.dependencies;
    const head = h('thead', null, h('tr', null,
      cols.map((p) => colLayout(h('th', { scope: 'col', class: `bt-th bt-t-${p.type}` },
        h('button', { class: 'bt-th-btn', title: `${p.name} (${TYPE_LABELS[p.type]})`, onClick: (e) => propertyMenu(e.currentTarget, p) },
          h('span', { class: 'bt-th-name' }, p.name),
          c.sort.some((s) => s.propertyId === p.id) && h('span', { class: 'bt-sort', 'aria-hidden': 'true' }, c.sort.find((s) => s.propertyId === p.id).dir === 'asc' ? '↑' : '↓')),
        c.type === 'table' && resizeHandle(p)), p, c)),
      deps && h('th', { scope: 'col', class: 'bt-th bt-t-blocked' }, h('span', { class: 'bt-th-btn' }, h('span', { class: 'bt-th-name' }, 'Bloqué par'))),
      rowButtons().length > 0 && h('th', { scope: 'col', class: 'bt-th bt-t-buttons' }, h('span', { class: 'bt-th-btn' }, h('span', { class: 'bt-th-name' }, 'Boutons'))),
      canWrite() && !embedded && h('th', { scope: 'col', class: 'bt-th bt-add-col' }, h('button', {
        class: 'icon-btn', 'aria-label': 'Ajouter une colonne', title: 'Ajouter une colonne', disabled: props().length >= data.limits.properties,
        onClick: () => openPropertyDialog(null),
      }, icon('plus', 15))),
      canWrite() && h('th', { scope: 'col', class: 'bt-th bt-row-actions-th' }, h('span', { class: 'sr-only' }, 'Actions'))));

    // Sous-éléments : arborescence (retrait, repli) ; sinon une ligne par niveau 1.
    const lines = subitems ? flattenTree(rows, tree.collapsed) : rows.map((row) => ({ row, level: 1, parent: null, childCount: 0 }));
    const treePrefix = (l) => {
      if (!subitems) return null;
      const open = !tree.collapsed.has(l.row.id);
      const title = titleOf(l.row);
      return [
        l.level > 1 && h('span', { class: 'bt-indent', style: { width: `${(l.level - 1) * 18}px` } }),
        l.childCount ? h('button', {
          class: `icon-btn bt-toggle${open ? ' open' : ''}`, 'aria-expanded': String(open), 'data-focus-key': `toggle-${l.row.id}`,
          'aria-label': `${open ? 'Replier' : 'Déplier'} les sous-éléments de ${title} (${l.childCount})`,
          onClick: () => { if (open) tree.collapsed.add(l.row.id); else tree.collapsed.delete(l.row.id); render(); },
        }, icon('chevron', 13)) : h('span', { class: 'bt-toggle-space' }),
        l.level > 1 && h('span', { class: 'sr-only' }, `Sous-élément de ${titleOf(l.parent)} : `),
      ];
    };
    const shownRows = lines.slice(0, shown);
    const reorderOn = canReorder();
    const tbody = h('tbody', null, shownRows.map((l) => h('tr', { 'data-row': l.row.id },
      cols.map((p, i) => colLayout(i === 0 ? withOpen(cellEl(l.row, p, treePrefix(l)), l.row) : cellEl(l.row, p), p, c)),
      deps && blockedCell(l.row),
      rowButtons().length > 0 && h('td', { class: 'bt-cell bt-t-buttons' }, buttonsEl(l.row)),
      canWrite() && h('td', { class: 'bt-cell bt-row-more' }, reorderOn && rowHandle(l.row), h('button', {
        class: 'icon-btn bt-row-menu-btn', 'aria-label': `Actions de la ligne ${titleOf(l.row)}`, title: subitems ? 'Sous-éléments, modèle' : 'Enregistrer comme modèle', onClick: (e) => rowMenu(e.currentTarget, l.row),
      }, icon('more', 14))),
      canWrite() && h('td', { class: 'bt-cell bt-row-actions' }, h('button', { class: 'icon-btn', 'aria-label': 'Supprimer la ligne', title: 'Supprimer la ligne', onClick: () => removeRow(l.row) }, icon('trash', 14))))));

    if (reorderOn) rowDropZone(tbody);

    // Bloc intégré : calendrier, chronologie et graphique en lecture seule (réglages gardés en mémoire, pas d'écriture).
    const viewWrite = canWrite() && !embedded;
    const viewSet = embedded ? setLocalConfig : setConfig;
    const tableName = embedded ? `Lignes de la base ${store.page(id)?.title ?? page.title ?? ''}`.trim() : 'Lignes de la base';
    const mainEl = c.type === 'kanban' ? board(c, rows)
      : c.type === 'timeline' ? timelineEl({ data, rows, config: c, canWrite: viewWrite, titleOf, state: tree, patchRow, setConfig: viewSet, openSettings: embedded ? () => {} : openSettings, announce, openRow: (row) => openBtn(row, 'btn btn-ghost btn-sm bt-pop-open'), rowButtons: (row, inPopover) => buttonsEl(row, inPopover ? 'tl-buttons' : '', inPopover ? closePopover : null) })
        : c.type === 'calendar' ? calendarEl({ baseId: id, data, rows, config: c, canWrite: viewWrite, titleOf, state: tree, patchRow, addRow, removeRow, setConfig: viewSet, announce, openRow: (row) => openBtn(row, 'btn btn-ghost btn-sm bt-pop-open'), rowButtons: (row) => buttonsEl(row, 'cal-buttons', closePopover) })
          : c.type === 'chart' ? chartEl({ baseId: id, viewId: view().id, data, config: c, canWrite: viewWrite, state: tree, stamp: loadSeq, setConfig: viewSet, whenSaved, announce })
            : h('div', { class: 'bt-scroll' }, h('table', { class: 'bt-table', 'aria-label': tableName, 'aria-rowcount': String(lines.length + 1) }, head, tbody));

    // Le focus survit au rendu : élément repéré par une clé, ou barre de la chronologie.
    const active = document.activeElement;
    const inside = active && body.contains(active);
    const focusKey = inside ? active.closest('[data-focus-key]')?.getAttribute('data-focus-key') : null;
    if (inside && active.closest('.tl-lines')) tree.tl.refocus = true;
    const tplCount = templates().length;
    let scrollEl = null;
    if (embedded) {
      // ---- Bloc intégré : titre (lien vers la pleine page), onglets, Filtrer, Trier, Nouvelle ligne ; zone de hauteur bornée ----
      const title = store.page(id)?.title ?? page.title ?? '';
      const editableView = c.type === 'table' || c.type === 'kanban';
      const viewEl = h('div', { class: 'bb-view' }, mainEl);
      // Lecteur : aucune cellule focalisable, la zone elle-même l'est pour défiler au clavier (flèches).
      if (!canWrite()) { viewEl.tabIndex = 0; viewEl.setAttribute('role', 'region'); viewEl.setAttribute('aria-label', `${title || 'Base'}, défilement possible`); }
      const tools = [
        editableView && h('button', { class: `btn btn-ghost btn-sm bt-sec${filtersOn ? ' active' : ''}`, onClick: (e) => filterPopover(e.currentTarget) }, `Filtrer${filtersOn ? ` (${filtersOn})` : ''}`),
        editableView && h('button', { class: `btn btn-ghost btn-sm bt-sec${c.sort.length ? ' active' : ''}`, onClick: (e) => sortPopover(e.currentTarget) }, `Trier${c.sort.length ? ` (${c.sort.length})` : ''}`),
        canWrite() && c.type === 'table' && h('button', { class: 'btn btn-primary btn-sm bt-top-add', disabled: data.rows.length >= data.limits.rows, onClick: () => addRow() }, icon('plus', 14), 'Nouvelle ligne'),
      ].filter(Boolean);
      body.replaceChildren(...[
        h('div', { class: 'bb-head' },
          h('a', { class: 'bb-title', href: pagePath({ id, title }), title: 'Ouvrir en pleine page' }, pageIcon(store.page(id)?.icon || 'table', 16),
            h('span', { class: 'bb-title-text' }, title || 'Sans titre'), h('span', { class: 'sr-only' }, ' (ouvrir en pleine page)')),
          !canWrite() && h('span', { class: 'ro-badge' }, icon('lock', 13), 'Lecture seule')),
        h('div', { class: 'bt-toolbar bb-toolbar' }, viewTabs(), tools.length > 0 && h('div', { class: 'bt-tools' }, tools)),
        !editableView && h('p', { class: 'muted bb-note' }, 'Vue en lecture seule dans la page : ouvrez la base en pleine page pour la modifier.'),
        viewEl,
        rows.length === 0 && c.type !== 'chart' && h('p', { class: 'muted bt-empty' }, data.rows.length ? 'Aucune ligne ne correspond aux filtres.' : 'Aucune ligne pour le moment.'),
        h('div', { class: 'bt-foot bb-foot' },
          h('div', { class: 'bb-foot-actions' },
            c.type === 'table' && lines.length > shown && h('button', { class: 'btn btn-ghost btn-sm', onClick: () => { shown += pageSize; render(); } }, `Afficher plus (${shown} sur ${lines.length})`),
            canWrite() && c.type === 'table' && h('button', { class: 'btn btn-ghost btn-sm bt-bottom-add', disabled: data.rows.length >= data.limits.rows, onClick: () => addRow() }, icon('plus', 14), 'Nouvelle ligne')),
          h('span', { class: 'muted' }, `${data.rows.length} ${data.rows.length > 1 ? 'lignes' : 'ligne'}${rows.length !== data.rows.length ? `, ${rows.length} affichées` : ''}`)),
      ].filter(Boolean));
    } else {
      // Lecteur : titre en lecture seule (lisible, non grisé, annoncé comme tel) et icône simple, cohérents avec le bandeau.
      const titleEl = h('input', { class: 'bt-title', 'aria-label': 'Titre de la base', placeholder: 'Sans titre', maxlength: '300', readonly: !canWrite() });
      titleEl.value = store.page(id)?.title ?? page.title;
      if (canWrite()) titleEl.addEventListener('change', () => A.attempt(() => store.updatePage(id, { title: titleEl.value })).then(() => { document.title = `${titleEl.value || 'Base'} · BeNote`; }));
      const iconBtn = canWrite()
        ? h('button', { class: 'page-icon', title: 'Changer l’icône', onClick: (e) => A.pickIcon(e.currentTarget, id) }, pageIcon(store.page(id)?.icon || 'table', 26))
        : h('span', { class: 'page-icon' }, pageIcon(store.page(id)?.icon || 'table', 26));
      // Tableau et Kanban : cadre qui signale un débordement horizontal (ombre sur le bord concerné, voir watchOverflow).
      scrollEl = c.type === 'kanban' || c.type === 'table' ? mainEl : null;
      // Lecteur : aucune cellule focalisable, la zone elle-même l'est pour défiler au clavier (flèches).
      if (scrollEl && !canWrite()) {
        scrollEl.tabIndex = 0;
        if (c.type === 'table') { scrollEl.setAttribute('role', 'region'); scrollEl.setAttribute('aria-label', 'Lignes de la base, défilement possible'); }
      }
      const shownEl = scrollEl ? h('div', { class: 'bt-frame' }, scrollEl) : mainEl;

      // Filtrer, Trier (et les cartes du Kanban) : boutons sur grand écran ; le reste dans le menu « Plus », qui reprend tout
      // sur téléphone (les boutons y sont masqués, voir le CSS).
      const cardIds = /** @type {any} */ (c).cardFields;
      const secondary = [
        (c.type !== 'chart' || canWrite()) && { primary: true, label: `Filtrer${filtersOn ? ` (${filtersOn})` : ''}`, active: !!filtersOn, run: (a) => filterPopover(a) },
        c.type !== 'chart' && { primary: true, label: `Trier${c.sort.length ? ` (${c.sort.length})` : ''}`, active: !!c.sort.length, run: (a) => sortPopover(a) },
        c.type !== 'timeline' && c.type !== 'calendar' && c.type !== 'chart' && { label: `Colonnes${c.hidden.length ? ` (${props().length - c.hidden.length}/${props().length})` : ''}`, active: !!c.hidden.length, run: (a) => columnsPopover(a) },
        c.type === 'kanban' && { primary: true, label: `Propriétés des cartes${Array.isArray(cardIds) ? ` (${cardIds.length})` : ''}`, active: Array.isArray(cardIds), title: 'Colonnes montrées sur les cartes', run: (a) => cardFieldsPopover(a, viewCtx) },
        { label: 'CSV', menuLabel: 'Exporter en CSV', icon: 'download', href: `/api/v3/bases/${id}/export` },
        canWrite() && { label: 'Automatisations', icon: 'wand', title: 'Automatisations et boutons de ligne', run: () => openAutomations({ baseId: id, title: store.page(id)?.title ?? data.page.title, properties: props(), onChange: () => load(true) }) },
        canWrite() && { label: 'Formulaires', icon: 'file', title: 'Formulaires publics qui ajoutent des lignes', run: () => openForms({ baseId: id, title: store.page(id)?.title ?? data.page.title, properties: props() }) },
        canWrite() && { label: 'Réglages', menuLabel: 'Réglages de la base', ariaLabel: 'Réglages de la base', icon: 'settings', title: 'Sous-éléments, dépendances, chronologie', run: () => openSettings() },
      ].filter(Boolean);
      const secondaryEl = (d) => (d.href
        ? h('a', { class: 'btn btn-ghost btn-sm bt-sec', href: d.href, download: '' }, d.icon && icon(d.icon, 14), d.label)
        : h('button', { class: `btn btn-ghost btn-sm bt-sec${d.active ? ' active' : ''}`, 'aria-label': d.ariaLabel ?? null, title: d.title ?? null, onClick: (e) => d.run(e.currentTarget) }, d.icon && icon(d.icon, 14), d.label));
      const moreBtn = h('button', {
        class: 'btn btn-ghost btn-sm bt-more', 'aria-label': 'Plus d’actions', 'aria-haspopup': 'menu',
        onClick: () => openMenu(moreBtn, secondary.filter((d) => !d.primary || narrow()).map((d) => ({
          label: d.menuLabel ?? d.label, icon: d.icon ?? null, checked: d.active ? true : null,
          onClick: () => { if (d.href) download(d.href); else d.run(moreBtn); },
        }))),
      }, icon('more', 14), 'Plus');
      // « Nouvelle ligne » en haut aussi : avec beaucoup de lignes, celui du bas est loin. Mêmes conditions que celui du bas.
      const canAddRow = canWrite() && c.type !== 'kanban' && c.type !== 'chart';
      const topAdd = canAddRow && h('button', { class: 'btn btn-primary btn-sm bt-top-add', disabled: data.rows.length >= data.limits.rows, onClick: () => addRow() }, icon('plus', 14), 'Nouvelle ligne');
      body.replaceChildren(...[
        h('div', { class: 'bt-head' }, iconBtn, titleEl),
        progressEl(),
        !canWrite() && readOnlyNotice({ kind: 'base', lastEditor: store.page(id)?.updatedBy ?? page.updatedBy }),
        h('div', { class: 'bt-toolbar' },
          viewTabs(),
          h('div', { class: 'bt-tools' },
            c.type === 'kanban' && groupSelect(viewCtx),
            secondary.filter((d) => d.primary).map(secondaryEl),
            secondary.length > 0 && moreBtn,
            topAdd)),
        shownEl,
        rows.length === 0 && c.type !== 'chart' && h('p', { class: 'muted bt-empty' }, data.rows.length ? 'Aucune ligne ne correspond aux filtres.' : 'Aucune ligne pour le moment.'),
        c.type === 'table' && lines.length > shown && h('button', { class: 'btn btn-ghost btn-sm', onClick: () => { shown += PAGE_SIZE; render(); } }, `Afficher ${Math.min(PAGE_SIZE, lines.length - shown)} lignes de plus (${shown} sur ${lines.length})`),
        h('div', { class: 'bt-foot' },
          canWrite() && c.type !== 'kanban' && c.type !== 'chart' && h('div', { class: 'bt-newrow', role: 'group', 'aria-label': 'Ajout de ligne' },
            h('button', { class: 'btn btn-ghost btn-sm', disabled: data.rows.length >= data.limits.rows, onClick: () => addRow() }, icon('plus', 14), 'Nouvelle ligne'),
            h('button', { class: 'btn btn-ghost btn-sm', 'aria-haspopup': 'menu', title: 'Nouvelle ligne depuis un modèle, gérer les modèles', onClick: (e) => templatesMenu(e.currentTarget) },
              `Modèles de ligne${tplCount ? ` (${tplCount})` : ''}`, icon('chevron', 12))),
          h('span', { class: 'muted' }, `${data.rows.length} ${data.rows.length > 1 ? 'lignes' : 'ligne'}${rows.length !== data.rows.length ? `, ${rows.length} affichées` : ''}`)),
      ].filter(Boolean));
    }
    watchOverflow(scrollEl);
    // Poignées de largeur : valeur annoncée = largeur affichée (mesurée une fois le tableau en place).
    for (const r of body.querySelectorAll('.bt-resize')) { const th = r.closest('th'); if (th) setValueNow(r, colWidth(th)); }
    // Panneau latéral ouvert : redessiné avec les données à jour ; le focus y revient si la saisie venait de lui.
    const panelFocus = pendingFocus?.inPanel ? pendingFocus : null;
    paintPanel();
    if (panelFocus && !editing) {
      pendingFocus = null;
      /** @type {HTMLElement | null} */ (panel?.el.querySelector(`.bt-cell-btn[data-prop="${CSS.escape(panelFocus.propId ?? '')}"]`))?.focus();
    } else if (pendingFocus?.card && !editing) {
      const card = body.querySelector(`li[data-row="${pendingFocus.rowId}"]`);
      pendingFocus = null;
      /** @type {HTMLElement | null} */ (card?.querySelector('.bt-card-name') ?? card?.querySelector('.bt-card-menu'))?.focus();
    } else if (pendingFocus?.more && !editing) {
      // Après « Monter » / « Descendre » : retour sur le bouton d'actions de la ligne ou de la carte déplacée.
      const sel = `tr[data-row="${CSS.escape(pendingFocus.rowId)}"] .bt-row-menu-btn, li[data-row="${CSS.escape(pendingFocus.rowId)}"] .bt-card-menu`;
      pendingFocus = null;
      /** @type {HTMLElement | null} */ (body.querySelector(sel))?.focus();
    } else if (pendingFocus?.lane !== undefined && !editing) {
      // Kanban : menu de la colonne concernée, sinon « Ajouter un statut ».
      const key = pendingFocus.lane;
      pendingFocus = null;
      const btns = /** @type {HTMLElement[]} */ ([...body.querySelectorAll('[data-lane-menu]')]);
      (btns.find((b) => b.dataset.laneMenu === key) ?? btns.find((b) => b.dataset.laneMenu === '+'))?.focus();
    } else if (pendingFocus && !editing) {
      const target = [...body.querySelectorAll(`tr[data-row="${pendingFocus.rowId}"] .bt-cell-btn, li[data-row="${pendingFocus.rowId}"] .bt-card-name`)].find((b) => !b.dataset.prop || b.dataset.prop === pendingFocus.propId);
      pendingFocus = null;
      target?.focus();
    } else if (focusKey && !editing) {
      /** @type {HTMLElement} */ (body.querySelector(`[data-focus-key="${CSS.escape(focusKey)}"]`))?.focus();
    }
  }

  // Un autre écran a modifié la base : on recharge, sauf pendant une saisie (la saisie prime, le rechargement suivra).
  const reloadSoon = debounce(() => { if (!editing && !destroyed) load(true); }, 400);
  const onRemote = (e) => {
    const evt = e.detail;
    // Un autre écran du même compte compte aussi : on ne saute que l'écho d'une écriture faite à l'instant ici.
    if (evt?.pageId !== id) return;
    if (evt.by?.id === session.user?.id && Date.now() - lastOwnWrite < 1500) return;
    reloadSoon();
  };
  window.addEventListener('notabene:base', onRemote);

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      overflowObs?.disconnect();
      watched = null;
      for (const t of saveTimers.values()) clearTimeout(t);
      clearTimeout(announceTimer);
      reloadSoon.cancel();
      window.removeEventListener('notabene:base', onRemote);
      if (panel) { panel.el.remove(); panel = null; }
      // Bloc intégré : un menu ouvert par un autre bloc de la page reste ouvert.
      if (!embedded || editing) closePopover();
    },
    onStore() { if (!destroyed && data && !editing) render(); },
    ready: load(),
  };
}
