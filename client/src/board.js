// Kanban d'une base : une colonne par option de la colonne de rangement, une carte par ligne. Déplacer une carte (glisser à la souris,
// ou « Déplacer vers » dans le menu de la carte au clavier) modifie la cellule de rangement ; sans tri dans la vue, la carte se dépose
// à une place précise (ordre manuel, « Monter » / « Descendre » au clavier), en une seule requête. Le menu d'une colonne (ou le glisser de
// son en-tête) modifie les options de la colonne de rangement ; « Masquer » ne touche que la vue. Aucune valeur n'est insérée comme HTML.
import { h, uid } from './util.js';
import { icon } from './icons.js';
import { confirmModal, openMenu, openModal, openPopover, toast } from './ui.js';
import { OPTION_COLORS, STATUS_GROUPS, optionGroup, textOf } from './base-model.js';

/** Type propre à l'application pour le glisser d'une carte : un texte glissé depuis ailleurs n'est jamais pris pour une carte. */
export const CARD_TYPE = 'application/x-notabene-card';
/** Type distinct pour le glisser d'un en-tête de colonne : une carte n'est jamais prise pour une colonne, ni l'inverse. */
export const LANE_TYPE = 'application/x-notabene-lane';
/** Options au plus par colonne (même plafond que le serveur, MAX_OPTIONS). */
const MAX_OPTIONS = 100;
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;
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
 *   canReorder: boolean, reorder: (row: any, target: any, before: boolean, values?: any) => void, focusMore: (rowId: string) => void,
 *   rowButtons: () => any[], runButton: (b: any, row: any) => void, removeRow: (row: any) => void, addRow: (values: any) => void, rerender: () => void,
 *   saveOptions: (p: any, options: any[], message: string) => Promise<boolean>, setConfig: (next: any) => void, focusLane: (key: string) => void,
 * }} ctx
 */
