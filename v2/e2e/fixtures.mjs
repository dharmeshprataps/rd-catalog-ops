import {test as base, expect} from '@playwright/test';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {localRuntime} from '../dev/runtime.mjs';
import {createCatalogueServer} from '../dev/http.mjs';

export {expect};
export const test = base.extend({
  catalogue: async ({}, use) => {
    const directory = await mkdtemp(join(tmpdir(), 'rd-playwright-'));
    const runtime = await localRuntime(directory);
    const server = createCatalogueServer(runtime);
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const origin = 'http://localhost:' + server.address().port;
      const account = async role => {
        const credentials = {email: role + '@example.test', password: randomUUID()};
        const response = await fetch(origin + '/api/v2/auth/signup', {
          method: 'POST', headers: {origin, 'content-type': 'application/json'},
          body: JSON.stringify({...credentials, shopName: 'Fixture boutique', slug: role + '-boutique'})
        });
        expect(response.status).toBe(201);
        return {...await response.json(), credentials};
      };
      await use({runtime, origin, account});
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      runtime.close();
      await rm(directory, {recursive: true, force: true});
    }
  },
  baseURL: async ({catalogue}, use) => use(catalogue.origin),
  localOnly: [async ({context, catalogue}, use) => {
    const external = [], pageErrors = [];
    context.on('page', page => page.on('pageerror', error => pageErrors.push(error.message)));
    await context.route(/^https?:/, route => {
      const url = new URL(route.request().url());
      if (url.origin === catalogue.origin) return route.continue();
      external.push(url.origin);
      return route.abort();
    });
    await use();
    expect(external).toEqual([]);
    expect(pageErrors).toEqual([]);
  }, {auto: true}]
});

export async function signIn(page, account, shop = account.shop, view = 'collection') {
  const destination = '/v2/seller/' + shop.slug + '?view=' + view;
  await page.goto(destination);
  await page.locator('#auth-form [name=email]').fill(account.credentials.email);
  await page.locator('#auth-form [name=password]').fill(account.credentials.password);
  await page.locator('#auth-submit').click();
  await expect(page.locator('#auth-form')).toHaveCount(0);
  await page.goto(destination);
}
