// Cache local de l'arborescence (métadonnées des pages et espaces), alimenté par l'API.
// Les lectures sont synchrones sur le cache ; les écritures passent par l'API puis
// mettent le cache à jour. Les contenus de pages sont chargés à la demande.
import { api, listAll } from './api.js';

const listeners = new Set();
// `rowPages` : pages de ligne de base ouvertes pendant la session (contenu d'une ligne). Elles restent hors de l'arborescence
// (barre latérale, récents, favoris), comme dans les listes du serveur, mais se lisent par store.page(id) pour leur vue.
const state = { spaces: [], pages: new Map(), rowPages: new Map() };

const emit = (evt) => { for (const fn of [...listeners]) fn(evt); };
const byPosition = (a, b) => (a.position - b.position) || (a.createdAt - b.createdAt);
const all = () => [...state.pages.values()];
// Une réponse PATCH ne porte pas `row` : une page déjà connue comme page de ligne le reste.
const setMeta = (meta) => {
  const { content: _content, ...rest } = meta;
  const isRow = !!meta.row || state.rowPages.has(meta.id);
  const map = isRow ? state.rowPages : state.pages;
  map.set(meta.id, { ...map.get(meta.id), ...rest });
  if (isRow) state.pages.delete(meta.id);
};

let refreshTimer = null;

