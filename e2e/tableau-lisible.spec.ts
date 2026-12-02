// Tableau lisible : largeur de colonne réglable (glisser, clavier), retour à la ligne par colonne enregistrés dans la vue,
// saisie de texte sur plusieurs lignes, actions secondaires dans « Plus », téléphone (375 px), accessibilité.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { ADMIN } from './accounts';
import { adminContext, api, loginUi } from './helpers';

test.use({ reducedMotion: 'reduce' });

const LONG = 'Relance du fournisseur faite, en attente du devis signé avant de lancer la commande des pièces de rechange.';
type Base = { page: { id: string }; properties: { id: string }[]; rows: { id: string; values: Record<string, unknown> }[] };

/** Base « Nom » + « Où j'en suis » (texte long), deux lignes. */
async function makeBase(browser: Browser, title: string) {
  const admin = await adminContext(browser);
  const spaces = (await (await api(admin.request, 'GET', '/spaces')).json()) as { id: string; visibility: string }[];
  const spaceId = spaces.find((s) => s.visibility === 'public')!.id;
  const base = (await (await api(admin.request, 'POST', '/bases', { spaceId, title })).json()) as Base;
  const id = base.page.id;
  const nameId = base.properties[0]!.id;
  const prop = (await (await api(admin.request, 'POST', `/bases/${id}/properties`, { name: 'Où j’en suis', type: 'text' })).json()) as { id: string };
  await api(admin.request, 'POST', `/bases/${id}/rows`, { values: { [nameId]: 'Commande', [prop.id]: LONG } });
  await api(admin.request, 'POST', `/bases/${id}/rows`, { values: { [nameId]: 'Livraison', [prop.id]: 'Court' } });
  const read = async () => (await (await api(admin.request, 'GET', `/bases/${id}`)).json()) as Base & { views: { config: Record<string, unknown> }[] };
  return { admin, id, propId: prop.id, read };
}

const thWidth = (page: Page) => page.getByRole('columnheader', { name: /Où j’en suis/ }).evaluate((el) => Math.round(el.getBoundingClientRect().width));

test('largeur, retour à la ligne, saisie multiligne et menu « Plus »', async ({ page, browser }) => {
  const { admin, id, propId, read } = await makeBase(browser, 'Base lisible e2e');
  await loginUi(page, ADMIN.email, ADMIN.password);
  await page.goto(`/p/${id}`);
  await expect(page.locator('tbody tr')).toHaveCount(2);

  // Barre d'outils : Filtrer, Trier et Nouvelle ligne visibles ; le reste dans « Plus ».
  const tools = page.locator('.bt-tools');
  await expect(tools.getByRole('button', { name: /^Filtrer/ })).toBeVisible();
  await expect(tools.getByRole('button', { name: /^Trier/ })).toBeVisible();
  await expect(tools.getByRole('button', { name: 'Nouvelle ligne' })).toBeVisible();
  await expect(tools.getByRole('button', { name: 'Automatisations' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Plus d’actions' }).click();
  for (const name of ['Colonnes', 'Exporter en CSV', 'Automatisations', 'Formulaires', 'Réglages de la base']) {
    await expect(page.getByRole('menuitem', { name })).toBeVisible();
  }
  await expect(page.getByRole('menuitem', { name: /^Filtrer/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  // « Nouvelle ligne » aussi en bas du tableau.
  await expect(page.locator('.bt-foot').getByRole('button', { name: 'Nouvelle ligne' })).toBeVisible();

  // Infobulle : le texte complet au survol.
  const cell = page.locator('tbody tr').first().locator(`.bt-cell-btn[data-prop="${propId}"]`);
  await expect(cell).toHaveAttribute('title', LONG);

  // Glisser le bord de l'en-tête : la colonne s'élargit.
  const handle = page.getByRole('separator', { name: 'Largeur de la colonne Où j’en suis' });
  const before = await thWidth(page);
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 100, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => thWidth(page)).toBeGreaterThanOrEqual(before + 90);
  // Clavier : flèche droite, 20 px de plus.
  const dragged = await thWidth(page);
  await handle.focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => thWidth(page)).toBe(dragged + 20);
  await expect(handle).toBeFocused();

  // Retour à la ligne depuis le menu de la colonne.
  await page.getByRole('button', { name: /^Où j’en suis/ }).click();
  await page.getByRole('menuitem', { name: 'Retour à la ligne' }).click();
  await expect(page.locator(`tbody tr:first-child td.bt-wrapped`)).toHaveCount(1);
  await expect.poll(async () => (await read()).views[0]!.config).toMatchObject({ widths: { [propId]: dragged + 20 }, wrap: [propId] });

  // Après rechargement : largeur et retour à la ligne conservés.
  await page.reload();
  await expect(page.locator('tbody tr')).toHaveCount(2);
  await expect(page.locator('tbody tr:first-child td.bt-wrapped')).toHaveCount(1);
  expect(await thWidth(page)).toBe(dragged + 20);

  // Saisie sur plusieurs lignes : Maj+Entrée passe à la ligne, Entrée valide.
  await cell.click();
  const area = page.getByRole('textbox', { name: /^Où j’en suis/ });
  await expect(area).toBeVisible();
  await expect(area).toHaveValue(LONG);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Ligne un');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('Ligne deux');
  await page.keyboard.press('Enter');
  await expect(area).toHaveCount(0);
  await expect.poll(async () => (await read()).rows.find((r) => r.values[propId] !== 'Court')?.values[propId]).toBe('Ligne un\nLigne deux');
  // Échap annule.
  await page.locator('tbody tr').first().locator(`.bt-cell-btn[data-prop="${propId}"]`).click();
  await page.keyboard.type(' perdu');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('textbox', { name: /^Où j’en suis/ })).toHaveCount(0);
  await page.waitForTimeout(300);
  expect((await read()).rows.some((r) => String(r.values[propId]).includes('perdu'))).toBe(false);

  const result = await new AxeBuilder({ page }).include('.bt-toolbar').include('.bt-frame').withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(result.violations.map((v) => `${v.id} : ${v.nodes.map((n) => n.target.join(' ')).join(' ; ')}`)).toEqual([]);
  await admin.close();
});

test.describe('tableau sur téléphone (375 px)', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test('pas de débordement, tout dans « Plus »', async ({ page, browser }) => {
    const { admin, id } = await makeBase(browser, 'Base lisible mobile e2e');
    await loginUi(page, ADMIN.email, ADMIN.password);
    await page.goto(`/p/${id}`);
    await expect(page.locator('tbody tr')).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await expect(page.locator('.bt-tools').getByRole('button', { name: /^Filtrer/ })).toBeHidden();
    await page.getByRole('button', { name: 'Plus d’actions' }).click();
    for (const name of ['Filtrer', 'Trier', 'Automatisations']) await expect(page.getByRole('menuitem', { name })).toBeVisible();
    await admin.close();
  });
});
