// Pages de ligne : page de contenu d'une ligne de base, cachée sous la base (lib/row-pages.ts).
import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { type DB, MIGRATIONS, openDb } from '../src/db.js';
import { canReadPage } from '../src/lib/page-acl.js';
import { cloneRowPages } from '../src/lib/row-pages.js';
import { hashPassword } from '../src/lib/password.js';
import { sharedDescendants } from '../src/lib/shares.js';
import { spaceSharePages } from '../src/lib/space-shares.js';
import { seedDemo } from '../src/seed.js';
import { oldDb } from './migrations.js';

const PASS = 'Sup3r-secret-pass';
let app: FastifyInstance;
let db: DB;

beforeEach(async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nb-rowpage-'));
  const env = { NODE_ENV: 'test', PUBLIC_URL: 'http://localhost:3000', ENCRYPTION_KEY: randomBytes(32).toString('base64'), AUTH_LOCAL: 'true', SEED_DEMO: 'false', DATA_DIR: dataDir };
  db = openDb(':memory:');
  seedDemo(db);
  app = await buildApp({ config: loadConfig(env), db, clientDir: '/nonexistent' });
  for (const [id, role] of [['admin', 'admin'], ['ed1', 'editor'], ['ed2', 'editor'], ['rd', 'reader']] as const) {
    db.prepare('INSERT INTO users (id, sub, email, name, role, created_at, password_hash) VALUES (?,?,?,?,?,?,?)').run(id, `local:${id}@example.com`, `${id}@example.com`, `Nom ${id}`, role, Date.now(), await hashPassword(PASS));
  }
});
afterEach(async () => { await app.close(); db.close(); });

async function login(id: string) {
  const res = await app.inject({ method: 'POST', url: '/auth/local/login', payload: { email: `${id}@example.com`, password: PASS } });
  const cookie = res.cookies.find((c) => c.name === 'nb_session')!.value;
  const me = (await app.inject({ method: 'GET', url: '/api/v3/me', cookies: { nb_session: cookie } })).json();
  return { cookies: { nb_session: cookie }, headers: { 'x-csrf-token': me.csrf as string } };
}
type S = Awaited<ReturnType<typeof login>>;
const call = (s: S | null, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: object, headers: Record<string, string> = {}) =>
  app.inject({ method, url, payload, cookies: s?.cookies, headers: { ...s?.headers, ...headers } });

const teamSpace = () => (db.prepare("SELECT id FROM spaces WHERE visibility = 'private'").get() as { id: string }).id;
const publicSpace = () => (db.prepare("SELECT id FROM spaces WHERE visibility = 'public'").get() as { id: string }).id;
const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

/** Base avec une ligne « titre » ; rend les identifiants utiles. */
async function setup(s: S, opts: { spaceId?: string; title?: string; rowTitle?: string } = {}) {
  const b = (await call(s, 'POST', '/api/v3/bases', { spaceId: opts.spaceId ?? teamSpace(), title: opts.title ?? 'Projets' })).json() as { page: { id: string }; properties: { id: string }[] };
  const name = b.properties[0]!.id;
  const row = (await call(s, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: { [name]: opts.rowTitle ?? 'Ligne un' } })).json() as { id: string };
  return { base: b.page.id, name, row: row.id };
}
async function rowPage(s: S, base: string, row: string) {
  const res = await call(s, 'POST', `/api/v3/bases/${base}/rows/${row}/page`);
  expect([200, 201]).toContain(res.statusCode);
  return (res.json() as { pageId: string }).pageId;
}
async function write(s: S, pageId: string, ...texts: string[]) {
  const cur = (await call(s, 'GET', `/api/v3/pages/${pageId}`)).json() as { version: number };
  const res = await call(s, 'PATCH', `/api/v3/pages/${pageId}`, { content: { type: 'doc', content: texts.map(para) } }, { 'if-match': `"${cur.version}"` });
  expect(res.statusCode).toBe(200);
  return res.json() as { version: number };
}

