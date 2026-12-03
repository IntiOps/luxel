// Capability extensions (VSA-0001 §5.1). A manifest may carry, under
// `extensions`, data that only the implementer of one capability reads: the
// key is "<capability>@<major>" (e.g. "render.dom@1") and the capability must
// be declared in `requires` or `optional`. The core validates the payload only
// generically (bounded plain text, safe integers, no forbidden URL schemes);
// the payload's own closed grammar belongs to the extension and is checked by
// its ExtensionGrammar before anyone reads it. The core never interprets it.
import { EXTENSION_KEY } from './grammar.js';
import type { StaticManifest } from './messages.js';
import type { Result, ValidationError } from './schema.js';

export interface ExtensionGrammar<T> {
  /** "<capability>@<major>", e.g. "render.dom@1". */
  readonly key: string;
  /** Validates the payload against the manifest it belongs to (a core-valid manifest). */
  validate(payload: unknown, manifest: StaticManifest): Result<T>;
}

/** Splits "render.dom@1" into its capability name and major version. */
export function parseExtensionKey(key: string): { capability: string; major: number } | null {
  const match = EXTENSION_KEY.exec(key);
  return match ? { capability: match[1] as string, major: Number(match[2]) } : null;
}

/**
 * The validated payload of `grammar`'s extension in `manifest`; `null` when the
 * manifest has none. Implementers of a capability read their data only through this.
 */
export function readExtension<T>(manifest: StaticManifest, grammar: ExtensionGrammar<T>): Result<T> | null {
  const extensions = manifest.extensions;
  if (!extensions || !Object.hasOwn(extensions, grammar.key)) return null;
  return grammar.validate(extensions[grammar.key], manifest);
}

/**
 * For hosts and authoring tools, which see the whole manifest: every extension
 * must have a grammar in `grammars` and pass it (closed at authoring time).
 */
export function validateExtensions(manifest: StaticManifest, grammars: readonly ExtensionGrammar<unknown>[]): Result<StaticManifest> {
  const errors: ValidationError[] = [];
  for (const key of Object.keys(manifest.extensions ?? {})) {
    const grammar = grammars.find((g) => g.key === key);
    if (!grammar) {
      errors.push({ path: `$.extensions.${key}`, message: 'no grammar known for this extension' });
      continue;
    }
    const result = readExtension(manifest, grammar);
    if (result && !result.ok) {
      for (const error of result.errors) errors.push({ path: `$.extensions.${key}${error.path.slice(1)}`, message: error.message });
    }
  }
  return errors.length === 0 ? { ok: true, value: manifest } : { ok: false, errors };
}
