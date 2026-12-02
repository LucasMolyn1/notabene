import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { type DB, openDb } from '../src/db.js';
import { csvCell, limits, MAX_ROWS, presentRows, propertiesOf } from '../src/lib/bases.js';
import { canReadPage } from '../src/lib/page-acl.js';
import { hashPassword } from '../src/lib/password.js';
import { seedDemo } from '../src/seed.js';
import { oldDb } from './migrations.js';

const env = { NODE_ENV: 'test', PUBLIC_URL: 'http://localhost:3000', ENCRYPTION_KEY: randomBytes(32).toString('base64'), AUTH_LOCAL: 'true', SEED_DEMO: 'false' };
const PASS = 'Sup3r-secret-pass';
let app: FastifyInstance;
let db: DB;

const sessions = new Map<string, Awaited<ReturnType<typeof makeSession>>>();
beforeEach(async () => {
  sessions.clear();
  db = openDb(':memory:');
  seedDemo(db);
  app = await buildApp({ config: loadConfig(env), db, clientDir: '/nonexistent' });
  for (const [email, role] of [['admin@example.com', 'admin'], ['ed1@example.com', 'editor'], ['ed2@example.com', 'editor'], ['rd@example.com', 'reader']] as const) {
    db.prepare('INSERT INTO users (id, sub, email, name, role, created_at, password_hash) VALUES (?,?,?,?,?,?,?)').run(email.split('@')[0], `local:${email}`, email, `Nom ${email.split('@')[0]}`, role, Date.now(), await hashPassword(PASS));
  }
});
afterEach(async () => { await app.close(); db.close(); });

async function makeSession(email: string) {
  const res = await app.inject({ method: 'POST', url: '/auth/local/login', payload: { email, password: PASS } });
  const cookie = res.cookies.find((c) => c.name === 'nb_session')!.value;
  const me = (await app.inject({ method: 'GET', url: '/api/v3/me', cookies: { nb_session: cookie } })).json();
  return { cookies: { nb_session: cookie }, headers: { 'x-csrf-token': me.csrf as string } };
}
async function login(email: string) {
  if (!sessions.has(email)) sessions.set(email, await makeSession(email));
  return sessions.get(email)!;
}
type S = Awaited<ReturnType<typeof makeSession>>;
const call = (s: S | null, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: object) =>
  app.inject({ method, url, payload, cookies: s?.cookies, headers: s?.headers });

const teamSpace = () => (db.prepare("SELECT id FROM spaces WHERE visibility = 'private'").get() as { id: string }).id;
const publicSpace = () => (db.prepare("SELECT id FROM spaces WHERE visibility = 'public'").get() as { id: string }).id;
const doc = () => JSON.stringify({ type: 'doc', content: [{ type: 'paragraph' }] });
function insertPage(id: string, spaceId: string, title: string, text = '') {
  db.prepare('INSERT INTO pages (id, space_id, title, content, text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, spaceId, title, doc(), text, Date.now(), Date.now());
}

async function newBase(s: S, title = 'Tâches', spaceId = teamSpace()) {
  const res = await call(s, 'POST', '/api/v3/bases', { spaceId, title });
  expect(res.statusCode).toBe(201);
  return res.json() as { page: { id: string }; properties: { id: string; name: string }[]; views: { id: string }[]; rows: unknown[] };
}
const addProp = async (s: S, base: string, body: object) => {
  const res = await call(s, 'POST', `/api/v3/bases/${base}/properties`, body);
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string; options: { id: string; name: string }[] };
};
const get = async (s: S | null, base: string) => (await call(s, 'GET', `/api/v3/bases/${base}`)).json() as {
  properties: { id: string; name: string }[]; rows: { id: string; values: Record<string, unknown> }[]; views: { id: string; config: { sort: unknown[]; filters: unknown[]; hidden: string[] } }[]; canWrite: boolean;
};

describe('création et lecture', () => {
  it('crée une base avec une colonne « Nom » et une vue', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed);
    expect(b.properties.map((p) => p.name)).toEqual(['Nom']);
    expect(b.views).toHaveLength(1);
    expect(b.rows).toEqual([]);
    expect((db.prepare('SELECT kind FROM pages WHERE id = ?').get(b.page.id) as { kind: string }).kind).toBe('base');
  });

  it('un lecteur ne crée pas de base', async () => {
    expect((await call(await login('rd@example.com'), 'POST', '/api/v3/bases', { spaceId: teamSpace(), title: 'x' })).statusCode).toBe(403);
  });

  it('une page ordinaire n’est pas une base', async () => {
    insertPage('pageordinaire', teamSpace(), 'Texte');
    expect((await call(await login('ed1@example.com'), 'GET', '/api/v3/bases/pageordinaire')).statusCode).toBe(404);
  });

  it('le type d’une page ne change jamais', async () => {
    const b = await newBase(await login('ed1@example.com'));
    expect(() => db.prepare("UPDATE pages SET kind = 'doc' WHERE id = ?").run(b.page.id)).toThrow(/type d'une page/);
    insertPage('pageordinaire', teamSpace(), 'Texte');
    expect(() => db.prepare("UPDATE pages SET kind = 'base' WHERE id = ?").run('pageordinaire')).toThrow(/type d'une page/);
  });

  it('le contenu d’éditeur d’une base ne se modifie pas', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed);
    const version = (db.prepare('SELECT version FROM pages WHERE id = ?').get(b.page.id) as { version: number }).version;
    const res = await app.inject({ method: 'PATCH', url: `/api/v3/pages/${b.page.id}`, payload: { content: JSON.parse(doc()) }, cookies: ed.cookies, headers: { ...ed.headers, 'if-match': `"${version}"` } });
    expect(res.statusCode).toBe(422);
    expect(res.body).toContain('lignes');
    const titre = await call(ed, 'PATCH', `/api/v3/pages/${b.page.id}`, { title: 'Renommée' });
    expect(titre.statusCode).toBe(200);
  });

  it('la liste des pages dit quelles pages sont des bases', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed);
    const list = (await call(ed, 'GET', `/api/v3/pages?spaceId=${teamSpace()}`)).json() as { items?: { id: string; kind: string }[] } | { id: string; kind: string }[];
    const items = Array.isArray(list) ? list : list.items!;
    expect(items.find((p) => p.id === b.page.id)?.kind).toBe('base');
  });
});

describe('droits', () => {
  it('une base d’une page restreinte reste invisible de qui n’y a pas accès, dans la lecture, l’écriture, l’export et la recherche', async () => {
    const ed1 = await login('ed1@example.com');
    const ed2 = await login('ed2@example.com');
    const b = await newBase(ed1, 'Budget secret');
    const nom = b.properties[0]!.id;
    await call(ed1, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: { [nom]: 'licornes confidentielles' } });
    const lock = await call(await login('admin@example.com'), 'PUT', `/api/v3/pages/${b.page.id}/permissions`, { entries: [{ userId: 'ed1', level: 'write' }] });
    expect(lock.statusCode).toBe(200);
    for (const [method, url] of [['GET', ''], ['GET', '/export'], ['POST', '/rows'], ['POST', '/properties'], ['POST', '/views'], ['POST', '/rows/delete']] as const) {
      expect((await call(ed2, method, `/api/v3/bases/${b.page.id}${url}`, method === 'POST' ? { values: {}, name: 'x', type: 'text', ids: ['a'] } : undefined)).statusCode, `${method} ${url}`).toBe(404);
    }
    expect(JSON.stringify((await call(ed2, 'GET', '/api/v3/search?q=licornes')).json())).not.toContain(b.page.id);
    expect(JSON.stringify((await call(ed1, 'GET', '/api/v3/search?q=licornes')).json())).toContain(b.page.id);
  });

  it('un lecteur lit mais ne modifie rien', async () => {
    const ed = await login('ed1@example.com');
    const rd = await login('rd@example.com');
    const b = await newBase(ed);
    expect((await get(rd, b.page.id)).canWrite).toBe(false);
    expect((await call(rd, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: {} })).statusCode).toBe(403);
    expect((await call(rd, 'POST', `/api/v3/bases/${b.page.id}/properties`, { name: 'x', type: 'text' })).statusCode).toBe(403);
    expect((await call(rd, 'GET', `/api/v3/bases/${b.page.id}/export`)).statusCode).toBe(200);
  });

  it('une permission de page en lecture seule empêche d’écrire', async () => {
    const ed1 = await login('ed1@example.com');
    const ed2 = await login('ed2@example.com');
    const b = await newBase(ed1);
    await call(await login('admin@example.com'), 'PUT', `/api/v3/pages/${b.page.id}/permissions`, { entries: [{ userId: 'ed1', level: 'write' }, { userId: 'ed2', level: 'read' }] });
    expect((await get(ed2, b.page.id)).canWrite).toBe(false);
    expect((await call(ed2, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: {} })).statusCode).toBe(403);
  });

  it('une base n’est jamais lisible sans compte, même dans un espace public', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed, 'Publique ?', publicSpace());
    expect((await call(null, 'GET', `/api/v3/bases/${b.page.id}`)).statusCode).toBe(404);
    expect((await call(null, 'GET', `/api/v3/bases/${b.page.id}/export`)).statusCode).toBe(404);
    // Absente du plan du site et de l'index des moteurs.
    expect((await call(null, 'GET', '/sitemap.xml')).body).not.toContain(b.page.id);
  });

  it('une base à la corbeille n’est plus lisible', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed);
    expect((await call(ed, 'DELETE', `/api/v3/pages/${b.page.id}`)).statusCode).toBe(204);
    expect((await call(ed, 'GET', `/api/v3/bases/${b.page.id}`)).statusCode).toBe(404);
    expect((await call(ed, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: {} })).statusCode).toBe(404);
  });

  it('une base ne se partage pas par lien public et les sous-pages bases sont écartées d’un partage', async () => {
    const ed = await login('ed1@example.com');
    const admin = await login('admin@example.com');
    await call(admin, 'PUT', '/api/v3/admin/sharing', { enabled: true });
    const b = await newBase(ed);
    const res = await call(ed, 'PUT', `/api/v3/pages/${b.page.id}/share`, {});
    expect(res.statusCode).toBe(409);
    // Une base placée sous une page partagée avec ses sous-pages n'est pas servie.
    insertPage('parentpartage', teamSpace(), 'Parent');
    db.prepare("UPDATE pages SET parent_id = 'parentpartage' WHERE id = ?").run(b.page.id);
    const shared = await call(ed, 'PUT', '/api/v3/pages/parentpartage/share', { includeChildren: true });
    expect(shared.statusCode).toBe(201);
    const token = (shared.json() as { url: string }).url.split('/share/')[1]!;
    const tree = await call(null, 'GET', `/api/v3/public/shares/${token}`);
    expect(tree.statusCode).toBe(200);
    expect(JSON.stringify(tree.json())).toContain('Parent');
    expect(JSON.stringify(tree.json())).not.toContain(b.page.id);
    expect((await call(null, 'GET', `/api/v3/public/shares/${token}/pages/${b.page.id}`)).statusCode).toBe(404);
  });

  it('défense en profondeur : un partage qui existerait sur une base ne serait pas servi, et les noms ne vont qu’aux comptes connectés', async () => {
    const ed = await login('ed1@example.com');
    await call(await login('admin@example.com'), 'PUT', '/api/v3/admin/sharing', { enabled: true });
    const b = await newBase(ed);
    db.prepare("INSERT INTO page_shares (id, page_id, token, include_children, indexing, created_at, updated_at) VALUES ('sh1', ?, 'T'||hex(randomblob(20)), 0, 0, 0, 0)").run(b.page.id);
    const token = (db.prepare('SELECT token FROM page_shares WHERE id = ?').get('sh1') as { token: string }).token;
    expect((await app.inject({ method: 'GET', url: `/api/v3/public/shares/${token}` })).statusCode).toBe(404);

    const who = (await addProp(ed, b.page.id, { name: 'R', type: 'person' })).id;
    await call(ed, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: { [who]: 'ed1' } });
    const props = propertiesOf(db, b.page.id);
    const ctx = { db, auth: null, spaces: new Set<string>(), baseId: b.page.id };
    expect(presentRows(ctx, props, true)[0]!.values[who]).toEqual({ id: 'ed1', name: 'Nom ed1' });
    expect(presentRows(ctx, props, false)[0]!.values[who]).toBeUndefined();
  });
});

