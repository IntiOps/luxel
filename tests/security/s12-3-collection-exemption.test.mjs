// Sprint 12.3 (C14): a collection may be exempt from `policies.pageSize` where it is declared, in the
// contract: `collection({ …, page: false, maxItems: 12 })`. The exemption is a bounded one:
//   - `luxel check` accepts the 12-month list, in the older form (server/contract.ts) and in a screen,
//     and says which lists are exempt; the exemption is server-only (no public output carries it);
//   - it still refuses: a table over the page size that is not exempt (LUXEL-E048, with the fix), a
//     collection without `maxItems`, an exemption without `maxItems` or with one the protocol does not
//     allow, `maxItems` in the contract without the exemption, a view whose bound is over the declared
//     one (LUXEL-E029, at build), an exempt list over `policies.maxCollectionItems` (LUXEL-E032), and a
//     build whose files were changed so that the exemption has no valid bound (LUXEL-E048, LUXEL-E022);
//   - a view bound by a path string always writes `maxItems` (its types cannot know the collection);
//     only a screen's accessor carries the declared bound, so only there may it be left out;
//   - the run-time bound is in s12-3-collection-bound.test.mjs.
// Every refusal has its control: the same app without the fault is accepted.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { checkProject } from '@luxel-framework/check';
import { buildProject } from '@luxel-framework/compiler';

const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const MONTHS_APP = join(ROOT, 'tests', 'fixtures', 'months-app');
const SCREEN_APP = join(ROOT, 'tests', 'fixtures', 'screen-app');
// Inside the repository, so that the copies resolve the workspace packages as the fixtures do.
const TMP = join(import.meta.dirname, '.tmp-collection-exemption');
mkdirSync(TMP, { recursive: true });
after(() => rmSync(TMP, { recursive: true, force: true }));

const CONTRACT = 'server/contract.ts';
const VIEW = 'src/views/report.view.tsx';
const EXEMPT = ", page: false, maxItems: 12 }),";
const MONTHS_BOUND = 'bind="report.months" itemKey="id" maxItems={12}';
const AGENCIES_BOUND = 'bind="report.agencies" itemKey="id" maxItems={10}';

/** A copy of a fixture app with texts of its files replaced (each must be there, once). */
function copyOf(fixture, edits = {}, files = {}) {
  const root = mkdtempSync(join(TMP, 'app-'));
  cpSync(fixture, root, { recursive: true });
  for (const [file, pairs] of Object.entries(edits)) {
    let text = readFileSync(join(root, file), 'utf8');
    for (const [from, to] of pairs) {
      assert.equal(text.split(from).length, 2, `${file}: ${JSON.stringify(from)} is not there exactly once`);
      text = text.replace(from, to);
    }
    writeFileSync(join(root, file), text);
  }
  for (const [file, text] of Object.entries(files)) writeFileSync(join(root, file), text);
  return root;
}
const errorsOf = (diagnostics) => diagnostics.filter((d) => d.severity === 'error');
const codes = (diagnostics) => errorsOf(diagnostics).map((d) => d.code);
const show = (diagnostics) => errorsOf(diagnostics).map((d) => `${d.code} ${d.file}:${d.line}: ${d.message} | ${d.suggestion}`).join('\n');

/** `luxel build` in the directory (the build files are written, as for a host), then `luxel check`'s report. */
function built(root) {
  const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: root, encoding: 'utf8' });
  assert.equal(run.status, 0, `luxel build failed:\n${run.stdout}${run.stderr}`);
  return checkProject({ dir: root });
}
const policy = (report, name) => report.policies.find((p) => p.policy === name);
const json = (root, file) => JSON.parse(readFileSync(join(root, file), 'utf8'));
const rewrite = (root, file, change) => {
  const value = json(root, file);
  change(value);
  writeFileSync(join(root, file), JSON.stringify(value));
};

/* ── the policy check accepts the bounded exemption ── */

