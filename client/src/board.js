// Kanban d'une base : une colonne par option de la colonne de rangement, une carte par ligne. Déplacer une carte (glisser à la souris,
// ou « Déplacer vers » dans le menu de la carte au clavier) modifie la cellule de rangement. Aucune valeur n'est insérée comme HTML.
import { h, uid } from './util.js';
import { icon } from './icons.js';
import { openMenu, openPopover } from './ui.js';
import { textOf } from './base-model.js';

/** Type propre à l'application pour le glisser d'une carte : un texte glissé depuis ailleurs n'est jamais pris pour une carte. */
export const CARD_TYPE = 'application/x-notabene-card';
/** Colonnes montrées au plus sur une carte (même plafond que le serveur, MAX_CARD_FIELDS). */
export const MAX_CARD_FIELDS = 8;
const DEFAULT_FIELDS = 3;

const put = (el, ...parts) => el.replaceChildren(...parts.flat(Infinity).filter(Boolean));

/**
 * Colonnes montrées sur les cartes : `cardFields` de la vue (dans l'ordre), sinon les trois premières colonnes visibles hors titre
 * et colonne de rangement. Le titre n'en fait jamais partie (il est toujours en tête de carte).
 * @param {any[]} props @param {any} c
 */
export function cardFields(props, c) {
  const title = props[0];
  if (Array.isArray(c.cardFields)) return c.cardFields.map((pid) => props.find((p) => p.id === pid)).filter((p) => p && p.id !== title?.id);
  return props.filter((p) => p.id !== title?.id && p.id !== c.groupBy && !c.hidden.includes(p.id)).slice(0, DEFAULT_FIELDS);
}

/**
 * @param {{
 *   baseId: string, data: any, rows: any[], config: any, canWrite: boolean, laneShown: Map<any, number>, pageSize: number,
 *   display: (p: any, v: any) => any, openBtn: (row: any, cls?: string) => HTMLElement, editCell: (cell: HTMLElement, row: any, p: any) => void,
 *   commit: (row: any, p: any, value: any) => any, announce: (text: string) => void, focusCard: (rowId: string) => void,
 *   rowButtons: () => any[], runButton: (b: any, row: any) => void, removeRow: (row: any) => void, addRow: (values: any) => void, rerender: () => void,
 * }} ctx
 */
