// H-DEFINE-TYPES (Sprint 6, ADR-018): errors in handlers are found at compile time. Each case below
// is a handler mistake; the line after its `@ts-expect-error` must be a TypeScript error against
// the types `luxel build` generated for the lab (examples/03-luxel/.luxel/server.ts).
// tests/conformance/define-types.test.mjs checks that every case errors on its own line and that
// the correct handlers (the controls) compile.
import { defineEvent, defineLoad, events, views } from '../../../examples/03-luxel/.luxel/server.js';

// Control: a correct handler and a correct load compile.
export const control = defineEvent(events.transferSubmit, async ({ recipient, amount }, ctx) => {
  if (!amount) return ctx.reject('VALIDATION', 'Monto requerido.');
  return ctx.set('account.balance', 100).success('paymentAuthorized', amount, recipient, '$1.00', 'TX-1');
});
export const controlLoad = defineLoad(views.devicePanel, async (ctx) => ({
  'panel.summary': ctx.message('noneSelected'),
  'panel.devices': [{ id: 'd01', label: 'DEV-01' }],
}));
// Control (D7): a plural message is named by its key, without the category.
export const controlPlural = defineEvent(events.guideLineAdd, async (_input, ctx) => ctx.set('guide.count', ctx.plural('lines', 2, '2')));

export const cases = [
  defineEvent(events.transferSubmit, async (_input, ctx) =>
    // @ts-expect-error E1 unknown state path
    ctx.set('account.balanse', 100),
  ),
  defineEvent(events.transferSubmit, async (_input, ctx) =>
    // @ts-expect-error E2 money takes integer cents, not text
    ctx.set('account.balance', '1.00'),
  ),
  defineEvent(
    // @ts-expect-error E3 unknown event
    events.transferAuthorize,
    async (_input, ctx) => ctx.reject('VALIDATION', 'x'),
  ),
  defineEvent(events.transferSubmit, async (input, ctx) => {
    // @ts-expect-error E4 unknown input field
    const amount: string = input.amout;
    return ctx.reject('VALIDATION', amount);
  }),
  defineEvent(events.transferSubmit, async (_input, ctx) =>
    // @ts-expect-error E5 unknown message key
    ctx.success('paymentAuthorised', 'a', 'b', 'c', 'd'),
  ),
  defineEvent(events.transferSubmit, async (_input, ctx) =>
    // @ts-expect-error E6 wrong number of message arguments
    ctx.success('paymentAuthorized', 'a', 'b'),
  ),
  defineEvent(events.guideLineAdd, async (_input, ctx) =>
    // @ts-expect-error E12 (D7) unknown plural message
    ctx.set('guide.count', ctx.plural('line', 2, '2')),
  ),
  defineEvent(events.guideLineAdd, async (_input, ctx) =>
    // @ts-expect-error E13 (D7) a plural message is named without its category
    ctx.set('guide.count', ctx.plural('lines.other', 2, '2')),
  ),
  defineEvent(events.transferSubmit, async (_input, ctx) =>
    // @ts-expect-error E7 item() on a path that is not a collection
    ctx.item('account.balance', 'k1', {}),
  ),
  defineEvent(events.deviceSelect, async (_input, ctx) =>
    // @ts-expect-error E8 item field the collection does not declare
    ctx.item('panel.devices', 'd01', { name: 'DEV-01' }),
  ),
  defineEvent(events.deviceSelect, async (_input, ctx) =>
    // @ts-expect-error E9 collection item without its key
    ctx.set('panel.devices', [{ label: 'DEV-01' }]),
  ),
  defineEvent(events.transferSubmit, async (_input, ctx) =>
    // @ts-expect-error E10 refusal code that is not a business code
    ctx.reject('TEAPOT', 'x'),
  ),
  // @ts-expect-error E11 a handler returns ctx changes or ctx.reject(), not a plain object
  defineEvent(events.transferSubmit, async () => ({ balance: 100 })),
  defineEvent(events.transferSubmit, async (_input, ctx) => {
    // @ts-expect-error E12 transfer.submit carries no item key
    const key: string = ctx.param;
    return ctx.reject('VALIDATION', key);
  }),
  defineEvent(events.transferSubmit, async (_input, ctx) =>
    // @ts-expect-error E13 message of another view
    ctx.set('account.balance', 1).success('device', 'a', 'b', 'c'),
  ),
  // @ts-expect-error E14 a load returns state paths of its view only
  defineLoad(views.secureTransfer, async () => ({ 'account.balanse': 100 })),
  // @ts-expect-error E15 a load returns values of the declared type (money: cents)
  defineLoad(views.secureTransfer, async () => ({ 'account.balance': '$1.00' })),
];
