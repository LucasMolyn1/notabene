import { expect, type Browser, type Page, test } from '@playwright/test';
import { ADMIN } from './accounts';
import { adminContext, api, createLocalUser, loginUi, PASSWORD, sessionContext } from './helpers';

// Bloc « base » modifiable dans une page : saisie isolée de l'éditeur, Kanban, droits, colonnes des cartes, petit écran.

type Prop = { id: string; name: string; options: { id: string; name: string }[] };

async function publicSpace(browser: Browser) {
  const admin = await adminContext(browser);
  const spaces = (await (await api(admin.request, 'GET', '/spaces')).json()) as { id: string; visibility: string }[];
  await admin.close();
  return spaces.find((s) => s.visibility === 'public')!.id;
}

/** Base avec une colonne Statut, des cartes, et une vue Kanban (la première vue reste un tableau). */
async function kanbanBase(browser: Browser, title: string, cards: [string, number][], extra: { name: string; type: string }[] = []) {
  const spaceId = await publicSpace(browser);
  const admin = await adminContext(browser);
  const base = await (await api(admin.request, 'POST', '/bases', { spaceId, title })).json() as { page: { id: string }; properties: Prop[]; views: { id: string }[] };
  const status = await (await api(admin.request, 'POST', `/bases/${base.page.id}/properties`, { name: 'Statut', type: 'status' })).json() as Prop;
  const more: Prop[] = [];
  for (const x of extra) more.push(await (await api(admin.request, 'POST', `/bases/${base.page.id}/properties`, x)).json() as Prop);
  for (const [name, o] of cards) await api(admin.request, 'POST', `/bases/${base.page.id}/rows`, { values: { [base.properties[0]!.id]: name, [status.id]: status.options[o]!.id } });
  const kanban = await (await api(admin.request, 'POST', `/bases/${base.page.id}/views`, { name: 'Tableau Kanban', config: { type: 'kanban', groupBy: status.id, sort: [], filters: [], hidden: [] } })).json() as { id: string };
  await admin.close();
  return { id: base.page.id, title: base.properties[0]!, status, more, kanbanId: kanban.id };
}

/** Page dont le contenu est un bloc base suivi d'un paragraphe. */
async function hostPage(browser: Browser, title: string, baseId: string, view: string | null, text = 'Texte de la page') {
  const spaceId = await publicSpace(browser);
  const admin = await adminContext(browser);
  const content = { type: 'doc', content: [{ type: 'baseBlock', attrs: { id: baseId, view } }, { type: 'paragraph', content: [{ type: 'text', text }] }] };
  const host = await (await api(admin.request, 'POST', '/pages', { spaceId, title, content })).json() as { id: string };
  await admin.close();
  return host.id;
}

const block = (page: Page) => page.locator('.base-block');
const lane = (page: Page, name: string) => block(page).locator('section.bt-lane').filter({ has: page.getByText(name, { exact: true }) });

