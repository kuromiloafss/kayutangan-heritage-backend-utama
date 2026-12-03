// Root project backend-utama (folder yang berisi package.json), sama saat
// dijalankan dari source (tsx) maupun hasil build (dist/). Dipakai untuk
// path relatif project: uploads, database/migrations, service account FCM.
import fs from 'node:fs';
import path from 'node:path';

function cariRootProject(mulai: string): string {
  let dir = mulai;
  for (;;) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(mulai, '..');
    dir = parent;
  }
}

export const PROJECT_ROOT = cariRootProject(__dirname);
