// Accès aux pages : arborescence, versions, corbeille, recherche plein texte.
// Toutes les requêtes sont préparées ; les contrôles d'accès se font dans les routes.
import { type DB, foldText } from '../db.js';
import type { AttachmentCloner } from './attachments.js';
import { type DocNode, docText, emptyDoc, sanitizeDoc } from './content.js';
import { copyBaseData } from './bases.js';
import { HttpError, newId } from './http.js';
import { assertIconForPage, copyIconImage, dropStaleIconImage, textIcon } from './page-icons.js';
import { dropEmptySources, freshSources, moveIndexToSpace, syncIndex } from './synced-blocks.js';

const VERSION_WINDOW = 5 * 60_000;
const VERSION_MAX = 50;

export interface PageRow {
  seq: number;
  id: string;
  space_id: string;
  parent_id: string | null;
  position: number;
  title: string;
  icon: string;
  content: string;
  text: string;
  full_width: number;
  version: number;
  created_at: number;
  created_by: string | null;
  updated_at: number;
  updated_by: string | null;
  deleted_at: number | null;
  trash_root: string | null;
  kind: 'doc' | 'base';
  /** Ligne de base dont cette page est le contenu (page de ligne, cachée des listes) ; null pour une page ordinaire. */
  row_id: string | null;
  updated_by_name?: string | null;
  /** Titre de la base (page parente) d'une page de ligne, lu par getPageRow. */
  base_title?: string | null;
}

/**
 * Fragment SQL des listes de pages : écarte les pages de ligne (contenu d'une ligne de base, rangé sous la base). Elles ne
 * s'ouvrent que par leur ligne ou par leur identifiant ; la recherche plein texte les garde (résultat avec `row`).
 * `alias` : alias de la table pages dans la requête (constante du code, jamais une entrée).
 */
export const notRowPage = (alias = '') => `${alias ? `${alias}.` : ''}row_id IS NULL`;

export const getPageRow = (db: DB, id: string) =>
  db.prepare(
    `SELECT p.*, u.name AS updated_by_name,
            CASE WHEN p.row_id IS NOT NULL THEN (SELECT b.title FROM pages b WHERE b.id = p.parent_id) END AS base_title
     FROM pages p LEFT JOIN users u ON u.id = p.updated_by WHERE p.id = ?`,
  ).get(id) as PageRow | undefined;

export function toMeta(row: PageRow, favorite = false) {
  return {
    id: row.id,
    spaceId: row.space_id,
    parentId: row.parent_id,
    position: row.position,
    title: row.title,
    icon: row.icon,
    fullWidth: !!row.full_width,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by_name ?? null,
    excerpt: row.text.slice(0, 200),
    deletedAt: row.deleted_at,
    trashRoot: row.trash_root,
    kind: row.kind,
    favorite,
  };
}

// `row` : pour une page de ligne, la base et la ligne qu'elle complète (fil d'Ariane du client). La page n'est lisible que si
// la base l'est (droits hérités par la chaîne des parents, pas de permission propre) : le titre de la base peut être rendu.
export const toPage = (row: PageRow, favorite = false) => ({
  ...toMeta(row, favorite),
  row: row.row_id && row.parent_id ? { baseId: row.parent_id, rowId: row.row_id, baseTitle: row.base_title ?? '' } : null,
  content: JSON.parse(row.content) as DocNode,
});

const favoritesOf = (db: DB, userId: string | null) =>
  new Set(userId ? (db.prepare('SELECT page_id FROM favorites WHERE user_id = ?').all(userId) as { page_id: string }[]).map((r) => r.page_id) : []);