describe('colonnes et valeurs', () => {
  it('chaque type de colonne valide ses valeurs', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed);
    const id = b.page.id;
    const txt = b.properties[0]!.id;
    const num = (await addProp(ed, id, { name: 'Prix', type: 'number' })).id;
    const date = (await addProp(ed, id, { name: 'Échéance', type: 'date' })).id;
    const check = (await addProp(ed, id, { name: 'Fait', type: 'checkbox' })).id;
    const sel = await addProp(ed, id, { name: 'Priorité', type: 'select', options: [{ name: 'Haute', color: 'red' }, { name: 'Basse' }] });
    const multi = await addProp(ed, id, { name: 'Tags', type: 'multi_select', options: [{ name: 'a' }, { name: 'b' }] });
    const status = await addProp(ed, id, { name: 'Statut', type: 'status' });
    expect(status.options.map((o) => o.name)).toEqual(['À faire', 'En cours', 'Terminé']);
    const post = async (values: object) => call(ed, 'POST', `/api/v3/bases/${id}/rows`, { values });

    expect((await post({ [txt]: 'ok', [num]: 12.5, [date]: '2026-12-31', [check]: true, [sel.id]: sel.options[0]!.id, [multi.id]: multi.options.map((o) => o.id), [status.id]: status.options[1]!.id })).statusCode).toBe(201);

    const bad: [string, object][] = [
      ['texte non chaîne', { [txt]: 12 }],
      ['texte trop long', { [txt]: 'x'.repeat(2001) }],
      ['nombre en chaîne', { [num]: '12' }],
      ['nombre infini', { [num]: 1e300 }],
      ['date impossible', { [date]: '2026-02-30' }],
      ['date mal formée', { [date]: '31/12/2026' }],
      ['case non booléenne', { [check]: 'oui' }],
      ['option inconnue', { [sel.id]: 'ffffffffff' }],
      ['option d’une autre colonne', { [sel.id]: multi.options[0]!.id }],
      ['multi non tableau', { [multi.id]: multi.options[0]!.id }],
      ['multi option inconnue', { [multi.id]: ['ffffffffff'] }],
      ['colonne inconnue', { nimportequoi: 'x' }],
      ['clé de prototype', JSON.parse('{"__proto__": "x"}')],
    ];
    for (const [label, values] of bad) expect((await post(values)).statusCode, label).toBe(400);
    expect((await get(ed, id)).rows).toHaveLength(1);
  });

  it('null efface une cellule et les modifications de deux personnes sur des cellules différentes se cumulent', async () => {
    const ed1 = await login('ed1@example.com');
    const ed2 = await login('ed2@example.com');
    const b = await newBase(ed1);
    const a = b.properties[0]!.id;
    const n = (await addProp(ed1, b.page.id, { name: 'N', type: 'number' })).id;
    const row = (await call(ed1, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: { [a]: 'un' } })).json() as { id: string };
    await call(ed1, 'PATCH', `/api/v3/bases/${b.page.id}/rows/${row.id}`, { values: { [a]: 'deux' } });
    await call(ed2, 'PATCH', `/api/v3/bases/${b.page.id}/rows/${row.id}`, { values: { [n]: 5 } });
    expect((await get(ed1, b.page.id)).rows[0]!.values).toEqual({ [a]: 'deux', [n]: 5 });
    await call(ed2, 'PATCH', `/api/v3/bases/${b.page.id}/rows/${row.id}`, { values: { [a]: null } });
    expect((await get(ed1, b.page.id)).rows[0]!.values).toEqual({ [n]: 5 });
    expect((await call(ed1, 'PATCH', `/api/v3/bases/${b.page.id}/rows/inconnue`, { values: {} })).statusCode).toBe(404);
  });

  it('les noms d’options sont uniques et les identifiants ne s’inventent pas', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed);
    expect((await call(ed, 'POST', `/api/v3/bases/${b.page.id}/properties`, { name: 'S', type: 'select', options: [{ name: 'A' }, { name: 'a' }] })).statusCode).toBe(400);
    expect((await call(ed, 'POST', `/api/v3/bases/${b.page.id}/properties`, { name: 'S', type: 'text', options: [{ name: 'A' }] })).statusCode).toBe(400);
    const p = await addProp(ed, b.page.id, { name: 'S', type: 'select', options: [{ name: 'A', id: 'aaaaaaaaaa' } as never] });
    expect(p.options[0]!.id).not.toBe('aaaaaaaaaa');
    expect(p.options[0]!.id).toMatch(/^[0-9a-f]{10}$/);
  });

  it('retirer une option efface sa valeur dans les lignes ; supprimer une colonne efface ses cellules et ses références de vue', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed);
    const id = b.page.id;
    const sel = await addProp(ed, id, { name: 'S', type: 'select', options: [{ name: 'A' }, { name: 'B' }] });
    const multi = await addProp(ed, id, { name: 'M', type: 'multi_select', options: [{ name: 'x' }, { name: 'y' }] });
    const [oa, ob] = sel.options as [{ id: string }, { id: string }];
    const [ox, oy] = multi.options as [{ id: string }, { id: string }];
    await call(ed, 'POST', `/api/v3/bases/${id}/rows`, { values: { [sel.id]: oa.id, [multi.id]: [ox.id, oy.id] } });
    await call(ed, 'POST', `/api/v3/bases/${id}/rows`, { values: { [sel.id]: ob.id } });
    const patched = await call(ed, 'PATCH', `/api/v3/bases/${id}/properties/${sel.id}`, { options: [{ id: ob.id, name: 'B' }] });
    expect(patched.statusCode).toBe(200);
    await call(ed, 'PATCH', `/api/v3/bases/${id}/properties/${multi.id}`, { options: [{ id: oy.id, name: 'y' }] });
    const rows = (await get(ed, id)).rows;
    expect(rows[0]!.values[sel.id]).toBeUndefined();
    expect(rows[0]!.values[multi.id]).toEqual([oy.id]);
    expect(rows[1]!.values[sel.id]).toBe(ob.id);

    const view = (await get(ed, id)).views[0]!;
    await call(ed, 'PATCH', `/api/v3/bases/${id}/views/${view.id}`, { config: { sort: [{ propertyId: sel.id, dir: 'asc' }], filters: [{ propertyId: sel.id, op: 'eq', value: ob.id }], hidden: [multi.id] } });
    expect((await call(ed, 'DELETE', `/api/v3/bases/${id}/properties/${sel.id}`)).statusCode).toBe(204);
    expect((await call(ed, 'DELETE', `/api/v3/bases/${id}/properties/${multi.id}`)).statusCode).toBe(204);
    const after = await get(ed, id);
    expect(JSON.stringify(after.rows)).not.toContain(ob.id);
    expect(after.views[0]!.config).toEqual({ type: 'table', sort: [], filters: [], hidden: [] });
    expect((db.prepare('SELECT vals FROM base_rows WHERE base_id = ?').all(id) as { vals: string }[]).map((r) => r.vals).join('')).not.toContain(sel.id);
    // La dernière colonne reste.
    expect((await call(ed, 'DELETE', `/api/v3/bases/${id}/properties/${b.properties[0]!.id}`)).statusCode).toBe(409);
  });

  it('le nombre de colonnes et de lignes est plafonné', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed);
    for (let i = 1; i < 50; i++) await addProp(ed, b.page.id, { name: `c${i}`, type: 'text' });
    expect((await call(ed, 'POST', `/api/v3/bases/${b.page.id}/properties`, { name: 'de trop', type: 'text' })).statusCode).toBe(409);
    const ins = db.prepare("INSERT INTO base_rows (id, base_id, position, vals, created_at, updated_at) VALUES (?, ?, ?, '{}', 0, 0)");
    db.transaction(() => { for (let i = 0; i < MAX_ROWS; i++) ins.run(`r${i}`, b.page.id, i); })();
    expect((await call(ed, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: {} })).statusCode).toBe(409);
  });
});

