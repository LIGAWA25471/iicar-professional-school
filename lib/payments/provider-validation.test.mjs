import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyKopoKopoPayment, classifyPaystackTransaction } from './provider-validation.ts'
import { activatePaidEnrollment } from './enrollment.ts'

test('Paystack successful charge requires matching reference, amount, and currency', () => {
  assert.equal(classifyPaystackTransaction(
    { reference: 'ref-1', status: 'success', amount: 150000, currency: 'KES' },
    'ref-1', 150000, 'KES',
  ), 'success')
  assert.equal(classifyPaystackTransaction(
    { reference: 'ref-1', status: 'success', amount: 149999, currency: 'KES' },
    'ref-1', 150000, 'KES',
  ), 'invalid')
  assert.equal(classifyPaystackTransaction(
    { reference: 'other-ref', status: 'success', amount: 150000, currency: 'KES' },
    'ref-1', 150000, 'KES',
  ), 'invalid')
  assert.equal(classifyPaystackTransaction(
    { reference: 'ref-1', status: 'success', amount: 150000, currency: 'USD' },
    'ref-1', 150000, 'KES',
  ), 'invalid')
})

test('Paystack failed and pending statuses do not mark a payment successful', () => {
  assert.equal(classifyPaystackTransaction(
    { reference: 'ref-1', status: 'FAILED', amount: 150000, currency: 'KES' },
    'ref-1', 150000, 'KES',
  ), 'failed')
  assert.equal(classifyPaystackTransaction(
    { reference: 'ref-1', status: 'ongoing', amount: 150000, currency: 'KES' },
    'ref-1', 150000, 'KES',
  ), 'pending')
})

test('KopoKopo confirms only successful KES payments for the exact amount', () => {
  assert.equal(classifyKopoKopoPayment('Received', 1500, 150000, 'KES'), 'success')
  assert.equal(classifyKopoKopoPayment('Success', 1499, 150000, 'KES'), 'invalid')
  assert.equal(classifyKopoKopoPayment('Success', 1500, 150000, 'USD'), 'invalid')
  assert.equal(classifyKopoKopoPayment('Cancelled', 1500, 150000, 'KES'), 'failed')
  assert.equal(classifyKopoKopoPayment('Pending', 1500, 150000, 'KES'), 'pending')
})

test('verified payment creates an active enrollment when one is missing', async () => {
  const inserted = []
  const adminDb = {
    from: () => ({
      select() { return this },
      eq() { return this },
      maybeSingle: async () => ({ data: null, error: null }),
      insert: async (row) => { inserted.push(row); return { error: null } },
    }),
  }

  const result = await activatePaidEnrollment(adminDb, 'student-1', 'program-1', '2026-12-17T12:00:00.000Z')

  assert.equal(result.error, null)
  assert.deepEqual(inserted, [{
    student_id: 'student-1',
    program_id: 'program-1',
    status: 'active',
    enrolled_at: '2026-12-17T12:00:00.000Z',
  }])
})

test('recovery does not downgrade a completed enrollment', async () => {
  let updates = 0
  const query = {
    select() { return this },
    eq() { return this },
    maybeSingle: async () => ({ data: { id: 'enrollment-1', status: 'completed' }, error: null }),
    update() { updates += 1; return this },
  }
  const adminDb = { from: () => query }

  const result = await activatePaidEnrollment(adminDb, 'student-1', 'program-1')

  assert.equal(result.error, null)
  assert.equal(updates, 0)
})
