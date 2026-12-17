import { NextResponse } from 'next/server'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { activatePaidEnrollment } from '@/lib/payments/enrollment'
import { classifyPaystackTransaction } from '@/lib/payments/provider-validation'

export async function POST(request: Request) {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ status: 'error', message: 'Unauthorized' }, { status: 401 })

    const body = await request.json().catch(() => null)
    const reference = typeof body?.reference === 'string' ? body.reference.trim() : ''
    if (!reference || reference.length > 128) {
      return NextResponse.json({ status: 'error', message: 'Invalid payment reference' }, { status: 400 })
    }

    const secretKey = process.env.PAYSTACK_SECRET_KEY
    if (!secretKey) {
      return NextResponse.json({ status: 'error', message: 'Payment gateway not configured' }, { status: 500 })
    }

    const adminDb = createAdminClient()
    const { data: payment, error: paymentLookupError } = await adminDb
      .from('payments')
      .select('id, student_id, program_id, amount_cents, currency, status, paid_at')
      .eq('paystack_reference', reference)
      .eq('student_id', user.id)
      .maybeSingle()

    if (paymentLookupError || !payment) {
      return NextResponse.json({ status: 'error', message: 'Payment record not found' }, { status: 404 })
    }
    if (payment.status === 'refunded') {
      return NextResponse.json({ status: 'failed', message: 'This payment was refunded' }, { status: 409 })
    }

    const verifyResponse = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
      { headers: { Authorization: `Bearer ${secretKey}` }, cache: 'no-store' },
    )

    if (!verifyResponse.ok) {
      console.error('[IICAR] Paystack verification API returned:', verifyResponse.status)
      return NextResponse.json({ status: 'error', message: 'Payment verification is temporarily unavailable' }, { status: 502 })
    }

    const verificationData = await verifyResponse.json()
    const transaction = verificationData?.data
    const decision = verificationData?.status
      ? classifyPaystackTransaction(
          transaction,
          reference,
          payment.amount_cents,
          payment.currency ?? 'KES',
        )
      : 'invalid'

    if (decision === 'invalid') {
      console.error('[IICAR] Paystack transaction validation failed for payment:', payment.id)
      return NextResponse.json({ status: 'error', message: 'Payment could not be validated' }, { status: 409 })
    }

    if (decision === 'failed') {
      if (payment.status !== 'paid') {
        const { error: failError } = await adminDb
          .from('payments')
          .update({ status: 'failed' })
          .eq('id', payment.id)
          .eq('status', 'pending')
        if (failError) {
          console.error('[IICAR] Failed to persist unsuccessful payment:', failError.message)
          return NextResponse.json({ status: 'error', message: 'Could not update payment status' }, { status: 500 })
        }
      }
      return NextResponse.json({ status: 'failed', message: 'Payment was not successful' })
    }

    if (decision === 'pending') {
      return NextResponse.json({ status: 'pending', message: 'Payment is still processing' }, { status: 202 })
    }

    const confirmedAmount = Number(transaction.amount)

    const paidAt = payment.paid_at ?? new Date().toISOString()
    const { data: updatedPayment, error: updateError } = await adminDb
      .from('payments')
      .update({ status: 'paid', paid_at: paidAt, updated_at: new Date().toISOString() })
      .eq('id', payment.id)
      .neq('status', 'refunded')
      .select('id')
      .maybeSingle()

    if (updateError || !updatedPayment) {
      console.error('[IICAR] Payment update error:', updateError?.message ?? 'Payment is no longer payable')
      return NextResponse.json({ status: 'error', message: 'Payment could not be confirmed for enrollment' }, { status: 409 })
    }

    const enrollment = await activatePaidEnrollment(adminDb, payment.student_id, payment.program_id, paidAt)
    if (enrollment.error) {
      console.error('[IICAR] Enrollment activation error after verified payment:', enrollment.error.message)
      return NextResponse.json({ status: 'error', message: 'Payment confirmed; enrollment is being retried' }, { status: 503 })
    }

    return NextResponse.json({
      status: 'success',
      message: 'Payment verified and enrollment completed',
      data: {
        paymentId: payment.id,
        programId: payment.program_id,
        amount: confirmedAmount / 100,
        reference,
      },
    })
  } catch (error) {
    console.error('[IICAR] Payment verification error:', error)
    return NextResponse.json({ status: 'error', message: 'Payment verification failed' }, { status: 500 })
  }
}