describe('personnes et liens vers des pages', () => {
  it('on ne désigne qu’une personne qui peut lire la base, et son nom n’est montré qu’à un compte connecté', async () => {
    const ed1 = await login('ed1@example.com');
    const b = await newBase(ed1);
    const who = (await addProp(ed1, b.page.id, { name: 'Responsable', type: 'person' })).id;
    await call(await login('admin@example.com'), 'PUT', `/api/v3/pages/${b.page.id}/permissions`, { entries: [{ userId: 'ed1', level: 'write' }, { userId: 'rd', level: 'read' }] });
    // ed2 ne lit pas la base : même réponse qu'une personne qui n'existe pas.
    const refused = await call(ed1, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: { [who]: 'ed2' } });
    const absent = await call(ed1, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: { [who]: 'personne-inconnue' } });
    expect(refused.statusCode).toBe(400);
    expect(absent.statusCode).toBe(400);
    expect(refused.json()).toEqual(absent.json());
    const ok = await call(ed1, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: { [who]: 'rd' } });
    expect(ok.statusCode).toBe(201);
    expect((await get(ed1, b.page.id)).rows[0]!.values[who]).toEqual({ id: 'rd', name: 'Nom rd' });
    // Le compte désigné est désactivé : son nom disparaît de la base.
    db.prepare("UPDATE users SET disabled = 1 WHERE id = 'rd'").run();
    expect((await get(ed1, b.page.id)).rows[0]!.values[who]).toBeUndefined();
  });

  it('un lien vers une page illisible est refusé, et son titre disparaît pour qui ne peut plus la lire', async () => {
    const ed1 = await login('ed1@example.com');
    const ed2 = await login('ed2@example.com');
    const b = await newBase(ed1);
    const link = (await addProp(ed1, b.page.id, { name: 'Page', type: 'page_link' })).id;
    insertPage('pagesecrete01', teamSpace(), 'Titre confidentiel');
    insertPage('pagelibre001', teamSpace(), 'Titre libre');
    await call(await login('admin@example.com'), 'PUT', '/api/v3/pages/pagesecrete01/permissions', { entries: [{ userId: 'ed1', level: 'write' }] });
    expect((await call(ed2, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: { [link]: 'pagesecrete01' } })).statusCode).toBe(400);
    expect((await call(ed1, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: { [link]: 'pagesecrete01' } })).statusCode).toBe(201);
    expect((await call(ed1, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: { [link]: 'pagelibre001' } })).statusCode).toBe(201);
    const vu1 = JSON.stringify((await call(ed1, 'GET', `/api/v3/bases/${b.page.id}`)).json());
    const vu2 = JSON.stringify((await call(ed2, 'GET', `/api/v3/bases/${b.page.id}`)).json());
    expect(vu1).toContain('Titre confidentiel');
    expect(vu2).not.toContain('Titre confidentiel');
    expect(vu2).not.toContain('pagesecrete01');
    expect(vu2).toContain('Titre libre');
    expect((await call(ed1, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: { [link]: 'inexistante' } })).statusCode).toBe(400);
  });
});

describe('vues', () => {
  it('une vue ne cite que des colonnes de la base, il en reste toujours une, au plus dix', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed);
    const nom = b.properties[0]!.id;
    expect((await call(ed, 'POST', `/api/v3/bases/${b.page.id}/views`, { name: 'v', config: { sort: [{ propertyId: 'fantome', dir: 'asc' }] } })).statusCode).toBe(400);
    expect((await call(ed, 'POST', `/api/v3/bases/${b.page.id}/views`, { name: 'v', config: { filters: [{ propertyId: nom, op: 'eval', value: 'x' }] } })).statusCode).toBe(400);
    expect((await call(ed, 'POST', `/api/v3/bases/${b.page.id}/views`, { name: 'v', config: { code: 'alert(1)' } })).statusCode).toBe(400);
    const ok = await call(ed, 'POST', `/api/v3/bases/${b.page.id}/views`, { name: 'Triée', config: { sort: [{ propertyId: nom, dir: 'desc' }] } });
    expect(ok.statusCode).toBe(201);
    for (let i = 0; i < 8; i++) expect((await call(ed, 'POST', `/api/v3/bases/${b.page.id}/views`, { name: `v${i}` })).statusCode).toBe(201);
    expect((await call(ed, 'POST', `/api/v3/bases/${b.page.id}/views`, { name: 'onzième' })).statusCode).toBe(409);
    for (const v of (await get(ed, b.page.id)).views.slice(1)) expect((await call(ed, 'DELETE', `/api/v3/bases/${b.page.id}/views/${v.id}`)).statusCode).toBe(204);
    const last = (await get(ed, b.page.id)).views[0]!;
    expect((await call(ed, 'DELETE', `/api/v3/bases/${b.page.id}/views/${last.id}`)).statusCode).toBe(409);
  });
});

describe('export CSV', () => {
  it('neutralise les formules et protège les guillemets', async () => {
    expect(csvCell('=1+1')).toBe("'=1+1");
    expect(csvCell('+33')).toBe("'+33");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('dit "oui"')).toBe('"dit ""oui"""');
    const ed = await login('ed1@example.com');
    const b = await newBase(ed, 'Mes données / 2026 ✓');
    const nom = b.properties[0]!.id;
    await call(ed, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: { [nom]: '=HYPERLINK("http://x")' } });
    const res = await call(ed, 'GET', `/api/v3/bases/${b.page.id}/export`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="[\w.-]+\.csv"$/);
    expect(res.body).toContain(`"'=HYPERLINK(""http://x"")"`);
  });
});

describe('relecture : une base n’existe pas pour qui n’a pas de compte', () => {
  async function publicBase() {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed, 'Base publique cachée', publicSpace());
    const nom = b.properties[0]!.id;
    await call(ed, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: { [nom]: 'cellule confidentielle' } });
    return { ed, b };
  }

  it('ni la liste des pages, ni la page, ni son export, ni la recherche, ni les commentaires ne la montrent', async () => {
    const { b } = await publicBase();
    const list = JSON.stringify((await call(null, 'GET', `/api/v3/pages?spaceId=${publicSpace()}`)).json());
    expect(list).not.toContain(b.page.id);
    expect(list).not.toContain('confidentielle');
    expect((await call(null, 'GET', `/api/v3/pages/${b.page.id}`)).statusCode).toBe(404);
    expect((await call(null, 'GET', `/api/v3/pages/${b.page.id}/export?format=json`)).statusCode).toBe(404);
    expect((await call(null, 'GET', `/api/v3/pages/${b.page.id}/comments`)).statusCode).toBe(404);
    const found = JSON.stringify((await call(null, 'GET', '/api/v3/search?q=confidentielle')).json());
    expect(found).not.toContain(b.page.id);
    expect(found).not.toContain('confidentielle');
    // Une page ordinaire du même espace reste lisible : la règle ne vise que les bases.
    expect(JSON.stringify((await call(null, 'GET', `/api/v3/pages?spaceId=${publicSpace()}`)).json())).toContain('Bienvenue');
  });

  it('un jeton sans la portée de lecture n’y a pas droit non plus', async () => {
    const { b } = await publicBase();
    const user = { id: 'ed1', name: 'Nom ed1', email: 'ed1@example.com', role: 'editor' as const };
    const reading = { user, via: 'token' as const, scopes: new Set(['read']) };
    const writeOnly = { user, via: 'token' as const, scopes: new Set(['write']) };
    expect(canReadPage(db, reading, b.page.id)).toBe(true);
    expect(canReadPage(db, writeOnly, b.page.id)).toBe(false);
    expect(canReadPage(db, null, b.page.id)).toBe(false);
    expect(canReadPage(db, writeOnly, (db.prepare("SELECT id FROM pages WHERE kind = 'doc' AND space_id = ? LIMIT 1").get(publicSpace()) as { id: string }).id)).toBe(true);
  });

  it('le flux temps réel ne dit rien d’une base à un visiteur anonyme, et reste complet pour un compte', async () => {
    const { b } = await publicBase();
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;
    const watch = async (cookie?: string) => {
      const controller = new AbortController();
      const res = await fetch(`http://127.0.0.1:${port}/api/v3/events`, { headers: cookie ? { cookie: `nb_session=${cookie}` } : {}, signal: controller.signal });
      const box = { text: '', stop: () => controller.abort() };
      void (async () => { const r = res.body!.getReader(); const d = new TextDecoder(); for (;;) { const { value, done } = await r.read(); if (done) break; box.text += d.decode(value); } })().catch(() => undefined);
      return box;
    };
    const anon = await watch();
    const account = await watch((await login('ed2@example.com')).cookies.nb_session);
    const pause = () => new Promise((r) => setTimeout(r, 250));
    await pause();
    app.bus.publish({ type: 'base.changed', spaceId: publicSpace(), pageId: b.page.id, by: { id: 'ed1', name: 'Nom ed1' } });
    app.bus.publish({ type: 'page.updated', spaceId: publicSpace(), pageId: b.page.id, version: 77 });
    await pause();
    expect(account.text).toContain('base.changed');
    expect(anon.text).not.toContain('base.changed');
    expect(anon.text).not.toContain('"version":77');
    expect(anon.text).not.toContain('Nom ed1');
    anon.stop(); account.stop();
  });
});

