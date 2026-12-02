// Bases (tableaux) : création, lecture, colonnes, lignes, vues et export CSV.
// L'accès est celui de la page qui porte la base (loadReadablePage / loadWritablePage) : lecture = pouvoir lire la page, écriture =
// pouvoir la modifier. Une page qui n'est pas une base répond 404 ici, comme une base inexistante.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { can, guard, requireAuth } from '../auth/context.js';
import { assertWritableParent, loadReadablePage, loadWritablePage, readableSpaceIds, requireSpaceRole } from '../lib/access.js';
import { audit, auditThrottled } from '../lib/audit.js';
import { breakUsing, buttonsOf } from '../lib/base-automations.js';
import { computeChart } from '../lib/base-chart.js';
import { createOrRotateFeed, feedOf, revokeFeed } from '../lib/base-ical.js';
import {
  cascadeShift, MAX_BLOCKERS, MAX_DEPTH, MAX_SHIFT_DEPTH, MAX_SHIFT_ROWS, setBlockers, setParent, settingsOf, updateSettings,
} from '../lib/base-project.js';
import {
  cleanName, addProperty, addRow, addView, checkViewConfig, createBase, moveRow, MAX_DELETE, MAX_LINKS, MAX_PROPERTIES, MAX_RELATIONS, MAX_ROLLUPS, MAX_ROWS,
  optionSchema, patchRow, presentProperties, presentRows, propertiesOf, PROPERTY_TYPES, reindexBase, relationInput, removeProperty, removeRows,
  rollupInput, rowCount, rowPage, MAX_ROW_PAGE, toCsv, touchBase, uniqueIdInput, updateProperty, viewConfigSchema, viewsOf, type Ctx,
} from '../lib/bases.js';
import {
  addTemplate, MAX_TEMPLATE_NAME, MAX_TEMPLATES, presentTemplates, removeTemplate, updateTemplate, valuesFromTemplate,
} from '../lib/base-templates.js';
import { MAX_TASK_BASES, MAX_TASKS, myTasks, progressOf } from '../lib/base-tasks.js';
import { MAX_FORMULA_CHARS } from '../lib/formula.js';
import { decodeCursor, encodeCursor } from '../lib/cursor.js';
import { HttpError, idParams, idSchema } from '../lib/http.js';
import { canWritePage } from '../lib/page-acl.js';
import { inPersonalSpace } from '../lib/personal-spaces.js';
import { toMeta, type PageRow } from '../lib/pages.js';
import { restrictionKey, sharingEnabled } from '../lib/shares.js';
import { assertRowOf, ensureRowPage, rowPageOf } from '../lib/row-pages.js';

const propertyName = cleanName(60);
const viewName = cleanName(60);
const values = z.record(z.string().max(40), z.unknown()).refine((o) => Object.keys(o).length <= MAX_PROPERTIES, 'trop de cellules')
  .refine((o) => JSON.stringify(o).length <= 20_000, 'ligne trop volumineuse');

