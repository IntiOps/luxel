import { cpSync } from 'node:fs';
import { join } from 'node:path';
import { CLASSIC, ROOT } from '../helpers/template-app.mjs';
import { assembleFixture } from '../security/provenance-fixture.mjs';

// The signed host keeps the classic fixture's demo account in test mode.
export const appEnv = { LUXEL_ENV: 'test' };

export async function assembleBrowserApp(tools, dir) {
  cpSync(CLASSIC, dir, { recursive: true, dereference: true });
  cpSync(join(ROOT, 'package-lock.json'), join(dir, 'package-lock.json'));
  return assembleFixture(tools, dir, ['@luxel-framework/gateway', '@luxel-framework/runtime', '@luxel-framework/server'], { env: appEnv });
}