export function listPages(db: DB, spaceIds: string[], userId: string | null, { trashed = false } = {}) {
  // Métadonnées seulement : ni le contenu JSON ni le texte complet ne sont lus (200 caractères d'extrait suffisent).
  const rows = db.prepare(
    `SELECT p.seq, p.id, p.space_id, p.parent_id, p.position, p.title, p.icon, '' AS content, substr(p.text, 1, 200) AS text,
            p.full_width, p.version, p.created_at, p.created_by, p.updated_at, p.updated_by, p.deleted_at, p.trash_root, p.kind, p.row_id,
            u.name AS updated_by_name FROM pages p LEFT JOIN users u ON u.id = p.updated_by
     WHERE p.space_id IN (SELECT value FROM json_each(?)) AND ${notRowPage('p')}
       AND ${trashed ? 'p.deleted_at IS NOT NULL AND p.trash_root = p.id' : 'p.deleted_at IS NULL'}
     ORDER BY p.space_id, p.parent_id, p.position, p.created_at`,
  ).all(JSON.stringify(spaceIds)) as PageRow[];
  const favs = favoritesOf(db, userId);
  return rows.map((r) => toMeta(r, favs.has(r.id)));
}

export const isFavorite = (db: DB, userId: string | null, pageId: string) =>
  !!userId && !!db.prepare('SELECT 1 FROM favorites WHERE user_id = ? AND page_id = ?').get(userId, pageId);

function siblings(db: DB, spaceId: string, parentId: string | null, excludeId?: string) {
  return (db.prepare(
    `SELECT id, position FROM pages WHERE space_id = ? AND parent_id IS ? AND deleted_at IS NULL AND ${notRowPage()} ORDER BY position, created_at`,
  ).all(spaceId, parentId) as { id: string; position: number }[]).filter((s) => s.id !== excludeId);
}

function descendantIds(db: DB, id: string): string[] {
  return (db.prepare(
    `WITH RECURSIVE tree(id) AS (SELECT id FROM pages WHERE parent_id = ? UNION ALL SELECT p.id FROM pages p JOIN tree t ON p.parent_id = t.id)
     SELECT id FROM tree`,
  ).all(id) as { id: string }[]).map((r) => r.id);
}

function assertParent(db: DB, spaceId: string, parentId: string | null, movingId?: string) {
  if (!parentId) return;
  const parent = getPageRow(db, parentId);
  if (!parent || parent.deleted_at) throw new HttpError(400, 'Page parente introuvable');
  if (parent.space_id !== spaceId) throw new HttpError(400, 'La page parente appartient à un autre espace');
  // Une page de ligne n'a pas de sous-page : celle-ci serait absente de l'arborescence.
  if (parent.row_id) throw new HttpError(400, 'Une page de ligne n’a pas de sous-page');
  if (movingId && (parentId === movingId || descendantIds(db, movingId).includes(parentId))) {
    throw new HttpError(400, 'Impossible de déplacer une page dans l’une de ses sous-pages');
  }
}

function recordVersion(db: DB, row: PageRow, userId: string | null, force = false) {
  const now = Date.now();
  const last = db.prepare('SELECT id, created_by, session_start FROM page_versions WHERE page_id = ? ORDER BY id DESC LIMIT 1')
    .get(row.id) as { id: number; created_by: string | null; session_start: number } | undefined;
  if (!force && last && last.created_by === userId && now - last.session_start < VERSION_WINDOW) {
    db.prepare('UPDATE page_versions SET title = ?, content = ?, created_at = ? WHERE id = ?').run(row.title, row.content, now, last.id);
  } else {
    db.prepare('INSERT INTO page_versions (page_id, title, content, created_at, created_by, session_start) VALUES (?, ?, ?, ?, ?, ?)')
      .run(row.id, row.title, row.content, now, userId, now);
    db.prepare(
      `DELETE FROM page_versions WHERE page_id = ? AND id NOT IN (SELECT id FROM page_versions WHERE page_id = ? ORDER BY id DESC LIMIT ?)`,
    ).run(row.id, row.id, VERSION_MAX);
  }
}

export interface CreatePageInput {
  spaceId: string;
  parentId?: string | null;
  title?: string;
  icon?: string;
  content?: unknown;
  afterId?: string | null;
  kind?: 'doc' | 'base';
}

