import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { handleApi, json } from './api.mjs';
import { memoryQuota } from './quota.mjs';

const root = new URL('../', import.meta.url);
const types = { html: 'text/html', js: 'text/javascript', json: 'application/json' };
const host = '127.0.0.1';

export function stagingServer({ apiKey = process.env.GEMINI_API_KEY, fetcher = fetch } = {}) {
    const takeQuota = memoryQuota();
    return createServer(async (incoming, outgoing) => {
        const port = outgoing.socket.localPort;
        const origin = `http://${host}:${port}`;
        if (incoming.headers.host !== `${host}:${port}`) {
            incoming.resume();
            outgoing.writeHead(403).end();
            return;
        }
        const url = new URL(origin + (incoming.url.startsWith('/') ? incoming.url : '/'));
        const path = url.pathname === '/' ? '/index.html' : url.pathname;
        let response;
        try {
            if (path.startsWith('/api/')) {
                const hasBody = !['GET', 'HEAD'].includes(incoming.method);
                const request = new Request(url, {
                    method: incoming.method,
                    headers: incoming.headers,
                    ...(hasBody ? { body: Readable.toWeb(incoming), duplex: 'half' } : {})
                });
                response = await handleApi(request, { apiKey, takeQuota, fetcher });
            } else if (!['GET', 'HEAD'].includes(incoming.method)) {
                response = json({ error: 'Use GET.' }, 405, { Allow: 'GET, HEAD' });
            } else if (!['/debug_key.html', '/js/config.js'].includes(path) &&
                /^\/(?:[A-Za-z][\w-]*\.html|js\/[a-z][\w.-]*\.js|data\/[\w-]+\.json)$/.test(path)) {
                const content = await readFile(new URL(path.slice(1), root));
                const type = types[path.split('.').at(-1)];
                response = new Response(content, { headers: {
                    'Content-Type': `${type}; charset=utf-8`,
                    'Cache-Control': 'no-store',
                    'Referrer-Policy': 'no-referrer',
                    'X-Content-Type-Options': 'nosniff'
                } });
            } else {
                response = json({ error: 'Page not found.' }, 404);
            }
        } catch (error) {
            response = error.code === 'ENOENT'
                ? json({ error: 'Page not found.' }, 404)
                : json({ error: 'The staging server could not complete this request.' }, 500);
        }
        outgoing.writeHead(response.status, Object.fromEntries(response.headers));
        if (incoming.method === 'HEAD' || !response.body) outgoing.end();
        else Readable.fromWeb(response.body).pipe(outgoing);
    });
}


if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const port = Number(process.env.MEDCON_PORT || 4178);
    stagingServer().listen(port, host, () => {
        console.log(`MedCon staging at http://${host}:${port}/`);
        console.log(process.env.GEMINI_API_KEY ? 'Gemini credential configured.' : 'Waiting for a Gemini credential.');
    });
}
