import AxeBuilder from '@axe-core/playwright';
import { expect, type Browser, type Page, test } from '@playwright/test';
import { ADMIN } from './accounts';
import { adminContext, api, createLocalUser, loginUi, PASSWORD, sessionContext } from './helpers';

// Colonnes du Kanban : menu de l'en-tête (renommer, couleur, groupe, déplacer, masquer, supprimer), ajout, glisser de l'en-tête,
// colonnes masquées de la vue ; groupes d'options dans le dialogue de la colonne Statut ; pleine page, bloc intégré, lecteur, 375 px.

type Opt = { id: string; name: string; color: string; group?: string };
type Prop = { id: string; name: string; options: Opt[] };

async function publicSpace(browser: Browser) {
  const admin = await adminContext(browser);
  const spaces = (await (await api(admin.request, 'GET', '/spaces')).json()) as { id: string; visibility: string }[];
  await admin.close();
  return spaces.find((s) => s.visibility === 'public')!.id;
}

/** Base avec une colonne Statut (À faire, En cours, Terminé), des cartes, et une première vue Kanban. */
async function kanbanBase(browser: Browser, title: string, cards: [string, number][], view: object = {}) {
  const spaceId = await publicSpace(browser);
  const admin = await adminContext(browser);
  const base = await (await api(admin.request, 'POST', '/bases', { spaceId, title })).json() as { page: { id: string }; properties: Prop[] };
  const status = await (await api(admin.request, 'POST', `/bases/${base.page.id}/properties`, { name: 'Statut', type: 'status' })).json() as Prop;
  for (const [name, o] of cards) await api(admin.request, 'POST', `/bases/${base.page.id}/rows`, { values: { [base.properties[0]!.id]: name, [status.id]: status.options[o]!.id } });
  const detail = (await (await api(admin.request, 'GET', `/bases/${base.page.id}`)).json()) as { views: { id: string }[] };
  const viewId = detail.views[0]!.id;
  await api(admin.request, 'PATCH', `/bases/${base.page.id}/views/${viewId}`, { config: { type: 'kanban', groupBy: status.id, sort: [], filters: [], hidden: [], ...view } });
  await admin.close();
  return { id: base.page.id, status, viewId };
}

async function readBase(browser: Browser, id: string) {
  const admin = await adminContext(browser);
  const b = (await (await api(admin.request, 'GET', `/bases/${id}`)).json()) as { properties: Prop[]; views: { id: string; config: { hiddenGroups?: string[] } }[] };
  await admin.close();
  return b;
}

const laneIn = (scope: Page | ReturnType<Page['locator']>, page: Page, name: string) =>
  scope.locator('section.bt-lane').filter({ has: page.locator('.bt-lane-head strong', { hasText: new RegExp(`^${name}$`) }) });
const laneNames = (scope: Page | ReturnType<Page['locator']>) => scope.locator('section.bt-lane .bt-lane-head strong').allTextContents();
const optionsSaved = (page: Page) => page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/properties\//.test(r.url()));
const viewSaved = (page: Page) => page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/views\//.test(r.url()));

