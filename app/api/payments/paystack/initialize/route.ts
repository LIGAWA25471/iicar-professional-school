import { NextResponse } from 'next/server'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import crypto from 'crypto'

export async function POST(request: Request) {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { programId, email, fullName } = await request.json()

    if (!programId || !email || !fullName) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }

    const adminDb = createAdminClient()
    const { data: program, error: programError } = await adminDb
      .from('programs')
      .select('id, price_cents, is_published')
      .eq('id', programId)
      .single()

    if (programError || !program || !program.is_published) {
      return NextResponse.json({ error: 'Program not available for enrollment' }, { status: 404 })
    }

    if (!Number.isInteger(program.price_cents) || program.price_cents <= 0) {
      return NextResponse.json({ error: 'Program does not have a payable price' }, { status: 400 })
    }

    const { data: existingEnrollment } = await adminDb
      .from('enrollments')
      .select('status')
      .eq('student_id', user.id)
      .eq('program_id', programId)
      .maybeSingle()

    if (existingEnrollment?.status === 'active' || existingEnrollment?.status === 'completed') {
      return NextResponse.json({ error: 'You are already enrolled in this program' }, { status: 409 })
    }

    const amountCents = program.price_cents
    const publicKey = process.env.PAYSTACK_PUBLIC_KEY
    
    if (!publicKey) {
      return NextResponse.json(
        { error: 'Payment gateway not configured. Please contact support.' },
        { status: 500 }
      )
    }

    // Generate unique reference
    const reference = `IICAR-${Date.now()}-${Math.random().toString(36).substr(2, 9).toUpperCase()}`

    // Create payment record using the trusted program price, not the browser amount.
    const { data: payment, error: paymentError } = await adminDb
      .from('payments')
      .insert({
        student_id: user.id,
        program_id: programId,
        amount_cents: amountCents,
        currency: 'KES',
        status: 'pending',
        paystack_reference: reference,
        created_at: new Date().toISOString(),
      })
      .select('id')
      .single()

    if (paymentError) {
      console.error('[IICAR] Payment record creation error:', paymentError)
      return NextResponse.json(
        { error: 'Failed to create payment record' },
        { status: 500 }
      )
    }

    return NextResponse.json({
      success: true,
      reference: reference,
      publicKey: publicKey,
      amountCents,
      email: email,
      fullName: fullName,
    })
  } catch (error) {
    console.error('[IICAR] Paystack initialization error:', error)
    return NextResponse.json(
      { error: 'Payment initialization failed' },
      { status: 500 }
    )
  }
}