export const store = {
  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },

  async load() {
    const [spaces, pages] = await Promise.all([api.get('/spaces'), listAll('/pages')]);
    state.spaces = spaces;
    state.pages = new Map(pages.map((p) => [p.id, p]));
    emit({ type: 'load' });
  },

  // Rechargement groupé après des événements distants.
  scheduleRefresh(evt) {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(async () => {
      try {
        await store.load();
        emit({ ...evt, event: evt?.type, type: 'remote' });
      } catch { /* réseau : on réessaiera au prochain événement */ }
    }, 250);
  },

  // ---- Lecture (cache) --------------------------------------------------
  get spaces() { return state.spaces; },
  space: (id) => state.spaces.find((s) => s.id === id) || null,
  /** Rôle dans l'espace (view, edit, full) ; le serveur applique le même contrôle, ceci ne fait que masquer ce qui échouerait. */
  canWriteIn: (id) => ['edit', 'full'].includes(state.spaces.find((s) => s.id === id)?.role ?? 'edit'),
  canManage: (id) => state.spaces.find((s) => s.id === id)?.role === 'full',
  page: (id) => state.pages.get(id) || state.rowPages.get(id) || null,
  /** Page de ligne (contenu d'une ligne de base) : `{ baseId, rowId, baseTitle }`, sinon null. */
  rowOf: (id) => state.rowPages.get(id)?.row ?? null,
  pagesIn: (spaceId) => all().filter((p) => p.spaceId === spaceId),
  children: (spaceId, parentId = null) => all().filter((p) => p.spaceId === spaceId && (p.parentId || null) === parentId).sort(byPosition),

  ancestors(id) {
    const out = [];
    const seen = new Set();
    let p = state.pages.get(id) || state.rowPages.get(id); // une page de ligne a pour parent sa base
    while (p?.parentId && !seen.has(p.parentId)) {
      seen.add(p.parentId);
      p = state.pages.get(p.parentId);
      if (p) out.unshift(p);
    }
    return out;
  },

  descendants(id) {
    const out = [];
    const walk = (pid) => { for (const p of all()) if (p.parentId === pid) { out.push(p); walk(p.id); } };
    walk(id);
    return out;
  },

  isDescendant: (id, ancestorId) => store.ancestors(id).some((a) => a.id === ancestorId),
  favorites: () => all().filter((p) => p.favorite).sort((a, b) => a.title.localeCompare(b.title)),
  recent: (spaceId = null, limit = 8) => all().filter((p) => !spaceId || p.spaceId === spaceId).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit),

  // ---- Pages ------------------------------------------------------------
  async fetchPage(id) {
    const page = await api.get(`/pages/${id}`);
    setMeta(page);
    return page;
  },

  /** @param {{ spaceId?: string, parentId?: string | null, title?: string, icon?: string, content?: object, afterId?: string }} [input] */
  async createPage({ spaceId, parentId = null, title = '', icon = '', content, afterId } = {}) {
    // Une icône image appartient à sa page : elle ne se reprend pas à la création (modèle, copie), le serveur la refuserait.
    if (typeof icon === 'string' && icon.startsWith('img:')) icon = '';
    const page = await api.post('/pages', { spaceId, parentId, title, icon, ...(content ? { content } : {}), ...(afterId ? { afterId } : {}) });
    setMeta(page);
    emit({ type: 'page', id: page.id, source: 'create' });
    return page.id;
  },

  // `baseVersion` : version connue de la page, envoyée en If-Match (v2+ : 412 si elle a changé entre-temps).
  async updatePage(id, patch) {
    const { baseVersion, ...body } = patch;
    const meta = await api.patch(`/pages/${id}`, body, baseVersion ? { 'If-Match': `"${baseVersion}"` } : undefined);
    setMeta(meta);
    emit({ type: 'page', id, source: 'local' });
    return meta;
  },

  /** Importe l'icône image d'une page (base64 sans préfixe « data: ») ; le serveur renvoie la page avec sa nouvelle icône. */
  async setIconImage(id, base64) {
    const meta = await api.put(`/pages/${id}/icon-image`, { image: base64 });
    setMeta(meta);
    emit({ type: 'page', id, source: 'local' });
    return meta;
  },

  /** Retire l'icône image d'une page (l'icône redevient vide), puis relit la page pour connaître sa nouvelle version. */
  async removeIconImage(id) {
    await api.del(`/pages/${id}/icon-image`);
    const page = state.pages.get(id);
    if (page) state.pages.set(id, { ...page, icon: '' });
    try { await store.fetchPage(id); } catch { /* la version sera rattrapée par l'événement distant */ }
    emit({ type: 'page', id, source: 'local' });
  },

  async movePage(id, parentId, index, spaceId) {
    const page = state.pages.get(id);
    if (!page) return;
    // Mise à jour optimiste, annulée par un rechargement en cas d'erreur.
    const target = spaceId || page.spaceId;
    const siblings = store.children(target, parentId).filter((p) => p.id !== id);
    siblings.splice(Math.min(index ?? siblings.length, siblings.length), 0, page);
    siblings.forEach((p, i) => { p.position = i; });
    page.parentId = parentId;
    if (spaceId && spaceId !== page.spaceId) for (const p of [page, ...store.descendants(id)]) p.spaceId = spaceId;
    emit({ type: 'move', id });
    try {
      setMeta(await api.post(`/pages/${id}/move`, { parentId, index, ...(spaceId ? { spaceId } : {}) }));
    } catch (err) {
      await store.load();
      throw err;
    }
  },

  async duplicatePage(id) {
    const meta = await api.post(`/pages/${id}/duplicate`);
    await store.load();
    return meta.id;
  },

  async trashPage(id) {
    await api.del(`/pages/${id}`);
    for (const p of [state.pages.get(id), ...store.descendants(id)]) if (p) state.pages.delete(p.id);
    emit({ type: 'trash', id });
  },

  async restorePage(id) {
    await api.post(`/pages/${id}/restore`);
    await store.load();
  },

  trashed: () => api.get('/trash'),
  destroyPage: (id) => api.del(`/pages/${id}/permanent`),
  emptyTrash: () => api.del('/trash'),

  async toggleFavorite(id) {
    const page = state.pages.get(id);
    if (!page) return;
    await (page.favorite ? api.del(`/pages/${id}/favorite`) : api.put(`/pages/${id}/favorite`));
    page.favorite = !page.favorite;
    emit({ type: 'page', id, source: 'meta' });
  },

  versions: (id) => api.get(`/pages/${id}/versions`),
  version: (id, versionId) => api.get(`/pages/${id}/versions/${versionId}`),
  async restoreVersion(id, versionId) {
    const meta = await api.post(`/pages/${id}/versions/${versionId}/restore`);
    setMeta(meta);
    emit({ type: 'page', id, source: 'restore' });
    return meta;
  },

  search: async (q, spaceId, label) => (await api.get(`/search?q=${encodeURIComponent(q)}&limit=40${spaceId ? `&spaceId=${encodeURIComponent(spaceId)}` : ''}${label ? `&label=${encodeURIComponent(label)}` : ''}`)).items,
  byLabel: async (label, spaceId) => (await api.get(`/pages?label=${encodeURIComponent(label)}&limit=40${spaceId ? `&spaceId=${encodeURIComponent(spaceId)}` : ''}`)).items,

  // ---- Espaces ----------------------------------------------------------
  async createSpace(input) {
    const space = await api.post('/spaces', input);
    state.spaces.push(space);
    emit({ type: 'space', id: space.id });
    return space.id;
  },

  async updateSpace(id, patch) {
    const space = await api.patch(`/spaces/${id}`, patch);
    state.spaces = state.spaces.map((s) => (s.id === id ? space : s));
    emit({ type: 'space', id });
  },

  /** Mon espace personnel (créé s'il n'existe pas et si l'instance l'autorise). */
  async createPersonalSpace() {
    const space = await api.post('/spaces/personal');
    if (!state.spaces.some((s) => s.id === space.id)) state.spaces.push(space);
    emit({ type: 'space', id: space.id });
    return space.id;
  },
  async deletePersonalSpace(reauth) {
    await api.post('/spaces/personal/delete', { reauth });
    await store.load();
  },
  personalSpace: (userId) => state.spaces.find((s) => s.kind === 'personal' && s.ownerId === userId) || null,

  async deleteSpace(id) {
    await api.del(`/spaces/${id}`);
    await store.load();
  },
};
