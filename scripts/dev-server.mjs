import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rootDirectory = path.join(projectRoot, 'dist');
const port = Number(process.env.PORT ?? 4173);
const contentTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
]);

async function serve(request, response) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  const requestPath = new URL(request.url ?? '/', 'http://localhost').pathname;
  const relativePath = path.posix.normalize(decodeURIComponent(requestPath)).replace(/^\/+/, '');
  const filePath = path.resolve(rootDirectory, relativePath || 'index.html');
  if (filePath !== rootDirectory && !filePath.startsWith(rootDirectory + path.sep)) {
    response.writeHead(403).end();
    return;
  }
  try {
    const fileInfo = await stat(filePath);
    if (!fileInfo.isFile()) {
      response.writeHead(404).end();
      return;
    }
    const body = request.method === 'HEAD' ? undefined : await readFile(filePath);
    response.writeHead(200, {
      'Content-Type': contentTypes.get(path.extname(filePath)) ?? 'application/octet-stream',
      'Content-Length': fileInfo.size,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    }).end(body);
  } catch {
    response.writeHead(404).end();
  }
}

const server = createServer((request, response) => {
  serve(request, response).catch(() => response.writeHead(500).end());
});

server.listen(port, '127.0.0.1', () => {
  process.stdout.write('Local platform: http://127.0.0.1:' + port + '\n');
});
