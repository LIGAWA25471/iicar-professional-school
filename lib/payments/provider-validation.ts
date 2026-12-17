export type PaymentDecision = 'success' | 'failed' | 'pending' | 'invalid'

type PaystackTransaction = {
  reference?: unknown
  status?: unknown
  amount?: unknown
  currency?: unknown
}

export function classifyPaystackTransaction(
  transaction: PaystackTransaction | null | undefined,
  expectedReference: string,
  expectedAmountCents: number,
  expectedCurrency: string,
): PaymentDecision {
  if (!transaction || transaction.reference !== expectedReference) return 'invalid'

  const status = String(transaction.status ?? '').trim().toLowerCase()
  if (['failed', 'abandoned', 'reversed', 'cancelled'].includes(status)) return 'failed'
  if (status !== 'success') return 'pending'

  const amount = Number(transaction.amount)
  const currency = String(transaction.currency ?? '').trim().toUpperCase()
  return Number.isSafeInteger(amount)
    && amount === expectedAmountCents
    && currency === expectedCurrency.trim().toUpperCase()
    ? 'success'
    : 'invalid'
}

export function classifyKopoKopoPayment(
  statusValue: unknown,
  amountValue: unknown,
  expectedAmountCents: number,
  currencyValue: unknown,
): PaymentDecision {
  const status = String(statusValue ?? '').trim().toLowerCase()
  if (['failed', 'cancelled'].includes(status)) return 'failed'
  if (!['success', 'received'].includes(status)) return 'pending'

  const amountInCents = Number(amountValue) * 100
  const currency = String(currencyValue ?? '').trim().toUpperCase()
  return Number.isSafeInteger(amountInCents)
    && amountInCents === expectedAmountCents
    && currency === 'KES'
    ? 'success'
    : 'invalid'
}
