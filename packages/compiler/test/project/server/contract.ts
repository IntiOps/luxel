// Contract of the corpus project: the same state and events for every corpus view.
import { allow, collection, defineContract, money, text } from '@luxel-framework/compiler/config';

const view = {
  subject: 'none' as const,
  lockScope: 'user' as const,
  load: allow(['customer']),
  state: {
    account: { balance: money() },
    panel: { summary: text(), devices: collection({ key: 'id', fields: { label: text(), state: text() } }) },
  },
  // Sprint 7: every event has a policy; the device id is scoped.
  events: { 'transfer.submit': allow(['customer'], { target: 'own' }), 'device.select': allow(['customer'], { target: 'own', refs: { param: 'device' } }), 'device.restart': allow(['customer'], { target: 'own' }) },
};

const NAMES = [
  'e000-syntax',
  'e001-mouse-handler',
  'e001-onclick',
  'e002-react-import',
  'e003-hook-from-ui',
  'e003-use-state',
  'e004-button',
  'e004-class-component',
  'e004-div',
  'e005-duplicate-id',
  'e006-unknown-bind',
  'e007-unknown-event',
  'e008-collection-without-key',
  'e009-static-text-without-id',
  'e010-style-prop',
  'e011-field-type',
  'e012-missing-data-class',
  'e013-unknown-status',
  'e014-text-bound-to-collection',
  'e015-static-item-text',
  'e016-item-in-template-literal',
  'e017-text-in-stack',
  'e018-root-not-view',
  'e019-helper-throws',
  'e020-unresolved-import',
  'e021-event-conflict',
  'e022-markup-in-text',
  'e025-async-helper',
  'e026-non-deterministic',
  'e028-dynamic-attribute',
  'e029-collection-without-limit',
  'e066-logout-in-form'
];

export default defineContract({ features: view, ...Object.fromEntries(NAMES.map((name) => [name, view])) });