test('accepted (older form): the 12-month list, exempt in the contract; the page size still holds for the other table', () => {
  const root = copyOf(MONTHS_APP);
  const report = built(root);
  assert.deepEqual(codes(report.diagnostics), [], show(report.diagnostics));
  assert.equal(report.ok, true);
  assert.equal(policy(report, 'pageSize').verdict, 'pass');
  // The report names every exempt list and its bound: an exemption is never silent.
  assert.equal(policy(report, 'pageSize').detail, '≤ 10 rows per page; exempt in the contract (page: false, bounded by maxItems): report/months ≤ 12 (needed: the view shows up to 12)');
  assert.equal(policy(report, 'maxCollectionItems').verdict, 'pass');
  // The exemption is the server's: .luxel/events.json has it, the manifest only the bound, as for any list.
  const zones = json(root, '.luxel/events.json').views.report.zones;
  assert.equal(zones.months.page, false);
  assert.equal(zones.months.maxItems, 12);
  assert.equal(zones.agencies.page, undefined);
  assert.equal(zones.agencies.maxItems, undefined);
  const manifest = json(root, 'manifests/report.json');
  assert.equal(manifest.zones.find((z) => z.zoneId === 'months').collection.maxItems, 12);
  assert.equal(manifest.zones.find((z) => z.zoneId === 'agencies').collection.maxItems, 10);
  for (const dir of ['manifests', 'assets', 'pages']) {
    for (const file of readdirSync(join(root, dir))) assert.doesNotMatch(readFileSync(join(root, dir, file), 'utf8'), /"page"\s*:\s*false/, `${dir}/${file} carries the exemption`);
  }
});

test('every declared exemption is reported, also one the page size did not need', async () => {
  // The view shows 6 of the 12 months: within the page size, so the exemption is not used. It is still listed.
  const root = copyOf(MONTHS_APP, { [VIEW]: [[MONTHS_BOUND, 'bind="report.months" itemKey="id" maxItems={6}']] });
  const report = built(root);
  assert.deepEqual(codes(report.diagnostics), [], show(report.diagnostics));
  assert.equal(policy(report, 'pageSize').detail, '≤ 10 rows per page; exempt in the contract (page: false, bounded by maxItems): report/months ≤ 12 (not needed: the view shows up to 6)');
  // Control: without the declaration nothing is listed.
  const plain = built(copyOf(MONTHS_APP, { [CONTRACT]: [[EXEMPT, ' }),']], [VIEW]: [[MONTHS_BOUND, 'bind="report.months" itemKey="id" maxItems={6}']] }));
  assert.equal(policy(plain, 'pageSize').detail, '≤ 10 rows per page');
});

const screenOf = ({ declaration, bound = '' }) => `
import { anyone, collection, screen, text } from '@luxel-framework/server/screen';
import { Collection, Stack, Text, View } from '@luxel-framework/ui';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const s = screen({ state: { months: ${declaration} } });
export default s.define({
  load: s.load(anyone(), async () => ({ months: MONTHS.map((month, i) => ({ id: \`m\${i}\`, month, total: '0.00' })) })),
  events: {},
  view: ({ state }) => (
    <View title="Year" dataClass="public">
      <Stack as="table">
        <Collection bind={state.months} ${bound} as="tbody" label="Months">
          {(m) => (
            <Stack as="tr">
              <Text as="td">{m.month}</Text>
              <Text as="td">{m.total}</Text>
            </Stack>
          )}
        </Collection>
      </Stack>
    </View>
  ),
});
`;
const FIELDS = "key: 'id', fields: { month: text(), total: text() }";

test('accepted (screen): collection({ …, page: false, maxItems: 12 }) with no maxItems in the view; refused without the exemption (control)', () => {
  // The fixture's policies: pageSize 10, maxCollectionItems 50.
  const exempt = copyOf(SCREEN_APP, {}, { 'src/screens/year.screen.tsx': screenOf({ declaration: `collection({ ${FIELDS}, page: false, maxItems: 12 })` }) });
  const report = built(exempt);
  assert.deepEqual(codes(report.diagnostics), [], show(report.diagnostics));
  assert.match(policy(report, 'pageSize').detail, /exempt in the contract \(page: false, bounded by maxItems\): year\/months ≤ 12 \(needed: the view shows up to 12\)$/);
  assert.equal(json(exempt, 'manifests/year.json').zones.find((z) => z.zoneId === 'months').collection.maxItems, 12);
  const plain = copyOf(SCREEN_APP, {}, { 'src/screens/year.screen.tsx': screenOf({ declaration: `collection({ ${FIELDS} })`, bound: 'maxItems={12}' }) });
  const refused = built(plain);
  assert.deepEqual(codes(refused.diagnostics), ['LUXEL-E048'], show(refused.diagnostics));
  assert.equal(policy(refused, 'pageSize').verdict, 'fail');
});

/* ── the policy check still refuses ── */