test('insérer une base par « / », la modifier depuis le bloc sans toucher au texte de la page', async ({ page, browser }) => {
  const spaceId = await publicSpace(browser);
  const admin = await adminContext(browser);
  const base = await (await api(admin.request, 'POST', '/bases', { spaceId, title: 'Base intégrée e2e' })).json() as { page: { id: string }; properties: Prop[] };
  await api(admin.request, 'POST', `/bases/${base.page.id}/rows`, { values: { [base.properties[0]!.id]: 'Ligne A' } });
  const host = await (await api(admin.request, 'POST', '/pages', { spaceId, title: 'Hôte base intégrée', content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Avant' }] }] } })).json() as { id: string };
  await admin.close();

  await loginUi(page, ADMIN.email, ADMIN.password);
  await page.goto(`/p/${host.id}`);
  await page.locator('.prose p').first().click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/base');
  await page.keyboard.press('Enter');
  await page.getByRole('searchbox', { name: 'Rechercher une base' }).fill('Base intégrée e2e');
  await page.getByRole('option', { name: 'Base intégrée e2e' }).click();
  await expect(block(page).getByRole('table', { name: /Lignes de la base Base intégrée e2e/ })).toBeVisible();
  await expect(block(page).getByRole('link', { name: /Base intégrée e2e/ })).toHaveAttribute('href', /\/p\//);

  // Modifier une cellule : la frappe reste dans la cellule, rien n'arrive dans le texte de la page.
  const before = await page.locator('.prose').evaluate((el) => [...el.querySelectorAll(':scope > p')].map((p) => p.textContent).join('|'));
  await block(page).getByRole('button', { name: /Ligne A \(modifier Nom\)/ }).click();
  const field = block(page).getByRole('textbox', { name: 'Nom' });
  await field.fill('Ligne A modifiée');
  await field.press('ControlOrMeta+z'); // annule dans le champ, pas dans la page
  await field.fill('Ligne A modifiée');
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/rows\//.test(r.url()));
  await field.press('Enter');
  await saved;
  await expect(block(page).getByRole('button', { name: /Ligne A modifiée \(modifier Nom\)/ })).toBeVisible();
  const after = await page.locator('.prose').evaluate((el) => [...el.querySelectorAll(':scope > p')].map((p) => p.textContent).join('|'));
  expect(after).toBe(before);
  expect(after).not.toContain('modifiée');
  await expect(block(page)).toHaveCount(1);

  // Nouvelle ligne depuis le bloc, puis panneau latéral : propriétés modifiables sans quitter la page.
  await block(page).locator('.bb-toolbar').getByRole('button', { name: 'Nouvelle ligne' }).click();
  await expect(block(page).locator('tbody tr')).toHaveCount(2);
  await block(page).getByRole('button', { name: 'Ouvrir Ligne A modifiée dans un panneau' }).click();
  const panel = page.getByRole('dialog', { name: 'Ligne A modifiée' });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Ouvrir en pleine page' })).toBeVisible();
  await panel.getByRole('button', { name: /modifier Nom/ }).click();
  await panel.getByRole('textbox', { name: 'Nom' }).fill('Ligne A panneau');
  const saved2 = page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/rows\//.test(r.url()));
  await page.keyboard.press('Enter');
  await saved2;
  await expect(page.getByRole('dialog', { name: 'Ligne A panneau' })).toBeVisible();
  await expect(block(page).getByRole('button', { name: /Ligne A panneau \(modifier Nom\)/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.bb-panel')).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(host.id));

  // Persistance après rechargement (la page garde le bloc, la base garde la valeur).
  const stored = async () => {
    const ctx = await adminContext(browser);
    const p = await (await api(ctx.request, 'GET', `/pages/${host.id}`)).json() as { content: unknown };
    await ctx.close();
    return JSON.stringify(p.content);
  };
  await expect.poll(stored, { timeout: 15_000 }).toContain('"type":"baseBlock"');
  // La saisie faite dans le bloc n'a laissé aucune trace dans le document de la page.
  expect(await stored()).not.toContain('modifiée');
  expect(await stored()).not.toContain('panneau');
  await page.reload();
  await expect(block(page).getByRole('button', { name: /Ligne A panneau \(modifier Nom\)/ })).toBeVisible();
});

test('Kanban intégré : glisser une carte et « Déplacer vers » au clavier, sans déplacer le bloc', async ({ page, browser }) => {
  const b = await kanbanBase(browser, 'Kanban intégré e2e', [['Carte 1', 0], ['Carte 2', 0]]);
  const host = await hostPage(browser, 'Hôte Kanban intégré', b.id, b.kanbanId);
  await page.setViewportSize({ width: 1600, height: 900 });
  await loginUi(page, ADMIN.email, ADMIN.password);
  await page.goto(`/p/${host}`);
  await expect(lane(page, 'À faire').getByText('Carte 1')).toBeVisible();
  // Onglets : la vue Kanban du bloc est active.
  await expect(block(page).getByRole('tab', { name: 'Tableau Kanban' })).toHaveAttribute('aria-selected', 'true');

  const moved = page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/rows\//.test(r.url()));
  await lane(page, 'À faire').getByText('Carte 1').dragTo(lane(page, 'En cours'));
  await moved;
  await expect(lane(page, 'En cours').getByText('Carte 1')).toBeVisible();
  // Le bloc n'a pas bougé : toujours avant le paragraphe, un seul exemplaire.
  await expect(block(page)).toHaveCount(1);
  expect(await page.locator('.prose > *').first().getAttribute('class')).toContain('base-block');

  await lane(page, 'À faire').getByRole('button', { name: /Actions de la carte Carte 2/ }).focus();
  await page.keyboard.press('Enter');
  const moved2 = page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/rows\//.test(r.url()));
  await page.getByRole('menuitem', { name: 'Terminé' }).press('Enter');
  await moved2;
  await expect(lane(page, 'Terminé').getByText('Carte 2')).toBeVisible();

  // Changer d'onglet est local : le document de la page n'est pas modifié.
  await block(page).getByRole('tab', { name: /(Vue|Tableau$)/ }).first().click();
  await expect(block(page).locator('table.bt-table')).toBeVisible();

  await page.reload();
  await expect(lane(page, 'En cours').getByText('Carte 1')).toBeVisible();
  await expect(lane(page, 'Terminé').getByText('Carte 2')).toBeVisible();
  const admin = await adminContext(browser);
  const stored = await (await api(admin.request, 'GET', `/pages/${host}`)).json() as { content: { content: { type: string; attrs?: { view?: string } }[] } };
  await admin.close();
  expect(stored.content.content[0]!.attrs?.view).toBe(b.kanbanId);
});

test('bloc base : un lecteur ne voit aucun contrôle de modification', async ({ browser }) => {
  const b = await kanbanBase(browser, 'Kanban lecteur e2e', [['Carte lue', 0]]);
  const host = await hostPage(browser, 'Hôte lecteur bloc', b.id, null);
  const admin = await adminContext(browser);
  await createLocalUser(admin.request, 'bloc.reader@e2e.test', 'Lecteur bloc', 'reader');
  await admin.close();
  const ctx = await sessionContext(browser, 'bloc.reader@e2e.test', PASSWORD);
  const page = await ctx.newPage();
  await page.goto(`/p/${host}`);
  await expect(block(page).getByText('Carte lue')).toBeVisible();
  await expect(block(page).getByText('Lecture seule')).toBeVisible();
  await expect(block(page).getByRole('button', { name: 'Nouvelle ligne' })).toHaveCount(0);
  await expect(block(page).getByRole('button', { name: /modifier/ })).toHaveCount(0);
  await expect(block(page).getByRole('button', { name: 'Supprimer la ligne' })).toHaveCount(0);
  await block(page).getByRole('tab', { name: 'Tableau Kanban' }).click();
  await expect(block(page).locator('li.bt-card')).toHaveCount(1);
  await expect(block(page).getByRole('button', { name: /Actions de la carte/ })).toHaveCount(0);
  await expect(block(page).getByRole('button', { name: /Nouvelle carte/ })).toHaveCount(0);
  await expect(block(page).locator('li.bt-card[draggable="true"]')).toHaveCount(0);
  await ctx.close();
});

test('« Propriétés des cartes » choisies en pleine page s’appliquent au bloc', async ({ page, browser }) => {
  const b = await kanbanBase(browser, 'Cartes choisies e2e', [['Carte champs', 0]], [{ name: 'Lieu', type: 'text' }, { name: 'Coût', type: 'number' }]);
  const admin = await adminContext(browser);
  const detail = await (await api(admin.request, 'GET', `/bases/${b.id}`)).json() as { rows: { id: string }[] };
  await api(admin.request, 'PATCH', `/bases/${b.id}/rows/${detail.rows[0]!.id}`, { values: { [b.more[0]!.id]: 'Atelier', [b.more[1]!.id]: 42 } });
  await admin.close();
  const host = await hostPage(browser, 'Hôte cartes choisies', b.id, b.kanbanId);
  await page.setViewportSize({ width: 1500, height: 900 });
  await loginUi(page, ADMIN.email, ADMIN.password);

  // Par défaut : les trois premières colonnes visibles (Lieu et Coût).
  await page.goto(`/p/${host}`);
  await expect(block(page).locator('li.bt-card')).toContainText('Lieu : Atelier');
  await expect(block(page).locator('li.bt-card')).toContainText('Coût : 42');

  await page.goto(`/p/${b.id}`);
  await page.getByRole('tab', { name: 'Tableau Kanban' }).click();
  await page.getByRole('button', { name: /Propriétés des cartes/ }).click();
  const group = page.getByRole('group', { name: 'Propriétés des cartes' });
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/views\//.test(r.url()));
  await group.getByLabel('Lieu').uncheck();
  await saved;
  await page.keyboard.press('Escape');
  await expect(page.locator('li.bt-card')).not.toContainText('Lieu');

  await page.goto(`/p/${host}`);
  await expect(block(page).locator('li.bt-card')).toContainText('Coût : 42');
  await expect(block(page).locator('li.bt-card')).not.toContainText('Lieu');
});

test('bloc base à 375 px : la page ne défile pas en largeur', async ({ browser }) => {
  const b = await kanbanBase(browser, 'Kanban étroit e2e', [['Carte étroite', 0], ['Autre carte', 1]]);
  const host = await hostPage(browser, 'Hôte étroit', b.id, b.kanbanId);
  const ctx = await sessionContext(browser, ADMIN.email, ADMIN.password);
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto(`/p/${host}`);
  await expect(block(page).getByText('Carte étroite')).toBeVisible();
  const overflow = await page.evaluate(() => {
    const sc = document.querySelector('.scroller');
    return { doc: document.documentElement.scrollWidth - window.innerWidth, scroller: sc ? sc.scrollWidth - sc.clientWidth : 0 };
  });
  expect(overflow.doc).toBeLessThanOrEqual(0);
  expect(overflow.scroller).toBeLessThanOrEqual(0);
  // Le défilement interne du bloc, lui, est permis.
  const box = await block(page).boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(375);
  await ctx.close();
});

test('deux blocs de la même base restent cohérents', async ({ page, browser }) => {
  const b = await kanbanBase(browser, 'Base double e2e', [['Carte double', 0]]);
  const spaceId = await publicSpace(browser);
  const admin = await adminContext(browser);
  const content = { type: 'doc', content: [
    { type: 'baseBlock', attrs: { id: b.id, view: null } }, { type: 'paragraph', content: [{ type: 'text', text: 'entre' }] },
    { type: 'baseBlock', attrs: { id: b.id, view: null } }, { type: 'paragraph' }] };
  const host = await (await api(admin.request, 'POST', '/pages', { spaceId, title: 'Hôte double', content })).json() as { id: string };
  await admin.close();
  await loginUi(page, ADMIN.email, ADMIN.password);
  await page.goto(`/p/${host.id}`);
  await expect(block(page)).toHaveCount(2);
  await block(page).first().getByRole('button', { name: /Carte double \(modifier Nom\)/ }).click();
  await block(page).first().getByRole('textbox', { name: 'Nom' }).fill('Carte renommée');
  await page.keyboard.press('Enter');
  await expect(block(page).nth(1).getByRole('button', { name: /Carte renommée \(modifier Nom\)/ })).toBeVisible({ timeout: 10_000 });
});
