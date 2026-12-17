import { NextResponse, NextRequest } from 'next/server'
import { createAdminClient } from '@/lib/supabase/server'
import { getSTKPushStatus } from '@/lib/kopokopo'
import { activatePaidEnrollment } from '@/lib/payments/enrollment'
import { classifyKopoKopoPayment } from '@/lib/payments/provider-validation'

export async function POST(request: NextRequest) {
  const adminDb = createAdminClient()

  try {
    const body = await request.json()
    const resource = body?.event?.resource ?? {}
    const paymentId = typeof resource?.metadata?.payment_id === 'string'
      ? resource.metadata.payment_id
      : null
    const selfLink = typeof body?._links?.self === 'string' ? body._links.self : null

    if (!paymentId && !selfLink) {
      return NextResponse.json({ error: 'Payment reference missing' }, { status: 400 })
    }

    let paymentQuery = adminDb
      .from('payments')
      .select('id, student_id, program_id, amount_cents, currency, status, paid_at, kopokopo_location')
    paymentQuery = paymentId
      ? paymentQuery.eq('id', paymentId)
      : paymentQuery.eq('kopokopo_location', selfLink)

    const { data: payment, error: lookupError } = await paymentQuery.maybeSingle()
    if (lookupError || !payment) {
      console.error('[IICAR] KopoKopo callback payment lookup failed:', lookupError?.message)
      return NextResponse.json({ error: 'Payment not found' }, { status: 404 })
    }

    if (payment.status === 'refunded') {
      return NextResponse.json({ received: true })
    }

    const trustedLocation = payment.kopokopo_location
    if (!trustedLocation) {
      return NextResponse.json({ error: 'Provider status location missing' }, { status: 409 })
    }

    // Treat the callback only as a notification. Confirm payment state and value
    // against the provider API before changing local payment or enrollment state.
    const providerPayment = await getSTKPushStatus(trustedLocation)
    const decision = classifyKopoKopoPayment(
      providerPayment.status,
      providerPayment.amount,
      payment.amount_cents,
      payment.currency ?? 'KES',
    )

    if (decision === 'success') {

      const paidAt = payment.paid_at ?? new Date().toISOString()
      const { data: updatedPayment, error: updateError } = await adminDb
        .from('payments')
        .update({
          status: 'paid',
          paid_at: paidAt,
          kopokopo_reference: providerPayment.reference ?? resource?.reference ?? null,
        })
        .eq('id', payment.id)
        .in('status', ['pending', 'failed'])
        .select('id')
        .maybeSingle()

      if (updateError) {
        console.error('[IICAR] KopoKopo payment update failed:', updateError.message)
        return NextResponse.json({ error: 'Payment update failed' }, { status: 500 })
      }
      if (!updatedPayment && payment.status !== 'paid') {
        const { data: latestPayment, error: latestError } = await adminDb
          .from('payments')
          .select('status')
          .eq('id', payment.id)
          .single()
        if (latestError || latestPayment.status !== 'paid') {
          return NextResponse.json({ received: true })
        }
      }

      const enrollment = await activatePaidEnrollment(adminDb, payment.student_id, payment.program_id, paidAt)
      if (enrollment.error) {
        console.error('[IICAR] KopoKopo enrollment activation failed:', enrollment.error.message)
        return NextResponse.json({ error: 'Enrollment activation failed' }, { status: 500 })
      }
    } else if (decision === 'failed') {
      const { error: updateError } = await adminDb
        .from('payments')
        .update({ status: 'failed' })
        .eq('id', payment.id)
        .eq('status', 'pending')
      if (updateError) {
        console.error('[IICAR] KopoKopo failed payment update failed:', updateError.message)
        return NextResponse.json({ error: 'Payment update failed' }, { status: 500 })
      }
    } else if (decision === 'invalid') {
      console.error('[IICAR] KopoKopo amount or currency mismatch for payment:', payment.id)
      return NextResponse.json({ error: 'Provider payment amount mismatch' }, { status: 409 })
    }

    return NextResponse.json({ received: true })
  } catch (error) {
    console.error('[IICAR] KopoKopo callback verification failed:', error)
    return NextResponse.json({ error: 'Callback verification failed' }, { status: 502 })
  }
}
