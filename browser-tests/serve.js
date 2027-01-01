// A plain static server for the repo root, mounted at /squawkbox/ like GitHub Pages.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

const root = process.env.SITE_ROOT ? new URL(`file:///${process.env.SITE_ROOT}/`) : new URL('../', import.meta.url);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wav': 'audio/wav', '.png': 'image/png', '.svg': 'image/svg+xml' };

createServer(async (request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost');
  const file = new URL('.' + pathname.replace(/^\/squawkbox/, '').replace(/\/$/, '/index.html'), root);
  try {
    if (!pathname.startsWith('/squawkbox/') || !file.href.startsWith(root.href)) throw Error();
    const body = await readFile(file);
    response.writeHead(200, { 'content-type': types[extname(file.pathname)] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(body);
  } catch {
    response.writeHead(404).end();
  }
}).listen(Number(process.env.PORT ?? 4173));
