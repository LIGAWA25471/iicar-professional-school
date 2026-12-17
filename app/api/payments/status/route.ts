import { NextResponse, NextRequest } from 'next/server'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { getSTKPushStatus } from '@/lib/kopokopo'
import { activatePaidEnrollment } from '@/lib/payments/enrollment'
import { classifyKopoKopoPayment } from '@/lib/payments/provider-validation'

// GET /api/payments/status?paymentId=xxx
// Used by the enrollment payment component to poll payment status
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const paymentId = searchParams.get('paymentId')

    if (!paymentId) {
      return NextResponse.json({ error: 'paymentId required' }, { status: 400 })
    }

    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const adminDb = createAdminClient()
    const { data: payment, error } = await adminDb
      .from('payments')
      .select('id, status, paid_at, kopokopo_reference, kopokopo_location, program_id, student_id, amount_cents, currency')
      .eq('id', paymentId)
      .eq('student_id', user.id)
      .single()

    if (error || !payment) {
      return NextResponse.json({ error: 'Payment not found' }, { status: 404 })
    }

    let currentStatus = payment.status
    let paidAt = payment.paid_at
    let providerReference = payment.kopokopo_reference

    if (currentStatus === 'pending' && payment.kopokopo_location) {
      try {
        const providerPayment = await getSTKPushStatus(payment.kopokopo_location)
        const decision = classifyKopoKopoPayment(
          providerPayment.status,
          providerPayment.amount,
          payment.amount_cents,
          payment.currency ?? 'KES',
        )

        if (decision === 'success') {
          const confirmedAt = new Date().toISOString()
          const { data: updatedPayment, error: updateError } = await adminDb
            .from('payments')
            .update({ status: 'paid', paid_at: confirmedAt, kopokopo_reference: providerPayment.reference ?? payment.kopokopo_reference })
            .eq('id', payment.id)
            .in('status', ['pending', 'failed'])
            .select('status, paid_at, kopokopo_reference')
            .maybeSingle()
          if (updateError) throw new Error(updateError.message)
          if (updatedPayment) {
            currentStatus = updatedPayment.status
            paidAt = updatedPayment.paid_at ?? confirmedAt
            providerReference = updatedPayment.kopokopo_reference ?? providerPayment.reference ?? null
          } else {
            const { data: latestPayment, error: latestError } = await adminDb
              .from('payments')
              .select('status, paid_at, kopokopo_reference')
              .eq('id', payment.id)
              .single()
            if (latestError) throw new Error(latestError.message)
            currentStatus = latestPayment.status
            paidAt = latestPayment.paid_at
            providerReference = latestPayment.kopokopo_reference
          }
        } else if (decision === 'failed') {
          const { error: updateError } = await adminDb
            .from('payments')
            .update({ status: 'failed' })
            .eq('id', payment.id)
            .eq('status', 'pending')
          if (updateError) throw new Error(updateError.message)
          currentStatus = 'failed'
        } else if (decision === 'invalid') {
          console.error('[IICAR] KopoKopo amount or currency mismatch for payment:', payment.id)
        }
      } catch (providerError) {
        console.error('[IICAR] KopoKopo status reconciliation failed:', providerError)
      }
    }

    if (currentStatus === 'paid') {
      const enrollment = await activatePaidEnrollment(
        adminDb,
        payment.student_id,
        payment.program_id,
        paidAt ?? new Date().toISOString(),
      )
      if (enrollment.error) {
        console.error('[IICAR] Enrollment recovery error:', enrollment.error.message)
        return NextResponse.json({ error: 'Payment confirmed; enrollment is being retried' }, { status: 503 })
      }
    }

    return NextResponse.json({
      status: currentStatus,
      paid_at: paidAt,
      reference: providerReference,
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
