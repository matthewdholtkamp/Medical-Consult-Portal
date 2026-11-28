import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const destination = process.argv[2];
const portalUrl = process.env.MEDCON_PORTAL_ORIGIN ?? '';
const origin = URL.canParse(portalUrl) ? new URL(portalUrl) : null;
if (!destination || origin?.protocol !== 'https:' || origin.href !== origin.origin + '/') {
    throw new Error('Set MEDCON_PORTAL_ORIGIN to the approved HTTPS portal origin before deploying Pages.');
}
await mkdir(destination, { recursive: true });
for (const name of await readdir(root)) {
    if (!/^[a-z][\w-]*\.html$/i.test(name) || name === 'debug_key.html') continue;
    const url = new URL(name === 'index.html' ? '/' : name, origin).href;
    const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Open MedCon</title>
<p><a href="${url}">Continue to the MedCon portal</a></p>
<script>location.replace(${JSON.stringify(url)} + location.search + location.hash)</script>
</html>
`;
    await writeFile(join(destination, name), html);
}
