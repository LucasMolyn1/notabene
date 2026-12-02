// Bloc « base » : une base (tableau, Kanban, etc.) modifiable dans une page, comme en pleine page (voir mountBase dans base.js).
// Le bloc ne contient que l'identifiant de la base et celui de la vue de départ ; le contenu est demandé au serveur à chaque affichage,
// avec les droits de la personne qui lit. Sans accès (ou sans compte), le bloc reste neutre : ni titre, ni cellule.
// Droits : ceux de la BASE, pas ceux de la page. Une page en lecture seule (droit, mode Lecture) ne verrouille que son texte ; la base
// garde ses propres permissions, vérifiées par le serveur à chaque écriture, comme quand on l'ouvre en pleine page.
// Cohabitation avec l'éditeur : les événements nés dans la zone de la base ne vont jamais à ProseMirror (saisie, clavier, glisser
// des cartes, annuler) ; le bloc se déplace par sa poignée. Aucune valeur n'est insérée comme HTML.
import { Node, mergeAttributes } from '@tiptap/core';
import { api } from '../api.js';
import { h } from '../util.js';
import { icon } from '../icons.js';
import { store } from '../store.js';
import { session } from '../session.js';
import { openModal, toast } from '../ui.js';
import { mountBase } from '../base.js';

const ID = /^[A-Za-z0-9_-]{1,64}$/;

// Premier chargement partagé par les blocs de la même base (et réutilisé quelques secondes) : N blocs ne font pas N requêtes.
// Chaque bloc en prend une copie ; les rechargements suivants (après une modification) passent par le serveur.
const FRESH_MS = 3000;
const loads = new Map();
const fetchBase = (baseId) => {
  const hit = loads.get(baseId);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.promise;
  const promise = api.get(`/bases/${baseId}`);
  const entry = { at: Date.now(), promise };
  loads.set(baseId, entry);
  promise.catch(() => { if (loads.get(baseId) === entry) loads.delete(baseId); });
  return promise;
};
// Une modification annoncée par le serveur invalide le cache (un seul écouteur pour tous les blocs).
window.addEventListener('notabene:base', (e) => { const pageId = /** @type {CustomEvent} */ (e).detail?.pageId; if (pageId) loads.delete(pageId); });

