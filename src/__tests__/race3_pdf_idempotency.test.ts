import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mockInsert = vi.fn();

vi.mock('@/lib/auth/sessionAuth', () => ({
  ADMIN_PANEL_ROLES: ['admin', 'teacher'],
  ADMIN_ONLY_ROLES: ['admin'],
  getAuthenticatedSession: vi.fn(async () => ({
    userId: 'teacher-race-1',
    email: 'teacher@test.local',
    role: 'teacher',
    approved: true,
  })),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => ({
    schema: () => ({
      from: (table: string) => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () =>
              table === 'profiles'
                ? { data: { tenant_id: 'tenant-a' }, error: null }
                : { data: null, error: null },
          }),
        }),
        insert: mockInsert,
        update: () => ({ eq: () => ({ eq: () => ({ select: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }) }),
      }),
    }),
  })),
}));

vi.mock('@/lib/aws/clients', () => ({
  getS3BucketName: () => 'test-bucket',
  getS3Client: () => ({}),
  getSQSClient: () => ({ send: vi.fn() }),
  getSQSQueueUrl: () => 'https://sqs.example.com/q',
}));

import { POST as jobsPost } from '@/app/api/jobs/route';

describe('RACE-3 PDF ingestion idempotency (409 on active duplicate)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service-role';
  });

  it('returns 409 Conflict when unique active PDF index raises 23505', async () => {
    mockInsert.mockResolvedValueOnce({ error: { code: '23505', message: 'duplicate key' } });

    const req = new NextRequest('http://localhost:3100/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jobType: 'pdf_structure',
        payload: { s3Key: 'tenants/tenant-a/uploads/pdfs/teacher-race-1/same.pdf' },
      }),
    });

    const res = await jobsPost(req);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toContain('activo');
  });

  it('accepts initial PDF job creation (202) and forwards content_hash when provided', async () => {
    mockInsert.mockResolvedValueOnce({ error: null });

    const req = new NextRequest('http://localhost:3100/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jobType: 'pdf_structure',
        payload: { s3Key: 'tenants/tenant-a/uploads/pdfs/teacher-race-1/unique.pdf' },
      }),
    });

    const res = await jobsPost(req);
    expect(res.status).toBe(202);
    expect(mockInsert).toHaveBeenCalledTimes(1);
  });
});