test('menu de colonne au clavier : renommer, groupe, déplacer, masquer, réafficher, supprimer, ajouter', async ({ page, browser }) => {
  const b = await kanbanBase(browser, 'Colonnes Kanban e2e', [['Carte A', 0], ['Carte B', 1], ['Carte C', 1]]);
  await page.setViewportSize({ width: 1600, height: 900 });
  await loginUi(page, ADMIN.email, ADMIN.password);
  await page.goto(`/p/${b.id}`);
  const lane = (name: string) => laneIn(page, page, name);
  await expect(lane('En cours').locator('li.bt-card')).toHaveCount(2);
  // Progression : seule l'option du groupe « Terminé » compte.
  await expect(page.locator('.bt-progress-text')).toHaveText(/^0 sur 3 terminées/);

  // Renommer : le focus revient sur le menu de la colonne, le changement est annoncé.
  await page.getByRole('button', { name: 'Actions de la colonne En cours' }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: 'Renommer' }).press('Enter');
  await page.getByRole('textbox', { name: 'Nom' }).fill('En revue');
  let saved = optionsSaved(page);
  await page.getByRole('button', { name: 'Enregistrer' }).click();
  await saved;
  await expect(lane('En revue').locator('li.bt-card')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Actions de la colonne En revue' })).toBeFocused();
  await expect(page.getByRole('status')).toContainText('Colonne renommée « En revue »');

  // Groupe « Terminé » : la progression le prend en compte.
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: /^Groupe/ }).press('Enter');
  saved = optionsSaved(page);
  await page.getByRole('menuitem', { name: 'Terminé' }).press('Enter');
  await saved;
  await expect(page.locator('.bt-progress-text')).toHaveText(/^2 sur 3 terminées/);

  // Déplacer à gauche : l'ordre des colonnes est celui des options.
  await expect(page.getByRole('button', { name: 'Actions de la colonne En revue' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Déplacer à droite' })).toBeEnabled();
  saved = optionsSaved(page);
  await page.getByRole('menuitem', { name: 'Déplacer à gauche' }).press('Enter');
  await saved;
  expect(await laneNames(page)).toEqual(['En revue', 'À faire', 'Terminé', 'Sans valeur']);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Déplacer à gauche' })).toBeDisabled();
  await page.keyboard.press('Escape');

  // Masquer dans cette vue : enregistré dans la vue ; réafficher depuis « Colonnes masquées ».
  await page.getByRole('button', { name: 'Actions de la colonne Terminé' }).click();
  let vs = viewSaved(page);
  await page.getByRole('menuitem', { name: 'Masquer dans cette vue' }).click();
  await vs;
  await expect(lane('Terminé')).toHaveCount(0);
  const terminé = b.status.options[2]!.id;
  expect((await readBase(browser, b.id)).views[0]!.config.hiddenGroups).toEqual([terminé]);
  await page.reload();
  await expect(lane('Terminé')).toHaveCount(0);
  await page.getByRole('button', { name: 'Colonnes masquées (1)' }).click();
  vs = viewSaved(page);
  await page.getByRole('menuitem', { name: 'Terminé' }).click();
  await vs;
  await expect(lane('Terminé')).toHaveCount(1);
  await expect(page.getByRole('button', { name: /Colonnes masquées/ })).toHaveCount(0);

  // Supprimer : la confirmation dit combien de cartes passent en « Sans valeur ».
  await page.getByRole('button', { name: 'Actions de la colonne En revue' }).click();
  await page.getByRole('menuitem', { name: 'Supprimer' }).click();
  const dialog = page.getByRole('dialog', { name: 'Supprimer la colonne « En revue »' });
  await expect(dialog).toContainText('2 cartes passeront en « Sans valeur ».');
  saved = optionsSaved(page);
  await dialog.getByRole('button', { name: 'Supprimer' }).click();
  await saved;
  await expect(lane('En revue')).toHaveCount(0);
  await expect(lane('Sans valeur').locator('li.bt-card')).toHaveCount(2);

  // Ajouter un statut, avec son groupe.
  await page.getByRole('button', { name: 'Ajouter un statut' }).click();
  await page.getByRole('textbox', { name: 'Nom' }).fill('Bloqué');
  await page.getByLabel('Couleur', { exact: true }).selectOption('red');
  await page.getByLabel('Groupe', { exact: true }).selectOption('todo');
  saved = optionsSaved(page);
  await page.getByRole('button', { name: 'Ajouter', exact: true }).click();
  await saved;
  expect(await laneNames(page)).toEqual(['À faire', 'Terminé', 'Bloqué', 'Sans valeur']);
  await expect(page.getByRole('button', { name: 'Ajouter un statut' })).toBeFocused();
  const st = (await readBase(browser, b.id)).properties.find((p) => p.id === b.status.id)!;
  expect(st.options.map((o) => [o.name, o.color, o.group])).toEqual([['À faire', 'gray', 'todo'], ['Terminé', 'green', 'done'], ['Bloqué', 'red', 'todo']]);
});

test('réordonner les colonnes en glissant leur en-tête ; une carte n’est pas prise pour une colonne', async ({ page, browser }) => {
  const b = await kanbanBase(browser, 'Glisser colonnes e2e', [['Carte 1', 0]]);
  await page.setViewportSize({ width: 1600, height: 900 });
  await loginUi(page, ADMIN.email, ADMIN.password);
  await page.goto(`/p/${b.id}`);
  const lane = (name: string) => laneIn(page, page, name);
  await expect(lane('À faire').locator('li.bt-card')).toHaveCount(1);
  const saved = optionsSaved(page);
  await lane('Terminé').locator('.bt-lane-head').dragTo(lane('À faire'));
  await saved;
  expect(await laneNames(page)).toEqual(['Terminé', 'À faire', 'En cours', 'Sans valeur']);
  // Une carte déposée sur une colonne reste une carte : l'ordre des colonnes ne change pas.
  const moved = page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/rows\//.test(r.url()));
  await lane('À faire').getByText('Carte 1').dragTo(lane('En cours'));
  await moved;
  await expect(lane('En cours').getByText('Carte 1')).toBeVisible();
  expect(await laneNames(page)).toEqual(['Terminé', 'À faire', 'En cours', 'Sans valeur']);
});

test('dialogue de la colonne Statut : groupe par option, conservé', async ({ page, browser }) => {
  const b = await kanbanBase(browser, 'Groupes options e2e', []);
  // Vue Tableau : le menu de l'en-tête de la colonne ouvre le dialogue des options.
  const admin = await adminContext(browser);
  await api(admin.request, 'PATCH', `/bases/${b.id}/views/${b.viewId}`, { config: { type: 'table', sort: [], filters: [], hidden: [] } });
  await admin.close();
  await loginUi(page, ADMIN.email, ADMIN.password);
  await page.goto(`/p/${b.id}`);
  await page.getByRole('columnheader', { name: /Statut/ }).getByRole('button').click();
  await page.getByRole('menuitem', { name: 'Renommer, modifier les options' }).click();
  await expect(page.getByLabel('Groupe de l’option 1')).toHaveValue('todo');
  await expect(page.getByLabel('Groupe de l’option 2')).toHaveValue('doing');
  await expect(page.getByLabel('Groupe de l’option 3')).toHaveValue('done');
  await page.getByLabel('Groupe de l’option 2').selectOption('done');
  await page.getByRole('button', { name: 'Ajouter une option' }).click();
  await page.getByRole('textbox', { name: 'Option 4' }).fill('Abandonné');
  await page.getByLabel('Groupe de l’option 4').selectOption('done');
  const saved = optionsSaved(page);
  await page.getByRole('button', { name: 'Enregistrer' }).click();
  await saved;
  const st = (await readBase(browser, b.id)).properties.find((p) => p.id === b.status.id)!;
  expect(st.options.map((o) => o.group)).toEqual(['todo', 'done', 'done', 'done']);
});

test('bloc intégré : les actions de colonne modifient la base, « Masquer » la vue ; un lecteur voit le masquage sans contrôle', async ({ page, browser }) => {
  const b = await kanbanBase(browser, 'Colonnes bloc e2e', [['Carte bloc', 0], ['Carte cachée', 2]]);
  const spaceId = await publicSpace(browser);
  const admin = await adminContext(browser);
  const content = { type: 'doc', content: [{ type: 'baseBlock', attrs: { id: b.id, view: b.viewId } }, { type: 'paragraph', content: [{ type: 'text', text: 'Texte' }] }] };
  const host = (await (await api(admin.request, 'POST', '/pages', { spaceId, title: 'Hôte colonnes bloc', content })).json() as { id: string }).id;
  await createLocalUser(admin.request, 'colonnes.reader@e2e.test', 'Lecteur colonnes', 'reader');
  await admin.close();

  await page.setViewportSize({ width: 1600, height: 900 });
  await loginUi(page, ADMIN.email, ADMIN.password);
  await page.goto(`/p/${host}`);
  const block = page.locator('.base-block');
  await expect(block.getByText('Carte bloc')).toBeVisible();
  await block.getByRole('button', { name: 'Actions de la colonne À faire' }).click();
  await page.getByRole('menuitem', { name: 'Renommer' }).click();
  await page.getByRole('textbox', { name: 'Nom' }).fill('Idées');
  const saved = optionsSaved(page);
  await page.getByRole('button', { name: 'Enregistrer' }).click();
  await saved;
  await expect(laneIn(block, page, 'Idées').getByText('Carte bloc')).toBeVisible();
  await block.getByRole('button', { name: 'Actions de la colonne Terminé' }).click();
  const vs = viewSaved(page);
  await page.getByRole('menuitem', { name: 'Masquer dans cette vue' }).click();
  await vs;
  await expect(block.getByText('Carte cachée')).toHaveCount(0);
  const after = await readBase(browser, b.id);
  expect(after.properties.find((p) => p.id === b.status.id)!.options[0]!.name).toBe('Idées');
  expect(after.views[0]!.config.hiddenGroups).toEqual([b.status.options[2]!.id]);

  const ctx = await sessionContext(browser, 'colonnes.reader@e2e.test', PASSWORD);
  const reader = await ctx.newPage();
  await reader.goto(`/p/${b.id}`);
  await expect(reader.getByText('Carte bloc')).toBeVisible();
  await expect(reader.getByText('Carte cachée')).toHaveCount(0);
  await expect(reader.getByRole('button', { name: /Actions de la colonne/ })).toHaveCount(0);
  await expect(reader.getByRole('button', { name: /Colonnes masquées|Ajouter un statut/ })).toHaveCount(0);
  await expect(reader.locator('.bt-lane-head[draggable="true"]')).toHaveCount(0);
  await ctx.close();
});

test('375 px : menu de colonne et ajout utilisables, sans défilement horizontal de la page, accessibles', async ({ browser }) => {
  const b = await kanbanBase(browser, 'Colonnes étroites e2e', [['Carte étroite', 0]]);
  const ctx = await sessionContext(browser, ADMIN.email, ADMIN.password);
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto(`/p/${b.id}`);
  await expect(page.getByText('Carte étroite')).toBeVisible();
  const found: string[] = [];
  const scan = async (label: string) => {
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    found.push(...r.violations.map((v) => `${label} | ${v.id} | ${v.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(' ; ')}`));
  };
  await scan('kanban');
  await page.getByRole('button', { name: 'Actions de la colonne À faire' }).click();
  await expect(page.getByRole('menuitem', { name: 'Masquer dans cette vue' })).toBeVisible();
  await scan('menu de colonne');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Ajouter un statut' }).scrollIntoViewIfNeeded();
  await page.getByRole('button', { name: 'Ajouter un statut' }).click();
  await expect(page.getByRole('dialog', { name: 'Ajouter un statut' })).toBeVisible();
  await scan('ajouter un statut');
  await page.keyboard.press('Escape');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  expect(found).toEqual([]);
  await ctx.close();
});
