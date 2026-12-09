/** Tiny semver helpers for mod compatibility (">=1.2.0", "^1.2.0", "~1.2.0", "1.2.x", "*", "1.2.3"). */

export function parseVersion(v: string): [number, number, number] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a), pb = parseVersion(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i]! - pb[i]!;
  return 0;
}

export function satisfies(version: string, range: string): boolean {
  const r = range.trim();
  if (r === '*' || r === '') return true;
  const v = parseVersion(version);
  if (!v) return false;
  if (r.includes(' ')) return r.split(/\s+/).every((part) => satisfies(version, part));
  if (r.startsWith('>=')) return compareVersions(version, r.slice(2)) >= 0;
  if (r.startsWith('<=')) return compareVersions(version, r.slice(2)) <= 0;
  if (r.startsWith('>')) return compareVersions(version, r.slice(1)) > 0;
  if (r.startsWith('<')) return compareVersions(version, r.slice(1)) < 0;
  if (r.startsWith('^')) {
    const b = parseVersion(r.slice(1));
    if (!b) return false;
    if (v[0] !== b[0]) return false;
    return compareVersions(version, r.slice(1)) >= 0;
  }
  if (r.startsWith('~')) {
    const b = parseVersion(r.slice(1));
    if (!b) return false;
    return v[0] === b[0] && v[1] === b[1] && v[2] >= b[2];
  }
  const parts = r.split('.');
  if (parts.length === 3 && parts.some((p) => p === 'x' || p === '*')) {
    return parts.every((p, i) => p === 'x' || p === '*' || Number(p) === v[i]);
  }
  return compareVersions(version, r) === 0;
}