export const BaseBlock = Node.create({
  name: 'baseBlock',
  group: 'block',
  atom: true,
  draggable: true,

  // Lecture par un lien public : le bloc reste neutre, même pour une personne connectée.
  addOptions() { return { shareToken: null }; },

  addAttributes() {
    return {
      id: { default: null, renderHTML: () => ({}), parseHTML: (el) => (ID.test(el.getAttribute('data-base') ?? '') ? el.getAttribute('data-base') : null) },
      view: { default: null, renderHTML: () => ({}), parseHTML: (el) => (ID.test(el.getAttribute('data-view') ?? '') ? el.getAttribute('data-view') : null) },
    };
  },
  parseHTML() { return [{ tag: 'div[data-base-block]', getAttrs: (el) => (ID.test(el.getAttribute('data-base') ?? '') ? null : false) }]; },
  // Copie et export HTML : un repère sans contenu (le contenu d'une base ne quitte pas l'application avec le presse-papiers).
  renderHTML({ node, HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-base-block': '', 'data-base': node.attrs.id ?? '', 'data-view': node.attrs.view ?? '', class: 'base-block' }), 'Base'];
  },
  renderText() { return ''; },

  addNodeView() {
    return ({ node }) => {
      const baseId = ID.test(String(node.attrs.id)) ? node.attrs.id : null;
      const viewId = ID.test(String(node.attrs.view)) ? node.attrs.view : null;
      // Poignée : seule partie du bloc laissée à l'éditeur (sélection du bloc, glisser pour le déplacer).
      const grip = h('div', { class: 'bb-grip', draggable: 'true', title: 'Glisser pour déplacer le bloc', 'aria-hidden': 'true' }, icon('move', 14));
      // Zone de la base : tout ce qui s'y passe reste à la base (voir stopEvent).
      const zone = h('div', { class: 'bb-zone' });
      const dom = h('div', { class: 'base-block', contenteditable: 'false', 'data-base-block': '' }, grip, zone);
      // ProseMirror rend tout le bloc déplaçable (nœud « draggable ») : seule la poignée doit l'être, sinon sélectionner du texte
      // dans une cellule ou glisser une carte déplacerait le bloc.
      queueMicrotask(() => dom.removeAttribute('draggable'));
      // Glisser né dans la zone : seules les cartes du Kanban se glissent ; le reste (texte, liens, images) ne part pas.
      zone.addEventListener('dragstart', (e) => {
        const t = /** @type {Element} */ (e.target);
        if (!(t instanceof Element) || !t.closest('.bt-card[draggable="true"]')) e.preventDefault();
      });

      let mounted = null;
      if (!baseId || !session.user || this.options.shareToken) zone.replaceChildren(h('div', { class: 'embed-card' }, h('p', { class: 'muted' }, 'Base non affichée : connexion requise.')));
      else mounted = mountBase(zone, { baseId, viewId, embedded: true, firstLoad: () => fetchBase(baseId) });

      return {
        dom,
        // Saisie, clics, clavier (dont Ctrl/Cmd+Z), glisser-déposer : rien de ce qui naît dans la zone n'atteint l'éditeur de la page.
        stopEvent: (event) => zone.contains(/** @type {globalThis.Node} */ (event.target)),
        ignoreMutation: () => true,
        // Même base et même vue de départ : le bloc est gardé tel quel (sa vue courante et ses saisies ne sont pas perdues).
        update: (next) => next.type.name === 'baseBlock' && next.attrs.id === node.attrs.id && next.attrs.view === node.attrs.view,
        destroy() { mounted?.destroy(); },
      };
    };
  },
});

// ---- Choix d'une base depuis le menu « / » ----

const allBases = () => store.spaces.flatMap((s) => store.pagesIn(s.id)).filter((p) => p.kind === 'base').sort((a, b) => (a.title || '').localeCompare(b.title || '', 'fr'));

/**
 * Propose les bases lisibles ; `onPick({ id, view })` reçoit la base choisie. Pour un Kanban, la vue Kanban de la base est utilisée
 * (ou créée si la base a une colonne Statut ou Sélection).
 */
export function pickBase({ kanban = false, spaceId }, onPick) {
  const bases = allBases();
  const list = h('div', { class: 'bt-pick', role: 'listbox', 'aria-label': 'Bases' });
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Rechercher une base', 'aria-label': 'Rechercher une base', maxlength: '60' });
  let modal;
  const choose = async (page) => {
    modal.close();
    try {
      if (!kanban) { onPick({ id: page.id, view: null }); return; }
      const data = await api.get(`/bases/${page.id}`);
      let view = data.views.find((v) => v.config.type === 'kanban');
      if (!view) {
        const group = data.properties.find((p) => p.type === 'status' || p.type === 'select');
        if (!group) { toast('Cette base n’a pas de colonne Statut ou Sélection : ajoutez-en une pour en faire un Kanban.', { kind: 'error' }); return; }
        if (!data.canWrite) { toast('Cette base n’a pas de vue Kanban et vous ne pouvez pas la modifier.', { kind: 'error' }); return; }
        view = await api.post(`/bases/${page.id}/views`, { name: 'Kanban', config: { type: 'kanban', groupBy: group.id, sort: [], filters: [], hidden: [] } });
      }
      onPick({ id: page.id, view: view.id });
    } catch (err) { toast(err?.message || 'Impossible de lire cette base.', { kind: 'error' }); }
  };
  const draw = () => {
    const q = search.value.trim().toLocaleLowerCase('fr');
    const items = bases.filter((p) => !q || (p.title || 'Sans titre').toLocaleLowerCase('fr').includes(q));
    list.replaceChildren(...(items.length
      ? items.map((p) => h('button', { class: 'menu-item', role: 'option', onClick: () => choose(p) }, h('span', { class: 'menu-ico' }, icon('table', 15)), h('span', { class: 'menu-label' }, p.title || 'Sans titre')))
      : [h('p', { class: 'muted bt-pad' }, bases.length ? 'Aucune base ne correspond.' : 'Aucune base pour le moment.')]));
  };
  search.addEventListener('input', draw);
  draw();
  modal = openModal({
    title: kanban ? 'Insérer un Kanban' : 'Insérer une base',
    body: h('div', { class: 'stack' }, search, list),
    actions: [{ label: 'Annuler' }, session.can('write') && store.canWriteIn(spaceId) && {
      label: 'Nouvelle base', primary: true,
      onClick: async () => {
        try {
          const created = await api.post('/bases', { spaceId, title: 'Nouvelle base' });
          await store.fetchPage(created.page.id);
          if (!kanban) { onPick({ id: created.page.id, view: null }); return; }
          const status = await api.post(`/bases/${created.page.id}/properties`, { name: 'Statut', type: 'status' });
          const view = await api.post(`/bases/${created.page.id}/views`, { name: 'Kanban', config: { type: 'kanban', groupBy: status.id, sort: [], filters: [], hidden: [] } });
          onPick({ id: created.page.id, view: view.id });
        } catch (err) { toast(err?.message || 'Impossible de créer la base.', { kind: 'error' }); return false; }
      },
    }].filter(Boolean),
  });
  search.focus();
}