const createBody = z.object({
  spaceId: idSchema,
  parentId: idSchema.nullable().optional(),
  title: z.string().max(300).optional(),
  icon: z.string().max(16).optional(),
});
// `config` : relation { targetId, twoWay? }, cumul { relationId, targetPropertyId?, fn } ou ID unique { prefix? } ; revalidée selon
// le type par lib/bases.ts.
const propertyBody = z.object({
  name: propertyName, type: z.enum(PROPERTY_TYPES), options: z.array(optionSchema).max(100).optional(), formula: z.string().max(MAX_FORMULA_CHARS).optional(),
  config: z.union([relationInput, rollupInput, uniqueIdInput]).optional(),
});
const propertyPatch = z.object({ name: propertyName.optional(), options: z.array(optionSchema).max(100).optional(), formula: z.string().max(MAX_FORMULA_CHARS).optional(), config: z.union([rollupInput, uniqueIdInput]).optional() });
const propParams = z.object({ id: idSchema, propId: idSchema });
const rowParams = z.object({ id: idSchema, rowId: idSchema });
const viewParams = z.object({ id: idSchema, viewId: idSchema });
const rowBody = z.object({
  values: values.default({}),
  parentId: idSchema.nullable().optional(),
  blockedBy: z.array(idSchema).max(MAX_BLOCKERS).optional(),
});
// Création : `templateId` facultatif (modèle de la même base) ; ses valeurs d'abord, `values` par-dessus.
const rowCreateBody = rowBody.extend({ templateId: idSchema.optional() });
// Modification : `after` place la ligne juste après une ligne de la même base (null : en tête). Ordre manuel, positions calculées serveur.
const rowPatchBody = rowBody.extend({ after: idSchema.nullable().optional() });
const templateName = cleanName(MAX_TEMPLATE_NAME);
const templateBody = z.object({ name: templateName, values: values.default({}) }).strict();
const templatePatch = z.object({ name: templateName.optional(), values: values.optional() }).strict();
const templateParams = z.object({ id: idSchema, tid: idSchema });
const rowsDelete = z.object({ ids: z.array(idSchema).min(1).max(MAX_DELETE) });
const settingsBody = z.object({
  subitems: z.boolean().optional(),
  dependencies: z.boolean().optional(),
  startPropertyId: idSchema.nullable().optional(),
  endPropertyId: idSchema.nullable().optional(),
}).strict();
const viewBody = z.object({ name: viewName, config: viewConfigSchema.default({ type: 'table', sort: [], filters: [], hidden: [] }) });
const viewPatch = z.object({ name: viewName.optional(), config: viewConfigSchema.optional() });
// « Mes tâches » : `done=false` écarte les tâches terminées ; par défaut (`true`), toutes.
const tasksQuery = z.object({ done: z.enum(['true', 'false']).default('true') });
const icalBody = z.object({ confirmRestricted: z.boolean().optional() }).nullish();

