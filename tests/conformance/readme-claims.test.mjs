import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));

// These numbers identify benchmark setup or document versions, or count trial
// repetitions. Screen counts and reported security checklist counts are checked.
const nonMeasurements = [
  /\bSprints? \d+(?:\.\d+)?(?:[–-]\d+(?:\.\d+)?)?\b/gi,
  /\b(?:4G|CPU ×\d+|ADR-\d+|Next\.js \d+|\d+ runs)\b/g,
  /\b(?:HTTP\/|VSA )\d+(?:\.\d+)*/g,
];

function numbers(text) {
  for (const pattern of nonMeasurements) text = text.replace(pattern, " ");
  // Compare digit strings exactly. Normalize grouped thousands by removing
  // spaces and read × and % as notation around numbers, wherever they occur.
  return Array.from(
    text.matchAll(/(?<![\p{L}\p{N}_.])\d+(?:[ \u2009\u202f\u00a0]\d{3})*(?:\.\d+)?(?![\p{L}\p{N}_]|\.\d)/gu),
    ([number]) => number.replace(/[ \u2009\u202f\u00a0]/g, ""),
  );
}

function table(markdown, heading, columns) {
  const lines = markdown.split(/\r?\n/);
  const start = lines.indexOf(heading);
  assert.notEqual(start, -1, `Missing heading "${heading}"`);
  const section = lines.slice(start + 1);
  const nextHeading = section.findIndex((line) => /^#{1,2}\s/.test(line));
  const body = nextHeading === -1 ? section : section.slice(0, nextHeading);
  const cells = (line) => line.trim().slice(1, -1).split(/(?<!\\)\|/).map((cell) => cell.trim());
  const isRow = (line) => /^\s*\|.*\|\s*$/.test(line);
  const header = body.findIndex((line) => isRow(line) && cells(line).join("|") === columns.join("|"));
  assert.notEqual(header, -1, `Missing table "${columns.join(" | ")}" under "${heading}"`);
  const separator = body[header + 1] ?? "";
  assert.ok(
    isRow(separator) && cells(separator).length === columns.length &&
      cells(separator).every((cell) => /^:?-{3,}:?$/.test(cell)),
    `Invalid table separator under "${heading}"`,
  );
  const rows = [];
  for (const line of body.slice(header + 2)) {
    if (!line.trimStart().startsWith("|")) break;
    assert.ok(isRow(line), `Malformed row under "${heading}": ${line}`);
    const row = cells(line);
    assert.equal(row.length, columns.length, `Wrong number of cells under "${heading}": ${line}`);
    rows.push(row);
  }
  assert.ok(rows.length, `No table rows under "${heading}"`);
  return rows;
}

test("extracts and normalizes measurement numbers without rounding", () => {
  assert.deepEqual(
    numbers("12 000 000 inputs, 1 173.8 B, 8 106 bytes, 276 ms, 10/10, 96 %, ×0.42, 0.42 ×, 0.29–0.35 ×"),
    ["12000000", "1173.8", "8106", "276", "10", "10", "96", "0.42", "0.42", "0.29", "0.35"],
  );
  assert.deepEqual(numbers("Sprint 12.1, 4G, CPU ×4, ADR-055, Next.js 16, 20 runs, HTTP/1.1, VSA 0.9; 9 screens"), ["9"]);
  assert.deepEqual(numbers("×0.417, 1.420, 142"), ["0.417", "1.420", "142"]);
  assert.ok(!numbers("×0.417, 1.420, 142").includes("0.42"));
});

test("every README table number appears in a cited claim", () => {
  const rows = table(readFileSync(join(root, "README.md"), "utf8"), "## Numbers, with their conditions", [
    "What", "Result", "Conditions", "Claim",
  ]);
  const claimRows = table(readFileSync(join(root, "docs/claims.md"), "utf8"), "## Claims", [
    "#", "Claim", "Evidence (criterion, sprint, commit)", "Conditions", "Against",
  ]);
  const claims = new Map();
  for (const [id, ...content] of claimRows) {
    assert.match(id, /^\d+$/, `Invalid claim number "${id}"`);
    assert.ok(!claims.has(id), `Duplicate claim ${id}`);
    claims.set(id, new Set(content.flatMap(numbers)));
  }

  const problems = [];
  for (const [name, result, conditions, citations] of rows) {
    const links = citations.split(",").map((link) => /^\[(\d+)\]\(docs\/claims\.md(?:#[^\s)]+)?\)$/.exec(link.trim()));
    assert.ok(links.every(Boolean), `Invalid claim citation for "${name}": ${citations}`);
    const ids = links.map((link) => link[1]);
    for (const id of ids) {
      assert.ok(claims.has(id), `Missing cited claim ${id} for "${name}"`);
    }
    for (const number of new Set(numbers(result).concat(numbers(conditions)))) {
      if (!ids.some((id) => claims.get(id).has(number))) {
        problems.push(`"${name}": ${number} is absent from cited claim(s) ${ids.join(", ")}`);
      }
    }
  }
  assert.equal(problems.length, 0, `Missing README numbers:\n${problems.join("\n")}`);
});

test("the published core filename and sizes match the runtime build", () => {
  const { modules: { core: { file, bytes, brotli } } } = JSON.parse(
    readFileSync(join(root, "packages/runtime/dist/runtime-manifest.json"), "utf8"),
  );
  assert.deepEqual({ file, bytes, brotli }, { file: "luxel-core.c8fc979f4925.js", bytes: 23066, brotli: 8144 });
  const grouped = (value) => value.toLocaleString("en-US").replaceAll(",", " ");
  const measurement = `${file}, ${grouped(bytes)} B raw and ${grouped(brotli)} B Brotli`;
  for (const path of ["README.md", "docs/claims.md", "site/src/views/claims.view.tsx"]) {
    assert.ok(readFileSync(join(root, path), "utf8").replaceAll("`", "").includes(measurement), path);
  }
});

test("README and launch files have no Sprint 12 placeholders", () => {
  const launch = join(root, "docs/launch");
  const files = [join(root, "README.md")];
  for (const entry of readdirSync(launch, { recursive: true, withFileTypes: true })) {
    if (!entry.isDirectory()) files.push(join(entry.parentPath, entry.name));
  }
  const matches = files.filter((file) => readFileSync(file, "utf8").includes("⟨S12"));
  assert.deepEqual(matches.map((file) => relative(root, file)), [], "Files with a Sprint 12 placeholder");
});
