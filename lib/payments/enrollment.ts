import type { createAdminClient } from '@/lib/supabase/server'

type AdminDb = ReturnType<typeof createAdminClient>

export async function activatePaidEnrollment(
  adminDb: AdminDb,
  studentId: string,
  programId: string,
  enrolledAt = new Date().toISOString(),
): Promise<{ error: Error | null }> {
  const { data: enrollment, error: lookupError } = await adminDb
    .from('enrollments')
    .select('id, status')
    .eq('student_id', studentId)
    .eq('program_id', programId)
    .maybeSingle()

  if (lookupError) return { error: new Error(lookupError.message) }
  if (enrollment?.status === 'completed' || enrollment?.status === 'active') {
    return { error: null }
  }

  if (enrollment) {
    const { error } = await adminDb
      .from('enrollments')
      .update({ status: 'active', enrolled_at: enrolledAt })
      .eq('id', enrollment.id)
    return { error: error ? new Error(error.message) : null }
  }

  const { error: insertError } = await adminDb.from('enrollments').insert({
    student_id: studentId,
    program_id: programId,
    status: 'active',
    enrolled_at: enrolledAt,
  })

  if (!insertError) return { error: null }

  // Concurrent callbacks may both observe no enrollment; resolve the unique-key race.
  if (insertError.code !== '23505') return { error: new Error(insertError.message) }

  const { data: racedEnrollment, error: raceLookupError } = await adminDb
    .from('enrollments')
    .select('id, status')
    .eq('student_id', studentId)
    .eq('program_id', programId)
    .maybeSingle()

  if (raceLookupError || !racedEnrollment) {
    return { error: new Error(raceLookupError?.message ?? 'Enrollment could not be recovered') }
  }
  if (racedEnrollment.status === 'completed' || racedEnrollment.status === 'active') {
    return { error: null }
  }

  const { error: updateError } = await adminDb
    .from('enrollments')
    .update({ status: 'active', enrolled_at: enrolledAt })
    .eq('id', racedEnrollment.id)

  return { error: updateError ? new Error(updateError.message) : null }
}
