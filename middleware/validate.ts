// Validasi request dengan skema zod. Hasil yang sudah bersih & ter-coerce
// disimpan di `req.validated` (req.query bersifat read-only di Express 5).
import type { Request, RequestHandler } from 'express';
import type { z } from 'zod';
import AppError from '../utils/AppError';
import type { ErrorFields } from '../utils/AppError';

type Part = 'params' | 'query' | 'body';
export type RequestSchemas = Partial<Record<Part, z.ZodType>>;

function toFields(issues: readonly z.core.$ZodIssue[]): ErrorFields {
  const fields: ErrorFields = {};
  for (const issue of issues) {
    const key = issue.path.length > 0 ? issue.path.map(String).join('.') : '_';
    if (!fields[key]) fields[key] = issue.message;
  }
  return fields;
}

function validate(schemas: RequestSchemas): RequestHandler {
  return (req, _res, next) => {
    const validated: Partial<Record<Part, unknown>> = {};
    const fields: ErrorFields = {};
    for (const part of ['params', 'query', 'body'] as const) {
      const schema = schemas[part];
      if (!schema) continue;
      const result = schema.safeParse(req[part] ?? {});
      if (result.success) validated[part] = result.data;
      else Object.assign(fields, toFields(result.error.issues));
    }
    if (Object.keys(fields).length > 0) {
      const first = Object.values(fields)[0];
      throw AppError.badRequest(first || 'Data yang dikirim tidak valid.', fields);
    }
    // Digabung agar beberapa validate() berurutan (params lalu body) tidak saling menimpa.
    req.validated = { ...(req.validated || {}), ...validated };
    next();
  };
}

/**
 * Data hasil validasi untuk satu bagian request, bertipe sesuai skema yang
 * dipasang di route (`validate({ [part]: schema })`).
 */
function input<S extends z.ZodType>(req: Request, part: Part, _schema: S | ((label: string) => S)): z.output<S> {
  return req.validated?.[part] as z.output<S>;
}

export { input };
export default validate;
