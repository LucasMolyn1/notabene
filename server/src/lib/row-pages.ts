// Pages de ligne : chaque ligne d'une base peut avoir une page de contenu (éditeur, versions, commentaires, pièces jointes).
// Modèle : page ordinaire (`kind = 'doc'`) rangée sous la base (parent_id = base, même espace), marquée par `pages.row_id`,
// créée à la demande et au plus une par ligne (index unique). Elle est cachée de toutes les listes de pages (voir notRowPage) :
// on l'ouvre par sa ligne ou par son identifiant. Ses droits sont ceux de la base, par la chaîne des parents (pas de
// permission propre, pas de partage public) ; elle suit la base à la corbeille, à la restauration et dans un changement
// d'espace ; supprimer la ligne la supprime (ON DELETE CASCADE, définitif comme la ligne).
// Le titre de la page est celui de la ligne (première colonne Texte), recopié à chaque écriture de la ligne (sens ligne vers page).
// Ce fichier ne contrôle pas l'accès : les routes ouvrent la base par loadReadablePage / loadWritablePage.
import type { DB } from '../db.js';
import type { AttachmentCloner } from './attachments.js';
import { type DocNode, stripCommentAnchors } from './content.js';
import { HttpError } from './http.js';
import { copyIconImage } from './page-icons.js';
import { createPage, type PageRow } from './pages.js';

const MAX_TITLE = 300;

/** Identifiant de la première colonne Texte de la base (titre des lignes), dans l'ordre des colonnes. */
const titleColumn = (db: DB, baseId: string) =>
  (db.prepare("SELECT id FROM base_properties WHERE base_id = ? AND type = 'text' ORDER BY position, created_at LIMIT 1").get(baseId) as { id: string } | undefined)?.id ?? null;

/** Titre d'une ligne : sa cellule de première colonne Texte, sur une seule ligne et bornée à la longueur d'un titre de page, sinon vide. */
function titleOf(column: string | null, vals: string): string {
  if (!column) return '';
  const v = (JSON.parse(vals) as Record<string, unknown>)[column];
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE) : '';
}

/** Budget de clonage des pages de ligne pour UNE opération de copie (toutes les bases copiées comprises) : nombre de pages et volume de contenu. */
export interface RowCopyBudget { pages: number; bytes: number }
export const newRowCopyBudget = (): RowCopyBudget => ({ pages: 500, bytes: 20_000_000 });

/** Page de ligne existante (hors corbeille ou non), ou null. La ligne doit appartenir à la base (pas d'accès croisé). */
export const rowPageOf = (db: DB, baseId: string, rowId: string): string | null =>
  (db.prepare('SELECT id FROM pages WHERE row_id = ? AND parent_id = ?').get(rowId, baseId) as { id: string } | undefined)?.id ?? null;

/** Vérifie que la ligne appartient à la base ; 404 sinon (une ligne d'une autre base est introuvable ici). */
export function assertRowOf(db: DB, baseId: string, rowId: string): { vals: string } {
  const row = db.prepare('SELECT vals FROM base_rows WHERE id = ? AND base_id = ?').get(rowId, baseId) as { vals: string } | undefined;
  if (!row) throw new HttpError(404, 'Ligne introuvable');
  return row;
}

/**
 * Page de ligne, créée si elle n'existe pas (idempotent : un second appel rend la même page). `base` est la base déjà ouverte
 * en écriture par la route.
 */
export function ensureRowPage(db: DB, base: PageRow, rowId: string, userId: string | null): { id: string; created: boolean } {
  return db.transaction(() => {
    const row = assertRowOf(db, base.id, rowId);
    const existing = rowPageOf(db, base.id, rowId);
    if (existing) return { id: existing, created: false };
    const page = createPage(db, { spaceId: base.space_id, parentId: base.id, title: titleOf(titleColumn(db, base.id), row.vals) }, userId);
    db.prepare('UPDATE pages SET row_id = ? WHERE id = ?').run(rowId, page.id);
    return { id: page.id, created: true };
  })();
}

/**
 * Recopie le titre des lignes dans leurs pages (toutes les pages de ligne de la base, ou celles des lignes `rowIds`). Le numéro
 * de version de la page ne change pas : le titre n'est pas un contenu d'éditeur, une modification en cours n'est pas refusée.
 */
export function syncRowPageTitles(db: DB, baseId: string, rowIds?: string[]): void {
  const pages = db.prepare(
    `SELECT p.id, p.title, r.vals FROM pages p JOIN base_rows r ON r.id = p.row_id
     WHERE p.parent_id = ? AND r.base_id = ? AND (? IS NULL OR p.row_id IN (SELECT value FROM json_each(?)))`,
  ).all(baseId, baseId, rowIds ? 1 : null, JSON.stringify(rowIds ?? [])) as { id: string; title: string; vals: string }[];
  if (!pages.length) return;
  const column = titleColumn(db, baseId);
  const upd = db.prepare('UPDATE pages SET title = ? WHERE id = ?');
  for (const p of pages) {
    const title = titleOf(column, p.vals);
    if (title !== p.title) upd.run(title, p.id);
  }
}

/**
 * Copie de base (duplication, copie de page) : chaque page de ligne de la source est reclonée pour la ligne correspondante de la
 * copie (`rowMap` : ancienne ligne vers nouvelle), avec son contenu (sans ancres de commentaires : les commentaires ne sont pas
 * copiés), son icône et ses pièces jointes (copieur de l'appelant : droits de lecture et quotas). Les mentions déjà notifiées
 * ne le sont pas de nouveau.
 */
export function cloneRowPages(db: DB, srcId: string, dstId: string, rowMap: Map<string, string>, userId: string | null, cloner?: AttachmentCloner, budget: RowCopyBudget = newRowCopyBudget()): number {
  const dst = db.prepare('SELECT space_id FROM pages WHERE id = ?').get(dstId) as { space_id: string } | undefined;
  if (!dst) return 0;
  const sources = db.prepare(
    `SELECT p.id, p.row_id, p.title, p.icon, p.content FROM pages p JOIN base_rows r ON r.id = p.row_id
     WHERE p.parent_id = ? AND r.base_id = ? AND p.deleted_at IS NULL ORDER BY r.position, r.created_at`,
  ).all(srcId, srcId) as { id: string; row_id: string; title: string; icon: string; content: string }[];
  let n = 0;
  for (const s of sources) {
    const rowId = rowMap.get(s.row_id);
    if (!rowId) continue;
    budget.pages--;
    budget.bytes -= s.content.length;
    if (budget.pages < 0 || budget.bytes < 0) throw new HttpError(413, 'Trop de pages de ligne à copier');
    const copy = createPage(db, {
      spaceId: dst.space_id, parentId: dstId, title: s.title, icon: s.icon, content: stripCommentAnchors(JSON.parse(s.content) as DocNode),
    }, userId, cloner);
    db.prepare('UPDATE pages SET row_id = ? WHERE id = ?').run(rowId, copy.id);
    copyIconImage(db, s.id, s.icon, copy.id, userId, cloner);
    db.prepare('INSERT INTO page_mentions (page_id, user_id, notified_at) SELECT ?, user_id, notified_at FROM page_mentions WHERE page_id = ?').run(copy.id, s.id);
    n++;
  }
  return n;
}
