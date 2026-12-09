import { loadGameContent } from '../src/sim/content/coreMod';
const { db, report } = loadGameContent();
const counts = Object.fromEntries(Object.entries(db.maps).map(([k, m]) => [k, m.size]));
console.log('Loaded mods:', report.loaded.map((m) => `${m.id}@${m.version}`).join(', '));
console.log('Counts:', counts);
if (report.rejected.length) {
  console.error('Rejected:', JSON.stringify(report.rejected, null, 2));
  process.exit(1);
}
