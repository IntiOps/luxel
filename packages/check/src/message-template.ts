import { type Diagnostic, diagnostic, type Location } from './diagnostics.js';

/** Authoring rule for message templates. The VSA grammar still accepts these templates. */
export function checkMessageTemplate(template: string, locate: () => Location): Diagnostic | undefined {
  if (/<\{\d\}/.test(template)) {
    return diagnostic('LUXEL-E022', locate(), 'A message placeholder must not immediately follow "<".', 'Put a space between "<" and the placeholder.');
  }
  return undefined;
}
