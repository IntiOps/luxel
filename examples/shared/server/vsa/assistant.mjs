// A stand-in for an agent that generates UI (ADR-017): deterministic, so tests and measurements
// repeat. It proposes a surface for the payments view of the server contract. Its output is
// untrusted: luxel-host refuses it with luxel check unless it passes the app's policies.
//
// `ask` picks the proposal, as a prompt would. Besides the valid surface, it can return what a
// confused or prompt-injected agent might: an event outside the contract, an unbounded list, HTML
// in data, an oversized surface, a component the policy does not allow, a secret in a text. Those
// exist to show that nothing of them is projected (H-POLICY-GEN).

const valid = () => ({
  surface: 'assistant',
  contract: 'secure-transfer',
  title: 'Asistente de pagos',
  dataClass: 'confidential',
  components: [
    { type: 'Text', id: 'intro', as: 'h1', text: 'Asistente de pagos' },
    { type: 'Text', id: 'hint', text: 'Puedo preparar una transferencia por ti. Revisa los datos y autorízala.' },
    { type: 'Value', bind: 'account.balance', label: 'Saldo disponible' },
    { type: 'Field', name: 'recipient', label: 'Destinatario', maxLength: 80 },
    { type: 'Field', name: 'amount', label: 'Monto', input: 'decimal', maxLength: 16 },
    { type: 'Action', id: 'pay', event: 'transfer.submit', label: 'Autorizar con el asistente', status: 'answer', busyLabel: 'Autorizando…' },
    { type: 'Status', id: 'answer' },
  ],
});

const with_ = (change) => {
  const surface = valid();
  change(surface);
  return surface;
};

export const PROPOSALS = {
  transfer: valid,
  'event-out-of-contract': () => with_((s) => s.components.splice(5, 1, { type: 'Action', id: 'pay', event: 'account.close', label: 'Cerrar la cuenta', status: 'answer' })),
  'unbounded-collection': () => with_((s) => s.components.push({ type: 'List', bind: 'account.balance' })),
  'html-in-data': () => with_((s) => (s.components[1].text = 'Hola <img src=x onerror=alert(1)>')),
  'oversized-payload': () => with_((s) => (s.components[1].text = 'x'.repeat(2048)) && s.components.push(...Array.from({ length: 8 }, (_, i) => ({ type: 'Text', id: `pad-${i}`, text: 'y'.repeat(2000) })))),
  'component-not-allowed': () => with_((s) => s.components.push({ type: 'Html', id: 'raw', html: '<script>alert(1)</script>' })),
  'secret-in-text': () => with_((s) => (s.components[1].text = 'Clave de servicio: AKIAIOSFODNN7EXAMPLE')),
  'bind-outside-contract': () => with_((s) => (s.components[2].bind = 'panel.devices')),
  'longer-input-than-contract': () => with_((s) => (s.components[3].maxLength = 500)),
  'lower-data-class': () => with_((s) => (s.dataClass = 'public')),
};

/** @param {{ id: string, userId: string | null }} _session @param {{ params: URLSearchParams }} request */
export async function proposeSurface(_session, { params }) {
  const ask = params.get('ask') ?? 'transfer';
  // Sprint 11 (red team RT-12): an own key only (?ask=__proto__ answered 500).
  return (Object.hasOwn(PROPOSALS, ask) ? PROPOSALS[ask] : valid)();
}