export default async function baseRoutes(app: FastifyInstance) {
  const { db, bus, config } = app;
  const tags = ['bases'];
  const write = { preHandler: guard('write'), config: { rateLimit: { max: 300, timeWindow: '1 minute' } } };

  const openBase = (req: FastifyRequest, id: string, mode: 'read' | 'write'): PageRow => {
    // Une base n'est jamais lisible sans compte, même dans un espace public (données structurées, noms de personnes) : 404, comme si elle n'existait pas.
    if (!req.auth || !can(req.auth, 'read')) throw new HttpError(404, 'Base introuvable');
    const page = mode === 'write' ? loadWritablePage(db, req, id) : loadReadablePage(db, req, id);
    if (page.kind !== 'base') throw new HttpError(404, 'Base introuvable');
    return page;
  };
  const ctxOf = (req: FastifyRequest, page: PageRow): Ctx => ({ db, auth: req.auth, spaces: new Set(readableSpaceIds(db, req)), baseId: page.id, touched: new Set() });
  const by = (req: FastifyRequest) => (req.auth ? { id: req.auth.user.id, name: req.auth.user.name } : undefined);
  const userId = (req: FastifyRequest) => req.auth?.user.id ?? null;
  // Après une écriture : texte de recherche, date de modification, événement pour les autres écrans.
  const changed = (req: FastifyRequest, page: PageRow, reindex = true) => {
    if (reindex) reindexBase(db, page.id);
    touchBase(db, page.id, userId(req));
    bus.publish({ type: 'base.changed', spaceId: page.space_id, pageId: page.id, by: by(req) });
  };
  // Autres bases modifiées par la même écriture (colonne ou cellules miroirs d'une relation double, liens vers des lignes supprimées).
  const changedOthers = (req: FastifyRequest, ctx: Ctx) => {
    for (const id of ctx.touched ?? []) {
      const other = db.prepare('SELECT id, space_id FROM pages WHERE id = ?').get(id) as { id: string; space_id: string } | undefined;
      if (!other) continue;
      touchBase(db, id, userId(req));
      bus.publish({ type: 'base.changed', spaceId: other.space_id, pageId: id, by: by(req) });
    }
  };
  // Dans un espace personnel le journal ne garde pas de détail (comme pour les libellés).
  const detail = (page: PageRow, meta: Record<string, unknown>) => (inPersonalSpace(db, page.id) ? undefined : meta);

  const present = (req: FastifyRequest, page: PageRow) => {
    const props = propertiesOf(db, page.id);
    const ctx = ctxOf(req, page);
    const canWrite = can(req.auth, 'write') && canWritePage(db, req.auth, page.id);
    return {
      page: toMeta(page),
      canWrite,
      limits: { rows: MAX_ROWS, properties: MAX_PROPERTIES, relations: MAX_RELATIONS, rollups: MAX_ROLLUPS, links: MAX_LINKS, blockers: MAX_BLOCKERS, depth: MAX_DEPTH, shiftDepth: MAX_SHIFT_DEPTH, shiftRows: MAX_SHIFT_ROWS, delete: MAX_DELETE, templates: MAX_TEMPLATES },
      settings: settingsOf(db, page.id),
      // Agrégat de lignes que le lecteur voit déjà : visible de tout lecteur de la base.
      progress: progressOf(db, page.id, props),
      properties: presentProperties(ctx, props),
      rows: presentRows(ctx, props, can(req.auth, 'read') && !!req.auth),
      views: viewsOf(db, page.id),
      rowTemplates: presentTemplates(ctx, props, !!req.auth),
      // Boutons de ligne actifs (identifiant et libellé), seulement pour qui peut cliquer (droit d'écriture, POST .../automations/:aid/run).
      buttons: canWrite ? buttonsOf(db, page.id) : [],
    };
  };

  app.post('/bases', { ...write, schema: { tags, summary: 'Créer une base', body: createBody } }, async (req, reply) => {
    const b = req.body as z.output<typeof createBody>;
    requireSpaceRole(db, req, b.spaceId, 'edit');
    if (b.parentId) assertWritableParent(db, req, b.parentId);
    const page = createBase(db, b, userId(req));
    audit(db, req, 'base.create', page.id);
    bus.publish({ type: 'page.created', spaceId: page.space_id, pageId: page.id, version: page.version, by: by(req) });
    return reply.status(201).send(present(req, page));
  });

  app.get('/bases/:id', { schema: { tags, summary: 'Lire une base (colonnes, lignes, vues)', params: idParams } }, async (req) =>
    present(req, openBase(req, (req.params as { id: string }).id, 'read')));

  // Lignes seules, avec le total. Sans `limit` ni `cursor` : toutes les lignes, comme GET /bases/:id. Avec : une page dans l'ordre
  // de la base (curseur opaque). Les filtres et tris des vues restent appliqués par le client sur l'ensemble des lignes.
  const rowsQuery = z.object({
    limit: z.coerce.number().int().min(1).max(MAX_ROW_PAGE).optional(),
    cursor: z.string().max(300).optional(),
  });
  app.get('/bases/:id/rows', { schema: { tags, summary: `Lire les lignes d’une base (toutes, ou par pages de ${MAX_ROW_PAGE} au plus)`, params: idParams, querystring: rowsQuery } }, async (req) => {
    const page = openBase(req, (req.params as { id: string }).id, 'read');
    const q = req.query as z.output<typeof rowsQuery>;
    const props = propertiesOf(db, page.id);
    const ctx = ctxOf(req, page);
    const canSeeNames = can(req.auth, 'read') && !!req.auth;
    const total = rowCount(db, page.id);
    if (q.limit === undefined && q.cursor === undefined) return { items: presentRows(ctx, props, canSeeNames), total, nextCursor: null };
    const after = decodeCursor(q.cursor, z.object({ p: z.number(), c: z.number().int(), i: idSchema }));
    const { ids, next } = rowPage(db, page.id, after, q.limit ?? 100);
    return { items: ids.length ? presentRows(ctx, props, canSeeNames, ids) : [], total, nextCursor: next ? encodeCursor(next) : null };
  });

  app.get('/bases/:id/export', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: { tags, summary: 'Exporter une base en CSV', params: idParams },
  }, async (req, reply) => {
    const page = openBase(req, (req.params as { id: string }).id, 'read');
    const props = propertiesOf(db, page.id);
    const rows = presentRows(ctxOf(req, page), props, !!req.auth);
    // Sortie de données : journalisée (volume seulement), y compris pour un jeton d'API.
    if (req.auth) audit(db, req, 'base.export', page.id, detail(page, { rows: rows.length, columns: props.length }));
    const name = (page.title || 'base').normalize('NFKD').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'base';
    return reply.type('text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="${name}.csv"`).send(toCsv(props, rows));
  });

  // ----- Colonnes -----
  app.post('/bases/:id/properties', { ...write, schema: { tags, summary: 'Ajouter une colonne', params: idParams, body: propertyBody } }, async (req, reply) => {
    const page = openBase(req, (req.params as { id: string }).id, 'write');
    const b = req.body as z.output<typeof propertyBody>;
    const ctx = ctxOf(req, page);
    const prop = addProperty(db, page.id, b, ctx);
    audit(db, req, 'base.property.add', page.id, detail(page, { type: b.type, ...(ctx.touched?.size ? { linked: [...ctx.touched] } : {}) }));
    changed(req, page);
    changedOthers(req, ctx);
    return reply.status(201).send(presentProperties(ctx, propertiesOf(db, page.id)).find((x) => x.id === prop.id));
  });

  app.patch('/bases/:id/properties/:propId', { ...write, schema: { tags, summary: 'Renommer une colonne ou changer ses options', params: propParams, body: propertyPatch } }, async (req) => {
    const p = req.params as z.output<typeof propParams>;
    const page = openBase(req, p.id, 'write');
    const ctx = ctxOf(req, page);
    const patch = req.body as z.output<typeof propertyPatch>;
    const prop = updateProperty(db, page.id, p.propId, patch, ctx);
    // Retirer des options efface leurs valeurs dans les lignes : la modification est journalisée (jamais les valeurs).
    audit(db, req, 'base.property.update', page.id, detail(page, { propId: p.propId, fields: Object.keys(patch) }));
    changed(req, page);
    return presentProperties(ctx, propertiesOf(db, page.id)).find((x) => x.id === prop.id);
  });

  app.delete('/bases/:id/properties/:propId', { ...write, schema: { tags, summary: 'Supprimer une colonne et ses valeurs', params: propParams } }, async (req, reply) => {
    const p = req.params as z.output<typeof propParams>;
    const page = openBase(req, p.id, 'write');
    const ctx = ctxOf(req, page);
    removeProperty(db, page.id, p.propId, ctx.touched);
    // Automatisations qui citaient la colonne (ici ou depuis une autre base) : mises en panne, jamais exécutées à moitié.
    breakUsing(db, p.propId);
    audit(db, req, 'base.property.remove', page.id, ctx.touched?.size ? detail(page, { linked: [...ctx.touched] }) : undefined);
    changed(req, page);
    changedOthers(req, ctx);
    return reply.status(204).send();
  });

  // ----- Lignes -----
  // Écriture d'une ligne : cellules, puis parent et dépendances, puis décalage en cascade, le tout dans une transaction (un refus
  // à n'importe quelle étape n'écrit rien, ni dans cette base ni dans une base liée).
  const writeRow = (ctx: Ctx, rowId: string | null, b: z.output<typeof rowCreateBody> & { after?: string | null }, uid: string | null) => db.transaction(() => {
    const start = rowId === null && b.templateId ? valuesFromTemplate(ctx, b.templateId, b.values) : b.values;
    // Déplacement seul : ni cellule ni date de modification touchées.
    const moveOnly = rowId !== null && b.after !== undefined && !Object.keys(b.values).length && b.parentId === undefined && b.blockedBy === undefined;
    const id = rowId === null ? addRow(ctx, start, uid).id : moveOnly ? rowId : patchRow(ctx, rowId, b.values, uid).id;
    if (b.after !== undefined) moveRow(db, ctx.baseId, id, b.after);
    if (b.parentId !== undefined) setParent(ctx, id, b.parentId);
    if (b.blockedBy !== undefined) setBlockers(ctx, id, b.blockedBy);
    return { id, shifted: cascadeShift(ctx, id, uid) };
  })();
  const rowVals = (baseId: string, rowId: string) =>
    JSON.parse((db.prepare('SELECT vals FROM base_rows WHERE id = ? AND base_id = ?').get(rowId, baseId) as { vals: string } | undefined)?.vals ?? '{}') as Record<string, unknown>;
  // Le texte de recherche ne dépend ni des cases cochées, ni des personnes, ni des pages ou lignes liées : inutile de le refaire pour elles.
  const indexedBy = (pageId: string, patch: Record<string, unknown>, shifted: number) => {
    const props = propertiesOf(db, pageId);
    return shifted > 0 || Object.keys(patch).some((k) => { const t = props.find((x) => x.id === k)?.type; return t !== 'checkbox' && t !== 'person' && t !== 'page_link' && t !== 'relation'; });
  };

  app.post('/bases/:id/rows', { ...write, schema: { tags, summary: 'Ajouter une ligne (cellules, modèle, ligne parente, lignes bloquantes)', params: idParams, body: rowCreateBody } }, async (req, reply) => {
    const page = openBase(req, (req.params as { id: string }).id, 'write');
    const b = req.body as z.output<typeof rowCreateBody>;
    const ctx = ctxOf(req, page);
    const { id, shifted } = writeRow(ctx, null, b, userId(req));
    audit(db, req, 'base.row.create', page.id, detail(page, { rowId: id, fields: Object.keys(b.values ?? {}).length }));
    // Déclencheurs « ligne ajoutée » (écriture d'une personne seulement ; les écritures d'automatisation ne redéclenchent rien).
    app.automations.rowWritten(page.id, id, null, userId(req));
    changed(req, page, b.templateId !== undefined || indexedBy(page.id, b.values, shifted.length));
    changedOthers(req, ctx);
    return reply.status(201).send(presentRows(ctx, propertiesOf(db, page.id), !!req.auth, id)[0]);
  });

  // Réponse : la ligne (champs à la racine, comme avant), plus `row` (la même) et `shifted` (lignes décalées en cascade). Ajout compatible.
  app.patch('/bases/:id/rows/:rowId', { ...write, schema: { tags, summary: 'Modifier une ligne : cellules (null efface), ligne parente, lignes bloquantes, ordre (after)', params: rowParams, body: rowPatchBody } }, async (req) => {
    const p = req.params as z.output<typeof rowParams>;
    const page = openBase(req, p.id, 'write');
    const b = req.body as z.output<typeof rowPatchBody>;
    const ctx = ctxOf(req, page);
    const before = rowVals(page.id, p.rowId);
    const { id, shifted } = writeRow(ctx, p.rowId, b, userId(req));
    // Déclencheurs « propriété modifiée » : colonnes dont la valeur stockée a réellement changé.
    const after = rowVals(page.id, id);
    const diff = new Set([...Object.keys(before), ...Object.keys(after)].filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k])));
    if (diff.size) app.automations.rowWritten(page.id, id, diff, userId(req));
    if (diff.size || shifted.length || b.after !== undefined) auditThrottled(db, req, 'base.row.update', page.id, [...diff], detail(page, { rowId: id, ...(b.after !== undefined ? { after: b.after } : {}) }));
    changed(req, page, indexedBy(page.id, b.values, shifted.length));
    changedOthers(req, ctx);
    const all = presentRows(ctx, propertiesOf(db, page.id), !!req.auth, [id, ...shifted]);
    const row = all.find((r) => r.id === id)!;
    return { ...row, row, shifted: all.filter((r) => r.id !== id) };
  });

  app.post('/bases/:id/rows/delete', { ...write, schema: { tags, summary: 'Supprimer des lignes et leurs sous-éléments', params: idParams, body: rowsDelete } }, async (req) => {
    const page = openBase(req, (req.params as { id: string }).id, 'write');
    const ctx = ctxOf(req, page);
    const n = removeRows(db, page.id, (req.body as z.output<typeof rowsDelete>).ids, ctx.touched);
    if (n) {
      audit(db, req, 'base.rows.delete', page.id, detail(page, { count: n, remaining: rowCount(db, page.id), ...(ctx.touched?.size ? { linked: [...ctx.touched] } : {}) }));
      changed(req, page);
      changedOthers(req, ctx);
    }
    return { deleted: n };
  });

  // ----- Page de ligne -----
  // Contenu d'une ligne : page cachée sous la base (lib/row-pages.ts), lue et modifiée ensuite par les routes des pages (droits de
  // la base par héritage). Lecture : droit de lecture sur la base ; création : droit d'écriture. La ligne doit être de cette base.
  app.get('/bases/:id/rows/:rowId/page', { schema: { tags, summary: 'Page de contenu d’une ligne (null si elle n’a pas encore été créée)', params: rowParams } }, async (req) => {
    const p = req.params as z.output<typeof rowParams>;
    const page = openBase(req, p.id, 'read');
    assertRowOf(db, page.id, p.rowId);
    return { pageId: rowPageOf(db, page.id, p.rowId) };
  });

  app.post('/bases/:id/rows/:rowId/page', { ...write, schema: { tags, summary: 'Créer la page de contenu d’une ligne si besoin (idempotent) et rendre son identifiant', params: rowParams } }, async (req, reply) => {
    const p = req.params as z.output<typeof rowParams>;
    const page = openBase(req, p.id, 'write');
    const { id, created } = ensureRowPage(db, page, p.rowId, userId(req));
    if (created) audit(db, req, 'base.row.page', page.id, detail(page, { rowId: p.rowId, pageId: id }));
    return reply.status(created ? 201 : 200).send({ pageId: id });
  });

  // ----- Modèles de ligne -----
  // Lecture : dans GET /bases/:id (`rowTemplates`). Écriture : droit d'écriture sur la base. L'audit ne garde jamais les valeurs.
  app.post('/bases/:id/row-templates', { ...write, schema: { tags, summary: `Ajouter un modèle de ligne (${MAX_TEMPLATES} au plus)`, params: idParams, body: templateBody } }, async (req, reply) => {
    const page = openBase(req, (req.params as { id: string }).id, 'write');
    const b = req.body as z.output<typeof templateBody>;
    const ctx = ctxOf(req, page);
    const id = addTemplate(ctx, b.name, b.values, userId(req));
    audit(db, req, 'base.template.add', page.id, detail(page, { templateId: id }));
    changed(req, page, false);
    return reply.status(201).send(presentTemplates(ctx, propertiesOf(db, page.id), !!req.auth).find((t) => t.id === id));
  });

  app.patch('/bases/:id/row-templates/:tid', { ...write, schema: { tags, summary: 'Renommer un modèle de ligne ou remplacer ses valeurs', params: templateParams, body: templatePatch } }, async (req) => {
    const p = req.params as z.output<typeof templateParams>;
    const page = openBase(req, p.id, 'write');
    const ctx = ctxOf(req, page);
    updateTemplate(ctx, p.tid, req.body as z.output<typeof templatePatch>);
    audit(db, req, 'base.template.update', page.id, detail(page, { templateId: p.tid }));
    changed(req, page, false);
    return presentTemplates(ctx, propertiesOf(db, page.id), !!req.auth).find((t) => t.id === p.tid);
  });

  app.delete('/bases/:id/row-templates/:tid', { ...write, schema: { tags, summary: 'Supprimer un modèle de ligne', params: templateParams } }, async (req, reply) => {
    const p = req.params as z.output<typeof templateParams>;
    const page = openBase(req, p.id, 'write');
    removeTemplate(db, page.id, p.tid);
    audit(db, req, 'base.template.remove', page.id, detail(page, { templateId: p.tid }));
    changed(req, page, false);
    return reply.status(204).send();
  });

  // ----- Réglages -----
  app.patch('/bases/:id/settings', { ...write, schema: { tags, summary: 'Modifier les réglages (sous-éléments, dépendances, colonnes de début et de fin)', params: idParams, body: settingsBody } }, async (req) => {
    const page = openBase(req, (req.params as { id: string }).id, 'write');
    const b = req.body as z.output<typeof settingsBody>;
    const settings = updateSettings(db, page.id, b);
    audit(db, req, 'base.settings', page.id, detail(page, { ...settings }));
    changed(req, page, false);
    return settings;
  });

  // ----- Flux iCalendar (adresse secrète en lecture, sans compte : routes/ical.ts) -----
  // Gestion : droit d'écriture sur la base. Lire l'état et créer (ou changer) l'adresse : session web seulement, comme le partage
  // public d'une page ; révoquer : aussi par jeton d'API de portée write (couper un accès ne doit jamais être plus difficile). Le
  // jeton n'est rendu qu'à la création ou à la rotation, dans l'adresse ; il n'est ni stocké (empreinte seulement), ni audité.
  const icalLimit = { preHandler: guard('write'), config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };
  const spaceAllows = (spaceId: string) => !!db.prepare('SELECT 1 FROM spaces WHERE id = ? AND sharing_enabled = 1').get(spaceId);
  const icalUrl = (token: string) => `${config.PUBLIC_URL}/ical/${token}.ics`;
  const needSession = (req: FastifyRequest) => {
    if (requireAuth(req).via !== 'session') throw new HttpError(403, 'Le flux iCalendar se règle depuis la session web');
  };

  app.get('/bases/:id/ical', { ...icalLimit, schema: { tags, summary: 'État du flux iCalendar d’une base (jamais l’adresse)', params: idParams } }, async (req) => {
    needSession(req);
    const page = openBase(req, (req.params as { id: string }).id, 'write');
    const feed = feedOf(db, page.id);
    return { available: sharingEnabled(db) && spaceAllows(page.space_id), active: !!feed, createdAt: feed?.created_at ?? null };
  });

  app.post('/bases/:id/ical', { ...icalLimit, schema: { tags, summary: 'Créer le flux iCalendar d’une base ou changer son adresse (montrée une seule fois)', params: idParams, body: icalBody } }, async (req, reply) => {
    needSession(req);
    const page = openBase(req, (req.params as { id: string }).id, 'write');
    if (!sharingEnabled(db)) throw new HttpError(403, 'Le partage public n’est pas activé sur cette instance');
    if (!spaceAllows(page.space_id)) throw new HttpError(403, 'Le partage public est désactivé dans cet espace');
    // Base restreinte : confirmation demandée, sauf si le flux l'a déjà reçue pour exactement cette restriction (comme un partage).
    const key = restrictionKey(db, page.id);
    const confirmed = (req.body as z.output<typeof icalBody>)?.confirmRestricted === true;
    if (key !== null && !confirmed && feedOf(db, page.id)?.restricted_key !== key) {
      throw new HttpError(409, 'Cette base a des permissions restreintes : confirmez pour publier son calendrier', { code: 'restricted' });
    }
    const { token, rotated } = createOrRotateFeed(db, page.id, userId(req));
    audit(db, req, rotated ? 'base.ical.rotate' : 'base.ical.create', page.id);
    return reply.status(rotated ? 200 : 201).send({ url: icalUrl(token) });
  });

  app.delete('/bases/:id/ical', { ...icalLimit, schema: { tags, summary: 'Révoquer le flux iCalendar d’une base', params: idParams } }, async (req, reply) => {
    const page = openBase(req, (req.params as { id: string }).id, 'write');
    if (revokeFeed(db, page.id)) audit(db, req, 'base.ical.revoke', page.id);
    return reply.status(204).send();
  });

  // ----- Mes tâches -----
  app.get('/my-tasks', {
    preHandler: guard('read'),
    config: { rateLimit: { max: app.config.MY_TASKS_RATE_LIMIT_PER_MINUTE, timeWindow: '1 minute' } },
    schema: { tags, summary: `Mes tâches : lignes où une colonne Personne me désigne (${MAX_TASK_BASES} bases, ${MAX_TASKS} tâches au plus)`, querystring: tasksQuery },
  }, async (req) => {
    const q = req.query as z.output<typeof tasksQuery>;
    return myTasks(db, req.auth!, readableSpaceIds(db, req), q.done === 'true');
  });

  // ----- Vues -----
  app.post('/bases/:id/views', { ...write, schema: { tags, summary: 'Ajouter une vue', params: idParams, body: viewBody } }, async (req, reply) => {
    const page = openBase(req, (req.params as { id: string }).id, 'write');
    const b = req.body as z.output<typeof viewBody>;
    const { id } = addView(db, page.id, b.name, b.config);
    bus.publish({ type: 'base.changed', spaceId: page.space_id, pageId: page.id, by: by(req) });
    return reply.status(201).send(viewsOf(db, page.id).find((v) => v.id === id));
  });

  app.patch('/bases/:id/views/:viewId', { ...write, schema: { tags, summary: 'Modifier une vue (nom, tri, filtres, colonnes masquées)', params: viewParams, body: viewPatch } }, async (req) => {
    const p = req.params as z.output<typeof viewParams>;
    const page = openBase(req, p.id, 'write');
    const b = req.body as z.output<typeof viewPatch>;
    const cur = viewsOf(db, page.id).find((v) => v.id === p.viewId);
    if (!cur) throw new HttpError(404, 'Vue introuvable');
    const config = b.config ? checkViewConfig(db, page.id, b.config) : cur.config;
    db.prepare('UPDATE base_views SET name = ?, config = ? WHERE id = ?').run(b.name ?? cur.name, JSON.stringify(config), cur.id);
    bus.publish({ type: 'base.changed', spaceId: page.space_id, pageId: page.id, by: by(req) });
    return viewsOf(db, page.id).find((v) => v.id === cur.id);
  });

  // Graphique d'une vue `chart` : calculé sur les lignes telles que CE lecteur les voit, après les filtres de la vue. Seuls des
  // libellés de groupes sortent, jamais de ligne.
  app.get('/bases/:id/views/:viewId/chart', {
    preHandler: guard('read'),
    config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    schema: { tags, summary: 'Calculer le graphique d’une vue', params: viewParams },
  }, async (req) => {
    const p = req.params as z.output<typeof viewParams>;
    const page = openBase(req, p.id, 'read');
    const view = viewsOf(db, page.id).find((v) => v.id === p.viewId);
    if (!view) throw new HttpError(404, 'Vue introuvable');
    if (view.config.type !== 'chart') throw new HttpError(400, 'Cette vue n’est pas un graphique');
    const props = propertiesOf(db, page.id);
    return computeChart(props, presentRows(ctxOf(req, page), props, !!req.auth), view.config, MAX_ROWS);
  });

  app.delete('/bases/:id/views/:viewId', { ...write, schema: { tags, summary: 'Supprimer une vue (il en reste toujours une)', params: viewParams } }, async (req, reply) => {
    const p = req.params as z.output<typeof viewParams>;
    const page = openBase(req, p.id, 'write');
    const views = viewsOf(db, page.id);
    if (!views.some((v) => v.id === p.viewId)) throw new HttpError(404, 'Vue introuvable');
    if (views.length <= 1) throw new HttpError(409, 'Une base garde au moins une vue');
    db.prepare('DELETE FROM base_views WHERE id = ?').run(p.viewId);
    bus.publish({ type: 'base.changed', spaceId: page.space_id, pageId: page.id, by: by(req) });
    return reply.status(204).send();
  });
}
