/**
 * Minimal dependency-free schema validator used for content definitions (base game and mods)
 * and for network message validation.
 */

export type Schema =
  | { type: 'string'; enum?: readonly string[]; optional?: boolean; pattern?: RegExp; maxLength?: number }
  | { type: 'number'; min?: number; max?: number; integer?: boolean; optional?: boolean }
  | { type: 'boolean'; optional?: boolean }
  | { type: 'array'; of: Schema; minItems?: number; maxItems?: number; optional?: boolean }
  | { type: 'object'; props: Record<string, Schema>; additional?: boolean; optional?: boolean }
  | { type: 'record'; of: Schema; optional?: boolean }
  | { type: 'text'; optional?: boolean } // LocalizedText: string or {lang: string}
  | { type: 'any'; optional?: boolean }
  | { type: 'union'; of: Schema[]; optional?: boolean };

export interface SchemaError {
  path: string;
  message: string;
}

export function validate(value: unknown, schema: Schema, path = '$', errors: SchemaError[] = []): SchemaError[] {
  if (value === undefined || value === null) {
    if (!schema.optional) errors.push({ path, message: 'required' });
    return errors;
  }
  switch (schema.type) {
    case 'any':
      break;
    case 'string':
      if (typeof value !== 'string') errors.push({ path, message: `expected string, got ${typeof value}` });
      else {
        if (schema.enum && !schema.enum.includes(value)) errors.push({ path, message: `must be one of ${schema.enum.join('|')}` });
        if (schema.pattern && !schema.pattern.test(value)) errors.push({ path, message: `does not match ${schema.pattern}` });
        if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push({ path, message: `longer than ${schema.maxLength}` });
      }
      break;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) errors.push({ path, message: 'expected finite number' });
      else {
        if (schema.integer && !Number.isInteger(value)) errors.push({ path, message: 'expected integer' });
        if (schema.min !== undefined && value < schema.min) errors.push({ path, message: `must be >= ${schema.min}` });
        if (schema.max !== undefined && value > schema.max) errors.push({ path, message: `must be <= ${schema.max}` });
      }
      break;
    case 'boolean':
      if (typeof value !== 'boolean') errors.push({ path, message: 'expected boolean' });
      break;
    case 'text':
      if (typeof value === 'string') break;
      if (typeof value !== 'object' || Array.isArray(value)) errors.push({ path, message: 'expected localized text' });
      else for (const [k, v] of Object.entries(value)) if (typeof v !== 'string') errors.push({ path: `${path}.${k}`, message: 'expected string' });
      break;
    case 'array':
      if (!Array.isArray(value)) errors.push({ path, message: 'expected array' });
      else {
        if (schema.minItems !== undefined && value.length < schema.minItems) errors.push({ path, message: `needs >= ${schema.minItems} items` });
        if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push({ path, message: `needs <= ${schema.maxItems} items` });
        value.forEach((v, i) => validate(v, schema.of, `${path}[${i}]`, errors));
      }
      break;
    case 'record':
      if (typeof value !== 'object' || Array.isArray(value)) errors.push({ path, message: 'expected object map' });
      else for (const [k, v] of Object.entries(value)) validate(v, schema.of, `${path}.${k}`, errors);
      break;
    case 'object':
      if (typeof value !== 'object' || Array.isArray(value)) errors.push({ path, message: 'expected object' });
      else {
        const obj = value as Record<string, unknown>;
        for (const [k, s] of Object.entries(schema.props)) validate(obj[k], s, `${path}.${k}`, errors);
        if (!schema.additional) for (const k of Object.keys(obj)) if (!(k in schema.props)) errors.push({ path: `${path}.${k}`, message: 'unknown property' });
      }
      break;
    case 'union': {
      const ok = schema.of.some((s) => validate(value, s, path, []).length === 0);
      if (!ok) errors.push({ path, message: 'matches no allowed shape' });
      break;
    }
  }
  return errors;
}

// Shorthand constructors keep content schemas readable.
export const S = {
  str: (o: Partial<Extract<Schema, { type: 'string' }>> = {}): Schema => ({ type: 'string', ...o }),
  num: (o: Partial<Extract<Schema, { type: 'number' }>> = {}): Schema => ({ type: 'number', ...o }),
  int: (o: Partial<Extract<Schema, { type: 'number' }>> = {}): Schema => ({ type: 'number', integer: true, ...o }),
  bool: (optional = false): Schema => ({ type: 'boolean', optional }),
  text: (optional = false): Schema => ({ type: 'text', optional }),
  arr: (of: Schema, o: Partial<Extract<Schema, { type: 'array' }>> = {}): Schema => ({ type: 'array', of, ...o }),
  obj: (props: Record<string, Schema>, o: { additional?: boolean; optional?: boolean } = {}): Schema => ({ type: 'object', props, ...o }),
  rec: (of: Schema, optional = false): Schema => ({ type: 'record', of, optional }),
  any: (optional = false): Schema => ({ type: 'any', optional }),
  opt: <T extends Schema>(s: T): T => ({ ...s, optional: true }),
  union: (...of: Schema[]): Schema => ({ type: 'union', of }),
};
