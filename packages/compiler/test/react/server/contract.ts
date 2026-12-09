// The same state and events for every corpus view (one contract view per file in src/views).
import { allow, collection, defineContract, LOCAL, money, number, status, text } from '@luxel-framework/compiler/config';

const view = {
  subject: 'none' as const,
  lockScope: 'user' as const,
  load: allow(['user']),
  state: {
    cart: {
      total: money(),
      summary: text(),
      items: collection({ key: 'id', fields: { name: text(), qty: number({ min: 0, max: 999 }), price: money(), active: status(['on', 'off']), url: text() } }),
    },
  },
  events: {
    'cart.add': allow(['user'], { target: 'own' }),
    'item.remove': allow(['user'], { target: 'own', refs: { param: LOCAL } }),
  },
};

// One entry per corpus file (the contract runs from memory at build time: no directory listing).
const NAMES = [
  'r01-use-state',
  'r02-use-effect-fetch',
  'r03-onclick-logic',
  'r04-controlled-input',
  'r05-math-on-item',
  'r06-fetch-in-view',
  'r07-conditional-on-item',
  'r08-inline-style',
  'r09-dynamic-href',
  'r10-class-from-item',
  'r11-import-react',
  'r12-html-button',
  'r13-key-instead-of-itemkey',
  'r14-dangerously-set-html',
  'r15-use-session',
  'r16-use-router',
  'r17-async-server-component',
  'r18-today-in-view',
  'r19-format-money-in-view',
  'r20-use-memo',
  'r21-local-storage',
  'r22-on-submit',
  'r23-value-prop',
  'r24-ref-focus',
  'r25-env-in-view',
  'r26-window-location',
];

export default defineContract(Object.fromEntries(NAMES.map((name) => [name, view])));