test('refused: a table over the page size that is not exempt (LUXEL-E048: code, location and the fix, with the bound)', () => {
  const report = built(copyOf(MONTHS_APP, { [CONTRACT]: [[EXEMPT, ' }),']] }));
  const errors = errorsOf(report.diagnostics);
  assert.deepEqual(errors.map((d) => d.code), ['LUXEL-E048'], show(report.diagnostics));
  const [d] = errors;
  assert.equal(d.rule, 'page-size-over-limit');
  assert.equal(d.file, 'manifests/report.json');
  assert.equal(d.message, 'Table "months" of "report" shows up to 12 rows per page: over the policy (pageSize 10).');
  // The fix names both ways out, the exemption as it is written and what still bounds it.
  assert.match(d.suggestion, /Write maxItems=\{10\} or less and paginate on the server\./);
  assert.match(d.suggestion, /collection\(\{ …, page: false, maxItems: 12 \}\)/);
  assert.match(d.suggestion, /maxItems still bounds it \(at most 50, policies\.maxCollectionItems\) and the server refuses a state with more\./);
  assert.equal(report.ok, false);
  assert.equal(policy(report, 'pageSize').verdict, 'fail');
  assert.equal(policy(report, 'pageSize').detail, '≤ 10 rows per page');
});

test('refused: the exemption of one collection is not another\'s (the other table over the page size)', () => {
  const report = built(copyOf(MONTHS_APP, { [VIEW]: [[AGENCIES_BOUND, 'bind="report.agencies" itemKey="id" maxItems={11}']] }));
  const errors = errorsOf(report.diagnostics);
  assert.deepEqual(errors.map((d) => d.code), ['LUXEL-E048'], show(report.diagnostics));
  assert.match(errors[0].message, /^Table "agencies" of "report" shows up to 11 rows per page/);
  assert.match(policy(report, 'pageSize').detail, /report\/months ≤ 12 \(needed: the view shows up to 12\)$/);
});

test('refused at build (LUXEL-E029): an unbounded list, an exemption without a valid bound, a bound without the exemption, a view over the declared bound', async () => {
  const cases = [
    ['a collection without maxItems', { [VIEW]: [[AGENCIES_BOUND, 'bind="report.agencies" itemKey="id"']] }, /<Collection> has no limit/],
    ['an exemption without maxItems', { [CONTRACT]: [[EXEMPT, ', page: false }),']] }, /declares page: false without maxItems/],
    ['an exemption without maxItems, the view without it too', { [CONTRACT]: [[EXEMPT, ', page: false }),']], [VIEW]: [[MONTHS_BOUND, 'bind="report.months" itemKey="id"']] }, /declares page: false without maxItems/],
    ['maxItems in the contract without the exemption', { [CONTRACT]: [[EXEMPT, ', maxItems: 12 }),']] }, /declares maxItems without page: false/],
    ['page: true', { [CONTRACT]: [[EXEMPT, ', page: true, maxItems: 12 }),']] }, /a "page" that is not false/],
    ['a bound of 0', { [CONTRACT]: [[EXEMPT, ', page: false, maxItems: 0 }),']] }, /maxItems must be an integer from 1 to 512/],
    ['a bound over the protocol limit (513)', { [CONTRACT]: [[EXEMPT, ', page: false, maxItems: 513 }),']], [VIEW]: [[MONTHS_BOUND, 'bind="report.months" itemKey="id"']] }, /maxItems must be an integer from 1 to 512/],
    ['a bound that is not an integer', { [CONTRACT]: [[EXEMPT, ', page: false, maxItems: 12.5 }),']] }, /maxItems must be an integer from 1 to 512/],
    ['an infinite bound', { [CONTRACT]: [[EXEMPT, ', page: false, maxItems: Infinity }),']], [VIEW]: [[MONTHS_BOUND, 'bind="report.months" itemKey="id"']] }, /maxItems must be an integer from 1 to 512/],
    ['a bound written as text', { [CONTRACT]: [[EXEMPT, ", page: false, maxItems: '12' }),"]] }, /maxItems must be an integer from 1 to 512/],
    ['a view bound by a path that leaves maxItems out, also for an exempt list (its types require it: the build agrees)', { [VIEW]: [[MONTHS_BOUND, 'bind="report.months" itemKey="id"']] }, /<Collection> has no limit: "report\.months" is declared with maxItems: 12 in the contract, and a view bound by a path writes its own/],
    ['a view whose maxItems is over the declared bound', { [VIEW]: [[MONTHS_BOUND, 'bind="report.months" itemKey="id" maxItems={13}']] }, /maxItems=\{13\} is over the bound the contract declares for "report\.months" \(maxItems: 12, with page: false\)/],
  ];
  for (const [what, edits, message] of cases) {
    const result = await buildProject({ root: copyOf(MONTHS_APP, edits) });
    assert.equal(result.ok, false, `${what}: the build accepted it`);
    const errors = errorsOf(result.diagnostics);
    assert.deepEqual(errors.map((d) => d.code), ['LUXEL-E029'], `${what}:\n${show(result.diagnostics)}`);
    assert.match(errors[0].message, message, what);
    assert.equal(errors[0].file, VIEW, what);
    assert.ok(errors[0].line > 1 && errors[0].suggestion.length > 20, what);
    assert.equal(result.files.size, 0, `${what}: no build output`);
  }
  // Controls: the fixture as written builds, and so does a smaller bound in the view.
  const control = await buildProject({ root: copyOf(MONTHS_APP) });
  assert.equal(control.ok, true, show(control.diagnostics));
  const smaller = await buildProject({ root: copyOf(MONTHS_APP, { [VIEW]: [[MONTHS_BOUND, 'bind="report.months" itemKey="id" maxItems={11}']] }) });
  assert.equal(smaller.ok, true, show(smaller.diagnostics));
});

