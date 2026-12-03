// D3 (Sprint 12.3, ADR-061): "renaming a state field with the editor's rename updates every
// binding". The editor's rename is the language server's `textDocument/rename` (TypeScript's own
// server, `tsc --lsp --stdio`), asked here for each state field of the fixture's contacts screen.
// The edits it returns are applied to a copy of the app; the copy must type-check and bind the new
// name in the view (the handlers' values are covered by the type check: a value under the old name
// is an error). Control: the same rename done by
// hand on the declaration only is a type error.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(import.meta.dirname, '..', '..');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TSC = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
const SCREEN = join('src', 'screens', 'contacts.screen.tsx');
// Next to the fixture: the copies resolve @luxel-framework/* the way it does.
const TMP = join(ROOT, 'tests', 'fixtures', '.tmp-screen-rename');
mkdirSync(TMP, { recursive: true });
after(() => rmSync(TMP, { recursive: true, force: true }));

function copyOfApp() {
  const root = mkdtempSync(join(TMP, 'app-'));
  cpSync(FIXTURE, root, { recursive: true });
  return root;
}
const typeErrors = (root) => {
  const run = spawnSync(process.execPath, [TSC, '-p', join(root, 'tsconfig.json'), '--pretty', 'false'], { encoding: 'utf8' });
  return run.status === 0 ? [] : (run.stdout + run.stderr).split('\n').filter((line) => line.includes('error TS'));
};

/** One rename request to TypeScript's language server; resolves with the workspace edit. */
function rename(root, file, position, newName) {
  return new Promise((resolve, reject) => {
    const server = spawn(process.execPath, [TSC, '--lsp', '--stdio'], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => { server.kill(); reject(new Error('the language server did not answer in 60 s')); }, 60_000);
    const send = (message) => {
      const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }));
      server.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
      server.stdin.write(body);
    };
    const uri = pathToFileURL(file).href;
    let buffer = Buffer.alloc(0);
    server.stdout.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const head = buffer.indexOf('\r\n\r\n');
        if (head < 0) return;
        const length = Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, head).toString())?.[1]);
        if (buffer.length < head + 4 + length) return;
        const message = JSON.parse(buffer.subarray(head + 4, head + 4 + length).toString());
        buffer = buffer.subarray(head + 4 + length);
        if (message.id === 1) {
          send({ method: 'initialized', params: {} });
          send({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'typescriptreact', version: 1, text: readFileSync(file, 'utf8') } } });
          send({ id: 2, method: 'textDocument/rename', params: { textDocument: { uri }, position, newName } });
        } else if (message.id === 2) {
          clearTimeout(timer);
          server.kill();
          if (message.error) reject(new Error(`rename refused: ${message.error.message}`));
          else resolve(message.result);
        } else if (message.id !== undefined && message.method) {
          // A request from the server (configuration, capability registration): answer with nothing.
          send({ id: message.id, result: null });
        }
      }
    });
    server.on('error', (error) => { clearTimeout(timer); reject(error); });
    send({ id: 1, method: 'initialize', params: { processId: process.pid, rootUri: pathToFileURL(root).href, workspaceFolders: [{ uri: pathToFileURL(root).href, name: 'app' }], capabilities: { workspace: { workspaceEdit: { documentChanges: true } } } } });
  });
}

/** Applies a workspace edit to the files on disk; returns the files it changed. */
function apply(edit) {
  const perFile = new Map();
  for (const [uri, edits] of Object.entries(edit.changes ?? {})) perFile.set(uri, edits);
  for (const change of edit.documentChanges ?? []) if (change.textDocument) perFile.set(change.textDocument.uri, [...(perFile.get(change.textDocument.uri) ?? []), ...change.edits]);
  const changed = [];
  for (const [uri, edits] of perFile) {
    const file = fileURLToPath(uri);
    const lines = readFileSync(file, 'utf8').split('\n');
    const offset = (p) => lines.slice(0, p.line).reduce((sum, line) => sum + line.length + 1, 0) + p.character;
    let text = lines.join('\n');
    for (const e of [...edits].sort((a, b) => offset(b.range.start) - offset(a.range.start))) text = text.slice(0, offset(e.range.start)) + e.newText + text.slice(offset(e.range.end));
    writeFileSync(file, text);
    changed.push(file);
  }
  return changed;
}

const source = readFileSync(join(FIXTURE, SCREEN), 'utf8');
const positionOf = (needle) => {
  const at = source.indexOf(needle);
  assert.ok(at > 0 && source.indexOf(needle, at + 1) === -1, `"${needle}" is in the screen once`);
  const before = source.slice(0, at).split('\n');
  return { line: before.length - 1, character: before.at(-1).length };
};

test('the fixture type-checks as written (the control)', () => {
  assert.deepEqual(typeErrors(copyOfApp()), []);
});

for (const [field, declaration] of [
  ['summary', 'summary: text(),'],
  ['rows', "rows: collection({ key: 'id', fields: { name: text(), email: text(), added: text() } }),"],
  ['pages', "pages: collection({ key: 'id', fields: { label: text() } }),"],
]) {
  test(`the editor's rename of the state field "${field}" updates its binding and its values; the result type-checks`, async () => {
    assert.ok(source.includes(`bind={state.${field}}`), 'the view binds the field');
    const root = copyOfApp();
    const renamed = `${field}Renamed`;
    const edit = await rename(root, join(root, SCREEN), positionOf(declaration), renamed);
    assert.ok(edit, 'the language server returned no edit');
    const changed = apply(edit);
    for (const file of changed) assert.ok(file.startsWith(join(root, 'src')), `the rename changed a file outside the app's sources: ${file}`);
    const after = readFileSync(join(root, SCREEN), 'utf8');
    assert.ok(after.includes(`bind={state.${renamed}}`), 'the binding in the view was not renamed');
    assert.ok(!new RegExp(`\\bstate\\.${field}\\b`).test(after), `the view still reads state.${field}`);
    assert.ok(after.includes(declaration.replace(field, renamed)) && !after.includes(declaration), 'the declaration was not renamed');
    // A message with the same name as a state field is another thing: the rename leaves it alone.
    assert.ok(after.includes('summary: plural({'), 'the rename changed the message "summary"');
    assert.deepEqual(typeErrors(root), [], 'the renamed screen does not type-check');
  });
}

test('the control of the rename: renaming only the declaration by hand is a type error in the screen', () => {
  const root = copyOfApp();
  const at = source.indexOf('summary: text(),');
  writeFileSync(join(root, SCREEN), `${source.slice(0, at)}summaryRenamed${source.slice(at + 'summary'.length)}`);
  const errors = typeErrors(root);
  assert.ok(errors.some((e) => e.includes('contacts.screen.tsx')), `a half-done rename type-checks: ${errors.join('\n')}`);
});