describe('migration', () => {
  it('ajoute pages.row_id et l’index unique partiel', () => {
    const file = oldDb(MIGRATIONS.length - 1);
    const d = openDb(file);
    expect(d.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    expect((d.prepare('SELECT name FROM pragma_table_info(?)').all('pages') as { name: string }[]).map((c) => c.name)).toContain('row_id');
    expect(d.prepare("SELECT sql FROM sqlite_master WHERE name = 'pages_row'").get()).toMatchObject({ sql: expect.stringContaining('WHERE row_id IS NOT NULL') });
    // La page existante reste une page ordinaire.
    expect(d.prepare("SELECT row_id FROM pages WHERE id = 'p1'").get()).toEqual({ row_id: null });
    d.close();
    const raw = new Database(file);
    expect(raw.pragma('foreign_key_check')).toEqual([]);
    raw.close();
  });
});

describe('création à la demande', () => {
  it('crée une seule page par ligne (idempotent), rangée sous la base, titre de la ligne', async () => {
    const ed = await login('ed1');
    const { base, row } = await setup(ed);
    expect((await call(ed, 'GET', `/api/v3/bases/${base}/rows/${row}/page`)).json()).toEqual({ pageId: null });
    const first = await call(ed, 'POST', `/api/v3/bases/${base}/rows/${row}/page`);
    expect(first.statusCode).toBe(201);
    const again = await call(ed, 'POST', `/api/v3/bases/${base}/rows/${row}/page`);
    expect(again.statusCode).toBe(200);
    const pageId = first.json().pageId as string;
    expect(again.json().pageId).toBe(pageId);
    expect((await call(ed, 'GET', `/api/v3/bases/${base}/rows/${row}/page`)).json()).toEqual({ pageId });
    expect(db.prepare('SELECT COUNT(*) AS n FROM pages WHERE row_id = ?').get(row)).toEqual({ n: 1 });
    const page = (await call(ed, 'GET', `/api/v3/pages/${pageId}`)).json();
    expect(page).toMatchObject({ kind: 'doc', parentId: base, spaceId: teamSpace(), title: 'Ligne un', row: { baseId: base, rowId: row, baseTitle: 'Projets' } });
    expect(db.prepare('SELECT action FROM audit_log WHERE action = ?').all('base.row.page')).toHaveLength(1);
    // Une page ordinaire n'a pas de `row`.
    expect((await call(ed, 'GET', `/api/v3/pages/${base}`)).json().row).toBeNull();
  });

  it('le titre suit la ligne (sens ligne vers page) ; un titre envoyé à la page est ignoré', async () => {
    const ed = await login('ed1');
    const { base, name, row } = await setup(ed);
    const pageId = await rowPage(ed, base, row);
    expect((await call(ed, 'PATCH', `/api/v3/bases/${base}/rows/${row}`, { values: { [name]: 'Nouveau nom' } })).statusCode).toBe(200);
    expect((await call(ed, 'GET', `/api/v3/pages/${pageId}`)).json().title).toBe('Nouveau nom');
    expect((await call(ed, 'PATCH', `/api/v3/pages/${pageId}`, { title: 'Autre' })).statusCode).toBe(200);
    expect((await call(ed, 'GET', `/api/v3/pages/${pageId}`)).json().title).toBe('Nouveau nom');
    // Colonne titre supprimée : la nouvelle première colonne Texte donne le titre.
    const other = (await call(ed, 'POST', `/api/v3/bases/${base}/properties`, { name: 'Code', type: 'text' })).json() as { id: string };
    await call(ed, 'PATCH', `/api/v3/bases/${base}/rows/${row}`, { values: { [other.id]: 'C-42' } });
    expect((await call(ed, 'DELETE', `/api/v3/bases/${base}/properties/${name}`)).statusCode).toBe(204);
    expect((await call(ed, 'GET', `/api/v3/pages/${pageId}`)).json().title).toBe('C-42');
  });

  it('refuse une ligne d’une autre base, une page qui n’est pas une base et une base illisible (404)', async () => {
    const ed = await login('ed1');
    const a = await setup(ed);
    const b = await setup(ed, { title: 'Autre' });
    for (const m of ['GET', 'POST'] as const) {
      expect((await call(ed, m, `/api/v3/bases/${a.base}/rows/${b.row}/page`)).statusCode).toBe(404);
    }
    const doc = (await call(ed, 'POST', '/api/v3/pages', { spaceId: teamSpace(), title: 'Doc' })).json() as { id: string };
    expect((await call(ed, 'POST', `/api/v3/bases/${doc.id}/rows/${a.row}/page`)).statusCode).toBe(404);
    expect(db.prepare('SELECT COUNT(*) AS n FROM pages WHERE row_id IS NOT NULL').get()).toEqual({ n: 0 });
    // Base restreinte à l'administrateur : introuvable pour ed2, sa page de ligne aussi.
    const pageId = await rowPage(ed, a.base, a.row);
    db.prepare("INSERT INTO page_acl (page_id, user_id, level) VALUES (?, 'admin', 'write')").run(a.base);
    const ed2 = await login('ed2');
    expect((await call(ed2, 'GET', `/api/v3/bases/${a.base}/rows/${a.row}/page`)).statusCode).toBe(404);
    expect((await call(ed2, 'POST', `/api/v3/bases/${a.base}/rows/${a.row}/page`)).statusCode).toBe(404);
    expect((await call(ed2, 'GET', `/api/v3/pages/${pageId}`)).statusCode).toBe(404);
  });
});

describe('droits hérités de la base', () => {
  it('un lecteur lit la page mais ne la crée ni ne la modifie', async () => {
    const ed = await login('ed1');
    const { base, row } = await setup(ed);
    const rd = await login('rd');
    expect((await call(rd, 'POST', `/api/v3/bases/${base}/rows/${row}/page`)).statusCode).toBe(403);
    const pageId = await rowPage(ed, base, row);
    await write(ed, pageId, 'contenu');
    expect((await call(rd, 'GET', `/api/v3/bases/${base}/rows/${row}/page`)).json()).toEqual({ pageId });
    expect((await call(rd, 'GET', `/api/v3/pages/${pageId}`)).statusCode).toBe(200);
    expect((await call(rd, 'PATCH', `/api/v3/pages/${pageId}`, { content: { type: 'doc', content: [] } }, { 'if-match': '"2"' })).statusCode).toBe(403);
  });

  it('espace réservé : rien n’est visible hors de ses membres', async () => {
    db.prepare("INSERT INTO spaces (id, name, created_at, updated_at) VALUES ('cache', 'Caché', 0, 0)").run();
    db.prepare("INSERT INTO space_members (space_id, user_id, role) VALUES ('cache', 'ed1', 'edit')").run();
    const ed = await login('ed1');
    const { base, row } = await setup(ed, { spaceId: 'cache' });
    const pageId = await rowPage(ed, base, row);
    const ed2 = await login('ed2');
    expect((await call(ed2, 'GET', `/api/v3/bases/${base}/rows/${row}/page`)).statusCode).toBe(404);
    expect((await call(ed2, 'GET', `/api/v3/pages/${pageId}`)).statusCode).toBe(404);
  });

  it('jamais lisible sans compte, même dans un espace public', async () => {
    const ed = await login('ed1');
    const { base, row } = await setup(ed, { spaceId: publicSpace() });
    const pageId = await rowPage(ed, base, row);
    await write(ed, pageId, 'mot-public-cache');
    expect((await call(null, 'GET', `/api/v3/pages/${pageId}`)).statusCode).toBe(404);
    expect(canReadPage(db, null, pageId)).toBe(false);
    expect((await call(null, 'GET', `/api/v3/search?q=${encodeURIComponent('mot-public-cache')}`)).json().items).toEqual([]);
  });

  it('pas de permission propre, de partage, de déplacement, de duplication ni de sous-page', async () => {
    const admin = await login('admin');
    const { base, row } = await setup(admin);
    const pageId = await rowPage(admin, base, row);
    expect((await call(admin, 'PUT', `/api/v3/pages/${pageId}/permissions`, { entries: [{ userId: 'ed1', level: 'read' }] })).statusCode).toBe(409);
    expect((await call(admin, 'PUT', `/api/v3/pages/${pageId}/share`, {})).statusCode).toBe(409);
    expect((await call(admin, 'POST', `/api/v3/pages/${pageId}/move`, { parentId: null })).statusCode).toBe(409);
    expect((await call(admin, 'POST', `/api/v3/pages/${pageId}/duplicate`)).statusCode).toBe(409);
    expect((await call(admin, 'POST', `/api/v3/pages/${pageId}/copy`, { spaceId: publicSpace() })).statusCode).toBe(409);
    expect((await call(admin, 'DELETE', `/api/v3/pages/${pageId}`)).statusCode).toBe(409);
    expect((await call(admin, 'POST', '/api/v3/pages', { spaceId: teamSpace(), parentId: pageId, title: 'Sous' })).statusCode).toBe(400);
  });
});

describe('page ordinaire pour le reste', () => {
  it('versions, historique et If-Match comme une page', async () => {
    const ed = await login('ed1');
    const { base, row } = await setup(ed);
    const pageId = await rowPage(ed, base, row);
    const v = await write(ed, pageId, 'première');
    expect((await call(ed, 'PATCH', `/api/v3/pages/${pageId}`, { content: { type: 'doc', content: [para('x')] } }, { 'if-match': `"${v.version - 1}"` })).statusCode).toBe(412);
    const versions = (await call(ed, 'GET', `/api/v3/pages/${pageId}/versions`)).json() as { id: number }[];
    expect(versions.length).toBeGreaterThanOrEqual(1);
    const last = (await call(ed, 'GET', `/api/v3/pages/${pageId}/versions/${versions[0]!.id}`)).json();
    expect(JSON.stringify(last.content)).toContain('première');
  });

  it('la recherche trouve la page de ligne, avec sa base et sa ligne', async () => {
    const ed = await login('ed1');
    const { base, row } = await setup(ed);
    const pageId = await rowPage(ed, base, row);
    await write(ed, pageId, 'zygomorphe introuvable ailleurs');
    const items = (await call(ed, 'GET', '/api/v3/search?q=zygomorphe')).json().items as { id: string; row: unknown }[];
    expect(items).toEqual([expect.objectContaining({ id: pageId, row: { baseId: base, rowId: row } })]);
    const other = (await call(ed, 'GET', `/api/v3/search?q=${encodeURIComponent('Bienvenue')}`)).json().items as { row: unknown }[];
    expect(other.length).toBeGreaterThan(0);
    expect(other.every((i) => i.row === null)).toBe(true);
  });

  it('supprimer la ligne supprime sa page (définitif)', async () => {
    const ed = await login('ed1');
    const { base, row } = await setup(ed);
    const pageId = await rowPage(ed, base, row);
    await write(ed, pageId, 'à effacer');
    expect((await call(ed, 'POST', `/api/v3/bases/${base}/rows/delete`, { ids: [row] })).json()).toEqual({ deleted: 1 });
    expect(db.prepare('SELECT 1 FROM pages WHERE id = ?').get(pageId)).toBeUndefined();
    expect(db.prepare('SELECT 1 FROM page_versions WHERE page_id = ?').get(pageId)).toBeUndefined();
    expect((await call(ed, 'GET', `/api/v3/pages/${pageId}`)).statusCode).toBe(404);
  });

  it('la base à la corbeille emporte la page de ligne ; la restauration la rend', async () => {
    const ed = await login('ed1');
    const { base, row } = await setup(ed);
    const pageId = await rowPage(ed, base, row);
    expect((await call(ed, 'DELETE', `/api/v3/pages/${base}`)).statusCode).toBe(204);
    expect(db.prepare('SELECT deleted_at IS NOT NULL AS gone, trash_root FROM pages WHERE id = ?').get(pageId)).toEqual({ gone: 1, trash_root: base });
    expect((await call(ed, 'GET', `/api/v3/pages/${pageId}`)).statusCode).toBe(404);
    const trash = (await call(ed, 'GET', '/api/v3/trash')).json() as { id: string }[];
    expect(trash.map((p) => p.id)).toContain(base);
    expect(trash.map((p) => p.id)).not.toContain(pageId);
    expect((await call(ed, 'POST', `/api/v3/pages/${pageId}/restore`)).statusCode).toBe(404);
    expect((await call(ed, 'POST', `/api/v3/pages/${base}/restore`)).statusCode).toBe(200);
    expect((await call(ed, 'GET', `/api/v3/pages/${pageId}`)).json()).toMatchObject({ deletedAt: null, row: { rowId: row } });
  });

  it('dupliquer ou copier la base reclone les pages de ligne pour les nouvelles lignes (pièces jointes comprises)', async () => {
    const ed = await login('ed1');
    const { base, row } = await setup(ed);
    const pageId = await rowPage(ed, base, row);
    const boundary = `----nb${randomBytes(8).toString('hex')}`;
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from('IHDR'), randomBytes(40)]);
    const body = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n`), png, Buffer.from(`\r\n--${boundary}--\r\n`)]);
    const up = await app.inject({ method: 'POST', url: `/api/v3/pages/${pageId}/attachments`, payload: body, cookies: ed.cookies, headers: { ...ed.headers, 'content-type': `multipart/form-data; boundary=${boundary}` } });
    expect(up.statusCode).toBe(201);
    const att = up.json() as { id: string; name: string; size: number; mime: string };
    const cur = (await call(ed, 'GET', `/api/v3/pages/${pageId}`)).json() as { version: number };
    expect((await call(ed, 'PATCH', `/api/v3/pages/${pageId}`, {
      content: { type: 'doc', content: [para('contenu copié'), { type: 'attachment', attrs: { id: att.id, name: att.name, size: att.size, mime: att.mime } }] },
    }, { 'if-match': `"${cur.version}"` })).statusCode).toBe(200);

    const check = (copyBase: string) => {
      const newRow = (db.prepare('SELECT id FROM base_rows WHERE base_id = ?').get(copyBase) as { id: string }).id;
      expect(newRow).not.toBe(row);
      const copies = db.prepare('SELECT id, row_id, content, title FROM pages WHERE parent_id = ? AND row_id IS NOT NULL').all(copyBase) as { id: string; row_id: string; content: string; title: string }[];
      expect(copies).toHaveLength(1);
      expect(copies[0]!.row_id).toBe(newRow);
      expect(copies[0]!.title).toBe('Ligne un');
      expect(copies[0]!.content).toContain('contenu copié');
      expect(copies[0]!.content).not.toContain(att.id);
      const copied = db.prepare('SELECT id FROM attachments WHERE page_id = ?').all(copies[0]!.id) as { id: string }[];
      expect(copied).toHaveLength(1);
      expect(copies[0]!.content).toContain(copied[0]!.id);
      // La copie n'est pas une sous-page ordinaire de la base.
      expect(db.prepare('SELECT COUNT(*) AS n FROM pages WHERE parent_id = ? AND row_id IS NULL').get(copyBase)).toEqual({ n: 0 });
    };
    const dup = await call(ed, 'POST', `/api/v3/pages/${base}/duplicate`);
    expect(dup.statusCode).toBe(201);
    check(dup.json().id);
    const copy = await call(ed, 'POST', `/api/v3/pages/${base}/copy`, { spaceId: publicSpace() });
    expect(copy.statusCode).toBe(201);
    expect(copy.json().count).toBe(1);
    check(copy.json().page.id);
    // La source n'a pas bougé.
    expect(db.prepare('SELECT row_id FROM pages WHERE id = ?').get(pageId)).toEqual({ row_id: row });
  });
});

describe('garde : une page de ligne n’apparaît dans aucune liste de pages', () => {
  it('arborescence, /pages, corbeille, libellés, liens entrants, mes tâches, statistiques, export ZIP, partages', async () => {
    const admin = await login('admin');
    const target = (await call(admin, 'POST', '/api/v3/pages', { spaceId: teamSpace(), title: 'Cible' })).json() as { id: string };
    const stats = async () => (await call(admin, 'GET', '/api/v3/admin/instance')).json().stats as { pages: number; trashed: number };
    const before = await stats();
    const { base, row } = await setup(admin, { rowTitle: 'Ligne de garde' });
    const pageId = await rowPage(admin, base, row);
    const cur = (await call(admin, 'GET', `/api/v3/pages/${pageId}`)).json() as { version: number };
    expect((await call(admin, 'PATCH', `/api/v3/pages/${pageId}`, {
      content: { type: 'doc', content: [para('marqueur-de-garde'), { type: 'paragraph', content: [{ type: 'pageLink', attrs: { id: target.id } }] }] },
    }, { 'if-match': `"${cur.version}"` })).statusCode).toBe(200);
    expect((await call(admin, 'POST', `/api/v3/pages/${pageId}/labels`, { name: 'garde' })).statusCode).toBeLessThan(300);
    const absent = (res: { body: string }) => expect(res.body).not.toContain(pageId);

    absent(await call(admin, 'GET', '/api/v3/pages?limit=200'));
    absent(await call(admin, 'GET', `/api/v3/pages?parentId=${base}`));
    absent(await call(admin, 'GET', `/api/v3/pages?label=garde`));
    absent(await call(admin, 'GET', `/api/v3/pages?q=${encodeURIComponent('Ligne de garde')}`));
    absent(await call(admin, 'GET', `/api/v3/pages/${target.id}/backlinks`));
    absent(await call(admin, 'GET', '/api/v3/my-tasks'));
    const labels = (await call(admin, 'GET', '/api/v3/labels')).json() as { items: { name: string; count: number }[] };
    expect(labels.items.find((l) => l.name === 'garde')?.count ?? 0).toBe(0);
    expect(await stats()).toMatchObject({ pages: before.pages + 1, trashed: before.trashed }); // la base, pas sa page de ligne
    // Export ZIP de l'espace : la base sort en CSV, jamais la page de ligne.
    const zip = await call(admin, 'GET', `/api/v3/spaces/${teamSpace()}/export/zip`);
    expect(zip.statusCode).toBe(200);
    const files = unzipSync(new Uint8Array(zip.rawPayload));
    expect(Object.keys(files).some((n) => n.includes('Ligne de garde'))).toBe(false);
    expect(Object.values(files).some((f) => strFromU8(f).includes('marqueur-de-garde'))).toBe(false);
    // Partages publics (espace, sous-pages) : jamais servie.
    expect(spaceSharePages(db, teamSpace()).map((p) => p.id)).not.toContain(pageId);
    expect(sharedDescendants(db, base).map((p) => p.id)).not.toContain(pageId);
    // Corbeille : la base y est, pas la page de ligne.
    expect((await call(admin, 'DELETE', `/api/v3/pages/${base}`)).statusCode).toBe(204);
    absent(await call(admin, 'GET', '/api/v3/trash'));
    expect((await stats()).trashed).toBe(before.trashed + 1);
  });
});

describe('MCP get_row et update_row', () => {
  async function token(user: string, scopes: string[]) {
    const s = await login(user);
    const t = await call(s, 'POST', '/api/v3/tokens', { name: 'mcp', scopes, expiresInDays: 7 });
    return { Authorization: `Bearer ${t.json().token as string}` };
  }
  const tool = async (h: Record<string, string>, name: string, args: object) =>
    (await app.inject({ method: 'POST', url: '/mcp', headers: h, payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json() as { result?: { isError?: boolean; content: { text: string }[] }; error?: { code: number } };
  const data = (r: Awaited<ReturnType<typeof tool>>) => { expect(r.result?.isError, r.result?.content[0]?.text).toBeFalsy(); return JSON.parse(r.result!.content[0]!.text) as Record<string, unknown>; };
  const failed = (r: Awaited<ReturnType<typeof tool>>) => r.result?.isError === true;

  it('lit, ajoute puis remplace le contenu d’une ligne, avec contrôle de version', async () => {
    const ed = await login('ed1');
    const { base, row } = await setup(ed);
    const h = await token('ed1', ['read', 'write']);
    expect(data(await tool(h, 'get_row', { id: base, rowId: row }))).toMatchObject({ id: row, values: { Nom: 'Ligne un' }, content: '', version: null });

    // Ajout (crée la page), avec des cellules en même temps.
    const added = data(await tool(h, 'update_row', { id: base, rowId: row, values: { Nom: 'Ligne deux' }, content: '## Notes\n\nPremier paragraphe' }));
    expect(added).toMatchObject({ id: row, values: { Nom: 'Ligne deux' }, version: expect.any(Number) });
    const pageId = added.pageId as string;
    expect(db.prepare('SELECT row_id, title FROM pages WHERE id = ?').get(pageId)).toEqual({ row_id: row, title: 'Ligne deux' });
    data(await tool(h, 'update_row', { id: base, rowId: row, content: 'Second paragraphe' }));
    const read = data(await tool(h, 'get_row', { id: base, rowId: row }));
    expect(read.content).toContain('## Notes');
    expect(read.content).toContain('Premier paragraphe');
    expect(read.content).toContain('Second paragraphe');
    expect(read.content).not.toContain('# Ligne deux');

    // Remplacement : expectedVersion obligatoire et vérifié.
    expect(failed(await tool(h, 'update_row', { id: base, rowId: row, content: 'Tout neuf', mode: 'replace' }))).toBe(true);
    expect(failed(await tool(h, 'update_row', { id: base, rowId: row, content: 'Tout neuf', mode: 'replace', expectedVersion: (read.version as number) - 1 }))).toBe(true);
    expect(failed(await tool(h, 'update_row', { id: base, rowId: row, content: 'Tout neuf', mode: 'replace', expectedVersion: null }))).toBe(true);
    data(await tool(h, 'update_row', { id: base, rowId: row, content: 'Tout neuf', mode: 'replace', expectedVersion: read.version }));
    const after = data(await tool(h, 'get_row', { id: base, rowId: row }));
    expect(after.content).toContain('Tout neuf');
    expect(after.content).not.toContain('Premier paragraphe');
    expect(after.version).toBeGreaterThan(read.version as number);
    // Rien à modifier.
    expect(failed(await tool(h, 'update_row', { id: base, rowId: row }))).toBe(true);
  });

  it('remplacement d’une ligne sans page : expectedVersion null', async () => {
    const ed = await login('ed1');
    const { base, row } = await setup(ed);
    const h = await token('ed1', ['read', 'write']);
    expect(failed(await tool(h, 'update_row', { id: base, rowId: row, content: 'X', mode: 'replace', expectedVersion: 1 }))).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM pages WHERE row_id = ?').get(row)).toEqual({ n: 0 });
    data(await tool(h, 'update_row', { id: base, rowId: row, content: 'Premier contenu', mode: 'replace', expectedVersion: null }));
    expect(data(await tool(h, 'get_row', { id: base, rowId: row })).content).toContain('Premier contenu');
  });

  it('droits : lecteur sans outil d’écriture, jeton en lecture seule, ligne d’une autre base', async () => {
    const ed = await login('ed1');
    const { base, row } = await setup(ed);
    const other = await setup(ed, { title: 'Autre' });
    // Un compte lecteur ne voit pas les outils d'écriture (son jeton ne porte que la lecture).
    const rd = await token('rd', ['read']);
    expect(data(await tool(rd, 'get_row', { id: base, rowId: row }))).toMatchObject({ content: '', version: null });
    expect((await tool(rd, 'update_row', { id: base, rowId: row, content: 'x' })).error?.code).toBe(-32602);
    const ro = await token('ed1', ['read']);
    expect((await tool(ro, 'update_row', { id: base, rowId: row, content: 'x' })).error?.code).toBe(-32602);
    const h = await token('ed1', ['read', 'write']);
    expect(failed(await tool(h, 'get_row', { id: base, rowId: other.row }))).toBe(true);
    expect(failed(await tool(h, 'update_row', { id: base, rowId: other.row, content: 'x' }))).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM pages WHERE row_id IS NOT NULL').get()).toEqual({ n: 0 });
  });
});

describe('titre sur une ligne et budget de copie', () => {
  it('un titre de ligne à plusieurs lignes devient un titre sur une seule ligne', async () => {
    const admin = await login('admin');
    const { base, row } = await setup(admin, { rowTitle: 'Première\r\n  suite\tfin' });
    const pageId = await rowPage(admin, base, row);
    expect((await call(admin, 'GET', `/api/v3/pages/${pageId}`)).json()).toMatchObject({ title: 'Première suite fin' });
  });

  it('le clonage des pages de ligne s’arrête quand le budget de l’opération est épuisé', async () => {
    const admin = await login('admin');
    const { base, row } = await setup(admin);
    await rowPage(admin, base, row);
    const dup = (await call(admin, 'POST', '/api/v3/bases', { spaceId: teamSpace(), title: 'Cible' })).json() as { page: { id: string } };
    const rowMap = new Map([[row, 'autre-ligne']]);
    expect(() => cloneRowPages(db, base, dup.page.id, rowMap, 'admin', undefined, { pages: 0, bytes: 1_000_000 })).toThrow(/Trop de pages de ligne/);
    expect(() => cloneRowPages(db, base, dup.page.id, rowMap, 'admin', undefined, { pages: 5, bytes: 1 })).toThrow(/Trop de pages de ligne/);
  });
});
