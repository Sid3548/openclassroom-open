/**
 * GET /api/credits — returns current user's credit status
 */

import { auth } from '@/auth';
import { getCreditStatus } from '@/lib/credits';
import { apiError, apiSuccess } from '@/lib/server/api-response';

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) {
    return apiError('UNAUTHORIZED', 401, 'Not signed in');
  }
  const status = await getCreditStatus(session.user.id);
  return apiSuccess({ ...status });
}
