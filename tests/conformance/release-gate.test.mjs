// H-RELEASE-GATE (Sprint 13.5, A3), the static half: .github/workflows/release.yml keeps its approval gate.
// Nothing that would be published is packed or uploaded before the owner approves the environment "npm";
// the job that may obtain a publish credential (id-token) runs no third-party code; every job that handles
// the tarballs runs the same canonical check against release/scanned-packs.sha256 before it uploads,
// publishes or attaches them; no secret is read. The dry run under act is the other half (Sprint 13.5 report).
// The workflow is read as text with its comments removed, so a commented-out line never counts (review A3).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const ROOT = resolve(import.meta.dirname, '..', '..');
const raw = readFileSync(resolve(ROOT, '.github/workflows/release.yml'), 'utf8');
// Comments: a line whose first non-blank character is "#", and a " # …" at the end of a line.
const text = raw
  .split('\n')
  .filter((line) => !/^\s*#/.test(line))
  .map((line) => line.replace(/\s+#\s.*$/, ''))
  .join('\n');

function jobs(source) {
  const body = source.slice(source.indexOf('\njobs:\n') + 7);
  const out = {};
  const marks = [...body.matchAll(/^ {2}([A-Za-z][\w-]*):\n/gm)];
  marks.forEach((m, i) => {
    out[m[1]] = body.slice(m.index, i + 1 < marks.length ? marks[i + 1].index : body.length);
  });
  return out;
}
const J = jobs(text);
const at = (job, needle) => job.indexOf(needle);
const SIGN_TEMPLATE = 'LUXEL_SIGNING_KEY="$key" node "$cli" sign --root "$app"';
const uses = (job) => [...job.matchAll(/^\s*(?:- )?uses:\s*(\S+)/gm)].map((m) => m[1]);
const PIN = /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/;
const action = (ref) => ref.slice(0, ref.indexOf('@'));

// The permissions of a job: exactly one block form `permissions:` with `key: value` lines below it.
function permissions(job) {
  assert.equal((job.match(/permissions/g) ?? []).length, 1, 'one permissions block per job');
  const m = /^ {4}permissions:\n((?: {6}[\w-]+: [\w-]+\n)+)/m.exec(job);
  assert.ok(m, 'permissions in block form');
  return Object.fromEntries(m[1].trim().split('\n').map((l) => l.trim().split(': ')));
}

// The canonical hash check, as the job "pack" writes it first; every other copy must be the same text.
const CHECK_START = 'set -euo pipefail\n          version="${GITHUB_REF_NAME#v}"\n          dir="$GITHUB_WORKSPACE/dist-release/packs"';
const CHECK_END = 'echo "the ten tarballs are the scanned tarballs"';
const check = (() => {
  const s = text.indexOf(CHECK_START);
  assert.ok(s >= 0, 'the canonical check exists');
  return text.slice(s, text.indexOf(CHECK_END, s) + CHECK_END.length);
})();
const copies = (job) => {
  const out = [];
  for (let i = job.indexOf(check); i >= 0; i = job.indexOf(check, i + 1)) out.push(i);
  return out;
};

// The run body of a job's step, by its name: the lines below `run: |`, dedented, comments removed.
function runOf(job, name) {
  const steps = job.split(/^ {6}- /m).slice(1);
  const step = steps.find((s) => s.split('\n').some((line) => line.trim() === `name: ${name}`));
  assert.ok(step, `no step named "${name}"`);
  const m = /^ {8}run: \|\n((?: {10}.*\n?| *\n)+)/m.exec(step);
  assert.ok(m, `the step "${name}" has no run block`);
  return m[1].replace(/^ {10}/gm, '').trimEnd();
}
const canonical = check.replace(/^ {10}/gm, '');

test('the four jobs exist in order: build, pack, publish, sign; the workflow grants nothing by default', () => {
  assert.deepEqual(Object.keys(J), ['build', 'pack', 'publish', 'sign']);
  assert.match(text, /^permissions: \{\}$/m);
  assert.match(J.pack, /^ {4}needs: build$/m);
  assert.match(J.publish, /^ {4}needs: pack$/m);
  assert.match(J.sign, /^ {4}needs: \[pack, publish\]$/m);
});

test('each job has exactly its permissions; only publish and sign can obtain an OIDC token', () => {
  assert.deepEqual(permissions(J.build), { contents: 'read' });
  assert.deepEqual(permissions(J.pack), { contents: 'read' });
  assert.deepEqual(permissions(J.publish), { contents: 'read', 'id-token': 'write' });
  assert.deepEqual(permissions(J.sign), { contents: 'write', 'id-token': 'write' });
  for (const name of ['build', 'pack']) assert.doesNotMatch(J[name], /id-token/, `${name} mentions id-token`);
});

test('each job uses only its allowed actions, pinned by commit; nothing is uploaded before the approval', () => {
  const allowed = {
    build: ['actions/checkout', 'actions/setup-node'],
    pack: ['actions/checkout', 'actions/setup-node', 'actions/upload-artifact'],
    publish: ['actions/checkout', 'actions/setup-node', 'actions/download-artifact'],
    sign: ['actions/checkout', 'actions/download-artifact', 'sigstore/cosign-installer'],
  };
  for (const [name, job] of Object.entries(J)) {
    const refs = uses(job);
    for (const ref of refs) assert.match(ref, PIN, `${name}: ${ref} is not pinned by commit`);
    assert.deepEqual(refs.map(action), allowed[name], `${name} uses other actions`);
  }
  assert.doesNotMatch(J.build.replace(/^ {4}name: .*$/m, ''), /environment|pack:local|npm pack|upload|provenance\.json/);
});

test('pack and publish target the protected environment; pack checks the tarballs after packing and again before the upload', () => {
  for (const name of ['pack', 'publish']) assert.match(J[name], /^ {4}environment: npm$/m, `${name} does not target npm`);
  const pack = at(J.pack, 'npm run pack:local -- --out dist-release/packs');
  const [first, second] = copies(J.pack);
  const template = at(J.pack, SIGN_TEMPLATE);
  const upload = at(J.pack, 'actions/upload-artifact@');
  assert.equal(copies(J.pack).length, 2);
  assert.ok(pack >= 0 && first > pack && template > first && second > template && upload > second, 'pack → check → template app → check → upload');
  assert.match(J.pack, /^ {6}- id: upload$/m);
  assert.match(J.pack, /artifact-id: \$\{\{ steps\.upload\.outputs\.artifact-id \}\}/);
});

test('the release fixture prepares unsigned provenance during build and signs it in a separate step', () => {
  const { scripts } = JSON.parse(readFileSync(resolve(ROOT, 'packages/create-luxel/template/package.json'), 'utf8'));
  assert.equal(scripts.build, 'luxel build && luxel check && luxel sign --prepare');
  assert.equal(scripts.sign, undefined);
  const build = runOf(J.pack, 'prepare the template app from the tarballs');
  const sign = runOf(J.pack, 'sign and verify the prepared template app');
  assert.match(build, /^npm run build$/m);
  assert.doesNotMatch(build, /LUXEL_SIGNING_KEY|npm run sign/);
  assert.ok(sign.split('\n').includes(SIGN_TEMPLATE));
  assert.match(sign, /^LUXEL_PROVENANCE_KEYS="\$public" node "\$cli" verify --root "\$app"$/m);
  assert.ok(at(J.pack, 'npm run build') < at(J.pack, SIGN_TEMPLATE));
});

test('the deployment recipes use a separately installed CLI and a clean environment for signing', async (t) => {
  for (const file of ['packages/create-luxel/template/README.md', 'docs/guide/production.md', 'docs/production.md']) {
    await t.test(file, () => {
      const recipe = readFileSync(resolve(ROOT, file), 'utf8');
      assert.match(recipe, /npm ci --ignore-scripts/);
      assert.match(recipe, /node [^\n`]*signing-tools\/node_modules\/@luxel-framework\/cli\/dist\/src\/cli\.js sign --root /);
      assert.match(recipe, /NODE_OPTIONS/);
      assert.match(recipe, /ESBUILD_BINARY_PATH/);
    });
  }
  await t.test('signing trust boundary', () => {
    const checklist = readFileSync(resolve(ROOT, 'docs/production.md'), 'utf8');
    assert.match(checklist, /Any code loaded into the signer can read the key/);
    assert.match(checklist, /protects only child processes/);
    assert.match(checklist, /\$GITHUB_ENV/);
    const threatModel = readFileSync(resolve(ROOT, 'docs/security/threat-model.md'), 'utf8');
    assert.match(threatModel, /signing-tools installation/);
    assert.match(threatModel, /\$GITHUB_ENV/);
  });
  await t.test('release smoke test', () => {
    const install = runOf(J.pack, 'install the signing tools from the scanned tarballs');
    assert.match(install, /npm .*install --ignore-scripts/);
    const sign = runOf(J.pack, 'sign and verify the prepared template app');
    assert.match(sign, /^unset NODE_OPTIONS NODE_PATH ESBUILD_BINARY_PATH$/m);
    assert.doesNotMatch(sign, /\b(?:npm|npx)\b/);
  });
});

test('publish runs no third-party code, downloads pack\'s own upload, checks it, and publishes with OIDC only and no scripts', () => {
  assert.doesNotMatch(J.publish, /npx|yarn|pnpm|\bnpm (ci|install|i|exec|run|rebuild|pack|x)\b|tsc|pack:local/, 'publish installs, builds or runs scripts');
  assert.match(J.publish, /artifact-ids: \$\{\{ needs\.pack\.outputs\.artifact-id \}\}/);
  assert.equal(copies(J.publish).length, 1);
  const publishes = [...J.publish.matchAll(/npm publish [^\n]*/g)];
  assert.equal(publishes.length, 2);
  for (const p of publishes) {
    assert.ok(p.index > copies(J.publish)[0], 'the check comes before npm publish');
    assert.match(p[0], /--ignore-scripts/);
    assert.match(p[0], /--provenance/);
  }
  assert.doesNotMatch(J.publish, /NODE_AUTH_TOKEN|NPM_TOKEN|_authToken/);
});

// The OIDC job's executable steps, whatever the pinned hash says (review A3f): exactly these six steps in this
// order, one inline node expression (the npm version test), and no script, interpreter or download.
test('publish has exactly its six steps and runs nothing else', () => {
  const steps = J.publish.split(/^ {6}- /m).slice(1);
  assert.equal(steps.length, 6, 'publish has another number of steps');
  const label = (s) => (/^(?:["']?uses["']?):\s*(\S+)/.exec(s)?.[1].replace(/@.*/, '') ?? /^(?:["']?name["']?):\s*(.+)/.exec(s)?.[1].trim());
  assert.deepEqual(steps.map(label), [
    'actions/checkout',
    'actions/setup-node',
    'actions/download-artifact',
    'npm supports trusted publishing (>= 11.5.1)',
    "the artifact's tarballs are still the scanned tarballs",
    'publish, dependencies first (trusted publishing only)',
  ]);
  assert.equal((J.publish.match(/(^|[\s;&|(`])node\s/gm) ?? []).length, 1, 'one node invocation');
  assert.match(J.publish, /node -e "const \[a,b,c\]=process\.argv\[1\]/);
  assert.doesNotMatch(J.publish, /(^|[\s;&|(`])(?:\.\/|source\b|bash\b|sh\b|python|perl|ruby|curl|wget|eval\b)/m, 'publish runs a script or downloads');
  assert.doesNotMatch(J.publish, /(^|[;&|(`])\s*\.\s+\S/m, 'publish sources a file');
});

// The OIDC job's commands, exactly (review A3g). These expected texts are assertions: under rule 5 a change to
// them, like a change to REVIEWED_SHA256, needs the owner's approval and its own commit.
const NPM_VERSION_RUN = "npm --version\nnode -e \"const [a,b,c]=process.argv[1].split('.').map(Number); process.exit(a>11||(a===11&&(b>5||(b===5&&c>=1)))?0:1)\" \"$(npm --version)\"";
const PUBLISH_RUN = "set -euo pipefail\nversion=\"${GITHUB_REF_NAME#v}\"\ntag_args=()\ncase \"$version\" in\n  *-*)\n    dist_tag=\"${version#*-}\"; dist_tag=\"${dist_tag%%.*}\"\n    if ! printf '%s\\n' \"$dist_tag\" | grep -Eq '^[a-z]+$' || [ \"$dist_tag\" = latest ]; then\n      echo \"::error::no dist-tag can be derived from version $version\"; exit 1\n    fi\n    tag_args=(--tag \"$dist_tag\")\n    ;;\nesac\nfor pkg in protocol ui check server runtime compiler gateway postgres cli; do\n  npm publish \"dist-release/packs/luxel-framework-${pkg}-${version}.tgz\" --provenance --access public --ignore-scripts \"${tag_args[@]}\"\ndone\nnpm publish \"dist-release/packs/create-luxel-${version}.tgz\" --provenance --access public --ignore-scripts \"${tag_args[@]}\"";

test('every run body of publish is exactly the reviewed text', () => {
  assert.equal(runOf(J.publish, 'npm supports trusted publishing (>= 11.5.1)'), NPM_VERSION_RUN);
  assert.equal(runOf(J.publish, "the artifact's tarballs are still the scanned tarballs"), canonical);
  assert.equal(runOf(J.publish, 'publish, dependencies first (trusted publishing only)'), PUBLISH_RUN);
});

test('sign attaches pack\'s own upload, checked against the list first', () => {
  assert.match(J.sign, /artifact-ids: \$\{\{ needs\.pack\.outputs\.artifact-id \}\}/);
  assert.equal(copies(J.sign).length, 1);
  assert.ok(copies(J.sign)[0] < at(J.sign, 'gh release create'));
});

test('the canonical check compares the whole list with the ten tarballs\' records and refuses anything else in the folder', () => {
  assert.match(check, /git -C "\$GITHUB_WORKSPACE" show "\$GITHUB_SHA:release\/scanned-packs\.sha256" \| LC_ALL=C sort > "\$tmp\/listed"/);
  assert.match(check, /if \[ ! -s "\$tmp\/listed" \]; then [^\n]*exit 1; fi/);
  assert.match(check, /find \. -mindepth 1 -maxdepth 1 -printf '%f %y\\n'/);
  assert.match(check, /\(cd "\$dir" && for name in \$names; do sha256sum -- "\$name"; done\) \| LC_ALL=C sort > "\$tmp\/computed"/);
  assert.match(check, /if ! cmp -s "\$tmp\/listed" "\$tmp\/computed"; then [^\n]*exit 1; fi/);
});

test('no step or job can be skipped or allowed to fail: no if, no continue-on-error, in any spelling (reviews A3b, A3c)', () => {
  assert.doesNotMatch(text, /(^|[\s{,])["']?if["']?\s*:/m, 'a condition on a job or a step');
  assert.doesNotMatch(text, /continue-on-error/);
});

// The whole workflow is pinned (reviews A3c to A3g): the SHA-256 of release.yml's bytes, comments included (a
// comment can change what runs: after a line continuation, or holding a \${{ }} expression). Any change to the
// file fails here. This hash is an assertion: under rule 5, changing it needs the owner's approval, in its own
// commit, with the workflow change it follows.
const REVIEWED_SHA256 = 'd0da502cc9bb18120b184265411d147dc6457b2fef4133569153f276268cdf03';
test('release.yml is exactly the reviewed workflow, byte for byte', () => {
  assert.equal(createHash('sha256').update(readFileSync(resolve(ROOT, '.github/workflows/release.yml'))).digest('hex'), REVIEWED_SHA256);
});

test('no secret is read anywhere in the workflow (the bootstrap token path is gone)', () => {
  assert.doesNotMatch(text, /\bsecrets\b/);
  assert.doesNotMatch(raw, /\bsecrets\b/, 'not even in a comment, where a ${{ }} expression is still evaluated');
  assert.doesNotMatch(text, /bootstrap/i);
});

// The canonical check, run (review A3d): its own shell text from the workflow, against a scratch repository
// whose commit holds a list, and a folder of ten tarballs. It passes on the listed tarballs and fails on a
// changed tarball, an extra file, a symbolic link, a missing tarball, and a commit without a list.
// The check's text is the workflow's, written for its runner (ubuntu-24.04): it uses `find -printf`, which GNU
// findutils has and BSD find (macOS) does not. The text is pinned byte for byte above, so it is run only where the
// `find` on PATH is the runner's kind; on Linux and in CI it always runs.
const GNU_FIND = spawnSync('find', ['.', '-maxdepth', '0', '-printf', ''], { encoding: 'utf8' }).status === 0;
const NEEDS_GNU_FIND = GNU_FIND || process.platform === 'linux' ? false : 'the workflow\'s check uses GNU `find -printf` (its runner is ubuntu-24.04); the `find` on PATH here is not GNU findutils';
test('the canonical check, executed, passes only on exactly the listed tarballs', { skip: NEEDS_GNU_FIND }, (t) => {
  const version = '9.9.9-test.1';
  const names = ['check', 'cli', 'compiler', 'gateway', 'postgres', 'protocol', 'runtime', 'server', 'ui'].map((p) => `luxel-framework-${p}-${version}.tgz`).concat(`create-luxel-${version}.tgz`);
  // Each check step's whole run body, as the runner executes it (review A3g): an early exit anywhere in it shows.
  const scripts = [
    runOf(J.pack, 'the tarballs are the scanned tarballs (release/scanned-packs.sha256)'),
    runOf(J.pack, 'before the upload, the tarballs are still the scanned tarballs'),
    runOf(J.publish, "the artifact's tarballs are still the scanned tarballs"),
    runOf(J.sign, 'the tarballs attached to the release are the scanned tarballs'),
  ];
  for (const script of scripts) assert.equal(script, canonical, 'a check step holds more than the canonical check');
  const run = (setup) => {
    const ws = mkdtempSync(join(tmpdir(), 'release-gate-'));
    t.after(() => rmSync(ws, { recursive: true, force: true }));
    const packs = join(ws, 'dist-release/packs');
    mkdirSync(packs, { recursive: true });
    for (const name of names) writeFileSync(join(packs, name), `tarball ${name}\n`);
    const records = execFileSync('sha256sum', names, { cwd: packs, encoding: 'utf8' });
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd: ws, encoding: 'utf8' });
    git('init', '-q');
    const out = setup({ packs, records });
    const list = out === undefined ? records : out; // null: the commit holds no list
    if (list !== null) {
      mkdirSync(join(ws, 'release'));
      writeFileSync(join(ws, 'release/scanned-packs.sha256'), list);
      git('add', 'release/scanned-packs.sha256');
    }
    git('commit', '-q', '--allow-empty', '-m', 'release');
    const sha = git('rev-parse', 'HEAD').trim();
    const results = scripts.map((script) => spawnSync('bash', ['-e', '-c', script], { env: { ...process.env, GITHUB_WORKSPACE: ws, GITHUB_SHA: sha, GITHUB_REF_NAME: `v${version}` }, encoding: 'utf8' }));
    // Every check step gives the same answer.
    assert.equal(new Set(results.map((r) => r.status === 0)).size, 1, 'the check steps disagree');
    return results[0];
  };
  const ok = run(() => undefined);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /the ten tarballs are the scanned tarballs/);
  const cases = {
    'a changed tarball': ({ packs }) => writeFileSync(join(packs, names[0]), 'changed\n'),
    'an extra file': ({ packs }) => writeFileSync(join(packs, 'extra.tgz'), 'x'),
    'a symbolic link': ({ packs }) => {
      rmSync(join(packs, names[1]));
      symlinkSync(join(packs, names[2]), join(packs, names[1]));
    },
    'a missing tarball': ({ packs }) => rmSync(join(packs, names[3])),
    'a list with a changed record': ({ records }) => records.replace(/^./, (c) => (c === '0' ? '1' : '0')),
    'a list with an extra line': ({ records }) => `${records}${'0'.repeat(64)}  extra.tgz\n`,
    'a list with a NUL byte in a record': ({ records }) => records.replace('  ', ' \u0000 '),
    'no list in the commit': () => null,
  };
  for (const [name, setup] of Object.entries(cases)) {
    const r = run(setup);
    assert.notEqual(r.status, 0, `${name}: the check passed\n${r.stdout}`);
    assert.doesNotMatch(r.stdout, /the ten tarballs are the scanned tarballs/, name);
  }
});
