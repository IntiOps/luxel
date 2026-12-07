#!/usr/bin/env node
// Sprint 11 (H-SUPPLY): the framework's SBOM (CycloneDX 1.5, JSON) from the root lockfile: the
// workspace packages (what will be published) and every third-party package with its version,
// integrity and scope ("required" for what a published package needs at run time, "optional" for
// development tools). No timestamp or serial number: the same lockfile gives the same bytes.
//   node scripts/sbom.mjs [--out docs/security/sbom.cdx.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const out = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : join(ROOT, 'docs', 'security', 'sbom.cdx.json');
const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'));
const purl = (name, version) => `pkg:npm/${name.replace('@', '%40')}@${version}`;
const components = [];
for (const [path, info] of Object.entries(lock.packages)) {
  if (path === '') continue;
  if (path.startsWith('packages/')) {
    if (!info.version) continue;
    // npm omits the name when it matches the workspace directory, as for create-luxel.
    const name = info.name ?? path.slice('packages/'.length);
    components.push({ type: 'library', name, version: info.version, purl: purl(name, info.version), scope: 'required', properties: [{ name: 'luxel:workspace', value: path }] });
    continue;
  }
  if (!path.startsWith('node_modules/') || info.link) continue;
  const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
  const m = /^(sha512|sha384|sha256|sha1)-(.+)$/.exec(info.integrity ?? '');
  components.push({
    type: 'library',
    name,
    version: info.version,
    purl: purl(name, info.version),
    scope: info.dev || info.devOptional ? 'optional' : 'required',
    ...(m ? { hashes: [{ alg: m[1].toUpperCase().replace('SHA', 'SHA-'), content: Buffer.from(m[2], 'base64').toString('hex') }] } : {}),
    ...(info.license ? { licenses: [{ license: { id: info.license } }] } : {}),
  });
}
const unique = [...new Map(components.map((c) => [`${c.purl}|${c.scope}`, c])).values()].sort((a, b) => (a.purl < b.purl ? -1 : a.purl > b.purl ? 1 : 0));
const releaseVersion = lock.packages['packages/create-luxel'].version;
const sbom = { bomFormat: 'CycloneDX', specVersion: '1.5', version: 1, metadata: { component: { type: 'framework', name: 'luxel', version: releaseVersion } }, components: unique };
writeFileSync(out, `${JSON.stringify(sbom, null, 2)}\n`);
const third = unique.filter((c) => !c.properties);
console.log(`sbom: ${unique.length} components (${unique.length - third.length} workspace, ${third.filter((c) => c.scope === 'required').length} third-party required, ${third.filter((c) => c.scope === 'optional').length} development)`);
