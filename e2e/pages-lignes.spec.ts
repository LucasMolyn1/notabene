import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser } from '@playwright/test';
import { ADMIN } from './accounts';
import { adminContext, api, createLocalUser, loginUi, PASSWORD, sessionContext } from './helpers';

// Pages de ligne : chaque ligne d'une base peut ouvrir une page de contenu (éditeur), rangée sous la base et cachée des listes.

async function baseWithRows(browser: Browser, title: string, rows: string[]) {
  const admin = await adminContext(browser);
  const spaces = (await (await api(admin.request, 'GET', '/spaces')).json()) as { id: string; visibility: string }[];
  const base = (await (await api(admin.request, 'POST', '/bases', { spaceId: spaces.find((s) => s.visibility === 'public')!.id, title })).json()) as { page: { id: string }; properties: { id: string }[] };
  const ids: string[] = [];
  for (const r of rows) ids.push(((await (await api(admin.request, 'POST', `/bases/${base.page.id}/rows`, { values: { [base.properties[0]!.id]: r } })).json()) as { id: string }).id);
  await admin.close();
  return { baseId: base.page.id, rowIds: ids };
}

async function rowPageVia(browser: Browser, baseId: string, rowId: string, text?: string) {
  const admin = await adminContext(browser);
  const { pageId } = (await (await api(admin.request, 'POST', `/bases/${baseId}/rows/${rowId}/page`)).json()) as { pageId: string };
  if (text) {
    const cur = (await (await api(admin.request, 'GET', `/pages/${pageId}`)).json()) as { version: number };
    const me = await (await admin.request.get('/api/v3/me')).json();
    const res = await admin.request.patch(`/api/v3/pages/${pageId}`, {
      data: { content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } },
      headers: { 'If-Match': `"${cur.version}"`, 'X-CSRF-Token': me.csrf },
    });
    expect(res.ok()).toBeTruthy();
  }
  await admin.close();
  return pageId;
}

