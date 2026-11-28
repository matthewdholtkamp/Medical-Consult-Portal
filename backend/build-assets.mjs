import { copyFile, mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const destination = process.argv[2] ?? join(root, '.medcon-assets');
await mkdir(destination, { recursive: true });
for (const directory of ['', 'js', 'data']) {
    await mkdir(join(destination, directory), { recursive: true });
    for (const file of await readdir(join(root, directory), { withFileTypes: true })) {
        if (!file.isFile()) continue;
        const name = file.name;
        const allowed = directory === '' ? /^[a-z][\w-]*\.html$/i.test(name) && name !== 'debug_key.html'
            : directory === 'js' ? /^[a-z][\w.-]*\.js$/.test(name) && name !== 'config.js'
            : /^[a-z][\w-]*\.json$/.test(name);
        if (allowed) await copyFile(join(root, directory, name), join(destination, directory, name));
    }
}
