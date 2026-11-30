// Partage public d'une page par lien (sans compte). Rien n'est définitif : à chaque lecture on revérifie que le partage est
// permis (réglage d'instance, réglage de l'espace), que la page existe hors corbeille et qu'elle n'a pas été restreinte depuis.
// Le visiteur ne reçoit que du contenu assaini : pas de nom de personne (mentions), pas de titre d'une page non partagée, pas
// d'ancre de commentaire.
import type { DB } from '../db.js';
import type { DocNode } from './content.js';
import { canReadPage, entriesOf, governingPage } from './page-acl.js';

const KEY = 'public_sharing';
export const MAX_SHARED_DESCENDANTS = 500;
export const TOKEN_SHAPE = /^[A-Za-z0-9_-]{32,64}$/;

export const sharingEnabled = (db: DB): boolean => {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY) as { value: string } | undefined;
  try { return !!row && (JSON.parse(row.value) as { enabled?: boolean }).enabled === true; } catch { return false; }
};

/** Adresse sans le jeton (lien de partage, flux iCalendar ou formulaire d'une base), pour les journaux. */
export const maskShareToken = (url: string) => url.replace(/(\/(?:share|public\/shares|ical|form|public\/forms)\/)[^/?#]+/, '$1[jeton]');

/** En-têtes de l'enveloppe de l'application servie sur /share/<jeton>. */
export function shareShellHeaders(db: DB, url: string): Record<string, string> {
  const token = url.split('/')[2]?.split(/[?#]/)[0] ?? '';
  const found = activeShare(db, token);
  return { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-robots-tag': found?.share.indexing ? 'all' : 'noindex, nofollow' };
}

/**
 * Active ou coupe le partage public de l'instance. Couper retire tous les partages de pages (renvoie leur nombre), tous les flux
 * iCalendar des bases et tous les liens de partage d'espace : les réactiver ne fait rien réapparaître.
 */
export function setSharingEnabled(db: DB, enabled: boolean, userId: string): number {
  return db.transaction(() => {
    db.prepare(
      `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    ).run(KEY, JSON.stringify({ enabled }), Date.now(), userId);
    if (enabled) return 0;
    db.prepare('DELETE FROM base_ical_feeds').run();
    db.prepare('DELETE FROM space_shares').run();
    return db.prepare('DELETE FROM page_shares').run().changes;
  })();
}

export interface ShareRow {
  id: string; page_id: string; token: string; include_children: number; indexing: number; restricted_key: string | null;
  created_by: string | null; created_at: number; updated_at: number;
}
interface SharedPage { id: string; space_id: string; parent_id: string | null; title: string; icon: string; content: string; updated_at: number }

/**
 * Empreinte de la restriction qui gouverne une page : la page restreinte la plus proche et ses entrées. Null si la page n'est pas
 * restreinte. Elle sert à ne servir un lien confirmé pour une page restreinte que tant que la restriction n'a pas changé.
 */
export function restrictionKey(db: DB, pageId: string): string | null {
  const gov = governingPage(db, pageId);
  if (!gov) return null;
  const entries = entriesOf(db, gov).map((e) => `${e.userId ? 'u' : 'g'}:${e.userId ?? e.groupId}:${e.level}`).sort();
  return `${gov}|${entries.join(',')}`;
}

/** Le partage de `token`, s'il est encore valable, avec sa page racine. Sinon null (jamais de détail sur la raison). */
export function activeShare(db: DB, token: string): { share: ShareRow; page: SharedPage } | null {
  if (!TOKEN_SHAPE.test(token) || !sharingEnabled(db)) return null;
  const share = db.prepare('SELECT * FROM page_shares WHERE token = ?').get(token) as ShareRow | undefined;
  if (!share) return null;
  const page = db.prepare(
    `SELECT p.id, p.space_id, p.parent_id, p.title, p.icon, p.content, p.updated_at FROM pages p JOIN spaces s ON s.id = p.space_id
     WHERE p.id = ? AND p.deleted_at IS NULL AND p.kind = 'doc' AND p.row_id IS NULL AND s.sharing_enabled = 1`,
  ).get(share.page_id) as SharedPage | undefined;
  if (!page) return null;
  // Une page restreinte (ou dont la restriction a changé) depuis la confirmation n'est plus servie : il faut reconfirmer.
  const key = restrictionKey(db, page.id);
  if (key !== null && share.restricted_key !== key) return null;
  return { share, page };
}

/**
 * Sous-pages incluses dans le partage : toutes celles qui descendent de la racine, hors corbeille, sauf celles qui ont leurs
 * propres permissions (avec leur sous-arbre) : une restriction plus étroite que celle de la racine ne s'ouvre jamais.
 */
export function sharedDescendants(db: DB, rootId: string): { id: string; parentId: string | null; title: string; icon: string; position: number }[] {
  // Une page qui a ses propres permissions n'entre jamais dans le partage, ni son sous-arbre : on ne descend pas dedans (avant toute
  // limite, pour qu'une troncature ne puisse pas faire réapparaître un enfant dont le parent restreint a été coupé).
  const open = `p.kind = 'doc' AND p.row_id IS NULL AND NOT EXISTS (SELECT 1 FROM page_acl a WHERE a.page_id = p.id) AND NOT EXISTS (SELECT 1 FROM page_acl_groups g WHERE g.page_id = p.id)`;
  return db.prepare(
    `WITH RECURSIVE sub(id, depth) AS (
       SELECT p.id, 0 FROM pages p WHERE p.parent_id = ? AND p.deleted_at IS NULL AND ${open}
       UNION ALL SELECT p.id, sub.depth + 1 FROM pages p JOIN sub ON p.parent_id = sub.id WHERE p.deleted_at IS NULL AND sub.depth < 50 AND ${open})
     SELECT p.id, p.parent_id AS parentId, p.title, p.icon, p.position FROM pages p JOIN sub ON sub.id = p.id
     ORDER BY sub.depth, p.position, p.created_at LIMIT ?`,
  ).all(rootId, MAX_SHARED_DESCENDANTS) as { id: string; parentId: string | null; title: string; icon: string; position: number }[];
}

/**
 * Contenu destiné à un visiteur anonyme : une mention devient « @personne » (aucun nom), un lien vers une page qui n'est pas
 * dans le partage devient un texte neutre (aucun titre), les ancres de commentaires disparaissent.
 */
export function publicDoc(node: DocNode, shared: Set<string>): DocNode {
  return publicNodes(node, shared)[0] ?? { type: 'doc', content: [] };
}

// Un bloc synchronisé se fond dans la page publique : la source et une copie résolue (expandSyncedCopies) deviennent leurs blocs,
// sans identifiant de bloc ; une copie non résolue devient un bloc neutre.
function publicNodes(node: DocNode, shared: Set<string>): DocNode[] {
  if (node.type === 'mention') return [{ type: 'text', text: '@personne' }];
  if (node.type === 'pageLink') {
    const id = String(node.attrs?.id ?? '');
    return [shared.has(id) ? node : { type: 'text', text: 'page non partagée' }];
  }
  // Une base n'est jamais publique : le bloc disparaît, avec l'identifiant qu'il porte.
  if (node.type === 'baseBlock') return [{ type: 'paragraph', content: [{ type: 'text', text: 'base non partagée' }] }];
  if (node.type === 'syncedCopy' && !node.content?.length) return [{ type: 'paragraph', content: [{ type: 'text', text: 'Contenu indisponible' }] }];
  if (node.type === 'syncedSource' || node.type === 'syncedCopy') return (node.content ?? []).flatMap((c) => publicNodes(c, shared));
  const out: DocNode = { ...node };
  if (node.marks) {
    const marks = node.marks.filter((m) => m.type !== 'commentAnchor');
    if (marks.length) out.marks = marks; else delete out.marks;
  }
  if (node.content) out.content = node.content.flatMap((c) => publicNodes(c, shared));
  return [out];
}

/**
 * Lecture d'une source synchronisée par un visiteur anonyme : page hors corbeille, dans un espace public et non restreinte
 * (comme /pages/:id sans compte), ou page publiée par le partage consulté (`shared`).
 */
export function anonymousCanRead(db: DB, pageId: string, shared: Set<string> = new Set()): boolean {
  const page = db.prepare(
    `SELECT p.deleted_at, p.kind, p.row_id, s.visibility FROM pages p JOIN spaces s ON s.id = p.space_id WHERE p.id = ?`,
  ).get(pageId) as { deleted_at: number | null; kind: string; row_id: string | null; visibility: string } | undefined;
  const open = canReadPage(db, null, pageId);
  if (!page || page.deleted_at || page.kind !== 'doc' || page.row_id) return false;
  return shared.has(pageId) || (page.visibility === 'public' && open);
}
