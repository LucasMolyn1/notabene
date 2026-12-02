// Fonctions ajoutées en v3 : commentaires de page et permissions fines par page.
// Les droits restent ceux de l'appelant : une permission fine ne fait que restreindre l'accès.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { can, guard, requireAuth } from '../auth/context.js';
import { loadReadablePage, loadWritablePage, refuseReadOnlyToken, tokenPageClause } from '../lib/access.js';
import { audit } from '../lib/audit.js';
import { decodeCursor, encodeCursor, pageQuery } from '../lib/cursor.js';
import { fillReadable } from '../lib/fill.js';
import { HttpError, idParams, idSchema, newId } from '../lib/http.js';
import { getPrefs, setPrefs, watch } from '../lib/notifications.js';
import { type AclEntry, entriesOf, filterReadable, governingPage, pageLevel } from '../lib/page-acl.js';
import { mentionIds } from '../lib/content.js';
import { MAX_MENTIONS, mentionableUsers, readersAmong, validMentions } from '../lib/mentions.js';

interface CommentRow {
  id: string; page_id: string; parent_id: string | null; author_id: string | null; author_name: string | null; body: string;
  created_at: number; updated_at: number; resolved_at: number | null; deleted_at: number | null; seq: number; anchor_text: string | null;
}

type Mentions = Map<string, { id: string; name: string }[]>;

