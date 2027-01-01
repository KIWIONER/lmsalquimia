import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { validatePdfStructureAndPages } from '@/lib/security/pdfUploadValidation';
import { isS3KeyScopedToTenant } from '@/lib/aws/jobContracts';

const mockGetUser = vi.fn();
const mockGetSupabaseAdminClient = vi.fn();
const mockS3Send = vi.fn().mockResolvedValue({});

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: {
      getUser: (...args: unknown[]) => mockGetUser(...args),
    },
  }),
}));

vi.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdminClient: () => mockGetSupabaseAdminClient(),
}));

vi.mock('@/lib/aws/clients', () => ({
  getS3BucketName: () => 'test-bucket',
  getS3Client: () => ({ send: mockS3Send }),
  getSQSClient: () => ({ send: vi.fn().mockResolvedValue({}) }),
  getSQSQueueUrl: () => 'https://sqs.eu-west-1.amazonaws.com/123456/test',
}));

vi.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: vi.fn().mockResolvedValue('https://signed.example/put'),
}));

import { POST as presignPost } from '@/app/api/storage/presign/route';

function makeAuthUser(role: 'student' | 'teacher' | 'admin', id: string) {
  return {
    data: {
      user: {
        id,
        email: `${id}@centro.test`,
        app_metadata: { role, approved: true },
      },
    },
  };
}

describe('PR 7 · Zona 1: presign RBAC, tenant_id fail-closed y validación PDF', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('alumno llamando a /api/storage/presign recibe 403', async () => {
    mockGetUser.mockResolvedValueOnce(makeAuthUser('student', 'stu-1'));
    const res = await presignPost(
      new NextRequest('http://localhost:3000/api/storage/presign', {
        method: 'POST',
        body: JSON.stringify({
          operation: 'upload',
          prefix: 'uploads/pdfs',
          fileName: 'tema1.pdf',
          contentType: 'application/pdf',
          sizeBytes: 1024,
        }),
      })
    );
    expect(res.status).toBe(403);
  });

  it('presign devuelve 403 fail-closed si el docente no tiene tenant_id', async () => {
    mockGetUser.mockResolvedValueOnce(makeAuthUser('teacher', 'teacher-1'));
    mockGetSupabaseAdminClient.mockReturnValueOnce({
      schema: () => ({
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { tenant_id: '' }, error: null }),
            }),
          }),
        }),
      }),
    });

    const res = await presignPost(
      new NextRequest('http://localhost:3000/api/storage/presign', {
        method: 'POST',
        body: JSON.stringify({
          operation: 'upload',
          prefix: 'uploads/pdfs',
          fileName: 'tema1.pdf',
          contentType: 'application/pdf',
          sizeBytes: 1024,
        }),
      })
    );
    expect(res.status).toBe(403);
  });

  it('presign prefija la clave S3 con tenants/<tenant_id>/ server-side', async () => {
    mockGetUser.mockResolvedValueOnce(makeAuthUser('teacher', 'teacher-1'));
    mockGetSupabaseAdminClient.mockReturnValueOnce({
      schema: () => ({
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { tenant_id: 'centro-alfa' }, error: null }),
            }),
          }),
        }),
      }),
    });

    const res = await presignPost(
      new NextRequest('http://localhost:3000/api/storage/presign', {
        method: 'POST',
        body: JSON.stringify({
          operation: 'upload',
          prefix: 'uploads/pdfs',
          fileName: 'tema1.pdf',
          contentType: 'application/pdf',
          sizeBytes: 2048,
        }),
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.key.startsWith('tenants/centro-alfa/uploads/pdfs/')).toBe(true);
    expect(isS3KeyScopedToTenant(body.key, 'centro-alfa')).toBe(true);
    expect(isS3KeyScopedToTenant(body.key, 'centro-beta')).toBe(false);
  });

  it('validatePdfStructureAndPages rechaza PDF cifrado, corrupto y exceso de páginas', () => {
    expect(validatePdfStructureAndPages(Buffer.from('no es pdf'))).toContain('%PDF-');
    expect(
      validatePdfStructureAndPages(Buffer.from('%PDF-1.7\n/Type /Page\n/Encrypt 1 0 R\n'))
    ).toContain('cifrados');
    expect(
      validatePdfStructureAndPages(Buffer.from('%PDF-1.7\n/Type /Page\n/Type /Page\n'), 1)
    ).toContain('límite máximo');
    expect(
      validatePdfStructureAndPages(Buffer.from('%PDF-1.7\n/Type /Page\n/Type /Page\n'), 5)
    ).toBeNull();
  });
});
