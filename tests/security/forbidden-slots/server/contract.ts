import { allow, collection, defineContract, status, text } from '@luxel-framework/compiler/config';

const view = { subject: 'none',
  lockScope: 'user' as const,
  load: allow(['user']),
  state: { list: { rows: collection({ key: 'id', fields: { label: text(), url: text(), css: text(), name: text(), state: status(['on', 'off']) } }) } },
  events: { 'row.open': allow(['user'], { target: 'own', refs: { param: 'row' } }) },
};
const NAMES = ['control', 'f01-id', 'f02-name', 'f03-style', 'f04-srcdoc', 'f05-onclick', 'f06-href', 'f07-src', 'f08-formaction', 'f09-free-data', 'f10-free-title', 'f11-free-aria', 'f12-onmouseover', 'f13-xlink', 'f14-classname'];
export default defineContract(Object.fromEntries(NAMES.map((n) => [n, view])));
