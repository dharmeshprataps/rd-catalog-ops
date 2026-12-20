import {createServer} from 'node:http';
import {readFile, realpath} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {shopShellPath} from '../shared/shop-address.mjs';
import {handleV2} from '../server/app.mjs';

const web = fileURLToPath(new URL('../web/', import.meta.url));

export function createCatalogueServer(runtime) {
  const server = createServer(async (req, res) => {
    try {
      const {port} = server.address();
      if (![`localhost:${port}`, `127.0.0.1:${port}`].includes(req.headers.host)) {
        res.writeHead(403).end('Use the local preview address');
        return;
      }
      const url = new URL(req.url, 'http://' + req.headers.host);
      let response;
      if (url.pathname.startsWith('/api/v2/')) {
        const chunks = [];
        let length = 0;
        for await (const chunk of req) {
          length += chunk.length;
          if (length > 26 * 1024 * 1024) {
            res.writeHead(413).end('Upload too large');
            return;
          }
          chunks.push(chunk);
        }
        const request = new Request(url, {
          method: req.method, headers: req.headers,
          body: ['GET','HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks, length)
        });
        response = await handleV2(request, runtime);
      } else if (url.pathname.startsWith('/v2/assets/')) {
        const name = url.pathname.slice('/v2/assets/'.length);
        if (!/^[a-zA-Z0-9._/-]+$/.test(name) || name.split('/').includes('..')) {
          res.writeHead(404).end();
          return;
        }
        const file = path.join(web, name);
        if (await realpath(file) !== file) throw Error('Invalid asset path');
        const type = name.endsWith('.mjs') ? 'text/javascript; charset=utf-8'
          : name.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/octet-stream';
        response = new Response(await readFile(file), {headers: {'content-type': type, 'cache-control': 'no-store'}});
      } else if (url.pathname === '/v2/shared/shop-address.mjs') {
        response = new Response(await readFile(new URL('../shared/shop-address.mjs', import.meta.url)), {
          headers: {'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store'}
        });
      } else if (shopShellPath(url.pathname)) {
        response = new Response(await readFile(path.join(web, 'index.html')), {
          headers: {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store'}
        });
      } else {
        response = new Response('Not found', {status: 404});
      }
      const headers = Object.fromEntries([...response.headers].filter(([key]) => key !== 'set-cookie'));
      const cookies = response.headers.getSetCookie();
      if (cookies.length) headers['set-cookie'] = cookies;
      res.writeHead(response.status, headers);
      res.end(req.method === 'HEAD' ? undefined : Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      res.writeHead(error.code === 'ENOENT' ? 404 : 500, {'content-type': 'application/json'});
      res.end(JSON.stringify({error: {code: 'local_server_error', message: 'The local request could not complete.'}}));
      console.error(error.stack);
    }
  });
  return server;
}