export function boardEl(ctx) {
  const { baseId, data, rows, config: c, canWrite, laneShown, pageSize } = ctx;
  const props = data.properties;
  const g = props.find((p) => p.id === c.groupBy);
  const titleProp = props[0];
  const fields = cardFields(props, c);
  const lanes = [...g.options.map((o) => ({ id: o.id, label: o.name, color: o.color })), { id: null, label: 'Sans valeur', color: 'gray' }];
  const move = (row, laneId) => {
    if ((row.values[g.id] ?? null) === laneId) return;
    ctx.focusCard(row.id);
    const name = textOf(titleProp, row.values[titleProp.id]) || 'Sans titre';
    ctx.announce(`Carte « ${name} » déplacée vers ${lanes.find((l) => l.id === laneId)?.label ?? 'Sans valeur'}`);
    ctx.commit(row, g, laneId);
  };

  const card = (row, lane) => {
    const title = textOf(titleProp, row.values[titleProp.id]) || 'Sans titre';
    const head = h('div', { class: 'bt-card-head' });
    const titleEl = h('div', { class: 'bt-card-title' }, title);
    const buttons = ctx.rowButtons();
    const el = h('li', { class: 'bt-card', 'data-row': row.id, draggable: canWrite ? 'true' : null }, head,
      fields.map((p) => {
        const shown = ctx.display(p, row.values[p.id]);
        return shown && h('div', { class: 'bt-card-field' }, h('span', { class: 'muted' }, `${p.name} : `), shown);
      }),
      ctx.openBtn(row, 'bt-open-row bt-card-open'),
      canWrite && h('button', {
        class: 'icon-btn bt-card-menu', 'aria-label': `Actions de la carte ${title}`, title: 'Déplacer ou supprimer',
        onClick: (e) => openMenu(e.currentTarget, [
          { heading: 'Déplacer vers' },
          ...lanes.map((l) => ({ label: l.label, checked: l.id === lane.id, onClick: () => move(row, l.id) })),
          buttons.length > 0 && { sep: true },
          buttons.length > 0 && { heading: 'Boutons' },
          ...buttons.map((b) => ({ label: b.label, icon: 'wand', onClick: () => ctx.runButton(b, row) })),
          { sep: true },
          { label: 'Supprimer la carte', icon: 'trash', danger: true, onClick: () => ctx.removeRow(row) },
        ]),
      }, icon('more', 15)));
    // Le titre se modifie dans son propre conteneur ; pendant la saisie la carte n'est plus déplaçable (on peut alors cliquer et sélectionner dans le champ).
    if (canWrite && titleProp.type === 'text') {
      head.append(h('button', { class: 'bt-card-name', 'aria-label': `${title} (modifier le titre)`, onClick: () => { el.removeAttribute('draggable'); ctx.editCell(head, row, titleProp); } }, titleEl));
    } else head.append(titleEl);
    if (canWrite) {
      // Type propre à cette application, avec la base : un texte glissé depuis ailleurs n'est jamais pris pour une carte.
      el.addEventListener('dragstart', (e) => { e.dataTransfer.setData(CARD_TYPE, JSON.stringify({ baseId, rowId: row.id })); e.dataTransfer.effectAllowed = 'move'; el.classList.add('dragging'); });
      el.addEventListener('dragend', () => el.classList.remove('dragging'));
    }
    return el;
  };

  return h('div', { class: 'bt-board', role: 'group', 'aria-label': `Kanban, rangé par ${g.name}` }, lanes.map((lane) => {
    const inLane = rows.filter((r) => (r.values[g.id] ?? null) === lane.id);
    if (lane.id === null && !inLane.length && !canWrite) return null;
    const cap = laneShown.get(lane.id) ?? pageSize;
    const list = h('ul', { class: 'bt-lane-list', 'aria-label': `${lane.label}, ${inLane.length} carte${inLane.length > 1 ? 's' : ''}` }, inLane.slice(0, cap).map((r) => card(r, lane)));
    const laneEl = h('section', { class: 'bt-lane', 'data-lane': lane.id ?? '' },
      h('header', { class: 'bt-lane-head' }, h('span', { class: `bt-dot c-${lane.color}` }), h('strong', null, lane.label), h('span', { class: 'muted' }, String(inLane.length))),
      list,
      inLane.length > cap && h('button', { class: 'btn btn-ghost btn-sm', onClick: () => { laneShown.set(lane.id, cap + pageSize); ctx.rerender(); } }, `Afficher ${Math.min(pageSize, inLane.length - cap)} cartes de plus (${cap} sur ${inLane.length})`),
      canWrite && h('button', { class: 'btn btn-ghost btn-sm bt-lane-add', disabled: data.rows.length >= data.limits.rows, onClick: () => ctx.addRow(lane.id ? { [g.id]: lane.id } : {}) }, icon('plus', 14), `Nouvelle carte (${lane.label})`));
    if (canWrite) {
      laneEl.addEventListener('dragover', (e) => { if (!e.dataTransfer.types.includes(CARD_TYPE)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; laneEl.classList.add('over'); });
      laneEl.addEventListener('dragleave', (e) => { if (!laneEl.contains(/** @type {Node | null} */ (e.relatedTarget))) laneEl.classList.remove('over'); });
      laneEl.addEventListener('drop', (e) => {
        laneEl.classList.remove('over');
        if (!e.dataTransfer.types.includes(CARD_TYPE)) return;
        e.preventDefault();
        let drop = null;
        try { drop = JSON.parse(e.dataTransfer.getData(CARD_TYPE)); } catch { /* donnée étrangère */ }
        const row = drop?.baseId === baseId ? data.rows.find((r) => r.id === drop.rowId) : null;
        if (row) move(row, lane.id);
      });
    }
    return laneEl;
  }).filter(Boolean));
}

/**
 * Choix de la colonne de rangement d'un Kanban (Sélection ou Statut).
 * @param {{ properties: () => any[], config: () => any, setConfig: (next: any) => void }} o
 */
export function groupSelect({ properties, config, setConfig }) {
  const choices = properties().filter((p) => p.type === 'status' || p.type === 'select');
  const sel = h('select', { class: 'input bt-group', 'aria-label': 'Ranger par' }, choices.map((p) => h('option', { value: p.id }, `Ranger par ${p.name}`)));
  sel.value = config().groupBy;
  sel.addEventListener('change', () => setConfig({ ...config(), groupBy: sel.value }));
  return sel;
}

/**
 * « Propriétés des cartes » : cases à cocher, dans l'ordre où elles sont cochées ; enregistré dans `cardFields` de la vue.
 * @param {HTMLElement} anchor @param {{ properties: () => any[], config: () => any, setConfig: (next: any) => void }} o
 */
export function cardFieldsPopover(anchor, { properties, config, setConfig }) {
  const host = h('div', { class: 'bt-pop bt-card-fields' });
  const prefix = `bt-cf-${uid()}`;
  const draw = (focusId = null) => {
    const props = properties();
    const c = config();
    const chosen = cardFields(props, c).map((p) => p.id);
    const others = props.slice(1).filter((p) => !chosen.includes(p.id));
    const full = chosen.length >= MAX_CARD_FIELDS;
    const item = (p, on) => {
      const cb = h('input', { type: 'checkbox', id: `${prefix}-${p.id}`, disabled: !on && full });
      cb.checked = on;
      cb.addEventListener('change', () => {
        const cur = config();
        const ids = cardFields(properties(), cur).map((x) => x.id);
        const next = cb.checked ? [...ids.filter((x) => x !== p.id), p.id].slice(0, MAX_CARD_FIELDS) : ids.filter((x) => x !== p.id);
        setConfig({ ...cur, cardFields: next });
        draw(cb.id);
      });
      return h('label', { class: 'menu-item', for: cb.id }, cb, h('span', { class: 'menu-label' }, p.name),
        on && h('span', { class: 'menu-hint', 'aria-hidden': 'true' }, String(chosen.indexOf(p.id) + 1)));
    };
    put(host,
      h('p', { class: 'muted bt-pad', id: `${prefix}-help` }, `Le titre est toujours affiché. ${MAX_CARD_FIELDS} colonnes au plus, dans l’ordre où vous les cochez.`),
      h('div', { class: 'bt-pick', role: 'group', 'aria-label': 'Propriétés des cartes', 'aria-describedby': `${prefix}-help` },
        chosen.map((pid) => item(props.find((p) => p.id === pid), true)), others.map((p) => item(p, false))),
      Array.isArray(c.cardFields) && h('div', { class: 'bt-pop-foot' }, h('button', {
        class: 'btn btn-ghost btn-sm', type: 'button',
        onClick: () => { const next = { ...config() }; delete next.cardFields; setConfig(next); draw(); /** @type {HTMLElement | null} */ (host.querySelector('input'))?.focus(); },
      }, 'Revenir au choix par défaut')));
    if (focusId) document.getElementById(focusId)?.focus();
  };
  draw();
  openPopover(anchor, host, { className: 'bt-popover' });
  /** @type {HTMLElement | null} */ (host.querySelector('input'))?.focus();
}
