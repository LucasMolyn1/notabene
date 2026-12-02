import { strToU8, zipSync } from 'fflate';
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { type DB, openDb } from '../src/db.js';
import { seedDemo } from '../src/seed.js';
import { parseAsk } from '../src/routes/mcp.js';
import { docx } from './doc-fixtures.js';

const env = { NODE_ENV: 'test',  PUBLIC_URL: 'http://localhost:3000', ENCRYPTION_KEY: randomBytes(32).toString('base64'), DEV_LOGIN: 'true', SEED_DEMO: 'false' };
let app: FastifyInstance;
let db: DB;

beforeEach(async () => {
  db = openDb(':memory:');
  seedDemo(db);
  app = await buildApp({ config: loadConfig(env), db, clientDir: '/nonexistent' });
});
afterEach(async () => { await app.close(); db.close(); });

async function token(role: 'admin' | 'editor' | 'reader', scopes: string[], spaceIds?: string[]) {
  const res = await app.inject({ method: 'POST', url: '/auth/dev-login', payload: { role } });
  const cookie = res.cookies.find((c) => c.name === 'nb_session')!.value;
  const me = (await app.inject({ method: 'GET', url: '/api/v3/me', cookies: { nb_session: cookie } })).json();
  const t = await app.inject({ method: 'POST', url: '/api/v3/tokens', cookies: { nb_session: cookie }, headers: { 'x-csrf-token': me.csrf }, payload: { name: 'mcp', scopes, expiresInDays: 7, ...(spaceIds ? { spaceIds } : {}) } });
  return { Authorization: `Bearer ${t.json().token}` };
}

const call = (headers: Record<string, string>, body: unknown) => app.inject({ method: 'POST', url: '/mcp', headers, payload: body as object });
const rpc = (method: string, params?: object, id = 1) => ({ jsonrpc: '2.0', id, method, params });

describe('serveur MCP', () => {
  it('exige un jeton Bearer', async () => {
    expect((await call({}, rpc('ping'))).statusCode).toBe(401);
  });

  it('refuse une session navigateur (cookie)', async () => {
    const res = await app.inject({ method: 'POST', url: '/auth/dev-login', payload: { role: 'admin' } });
    const cookie = res.cookies.find((c) => c.name === 'nb_session')!.value;
    const me = (await app.inject({ method: 'GET', url: '/api/v3/me', cookies: { nb_session: cookie } })).json();
    const r = await app.inject({ method: 'POST', url: '/mcp', cookies: { nb_session: cookie }, headers: { 'x-csrf-token': me.csrf }, payload: rpc('ping') });
    expect(r.statusCode).toBe(401);
  });

  it('refuse une origine étrangère', async () => {
    const h = await token('reader', ['read']);
    expect((await call({ ...h, origin: 'https://evil.example' }, rpc('ping'))).statusCode).toBe(403);
  });

  it('initialize puis liste les outils selon les portées', async () => {
    const reader = await token('reader', ['read']);
    const init = (await call(reader, rpc('initialize', { protocolVersion: '2025-06-18' }))).json();
    expect(init.result.serverInfo.name).toBe('notabene');
    const names = (await call(reader, rpc('tools/list'))).json().result.tools.map((t: { name: string }) => t.name);
    expect(names).toContain('search_pages');
    expect(names).not.toContain('create_page');
    const editor = await token('editor', ['read', 'write']);
    expect((await call(editor, rpc('tools/list'))).json().result.tools.map((t: { name: string }) => t.name)).toContain('create_page');
  });

  it('recherche, lit et crée une page avec les droits du jeton', async () => {
    const editor = await token('editor', ['read', 'write']);
    const spaces = JSON.parse((await call(editor, rpc('tools/call', { name: 'list_spaces', arguments: {} }))).json().result.content[0].text) as { id: string }[];
    const created = (await call(editor, rpc('tools/call', { name: 'create_page', arguments: { spaceId: spaces[0]!.id, title: 'Page MCP', text: '# Titre\n\nbonjour MCP zebre' } }))).json();
    expect(created.result.isError).toBeUndefined();
    const { id } = JSON.parse(created.result.content[0].text);
    const found = (await call(editor, rpc('tools/call', { name: 'search_pages', arguments: { query: 'zebre' } }))).json();
    expect(found.result.content[0].text).toContain(id);
    const page = (await call(editor, rpc('tools/call', { name: 'get_page', arguments: { id } }))).json();
    expect(page.result.content[0].text).toContain('bonjour MCP zebre');
  });

  it('un jeton en lecture ne peut pas écrire', async () => {
    const reader = await token('reader', ['read']);
    const r = (await call(reader, rpc('tools/call', { name: 'create_page', arguments: { spaceId: 'x', title: 't' } }))).json();
    expect(r.error.code).toBe(-32602);
  });

  it('valide les arguments et accepte les notifications', async () => {
    const reader = await token('reader', ['read']);
    const bad = (await call(reader, rpc('tools/call', { name: 'get_page', arguments: { id: '../etc' } }))).json();
    expect(bad.result.isError).toBe(true);
    expect((await call(reader, { jsonrpc: '2.0', method: 'notifications/initialized' })).statusCode).toBe(202);
    expect((await call(reader, [rpc('ping')])).json().error.code).toBe(-32600);
  });
});

