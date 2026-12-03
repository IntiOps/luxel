// Client side of POST /api/transfer, shared by TransferView (/transfer) and
// SecureTransferView (Scenario A). The server re-validates everything
// (shared/server/business.mjs); this only gives immediate feedback.
import { type FormEvent, useRef, useState } from 'react';
import { formatCents } from './format';
import type { TransferResult } from './types';

const TRANSFER_ENDPOINT = '/api/transfer';
const MAX_RECIPIENT_LENGTH = 80;

export interface TransferRequest {
  recipient: string;
  amountCents: number;
}

export interface Receipt {
  transactionId: string;
  recipient: string;
  amountCents: number;
  newBalanceCents: number;
}

export type TransferState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'success'; receipt: Receipt }
  | { status: 'error'; message: string };

/**
 * "250", "250.5", "250,50" → integer cents, by string arithmetic (money is never
 * a float). Same rules as business.parseAmountToCents on the server.
 */
export function parseAmountInput(input: string): number | null {
  const match = /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(input.trim());
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

export function validateTransferInput(
  recipient: string,
  amountInput: string,
  balanceCents: number,
): { ok: true; request: TransferRequest } | { ok: false; message: string } {
  const trimmed = recipient.trim();
  if (trimmed === '') return { ok: false, message: 'Indica el destinatario.' };
  if (trimmed.length > MAX_RECIPIENT_LENGTH) return { ok: false, message: 'El destinatario no es válido.' };
  const amountCents = parseAmountInput(amountInput);
  if (amountCents === null) return { ok: false, message: 'Ingresa un monto válido con hasta dos decimales.' };
  if (amountCents <= 0) return { ok: false, message: 'El monto debe ser mayor que cero.' };
  if (amountCents > balanceCents) {
    return { ok: false, message: `El monto supera tu saldo disponible (${formatCents(balanceCents)}).` };
  }
  return { ok: true, request: { recipient: trimmed, amountCents } };
}

/** The request may or may not have reached the server: retry with the same key. */
export class NetworkError extends Error {}

export function newIdempotencyKey(): string {
  return crypto.randomUUID().replaceAll('-', '');
}

function isTransferResult(value: unknown): value is TransferResult {
  if (typeof value !== 'object' || value === null) return false;
  const c = value as Record<string, unknown>;
  return (
    typeof c['transactionId'] === 'string' &&
    Number.isSafeInteger(c['amountCents']) &&
    Number.isSafeInteger(c['newBalanceCents'])
  );
}

async function errorMessage(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    if (typeof body === 'object' && body !== null && typeof (body as { error?: unknown }).error === 'string') {
      return (body as { error: string }).error;
    }
  } catch {
    // Non-JSON error body: fall through to the generic message.
  }
  return `La operación fue rechazada (HTTP ${response.status}).`;
}

/**
 * The session travels in the HttpOnly cookie (credentials: 'same-origin'); the
 * CSRF token goes in a header; the idempotency key makes a retry safe.
 */
export async function postTransfer(request: TransferRequest, csrfToken: string, idempotencyKey: string): Promise<TransferResult> {
  let response: Response;
  try {
    response = await fetch(TRANSFER_ENDPOINT, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrfToken,
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(request),
    });
  } catch {
    throw new NetworkError('No se pudo contactar al servidor. Revisa tu conexión e inténtalo de nuevo.');
  }
  if (response.status === 401) throw new Error('Tu sesión expiró. Vuelve a iniciar sesión.');
  if (!response.ok) throw new Error(await errorMessage(response));
  const body: unknown = await response.json();
  if (!isTransferResult(body) || body.amountCents !== request.amountCents) {
    throw new Error('El servidor devolvió una respuesta inesperada.');
  }
  return body;
}

/** Form state + submit handler for a transfer form. */
export function useTransfer({ initialBalanceCents, csrfToken }: { initialBalanceCents: number; csrfToken: string }) {
  const [balanceCents, setBalanceCents] = useState<number>(initialBalanceCents);
  const [recipient, setRecipient] = useState<string>('');
  const [amount, setAmount] = useState<string>('');
  const [state, setState] = useState<TransferState>({ status: 'idle' });
  // One key per user intent: kept across a network failure, replaced after any answer.
  const pendingKey = useRef<string | null>(null);
  const isLoading = state.status === 'loading';

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (isLoading) return;
    const validation = validateTransferInput(recipient, amount, balanceCents);
    if (!validation.ok) {
      setState({ status: 'error', message: validation.message });
      return;
    }
    pendingKey.current ??= newIdempotencyKey();
    setState({ status: 'loading' });
    try {
      const result = await postTransfer(validation.request, csrfToken, pendingKey.current);
      pendingKey.current = null;
      setBalanceCents(result.newBalanceCents);
      setRecipient('');
      setAmount('');
      setState({
        status: 'success',
        receipt: {
          transactionId: result.transactionId,
          recipient: validation.request.recipient,
          amountCents: result.amountCents,
          newBalanceCents: result.newBalanceCents,
        },
      });
    } catch (error) {
      if (!(error instanceof NetworkError)) pendingKey.current = null;
      setState({ status: 'error', message: error instanceof Error ? error.message : 'Ocurrió un error inesperado.' });
    }
  };

  return { balanceCents, recipient, setRecipient, amount, setAmount, state, isLoading, submit };
}
