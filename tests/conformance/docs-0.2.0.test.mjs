import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const root = resolve(import.meta.dirname, '../..');
const read = (path) => readFileSync(join(root, path), 'utf8');
const section = (markdown, heading) => markdown.split(`\n## ${heading}\n`)[1]?.split('\n## ')[0] ?? '';
const prose = (markdown) => markdown.replace(/\s+/g, ' ');
const production = read('docs/guide/production.md');
const readme = read('README.md');
const claims = read('docs/claims.md');

test('the proxy body limit is at or below the host event limit and links to the outstanding limitation', () => {
  const proxy = prose(section(production, 'Request-body limits'));
  assert.match(proxy, /at or below .+`maxEventBytes`.+16 KiB/i);
  assert.match(proxy, /proxy then cuts first.+clean `413`/i);
  assert.match(proxy, /Caddy's `KB` is 1000 bytes, so 16 KB is 16 000 bytes, below the host's 16 384/);
  assert.match(proxy, /`16k` is 16 384 bytes, equal to the host limit/);
  assert.match(proxy, /luxel-host's limit is fixed at 16 KiB in this release: per-route configuration of the host limit is planned for a later 0\.2\.x release; until then, never set the proxy above 16 KiB/);
  assert.doesNotMatch(prose(production), /raise the host limit|16 KiB by default/i);
  assert.match(proxy, /\(#known-limitations\)/);
  assert.doesNotMatch(prose(production), /request-body limit[^.]+at or above|body limit at or above/i);
  assert.doesNotMatch(prose(production), /64 ?KiB|64 ?KB|64k\b|between the two limits/i);

  assert.match(proxy, /oversized upload is not always drained or closed cleanly.+proxy.+`502`/i);
  assert.match(proxy, /logout.+do not refuse an oversized declared body early/i);
  const caddy = section(production, 'Request-body limits').match(/```caddy\n([\s\S]*?)\n```/)?.[1] ?? '';
  assert.match(caddy, /^\s+request_body \{\n\s+max_size 16KB\n\s+\}$/m, 'Caddy: a multi-line request_body block');
  assert.match(caddy, /^\S.*\{$/m, 'Caddy: the block sits inside a site');
  assert.match(section(production, 'Request-body limits'), /```nginx\nclient_max_body_size 16k;\n```/);
  assert.match(section(production, 'Read-route rate limits'), /^\s+client_max_body_size 16k;$/m, 'nginx read-limit example');
  for (const result of [/12 of 60 oversized uploads/, /160 oversized requests/, /157 × `413` from the proxy/, /2 × `401`, 1 × `429`/, /0 of 160 got a `502`/]) assert.match(proxy, result);
  assert.match(proxy, /clean host-side `413` is planned for a later 0\.2\.x release/);

  const limitations = prose(section(production, 'Known limitations'));
  assert.match(limitations, /oversized upload is not always drained or closed cleanly/i);
  assert.match(limitations, /at or below the host limit, on every route \(\[request-body limits\]\(#request-body-limits\)\)/i);

  for (const path of ['README.md', 'CHANGELOG.md', 'GAPS.md', 'docs/guide/upgrading-0.2.0.md', 'docs/release/notes-0.2.0.md']) {
    const text = prose(read(path));
    assert.match(text, /at or below the host/i, path);
    assert.doesNotMatch(text, /limit at or above the host|64 ?KiB for the 16 KiB|max_size 64KB|client_max_body_size 64k|between the two limits/i, path);
    assert.doesNotMatch(text, /raise the host limit|16 KiB by default/i, path);
  }
  for (const path of ['CHANGELOG.md', 'docs/guide/upgrading-0.2.0.md', 'docs/release/notes-0.2.0.md']) {
    const text = prose(path === 'CHANGELOG.md' ? read(path).split('## [0.2.0] - 2026-12-07\n')[1]?.split('\n## [')[0] ?? '' : read(path));
    assert.match(text, /per-route configuration of the host limit is planned for a later 0\.2\.x release; until then, never set the proxy above 16 KiB/i, path);
  }
  assert.match(prose(read('docs/release/notes-0.2.0.md')), /0 of 160 got a `502`/);
});

test('read-route rate limits state what the framework limits, the measured results and the proxy limit', () => {
  const limits = section(production, 'Read-route rate limits');
  assert.match(prose(limits), /framework limits anonymous page loads and view state reads per client address.+burst of 30, then 10 per second.+`a:`.+`rateLimiter`.+`loadRateLimiter`/i);
  assert.match(prose(limits), /Signed-in page loads and state reads are limited per session/i);
  const unlimited = prose(limits.split('The framework does not limit:')[1]?.split('Measured on')[0] ?? '');
  for (const item of [/compiled manifests/, /build files/, /`404`/, /`\/healthz`/, /favicon/]) assert.match(unlimited, item);
  for (const row of [/\| `GET \/` \| 39 × `302`, then `429` \|/, /\| `GET \/sign-in` \| 38 × `200`, then `429` \|/, /\| `GET \/_luxel\/view\/<id>` \| 38 × `200`, then `429` \|/, /\| `GET \/_luxel\/m\/…` \(compiled manifest\) \| 150 × `200`, not limited \|/]) {
    assert.match(limits, row);
  }
  assert.match(prose(limits), /per-client-address limit in the reverse proxy for page fills and view state reads/i);
  assert.match(prose(limits), /nginx with `limit_req` at 10r\/s and a burst of 20.+29 requests passed, then `429`/);
  for (const path of ['docs/guide/production.md', 'docs/release/notes-0.2.0.md', 'docs/security/threat-model.md']) {
    assert.doesNotMatch(prose(read(path)).replace(/\(Corrected[^)]*\)|The beta\.2 notes said[^.]*\.|The beta\.2 text said[^)]*\)/g, ''), /not rate limited by the framework|framework does not rate limit read routes/i, path);
  }
  const nginx = limits.match(/```nginx\n([\s\S]*?)\n```/)?.[1] ?? '';
  const zone = nginx.match(/limit_req_zone \$binary_remote_addr zone=(\w+):\w+ rate=\S+;/)?.[1];
  assert.ok(zone, 'nginx keys the zone by client address');
  for (const location of [/location \/\s*\{([^}]+)\}/, /location (?:\^~ )?\/_luxel\/view\/\s*\{([^}]+)\}/]) {
    assert.ok(nginx.match(location)?.[1].includes(`limit_req zone=${zone} `), String(location));
  }
  assert.match(nginx, /limit_req_status 429;/);
  assert.match(prose(limits), /Caddy.+standard distribution.+no rate limiter.+third-party module/i);
  assert.doesNotMatch(production, /RL-MEASUREMENT/);
});

test('the manifest signing limitation is wrapped for owner confirmation and names its mitigation', () => {
  for (const path of ['docs/guide/production.md', 'docs/release/notes-0.2.0.md']) {
    const text = read(path);
    const block = text.split('<!-- OWNER-CONFIRM manifest-signing START -->\n')[1]?.split('\n<!-- OWNER-CONFIRM manifest-signing END -->')[0] ?? '';
    const limit = prose(block);
    assert.match(limit, /signed \(ed25519 provenance\) and verified when the host starts in production/, path);
    assert.match(limit, /`LUXEL-S063`/, path);
    assert.match(limit, /subresource integrity/, path);
    assert.match(limit, /No signature is delivered to the browser with a manifest/, path);
    assert.match(limit, /surface manifests.+not covered by the build signature/, path);
    assert.match(limit, /`Cache-Control: private, no-cache`/, path);
  }
});

test('both indexes link to the guide about apps outside Luxel’s design', () => {
  assert.match(section(readme, 'Who it is not for'), /\(docs\/guide\/when-not-to-use\.md\)/);
  assert.match(read('docs/guide/README.md'), /\(when-not-to-use\.md\)/);
  const guide = prose(read('docs/guide/when-not-to-use.md'));
  for (const topic of [/offline-first/i, /compute in the browser/i, /client-side editors and games/i, /app code in the browser/i]) {
    assert.match(guide, topic);
  }
  assert.match(guide, /ASEF = 0/);
  assert.match(guide, /server is the only authority/i);
  assert.match(guide, /local storage/i);
  assert.match(guide, /client-side framework/i);
});

test('published descriptions of Luxel Visual identify the Canvas renderer as experimental', () => {
  const guide = join(root, 'docs/guide');
  const files = ['README.md', 'docs/claims.md', ...readdirSync(guide, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => join(entry.parentPath, entry.name))];
  const unlabelled = [];
  for (const file of files) {
    const blocks = readFileSync(resolve(root, file), 'utf8').split(/\n\n|\n(?=[|-] )/);
    for (const block of blocks) {
      // Runtime module keys in diagnostic lists are code, while renderer descriptions are prose.
      const text = block.replace(/`[^`\n]+`/g, '');
      if (/\b(?:Canvas|Luxel Visual)\b/i.test(text) && !/\bexperimental\b/i.test(text)) unlabelled.push(`${file}: ${prose(text).trim()}`);
    }
  }
  assert.deepEqual(unlabelled, []);
  assert.doesNotMatch(claims, /DOM, Visual, Pure|Luxel Visual Pure resists tampering|Limited to generic L1 scripts/i);
});

test('the production guide assigns out-of-scope responsibilities to the operator', () => {
  const checklist = section(production, 'Operator responsibilities');
  for (const item of [/application authentication and authorization/i, /compromised host/i, /volumetric DoS/i, /TLS termination/i]) {
    assert.match(checklist, new RegExp(`^- \\[ \\] .*${item.source}`, 'im'));
  }
  assert.match(prose(checklist), /`LUXEL-E058`.+refuses.+load.+without.+role policy/i);
  assert.match(checklist, /\(\.\.\/security\/threat-model\.md#4-trust-boundaries\)/);
  assert.match(checklist, /\(\.\.\/security\/threat-model\.md#6-what-luxel-does-not-protect\)/);
});

const releaseSummaries = [
  ['README', section(readme, 'What 0.2.0 is, and is not'), readme, /none of it is done|still open in `0\.1\.0-beta\.2`|Until the packages are on npm|What this beta is/],
  ['claims', section(claims, 'The release 0.2.0: what it says about itself'), claims, /the betas 0\.1\.0-beta\.1 and 0\.1\.0-beta\.2 ship|the known security debt is closed|The beta 0\.2\.0-beta\.2: what it says/i],
];
for (const [file, markdown, fullText, staleText] of releaseSummaries) {
  test(`${file} frames 0.2.0 stable as the beta.2 code with internal red-team security fixes, without claiming the gates moved by note 9`, () => {
    const summary = prose(markdown);
    assert.match(summary, /`0\.2\.0`/);
    assert.match(summary, /adds security fixes found by an internal red-team exercise to the code of `0\.2\.0-beta\.2`; see Security fixes in the \[CHANGELOG\]/);
    assert.match(summary, /internal red team is not an external review/i);
    assert.doesNotMatch(prose(fullText), /code of `0\.2\.0-beta\.2` unchanged|only the documentation changed|same code as `0\.2\.0-beta\.2`|no code changes|No claim below rests on a change in `0\.2\.0`/i);
    assert.match(summary, /design tokens and themes \(C9\)/i);
    assert.match(summary, /opt-in .+View Transitions \(C10\)/i);
    assert.match(summary, /`Cache-Control: private, no-cache`/);
    assert.match(summary, /notes-0\.2\.0\.md#known-limitations/);
    assert.match(summary, /No external security review/i);
    assert.match(summary, /criteria note 9/);
    assert.match(summary, /automated screen-reader pass is NOT RUN/);
    assert.match(summary, /screen-reader session with people/i);
    assert.doesNotMatch(fullText, staleText);
    assert.doesNotMatch(fullText, /production ready(?!")/i);
  });
}

test('the README keeps the red team #2 marker in its status section', () => {
  const status = section(readme, 'What 0.2.0 is, and is not');
  assert.match(status, /^<!-- RED-TEAM-2 RESULT -->$/m);
  assert.equal(readme.split('<!-- RED-TEAM-2 RESULT -->').length, 2);
});

test('0.2.0 release notes, changelog and upgrade guide are linked and say 0.2.0 adds internal red-team security fixes', () => {
  const changelog = read('CHANGELOG.md');
  const release = changelog.split('## [0.2.0] - 2026-12-07\n')[1]?.split('\n## [')[0] ?? '';
  assert.match(prose(release), /adds security fixes found by an internal red-team exercise to the code of `0\.2\.0-beta\.2`; see Security fixes below/);
  assert.match(prose(release), /internal red team is not an external review/i);
  assert.doesNotMatch(prose(release), /same code as `0\.2\.0-beta\.2`|no package changes except|no code changes/i);
  assert.match(release, /^### Security fixes$/m);
  const notes = prose(read('docs/release/notes-0.2.0.md'));
  assert.match(notes, /adds security fixes found by an internal red-team exercise to the code of `0\.2\.0-beta\.2`; see Security fixes in the \[CHANGELOG\]/);
  assert.match(notes, /internal red team is not an external review/i);
  assert.doesNotMatch(notes, /`0\.2\.0-beta\.2` unchanged|only the documentation changed|No code changed|no code changes|, the same code/i);
  assert.match(release, /guide view ids are generated without dots/);
  assert.match(release, /Criteria note 9/);
  assert.match(release, /criteria note 10 \(rows moved to 0\.2\.x\)/i);
  assert.match(release, /\(docs\/release\/notes-0\.2\.0\.md#known-limitations\)/);
  assert.match(release, /\(docs\/guide\/upgrading-0\.2\.0\.md\)/);
  const index = read('docs/guide/README.md');
  assert.match(index, /\(upgrading-0\.2\.0\.md\)/);
  assert.match(index, /\(\.\.\/release\/notes-0\.2\.0\.md\)/);
  assert.match(prose(index), /\(upgrading-0\.2\.0\.md\) from `0\.2\.0-beta\.2` \(with security fixes; see the guide\)/);
  const upgrade = prose(read('docs/guide/upgrading-0.2.0.md'));
  assert.match(upgrade, /adds security fixes found by an internal red-team exercise to the code of `0\.2\.0-beta\.2`; see Security fixes in the CHANGELOG/);
  assert.match(upgrade, /internal red team is not an external review/i);
  assert.doesNotMatch(upgrade, /no code changes|`0\.2\.0-beta\.2` unchanged|only the documentation changed/i);
  const fromBeta2 = prose(section(read('docs/guide/upgrading-0.2.0.md'), 'From 0.2.0-beta.2 to `0.2.0`'));
  for (const step of [/re-run `npm install`/, /`LUXEL_NODES` above 1, add `shared: true`/, /`LUXEL-S004 binding=eventStore`/, /`jwksMinRefreshSeconds` greater than `jwksCacheSeconds`.+`LUXEL-E024`.+`LUXEL-S011`/, /`npm start` runs `luxel-host` with `LUXEL_ENV=production`.+`LUXEL_HOSTS`, `LUXEL_PROVENANCE_KEYS`, `LUXEL_VIEW_KEYS` and a signed build/, /Use `npm run dev` for local development/, /never set the proxy above 16 KiB/]) assert.match(fromBeta2, step);
  assert.doesNotMatch(read('docs/guide/upgrading-0.2.0.md'), /^## Event stores on several nodes$/m);
  for (const guide of ['upgrading-0.2.0-beta.2.md', 'upgrading-0.2.0-beta.1.md', 'upgrading-0.2.0-alpha.1.md']) {
    assert.ok(upgrade.includes(`(${guide})`), guide);
  }
});