describe('relecture : tailles, export et noms', () => {
  it('une ligne ne dépasse pas 20 000 caractères, même par modifications successives, et la base a une taille maximale', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed);
    const cols: string[] = [b.properties[0]!.id];
    for (let i = 0; i < 11; i++) cols.push((await addProp(ed, b.page.id, { name: `t${i}`, type: 'text' })).id);
    const row = (await call(ed, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: {} })).json() as { id: string };
    const results: number[] = [];
    for (const c of cols) results.push((await call(ed, 'PATCH', `/api/v3/bases/${b.page.id}/rows/${row.id}`, { values: { [c]: 'x'.repeat(2000) } })).statusCode);
    expect(results.slice(0, 9).every((c) => c === 200)).toBe(true);
    expect(results.slice(9)).toContain(400);
    const total = (db.prepare('SELECT length(vals) AS n FROM base_rows WHERE id = ?').get(row.id) as { n: number }).n;
    expect(total).toBeLessThanOrEqual(20_000);
    // Taille totale : on remplit directement, l'écriture suivante est refusée.
    db.prepare('UPDATE base_rows SET vals = ? WHERE id = ?').run(JSON.stringify({ [cols[0]!]: 'y'.repeat(1900) }) + ' '.repeat(10_000_000), row.id);
    expect((await call(ed, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: { [cols[0]!]: 'encore' } })).statusCode).toBe(409);
  });

  it('le CSV laisse les nombres négatifs et les dates tels quels, et protège toujours le texte', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed);
    const n = (await addProp(ed, b.page.id, { name: 'N', type: 'number' })).id;
    const d = (await addProp(ed, b.page.id, { name: 'D', type: 'date' })).id;
    await call(ed, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: { [b.properties[0]!.id]: '-texte', [n]: -5, [d]: '2026-01-02' } });
    const csv = (await call(ed, 'GET', `/api/v3/bases/${b.page.id}/export`)).body;
    expect(csv).toContain("'-texte,-5,2026-01-02");
  });

  it('les caractères de direction du texte sont retirés des noms et des valeurs', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed);
    const p = await call(ed, 'POST', `/api/v3/bases/${b.page.id}/properties`, { name: 'Prix\u202Etxt.exe', type: 'text' });
    expect(p.json().name).toBe('Prixtxt.exe');
    expect((await call(ed, 'POST', `/api/v3/bases/${b.page.id}/properties`, { name: '\u202E\u2066', type: 'text' })).statusCode).toBe(400);
    const row = await call(ed, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: { [b.properties[0]!.id]: 'a\u202Eb' } });
    expect(Object.values((row.json() as { values: Record<string, string> }).values)).toEqual(['ab']);
    const opt = await call(ed, 'POST', `/api/v3/bases/${b.page.id}/properties`, { name: 'S', type: 'select', options: [{ name: 'x\u202Ey' }] });
    expect((opt.json() as { options: { name: string }[] }).options[0]!.name).toBe('xy');
  });

  it('dans un espace personnel, la suppression de lignes n’écrit aucun détail au journal', async () => {
    const ed = await login('ed1@example.com');
    const admin = await login('admin@example.com');
    await call(admin, 'PUT', '/api/v3/admin/personal-spaces', { enabled: true });
    const sp = await call(ed, 'POST', '/api/v3/spaces/personal');
    expect(sp.statusCode).toBe(201);
    const b = await newBase(ed, 'Privée', (sp.json() as { id: string }).id);
    const row = (await call(ed, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: {} })).json() as { id: string };
    await call(ed, 'POST', `/api/v3/bases/${b.page.id}/rows/delete`, { ids: [row.id] });
    const entry = db.prepare("SELECT meta FROM audit_log WHERE action = 'base.rows.delete' ORDER BY id DESC LIMIT 1").get() as { meta: string | null };
    expect(entry.meta ?? '').not.toContain('count');
  });
});

