import { readFile, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const local = process.argv.includes('--local');
const config = JSON.parse(await readFile(new URL('wrangler.jsonc', root), 'utf8'));
let archive;
try {
  const history = JSON.parse(await readFile(new URL(local ? 'wrangler.history.jsonc' : 'wrangler.history.local.jsonc', root), 'utf8'));
  archive = history.d1_databases.find(({ binding }) => binding === 'HISTORY');
  if (!archive || (!local && (!archive.database_id || /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(archive.database_id)))) {
    throw new Error('Missing D1 database ID');
  }
} catch {
  console.error('Set the HISTORY database ID in wrangler.history.local.jsonc before starting the history preview.');
  process.exit(1);
}

await writeFile(new URL('wrangler.playback.local.jsonc', root), JSON.stringify({
  ...config,
  workers_dev: false,
  preview_urls: false,
  vars: { ...config.vars, HISTORY_PLAYBACK_PUBLIC: 'false' },
  d1_databases: [{ ...archive, remote: !local }],
}, null, 2) + '\n');
