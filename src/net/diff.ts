/**
 * Structural diff and patch for the JSON game state, used to send a running world to multiplayer
 * clients. `diff(prev, next)` lists the smallest changes that turn `prev` into `next`; `apply`
 * replays them on another copy. Values in the operations are deep copies, so a patch can be kept
 * (the server applies it to its own copy of what clients have) while the live state moves on.
 *
 * Operations (arrays, to keep the wire small):
 *   [0, path, value]   set the value at path (creates missing keys)
 *   [1, path]          delete the key at path
 *   [2, path, items]   append items to the array at path
 *   [3, path, length]  cut the array at path to length
 */
export type Path = Array<string | number>;
export type Op = [0, Path, unknown] | [1, Path] | [2, Path, unknown[]] | [3, Path, number];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A number as the wire carries it when rounding (thousandths; whole numbers stay as they are). */
export function roundNum(v: number): number {
  return Number.isInteger(v) || !Number.isFinite(v) ? v : Math.round(v * 1000) / 1000 || 0;
}

/** A deep copy of a JSON value (no cycles, no class instances); `round` rounds fractions to thousandths. */
export function copy<T>(v: T, round = false): T {
  if (typeof v !== 'object' || v === null) return (round && typeof v === 'number' ? roundNum(v) : v) as T;
  if (Array.isArray(v)) return v.map((x) => copy(x, round)) as T;
  const out: Record<string, unknown> = {};
  for (const k in v) {
    const x = (v as Record<string, unknown>)[k];
    if (x !== undefined) out[k] = copy(x, round);
  }
  return out as T;
}

/**
 * Changes that turn `a` into `b`, appended to `out`. With `round`, fractions in `b` are compared
 * and sent rounded to thousandths, so a copy kept from these operations (the host's shadow) only
 * moves when a value changes visibly, and tiny drifts (1e-17 velocities) send nothing.
 */
export function diff(a: unknown, b: unknown, path: Path = [], out: Op[] = [], round = false): Op[] {
  if (round && typeof b === 'number') b = roundNum(b);
  if (a === b) return out;
  if (Array.isArray(a) && Array.isArray(b)) {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
      if (a[i] !== b[i]) diff(a[i], b[i], [...path, i], out, round);
    }
    if (b.length > a.length) out.push([2, path, b.slice(a.length).map((x) => copy(x, round))]);
    else if (b.length < a.length) out.push([3, path, b.length]);
    return out;
  }
  if (isObj(a) && isObj(b)) {
    for (const k in a) {
      if (a[k] === undefined) continue;
      if (!(k in b) || b[k] === undefined) out.push([1, [...path, k]]);
    }
    for (const k in b) {
      const bv = b[k];
      if (bv === undefined) continue;
      const av = a[k];
      if (av === bv) continue;
      if (av === undefined) out.push([0, [...path, k], copy(bv, round)]);
      else diff(av, bv, [...path, k], out, round);
    }
    return out;
  }
  // Different types, or different primitive values (NaN stays NaN).
  if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) return out;
  out.push([0, path, copy(b, round)]);
  return out;
}

/**
 * Apply operations to `root` in place. A path of length 0 cannot be set here (the root object is
 * shared with the rest of the program); `apply` returns the top-level keys it touched.
 */
export function apply(root: Record<string, unknown>, ops: Op[]): Set<string> {
  const touched = new Set<string>();
  for (const op of ops) {
    const path = op[1];
    if (path.length === 0) {
      if (op[0] === 0 && isObj(op[2])) {
        // Replace the whole root's contents (keep the object identity).
        for (const k of Object.keys(root)) if (!(k in (op[2] as object))) delete root[k];
        Object.assign(root, op[2]);
        for (const k of Object.keys(root)) touched.add(k);
      }
      continue;
    }
    touched.add(String(path[0]));
    let parent: unknown = root;
    for (let i = 0; i < path.length - 1; i++) {
      const k = path[i]!;
      let next = (parent as Record<string | number, unknown>)[k];
      if (typeof next !== 'object' || next === null) {
        next = typeof path[i + 1] === 'number' ? [] : {};
        (parent as Record<string | number, unknown>)[k] = next;
      }
      parent = next;
    }
    const last = path[path.length - 1]!;
    const p = parent as Record<string | number, unknown>;
    switch (op[0]) {
      case 0: p[last] = op[2]; break;
      case 1: delete p[last]; break;
      case 2: {
        let arr = p[last];
        if (!Array.isArray(arr)) { arr = []; p[last] = arr; }
        (arr as unknown[]).push(...op[2]);
        break;
      }
      case 3: {
        const arr = p[last];
        if (Array.isArray(arr)) arr.length = Math.min(arr.length, op[2]);
        break;
      }
    }
  }
  return touched;
}
