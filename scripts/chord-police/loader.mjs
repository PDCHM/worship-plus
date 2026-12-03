// Resolve extensionless relative imports (../song, ./chordPolice) to .ts for node --experimental-strip-types.
import { existsSync } from 'node:fs'; import { fileURLToPath, pathToFileURL } from 'node:url'; import path from 'node:path';
export async function resolve(spec, ctx, next) {
  if ((spec.startsWith('./') || spec.startsWith('../')) && !path.extname(spec) && ctx.parentURL?.startsWith('file:')) {
    const p = path.resolve(path.dirname(fileURLToPath(ctx.parentURL)), spec + '.ts');
    if (existsSync(p)) return next(pathToFileURL(p).href, ctx);
  }
  return next(spec, ctx);
}