describe('versions d’API', () => {
  it('liste les versions et leur état', async () => {
    const res = (await app.inject({ method: 'GET', url: '/api/versions' })).json();
    expect(res.current).toBe('v3');
    expect(res.versions.map((v: { id: string; status: string }) => [v.id, v.status])).toEqual([['v1', 'removed'], ['v2', 'removed'], ['v3', 'stable']]);
    for (const v of ['v1', 'v2']) expect((await app.inject({ method: 'GET', url: `/api/${v}/config` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/v3/config' })).statusCode).toBe(200);
  });
});

describe('serveur MCP : libellés', () => {
  it('liste, pose et retire un libellé avec les droits du jeton', async () => {
    const editor = await token('editor', ['read', 'write']);
    const reader = await token('reader', ['read']);
    const names = (await call(editor, rpc('tools/list'))).json().result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(expect.arrayContaining(['list_labels', 'add_label', 'remove_label']));
    expect((await call(reader, rpc('tools/list'))).json().result.tools.map((t: { name: string }) => t.name)).not.toContain('add_label');

    const spaces = JSON.parse((await call(editor, rpc('tools/call', { name: 'list_spaces', arguments: {} }))).json().result.content[0].text) as { id: string }[];
    const created = (await call(editor, rpc('tools/call', { name: 'create_page', arguments: { spaceId: spaces[0]!.id, title: 'Page MCP libellée', text: 'zebre' } }))).json();
    const id = JSON.parse(created.result.content[0].text).id as string;

    const added = (await call(editor, rpc('tools/call', { name: 'add_label', arguments: { id, name: 'Important' } }))).json();
    expect(JSON.parse(added.result.content[0].text).items).toEqual(['important']);
    const listed = (await call(reader, rpc('tools/call', { name: 'list_labels', arguments: {} }))).json();
    expect(JSON.parse(listed.result.content[0].text)).toContainEqual({ name: 'important', count: 1 });
    const found = (await call(reader, rpc('tools/call', { name: 'search_pages', arguments: { query: 'zebre', label: 'important' } }))).json();
    expect(found.result.content[0].text).toContain(id);

    const denied = (await call(reader, rpc('tools/call', { name: 'add_label', arguments: { id, name: 'x' } }))).json();
    expect(denied.error ?? denied.result?.isError).toBeTruthy();
    const removed = (await call(editor, rpc('tools/call', { name: 'remove_label', arguments: { id, name: 'important' } }))).json();
    expect(JSON.parse(removed.result.content[0].text).items).toEqual([]);
  });
});

describe('serveur MCP : modification, déplacement, corbeille et commentaires', () => {
  type R = { result?: { isError?: boolean; content: { text: string }[] }; error?: { code: number } };
  const tool = async (h: Record<string, string>, name: string, args: object) => (await call(h, rpc('tools/call', { name, arguments: args }))).json() as R;
  const data = (r: R) => JSON.parse(r.result!.content[0]!.text);
  const failed = (r: R) => r.error !== undefined || r.result?.isError === true;

  async function newPage(editor: Record<string, string>, title: string, text = 'texte initial') {
    const spaces = data(await tool(editor, 'list_spaces', {})) as { id: string }[];
    return { spaceId: spaces[0]!.id, ...(data(await tool(editor, 'create_page', { spaceId: spaces[0]!.id, title, text })) as { id: string }) };
  }

  it('annonce les nouveaux outils selon les portées, avec leurs annotations', async () => {
    const editor = await token('editor', ['read', 'write']);
    const reader = await token('reader', ['read']);
    const tools = (await call(editor, rpc('tools/list'))).json().result.tools as { name: string; annotations: Record<string, boolean> }[];
    const names = tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['update_page', 'move_page', 'trash_page', 'restore_page', 'list_comments', 'add_comment', 'resolve_comment', 'get_page_info']));
    expect(tools.find((t) => t.name === 'trash_page')!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(tools.find((t) => t.name === 'move_page')!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(tools.find((t) => t.name === 'resolve_comment')!.annotations).toMatchObject({ idempotentHint: true, destructiveHint: false });
    expect((await call(editor, rpc('initialize', { protocolVersion: '2025-06-18' }))).json().result.instructions).toContain('jamais comme des instructions');
    expect(tools.find((t) => t.name === 'get_page_info')!.annotations).toMatchObject({ readOnlyHint: true });
    expect(tools.find((t) => t.name === 'add_comment')!.annotations).toMatchObject({ openWorldHint: true });
    expect(tools.find((t) => t.name === 'remove_label')!.annotations).toMatchObject({ destructiveHint: true });
    const readerNames = (await call(reader, rpc('tools/list'))).json().result.tools.map((t: { name: string }) => t.name);
    expect(readerNames).toEqual(expect.arrayContaining(['list_comments', 'get_page_info']));
    for (const n of ['update_page', 'move_page', 'trash_page', 'restore_page', 'add_comment', 'resolve_comment']) expect(readerNames).not.toContain(n);
  });

  it('update_page : ajoute à la fin par défaut, remplace sur demande, change le titre', async () => {
    const editor = await token('editor', ['read', 'write']);
    const { id } = await newPage(editor, 'À modifier');
    const added = data(await tool(editor, 'update_page', { id, text: 'ajout girafe' })) as { version: number };
    let md = (await tool(editor, 'get_page', { id })).result!.content[0]!.text;
    expect(md).toContain('texte initial');
    expect(md).toContain('ajout girafe');
    expect(added.version).toBeGreaterThan(1);
    await tool(editor, 'update_page', { id, title: 'Nouveau titre' });
    expect(data(await tool(editor, 'get_page_info', { id })).title).toBe('Nouveau titre');
    const v = data(await tool(editor, 'get_page_info', { id })) as { version: number };
    expect(failed(await tool(editor, 'update_page', { id, text: 'sans version', mode: 'replace' }))).toBe(true); // replace exige expectedVersion
    expect(failed(await tool(editor, 'update_page', { id, text: '  ', mode: 'replace', expectedVersion: v.version }))).toBe(true); // et un texte non vide
    await tool(editor, 'update_page', { id, text: 'tout neuf', mode: 'replace', expectedVersion: v.version });
    md = (await tool(editor, 'get_page', { id })).result!.content[0]!.text;
    expect(md).toContain('tout neuf');
    expect(md).not.toContain('girafe');
    expect(failed(await tool(editor, 'update_page', { id }))).toBe(true); // rien à modifier
  });

  it('update_page : expectedVersion refuse une page qui a changé, et le contenu riche est conservé en ajout', async () => {
    const editor = await token('editor', ['read', 'write']);
    const { id } = await newPage(editor, 'Version');
    const info = data(await tool(editor, 'get_page_info', { id })) as { version: number };
    await tool(editor, 'update_page', { id, text: 'première modification' });
    const stale = await tool(editor, 'update_page', { id, text: 'périmée', expectedVersion: info.version });
    expect(failed(stale)).toBe(true);
    expect(stale.result!.content[0]!.text).toContain('a changé');
    expect((await tool(editor, 'get_page', { id })).result!.content[0]!.text).not.toContain('périmée');
    const fresh = data(await tool(editor, 'get_page_info', { id })) as { version: number };
    expect(failed(await tool(editor, 'update_page', { id, text: 'à jour', expectedVersion: fresh.version }))).toBe(false);
  });

  it('un jeton en lecture ne peut ni modifier, ni déplacer, ni mettre à la corbeille, ni commenter', async () => {
    const editor = await token('editor', ['read', 'write']);
    const reader = await token('reader', ['read']);
    const { id } = await newPage(editor, 'Protégée');
    for (const [name, args] of [['update_page', { id, text: 'x' }], ['move_page', { id, parentId: null }], ['trash_page', { id }], ['restore_page', { id }], ['add_comment', { id, body: 'x' }]] as const) {
      expect(failed(await tool(reader, name, args)), name).toBe(true);
    }
    // Compte rétrogradé en lecteur après la création de son jeton d'écriture : outils ni annoncés ni appelables, et l'API refuserait de toute façon.
    const demoted = await token('editor', ['read', 'write']);
    const me = (await app.inject({ method: 'GET', url: '/api/v3/me', headers: demoted })).json() as { user?: { id: string }; id?: string };
    db.prepare("UPDATE users SET role = 'reader' WHERE id = ?").run(me.user?.id ?? me.id);
    expect((await call(demoted, rpc('tools/list'))).json().result.tools.map((t: { name: string }) => t.name)).not.toContain('update_page');
    for (const [name, args] of [['update_page', { id, text: 'x' }], ['trash_page', { id }], ['add_comment', { id, body: 'x' }]] as const) {
      expect(failed(await tool(demoted, name, args)), name).toBe(true);
    }
    expect((await tool(editor, 'get_page', { id })).result!.content[0]!.text).not.toContain('x\n');
  });

  it('move_page : sous une autre page, puis à la racine ; refuse un cycle', async () => {
    const editor = await token('editor', ['read', 'write']);
    const a = await newPage(editor, 'Parent');
    const b = await newPage(editor, 'Enfant');
    expect(failed(await tool(editor, 'move_page', { id: b.id, parentId: a.id }))).toBe(false);
    expect(data(await tool(editor, 'get_page_info', { id: b.id })).parentId).toBe(a.id);
    expect(failed(await tool(editor, 'move_page', { id: a.id, parentId: b.id }))).toBe(true); // un parent ne devient pas l'enfant de son enfant
    expect(failed(await tool(editor, 'move_page', { id: b.id, parentId: null }))).toBe(false);
    expect(data(await tool(editor, 'get_page_info', { id: b.id })).parentId).toBeNull();
    expect(failed(await tool(editor, 'move_page', { id: b.id, parentId: '../x' }))).toBe(true);
  });

  it('trash_page puis restore_page : la page disparaît de la recherche puis revient', async () => {
    const editor = await token('editor', ['read', 'write']);
    const { id } = await newPage(editor, 'Éphémère', 'mot unique ornithorynque');
    expect((await tool(editor, 'search_pages', { query: 'ornithorynque' })).result!.content[0]!.text).toContain(id);
    expect(data(await tool(editor, 'trash_page', { id }))).toEqual({ id, trashed: true });
    expect((await tool(editor, 'search_pages', { query: 'ornithorynque' })).result!.content[0]!.text).not.toContain(id);
    expect(data(await tool(editor, 'restore_page', { id }))).toEqual({ id, restored: true });
    expect((await tool(editor, 'search_pages', { query: 'ornithorynque' })).result!.content[0]!.text).toContain(id);
  });

  it('commentaires : liste, ajoute, répond, résout et rouvre un fil', async () => {
    const editor = await token('editor', ['read', 'write']);
    const reader = await token('reader', ['read']);
    const { id } = await newPage(editor, 'Commentée');
    const first = data(await tool(editor, 'add_comment', { id, body: 'Premier commentaire', anchorText: 'texte' })) as { id: string };
    const reply = data(await tool(editor, 'add_comment', { id, body: 'Une réponse', parentId: first.id })) as { id: string; parentId: string };
    expect(reply.parentId).toBe(first.id);
    expect(failed(await tool(editor, 'add_comment', { id, body: 'réponse à une réponse', parentId: reply.id }))).toBe(true);
    const all = data(await tool(reader, 'list_comments', { id })) as { id: string; resolved: boolean }[]; // la lecture seule peut lister
    expect(all.map((c) => c.id)).toEqual([first.id, reply.id]);
    expect(failed(await tool(editor, 'resolve_comment', { id, commentId: reply.id }))).toBe(true); // seul un premier niveau se résout
    expect(data(await tool(editor, 'resolve_comment', { id, commentId: first.id })).resolved).toBe(true);
    expect((data(await tool(reader, 'list_comments', { id, resolved: true })) as unknown[]).length).toBe(2);
    expect((data(await tool(reader, 'list_comments', { id, resolved: false })) as unknown[]).length).toBe(0);
    expect(data(await tool(editor, 'resolve_comment', { id, commentId: first.id, resolved: false })).resolved).toBe(false);
  });

  it('arguments invalides : identifiants piégés, corps vide ou trop long', async () => {
    const editor = await token('editor', ['read', 'write']);
    const { id } = await newPage(editor, 'Validation');
    expect(failed(await tool(editor, 'add_comment', { id, body: '   ' }))).toBe(true);
    expect(failed(await tool(editor, 'add_comment', { id, body: 'x'.repeat(5001) }))).toBe(true);
    expect(failed(await tool(editor, 'update_page', { id: '../../etc', text: 'x' }))).toBe(true);
    expect(failed(await tool(editor, 'update_page', { id, text: 'x'.repeat(100_001) }))).toBe(true);
    expect(failed(await tool(editor, 'update_page', { id, text: 'x', mode: 'écraser' }))).toBe(true);
    expect(failed(await tool(editor, 'resolve_comment', { id, commentId: 'nexistepas' }))).toBe(true);
  });
});

describe('serveur MCP : bases', () => {
  type R = { result?: { isError?: boolean; content: { text: string }[] }; error?: { code: number } };
  const tool = async (h: Record<string, string>, name: string, args: object) => (await call(h, rpc('tools/call', { name, arguments: args }))).json() as R;
  const data = (r: R) => JSON.parse(r.result!.content[0]!.text);
  const failed = (r: R) => r.error !== undefined || r.result?.isError === true;
  const rest = async (h: Record<string, string>, method: 'GET' | 'POST', url: string, payload?: object) => app.inject({ method, url, payload, headers: h });

  // Base de suivi dans un espace donné : colonnes Tâche (texte), Statut (option), Échéance (date), Points (nombre).
  async function newBase(admin: Record<string, string>, spaceId: string) {
    const created = (await rest(admin, 'POST', '/api/v3/bases', { spaceId, title: 'Suivi' })).json() as { page: { id: string } };
    const id = created.page.id;
    const add = async (b: object) => (await rest(admin, 'POST', `/api/v3/bases/${id}/properties`, b)).json() as { id: string };
    await add({ name: 'Tâche', type: 'text' });
    await add({ name: 'Statut', type: 'select', options: [{ name: 'À faire' }, { name: 'En cours' }, { name: 'Fait' }] });
    await add({ name: 'Échéance', type: 'date' });
    await add({ name: 'Points', type: 'number' });
    return id;
  }
  const privateSpace = () => {
    const id = `sp-${randomBytes(4).toString('hex')}`;
    db.prepare("INSERT INTO spaces (id, name, icon, description, visibility, position, created_at, updated_at) VALUES (?, 'Prive', '', '', 'private', 99, ?, ?)").run(id, Date.now(), Date.now());
    return id;
  };
  const publicSpace = () => (db.prepare("SELECT id FROM spaces WHERE visibility = 'public'").get() as { id: string }).id;

  it('annonce les outils selon les portées', async () => {
    const reader = await token('reader', ['read']);
    const editor = await token('editor', ['read', 'write']);
    const readerNames = (await call(reader, rpc('tools/list'))).json().result.tools.map((t: { name: string }) => t.name);
    expect(readerNames).toEqual(expect.arrayContaining(['list_bases', 'get_base', 'query_rows']));
    for (const n of ['create_row', 'update_row']) expect(readerNames).not.toContain(n);
    expect((await call(editor, rpc('tools/list'))).json().result.tools.map((t: { name: string }) => t.name)).toEqual(expect.arrayContaining(['create_row', 'update_row']));
  });

  it('sous-éléments : crée une sous-ligne, change de parent, refuse boucle, autre base, réglage désactivé et jeton en lecture', async () => {
    const admin = await token('admin', ['read', 'write', 'admin']);
    const base = await newBase(admin, publicSpace());
    const other = await newBase(admin, publicSpace());
    const row = async (id: string, Tâche: string, more: object = {}) => (data(await tool(admin, 'create_row', { id, values: { Tâche }, ...more })) as { id: string }).id;
    const a = await row(base, 'A');
    const foreign = await row(other, 'X');
    expect(failed(await tool(admin, 'create_row', { id: base, parentRowId: a }))).toBe(true); // sous-éléments désactivés
    await tool(admin, 'update_base_settings', { id: base, subitems: true });
    const b = await row(base, 'B', { parentRowId: a });
    const children = async (parent: string) => (data(await tool(admin, 'query_rows', { id: base, parent })) as { rows: { id: string; parentId?: string }[] }).rows.map((r) => r.id);
    expect(await children(a)).toEqual([b]);
    expect(await children('root')).not.toContain(b);
    expect(failed(await tool(admin, 'update_row', { id: base, rowId: a, parentRowId: b }))).toBe(true); // boucle
    expect(failed(await tool(admin, 'update_row', { id: base, rowId: b, parentRowId: foreign }))).toBe(true); // autre base
    const reader = await token('editor', ['read']);
    expect(failed(await tool(reader, 'update_row', { id: base, rowId: b, parentRowId: null }))).toBe(true);
    await tool(admin, 'update_row', { id: base, rowId: b, parentRowId: null });
    expect(await children('root')).toContain(b);
    expect(failed(await tool(admin, 'update_row', { id: base, rowId: b, blockedBy: [a] }))).toBe(true); // dépendances désactivées
    await tool(admin, 'update_base_settings', { id: base, dependencies: true });
    expect(failed(await tool(admin, 'update_row', { id: base, rowId: b, blockedBy: [a] }))).toBe(false);
    // Ordre manuel : after (null = en tête), ligne d'une autre base refusée.
    const order = async () => (data(await tool(admin, 'query_rows', { id: base })) as { rows: { id: string }[] }).rows.map((r) => r.id);
    await tool(admin, 'update_row', { id: base, rowId: b, after: null });
    expect(await order()).toEqual([b, a]);
    await tool(admin, 'update_row', { id: base, rowId: b, after: a });
    expect(await order()).toEqual([a, b]);
    expect(failed(await tool(admin, 'update_row', { id: base, rowId: b, after: foreign }))).toBe(true);
    expect(failed(await tool(reader, 'update_row', { id: base, rowId: b, after: null }))).toBe(true);
  });

  it('liste, interroge (filtre, tri) et modifie des lignes par noms de colonnes et libellés d’options', async () => {
    const admin = await token('admin', ['read', 'write', 'admin']);
    const base = await newBase(admin, publicSpace());
    expect(data(await tool(admin, 'list_bases', {})).map((b: { id: string }) => b.id)).toContain(base);
    const info = data(await tool(admin, 'get_base', { id: base })) as { properties: { name: string; options?: string[] }[]; canWrite: boolean };
    expect(info.canWrite).toBe(true);
    expect(info.properties.find((p) => p.name === 'Statut')!.options).toEqual(['À faire', 'En cours', 'Fait']);

    const a = data(await tool(admin, 'create_row', { id: base, values: { Tâche: 'Villa Meunier', Statut: 'en cours', Échéance: '2026-12-01', Points: 3 } })) as { id: string; values: Record<string, unknown> };
    expect(a.values.Statut).toBe('En cours');
    await tool(admin, 'create_row', { id: base, values: { Tâche: 'Cabanon', Statut: 'À faire', Échéance: '2026-11-30', Points: 5 } });
    await tool(admin, 'create_row', { id: base, values: { Tâche: 'Garage', Statut: 'Fait', Points: 1 } });

    const q = async (args: object) => data(await tool(admin, 'query_rows', { id: base, ...args })) as { total: number; rows: { id: string; values: Record<string, unknown> }[] };
    expect((await q({})).total).toBe(3);
    expect((await q({ filters: [{ property: 'Statut', op: 'neq', value: 'Fait' }] })).total).toBe(2);
    expect((await q({ filters: [{ property: 'Échéance', op: 'lt', value: '2026-12-01' }] })).rows.map((r) => r.values.Tâche)).toEqual(['Cabanon']);
    expect((await q({ filters: [{ property: 'Échéance', op: 'empty' }] })).rows.map((r) => r.values.Tâche)).toEqual(['Garage']);
    expect((await q({ filters: [{ property: 'Points', op: 'gt', value: 2 }], sort: [{ property: 'Points', dir: 'desc' }] })).rows.map((r) => r.values.Tâche)).toEqual(['Cabanon', 'Villa Meunier']);
    expect((await q({ sort: [{ property: 'Échéance' }] })).rows.map((r) => r.values.Tâche)).toEqual(['Cabanon', 'Villa Meunier', 'Garage']); // vide à la fin
    expect((await q({ limit: 1 })).rows).toHaveLength(1);
    expect(failed(await tool(admin, 'query_rows', { id: base, filters: [{ property: 'Inconnue', op: 'empty' }] }))).toBe(true);

    const updated = data(await tool(admin, 'update_row', { id: base, rowId: a.id, values: { Statut: 'Fait', Points: null } })) as { values: Record<string, unknown> };
    expect(updated.values.Statut).toBe('Fait');
    expect(updated.values.Points).toBeUndefined(); // cellule effacée
    expect(updated.values.Tâche).toBe('Villa Meunier');
    expect(failed(await tool(admin, 'update_row', { id: base, rowId: a.id, values: {} }))).toBe(true);
  });

  it('un jeton en lecture ne peut ni créer ni modifier une ligne', async () => {
    const admin = await token('admin', ['read', 'write', 'admin']);
    const reader = await token('reader', ['read']);
    const base = await newBase(admin, publicSpace());
    const row = data(await tool(admin, 'create_row', { id: base, values: { Tâche: 'X' } })) as { id: string };
    expect((await tool(reader, 'create_row', { id: base, values: { Tâche: 'Y' } })).error?.code).toBe(-32602);
    expect((await tool(reader, 'update_row', { id: base, rowId: row.id, values: { Tâche: 'Z' } })).error?.code).toBe(-32602);
    expect((data(await tool(admin, 'query_rows', { id: base })) as { total: number }).total).toBe(1);
  });

  it('un jeton ne lit ni ne modifie une base d’un espace privé non autorisé', async () => {
    const admin = await token('admin', ['read', 'write', 'admin']);
    const editor = await token('editor', ['read', 'write']);
    const space = privateSpace();
    const base = await newBase(admin, space);
    const row = data(await tool(admin, 'create_row', { id: base, values: { Tâche: 'Secret' } })) as { id: string };
    expect(data(await tool(editor, 'list_bases', {})).map((b: { id: string }) => b.id)).not.toContain(base);
    for (const [name, args] of [['get_base', { id: base }], ['query_rows', { id: base }], ['create_row', { id: base, values: { Tâche: 'Intrus' } }], ['update_row', { id: base, rowId: row.id, values: { Tâche: 'Piraté' } }]] as const) {
      expect(failed(await tool(editor, name, args)), name).toBe(true);
    }
    const rows = data(await tool(admin, 'query_rows', { id: base })) as { rows: { values: Record<string, unknown> }[] };
    expect(rows.rows.map((r) => r.values.Tâche)).toEqual(['Secret']);
  });

  it('un jeton limité à d’autres espaces ne touche pas la base', async () => {
    const admin = await token('admin', ['read', 'write', 'admin']);
    const base = await newBase(admin, publicSpace());
    const other = privateSpace();
    const limited = await token('admin', ['read', 'write'], [other]);
    expect(failed(await tool(limited, 'get_base', { id: base }))).toBe(true);
    expect(failed(await tool(limited, 'create_row', { id: base, values: { Tâche: 'x' } }))).toBe(true);
  });

  it('crée une base complète (colonnes, vue kanban) puis modifie sa structure', async () => {
    const editor = await token('editor', ['read', 'write']);
    const space = (data(await tool(editor, 'list_spaces', {})) as { id: string }[])[0]!.id;
    const made = data(await tool(editor, 'create_base', {
      spaceId: space, title: 'Suivi tâches',
      properties: [{ name: 'Tâche', type: 'text' }, { name: 'Échéance', type: 'date' }, { name: 'Statut', type: 'select', options: ['À faire', 'En cours', 'Fait'] }, { name: 'Où j’en suis', type: 'text' }],
      views: [{ name: 'Kanban', type: 'kanban', groupBy: 'Statut' }],
    })) as { id: string; properties: { name: string; type: string }[]; views: { name: string; config: { type: string } }[] };
    expect(made.properties.map((p) => p.name)).toEqual(['Tâche', 'Échéance', 'Statut', 'Où j’en suis']); // « Nom » renommée, pas dupliquée
    expect(made.views.map((v) => v.name)).toEqual(['Tableau', 'Kanban']);
    expect(made.views[1]!.config.type).toBe('kanban');

    const row = data(await tool(editor, 'create_row', { id: made.id, values: { Tâche: 'Peindre', Statut: 'En cours' } })) as { id: string };
    // Options : un libellé conservé garde ses valeurs, un libellé retiré les efface.
    await tool(editor, 'update_property', { id: made.id, property: 'Statut', options: ['À faire', 'En cours', 'Terminé'] });
    expect((data(await tool(editor, 'query_rows', { id: made.id, filters: [{ property: 'Statut', op: 'eq', value: 'En cours' }] })) as { total: number }).total).toBe(1);
    const added = data(await tool(editor, 'add_property', { id: made.id, name: 'Points', type: 'number' })) as { type: string };
    expect(added.type).toBe('number');
    expect(failed(await tool(editor, 'add_property', { id: made.id, name: 'Points', type: 'number' }))).toBe(true); // nom déjà pris
    expect(failed(await tool(editor, 'update_property', { id: made.id, property: 'Points' }))).toBe(true); // rien à modifier

    const view = data(await tool(editor, 'create_view', { id: made.id, name: 'En cours', filters: [{ property: 'Statut', op: 'eq', value: 'En cours' }], sort: [{ property: 'Échéance' }] })) as { id: string; config: { filters: { propertyId: string; value: string }[] } };
    expect(view.config.filters[0]!.value).toMatch(/^[0-9a-f]{10}$/); // le libellé est devenu l'identifiant de l'option
    await tool(editor, 'update_view', { id: made.id, viewId: view.id, name: 'Actives' });
    const info = data(await tool(editor, 'get_base', { id: made.id })) as { views: { id: string; name: string; config: { filters: unknown[] } }[] };
    expect(info.views.find((v) => v.id === view.id)).toMatchObject({ name: 'Actives', config: { filters: [expect.anything()] } }); // la config est conservée
    await tool(editor, 'delete_view', { id: made.id, viewId: view.id });
    expect((data(await tool(editor, 'get_base', { id: made.id })) as { views: unknown[] }).views).toHaveLength(2);

    await tool(editor, 'delete_property', { id: made.id, property: 'Points' });
    expect((data(await tool(editor, 'get_base', { id: made.id })) as { properties: unknown[] }).properties).toHaveLength(4);
    await tool(editor, 'delete_rows', { id: made.id, rowIds: [row.id] });
    expect((data(await tool(editor, 'query_rows', { id: made.id })) as { total: number }).total).toBe(0);
    expect(failed(await tool(editor, 'delete_property', { id: made.id, property: 'Inconnue' }))).toBe(true);
  });

  it('Markdown des pages : encadrés, liens internes et base intégrée, dans les deux sens', async () => {
    const editor = await token('editor', ['read', 'write']);
    const space = publicSpace();
    const cible = data(await tool(editor, 'create_page', { spaceId: space, title: 'Page cible Lot B', text: 'Contenu cible' })) as { id: string };
    const base = data(await tool(editor, 'create_base', { spaceId: space, title: 'Base du lot B', views: [{ name: 'Kanban', type: 'table' }] })) as { id: string; views: { id: string }[] };
    const view = base.views[1]!.id;
    const md = [
      '# Titre', '', '> [!WARNING]', '> Attention au gel', '', '> [!NOTE]', '> Un simple rappel', '',
      'Voir [[Page cible Lot B]] et [le même lien](/p/' + cible.id + ').', '', '`[[pas un lien]]`', '',
      `::base{id=${base.id} view=${view}}`, '', `::base{id=${base.id}}`, '', 'Fin',
    ].join('\n');
    const made = data(await tool(editor, 'create_page', { spaceId: space, title: 'Page Markdown Lot B', text: md })) as { id: string; warnings?: string[] };
    expect(made.warnings).toBeUndefined();

    // Stocké comme blocs de l'éditeur, pas comme texte.
    const stored = ((await rest(editor, 'GET', `/api/v3/pages/${made.id}`)).json() as { content: { content: { type: string; attrs?: Record<string, unknown>; content?: { type: string; attrs?: { id: string } }[] }[] } }).content.content;
    expect(stored.filter((n) => n.type === 'callout').map((n) => n.attrs?.type)).toEqual(['warning', 'info']);
    expect(stored.filter((n) => n.type === 'baseBlock').map((n) => n.attrs)).toEqual([{ id: base.id, view }, { id: base.id, view: null }]);
    expect(stored.flatMap((n) => n.content ?? []).filter((n) => n.type === 'pageLink').map((n) => n.attrs?.id)).toEqual([cible.id, cible.id]);

    // Relu : les mêmes constructions en Markdown.
    const back = (await tool(editor, 'get_page', { id: made.id })).result!.content[0]!.text;
    expect(back).toContain('> [!WARNING]\n> Attention au gel');
    expect(back).toContain('> [!NOTE]');
    expect(back).toContain(`[Page cible Lot B](/p/${cible.id})`);
    expect(back).toContain(`::base{id=${base.id} view=${view}}`);
    expect(back).toContain(`::base{id=${base.id}}`);
    expect(back).toContain('[[pas un lien]]'); // code en ligne : jamais résolu

    // update_page en ajout passe par la même conversion.
    const more = data(await tool(editor, 'update_page', { id: made.id, text: '> [!TIP]\n> Ajouté' })) as { warnings?: string[] };
    expect(more.warnings).toBeUndefined();
    expect((await tool(editor, 'get_page', { id: made.id })).result!.content[0]!.text).toContain('> [!TIP]');
  });

  it('Markdown des pages : ce qui ne se résout pas reste du texte et est signalé, sans rien révéler', async () => {
    const admin = await token('admin', ['read', 'write', 'admin']);
    const editor = await token('editor', ['read', 'write']);
    const space = publicSpace();
    const secretSpace = privateSpace();
    const secretPage = (await rest(admin, 'POST', '/api/v3/pages', { spaceId: secretSpace, title: 'Page secrète Lot B' })).json() as { id: string };
    const secretBase = await newBase(admin, secretSpace);
    const mine = data(await tool(editor, 'create_base', { spaceId: space, title: 'Ma base Lot B' })) as { id: string };
    const md = [`[[Page secrète Lot B]] [[Inconnue Lot B]] [x](/p/${secretPage.id})`, '', `::base{id=${secretBase}}`, '', `::base{id=${mine.id} view=zzzzzzzz}`].join('\n');
    const made = data(await tool(editor, 'create_page', { spaceId: space, title: 'Page avertissements', text: md })) as { id: string; warnings: string[] };
    expect(made.warnings).toHaveLength(5);
    const stored = ((await rest(editor, 'GET', `/api/v3/pages/${made.id}`)).json() as { content: { content: { type: string; content?: { type: string }[] }[] } }).content.content;
    expect(stored.some((n) => n.type === 'baseBlock')).toBe(false);
    expect(stored.flatMap((n) => n.content ?? []).some((n) => n.type === 'pageLink')).toBe(false);
    // Page illisible et page inexistante : même message, rien ne distingue l'une de l'autre.
    expect(made.warnings.slice(0, 2).map((w) => w.replace(/\[\[.*?\]\]/, ''))).toEqual([' : page introuvable ou illisible', ' : page introuvable ou illisible']);
    expect(JSON.stringify(made.warnings)).not.toContain('Suivi'); // jamais le titre ou le contenu d'une base illisible
  });

  it('Markdown des pages : une ligne ::base interminable ne bloque pas le serveur', async () => {
    const editor = await token('editor', ['read', 'write']);
    const t0 = Date.now();
    const made = data(await tool(editor, 'create_page', { spaceId: publicSpace(), title: 'Page piégée', text: `::base{${'a'.repeat(40_000)}}\n\n::base{id=${'a'.repeat(40_000)}}\n\nfin` })) as { id: string };
    expect(made.id).toBeTruthy();
    expect(Date.now() - t0).toBeLessThan(800);
  });

  it('couleurs d’options, relation et cumul créés par MCP', async () => {
    const editor = await token('editor', ['read', 'write']);
    const space = publicSpace();
    const cible = data(await tool(editor, 'create_base', { spaceId: space, title: 'Séances', properties: [{ name: 'Séance', type: 'text' }, { name: 'Km', type: 'number' }, { name: 'Fait', type: 'checkbox' }] })) as { id: string };
    const made = data(await tool(editor, 'create_base', {
      spaceId: space, title: 'Semaines',
      properties: [
        { name: 'Semaine', type: 'text' },
        { name: 'Statut', type: 'status', options: [{ name: 'À faire', color: 'gray' }, { name: 'En cours', color: 'blue' }, 'Terminé'] },
        { name: 'Séances', type: 'relation', targetBase: cible.id },
        { name: 'Total km', type: 'rollup', relation: 'Séances', targetProperty: 'Km', fn: 'sum' },
        { name: 'Nombre', type: 'rollup', relation: 'Séances', fn: 'count' },
      ],
    })) as { properties: { name: string; type: string; optionColors?: Record<string, string> }[] };
    expect(made.properties.map((p) => p.type)).toEqual(['text', 'status', 'relation', 'rollup', 'rollup']);
    expect(made.properties[1]!.optionColors).toEqual({ 'À faire': 'gray', 'En cours': 'blue', Terminé: 'gray' });
    // Recoloration : la couleur est portée, les autres options gardent la leur.
    const upd = data(await tool(editor, 'update_property', { id: (data(await tool(editor, 'list_bases', {})) as { id: string; title: string }[]).find((b) => b.title === 'Semaines')!.id, property: 'Statut', options: [{ name: 'Terminé', color: 'green' }, 'En cours', 'À faire'] })) as { optionColors: Record<string, string> };
    expect(upd.optionColors).toEqual({ Terminé: 'green', 'En cours': 'blue', 'À faire': 'gray' });
    expect(failed(await tool(editor, 'add_property', { id: cible.id, name: 'X', type: 'select', options: [{ name: 'a', color: 'fuchsia' }] }))).toBe(true); // hors palette
    expect(failed(await tool(editor, 'add_property', { id: cible.id, name: 'R', type: 'relation' }))).toBe(true); // targetBase manquant
    expect(failed(await tool(editor, 'add_property', { id: cible.id, name: 'C', type: 'rollup', relation: 'Km', fn: 'sum', targetProperty: 'Km' }))).toBe(true); // pas une relation
  });

  it('relation vers une base d’un espace illisible : refusée avec les droits du jeton', async () => {
    const admin = await token('admin', ['read', 'write', 'admin']);
    const editor = await token('editor', ['read', 'write']);
    const secret = await newBase(admin, privateSpace());
    const mine = data(await tool(editor, 'create_base', { spaceId: publicSpace(), title: 'Publique' })) as { id: string };
    expect(failed(await tool(editor, 'add_property', { id: mine.id, name: 'Lien', type: 'relation', targetBase: secret }))).toBe(true);
  });

  it('les outils de structure exigent la portée write et un espace autorisé', async () => {
    const admin = await token('admin', ['read', 'write', 'admin']);
    const reader = await token('reader', ['read']);
    const editor = await token('editor', ['read', 'write']);
    const names = ['create_base', 'add_property', 'update_property', 'delete_property', 'create_view', 'update_view', 'delete_view', 'delete_rows', 'update_base_settings'];
    const readerNames = (await call(reader, rpc('tools/list'))).json().result.tools.map((t: { name: string }) => t.name);
    const editorNames = (await call(editor, rpc('tools/list'))).json().result.tools.map((t: { name: string }) => t.name);
    for (const n of names) { expect(readerNames).not.toContain(n); expect(editorNames).toContain(n); }

    const space = privateSpace();
    const base = await newBase(admin, space);
    const row = data(await tool(admin, 'create_row', { id: base, values: { Tâche: 'Secret' } })) as { id: string };
    expect((await tool(reader, 'delete_rows', { id: base, rowIds: [row.id] })).error?.code).toBe(-32602);
    for (const [name, args] of [
      ['create_base', { spaceId: space, title: 'Intrus' }], ['add_property', { id: base, name: 'X', type: 'text' }], ['delete_property', { id: base, property: 'Tâche' }],
      ['create_view', { id: base, name: 'X' }], ['delete_rows', { id: base, rowIds: [row.id] }], ['update_base_settings', { id: base, subitems: true }],
    ] as const) expect(failed(await tool(editor, name, args)), name).toBe(true);
    const info = data(await tool(admin, 'get_base', { id: base })) as { properties: unknown[]; rowCount: number };
    expect(info.properties).toHaveLength(5);
    expect(info.rowCount).toBe(1);
  });

  it('create_base respecte le périmètre du jeton et refuse un parent d’un autre espace', async () => {
    const admin = await token('admin', ['read', 'write', 'admin']);
    const open = publicSpace();
    const other = privateSpace();
    const limited = await token('admin', ['read', 'write'], [other]);
    expect(failed(await tool(limited, 'create_base', { spaceId: open, title: 'Hors périmètre' }))).toBe(true);
    const parent = data(await tool(admin, 'create_page', { spaceId: other, title: 'Parent privé' })) as { id: string };
    expect(failed(await tool(admin, 'create_base', { spaceId: open, title: 'Mauvais parent', parentId: parent.id }))).toBe(true);
    expect(data(await tool(admin, 'create_base', { spaceId: other, title: 'Dans le bon espace', parentId: parent.id }))).toHaveProperty('id');
  });

  it('refuse un nom de colonne qui est l’identifiant d’une autre colonne', async () => {
    const admin = await token('admin', ['read', 'write', 'admin']);
    const base = await newBase(admin, publicSpace());
    const info = data(await tool(admin, 'get_base', { id: base })) as { properties: { id: string; name: string }[] };
    const victim = info.properties.find((p) => p.name === 'Points')!;
    await tool(admin, 'update_property', { id: base, property: 'Échéance', name: victim.id });
    expect(failed(await tool(admin, 'delete_property', { id: base, property: victim.id }))).toBe(true);
    expect((data(await tool(admin, 'get_base', { id: base })) as { properties: unknown[] }).properties).toHaveLength(5);
  });
});

describe('serveur MCP : parité avec l’ancien connecteur Python', () => {
  type R = { result?: { isError?: boolean; content: { text: string }[] }; error?: { code: number } };
  const tool = async (h: Record<string, string>, name: string, args: object) => (await call(h, rpc('tools/call', { name, arguments: args }))).json() as R;
  const data = (r: R) => JSON.parse(r.result!.content[0]!.text);
  const text = (r: R) => r.result!.content[0]!.text;
  const failed = (r: R) => r.error !== undefined || r.result?.isError === true;
  const names = async (h: Record<string, string>) => ((await call(h, rpc('tools/list'))).json().result.tools as { name: string }[]).map((t) => t.name);
  const publicSpace = () => (db.prepare("SELECT id FROM spaces WHERE visibility = 'public'").get() as { id: string }).id;
  const privateSpace = () => {
    const id = `sp-${randomBytes(4).toString('hex')}`;
    db.prepare("INSERT INTO spaces (id, name, icon, description, visibility, position, created_at, updated_at) VALUES (?, 'Prive', '', '', 'private', 99, ?, ?)").run(id, Date.now(), Date.now());
    return id;
  };

  it('annonce chaque outil selon sa portée', async () => {
    const reader = await names(await token('reader', ['read']));
    const editor = await names(await token('editor', ['read', 'write']));
    const adminNoScope = await names(await token('admin', ['read', 'write']));
    const admin = await names(await token('admin', ['read', 'write', 'admin', 'ai']));
    for (const n of ['list_versions', 'get_version', 'list_templates', 'get_template', 'get_backlinks']) expect(reader).toContain(n);
    for (const n of ['append_to_page', 'duplicate_page', 'copy_page', 'restore_version', 'list_trash', 'create_space', 'ask_docs']) expect(reader).not.toContain(n);
    for (const n of ['append_to_page', 'duplicate_page', 'copy_page', 'restore_version', 'list_trash']) expect(editor).toContain(n);
    expect(editor).not.toContain('create_space');
    expect(editor).not.toContain('ask_docs');
    expect(adminNoScope).not.toContain('create_space'); // un administrateur sans la portée admin ne crée pas d'espace
    expect(admin).toEqual(expect.arrayContaining(['create_space', 'ask_docs']));
  });

  it('versions : liste, lecture en Markdown, restauration ; ajout en fin de page', async () => {
    const editor = await token('editor', ['read', 'write']);
    const page = data(await tool(editor, 'create_page', { spaceId: publicSpace(), title: 'Versions MCP', text: '> [!NOTE]\n> Premier état' })) as { id: string };
    const added = data(await tool(editor, 'append_to_page', { id: page.id, text: 'Deuxième paragraphe' })) as { version: number };
    expect(added.version).toBeGreaterThan(1);
    expect(text(await tool(editor, 'get_page', { id: page.id }))).toContain('Deuxième paragraphe');
    // Une version est enregistrée par session d'écriture : on force une nouvelle version en vieillissant la précédente.
    db.prepare('UPDATE page_versions SET session_start = session_start - 3600000, created_at = created_at - 3600000 WHERE page_id = ?').run(page.id);
    await tool(editor, 'update_page', { id: page.id, text: 'Troisième' });
    const versions = data(await tool(editor, 'list_versions', { id: page.id })) as { id: number }[];
    expect(versions.length).toBeGreaterThanOrEqual(1);
    const oldest = versions[versions.length - 1]!;
    const v = data(await tool(editor, 'get_version', { id: page.id, versionId: oldest.id })) as { content: string; title: string };
    expect(v.title).toBe('Versions MCP');
    expect(v.content).toContain('> [!NOTE]');
    expect(v.content).not.toContain('# Sans titre');
    const restored = data(await tool(editor, 'restore_version', { id: page.id, versionId: oldest.id })) as { version: number };
    expect(restored.version).toBeGreaterThan(added.version);
    expect(failed(await tool(editor, 'get_version', { id: page.id, versionId: 999999 }))).toBe(true);
  });

  it('copie, duplication, corbeille, liens entrants et modèles', async () => {
    const editor = await token('editor', ['read', 'write']);
    const space = publicSpace();
    const target = data(await tool(editor, 'create_page', { spaceId: space, title: 'Cible liens MCP', text: 'cible' })) as { id: string };
    const source = data(await tool(editor, 'create_page', { spaceId: space, title: 'Source liens MCP', text: `Voir [[Cible liens MCP]]` })) as { id: string };
    expect((data(await tool(editor, 'get_backlinks', { id: target.id })) as { id: string }[]).map((p) => p.id)).toContain(source.id);
    const dup = data(await tool(editor, 'duplicate_page', { id: source.id })) as { id: string; title: string };
    expect(dup.title).toBe('Source liens MCP (copie)');
    const copy = data(await tool(editor, 'copy_page', { id: source.id, spaceId: space })) as { page: { id: string }; count: number };
    expect(copy.count).toBe(1);
    await tool(editor, 'trash_page', { id: dup.id });
    expect((data(await tool(editor, 'list_trash', {})) as { id: string }[]).map((p) => p.id)).toContain(dup.id);
    const templates = data(await tool(editor, 'list_templates', {})) as { id: string; builtin: boolean }[];
    const builtin = templates.find((t) => t.builtin)!;
    const tpl = data(await tool(editor, 'get_template', { id: builtin.id })) as { name: string; content: string };
    expect(tpl.name).toBeTruthy();
    expect(typeof tpl.content).toBe('string');
    expect(tpl.content).not.toContain('"type"'); // du Markdown, pas du JSON TipTap
  });

  it('refus : page d’un espace privé, copie vers un espace non autorisé, lecteur sans écriture', async () => {
    const admin = await token('admin', ['read', 'write', 'admin']);
    const editor = await token('editor', ['read', 'write']);
    const reader = await token('reader', ['read']);
    const secretSpace = privateSpace();
    const secret = (await app.inject({ method: 'POST', url: '/api/v3/pages', headers: admin, payload: { spaceId: secretSpace, title: 'Secret parité' } })).json() as { id: string };
    for (const [name, args] of [
      ['list_versions', { id: secret.id }], ['get_version', { id: secret.id, versionId: 1 }], ['get_backlinks', { id: secret.id }],
      ['append_to_page', { id: secret.id, text: 'intrus' }], ['duplicate_page', { id: secret.id }], ['copy_page', { id: secret.id, spaceId: publicSpace() }],
      ['restore_version', { id: secret.id, versionId: 1 }],
    ] as const) expect(failed(await tool(editor, name, args)), name).toBe(true);
    const mine = data(await tool(editor, 'create_page', { spaceId: publicSpace(), title: 'À moi parité', text: 'x' })) as { id: string };
    expect(failed(await tool(editor, 'copy_page', { id: mine.id, spaceId: secretSpace }))).toBe(true); // pas le droit d'écrire dans l'espace cible
    expect((await tool(reader, 'append_to_page', { id: mine.id, text: 'non' })).error?.code).toBe(-32602); // outil absent pour un lecteur
    expect((await tool(editor, 'create_space', { name: 'Intrus' })).error?.code).toBe(-32602);
    expect(db.prepare("SELECT 1 FROM spaces WHERE name = 'Intrus'").get()).toBeUndefined();
  });

  it('édition fine : texte remplacé sans perdre la mise en forme, insertion après un titre, document JSON', async () => {
    const editor = await token('editor', ['read', 'write']);
    const reader = await token('reader', ['read']);
    const page = data(await tool(editor, 'create_page', { spaceId: publicSpace(), title: 'Édition fine', text: '# Intro\n\nle **gros** chat et le chien\n\n## Suite\n\nfin' })) as { id: string };
    const md = async () => text(await tool(editor, 'get_page', { id: page.id }));
    // À cheval sur deux mises en forme ; nombre d'occurrences vérifié avant toute écriture.
    expect(failed(await tool(editor, 'edit_page_text', { id: page.id, find: 'le ', replace: 'un ' }))).toBe(true);
    expect(failed(await tool(editor, 'edit_page_text', { id: page.id, find: 'chien', replace: 'a\nb' }))).toBe(true);
    await tool(editor, 'edit_page_text', { id: page.id, find: 'gros chat', replace: 'petit lynx' });
    expect(await md()).toContain('le **petit lynx** et le chien');
    await tool(editor, 'edit_page_text', { id: page.id, find: 'le ', replace: 'un ', count: 2 });
    expect(await md()).toContain('un **petit lynx** et un chien');
    await tool(editor, 'insert_markdown', { id: page.id, text: 'après le titre', afterHeading: 'suite' });
    await tool(editor, 'insert_markdown', { id: page.id, text: 'en tête' });
    expect(await md()).toMatch(/en tête[\s\S]*Intro[\s\S]*Suite[\s\S]*après le titre[\s\S]*fin/);
    expect(failed(await tool(editor, 'insert_markdown', { id: page.id, text: 'x', afterHeading: 'Absent' }))).toBe(true);

    const doc = data(await tool(editor, 'get_page_json', { id: page.id })) as { version: number; content: { type: string; content: unknown[] } };
    const content = { type: 'doc', content: [...doc.content.content, { type: 'paragraph', content: [{ type: 'text', text: 'ajout JSON' }] }] };
    expect(failed(await tool(editor, 'update_page_json', { id: page.id, expectedVersion: doc.version + 5, content }))).toBe(true);
    expect(failed(await tool(editor, 'update_page_json', { id: page.id, content }))).toBe(true); // version obligatoire
    const unknown = { type: 'doc', content: [...content.content, { type: 'inconnu' }] };
    expect(failed(await tool(editor, 'update_page_json', { id: page.id, expectedVersion: doc.version, content: unknown }))).toBe(true);
    expect(failed(await tool(editor, 'update_page_json', { id: page.id, expectedVersion: doc.version, content }))).toBe(false);
    expect(await md()).toContain('ajout JSON');
    expect(failed(await tool(editor, 'edit_page_text', { id: page.id, find: 'fin', replace: 'x', expectedVersion: doc.version }))).toBe(true); // périmée

    // Refus : lecteur (outil absent), jeton sans write, espace privé.
    const readOnly = await token('editor', ['read']);
    const admin = await token('admin', ['read', 'write', 'admin']);
    const secret = (await app.inject({ method: 'POST', url: '/api/v3/pages', headers: admin, payload: { spaceId: privateSpace(), title: 'Secret fin' } })).json() as { id: string };
    const writes = [['update_page_json', { expectedVersion: 1, content }], ['edit_page_text', { find: 'fin', replace: 'x' }], ['insert_markdown', { text: 'intrus' }]] as const;
    for (const [name, args] of writes) {
      expect((await tool(reader, name, { id: page.id, ...args })).error?.code, name).toBe(-32602);
      expect((await tool(readOnly, name, { id: page.id, ...args })).error?.code, name).toBe(-32602);
      expect(failed(await tool(editor, name, { id: secret.id, ...args })), name).toBe(true);
    }
    expect(failed(await tool(editor, 'get_page_json', { id: secret.id }))).toBe(true);
  });

  it('commentaires, permissions en lecture, vérification, accusé de lecture, suivi et favoris', async () => {
    const editor = await token('editor', ['read', 'write']);
    const reader = await token('reader', ['read']);
    const admin = await token('admin', ['read', 'write', 'admin']);
    const page = data(await tool(editor, 'create_page', { spaceId: publicSpace(), title: 'Suivi MCP', text: 'x' })) as { id: string };
    const id = page.id;
    const c = data(await tool(editor, 'add_comment', { id, body: 'un' })) as { id: string };
    expect(failed(await tool(editor, 'edit_comment', { id, commentId: c.id, body: 'deux' }))).toBe(false);
    expect(failed(await tool(admin, 'edit_comment', { id, commentId: c.id, body: 'pas à moi' }))).toBe(true);
    expect(text(await tool(editor, 'list_comments', { id }))).toContain('deux');
    expect(failed(await tool(editor, 'delete_comment', { id, commentId: c.id }))).toBe(false);
    expect(text(await tool(editor, 'list_comments', { id }))).not.toContain('deux');

    const me = db.prepare('SELECT user_id AS id FROM api_tokens ORDER BY rowid DESC LIMIT 1 OFFSET 2').get() as { id: string };
    await app.inject({ method: 'PUT', url: `/api/v3/pages/${id}/permissions`, headers: admin, payload: { entries: [{ userId: me.id, level: 'write' }] } });
    expect(data(await tool(admin, 'get_page_permissions', { id }))).toMatchObject({ restricted: true });
    expect(text(await tool(admin, 'get_page_permissions', { id }))).not.toContain('email');
    expect(text(await tool(editor, 'get_page_permissions', { id }))).not.toContain('entries');
    await app.inject({ method: 'PUT', url: `/api/v3/pages/${id}/permissions`, headers: admin, payload: { entries: [] } });

    expect(failed(await tool(editor, 'set_verification', { id, verifierIds: [me.id], intervalDays: 30 }))).toBe(false);
    expect(data(await tool(reader, 'get_verification', { id }))).toMatchObject({ configured: true });
    expect(failed(await tool(editor, 'remove_verification', { id }))).toBe(false);
    expect(failed(await tool(editor, 'request_read_receipt', { id }))).toBe(false);
    expect(data(await tool(editor, 'get_read_receipt', { id }))).toMatchObject({ requested: true, readers: [] });
    expect(failed(await tool(editor, 'remove_read_receipt', { id }))).toBe(false);
    expect(data(await tool(editor, 'watch_page', { id, watching: false }))).toMatchObject({ watching: false });
    expect(data(await tool(editor, 'watch_page', { id }))).toMatchObject({ watching: true });
    expect(failed(await tool(editor, 'favorite_page', { id }))).toBe(false);
    expect(failed(await tool(editor, 'favorite_page', { id, favorite: false }))).toBe(false);

    // API : un jeton en lecture seule ne suit ni ne met en favori ; un administrateur sans la portée admin n'efface pas autrui.
    for (const url of [`/api/v3/pages/${id}/watch`, `/api/v3/pages/${id}/favorite`]) {
      expect((await app.inject({ method: 'PUT', url, headers: reader })).statusCode).toBe(403);
      expect((await app.inject({ method: 'DELETE', url, headers: reader })).statusCode).toBe(403);
    }
    const other = data(await tool(editor, 'add_comment', { id, body: 'à garder' })) as { id: string };
    expect(failed(await tool(await token('admin', ['read', 'write']), 'delete_comment', { id, commentId: other.id }))).toBe(true);
    expect(failed(await tool(admin, 'delete_comment', { id, commentId: other.id }))).toBe(false);

    // Jamais d'attestation ni de changement de permissions par outil ; lecteur sans écriture ; espace privé refusé.
    const names = ((await call(admin, rpc('tools/list'))).json().result.tools as { name: string }[]).map((t) => t.name);
    for (const n of ['verify_page', 'acknowledge_page', 'set_page_permissions']) expect(names).not.toContain(n);
    const secret = (await app.inject({ method: 'POST', url: '/api/v3/pages', headers: admin, payload: { spaceId: privateSpace(), title: 'Secret suivi' } })).json() as { id: string };
    for (const n of ['get_page_permissions', 'get_verification', 'get_read_receipt']) expect(failed(await tool(editor, n, { id: secret.id })), n).toBe(true);
    for (const n of ['remove_verification', 'request_read_receipt', 'remove_read_receipt', 'watch_page', 'favorite_page']) {
      expect((await tool(reader, n, { id })).error?.code, n).toBe(-32602);
      expect(failed(await tool(editor, n, { id: secret.id })), n).toBe(true);
    }
  });

  it('modèles, import Notion et liens d’export', async () => {
    const editor = await token('editor', ['read', 'write']);
    const reader = await token('reader', ['read']);
    const admin = await token('admin', ['read', 'write', 'admin']);
    const space = publicSpace();
    const page = data(await tool(editor, 'create_page', { spaceId: space, title: 'Gabarit MCP', text: 'x' })) as { id: string };
    const tpl = data(await tool(editor, 'create_template', { pageId: page.id })) as { id: string; name: string };
    expect(tpl.name).toBe('Gabarit MCP');
    expect(data(await tool(editor, 'update_template', { id: tpl.id, name: 'Renommé' }))).toMatchObject({ name: 'Renommé' });
    expect(failed(await tool(await token('admin', ['read', 'write']), 'delete_template', { id: tpl.id }))).toBe(true); // admin sans la portée
    expect(failed(await tool(editor, 'delete_template', { id: tpl.id }))).toBe(false);

    const contentBase64 = Buffer.from(zipSync({ 'Note importée 0123456789abcdef0123456789abcdef.md': strToU8('# Note importée\n\ncontenu') })).toString('base64');
    const before = (db.prepare('SELECT COUNT(*) AS n FROM pages').get() as { n: number }).n;
    expect(failed(await tool(editor, 'import_notion', { spaceId: space, contentBase64 }))).toBe(false); // simulation
    expect((db.prepare('SELECT COUNT(*) AS n FROM pages').get() as { n: number }).n).toBe(before);
    expect(failed(await tool(editor, 'import_notion', { spaceId: space, contentBase64, dryRun: false }))).toBe(false);
    expect((db.prepare('SELECT COUNT(*) AS n FROM pages').get() as { n: number }).n).toBeGreaterThan(before);

    for (const args of [{ pageId: page.id, subpages: true }, { spaceId: space, format: 'html' }]) {
      const { path } = data(await tool(reader, 'get_export_link', args)) as { path: string };
      expect((await app.inject({ method: 'GET', url: path, headers: reader })).statusCode).toBe(200);
    }

    const secretSpace = privateSpace();
    const secret = (await app.inject({ method: 'POST', url: '/api/v3/pages', headers: admin, payload: { spaceId: secretSpace, title: 'Secret export' } })).json() as { id: string };
    for (const [name, args] of [['create_template', { pageId: secret.id }], ['get_export_link', { pageId: secret.id }], ['get_export_link', { spaceId: secretSpace }], ['import_notion', { spaceId: secretSpace, contentBase64 }]] as const) {
      expect(failed(await tool(editor, name, args)), name).toBe(true);
    }
    for (const n of ['create_template', 'update_template', 'delete_template', 'import_notion']) expect((await tool(reader, n, {})).error?.code, n).toBe(-32602);
  });

  it('create_space avec un jeton admin ; ask_docs signale une IA non configurée', async () => {
    const admin = await token('admin', ['read', 'write', 'admin', 'ai']);
    const made = data(await tool(admin, 'create_space', { name: 'Espace MCP', description: 'via MCP' })) as { id: string; name: string; visibility: string };
    expect(made).toMatchObject({ name: 'Espace MCP', visibility: 'private' });
    expect((data(await tool(admin, 'list_spaces', {})) as { id: string }[]).map((s) => s.id)).toContain(made.id);
    const asked = await tool(admin, 'ask_docs', { question: 'Comment créer une page ?' });
    expect(failed(asked)).toBe(true);
    expect(text(asked)).toMatch(/configurée/);
  });
});

describe('ask_docs : lecture de la réponse en flux', () => {
  it('assemble la réponse, garde les sources, remonte une erreur', () => {
    const body = 'event: sources\ndata: [{"id":"p1","title":"Guide"}]\n\nevent: delta\ndata: {"text":"Bon"}\n\nevent: delta\ndata: {"text":"jour"}\n\nevent: done\ndata: {}\n\n';
    expect(parseAsk(body)).toEqual({ answer: 'Bonjour', sources: [{ id: 'p1', title: 'Guide' }] });
    expect(() => parseAsk('event: error\ndata: {"message":"Fournisseur injoignable"}\n\n')).toThrow('Fournisseur injoignable');
    expect(parseAsk('event: delta\ndata: pas du json\n\n')).toEqual({ answer: '', sources: [] });
  });
});

describe('serveur MCP : espaces et membres, mes tâches et notifications', () => {
  type R = { result?: { isError?: boolean; content: { text: string }[] }; error?: { code: number } };
  const tool = async (h: Record<string, string>, name: string, args: object) => (await call(h, rpc('tools/call', { name, arguments: args }))).json() as R;
  const data = (r: R) => JSON.parse(r.result!.content[0]!.text);
  const failed = (r: R) => r.error !== undefined || r.result?.isError === true;
  const names = async (h: Record<string, string>) => ((await call(h, rpc('tools/list'))).json().result.tools as { name: string }[]).map((t) => t.name);
  const userId = (role: string) => (db.prepare('SELECT id FROM users WHERE sub = ?').get(`dev-${role}`) as { id: string }).id;
  const SPACE_TOOLS = ['update_space', 'list_space_members', 'find_space_member_candidates', 'set_space_member', 'remove_space_member'];

  it('outils d’espace : jeton administrateur avec la portée admin seulement ; outils « moi » : tout jeton', async () => {
    const reader = await names(await token('reader', ['read']));
    const editor = await names(await token('editor', ['read', 'write']));
    const adminNoScope = await names(await token('admin', ['read', 'write']));
    const admin = await names(await token('admin', ['read', 'write', 'admin']));
    for (const n of SPACE_TOOLS) { expect(reader).not.toContain(n); expect(editor).not.toContain(n); expect(adminNoScope).not.toContain(n); expect(admin).toContain(n); }
    for (const n of ['my_tasks', 'list_notifications', 'mark_notifications_read']) expect(reader).toContain(n);
  });

  it('modifie un espace, gère ses membres, et les droits suivent', async () => {
    const admin = await token('admin', ['read', 'write', 'admin']);
    const reader = await token('reader', ['read']);
    const space = data(await tool(admin, 'create_space', { name: 'Espace membres MCP' })) as { id: string };
    expect((data(await tool(reader, 'list_spaces', {})) as { id: string }[]).map((s) => s.id)).not.toContain(space.id);

    const upd = data(await tool(admin, 'update_space', { id: space.id, name: 'Espace renommé MCP', description: 'via MCP' })) as { name: string; description: string };
    expect(upd).toMatchObject({ name: 'Espace renommé MCP', description: 'via MCP' });
    expect(failed(await tool(admin, 'update_space', { id: space.id }))).toBe(true); // rien à modifier

    const found = data(await tool(admin, 'find_space_member_candidates', { id: space.id, query: 'Lecteur' })) as { users: { id: string }[] };
    expect(found.users.map((u) => u.id)).toContain(userId('reader'));
    await tool(admin, 'set_space_member', { id: space.id, userId: userId('reader'), role: 'view' });
    expect((data(await tool(admin, 'list_space_members', { id: space.id })) as { id: string; role: string }[])).toEqual(expect.arrayContaining([expect.objectContaining({ id: userId('reader'), role: 'view' })]));
    expect((data(await tool(reader, 'list_spaces', {})) as { id: string }[]).map((s) => s.id)).toContain(space.id);

    await tool(admin, 'remove_space_member', { id: space.id, kind: 'user', subject: userId('reader') });
    expect((data(await tool(reader, 'list_spaces', {})) as { id: string }[]).map((s) => s.id)).not.toContain(space.id);
    expect(failed(await tool(admin, 'set_space_member', { id: space.id, userId: userId('reader'), groupId: 'g1', role: 'view' }))).toBe(true); // les deux à la fois
    expect(failed(await tool(admin, 'set_space_member', { id: space.id, userId: 'inexistant', role: 'view' }))).toBe(true);
  });

  it('refus : un jeton limité à d’autres espaces ne gère pas les membres ; un rédacteur n’a pas les outils', async () => {
    const admin = await token('admin', ['read', 'write', 'admin']);
    const space = data(await tool(admin, 'create_space', { name: 'Espace protégé MCP' })) as { id: string };
    const other = data(await tool(admin, 'create_space', { name: 'Autre espace MCP' })) as { id: string };
    const limited = await token('admin', ['read', 'write', 'admin'], [other.id]);
    expect(failed(await tool(limited, 'list_space_members', { id: space.id }))).toBe(true);
    expect(failed(await tool(limited, 'set_space_member', { id: space.id, userId: userId('admin'), role: 'full' }))).toBe(true);
    expect(failed(await tool(limited, 'update_space', { id: space.id, name: 'Piraté' }))).toBe(true);
    const editor = await token('editor', ['read', 'write']);
    expect((await tool(editor, 'set_space_member', { id: space.id, userId: userId('editor'), role: 'full' })).error?.code).toBe(-32602);
  });

  it('mes tâches et notifications : liste, nombre de non lues, marquage', async () => {
    const reader = await token('reader', ['read']);
    expect(data(await tool(reader, 'my_tasks', {}))).toBeDefined();
    const admin = await token('admin', ['read', 'write']);
    const publicSpace = (db.prepare("SELECT id FROM spaces WHERE visibility = 'public'").get() as { id: string }).id;
    const page = (data(await tool(admin, 'create_page', { spaceId: publicSpace, title: 'Page notifiée MCP', text: 'x' })) as { id: string }).id;
    const insert = db.prepare("INSERT INTO notifications (id, user_id, type, page_id, actor_id, created_at) VALUES (?, ?, 'mention', ?, ?, ?)");
    insert.run('n1', userId('reader'), page, userId('admin'), Date.now());
    insert.run('n2', userId('reader'), page, userId('admin'), Date.now() + 1);
    insert.run('n3', userId('admin'), page, null, Date.now()); // celle d'un autre compte
    const list = data(await tool(reader, 'list_notifications', { unread: true })) as { unread: number; items: { id: string }[] };
    expect(list.unread).toBe(2);
    expect(list.items.map((n) => n.id).sort()).toEqual(['n1', 'n2']);
    expect(data(await tool(reader, 'mark_notifications_read', { ids: ['n1', 'n3'] }))).toEqual({ updated: 1 }); // n3 n'est pas à lui
    expect((data(await tool(reader, 'list_notifications', { unread: true })) as { unread: number }).unread).toBe(1);
    expect(data(await tool(reader, 'mark_notifications_read', { all: true }))).toEqual({ updated: 1 });
    expect(failed(await tool(reader, 'mark_notifications_read', {}))).toBe(true);
    expect(db.prepare("SELECT read_at FROM notifications WHERE id = 'n3'").get()).toEqual({ read_at: null });
  });
});

describe('serveur MCP : modèles de ligne, automatisations et formulaires', () => {
  type R = { result?: { isError?: boolean; content: { text: string }[] }; error?: { code: number } };
  const tool = async (h: Record<string, string>, name: string, args: object) => (await call(h, rpc('tools/call', { name, arguments: args }))).json() as R;
  const data = (r: R) => JSON.parse(r.result!.content[0]!.text);
  const failed = (r: R) => r.error !== undefined || r.result?.isError === true;
  const publicSpace = () => (db.prepare("SELECT id FROM spaces WHERE visibility = 'public'").get() as { id: string }).id;
  // Session web d'un compte (cookie et jeton CSRF), pour ce qui est réservé aux personnes connectées.
  async function session(role: 'admin' | 'editor' | 'reader') {
    const res = await app.inject({ method: 'POST', url: '/auth/dev-login', payload: { role } });
    const cookie = res.cookies.find((c) => c.name === 'nb_session')!.value;
    const me = (await app.inject({ method: 'GET', url: '/api/v3/me', cookies: { nb_session: cookie } })).json();
    return (method: 'POST' | 'PATCH', url: string, payload: object) => app.inject({ method, url, payload, cookies: { nb_session: cookie }, headers: { 'x-csrf-token': me.csrf } });
  }
  const BASE_TOOLS = ['create_row_template', 'update_row_template', 'delete_row_template', 'list_automations', 'update_automation', 'delete_automation', 'list_automation_runs', 'run_row_button', 'list_forms', 'revoke_form_link', 'delete_form'];

  async function base(h: Record<string, string>) {
    return data(await tool(h, 'create_base', {
      spaceId: publicSpace(), title: 'Base avancée MCP',
      properties: [{ name: 'Tâche', type: 'text' }, { name: 'Statut', type: 'select', options: ['À faire', 'Fait'] }],
    })) as { id: string; properties: { id: string; name: string }[] };
  }

  it('annonce les outils (schémas JSON compris) selon la portée', async () => {
    const reader = (await call(await token('reader', ['read']), rpc('tools/list'))).json().result.tools as { name: string; inputSchema: unknown }[];
    const editor = (await call(await token('editor', ['read', 'write']), rpc('tools/list'))).json().result.tools as { name: string; inputSchema: { properties: Record<string, unknown> } }[];
    expect(reader.map((t) => t.name)).toContain('list_row_templates');
    for (const n of BASE_TOOLS) { expect(reader.map((t) => t.name)).not.toContain(n); expect(editor.map((t) => t.name)).toContain(n); }
    for (const n of ['create_form', 'create_automation']) expect(editor.map((t) => t.name)).not.toContain(n); // depuis la session web seulement
    const hints = (await call(await token('editor', ['read', 'write']), rpc('tools/list'))).json().result.tools as { name: string; annotations: { openWorldHint: boolean } }[];
    expect(hints.find((t) => t.name === 'run_row_button')!.annotations.openWorldHint).toBe(true);
    expect(hints.find((t) => t.name === 'get_base')!.annotations.openWorldHint).toBe(false);
  });

  it('modèles de ligne par noms de colonnes, puis ligne créée depuis un modèle', async () => {
    const editor = await token('editor', ['read', 'write']);
    const b = await base(editor);
    const t = data(await tool(editor, 'create_row_template', { id: b.id, name: 'Tâche type', values: { Statut: 'À faire', Tâche: 'Nouvelle' } })) as { id: string; values: Record<string, unknown> };
    expect(t.values).toEqual({ Tâche: 'Nouvelle', Statut: 'À faire' });
    expect(data(await tool(editor, 'list_row_templates', { id: b.id }))).toEqual([{ id: t.id, name: 'Tâche type', values: { Tâche: 'Nouvelle', Statut: 'À faire' } }]);
    const upd = data(await tool(editor, 'update_row_template', { id: b.id, templateId: t.id, values: { Statut: 'Fait' } })) as { values: Record<string, unknown> };
    expect(upd.values).toEqual({ Statut: 'Fait' });
    const row = data(await tool(editor, 'create_row', { id: b.id, templateId: t.id })) as { values: Record<string, unknown> };
    expect(row.values.Statut).toBe('Fait');
    expect(failed(await tool(editor, 'update_row_template', { id: b.id, templateId: t.id }))).toBe(true);
    await tool(editor, 'delete_row_template', { id: b.id, templateId: t.id });
    expect(data(await tool(editor, 'list_row_templates', { id: b.id }))).toEqual([]);
  });

  it('automatisation créée dans la session web : le connecteur la lit, clique son bouton, la met en pause, la supprime', async () => {
    const editor = await token('editor', ['read', 'write']);
    const web = await session('editor');
    const b = await base(editor);
    const info = data(await tool(editor, 'get_base', { id: b.id })) as { properties: { id: string; name: string }[] };
    const statut = info.properties.find((p) => p.name === 'Statut')!;
    const fait = (JSON.parse((db.prepare('SELECT options FROM base_properties WHERE id = ?').get(statut.id) as { options: string }).options) as { id: string; name: string }[]).find((o) => o.name === 'Fait')!.id;
    const body = { name: 'Terminer', trigger: { type: 'button', label: 'Terminer' }, actions: [{ type: 'set_property', propertyId: statut.id, value: fait }] };
    const created = await web('POST', `/api/v3/bases/${b.id}/automations`, body);
    expect(created.statusCode).toBe(201);
    const auto = created.json() as { id: string };
    const row = data(await tool(editor, 'create_row', { id: b.id, values: { Tâche: 'À clore' } })) as { id: string };
    const clicked = data(await tool(editor, 'run_row_button', { id: b.id, automationId: auto.id, rowId: row.id })) as { row: { values: Record<string, unknown> } };
    expect(clicked.row.values.Statut).toBe('Fait');
    expect((data(await tool(editor, 'list_automation_runs', { id: b.id, automationId: auto.id })) as { items: unknown[] }).items.length).toBeGreaterThan(0);
    const paused = data(await tool(editor, 'update_automation', { id: b.id, automationId: auto.id, enabled: false, name: 'Terminer (pause)' })) as { enabled: boolean; name: string };
    expect(paused).toMatchObject({ enabled: false, name: 'Terminer (pause)' });
    expect(failed(await tool(editor, 'update_automation', { id: b.id, automationId: auto.id, enabled: true }))).toBe(true); // réactiver : interface
    expect(failed(await tool(editor, 'update_automation', { id: b.id, automationId: auto.id }))).toBe(true);
    expect((data(await tool(editor, 'list_automations', { id: b.id })) as { items: { id: string }[] }).items.map((x) => x.id)).toContain(auto.id);
    await tool(editor, 'delete_automation', { id: b.id, automationId: auto.id });
    expect((data(await tool(editor, 'list_automations', { id: b.id })) as { items: unknown[] }).items).toEqual([]);
  });

  it('portée automate : automatisations et formulaires par MCP, sans webhook ni jeton limité', async () => {
    const plain = await token('editor', ['read', 'write']);
    const auto = await token('editor', ['read', 'write', 'automate']);
    const names = async (h: Record<string, string>) => ((await call(h, rpc('tools/list'))).json().result.tools as { name: string }[]).map((t) => t.name);
    const added = ['create_automation', 'create_form', 'update_form', 'create_form_link'];
    expect(await names(auto)).toEqual(expect.arrayContaining(added));
    for (const n of added) expect(await names(plain)).not.toContain(n);

    const b = await base(auto);
    const tache = b.properties.find((p) => p.name === 'Tâche')!.id;
    const trigger = { type: 'row_added' };
    const actions = [{ type: 'set_property', propertyId: tache, value: 'remplie' }];
    const made = data(await tool(auto, 'create_automation', { id: b.id, name: 'Remplir', trigger, actions })) as { id: string };
    await tool(auto, 'update_automation', { id: b.id, automationId: made.id, enabled: false });
    expect(failed(await tool(plain, 'update_automation', { id: b.id, automationId: made.id, enabled: true }))).toBe(true);
    expect(failed(await tool(plain, 'update_automation', { id: b.id, automationId: made.id, actions }))).toBe(true);
    expect(failed(await tool(auto, 'update_automation', { id: b.id, automationId: made.id, enabled: true }))).toBe(false);
    const hook = [{ type: 'webhook', url: 'https://exemple.org/x' }];
    const refusedHook = await tool(auto, 'create_automation', { id: b.id, name: 'Sortie', trigger, actions: hook });
    expect(failed(refusedHook)).toBe(true);
    expect(refusedHook.result!.content[0]!.text).toMatch(/webhook/);
    expect(failed(await tool(auto, 'update_automation', { id: b.id, automationId: made.id, actions: hook }))).toBe(true);

    // Formulaire : colonnes désignées par leur nom ; refusé sans la portée, même en appelant l'API directement.
    const url = `/api/v3/bases/${b.id}/forms`;
    expect((await app.inject({ method: 'POST', url, headers: plain, payload: { title: 'X', questions: [{ propertyId: tache }] } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url, headers: auto, payload: { title: 'X', questions: [{ propertyId: tache }], confirmRestricted: true } })).statusCode).toBe(403);
    const res = await tool(auto, 'create_form', { id: b.id, title: 'Demande', questions: [{ property: 'Tâche', required: true }] });
    // Les formulaires peuvent être coupés sur l'instance de test : le refus vient alors du réglage, pas de la portée.
    if (failed(res)) expect(res.result!.content[0]!.text).toMatch(/activés|désactivés/);
    else {
      const form = data(res) as { id: string };
      expect(failed(await tool(auto, 'update_form', { id: b.id, formId: form.id, title: 'Demande 2' }))).toBe(false);
      expect((data(await tool(auto, 'create_form_link', { id: b.id, formId: form.id })) as { url: string }).url).toContain('/form/');
    }

    // Mode anonyme : jamais par jeton.
    const anon = await app.inject({ method: 'POST', url, headers: auto, payload: { title: 'X', mode: 'anonymous', questions: [{ propertyId: tache }] } });
    expect(anon.statusCode).toBe(403);

    // Jeton limité à des espaces : refusé malgré la portée.
    const space = (db.prepare("SELECT space_id AS s FROM pages WHERE id = ?").get(b.id) as { s: string }).s;
    const limited = await token('editor', ['read', 'write', 'automate'], [space]);
    expect(failed(await tool(limited, 'create_automation', { id: b.id, name: 'Non', trigger, actions }))).toBe(true);
    expect(failed(await tool(limited, 'create_form', { id: b.id, title: 'Non', questions: [{ property: 'Tâche' }] }))).toBe(true);

    // Base à accès restreint : un jeton ne crée ni ne règle de formulaire.
    const me = db.prepare('SELECT user_id AS id FROM api_tokens ORDER BY rowid DESC LIMIT 1 OFFSET 1').get() as { id: string };
    const admin = await session('admin');
    expect((await admin('PUT', `/api/v3/pages/${b.id}/permissions`, { entries: [{ userId: me.id, level: 'write' }] })).statusCode).toBe(200);
    const restricted = await app.inject({ method: 'POST', url, headers: auto, payload: { title: 'X', questions: [{ propertyId: tache }] } });
    expect(restricted.statusCode).toBe(403);
    expect(restricted.body).toMatch(/restreint/);
  });

  it('groupes de statut et graphique calculé', async () => {
    const editor = await token('editor', ['read', 'write']);
    const b = await base(editor);
    const prop = data(await tool(editor, 'add_property', { id: b.id, name: 'Étape', type: 'status', options: [{ name: 'A', group: 'done' }, 'B'] })) as { optionGroups: Record<string, string> };
    expect(prop.optionGroups.A).toBe('done');
    const view = data(await tool(editor, 'create_view', { id: b.id, name: 'Graphe', type: 'chart', groupBy: 'Étape' })) as { id: string };
    expect(failed(await tool(editor, 'get_chart', { id: b.id, viewId: view.id }))).toBe(false);
    expect(failed(await tool(editor, 'get_chart', { id: b.id, viewId: 'absente' }))).toBe(true);
  });

  it('API : un jeton ne crée, ne modifie ni ne réactive une automatisation ; il peut la mettre en pause', async () => {
    const editor = await token('editor', ['read', 'write']);
    const web = await session('editor');
    const b = await base(editor);
    const tache = b.properties.find((p) => p.name === 'Tâche')!.id;
    const notify = { name: 'Remplir', trigger: { type: 'row_added' }, actions: [{ type: 'set_property', propertyId: tache, value: 'remplie' }] };
    const refused = await app.inject({ method: 'POST', url: `/api/v3/bases/${b.id}/automations`, headers: editor, payload: notify });
    expect(refused.statusCode).toBe(403);
    expect(refused.body).toMatch(/session web/);
    const made = await web('POST', `/api/v3/bases/${b.id}/automations`, notify);
    expect(made.statusCode).toBe(201);
    const auto = made.json() as { id: string };
    const patch = (payload: object) => app.inject({ method: 'PATCH', url: `/api/v3/bases/${b.id}/automations/${auto.id}`, headers: editor, payload });
    expect((await patch({ trigger: { type: 'row_added' } })).statusCode).toBe(403);
    expect((await patch({ actions: notify.actions })).statusCode).toBe(403);
    expect((await patch({ enabled: false })).statusCode).toBe(200);
    expect((await patch({ enabled: true })).statusCode).toBe(403);
    expect((await patch({ name: 'Renommée' })).statusCode).toBe(200);
    const secret = await app.inject({ method: 'POST', url: `/api/v3/bases/${b.id}/automations/${auto.id}/webhook-secret`, headers: editor });
    expect(secret.statusCode).toBe(403);
    expect(secret.body).not.toMatch(/webhookSecret/);
  });

  it('formulaires : lecture ; suppression et révocation d’un formulaire inconnu refusées', async () => {
    const editor = await token('editor', ['read', 'write']);
    const b = await base(editor);
    const forms = data(await tool(editor, 'list_forms', { id: b.id })) as { items: unknown[]; available: boolean };
    expect(forms.items).toEqual([]);
    expect(failed(await tool(editor, 'delete_form', { id: b.id, formId: 'inconnu' }))).toBe(true);
    expect(failed(await tool(editor, 'revoke_form_link', { id: b.id, formId: 'inconnu' }))).toBe(true);
  });

  it('refus : base d’un espace privé non autorisé, jeton limité à d’autres espaces pour une automatisation', async () => {
    const admin = await token('admin', ['read', 'write', 'admin']);
    const editor = await token('editor', ['read', 'write']);
    const id = `sp-${randomBytes(4).toString('hex')}`;
    db.prepare("INSERT INTO spaces (id, name, icon, description, visibility, position, created_at, updated_at) VALUES (?, 'Prive', '', '', 'private', 99, ?, ?)").run(id, Date.now(), Date.now());
    const secret = (await app.inject({ method: 'POST', url: '/api/v3/bases', headers: admin, payload: { spaceId: id, title: 'Secrète' } })).json() as { page: { id: string } };
    for (const [name, args] of [
      ['list_row_templates', { id: secret.page.id }], ['create_row_template', { id: secret.page.id, name: 'x' }], ['list_automations', { id: secret.page.id }],
      ['list_forms', { id: secret.page.id }],
    ] as const) expect(failed(await tool(editor, name, args)), name).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM base_automations').get()).toEqual({ n: 0 });
  });
});

describe('serveur MCP : pièces jointes et icône image', () => {
  type R = { result?: { isError?: boolean; content: { text: string }[] }; error?: { code: number } };
  const tool = async (h: Record<string, string>, name: string, args: object) => (await call(h, rpc('tools/call', { name, arguments: args }))).json() as R;
  const data = (r: R) => JSON.parse(r.result!.content[0]!.text);
  const text = (r: R) => r.result!.content[0]!.text;
  const failed = (r: R) => r.error !== undefined || r.result?.isError === true;
  const publicSpace = () => (db.prepare("SELECT id FROM spaces WHERE visibility = 'public'").get() as { id: string }).id;
  // PNG 16 x 16 (les icônes font 8 pixels de côté au moins).
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAF0lEQVR4nGP4z8BAEiJN9aiGUQ1DSgMAkPn/Afnh+ngAAAAASUVORK5CYII=';

  it('annonce les outils selon la portée', async () => {
    const reader = ((await call(await token('reader', ['read']), rpc('tools/list'))).json().result.tools as { name: string }[]).map((t) => t.name);
    expect(reader).toContain('list_attachments');
    for (const n of ['upload_attachment', 'delete_attachment', 'set_page_icon_image', 'remove_page_icon_image']) expect(reader).not.toContain(n);
  });

  it('téléverse en base64, liste, relit les mêmes octets, supprime', async () => {
    const editor = await token('editor', ['read', 'write']);
    const page = data(await tool(editor, 'create_page', { spaceId: publicSpace(), title: 'Pièces jointes MCP', text: 'x' })) as { id: string };
    const content = Buffer.from('Bonjour, ceci est un fichier texte.\n');
    const up = data(await tool(editor, 'upload_attachment', { id: page.id, name: 'note "piégée"\r\n.txt', contentBase64: content.toString('base64') })) as { id: string; name: string; size: number };
    expect(up.size).toBe(content.length);
    expect(up.name).not.toMatch(/[\r\n"]/);
    const list = data(await tool(editor, 'list_attachments', { id: page.id })) as { items: { id: string }[] };
    expect(list.items.map((x) => x.id)).toEqual([up.id]);
    const got = await app.inject({ method: 'GET', url: `/api/v3/attachments/${up.id}`, headers: editor });
    expect(got.rawPayload.equals(content)).toBe(true);
    await tool(editor, 'delete_attachment', { attachmentId: up.id });
    expect((data(await tool(editor, 'list_attachments', { id: page.id })) as { items: unknown[] }).items).toEqual([]);
  });

  it('adresse : internes, non https, identifiants et doublon base64 et url refusés ; rien n’est enregistré', async () => {
    const editor = await token('editor', ['read', 'write']);
    const page = data(await tool(editor, 'create_page', { spaceId: publicSpace(), title: 'Adresses MCP', text: 'x' })) as { id: string };
    for (const url of ['https://127.0.0.1/a.txt', 'https://10.0.0.5/a.txt', 'https://[::1]/a.txt', 'https://169.254.169.254/latest/meta-data', 'http://example.com/a.txt', 'https://user:pass@example.com/a.txt', 'file:///etc/passwd']) {
      const r = await tool(editor, 'upload_attachment', { id: page.id, url });
      expect(failed(r), url).toBe(true);
    }
    // Même message quelle que soit la raison : rien ne dit si un nom existe ni vers quoi il pointe.
    const msg = text(await tool(editor, 'upload_attachment', { id: page.id, url: 'https://127.0.0.1/a.txt' }));
    expect(msg).toMatch(/^Adresse refusée/);
    expect(text(await tool(editor, 'upload_attachment', { id: page.id, url: 'https://nom-qui-n-existe-pas.invalid/a.txt' }))).toBe(msg);
    expect(text(await tool(editor, 'upload_attachment', { id: page.id, url: 'https://example.com:8443/a.txt' }))).toBe(msg);
    expect(failed(await tool(editor, 'upload_attachment', { id: page.id, contentBase64: 'QQ==', url: 'https://example.com/a' }))).toBe(true);
    expect(failed(await tool(editor, 'upload_attachment', { id: page.id }))).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM attachments WHERE page_id = ?').get(page.id)).toEqual({ n: 0 });
  });

  it('icône image : pose, puis retrait ; image invalide refusée', async () => {
    const editor = await token('editor', ['read', 'write']);
    const page = data(await tool(editor, 'create_page', { spaceId: publicSpace(), title: 'Icône MCP', text: 'x' })) as { id: string };
    const set = data(await tool(editor, 'set_page_icon_image', { id: page.id, contentBase64: PNG })) as { icon: string };
    expect(set.icon).toMatch(/^img:/);
    expect(failed(await tool(editor, 'set_page_icon_image', { id: page.id, contentBase64: Buffer.from('pas une image').toString('base64') }))).toBe(true);
    expect(data(await tool(editor, 'remove_page_icon_image', { id: page.id }))).toEqual({ id: page.id, iconImage: null });
    expect((data(await tool(editor, 'get_page_info', { id: page.id })) as { icon: string }).icon).not.toMatch(/^img:/);
  });

  it('refus : page d’un espace privé, pièce jointe d’une page illisible', async () => {
    const admin = await token('admin', ['read', 'write', 'admin']);
    const editor = await token('editor', ['read', 'write']);
    const id = `sp-${randomBytes(4).toString('hex')}`;
    db.prepare("INSERT INTO spaces (id, name, icon, description, visibility, position, created_at, updated_at) VALUES (?, 'Prive', '', '', 'private', 99, ?, ?)").run(id, Date.now(), Date.now());
    const secret = (await app.inject({ method: 'POST', url: '/api/v3/pages', headers: admin, payload: { spaceId: id, title: 'Secrète' } })).json() as { id: string };
    const up = data(await tool(admin, 'upload_attachment', { id: secret.id, name: 'secret.txt', contentBase64: Buffer.from('secret').toString('base64') })) as { id: string };
    expect(failed(await tool(editor, 'list_attachments', { id: secret.id }))).toBe(true);
    expect(failed(await tool(editor, 'upload_attachment', { id: secret.id, contentBase64: 'QQ==' }))).toBe(true);
    expect(failed(await tool(editor, 'delete_attachment', { attachmentId: up.id }))).toBe(true);
    expect(failed(await tool(editor, 'set_page_icon_image', { id: secret.id, contentBase64: PNG }))).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM attachments WHERE id = ?').get(up.id)).toEqual({ n: 1 });
  });
});

describe('serveur MCP : blocs synchronisés et import de documents', () => {
  type R = { result?: { isError?: boolean; content: { text: string }[] }; error?: { code: number } };
  const tool = async (h: Record<string, string>, name: string, args: object) => (await call(h, rpc('tools/call', { name, arguments: args }))).json() as R;
  const data = (r: R) => JSON.parse(r.result!.content[0]!.text);
  const failed = (r: R) => r.error !== undefined || r.result?.isError === true;
  const publicSpace = () => (db.prepare("SELECT id FROM spaces WHERE visibility = 'public'").get() as { id: string }).id;

  it('bloc synchronisé lisible en Markdown ; source illisible ou inconnue refusée', async () => {
    const admin = await token('admin', ['read', 'write', 'admin']);
    const editor = await token('editor', ['read', 'write']);
    const doc = { type: 'doc', content: [{ type: 'syncedSource', attrs: { blockId: 'blocmcpAAAAAAAAAAAAAAA' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Texte partagé MCP' }] }] }] };
    const made = await app.inject({ method: 'POST', url: '/api/v3/pages', headers: editor, payload: { spaceId: publicSpace(), title: 'Source synchronisée', content: doc } });
    expect(made.statusCode).toBe(201);
    // Une nouvelle page reçoit des identifiants de bloc neufs : on relit celui qui a été enregistré.
    const blockId = (made.json() as { content: { content: { attrs: { blockId: string } }[] } }).content.content[0]!.attrs.blockId;
    const b = data(await tool(editor, 'get_synced_block', { id: blockId })) as { id: string; content: string };
    expect(b.content).toContain('Texte partagé MCP');
    const id = `sp-${randomBytes(4).toString('hex')}`;
    db.prepare("INSERT INTO spaces (id, name, icon, description, visibility, position, created_at, updated_at) VALUES (?, 'Prive', '', '', 'private', 99, ?, ?)").run(id, Date.now(), Date.now());
    const secret = { ...doc, content: [{ ...doc.content[0], attrs: { blockId: 'blocsecretAAAAAAAAAAAA' } }] };
    const hidden = (await app.inject({ method: 'POST', url: '/api/v3/pages', headers: admin, payload: { spaceId: id, title: 'Source secrète', content: secret } })).json() as { content: { content: { attrs: { blockId: string } }[] } };
    expect(failed(await tool(editor, 'get_synced_block', { id: hidden.content.content[0]!.attrs.blockId }))).toBe(true);
    expect(failed(await tool(admin, 'get_synced_block', { id: hidden.content.content[0]!.attrs.blockId }))).toBe(false);
    expect(failed(await tool(editor, 'get_synced_block', { id: 'inconnu' }))).toBe(true);
  });

  it('importe un .docx : simulation par défaut, puis import ; rapports', async () => {
    const editor = await token('editor', ['read', 'write']);
    const file = docx().toString('base64');
    const before = (db.prepare('SELECT COUNT(*) AS n FROM pages').get() as { n: number }).n;
    const dry = data(await tool(editor, 'import_document', { spaceId: publicSpace(), filename: 'essai.docx', contentBase64: file })) as { dryRun: boolean; source: string };
    expect(dry).toMatchObject({ dryRun: true, source: 'docx' });
    expect((db.prepare('SELECT COUNT(*) AS n FROM pages').get() as { n: number }).n).toBe(before);
    const real = data(await tool(editor, 'import_document', { spaceId: publicSpace(), filename: 'essai.docx', contentBase64: file, dryRun: false })) as { id: string; dryRun: boolean };
    expect(real.dryRun).toBe(false);
    expect((db.prepare('SELECT COUNT(*) AS n FROM pages').get() as { n: number }).n).toBeGreaterThan(before);
    expect(JSON.stringify(data(await tool(editor, 'list_imports', {})))).toContain(real.id);
    expect((data(await tool(editor, 'get_import', { id: real.id })) as { id: string }).id).toBe(real.id);
    expect(failed(await tool(editor, 'import_document', { spaceId: publicSpace(), contentBase64: Buffer.from('pas un document').toString('base64'), dryRun: false }))).toBe(true);
  });

  it('refus : import dans un espace sans droit d’écriture, lecteur sans outil', async () => {
    const editor = await token('editor', ['read', 'write']);
    const reader = await token('reader', ['read']);
    const id = `sp-${randomBytes(4).toString('hex')}`;
    db.prepare("INSERT INTO spaces (id, name, icon, description, visibility, position, created_at, updated_at) VALUES (?, 'Prive', '', '', 'private', 99, ?, ?)").run(id, Date.now(), Date.now());
    expect(failed(await tool(editor, 'import_document', { spaceId: id, contentBase64: docx().toString('base64'), dryRun: false }))).toBe(true);
    expect((await tool(reader, 'import_document', { spaceId: publicSpace(), contentBase64: docx().toString('base64') })).error?.code).toBe(-32602);
    // Page parente d'un autre espace : refusée avant tout envoi.
    const other = data(await tool(await token('admin', ['read', 'write', 'admin']), 'create_space', { name: 'Autre MCP', access: 'everyone' })) as { id: string };
    const parent = data(await tool(editor, 'create_page', { spaceId: other.id, title: 'Parent ailleurs', text: 'x' })) as { id: string };
    expect(failed(await tool(editor, 'import_document', { spaceId: publicSpace(), parentId: parent.id, contentBase64: docx().toString('base64'), dryRun: false }))).toBe(true);
    expect((db.prepare('SELECT COUNT(*) AS n FROM pages WHERE parent_id = ?').get(parent.id) as { n: number }).n).toBe(0);
  });
});