// `cloner` : copie les pièces jointes citées par le contenu et les rattache à la nouvelle page (copie, duplication, modèle).
// Une icône image (`img:`) n'est jamais reprise telle quelle : la nouvelle page ne possède encore aucune image (voir copyIconImage).
export function createPage(db: DB, input: CreatePageInput, userId: string | null, cloner?: AttachmentCloner) {
  return db.transaction(() => {
    const parentId = input.parentId ?? null;
    assertParent(db, input.spaceId, parentId);
    // Une nouvelle page ne reprend jamais un identifiant de bloc synchronisé reçu (modèle, duplication, copie, client) : ses sources
    // reçoivent des identifiants neufs, ses copies gardent le leur.
    const doc = input.content ? freshSources(sanitizeDoc(input.content)) : emptyDoc();
    const sibs = siblings(db, input.spaceId, parentId);
    let position = sibs.length ? sibs[sibs.length - 1].position + 1 : 0;
    const afterIdx = input.afterId ? sibs.findIndex((s) => s.id === input.afterId) : -1;
    if (afterIdx >= 0) {
      const shift = db.prepare('UPDATE pages SET position = ? WHERE id = ?');
      sibs.slice(afterIdx + 1).forEach((s, i) => shift.run(sibs[afterIdx].position + 2 + i, s.id));
      position = sibs[afterIdx].position + 1;
    }
    const now = Date.now();
    const id = newId();
    db.prepare(
      `INSERT INTO pages (id, space_id, parent_id, position, title, icon, content, text, created_at, created_by, updated_at, updated_by, kind)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, input.spaceId, parentId, position, input.title ?? '', textIcon(input.icon), JSON.stringify(doc), docText(doc), now, userId, now, userId, input.kind ?? 'doc');
    if (cloner) {
      // La page doit exister avant ses pièces jointes (clé étrangère) : le contenu réécrit est enregistré ensuite.
      const copied = cloner.clone(doc, { pageId: id });
      if (JSON.stringify(copied) !== JSON.stringify(doc)) db.prepare('UPDATE pages SET content = ? WHERE id = ?').run(JSON.stringify(copied), id);
    }
    syncIndex(db, id, input.spaceId, doc);
    const row = getPageRow(db, id)!;
    recordVersion(db, row, userId, true);
    return row;
  })();
}

export interface UpdatePageInput {
  title?: string;
  icon?: string;
  content?: unknown;
  fullWidth?: boolean;
  baseVersion?: number;
}

// `cloner` : une pièce jointe d'une autre page (ou d'un modèle) citée par le contenu est copiée dans cette page si l'auteur peut la
// lire, sinon la citation est retirée. La page ne dépend ainsi jamais des fichiers d'une autre page.
// Blocs synchronisés : une source qui reprend l'identifiant d'une autre page est refusée (409) ; `freshSyncedIds` (contenu importé)
// donne à toutes les sources un identifiant neuf.
export function updatePage(db: DB, id: string, input: UpdatePageInput, userId: string | null, cloner?: AttachmentCloner, opts: { freshSyncedIds?: boolean } = {}) {
  return db.transaction(() => {
    const current = getPageRow(db, id);
    if (!current || current.deleted_at) throw new HttpError(404, 'Page introuvable');
    if (input.baseVersion !== undefined && input.baseVersion !== current.version) {
      throw new HttpError(409, 'La page a été modifiée entre-temps', {
        version: current.version,
        updatedAt: current.updated_at,
        updatedBy: current.updated_by_name ?? null,
      });
    }
    // Le texte d'une base vient de ses cellules : le contenu d'éditeur n'a pas de sens pour elle.
    if (current.kind === 'base' && input.content !== undefined) throw new HttpError(422, 'Le contenu d’une base se modifie par ses lignes');
    const next = { ...current };
    // Le titre d'une page de ligne suit la ligne (sens ligne vers page seulement) : un titre reçu est ignoré.
    if (input.title !== undefined && !current.row_id) next.title = input.title;
    if (input.icon !== undefined) {
      // Icône image : seulement celle de cette page. L'image que l'icône ne désigne plus est retirée.
      assertIconForPage(db, id, input.icon);
      if (input.icon !== current.icon) dropStaleIconImage(db, id, input.icon);
      next.icon = input.icon;
    }
    if (input.fullWidth !== undefined) next.full_width = input.fullWidth ? 1 : 0;
    if (input.content !== undefined) {
      let doc = sanitizeDoc(input.content);
      if (opts.freshSyncedIds) doc = freshSources(doc);
      // Le copieur peut retirer le seul bloc d'une source (pièce jointe illisible, manquante, quota) : la source vide disparaît.
      if (cloner) doc = dropEmptySources(cloner.clone(doc, { pageId: id }, { dropUnreadable: true }));
      syncIndex(db, id, current.space_id, doc);
      next.content = JSON.stringify(doc);
      next.text = docText(doc);
    }
    const contentChanged = next.content !== current.content || next.title !== current.title;
    next.version = current.version + 1;
    next.updated_at = contentChanged ? Date.now() : current.updated_at;
    next.updated_by = contentChanged ? userId : current.updated_by;
    db.prepare(
      `UPDATE pages SET title = ?, icon = ?, content = ?, text = ?, full_width = ?, version = ?, updated_at = ?, updated_by = ? WHERE id = ?`,
    ).run(next.title, next.icon, next.content, next.text, next.full_width, next.version, next.updated_at, next.updated_by, id);
    const row = getPageRow(db, id)!;
    if (contentChanged) recordVersion(db, row, userId);
    return row;
  })();
}

/**
 * Version de l'historique pour un contenu qui n'a pas pu être enregistré dans la page (co-édition rechargée après une modification
 * venue d'ailleurs) : rien n'est perdu, la version peut être restaurée. Aucune si le contenu est celui de la page.
 */
export function recordSnapshotVersion(db: DB, pageId: string, doc: DocNode, userId: string | null) {
  const row = getPageRow(db, pageId);
  if (!row || row.deleted_at) return false;
  const content = JSON.stringify(doc);
  if (content === row.content) return false;
  recordVersion(db, { ...row, content }, userId, true);
  return true;
}

export function movePage(db: DB, id: string, input: { parentId: string | null; index?: number; spaceId?: string }) {
  return db.transaction(() => {
    const page = getPageRow(db, id);
    if (!page || page.deleted_at) throw new HttpError(404, 'Page introuvable');
    if (page.row_id) throw new HttpError(409, 'Une page de ligne reste sous sa base');
    const spaceId = input.spaceId ?? (input.parentId ? getPageRow(db, input.parentId)?.space_id : page.space_id) ?? page.space_id;
    assertParent(db, spaceId, input.parentId, id);
    const sibs = siblings(db, spaceId, input.parentId, id);
    const index = Math.max(0, Math.min(input.index ?? sibs.length, sibs.length));
    sibs.splice(index, 0, { id, position: 0 });
    const setPos = db.prepare('UPDATE pages SET position = ? WHERE id = ?');
    sibs.forEach((s, i) => setPos.run(i, s.id));
    db.prepare('UPDATE pages SET parent_id = ?, version = version + 1 WHERE id = ?').run(input.parentId, id);
    if (spaceId !== page.space_id) {
      const ids = [id, ...descendantIds(db, id)];
      db.prepare('UPDATE pages SET space_id = ? WHERE id IN (SELECT value FROM json_each(?))').run(spaceId, JSON.stringify(ids));
      moveIndexToSpace(db, ids, spaceId);
      // Changer d'espace change qui gouverne la page : ses liens publics (et ceux de ses sous-pages) ne la suivent pas.
      db.prepare('DELETE FROM page_shares WHERE page_id IN (SELECT value FROM json_each(?))').run(JSON.stringify(ids));
      db.prepare('DELETE FROM base_ical_feeds WHERE base_id IN (SELECT value FROM json_each(?))').run(JSON.stringify(ids));
      // Ni les liens de formulaires : l'espace d'arrivée décide de nouveau (réglage, restriction).
      db.prepare('UPDATE base_forms SET token_hash = NULL, link_created_at = NULL WHERE base_id IN (SELECT value FROM json_each(?))').run(JSON.stringify(ids));
    }
    return { row: getPageRow(db, id)!, fromSpaceId: page.space_id };
  })();
}

export function duplicatePage(db: DB, id: string, userId: string | null, cloner?: AttachmentCloner) {
  const src = getPageRow(db, id);
  if (!src || src.deleted_at) throw new HttpError(404, 'Page introuvable');
  // Une ligne n'a qu'une page : dupliquer la ligne (ou la base) est la seule façon de copier ce contenu à sa place.
  if (src.row_id) throw new HttpError(409, 'Une page de ligne ne se duplique pas : dupliquez la base');
  return db.transaction(() => {
    const copy = createPage(db, {
      spaceId: src.space_id,
      parentId: src.parent_id,
      title: `${src.title || 'Sans titre'} (copie)`,
      icon: src.icon,
      content: JSON.parse(src.content),
      afterId: id,
      kind: src.kind,
    }, userId, cloner);
    copyIconImage(db, id, src.icon, copy.id, userId, cloner);
    if (src.kind === 'base') copyBaseData(db, id, copy.id, userId, cloner);
    // La copie reste aussi restreinte que la source : sinon dupliquer une page cachée la rendrait visible à tout le parent.
    db.prepare('INSERT INTO page_acl (page_id, user_id, level) SELECT ?, user_id, level FROM page_acl WHERE page_id = ?').run(copy.id, id);
    db.prepare('INSERT INTO page_acl_groups (page_id, group_id, level) SELECT ?, group_id, level FROM page_acl_groups WHERE page_id = ?').run(copy.id, id);
    db.prepare('INSERT INTO page_labels (page_id, name, created_at, created_by) SELECT ?, name, created_at, created_by FROM page_labels WHERE page_id = ?').run(copy.id, id);
    return getPageRow(db, copy.id)!;
  })();
}

export function trashPage(db: DB, id: string) {
  db.transaction(() => {
    const ids = [id, ...descendantIds(db, id)];
    db.prepare('UPDATE pages SET deleted_at = ?, trash_root = ? WHERE id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL')
      .run(Date.now(), id, JSON.stringify(ids));
    // Une base à la corbeille perd son flux iCalendar : une restauration ne rouvre pas l'adresse secrète.
    db.prepare('DELETE FROM base_ical_feeds WHERE base_id IN (SELECT value FROM json_each(?))').run(JSON.stringify(ids));
    // Ni ses liens de formulaires (la configuration reste, le lien est à recréer).
    db.prepare('UPDATE base_forms SET token_hash = NULL, link_created_at = NULL WHERE base_id IN (SELECT value FROM json_each(?))').run(JSON.stringify(ids));
  })();
}

export function restorePage(db: DB, id: string) {
  return db.transaction(() => {
    const root = getPageRow(db, id);
    if (!root || root.trash_root !== id) throw new HttpError(404, 'Page introuvable dans la corbeille');
    db.prepare('UPDATE pages SET deleted_at = NULL, trash_root = NULL WHERE trash_root = ?').run(id);
    const parent = root.parent_id ? getPageRow(db, root.parent_id) : null;
    const parentId = parent && !parent.deleted_at ? parent.id : null;
    const sibs = siblings(db, root.space_id, parentId, id);
    db.prepare('UPDATE pages SET parent_id = ?, position = ? WHERE id = ?')
      .run(parentId, sibs.length ? sibs[sibs.length - 1].position + 1 : 0, id);
    return getPageRow(db, id)!;
  })();
}

// Suppression définitive : uniquement depuis la corbeille. Les sous-pages suivent (ON DELETE CASCADE).
export function destroyPage(db: DB, id: string) {
  const root = getPageRow(db, id);
  if (!root || root.trash_root !== id) throw new HttpError(409, 'Seule une page de la corbeille peut être supprimée définitivement');
  db.prepare('DELETE FROM pages WHERE id = ?').run(id);
  return root;
}

export function listVersions(db: DB, pageId: string) {
  return (db.prepare(
    `SELECT v.id, v.title, v.created_at, u.name AS author, length(v.content) AS size
     FROM page_versions v LEFT JOIN users u ON u.id = v.created_by WHERE v.page_id = ? ORDER BY v.id DESC`,
  ).all(pageId) as { id: number; title: string; created_at: number; author: string | null; size: number }[])
    .map((v) => ({ id: v.id, title: v.title, createdAt: v.created_at, author: v.author, size: v.size }));
}

export function getVersion(db: DB, pageId: string, versionId: number) {
  const v = db.prepare(
    `SELECT v.id, v.title, v.content, v.created_at, u.name AS author FROM page_versions v
     LEFT JOIN users u ON u.id = v.created_by WHERE v.page_id = ? AND v.id = ?`,
  ).get(pageId, versionId) as { id: number; title: string; content: string; created_at: number; author: string | null } | undefined;
  if (!v) throw new HttpError(404, 'Version introuvable');
  return { id: v.id, title: v.title, createdAt: v.created_at, author: v.author, content: JSON.parse(v.content) as DocNode };
}

// Convertit une saisie libre en requête FTS5 sûre : uniquement des termes entre guillemets.
export function ftsQuery(input: string, operator: 'AND' | 'OR' = 'AND', maxTerms = 10) {
  const terms = [...new Set((input.normalize('NFC').match(/[\p{L}\p{N}]+/gu) ?? []).map((t) => t.toLowerCase()))]
    .filter((t) => t.length >= (operator === 'OR' ? 3 : 1))
    .slice(0, maxTerms)
    .map((t) => `"${t.slice(0, 40)}"*`);
  return terms.length ? terms.join(` ${operator} `) : null;
}

// `row` : résultat qui est une page de ligne (contenu d'une ligne de base) ; le client l'ouvre depuis sa base et sa ligne.
type SearchHit = { id: string; spaceId: string; parentId: string | null; title: string; icon: string; updatedAt: number; text: string; snippet: string; rank: number; row: { baseId: string; rowId: string } | null };

// `offset` permet la lecture par lots (ordre stable) ; `withText` à false évite de charger le texte intégral quand seul l'extrait
// sert (recherche paginée). Ordre : titre exactement égal à la requête (sans casse ni accents), puis titre qui la contient, puis le
// reste ; dans chaque groupe, la pertinence (bm25) puis le numéro de page. L'ordre ne dépend que de la requête et des données :
// les lots successifs (et les curseurs) restent cohérents.
export function searchPages(db: DB, query: string, spaceIds: string[], limit = 20, operator: 'AND' | 'OR' = 'AND', label: string | null = null, offset = 0, withText = true) {
  const match = ftsQuery(query, operator);
  if (!match) return [];
  const folded = foldText(query);
  const rows = db.prepare(
    `SELECT p.id, p.space_id AS spaceId, p.parent_id AS parentId, p.title, p.icon, p.updated_at AS updatedAt, ${withText ? 'p.text' : "'' AS text"}, p.row_id AS rowId,
            snippet(pages_fts, 1, char(2), char(3), '…', 20) AS snippet, bm25(pages_fts, 8.0, 1.0) AS rank,
            CASE WHEN fold_fr(p.title) = @q THEN 0 WHEN instr(fold_fr(p.title), @q) > 0 THEN 1 ELSE 2 END AS tier
     FROM pages_fts JOIN pages p ON p.seq = pages_fts.rowid
     WHERE pages_fts MATCH @match AND p.deleted_at IS NULL AND p.space_id IN (SELECT value FROM json_each(@spaces))
       AND (@label IS NULL OR EXISTS (SELECT 1 FROM page_labels l WHERE l.page_id = p.id AND l.name = @label))
     ORDER BY tier, rank, p.seq LIMIT @limit OFFSET @offset`,
  ).all({ match, spaces: JSON.stringify(spaceIds), label, limit, offset, q: folded || '\u0000' }) as (Omit<SearchHit, 'row'> & { tier: number; rowId: string | null })[];
  // Pages de ligne : trouvables (elles se lisent avec la base), avec de quoi les ouvrir.
  return rows.map(({ tier: _tier, rowId, ...r }): SearchHit => ({ ...r, row: rowId && r.parentId ? { baseId: r.parentId, rowId } : null }));
}