describe('formules', () => {
  async function priced() {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed);
    const id = b.page.id;
    const prix = (await addProp(ed, id, { name: 'Prix', type: 'number' })).id;
    const qte = (await addProp(ed, id, { name: 'Quantité', type: 'number' })).id;
    const total = (await addProp(ed, id, { name: 'Total', type: 'formula', formula: 'prop("Prix") * prop("Quantité")' })).id;
    const row = (await call(ed, 'POST', `/api/v3/bases/${id}/rows`, { values: { [prix]: 4, [qte]: 3 } })).json() as { id: string; values: Record<string, unknown> };
    return { ed, id, prix, qte, total, row };
  }

  it('une colonne calculée se met à jour avec les cellules, et se lit en lecture, en export et après modification', async () => {
    const { ed, id, prix, total, row } = await priced();
    expect(row.values[total]).toBe(12);
    expect((await get(ed, id)).rows[0]!.values[total]).toBe(12);
    const patched = (await call(ed, 'PATCH', `/api/v3/bases/${id}/rows/${row.id}`, { values: { [prix]: 5 } })).json() as { values: Record<string, unknown> };
    expect(patched.values[total]).toBe(15);
    expect((await call(ed, 'GET', `/api/v3/bases/${id}/export`)).body).toContain('5,3,15');
    // Une formule dont une cellule manque n'a pas de valeur.
    const empty = (await call(ed, 'POST', `/api/v3/bases/${id}/rows`, { values: {} })).json() as { values: Record<string, unknown> };
    expect(empty.values[total]).toBeUndefined();
  });

  it('une colonne calculée ne s’écrit pas et aucune valeur n’est stockée', async () => {
    const { ed, id, total, row } = await priced();
    expect((await call(ed, 'PATCH', `/api/v3/bases/${id}/rows/${row.id}`, { values: { [total]: 99 } })).statusCode).toBe(400);
    expect((await call(ed, 'POST', `/api/v3/bases/${id}/rows`, { values: { [total]: 99 } })).statusCode).toBe(400);
    expect((db.prepare('SELECT vals FROM base_rows WHERE id = ?').get(row.id) as { vals: string }).vals).not.toContain(total);
  });

  it('formules refusées à l’enregistrement : syntaxe, colonne inconnue, chaîne de formules, formule sur une colonne ordinaire, plafond', async () => {
    const { ed, id, total } = await priced();
    const add = (body: object) => call(ed, 'POST', `/api/v3/bases/${id}/properties`, body);
    expect((await add({ name: 'F1', type: 'formula', formula: '1 +' })).statusCode).toBe(400);
    expect((await add({ name: 'F2', type: 'formula', formula: 'eval("1")' })).statusCode).toBe(400);
    expect((await add({ name: 'F3', type: 'formula', formula: 'prop("Inconnue")' })).statusCode).toBe(400);
    expect((await add({ name: 'F4', type: 'formula', formula: 'prop("Total") + 1' })).statusCode).toBe(400);
    expect((await add({ name: 'F5', type: 'formula' })).statusCode).toBe(400);
    expect((await add({ name: 'F6', type: 'text', formula: '1' })).statusCode).toBe(400);
    expect((await add({ name: 'F7', type: 'formula', formula: '1'.repeat(501) })).statusCode).toBe(400);
    expect((await call(ed, 'PATCH', `/api/v3/bases/${id}/properties/${total}`, { formula: 'prop("Total")' })).statusCode).toBe(400);
    const plain = (await addProp(ed, id, { name: 'Simple', type: 'text' })).id;
    expect((await call(ed, 'PATCH', `/api/v3/bases/${id}/properties/${plain}`, { formula: '1' })).statusCode).toBe(400);
    for (let i = 0; i < 9; i++) expect((await add({ name: `ok${i}`, type: 'formula', formula: `prop("Prix") + ${i}` })).statusCode).toBe(201);
    expect((await add({ name: 'de trop', type: 'formula', formula: '1' })).statusCode).toBe(409);
  });

  it('on ne renomme ni ne supprime une colonne lue par une formule, et on peut corriger la formule', async () => {
    const { ed, id, prix, total, row } = await priced();
    expect((await call(ed, 'PATCH', `/api/v3/bases/${id}/properties/${prix}`, { name: 'Tarif' })).statusCode).toBe(409);
    expect((await call(ed, 'DELETE', `/api/v3/bases/${id}/properties/${prix}`)).statusCode).toBe(409);
    const fixed = await call(ed, 'PATCH', `/api/v3/bases/${id}/properties/${total}`, { formula: 'prop("Prix") * 2' });
    expect(fixed.statusCode).toBe(200);
    expect((await get(ed, id)).rows.find((r) => r.id === row.id)!.values[total]).toBe(8);
    expect((await call(ed, 'PATCH', `/api/v3/bases/${id}/properties/${prix}`, { name: 'Tarif' })).statusCode).toBe(409);
    expect((await call(ed, 'DELETE', `/api/v3/bases/${id}/properties/${total}`)).statusCode).toBe(204);
    expect((await call(ed, 'PATCH', `/api/v3/bases/${id}/properties/${prix}`, { name: 'Tarif' })).statusCode).toBe(200);
  });

  it('une formule ne révèle ni le nom d’une personne ni le titre d’une page que le lecteur ne peut pas lire', async () => {
    const ed1 = await login('ed1@example.com');
    const ed2 = await login('ed2@example.com');
    const b = await newBase(ed1);
    const id = b.page.id;
    const who = (await addProp(ed1, id, { name: 'Responsable', type: 'person' })).id;
    const link = (await addProp(ed1, id, { name: 'Page', type: 'page_link' })).id;
    const f1 = (await addProp(ed1, id, { name: 'Qui', type: 'formula', formula: 'prop("Responsable")' })).id;
    const f2 = (await addProp(ed1, id, { name: 'Où', type: 'formula', formula: 'upper(prop("Page"))' })).id;
    insertPage('pagesecrete02', teamSpace(), 'Titre confidentiel');
    await call(await login('admin@example.com'), 'PUT', '/api/v3/pages/pagesecrete02/permissions', { entries: [{ userId: 'ed1', level: 'write' }] });
    await call(ed1, 'POST', `/api/v3/bases/${id}/rows`, { values: { [who]: 'ed1', [link]: 'pagesecrete02' } });
    const mine = (await get(ed1, id)).rows[0]!.values;
    expect(mine[f1]).toBe('Nom ed1');
    expect(mine[f2]).toBe('TITRE CONFIDENTIEL');
    const theirs = (await call(ed2, 'GET', `/api/v3/bases/${id}`)).body;
    expect(theirs).not.toContain('TITRE CONFIDENTIEL');
    expect(theirs).not.toContain('Titre confidentiel');
    // Personne désactivée : son nom n'apparaît plus, formules comprises.
    db.prepare("UPDATE users SET disabled = 1 WHERE id = 'ed1'").run();
    const after = (await call(ed2, 'GET', `/api/v3/bases/${id}`)).json() as { rows: unknown[] };
    expect(JSON.stringify(after.rows)).not.toContain('Nom ed1');
  });

  it('deux colonnes ne portent pas le même nom, quelle que soit la casse ou la composition des accents', async () => {
    const { ed, id, prix } = await priced();
    const add = (name: string) => call(ed, 'POST', `/api/v3/bases/${id}/properties`, { name, type: 'text' });
    expect((await add('Prix')).statusCode).toBe(409);
    expect((await add('prix')).statusCode).toBe(409);
    expect((await add('  PRIX ')).statusCode).toBe(409);
    expect((await add('Éléphant')).statusCode).toBe(201);
    expect((await add('E\u0301le\u0301phant')).statusCode).toBe(409);
    const other = (await addProp(ed, id, { name: 'Autre', type: 'text' })).id;
    expect((await call(ed, 'PATCH', `/api/v3/bases/${id}/properties/${other}`, { name: 'prix' })).statusCode).toBe(409);
    expect((await call(ed, 'PATCH', `/api/v3/bases/${id}/properties/${other}`, { name: 'Autre bis' })).statusCode).toBe(200);
    // Se renommer soi-même avec une autre casse reste possible, seulement si la colonne n'est lue par aucune formule.
    expect((await call(ed, 'PATCH', `/api/v3/bases/${id}/properties/${other}`, { name: 'AUTRE BIS' })).statusCode).toBe(200);
    expect((await get(ed, id)).properties.find((p) => p.id === prix)!.name).toBe('Prix');
  });

  it('une case décochée vaut faux pour une formule, et le résultat reste un nombre dans le CSV', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed);
    const id = b.page.id;
    const fait = (await addProp(ed, id, { name: 'Fait', type: 'checkbox' })).id;
    const inv = (await addProp(ed, id, { name: 'Inverse', type: 'formula', formula: '!prop("Fait")' })).id;
    const eq = (await addProp(ed, id, { name: 'Faux', type: 'formula', formula: 'prop("Fait") == false' })).id;
    const neg = (await addProp(ed, id, { name: 'Négatif', type: 'formula', formula: '0 - 5' })).id;
    await call(ed, 'POST', `/api/v3/bases/${id}/rows`, { values: {} });
    await call(ed, 'POST', `/api/v3/bases/${id}/rows`, { values: { [fait]: true } });
    const rows = (await get(ed, id)).rows;
    expect(rows[0]!.values[inv]).toBe(true);
    expect(rows[0]!.values[eq]).toBe(true);
    expect(rows[1]!.values[inv]).toBe(false);
    expect(rows[1]!.values[eq]).toBe(false);
    expect((await call(ed, 'GET', `/api/v3/bases/${id}/export`)).body).toContain(',-5');
    expect((await call(ed, 'GET', `/api/v3/bases/${id}/export`)).body).not.toContain("'-5");
    void neg;
  });

  it('le travail des formules de texte est borné pour toute une lecture', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed);
    const id = b.page.id;
    const f = (await addProp(ed, id, { name: 'Majuscules', type: 'formula', formula: 'upper(prop("Nom"))' })).id;
    for (let i = 0; i < 6; i++) await call(ed, 'POST', `/api/v3/bases/${id}/rows`, { values: { [b.properties[0]!.id]: `ligne ${i} ${'x'.repeat(200)}` } });
    const count = async () => (await get(ed, id)).rows.filter((r) => typeof r.values[f] === 'string').length;
    expect(await count()).toBe(6);
    const saved = limits.formulaChars;
    limits.formulaChars = 600;
    try { expect(await count()).toBeLessThan(6); } finally { limits.formulaChars = saved; }
  });

  it('dupliquer une base copie ses formules, qui continuent de calculer', async () => {
    const { ed, id } = await priced();
    const dup = (await call(ed, 'POST', `/api/v3/pages/${id}/duplicate`)).json() as { id: string };
    const copy = await get(ed, dup.id);
    const f = copy.properties.find((p) => p.name === 'Total')!;
    expect(copy.rows[0]!.values[f.id]).toBe(12);
  });

  it('la migration v18 garde les colonnes existantes et accepte le type formule', () => {
    const file = oldDb(17, (raw) => {
      raw.prepare("INSERT INTO pages (id, space_id, title, content, text, created_at, updated_at, kind) VALUES ('b1', 's1', 'Base', '{}', '', 0, 0, 'base')").run();
      raw.prepare("INSERT INTO base_properties (id, base_id, name, type, options, position, created_at) VALUES ('c1', 'b1', 'Nom', 'text', '[]', 0, 0)").run();
    });
    const up = openDb(file);
    expect(up.prepare("SELECT name, type, formula FROM base_properties WHERE id = 'c1'").get()).toEqual({ name: 'Nom', type: 'text', formula: null });
    up.prepare("INSERT INTO base_properties (id, base_id, name, type, options, position, created_at, formula) VALUES ('c2', 'b1', 'F', 'formula', '[]', 1, 0, '1')").run();
    expect(() => up.prepare("INSERT INTO base_properties (id, base_id, name, type, options, position, created_at) VALUES ('c3', 'b1', 'F', 'formula', '[]', 2, 0)").run()).toThrow();
    expect(() => up.prepare("INSERT INTO base_properties (id, base_id, name, type, options, position, created_at, formula) VALUES ('c4', 'b1', 'T', 'text', '[]', 3, 0, '1')").run()).toThrow();
    up.prepare("DELETE FROM pages WHERE id = 'b1'").run();
    expect((up.prepare('SELECT COUNT(*) AS n FROM base_properties').get() as { n: number }).n).toBe(0);
    up.close();
  });
});

