import { loadGameContent } from '../src/sim/content/coreMod';
const { db, report } = loadGameContent();
const counts = Object.fromEntries(Object.entries(db.maps).map(([k, m]) => [k, m.size]));
console.log('Loaded mods:', report.loaded.map((m) => `${m.id}@${m.version}`).join(', '));
console.log('Counts:', counts);
if (report.rejected.length) {
  console.error('Rejected:', JSON.stringify(report.rejected, null, 2));
  process.exit(1);
}

// Example mods ship with the game (the mods screen installs them): each must load cleanly on core.
import { readdirSync, readFileSync } from 'node:fs';
import { parseModPack, tryMod } from '../src/sim/content/modfile';
let bad = false;
for (const f of readdirSync(new URL('../content/examples/', import.meta.url)).filter((n) => n.endsWith('.json'))) {
  const r = parseModPack(readFileSync(new URL(`../content/examples/${f}`, import.meta.url), 'utf8'));
  const errs = 'error' in r ? [r.error] : tryMod(r.pack, []);
  console.log(`Example mod ${f}: ${errs.length ? 'REJECTED' : 'ok'}`);
  if (errs.length) {
    console.error(errs.join('\n'));
    bad = true;
  }
}
if (bad) process.exit(1);