test('refused: an exempt list over policies.maxCollectionItems (LUXEL-E032); at the limit it is accepted (control)', () => {
  const over = built(copyOf(MONTHS_APP, { [CONTRACT]: [[EXEMPT, ', page: false, maxItems: 51 }),']], [VIEW]: [[MONTHS_BOUND, 'bind="report.months" itemKey="id" maxItems={51}']] }));
  assert.deepEqual(codes(over.diagnostics), ['LUXEL-E032'], show(over.diagnostics));
  assert.match(errorsOf(over.diagnostics)[0].message, /Collection "months" of "report" allows 51 items: over the policy \(50\)/);
  assert.equal(policy(over, 'maxCollectionItems').verdict, 'fail');
  const at = built(copyOf(MONTHS_APP, { [CONTRACT]: [[EXEMPT, ', page: false, maxItems: 50 }),']], [VIEW]: [[MONTHS_BOUND, 'bind="report.months" itemKey="id" maxItems={50}']] }));
  assert.deepEqual(codes(at.diagnostics), [], show(at.diagnostics));
  assert.match(policy(at, 'pageSize').detail, /report\/months ≤ 50 \(needed: the view shows up to 50\)$/);
});

test('refused: a build changed so that the exemption has no valid bound, or the list no bound at all', () => {
  const contract = '.luxel/events.json';
  const manifestFile = 'manifests/report.json';
  const months = (m) => m.zones.find((z) => z.zoneId === 'months').collection;
  const cases = [
    ['the exemption without its bound', contract, (c) => delete c.views.report.zones.months.maxItems, 'LUXEL-E048'],
    ['a bound over the protocol limit', contract, (c) => (c.views.report.zones.months.maxItems = 100_000), 'LUXEL-E048'],
    ['a bound that is not a number', contract, (c) => (c.views.report.zones.months.maxItems = '12'), 'LUXEL-E048'],
    ['a bound that is not an integer', contract, (c) => (c.views.report.zones.months.maxItems = 12.5), 'LUXEL-E048'],
    ['a bound under what the view shows', contract, (c) => (c.views.report.zones.months.maxItems = 11), 'LUXEL-E048'],
    ['page: true', contract, (c) => (c.views.report.zones.months.page = true), 'LUXEL-E048'],
    ['page: "false"', contract, (c) => (c.views.report.zones.months.page = 'false'), 'LUXEL-E048'],
    ['the view showing more than the declared bound', manifestFile, (m) => (months(m).maxItems = 13), 'LUXEL-E048'],
    ['a list with no bound at all', manifestFile, (m) => delete months(m).maxItems, 'LUXEL-E022'],
    ['a list with a bound over the protocol limit', manifestFile, (m) => (months(m).maxItems = 100_000), 'LUXEL-E022'],
  ];
  for (const [what, file, change, code] of cases) {
    const root = copyOf(MONTHS_APP);
    assert.deepEqual(codes(built(root).diagnostics), [], `${what}: the control`);
    rewrite(root, file, change);
    const report = checkProject({ dir: root });
    assert.equal(report.ok, false, `${what}: luxel check accepted it`);
    assert.ok(codes(report.diagnostics).includes(code), `${what}: expected ${code}\n${show(report.diagnostics)}`);
    if (code === 'LUXEL-E048') {
      const d = errorsOf(report.diagnostics).find((e) => e.code === code);
      assert.match(d.message, /its exemption in the contract is not valid: page: false needs maxItems, an integer from 1 to 512 that the view's maxItems does not exceed\.$/, what);
      assert.match(d.suggestion, /collection\(\{ …, page: false, maxItems: \d+ \}\)/, what);
      assert.equal(policy(report, 'pageSize').verdict, 'fail', what);
    }
  }
});