describe('Kanban et bloc intégré', () => {
  async function board() {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed, 'Tableau de bord');
    const id = b.page.id;
    const status = await addProp(ed, id, { name: 'Statut', type: 'status' });
    const multi = await addProp(ed, id, { name: 'Tags', type: 'multi_select', options: [{ name: 'a' }] });
    const txt = b.properties[0]!.id;
    return { ed, id, status, multi, txt };
  }
  const post = (ed: S, id: string, config: object) => call(ed, 'POST', `/api/v3/bases/${id}/views`, { name: 'Kanban', config });

  it('une vue Kanban se range par une colonne Sélection ou Statut, et seulement elle', async () => {
    const { ed, id, status, multi, txt } = await board();
    expect((await post(ed, id, { type: 'kanban', groupBy: status.id })).statusCode).toBe(201);
    expect((await post(ed, id, { type: 'kanban' })).statusCode).toBe(400);
    expect((await post(ed, id, { type: 'kanban', groupBy: txt })).statusCode).toBe(400);
    expect((await post(ed, id, { type: 'kanban', groupBy: multi.id })).statusCode).toBe(400);
    expect((await post(ed, id, { type: 'kanban', groupBy: 'fantome' })).statusCode).toBe(400);
    expect((await post(ed, id, { type: 'table', groupBy: status.id })).statusCode).toBe(400);
    expect((await post(ed, id, { type: 'carousel' })).statusCode).toBe(400);
    const views = (await get(ed, id)).views as { config: { type: string; groupBy?: string } }[];
    expect(views.find((v) => v.config.type === 'kanban')!.config.groupBy).toBe(status.id);
  });

  it('supprimer la colonne de rangement ramène le Kanban à un tableau ; dupliquer la base garde le Kanban avec la nouvelle colonne', async () => {
    const { ed, id, status } = await board();
    await post(ed, id, { type: 'kanban', groupBy: status.id });
    const dup = (await call(ed, 'POST', `/api/v3/pages/${id}/duplicate`)).json() as { id: string };
    const copy = await get(ed, dup.id);
    const copyStatus = copy.properties.find((p) => p.name === 'Statut')!;
    const copied = (copy.views as { config: { type: string; groupBy?: string } }[]).find((v) => v.config.type === 'kanban')!;
    expect(copied.config.groupBy).toBe(copyStatus.id);
    expect(copied.config.groupBy).not.toBe(status.id);
    expect((await call(ed, 'DELETE', `/api/v3/bases/${id}/properties/${status.id}`)).statusCode).toBe(204);
    const after = (await get(ed, id)).views as { config: { type: string; groupBy?: string } }[];
    expect(after.every((v) => v.config.type === 'table' && v.config.groupBy === undefined)).toBe(true);
  });

  it('groupes de statut : déduits à la création, conservés, ajout en dernier non « terminé »', async () => {
    const { ed, id, status, multi } = await board();
    type P = { id: string; options: { id: string; name: string; color: string; group?: string }[] };
    const opts = (status as unknown as P).options;
    expect(opts.map((o) => o.group)).toEqual(['todo', 'doing', 'done']);
    const url = `/api/v3/bases/${id}/properties/${status.id}`;
    const patched = (await call(ed, 'PATCH', url, { options: [...opts.map(({ id: oid, name, color }) => ({ id: oid, name, color })), { name: 'Annulé' }] })).json() as P;
    expect(patched.options.map((o) => o.group)).toEqual(['todo', 'doing', 'done', 'doing']);
    expect((await call(ed, 'PATCH', url, { options: [{ name: 'x', group: 'fini' }] })).statusCode).toBe(400);
    expect((await call(ed, 'PATCH', `/api/v3/bases/${id}/properties/${multi.id}`, { options: [{ name: 'a', group: 'done' }] })).statusCode).toBe(400);
  });

  it('colonnes des cartes : Kanban seulement, colonnes de la base, sans doublon ; retirées avec la colonne, remappées à la duplication', async () => {
    const { ed, id, status, multi, txt } = await board();
    expect((await post(ed, id, { type: 'table', cardFields: [txt] })).statusCode).toBe(400);
    expect((await post(ed, id, { type: 'kanban', groupBy: status.id, cardFields: ['fantome'] })).statusCode).toBe(400);
    expect((await post(ed, id, { type: 'kanban', groupBy: status.id, cardFields: [txt, txt] })).statusCode).toBe(400);
    expect((await post(ed, id, { type: 'kanban', groupBy: status.id, cardFields: Array(9).fill(txt) })).statusCode).toBe(400);
    expect((await post(ed, id, { type: 'kanban', groupBy: status.id, cardFields: [multi.id, txt] })).statusCode).toBe(201);
    type V = { config: { type: string; cardFields?: string[] } };
    const kanban = () => get(ed, id).then((b) => (b.views as V[]).find((v) => v.config.type === 'kanban')!);
    expect((await kanban()).config.cardFields).toEqual([multi.id, txt]);
    const dup = (await call(ed, 'POST', `/api/v3/pages/${id}/duplicate`)).json() as { id: string };
    const copy = await get(ed, dup.id);
    const copyMulti = copy.properties.find((p) => p.name === 'Tags')!;
    expect((copy.views as V[]).find((v) => v.config.type === 'kanban')!.config.cardFields).toEqual([copyMulti.id, copy.properties[0]!.id]);
    expect((await call(ed, 'DELETE', `/api/v3/bases/${id}/properties/${multi.id}`)).statusCode).toBe(204);
    expect((await kanban()).config.cardFields).toEqual([txt]);
  });

  it('largeurs et retour à la ligne : tableau seulement, colonnes de la base, bornes ; retirés avec la colonne, remappés à la duplication', async () => {
    const { ed, id, status, multi, txt } = await board();
    expect((await post(ed, id, { type: 'kanban', groupBy: status.id, widths: { [txt]: 200 } })).statusCode).toBe(400);
    expect((await post(ed, id, { type: 'kanban', groupBy: status.id, wrap: [txt] })).statusCode).toBe(400);
    expect((await post(ed, id, { type: 'table', widths: { fantome: 200 } })).statusCode).toBe(400);
    expect((await post(ed, id, { type: 'table', wrap: ['fantome'] })).statusCode).toBe(400);
    expect((await post(ed, id, { type: 'table', widths: { [txt]: 79 } })).statusCode).toBe(400);
    expect((await post(ed, id, { type: 'table', widths: { [txt]: 801 } })).statusCode).toBe(400);
    expect((await post(ed, id, { type: 'table', widths: { [txt]: 120.5 } })).statusCode).toBe(400);
    expect((await post(ed, id, { type: 'table', wrap: [txt, txt] })).statusCode).toBe(400);
    expect((await post(ed, id, { type: 'table', widths: { [txt]: 320, [multi.id]: 80 }, wrap: [txt, multi.id] })).statusCode).toBe(201);
    type V = { config: { type: string; widths?: Record<string, number>; wrap?: string[] } };
    const table = () => get(ed, id).then((b) => (b.views as V[]).find((v) => v.config.wrap)!);
    expect((await table()).config).toMatchObject({ widths: { [txt]: 320, [multi.id]: 80 }, wrap: [txt, multi.id] });
    const dup = (await call(ed, 'POST', `/api/v3/pages/${id}/duplicate`)).json() as { id: string };
    const copy = await get(ed, dup.id);
    const copyMulti = copy.properties.find((p) => p.name === 'Tags')!.id;
    const copyTxt = copy.properties[0]!.id;
    expect((copy.views as V[]).find((v) => v.config.wrap)!.config).toMatchObject({ widths: { [copyTxt]: 320, [copyMulti]: 80 }, wrap: [copyTxt, copyMulti] });
    expect((await call(ed, 'DELETE', `/api/v3/bases/${id}/properties/${multi.id}`)).statusCode).toBe(204);
    expect((await table()).config).toMatchObject({ widths: { [txt]: 320 }, wrap: [txt] });
    expect((await table()).config.widths).toEqual({ [txt]: 320 });
  });

  it('colonnes masquées : Kanban seulement, options de la colonne de rangement, sans doublon ; nettoyées, conservées à la duplication', async () => {
    const { ed, id, status, txt } = await board();
    type O = { id: string; name: string; color: string; group?: string };
    const opts = (status as unknown as { options: O[] }).options;
    const [a, b] = [opts[0]!.id, opts[1]!.id];
    expect((await post(ed, id, { type: 'table', hiddenGroups: [a] })).statusCode).toBe(400);
    expect((await post(ed, id, { type: 'kanban', groupBy: status.id, hiddenGroups: ['0123456789'] })).statusCode).toBe(400);
    expect((await post(ed, id, { type: 'kanban', groupBy: status.id, hiddenGroups: [txt] })).statusCode).toBe(400);
    expect((await post(ed, id, { type: 'kanban', groupBy: status.id, hiddenGroups: [a, a] })).statusCode).toBe(400);
    expect((await post(ed, id, { type: 'kanban', groupBy: status.id, hiddenGroups: Array(102).fill('') })).statusCode).toBe(400);
    expect((await post(ed, id, { type: 'kanban', groupBy: status.id, hiddenGroups: [a, b, ''] })).statusCode).toBe(201);
    type V = { config: { type: string; hiddenGroups?: string[] } };
    const kanban = () => get(ed, id).then((x) => (x.views as V[]).find((v) => v.config.type === 'kanban')!);
    expect((await kanban()).config.hiddenGroups).toEqual([a, b, '']);
    const dup = (await call(ed, 'POST', `/api/v3/pages/${id}/duplicate`)).json() as { id: string };
    const copy = await get(ed, dup.id);
    expect((copy.views as V[]).find((v) => v.config.type === 'kanban')!.config.hiddenGroups).toEqual([a, b, '']);
    // Une option retirée de la colonne ne reste pas masquée.
    const url = `/api/v3/bases/${id}/properties/${status.id}`;
    expect((await call(ed, 'PATCH', url, { options: opts.filter((o) => o.id !== a) })).statusCode).toBe(200);
    expect((await kanban()).config.hiddenGroups).toEqual([b, '']);
    // Sans sa colonne de rangement, la vue redevient un tableau et perd ses colonnes masquées.
    expect((await call(ed, 'DELETE', url)).statusCode).toBe(204);
    expect((await get(ed, id)).views.every((v: V) => v.config.hiddenGroups === undefined)).toBe(true);
  });

  it('déplacer une carte, c’est modifier la cellule de rangement ; une option inconnue est refusée', async () => {
    const { ed, id, status } = await board();
    const row = (await call(ed, 'POST', `/api/v3/bases/${id}/rows`, { values: { [status.id]: status.options[0]!.id } })).json() as { id: string };
    expect((await call(ed, 'PATCH', `/api/v3/bases/${id}/rows/${row.id}`, { values: { [status.id]: status.options[2]!.id } })).statusCode).toBe(200);
    expect((await get(ed, id)).rows[0]!.values[status.id]).toBe(status.options[2]!.id);
    expect((await call(ed, 'PATCH', `/api/v3/bases/${id}/rows/${row.id}`, { values: { [status.id]: 'ffffffffff' } })).statusCode).toBe(400);
    expect((await call(ed, 'PATCH', `/api/v3/bases/${id}/rows/${row.id}`, { values: { [status.id]: null } })).statusCode).toBe(200);
    expect((await get(ed, id)).rows[0]!.values[status.id]).toBeUndefined();
  });

  const blockDoc = (attrs: object) => ({ type: 'doc', content: [{ type: 'baseBlock', attrs }, { type: 'paragraph' }] });

  it('le bloc ne garde que l’identifiant de la base et de la vue, et disparaît sans identifiant', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed);
    insertPage('pagehote0001', teamSpace(), 'Hôte');
    const version = () => (db.prepare('SELECT version FROM pages WHERE id = ?').get('pagehote0001') as { version: number }).version;
    const put = (content: object) => app.inject({ method: 'PATCH', url: '/api/v3/pages/pagehote0001', payload: { content }, cookies: ed.cookies, headers: { ...ed.headers, 'if-match': `"${version()}"` } });
    expect((await put(blockDoc({ id: b.page.id, view: 'vue1', titre: 'secret', x: '<script>' }))).statusCode).toBe(200);
    const stored = JSON.parse((db.prepare('SELECT content FROM pages WHERE id = ?').get('pagehote0001') as { content: string }).content);
    expect(stored.content[0]).toEqual({ type: 'baseBlock', attrs: { id: b.page.id, view: 'vue1' } });
    expect((await put(blockDoc({ view: 'vue1' }))).statusCode).toBe(200);
    expect(JSON.stringify(JSON.parse((db.prepare('SELECT content FROM pages WHERE id = ?').get('pagehote0001') as { content: string }).content))).not.toContain('baseBlock');
    expect((await put(blockDoc({ id: '../../x' }))).statusCode).toBe(200);
    expect(JSON.stringify(JSON.parse((db.prepare('SELECT content FROM pages WHERE id = ?').get('pagehote0001') as { content: string }).content))).not.toContain('baseBlock');
  });


  it('au plus 20 blocs base par page', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed);
    insertPage('pageblocs0001', teamSpace(), 'Beaucoup de blocs');
    const version = (db.prepare('SELECT version FROM pages WHERE id = ?').get('pageblocs0001') as { version: number }).version;
    const content = { type: 'doc', content: [...Array.from({ length: 30 }, () => ({ type: 'baseBlock', attrs: { id: b.page.id } })), { type: 'paragraph' }] };
    expect((await app.inject({ method: 'PATCH', url: '/api/v3/pages/pageblocs0001', payload: { content }, cookies: ed.cookies, headers: { ...ed.headers, 'if-match': `"${version}"` } })).statusCode).toBe(200);
    const stored = JSON.parse((db.prepare('SELECT content FROM pages WHERE id = ?').get('pageblocs0001') as { content: string }).content);
    expect(stored.content.filter((n: { type: string }) => n.type === 'baseBlock')).toHaveLength(20);
  });

  it('supprimer une colonne ne réécrit pas les vues qui n’en dépendent pas', async () => {
    const { ed, id, status, multi } = await board();
    await post(ed, id, { type: 'kanban', groupBy: status.id, sort: [], filters: [], hidden: [] });
    const before = (db.prepare('SELECT id, config FROM base_views WHERE base_id = ? ORDER BY id').all(id) as { id: string; config: string }[]);
    const watch = db.prepare('SELECT config FROM base_views WHERE id = ?');
    // Un déclencheur compte les réécritures de vues.
    db.exec('CREATE TEMP TABLE rewrites (n INTEGER)');
    db.exec('CREATE TEMP TRIGGER count_view_rewrites AFTER UPDATE ON base_views BEGIN INSERT INTO rewrites VALUES (1); END');
    expect((await call(ed, 'DELETE', `/api/v3/bases/${id}/properties/${multi.id}`)).statusCode).toBe(204);
    expect((db.prepare('SELECT COUNT(*) AS n FROM rewrites').get() as { n: number }).n).toBe(0);
    for (const v of before) expect((watch.get(v.id) as { config: string }).config).toBe(v.config);
  });

  it('une page partagée publiquement ne montre ni le bloc ni l’identifiant de la base', async () => {
    const ed = await login('ed1@example.com');
    await call(await login('admin@example.com'), 'PUT', '/api/v3/admin/sharing', { enabled: true });
    const b = await newBase(ed);
    insertPage('pagepartage01', teamSpace(), 'Page avec base');
    const version = (db.prepare('SELECT version FROM pages WHERE id = ?').get('pagepartage01') as { version: number }).version;
    await app.inject({ method: 'PATCH', url: '/api/v3/pages/pagepartage01', payload: { content: blockDoc({ id: b.page.id }) }, cookies: ed.cookies, headers: { ...ed.headers, 'if-match': `"${version}"` } });
    const shared = await call(ed, 'PUT', '/api/v3/pages/pagepartage01/share', {});
    const token = (shared.json() as { url: string }).url.split('/share/')[1]!;
    const pub = await app.inject({ method: 'GET', url: `/api/v3/public/shares/${token}` });
    expect(pub.statusCode).toBe(200);
    expect(pub.body).not.toContain(b.page.id);
    expect(pub.body).not.toContain('baseBlock');
    expect(pub.body).toContain('base non partagée');
  });

  it('l’export Markdown nomme la base seulement à qui peut la lire', async () => {
    const ed1 = await login('ed1@example.com');
    const ed2 = await login('ed2@example.com');
    const b = await newBase(ed1, 'Budget confidentiel');
    insertPage('pageexport001', teamSpace(), 'Page export');
    const version = (db.prepare('SELECT version FROM pages WHERE id = ?').get('pageexport001') as { version: number }).version;
    await app.inject({ method: 'PATCH', url: '/api/v3/pages/pageexport001', payload: { content: blockDoc({ id: b.page.id }) }, cookies: ed1.cookies, headers: { ...ed1.headers, 'if-match': `"${version}"` } });
    await call(await login('admin@example.com'), 'PUT', `/api/v3/pages/${b.page.id}/permissions`, { entries: [{ userId: 'ed1', level: 'write' }] });
    expect((await call(ed1, 'GET', '/api/v3/pages/pageexport001/export')).body).toContain('[Budget confidentiel]');
    const other = (await call(ed2, 'GET', '/api/v3/pages/pageexport001/export')).body;
    expect(other).not.toContain('Budget confidentiel');
    expect(other).not.toContain(b.page.id);
  });
});