export function boardEl(ctx) {
  const { baseId, data, rows, config: c, canWrite, laneShown, pageSize } = ctx;
  const props = data.properties;
  const g = props.find((p) => p.id === c.groupBy);
  const titleProp = props[0];
  const fields = cardFields(props, c);
  const lanes = [...g.options.map((o) => ({ id: o.id, label: o.name, color: o.color })), { id: null, label: 'Sans valeur', color: 'gray' }];
  const hidden = new Set(Array.isArray(c.hiddenGroups) ? c.hiddenGroups : []);
  const keyOf = (lane) => lane.id ?? '';
  const move = (row, laneId) => {
    if ((row.values[g.id] ?? null) === laneId) return;
    ctx.focusCard(row.id);
    const name = textOf(titleProp, row.values[titleProp.id]) || 'Sans titre';
    ctx.announce(`Carte « ${name} » déplacée vers ${lanes.find((l) => l.id === laneId)?.label ?? 'Sans valeur'}`);
    ctx.commit(row, g, laneId);
  };

  /** Cartes d'une colonne, dans l'ordre affiché. */
  const laneRows = (laneId) => rows.filter((r) => (r.values[g.id] ?? null) === laneId);
  /** « Monter » / « Descendre » : échange avec la carte voisine de la même colonne. */
  const step = (row, lane, dir) => {
    const list = laneRows(lane.id);
    const target = list[list.findIndex((r) => r.id === row.id) + dir];
    if (!target) return;
    ctx.focusMore(row.id);
    ctx.reorder(row, target, dir < 0);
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
          ...(ctx.canReorder ? (() => {
            const list = laneRows(lane.id);
            const i = list.findIndex((r) => r.id === row.id);
            return [
              { label: 'Monter', disabled: i <= 0, onClick: () => step(row, lane, -1) },
              { label: 'Descendre', disabled: i < 0 || i >= list.length - 1, onClick: () => step(row, lane, 1) },
              { sep: true },
            ];
          })() : []),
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

  // ---- Colonnes : options de la colonne de rangement (base) et colonnes masquées (vue) ----
  const isStatus = g.type === 'status';
  // Groupes explicites : une ancienne base (sans groupe enregistré) garde ceux déduits de la place, même après un déplacement.
  const opts = g.options.map((o, i, all) => ({ id: o.id, name: o.name, color: o.color, ...(isStatus ? { group: optionGroup(all, i) } : {}) }));
  const save = (list, message, focusKey) => { ctx.focusLane(focusKey); return ctx.saveOptions(g, list, message); };
  // Depuis une boîte de dialogue : enregistré une fois la boîte fermée, pour que le focus revienne sur le Kanban redessiné.
  const saveAfterClose = (list, message, focusKey) => { setTimeout(() => save(list, message, focusKey), 0); };
  const moveOption = (from, to) => {
    const list = opts.slice();
    const [item] = list.splice(from, 1);
    list.splice(Math.min(to, list.length), 0, item);
    const at = list.indexOf(item);
    save(list, `Colonne « ${item.name} » déplacée en position ${at + 1} sur ${list.length}`, item.id);
  };
  const setHidden = (next, message, focusKey) => {
    const cur = { ...c };
    if (next.length) cur.hiddenGroups = next; else delete cur.hiddenGroups;
    ctx.focusLane(focusKey);
    ctx.announce(message);
    ctx.setConfig(cur);
  };
  /** Nom, couleur et, pour un Statut, groupe : formulaire commun à « Renommer » et « Ajouter ». */
  const optionForm = (o) => {
    const fid = `bt-lane-${uid()}`;
    const name = h('input', { id: `${fid}-name`, class: 'input', maxlength: '40', autocomplete: 'off' });
    name.value = o?.name ?? '';
    const color = h('select', { id: `${fid}-color`, class: 'input' }, Object.entries(OPTION_COLORS).map(([k, l]) => h('option', { value: k }, l)));
    color.value = o?.color ?? 'gray';
    const group = isStatus && h('select', { id: `${fid}-group`, class: 'input' }, Object.entries(STATUS_GROUPS).map(([k, l]) => h('option', { value: k }, l)));
    if (group) group.value = o?.group ?? 'doing';
    const el = h('div', { class: 'stack' },
      h('div', { class: 'field' }, h('label', { for: name.id }, 'Nom'), name),
      !o && h('div', { class: 'field' }, h('label', { for: color.id }, 'Couleur'), color),
      !o && group && h('div', { class: 'field' }, h('label', { for: group.id }, 'Groupe'), group));
    /** Valeur saisie, ou null (message affiché) si le nom est vide ou déjà pris. */
    const value = () => {
      const n = name.value.trim();
      if (!n) { toast('Donnez un nom', { kind: 'error' }); return null; }
      if (opts.some((x) => x.id !== o?.id && x.name.toLocaleLowerCase('fr') === n.toLocaleLowerCase('fr'))) { toast(`« ${n} » existe déjà dans cette colonne`, { kind: 'error' }); return null; }
      return { name: n, color: color.value, ...(group ? { group: group.value } : {}) };
    };
    return { el, value, focus: () => name.focus() };
  };
  const rename = (o) => {
    const f = optionForm(o);
    openModal({ title: `Renommer la colonne « ${o.name} »`, body: f.el, actions: [{ label: 'Annuler' }, {
      label: 'Enregistrer', primary: true,
      onClick: () => {
        const v = f.value();
        if (!v) return false;
        if (v.name !== o.name) saveAfterClose(opts.map((x) => (x.id === o.id ? { ...x, name: v.name } : x)), `Colonne renommée « ${v.name} »`, o.id);
        return true;
      },
    }] });
    f.focus();
  };
  const addOption = () => {
    const f = optionForm(null);
    openModal({ title: isStatus ? 'Ajouter un statut' : 'Ajouter une option', body: f.el, actions: [{ label: 'Annuler' }, {
      label: 'Ajouter', primary: true,
      onClick: () => {
        const v = f.value();
        if (!v) return false;
        saveAfterClose([...opts, v], `Colonne « ${v.name} » ajoutée`, '+');
        return true;
      },
    }] });
    f.focus();
  };
  const remove = async (o, count) => {
    const cards = count ? `${plural(count, 'carte passera', 'cartes passeront')} en « Sans valeur ».` : 'Aucune carte n’est concernée.';
    const ok = await confirmModal({ title: `Supprimer la colonne « ${o.name} »`, message: `L’option « ${o.name} » sera retirée de « ${g.name} ». ${cards}`, confirm: 'Supprimer', danger: true });
    if (!ok) return;
    save(opts.filter((x) => x.id !== o.id), `Colonne « ${o.name} » supprimée`, '');
  };
  const laneMenu = (anchor, lane) => {
    const hideItem = {
      label: 'Masquer dans cette vue', icon: 'eye',
      onClick: () => setHidden([...hidden, keyOf(lane)], `Colonne « ${lane.label} » masquée dans cette vue`, '+'),
    };
    const i = opts.findIndex((x) => x.id === lane.id);
    if (i < 0) { openMenu(anchor, [hideItem]); return; }
    const o = opts[i];
    // Toutes les cartes de l'option comptent, même celles écartées par un filtre de la vue.
    const count = data.rows.filter((r) => r.values[g.id] === o.id).length;
    openMenu(anchor, [
      { label: 'Renommer', icon: 'pencil', onClick: () => rename(o) },
      {
        label: 'Couleur', hint: OPTION_COLORS[o.color],
        onClick: () => openMenu(anchor, [{ heading: `Couleur de « ${o.name} »` }, ...Object.entries(OPTION_COLORS).map(([k, l]) => ({
          label: l, checked: k === o.color, onClick: () => { if (k !== o.color) save(opts.map((x) => (x.id === o.id ? { ...x, color: k } : x)), `Couleur de « ${o.name} » : ${l}`, o.id); },
        }))]),
      },
      isStatus && {
        label: 'Groupe', hint: STATUS_GROUPS[o.group],
        onClick: () => openMenu(anchor, [{ heading: `Groupe de « ${o.name} »` }, ...Object.entries(STATUS_GROUPS).map(([k, l]) => ({
          label: l, checked: k === o.group, onClick: () => { if (k !== o.group) save(opts.map((x) => (x.id === o.id ? { ...x, group: k } : x)), `« ${o.name} » rangé dans le groupe ${l}`, o.id); },
        }))]),
      },
      { sep: true },
      { label: 'Déplacer à gauche', disabled: i === 0, onClick: () => moveOption(i, i - 1) },
      { label: 'Déplacer à droite', disabled: i === opts.length - 1, onClick: () => moveOption(i, i + 1) },
      hideItem,
      { sep: true },
      { label: 'Supprimer', icon: 'trash', danger: true, onClick: () => remove(o, count) },
    ]);
  };
  const hiddenLanes = lanes.filter((l) => hidden.has(keyOf(l)));
  const extra = canWrite && h('div', { class: 'bt-lane-extra' },
    h('button', {
      class: 'btn btn-ghost btn-sm', 'data-lane-menu': '+', disabled: opts.length >= MAX_OPTIONS, onClick: addOption,
    }, icon('plus', 14), isStatus ? 'Ajouter un statut' : 'Ajouter une option'),
    hiddenLanes.length > 0 && h('button', {
      class: 'btn btn-ghost btn-sm', 'aria-haspopup': 'menu',
      onClick: (e) => openMenu(e.currentTarget, [
        { heading: 'Réafficher' },
        ...hiddenLanes.map((l) => ({
          label: l.label, icon: 'eye',
          onClick: () => setHidden([...hidden].filter((k) => k !== keyOf(l)), `Colonne « ${l.label} » réaffichée`, keyOf(l)),
        })),
        hiddenLanes.length > 1 && { sep: true },
        hiddenLanes.length > 1 && { label: 'Tout réafficher', onClick: () => setHidden([], 'Toutes les colonnes réaffichées', '+') },
      ]),
    }, `Colonnes masquées (${hiddenLanes.length})`));

  return h('div', { class: 'bt-board', role: 'group', 'aria-label': `Kanban, rangé par ${g.name}` }, lanes.map((lane) => {
    if (hidden.has(keyOf(lane))) return null;
    const inLane = rows.filter((r) => (r.values[g.id] ?? null) === lane.id);
    if (lane.id === null && !inLane.length && !canWrite) return null;
    const cap = laneShown.get(lane.id) ?? pageSize;
    const list = h('ul', { class: 'bt-lane-list', 'aria-label': `${lane.label}, ${inLane.length} carte${inLane.length > 1 ? 's' : ''}` }, inLane.slice(0, cap).map((r) => card(r, lane)));
    const header = h('header', { class: 'bt-lane-head' }, h('span', { class: `bt-dot c-${lane.color}` }), h('strong', null, lane.label), h('span', { class: 'muted' }, String(inLane.length)),
      canWrite && h('button', {
        class: 'icon-btn bt-lane-menu', 'data-lane-menu': keyOf(lane), 'aria-label': `Actions de la colonne ${lane.label}`, title: 'Renommer, déplacer, masquer ou supprimer',
        onClick: (e) => laneMenu(e.currentTarget, lane),
      }, icon('more', 15)));
    if (canWrite && lane.id !== null) {
      // Glisser l'en-tête réordonne les colonnes (à la souris) ; au clavier, « Déplacer à gauche / à droite » du menu.
      header.setAttribute('draggable', 'true');
      header.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData(LANE_TYPE, JSON.stringify({ baseId, propId: g.id, optionId: lane.id }));
        e.dataTransfer.effectAllowed = 'move';
        header.closest('.bt-lane')?.classList.add('dragging');
      });
      header.addEventListener('dragend', () => header.closest('.bt-lane')?.classList.remove('dragging'));
    }
    const laneEl = h('section', { class: 'bt-lane', 'data-lane': keyOf(lane) },
      header,
      list,
      inLane.length > cap && h('button', { class: 'btn btn-ghost btn-sm', onClick: () => { laneShown.set(lane.id, cap + pageSize); ctx.rerender(); } }, `Afficher ${Math.min(pageSize, inLane.length - cap)} cartes de plus (${cap} sur ${inLane.length})`),
      canWrite && h('button', { class: 'btn btn-ghost btn-sm bt-lane-add', disabled: data.rows.length >= data.limits.rows, onClick: () => ctx.addRow(lane.id ? { [g.id]: lane.id } : {}) }, icon('plus', 14), `Nouvelle carte (${lane.label})`));
    if (canWrite) {
      // Ordre manuel : carte survolée et moitié (au-dessus ou au-dessous), marquée par un trait.
      let mark = null;
      const clear = () => { mark?.classList.remove('bt-drop-before', 'bt-drop-after'); mark = null; };
      const spot = (e) => {
        if (!ctx.canReorder) return null;
        const li = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest?.('li.bt-card'));
        const target = li && rows.find((r) => r.id === li.dataset.row);
        if (li && target) { const r = li.getBoundingClientRect(); return { li, target, before: e.clientY < r.top + r.height / 2 }; }
        // Ailleurs dans la colonne : après la dernière carte affichée.
        const last = /** @type {HTMLElement | null} */ (list.querySelector('li.bt-card:last-child'));
        const lastRow = last && rows.find((r) => r.id === last.dataset.row);
        return last && lastRow ? { li: last, target: lastRow, before: false } : null;
      };
      laneEl.addEventListener('dragover', (e) => {
        const types = e.dataTransfer.types;
        if (types.includes(CARD_TYPE)) {
          laneEl.classList.add('over');
          const s = spot(e);
          clear();
          if (s) { mark = s.li; mark.classList.add(s.before ? 'bt-drop-before' : 'bt-drop-after'); }
        }
        else if (types.includes(LANE_TYPE)) laneEl.classList.add('lane-over');
        else return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
      });
      laneEl.addEventListener('dragleave', (e) => { if (!laneEl.contains(/** @type {Node | null} */ (e.relatedTarget))) { laneEl.classList.remove('over', 'lane-over'); clear(); } });
      laneEl.addEventListener('drop', (e) => {
        laneEl.classList.remove('over', 'lane-over');
        clear();
        if (e.dataTransfer.types.includes(LANE_TYPE)) {
          e.preventDefault();
          let drag = null;
          try { drag = JSON.parse(e.dataTransfer.getData(LANE_TYPE)); } catch { /* donnée étrangère */ }
          if (drag?.baseId !== baseId || drag.propId !== g.id) return;
          const from = opts.findIndex((o) => o.id === drag.optionId);
          // « Sans valeur » reste en dernier : y déposer une colonne la place juste avant.
          const to = lane.id === null ? opts.length : opts.findIndex((o) => o.id === lane.id);
          if (from >= 0 && to >= 0 && from !== to) moveOption(from, to);
          return;
        }
        if (!e.dataTransfer.types.includes(CARD_TYPE)) return;
        e.preventDefault();
        let drop = null;
        try { drop = JSON.parse(e.dataTransfer.getData(CARD_TYPE)); } catch { /* donnée étrangère */ }
        const row = drop?.baseId === baseId ? data.rows.find((r) => r.id === drop.rowId) : null;
        if (!row) return;
        const s = spot(e);
        if (!s || s.target.id === row.id) { move(row, lane.id); return; }
        // Place précise, et colonne s'il y a lieu : une seule requête.
        const changes = (row.values[g.id] ?? null) !== lane.id;
        ctx.focusCard(row.id);
        if (changes) ctx.announce(`Carte « ${textOf(titleProp, row.values[titleProp.id]) || 'Sans titre'} » déplacée vers ${lane.label}`);
        ctx.reorder(row, s.target, s.before, changes ? { [g.id]: lane.id } : null);
      });
    }
    return laneEl;
  }).filter(Boolean), extra);
}

/**
 * Choix de la colonne de rangement d'un Kanban (Sélection ou Statut).
 * @param {{ properties: () => any[], config: () => any, setConfig: (next: any) => void }} o
 */
export function groupSelect({ properties, config, setConfig }) {
  const choices = properties().filter((p) => p.type === 'status' || p.type === 'select');
  const sel = h('select', { class: 'input bt-group', 'aria-label': 'Ranger par' }, choices.map((p) => h('option', { value: p.id }, `Ranger par ${p.name}`)));
  sel.value = config().groupBy;
  // Les colonnes masquées désignent des options de l'ancienne colonne de rangement : elles ne suivent pas le changement.
  sel.addEventListener('change', () => { const next = { ...config(), groupBy: sel.value }; delete next.hiddenGroups; setConfig(next); });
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