const toComment = (r: CommentRow, mentions: Mentions = new Map()) => ({
  id: r.id,
  pageId: r.page_id,
  parentId: r.parent_id,
  author: r.deleted_at ? null : r.author_id ? { id: r.author_id, name: r.author_name } : null,
  body: r.deleted_at ? null : r.body,
  deleted: !!r.deleted_at,
  anchored: r.anchor_text !== null,
  anchorText: r.deleted_at ? null : r.anchor_text,
  mentions: r.deleted_at ? [] : mentions.get(r.id) ?? [],
  resolved: !!r.resolved_at,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const SELECT = `SELECT c.*, c.rowid AS seq, u.name AS author_name FROM page_comments c LEFT JOIN users u ON u.id = c.author_id`;
const commentParams = z.object({ id: idSchema, cid: idSchema });
const text = z.string().trim().min(1).max(5000);

export default async function v3Routes(app: FastifyInstance) {
  const { db, bus } = app;

  // ---- Commentaires ----------------------------------------------------------------------
  const byPage = (pageId: string, cid: string) => db.prepare(`${SELECT} WHERE c.id = ? AND c.page_id = ?`).get(cid, pageId) as CommentRow | undefined;
  // Personnes mentionnées par un lot de commentaires (une seule requête).
  const mentionsOf = (ids: string[]): Mentions => {
    const out: Mentions = new Map();
    if (!ids.length) return out;
    for (const r of db.prepare(
      `SELECT m.comment_id AS cid, u.id, u.name FROM comment_mentions m JOIN users u ON u.id = m.user_id
       WHERE m.comment_id IN (SELECT value FROM json_each(?)) ORDER BY u.name`,
    ).all(JSON.stringify(ids)) as { cid: string; id: string; name: string }[]) out.set(r.cid, [...(out.get(r.cid) ?? []), { id: r.id, name: r.name }]);
    return out;
  };
  const announce = (type: 'comment.created' | 'comment.updated' | 'comment.deleted', spaceId: string, pageId: string, req: { auth: { user: { id: string; name: string } } | null }, data: unknown) =>
    bus.publish({ type, spaceId, pageId, by: req.auth ? { id: req.auth.user.id, name: req.auth.user.name } : undefined, data });

  app.get('/pages/:id/comments', {
    schema: { tags: ['comments'], summary: 'Commentaires d’une page (pagination par curseur)', params: idParams, querystring: pageQuery.extend({ resolved: z.enum(['true', 'false']).optional() }) },
  }, async (req) => {
    const page = loadReadablePage(db, req, (req.params as { id: string }).id);
    const q = req.query as { cursor?: string; limit: number; resolved?: 'true' | 'false' };
    const after = decodeCursor(q.cursor, z.object({ s: z.number().int().min(0) }));
    const rows = db.prepare(
      // Ordre d'insertion (rowid) : stable même pour deux commentaires créés dans la même milliseconde.
      `${SELECT} WHERE c.page_id = ? AND c.rowid > ? ORDER BY c.rowid`,
    ).all(page.id, after?.s ?? 0) as CommentRow[];
    // Filtre « résolu » appliqué au fil entier (un commentaire suit l'état de son fil).
    const rootOf = new Map(rows.map((r) => [r.id, r.parent_id ?? r.id]));
    const resolvedRoots = new Set(rows.filter((r) => !r.parent_id && r.resolved_at).map((r) => r.id));
    const kept = q.resolved === undefined ? rows : rows.filter((r) => resolvedRoots.has(rootOf.get(r.id)!) === (q.resolved === 'true'));
    const items = kept.slice(0, q.limit);
    const last = items.at(-1);
    const mentions = mentionsOf(items.map((r) => r.id));
    return { items: items.map((r) => toComment(r, mentions)), nextCursor: kept.length > q.limit && last ? encodeCursor({ s: last.seq }) : null };
  });

  app.post('/pages/:id/comments', {
    preHandler: guard('write'),
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: { tags: ['comments'], summary: 'Commenter une page (ou répondre à un commentaire)', params: idParams, body: z.object({
      body: text,
      parentId: idSchema.nullable().optional(),
      anchorText: z.string().trim().min(1).max(200).optional(),
      mentions: z.array(idSchema).max(MAX_MENTIONS).optional(),
    }) },
  }, async (req, reply) => {
    const auth = requireAuth(req);
    const page = loadWritablePage(db, req, (req.params as { id: string }).id);
    const b = req.body as { body: string; parentId?: string | null; anchorText?: string; mentions?: string[] };
    if (b.anchorText !== undefined && b.parentId) throw new HttpError(400, 'Seul un commentaire de premier niveau peut être ancré sur un texte');
    if (b.parentId) {
      const parent = byPage(page.id, b.parentId);
      if (!parent || parent.deleted_at || parent.parent_id) throw new HttpError(400, 'Réponse possible uniquement à un commentaire de premier niveau existant');
    }
    const id = newId();
    const now = Date.now();
    // Les personnes mentionnées sans accès à la page sont ignorées en silence (rien ne révèle qui existe).
    const mentioned = validMentions(db, page.id, b.mentions ?? []);
    db.transaction(() => {
      db.prepare('INSERT INTO page_comments (id, page_id, parent_id, author_id, body, created_at, updated_at, anchor_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, page.id, b.parentId ?? null, auth.user.id, b.body, now, now, b.anchorText ?? null);
      for (const m of mentioned) db.prepare('INSERT INTO comment_mentions (comment_id, user_id) VALUES (?, ?)').run(id, m.id);
    })();
    const row = toComment(byPage(page.id, id)!, mentionsOf([id]));
    audit(db, req, 'comment.create', id, { pageId: page.id, reply: !!b.parentId, mentions: mentioned.length });
    announce('comment.created', page.space_id, page.id, req, { commentId: id });
    return reply.status(201).send(row);
  });

  app.patch('/pages/:id/comments/:cid', {
    preHandler: guard('write'),
    schema: { tags: ['comments'], summary: 'Modifier son commentaire ou résoudre un fil', params: commentParams, body: z.object({ body: text.optional(), resolved: z.boolean().optional() }) },
  }, async (req) => {
    const auth = requireAuth(req);
    const { id, cid } = req.params as { id: string; cid: string };
    const page = loadWritablePage(db, req, id);
    const row = byPage(page.id, cid);
    if (!row || row.deleted_at) throw new HttpError(404, 'Commentaire introuvable');
    const b = req.body as { body?: string; resolved?: boolean };
    if (b.body !== undefined && row.author_id !== auth.user.id) throw new HttpError(403, 'Seul l’auteur peut modifier son commentaire');
    if (b.resolved !== undefined && row.parent_id) throw new HttpError(400, 'Seul un commentaire de premier niveau peut être résolu');
    const now = Date.now();
    if (b.body !== undefined) db.prepare('UPDATE page_comments SET body = ?, updated_at = ? WHERE id = ?').run(b.body, now, cid);
    if (b.resolved !== undefined) db.prepare('UPDATE page_comments SET resolved_at = ?, resolved_by = ?, updated_at = ? WHERE id = ?').run(b.resolved ? now : null, b.resolved ? auth.user.id : null, now, cid);
    audit(db, req, 'comment.update', cid, { pageId: page.id, edited: b.body !== undefined, ...(b.resolved !== undefined ? { resolved: b.resolved } : {}) });
    announce('comment.updated', page.space_id, page.id, req, { commentId: cid });
    return toComment(byPage(page.id, cid)!, mentionsOf([cid]));
  });

  app.delete('/pages/:id/comments/:cid', {
    preHandler: guard('write'),
    schema: { tags: ['comments'], summary: 'Supprimer un commentaire (auteur ou administrateur)', params: commentParams },
  }, async (req, reply) => {
    const auth = requireAuth(req);
    const { id, cid } = req.params as { id: string; cid: string };
    const page = loadReadablePage(db, req, id);
    const row = byPage(page.id, cid);
    if (!row || row.deleted_at) throw new HttpError(404, 'Commentaire introuvable');
    if (row.author_id !== auth.user.id && !can(auth, 'admin')) throw new HttpError(403, 'Seul l’auteur ou un administrateur peut supprimer ce commentaire');
    // Suppression logique : le texte est effacé, le fil (réponses) reste cohérent.
    db.prepare("UPDATE page_comments SET deleted_at = ?, body = '', anchor_text = NULL, updated_at = ? WHERE id = ?").run(Date.now(), Date.now(), cid);
    db.prepare('DELETE FROM comment_mentions WHERE comment_id = ?').run(cid);
    audit(db, req, 'comment.delete', cid, { pageId: page.id, own: row.author_id === auth.user.id });
    announce('comment.deleted', page.space_id, page.id, req, { commentId: cid });
    return reply.status(204).send();
  });

  // ---- Mentions --------------------------------------------------------------------------
  // Personnes qu'on peut mentionner sur cette page : actives, avec accès en lecture. Réservé à qui peut écrire.
  app.get('/pages/:id/mentionable', {
    preHandler: guard('write'),
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
    schema: { tags: ['comments'], summary: 'Personnes mentionnables sur une page (nom commençant par q)', params: idParams, querystring: z.object({ q: z.string().trim().max(40).default('') }) },
  }, async (req) => {
    const page = loadWritablePage(db, req, (req.params as { id: string }).id);
    return { items: mentionableUsers(db, page.id, (req.query as { q: string }).q) };
  });

  // Noms des personnes mentionnées dans le contenu de la page (le nom enregistré dans la page n'est qu'un repli).
  // Réservé aux personnes connectées ; ne nomme que les personnes actives qui peuvent lire la page.
  app.get('/pages/:id/mentioned', { preHandler: guard('read'), schema: { tags: ['comments'], summary: 'Noms des personnes mentionnées dans la page', params: idParams } }, async (req) => {
    const page = loadReadablePage(db, req, (req.params as { id: string }).id);
    return { items: readersAmong(db, page.id, mentionIds(JSON.parse(page.content)), 200) };
  });

  // ---- Permissions par page --------------------------------------------------------------
  app.get('/pages/:id/permissions', {
    preHandler: guard('read'),
    schema: { tags: ['permissions'], summary: 'Permissions d’une page (détail réservé aux administrateurs)', params: idParams },
  }, async (req) => {
    const page = loadReadablePage(db, req, (req.params as { id: string }).id);
    const gov = governingPage(db, page.id);
    const base = { restricted: !!gov, inheritedFrom: gov && gov !== page.id ? gov : null, yourLevel: pageLevel(db, req.auth, page.id) };
    if (req.auth?.user.role !== 'admin' || !req.auth.scopes.has('admin')) return base;
    const names = new Map((db.prepare('SELECT id, name, email FROM users').all() as { id: string; name: string; email: string | null }[]).map((u) => [u.id, u]));
    const groups = new Map((db.prepare('SELECT id, name FROM groups').all() as { id: string; name: string }[]).map((g) => [g.id, g.name]));
    return {
      ...base,
      entries: gov ? entriesOf(db, gov).map((e) => (e.groupId
        ? { ...e, name: groups.get(e.groupId) ?? null, email: null }
        : { ...e, name: names.get(e.userId!)?.name ?? null, email: names.get(e.userId!)?.email ?? null })) : [],
    };
  });

  app.put('/pages/:id/permissions', {
    preHandler: guard('admin'),
    schema: {
      tags: ['permissions'],
      summary: 'Définir les permissions d’une page (administrateur) : liste vide = aucune restriction propre',
      params: idParams,
      // Une entrée vise une personne OU un groupe.
      body: z.object({
        entries: z.array(z.object({ userId: idSchema.optional(), groupId: idSchema.optional(), level: z.enum(['read', 'write']) })
          .refine((e) => (e.userId === undefined) !== (e.groupId === undefined), 'Une personne ou un groupe, pas les deux')).max(100),
      }),
    },
  }, async (req) => {
    const page = loadReadablePage(db, req, (req.params as { id: string }).id);
    // Une page de ligne a les droits de sa base (chaîne des parents) : pas de permission propre, sinon la ligne et son contenu divergeraient.
    if (page.row_id && (req.body as { entries: AclEntry[] }).entries.length) throw new HttpError(409, 'Une page de ligne a les permissions de sa base');
    const { entries } = req.body as { entries: AclEntry[] };
    const key = (e: AclEntry) => (e.userId ? `u:${e.userId}` : `g:${e.groupId}`);
    if (new Set(entries.map(key)).size !== entries.length) throw new HttpError(400, 'Entrée en double');
    const knownUser = db.prepare('SELECT id FROM users WHERE id = ? AND disabled = 0');
    const knownGroup = db.prepare('SELECT id FROM groups WHERE id = ?');
    for (const e of entries) {
      if (e.userId && !knownUser.get(e.userId)) throw new HttpError(400, `Utilisateur inconnu ou désactivé : ${e.userId}`);
      if (e.groupId && !knownGroup.get(e.groupId)) throw new HttpError(400, `Groupe inconnu : ${e.groupId}`);
    }
    db.transaction(() => {
      db.prepare('DELETE FROM page_acl WHERE page_id = ?').run(page.id);
      db.prepare('DELETE FROM page_acl_groups WHERE page_id = ?').run(page.id);
      const insUser = db.prepare('INSERT INTO page_acl (page_id, user_id, level) VALUES (?, ?, ?)');
      const insGroup = db.prepare('INSERT INTO page_acl_groups (page_id, group_id, level) VALUES (?, ?, ?)');
      for (const e of entries) {
        if (e.userId) insUser.run(page.id, e.userId, e.level);
        else insGroup.run(page.id, e.groupId, e.level);
      }
    })();
    audit(db, req, 'page.permissions', page.id, { entries: entries.length });
    // Les sessions de co-édition en cours se reconnectent : l'accès est revérifié.
    app.collab?.evictAll();
    bus.publish({ type: 'page.permissions', spaceId: page.space_id, pageId: page.id, by: { id: req.auth!.user.id, name: req.auth!.user.name } });
    return { restricted: entries.length > 0, entries };
  });

  // ---- Notifications ---------------------------------------------------------------------
  interface NotifRow { id: string; type: string; page_id: string; title: string; icon: string; space_id: string; actor_id: string | null; actor_name: string | null; count: number; created_at: number; read_at: number | null }
  const inbox = (userId: string, unreadOnly: boolean, after: { c: number; i: string } | null, max: number) => db.prepare(
    `SELECT n.id, n.type, n.page_id, p.title, p.icon, p.space_id, n.actor_id, u.name AS actor_name, n.count, n.created_at, n.read_at
     FROM notifications n JOIN pages p ON p.id = n.page_id LEFT JOIN users u ON u.id = n.actor_id
     WHERE n.user_id = ? AND p.deleted_at IS NULL AND (? = 0 OR n.read_at IS NULL)
       AND (? IS NULL OR n.created_at < ? OR (n.created_at = ? AND n.id < ?))
     ORDER BY n.created_at DESC, n.id DESC LIMIT ?`,
  ).all(userId, unreadOnly ? 1 : 0, after ? 1 : null, after?.c ?? 0, after?.c ?? 0, after?.i ?? '', max) as NotifRow[];
  // Accès relu à la lecture : une page devenue restreinte disparaît de la boîte de réception.
  const visible = (req: Parameters<typeof requireAuth>[0], rows: NotifRow[]) => filterReadable(db, req.auth, rows.map((r) => ({ ...r, id: r.page_id, nid: r.id }))).map((r) => ({ ...r, id: r.nid }));
  const toItem = (r: NotifRow) => ({
    id: r.id, type: r.type, count: r.count, createdAt: r.created_at, read: !!r.read_at,
    page: { id: r.page_id, title: r.title, icon: r.icon, spaceId: r.space_id },
    actor: r.actor_id ? { id: r.actor_id, name: r.actor_name } : null,
  });

  app.get('/notifications', {
    schema: { tags: ['notifications'], summary: 'Boîte de réception (pagination par curseur)', querystring: pageQuery.extend({ unread: z.enum(['true', 'false']).default('false') }) },
  }, async (req) => {
    const auth = requireAuth(req);
    const q = req.query as { cursor?: string; limit: number; unread: 'true' | 'false' };
    const after = decodeCursor(q.cursor, z.object({ c: z.number(), i: z.string() }));
    // Les pages devenues restreintes sont filtrées après lecture : remplissage borné (tours et lignes lues plafonnés). Si le
    // plafond arrête la lecture avant d'avoir rempli la page, le curseur reprend après la dernière ligne lue : la page peut
    // être plus courte que `limit`, jamais la suite perdue. Une notification illisible ne sort jamais.
    type Pos = { c: number; i: string };
    const fill = fillReadable<NotifRow, Pos>({
      want: q.limit + 1, batch: q.limit * 2, start: after,
      fetch: (from, n) => inbox(auth.user.id, q.unread === 'true', from, n),
      keep: (rows) => visible(req, rows) as unknown as NotifRow[],
      advance: (_from, rows) => ({ c: rows.at(-1)!.created_at, i: rows.at(-1)!.id }),
    });
    const items = fill.items.slice(0, q.limit);
    const last = items.at(-1);
    const next: Pos | null = fill.items.length > q.limit && last ? { c: last.created_at, i: last.id } : fill.more ? fill.scanned : null;
    return { items: items.map(toItem), nextCursor: next ? encodeCursor(next) : null };
  });

  app.get('/notifications/unread-count', { schema: { tags: ['notifications'], summary: 'Nombre de notifications non lues' } }, async (req) => {
    const auth = requireAuth(req);
    return { unread: visible(req, inbox(auth.user.id, true, null, 500)).length };
  });

  app.post('/notifications/read', {
    schema: { tags: ['notifications'], summary: 'Marquer comme lues (ids, ou all)', body: z.object({ ids: z.array(idSchema).max(200).optional(), all: z.boolean().optional() }).refine((b) => b.all || b.ids?.length, 'ids ou all requis') },
  }, async (req) => {
    const auth = requireAuth(req);
    const b = req.body as { ids?: string[]; all?: boolean };
    const now = Date.now();
    let changes = 0;
    // Jeton limité à certains espaces : seules les notifications de ses espaces sont marquées.
    const scope = tokenPageClause(req, 'page_id');
    if (b.all) changes = db.prepare(`UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND ${scope.sql}`).run(now, auth.user.id, ...scope.params).changes;
    else for (const id of b.ids!) changes += db.prepare(`UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL AND ${scope.sql}`).run(now, id, auth.user.id, ...scope.params).changes;
    return { updated: changes };
  });

  // emailTasks et emailSummary facultatifs (ajout compatible) : absents, la valeur enregistrée est gardée.
  const prefsBody = z.object({ emailComments: z.boolean(), emailChanges: z.boolean(), emailTasks: z.boolean().optional(), emailSummary: z.boolean().optional() });
  app.get('/notifications/preferences', { schema: { tags: ['notifications'], summary: 'Préférences d’e-mail' } }, async (req) =>
    ({ ...getPrefs(db, requireAuth(req).user.id), emailAvailable: app.mail.enabled }));
  app.put('/notifications/preferences', { schema: { tags: ['notifications'], summary: 'Modifier les préférences d’e-mail', body: prefsBody } }, async (req) => {
    const auth = requireAuth(req);
    const b = req.body as z.output<typeof prefsBody>;
    const current = getPrefs(db, auth.user.id);
    setPrefs(db, auth.user.id, {
      emailComments: b.emailComments, emailChanges: b.emailChanges,
      emailTasks: b.emailTasks ?? current.emailTasks, emailSummary: b.emailSummary ?? current.emailSummary,
    });
    // Valeurs relues en base : la réponse ne reprend jamais le corps de la requête.
    return { ...getPrefs(db, auth.user.id), emailAvailable: app.mail.enabled };
  });

  // ---- Suivi de page ---------------------------------------------------------------------
  const isWatching = (userId: string, pageId: string) => !!db.prepare('SELECT 1 FROM page_watch WHERE user_id = ? AND page_id = ?').get(userId, pageId);
  app.get('/pages/:id/watch', { preHandler: guard('read'), schema: { tags: ['notifications'], summary: 'Suis-je cette page ?', params: idParams } }, async (req) => {
    const auth = requireAuth(req);
    return { watching: isWatching(auth.user.id, loadReadablePage(db, req, (req.params as { id: string }).id).id) };
  });
  app.put('/pages/:id/watch', { schema: { tags: ['notifications'], summary: 'Suivre une page', params: idParams } }, async (req) => {
    const auth = requireAuth(req);
    refuseReadOnlyToken(req);
    watch(db, auth.user.id, loadReadablePage(db, req, (req.params as { id: string }).id).id);
    return { watching: true };
  });
  app.delete('/pages/:id/watch', { schema: { tags: ['notifications'], summary: 'Ne plus suivre une page', params: idParams } }, async (req) => {
    const auth = requireAuth(req);
    refuseReadOnlyToken(req);
    const scope = tokenPageClause(req, 'page_id');
    db.prepare(`DELETE FROM page_watch WHERE user_id = ? AND page_id = ? AND ${scope.sql}`).run(auth.user.id, (req.params as { id: string }).id, ...scope.params);
    return { watching: false };
  });
}
