import { expect, type Browser, type Page, test } from '@playwright/test';
import { adminContext, api, loginUi } from './helpers';
import { ADMIN } from './accounts';

// Ordre manuel : cartes du Kanban (dépôt précis, « Monter » / « Descendre ») et lignes du tableau (poignée, clavier) ; rien avec un tri.

type Prop = { id: string; name: string; options: { id: string; name: string }[] };

async function base(browser: Browser, title: string) {
  const admin = await adminContext(browser);
  const spaces = (await (await api(admin.request, 'GET', '/spaces')).json()) as { id: string; visibility: string }[];
  const spaceId = spaces.find((s) => s.visibility === 'public')!.id;
  const b = await (await api(admin.request, 'POST', '/bases', { spaceId, title })).json() as { page: { id: string }; properties: Prop[] };
  const status = await (await api(admin.request, 'POST', `/bases/${b.page.id}/properties`, { name: 'Statut', type: 'status' })).json() as Prop;
  for (const [name, o] of [['Un', 0], ['Deux', 0], ['Trois', 0], ['Quatre', 1]] as const) {
    await api(admin.request, 'POST', `/bases/${b.page.id}/rows`, { values: { [b.properties[0]!.id]: name, [status.id]: status.options[o]!.id } });
  }
  const viewId = ((await (await api(admin.request, 'GET', `/bases/${b.page.id}`)).json()) as { views: { id: string }[] }).views[0]!.id;
  await admin.close();
  return { id: b.page.id, status, viewId, title: b.properties[0]!.id };
}

async function order(browser: Browser, id: string, titleId: string) {
  const admin = await adminContext(browser);
  const rows = ((await (await api(admin.request, 'GET', `/bases/${id}`)).json()) as { rows: { values: Record<string, string> }[] }).rows;
  await admin.close();
  return rows.map((r) => r.values[titleId]);
}

async function setView(browser: Browser, id: string, viewId: string, config: object) {
  const admin = await adminContext(browser);
  await api(admin.request, 'PATCH', `/bases/${id}/views/${viewId}`, { config: { sort: [], filters: [], hidden: [], ...config } });
  await admin.close();
}

const rowMenu = (page: Page, name: string) => page.getByRole('button', { name: `Actions de la ligne ${name}` });

test('tableau : « Monter » / « Descendre » au clavier, poignée à glisser, rien avec un tri', async ({ page, browser }) => {
  const b = await base(browser, 'Ordre tableau');
  await loginUi(page, ADMIN.email, ADMIN.password);
  await page.goto(`/p/${b.id}`);
  await rowMenu(page, 'Trois').click();
  await page.getByRole('menuitem', { name: 'Monter' }).click();
  await expect.poll(() => order(browser, b.id, b.title)).toEqual(['Un', 'Trois', 'Deux', 'Quatre']);
  await expect(rowMenu(page, 'Trois')).toBeFocused();
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: 'Descendre' }).click();
  await expect.poll(() => order(browser, b.id, b.title)).toEqual(['Un', 'Deux', 'Trois', 'Quatre']);
  // Poignée : déposer « Quatre » au-dessus de « Un ».
  const handle = page.locator('tr[data-row]').filter({ hasText: 'Quatre' }).locator('.bt-row-drag');
  const first = page.locator('tr[data-row]').filter({ hasText: 'Un' }).first();
  await handle.dragTo(first, { targetPosition: { x: 20, y: 3 } });
  await expect.poll(() => order(browser, b.id, b.title)).toEqual(['Quatre', 'Un', 'Deux', 'Trois']);
  // Avec un tri : ni poignée, ni « Monter ».
  await setView(browser, b.id, b.viewId, { type: 'table', sort: [{ propertyId: b.title, dir: 'asc' }] });
  await page.reload();
  await expect(page.locator('.bt-row-drag')).toHaveCount(0);
  await rowMenu(page, 'Un').click();
  await expect(page.getByRole('menuitem', { name: 'Monter' })).toHaveCount(0);
});

test('Kanban : dépôt précis dans une autre colonne en une requête, « Monter » au clavier', async ({ page, browser }) => {
  const b = await base(browser, 'Ordre kanban');
  await setView(browser, b.id, b.viewId, { type: 'kanban', groupBy: b.status.id });
  await loginUi(page, ADMIN.email, ADMIN.password);
  await page.goto(`/p/${b.id}`);
  const cardOf = (name: string) => page.locator('li.bt-card').filter({ hasText: name });
  await page.getByRole('button', { name: 'Actions de la carte Deux' }).click();
  await page.getByRole('menuitem', { name: 'Monter' }).click();
  await expect.poll(() => order(browser, b.id, b.title)).toEqual(['Deux', 'Un', 'Trois', 'Quatre']);
  await expect(page.getByRole('button', { name: 'Actions de la carte Deux' })).toBeFocused();
  // « Un » déposée sous « Quatre », dans la colonne « En cours » : un seul PATCH, avec la colonne et la place.
  const patches: string[] = [];
  page.on('request', (r) => { if (r.method() === 'PATCH' && r.url().includes('/rows/')) patches.push(r.postData() ?? ''); });
  const quatre = (await cardOf('Quatre').boundingBox())!;
  await cardOf('Un').dragTo(cardOf('Quatre'), { targetPosition: { x: 20, y: quatre.height - 3 } });
  await expect.poll(() => order(browser, b.id, b.title)).toEqual(['Deux', 'Trois', 'Quatre', 'Un']);
  await expect(page.locator('.bt-lane').filter({ has: page.getByText('En cours', { exact: true }) }).locator('li.bt-card').last()).toContainText('Un');
  expect(patches).toHaveLength(1);
  expect(JSON.parse(patches[0]!)).toMatchObject({ values: { [b.status.id]: b.status.options[1]!.id } });
  expect(JSON.parse(patches[0]!).after).toBeTruthy();
});