test('ouvrir une ligne crée sa page, fil d’Ariane, titre non modifiable, retour à la base', async ({ page, browser }) => {
  const { baseId } = await baseWithRows(browser, 'Projets lignes e2e', ['Ligne alpha e2e']);
  await loginUi(page, ADMIN.email, ADMIN.password);
  await page.goto(`/p/${baseId}`);
  const created = page.waitForResponse((r) => r.request().method() === 'POST' && /\/rows\/[^/]+\/page$/.test(r.url()));
  await page.getByRole('button', { name: 'Ouvrir la page de Ligne alpha e2e' }).click();
  expect((await created).status()).toBe(201);
  await page.waitForURL(/\/p\/ligne-alpha-e2e-/);
  const rowUrl = page.url();

  // Fil d'Ariane : espace / base / ligne.
  const crumbs = page.getByRole('navigation', { name: 'Fil d’Ariane' });
  await expect(crumbs.getByRole('link', { name: 'Projets lignes e2e' })).toHaveAttribute('href', new RegExp(`${baseId}$`));
  await expect(crumbs.locator('.crumb.current')).toHaveText('Ligne alpha e2e');

  // Titre tenu par la ligne : lecture seule, avec l'indication.
  const title = page.getByRole('textbox', { name: 'Titre de la page' });
  await expect(title).toHaveValue('Ligne alpha e2e');
  await expect(title).not.toBeEditable();
  await expect(page.getByText('Titre de la ligne : modifiez-le dans la base')).toBeVisible();

  // Contenu : éditeur habituel (co-édition ou PATCH), enregistré côté serveur.
  const pageId = rowUrl.slice(-12);
  await page.locator('.ProseMirror').click();
  await page.keyboard.type('Notes de la ligne');
  await expect.poll(async () => JSON.stringify((await (await page.request.get(`/api/v3/pages/${pageId}`)).json()).content), { timeout: 15_000 }).toContain('Notes de la ligne');

  // Entrées refusées par le serveur pour une page de ligne : absentes.
  await expect(page.getByRole('button', { name: /Partager par un lien public/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Plus d’options' }).click();
  const menu = page.locator('.menu').last();
  await expect(menu.getByText('Exporter en Markdown')).toBeVisible();
  for (const label of ['Déplacer vers…', 'Dupliquer', 'Ajouter une sous-page', 'Mettre à la corbeille']) await expect(menu.getByText(label, { exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Absente de la barre latérale, qui montre la base.
  const sidebar = page.locator('#sidebar');
  await expect(sidebar.getByText('Projets lignes e2e').first()).toBeVisible();
  await expect(sidebar.getByText('Ligne alpha e2e')).toHaveCount(0);

  // Retour à la base par le fil d'Ariane, puis réouverture : même page (pas de doublon).
  await crumbs.getByRole('link', { name: 'Projets lignes e2e' }).click();
  await expect(page.getByRole('textbox', { name: 'Titre de la base' })).toHaveValue('Projets lignes e2e');
  const again = page.waitForResponse((r) => r.request().method() === 'POST' && /\/rows\/[^/]+\/page$/.test(r.url()));
  await page.getByRole('button', { name: 'Ouvrir la page de Ligne alpha e2e' }).click();
  expect((await again).status()).toBe(200);
  await page.waitForURL(rowUrl);
  await expect(page.locator('.ProseMirror')).toContainText('Notes de la ligne');
  await expect(page.locator('#sidebar').getByText('Ligne alpha e2e')).toHaveCount(0);
});

test('un lecteur ouvre une ligne seulement si sa page existe', async ({ browser }) => {
  const { baseId, rowIds } = await baseWithRows(browser, 'Base lecteur lignes e2e', ['Sans page e2e', 'Avec page e2e']);
  await rowPageVia(browser, baseId, rowIds[1]!, 'Contenu lisible');
  const admin = await adminContext(browser);
  await createLocalUser(admin.request, 'lignes.reader@e2e.test', 'Lecteur lignes', 'reader');
  await admin.close();
  const ctx = await sessionContext(browser, 'lignes.reader@e2e.test', PASSWORD);
  const page = await ctx.newPage();
  await page.goto(`/p/${baseId}`);

  await page.getByRole('button', { name: 'Ouvrir la page de Sans page e2e' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Cette ligne n’a pas encore de page de contenu.' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Titre de la base' })).toBeVisible();

  await page.getByRole('button', { name: 'Ouvrir la page de Avec page e2e' }).click();
  await page.waitForURL(/\/p\/avec-page-e2e-/);
  await expect(page.locator('.ProseMirror')).toContainText('Contenu lisible');
  await expect(page.getByRole('textbox', { name: 'Titre de la page' })).not.toBeEditable();
  await expect(page.getByRole('navigation', { name: 'Fil d’Ariane' }).getByRole('link', { name: 'Base lecteur lignes e2e' })).toBeVisible();
  await ctx.close();
});

test('la recherche trouve une page de ligne et l’ouvre avec le nom de sa base', async ({ page, browser }) => {
  // Noms uniques : le serveur de test est partagé, une relance ne doit pas trouver les données de la tentative précédente.
  const tag = Date.now().toString(36);
  const baseTitle = `Base recherche lignes ${tag}`;
  const rowTitle = `Ligne cherchée ${tag}`;
  const word = `zygomorphe${tag}`;
  const { baseId, rowIds } = await baseWithRows(browser, baseTitle, [rowTitle]);
  const pageId = await rowPageVia(browser, baseId, rowIds[0]!, `Mot ${word} introuvable ailleurs`);
  await loginUi(page, ADMIN.email, ADMIN.password);
  // L'application doit avoir fini de se charger : sinon le raccourci n'est pas encore branché et la palette ne s'ouvre pas.
  await expect(page.getByRole('button', { name: /^Rechercher/ })).toBeVisible();
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Rechercher' }).fill(word);
  const item = page.getByRole('option').filter({ hasText: rowTitle });
  await expect(item).toContainText(`Ligne dans « ${baseTitle} »`);
  await page.keyboard.press('Enter');
  await page.waitForURL(new RegExp(`${pageId}$`));
  await expect(page.getByRole('textbox', { name: 'Titre de la page' })).toHaveValue(rowTitle);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`accessibilité d’une page de ligne, thème ${scheme}`, async ({ browser }) => {
    const { baseId, rowIds } = await baseWithRows(browser, `Base a11y lignes ${scheme}`, [`Ligne a11y ${scheme}`]);
    await rowPageVia(browser, baseId, rowIds[0]!, 'Contenu accessible');
    const ctx = await browser.newContext({ colorScheme: scheme, reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    await loginUi(page, ADMIN.email, ADMIN.password);
    const found: string[] = [];
    const scan = async (label: string) => {
      const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      found.push(...r.violations.map((v) => `${label} | ${v.id} | ${v.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(' ; ')}`));
    };
    await page.goto(`/p/${baseId}`);
    await page.getByRole('button', { name: `Ouvrir la page de Ligne a11y ${scheme}` }).focus();
    await scan('base, bouton Ouvrir');
    await page.keyboard.press('Enter');
    await expect(page.locator('.ProseMirror')).toContainText('Contenu accessible');
    await scan('page de ligne');
    expect(found).toEqual([]);
    await ctx.close();
  });
}