describe('copie, recherche, événements, migration', () => {
  it('dupliquer une base copie colonnes, lignes et vues avec de nouveaux identifiants', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed);
    const sel = await addProp(ed, b.page.id, { name: 'S', type: 'select', options: [{ name: 'A' }] });
    const nom = b.properties[0]!.id;
    await call(ed, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: { [nom]: 'ligne', [sel.id]: sel.options[0]!.id } });
    const view = (await get(ed, b.page.id)).views[0]!;
    await call(ed, 'PATCH', `/api/v3/bases/${b.page.id}/views/${view.id}`, { config: { sort: [{ propertyId: sel.id, dir: 'asc' }], filters: [], hidden: [] } });
    const dup = (await call(ed, 'POST', `/api/v3/pages/${b.page.id}/duplicate`)).json() as { id: string; kind: string };
    expect(dup.kind).toBe('base');
    const copy = await get(ed, dup.id);
    expect(copy.properties.map((p) => p.name)).toEqual(['Nom', 'S']);
    expect(copy.properties.map((p) => p.id)).not.toContain(nom);
    expect(copy.rows).toHaveLength(1);
    expect(Object.values(copy.rows[0]!.values)).toContain('ligne');
    expect((copy.views[0]!.config.sort[0] as { propertyId: string }).propertyId).toBe(copy.properties[1]!.id);
    // L'original n'a pas bougé.
    expect((await get(ed, b.page.id)).properties.map((p) => p.id)).toContain(nom);
  });

  it('copier un arbre vers un autre espace copie aussi les bases', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed);
    await call(ed, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: { [b.properties[0]!.id]: 'ligne' } });
    const res = await call(ed, 'POST', `/api/v3/pages/${b.page.id}/copy`, { spaceId: publicSpace() });
    expect(res.statusCode).toBe(201);
    const root = (res.json() as { page: { id: string; kind: string } }).page;
    expect(root.kind).toBe('base');
    expect((await get(ed, root.id)).rows).toHaveLength(1);
  });

  it('la recherche trouve une base par ses cellules et ses colonnes, et suit les modifications', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed, 'Inventaire');
    const nom = b.properties[0]!.id;
    const row = (await call(ed, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: { [nom]: 'tournevis cruciforme' } })).json() as { id: string };
    expect(JSON.stringify((await call(ed, 'GET', '/api/v3/search?q=tournevis')).json())).toContain(b.page.id);
    await call(ed, 'PATCH', `/api/v3/bases/${b.page.id}/rows/${row.id}`, { values: { [nom]: 'marteau' } });
    expect(JSON.stringify((await call(ed, 'GET', '/api/v3/search?q=tournevis')).json())).not.toContain(b.page.id);
    expect(JSON.stringify((await call(ed, 'GET', '/api/v3/search?q=marteau')).json())).toContain(b.page.id);
  });

  it('une écriture prévient les autres écrans, sans contenu de cellule', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed);
    const seen: unknown[] = [];
    const off = app.bus.subscribe((e) => { if (e.type === 'base.changed') seen.push(e); });
    await call(ed, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: { [b.properties[0]!.id]: 'secret de cellule' } });
    off();
    expect(seen).toHaveLength(1);
    expect(JSON.stringify(seen)).not.toContain('secret de cellule');
    expect((seen[0] as { pageId: string }).pageId).toBe(b.page.id);
  });

  it('supprimer la base définitivement supprime colonnes, lignes et vues', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed);
    await call(ed, 'POST', `/api/v3/bases/${b.page.id}/rows`, { values: {} });
    await call(ed, 'DELETE', `/api/v3/pages/${b.page.id}`);
    expect((await call(await login('admin@example.com'), 'DELETE', `/api/v3/pages/${b.page.id}/permanent`)).statusCode).toBe(204);
    for (const t of ['base_properties', 'base_rows', 'base_views']) expect((db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE base_id = ?`).get(b.page.id) as { n: number }).n, t).toBe(0);
  });

  it('la migration v17 laisse les pages existantes en pages ordinaires', () => {
    const file = oldDb(16);
    const up = openDb(file);
    expect(up.prepare("SELECT kind FROM pages WHERE id = 'p1'").get()).toEqual({ kind: 'doc' });
    up.close();
    const raw = new Database(file);
    expect(raw.prepare("SELECT name FROM sqlite_master WHERE name IN ('base_rows','base_properties','base_views') ORDER BY name").all()).toHaveLength(3);
    raw.close();
  });
});

describe('lecture paginée des lignes', () => {
  it('sans paramètre : toutes les lignes ; avec limit/cursor : pages cohérentes, total, formules calculées', async () => {
    const ed = await login('ed1@example.com');
    const id = (await newBase(ed)).page.id;
    const prix = (await addProp(ed, id, { name: 'Prix', type: 'number' })).id;
    const total = (await addProp(ed, id, { name: 'Double', type: 'formula', formula: 'prop("Prix") * 2' })).id;
    for (let i = 0; i < 7; i++) expect((await call(ed, 'POST', `/api/v3/bases/${id}/rows`, { values: { [prix]: i } })).statusCode).toBe(201);
    // Deux lignes à la même position : l'ordre reste stable (création puis identifiant).
    db.prepare('UPDATE base_rows SET position = 0 WHERE base_id = ?').run(id);
    const full = (await call(ed, 'GET', `/api/v3/bases/${id}/rows`)).json() as { items: { id: string; values: Record<string, unknown> }[]; total: number; nextCursor: string | null };
    expect(full).toMatchObject({ total: 7, nextCursor: null });
    expect(full.items.map((r) => r.id)).toEqual((await get(ed, id)).rows.map((r) => r.id));
    const seen: { id: string; values: Record<string, unknown> }[] = [];
    let cursor: string | null = null;
    let calls = 0;
    do {
      const res = await call(ed, 'GET', `/api/v3/bases/${id}/rows?limit=3${cursor ? `&cursor=${cursor}` : ''}`);
      expect(res.statusCode).toBe(200);
      const body = res.json() as typeof full;
      expect(body.total).toBe(7);
      expect(body.items.length).toBeLessThanOrEqual(3);
      seen.push(...body.items);
      cursor = body.nextCursor;
      calls++;
    } while (cursor);
    expect(calls).toBe(3);
    expect(seen).toEqual(full.items);
    expect(seen.every((r) => r.values[total] === (r.values[prix] as number) * 2)).toBe(true);
  });

  it('plafond de page, curseur forgé, accès en lecture exigé', async () => {
    const ed = await login('ed1@example.com');
    const id = (await newBase(ed)).page.id;
    expect((await call(ed, 'GET', `/api/v3/bases/${id}/rows?limit=501`)).statusCode).toBe(400);
    expect((await call(ed, 'GET', `/api/v3/bases/${id}/rows?cursor=forge`)).statusCode).toBe(400);
    expect((await call(null, 'GET', `/api/v3/bases/${id}/rows`)).statusCode).toBe(404);
    const admin = await login('admin@example.com');
    expect((await call(admin, 'PUT', `/api/v3/pages/${id}/permissions`, { entries: [{ userId: 'ed1', level: 'write' }] })).statusCode).toBe(200);
    expect((await call(await login('ed2@example.com'), 'GET', `/api/v3/bases/${id}/rows?limit=10`)).statusCode).toBe(404);
  });
});

describe('ordre manuel (after)', () => {
  const ordre = async (s: S, base: string) => (await get(s, base)).rows.map((r) => r.id);
  const ajout = async (s: S, base: string, a: string, nom: string) =>
    ((await call(s, 'POST', `/api/v3/bases/${base}/rows`, { values: { [a]: nom } })).json() as { id: string }).id;

  it('déplace en tête, après une ligne, en fin ; positions calculées serveur ; pagination cohérente', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed);
    const a = b.properties[0]!.id;
    const [r1, r2, r3, r4] = [await ajout(ed, b.page.id, a, '1'), await ajout(ed, b.page.id, a, '2'), await ajout(ed, b.page.id, a, '3'), await ajout(ed, b.page.id, a, '4')];
    const avant = (await get(ed, b.page.id)).rows.find((r) => r.id === r3) as unknown as { updatedAt: number };
    const res = await call(ed, 'PATCH', `/api/v3/bases/${b.page.id}/rows/${r3}`, { after: null });
    expect(res.statusCode).toBe(200);
    expect(await ordre(ed, b.page.id)).toEqual([r3, r1, r2, r4]);
    // Déplacement seul : la date de modification ne bouge pas.
    expect((res.json() as { updatedAt: number }).updatedAt).toBe(avant.updatedAt);
    await call(ed, 'PATCH', `/api/v3/bases/${b.page.id}/rows/${r3}`, { after: r4 });
    expect(await ordre(ed, b.page.id)).toEqual([r1, r2, r4, r3]);
    await call(ed, 'PATCH', `/api/v3/bases/${b.page.id}/rows/${r1}`, { after: r2 });
    expect(await ordre(ed, b.page.id)).toEqual([r2, r1, r4, r3]);
    // Un nombre fourni par le client est ignoré (champ inconnu).
    await call(ed, 'PATCH', `/api/v3/bases/${b.page.id}/rows/${r3}`, { position: -5 });
    expect(await ordre(ed, b.page.id)).toEqual([r2, r1, r4, r3]);
    const vus: string[] = [];
    let cursor: string | null = null;
    do {
      const body = (await call(ed, 'GET', `/api/v3/bases/${b.page.id}/rows?limit=1${cursor ? `&cursor=${cursor}` : ''}`)).json() as { items: { id: string }[]; nextCursor: string | null };
      vus.push(...body.items.map((r) => r.id));
      cursor = body.nextCursor;
    } while (cursor);
    expect(vus).toEqual([r2, r1, r4, r3]);
  });

  it('refuse soi-même, une ligne d’une autre base, une ligne inconnue ; lecteur refusé', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed);
    const c = await newBase(ed, 'Autre');
    const a = b.properties[0]!.id;
    const r1 = await ajout(ed, b.page.id, a, '1');
    const r2 = await ajout(ed, b.page.id, a, '2');
    const ailleurs = await ajout(ed, c.page.id, c.properties[0]!.id, 'x');
    expect((await call(ed, 'PATCH', `/api/v3/bases/${b.page.id}/rows/${r1}`, { after: r1 })).statusCode).toBe(400);
    expect((await call(ed, 'PATCH', `/api/v3/bases/${b.page.id}/rows/${r1}`, { after: ailleurs })).statusCode).toBe(400);
    expect((await call(ed, 'PATCH', `/api/v3/bases/${b.page.id}/rows/${ailleurs}`, { after: r1 })).statusCode).toBe(404);
    expect((await call(ed, 'PATCH', `/api/v3/bases/${b.page.id}/rows/${r1}`, { after: 'inconnue' })).statusCode).toBe(400);
    const rd = await login('rd@example.com');
    expect([403, 404]).toContain((await call(rd, 'PATCH', `/api/v3/bases/${b.page.id}/rows/${r2}`, { after: null })).statusCode);
    expect(await ordre(ed, b.page.id)).toEqual([r1, r2]);
  });

  it('after et values ensemble ; sous-élément : ordre entre sœurs, parent inchangé ; un refus n’écrit rien', async () => {
    const ed = await login('ed1@example.com');
    const b = await newBase(ed);
    const a = b.properties[0]!.id;
    const p = await ajout(ed, b.page.id, a, 'P');
    const e1 = await ajout(ed, b.page.id, a, 'e1');
    const e2 = await ajout(ed, b.page.id, a, 'e2');
    for (const e of [e1, e2]) await call(ed, 'PATCH', `/api/v3/bases/${b.page.id}/rows/${e}`, { parentId: p });
    const res = await call(ed, 'PATCH', `/api/v3/bases/${b.page.id}/rows/${e2}`, { after: p, values: { [a]: 'e2 bis' } });
    expect(res.statusCode).toBe(200);
    const rows = (await get(ed, b.page.id)).rows as unknown as { id: string; parentId: string | null; values: Record<string, unknown> }[];
    expect(rows.map((r) => r.id)).toEqual([p, e2, e1]);
    expect(rows.find((r) => r.id === e2)).toMatchObject({ parentId: p, values: { [a]: 'e2 bis' } });
    expect((await call(ed, 'PATCH', `/api/v3/bases/${b.page.id}/rows/${e1}`, { after: e1, values: { [a]: 'non' } })).statusCode).toBe(400);
    expect((await get(ed, b.page.id)).rows.find((r) => r.id === e1)!.values).toEqual({ [a]: 'e1' });
  });
});
