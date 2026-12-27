#!/usr/bin/env node
/**
 * Smoke test en vivo de aislamiento horizontal (IDOR) entre 2 cuentas student distintas.
 *
 * Verifica que la sesión B NO pueda leer recursos de la sesión A:
 *   - GET /api/jobs/<STUDENT_A_JOB_ID>         -> debe devolver 403 o 404 (nunca 200)
 *   - GET /api/storage/view?key=<STUDENT_A_KEY> -> debe devolver 403 o 404 (nunca 307/200)
 *
 * Uso con cookies ya obtenidas del navegador (sin exponer contraseñas):
 *   BASE_URL="http://localhost:3100" \
 *   STUDENT_A_COOKIE="sb-xxxx-auth-token=..." \
 *   STUDENT_B_COOKIE="sb-xxxx-auth-token=..." \
 *   STUDENT_A_JOB_ID="<uuid-del-job-de-A>" \
 *   STUDENT_A_S3_KEY="generated/reports/<userIdA>/reporte.pdf" \
 *   node scripts/smoke_idor_students.mjs
 *
 * Opcionalmente, en lugar de *_COOKIE puedes pasar:
 *   NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY,
 *   STUDENT_A_EMAIL, STUDENT_A_PASSWORD, STUDENT_B_EMAIL, STUDENT_B_PASSWORD
 */

const baseUrl = (process.env.BASE_URL || 'http://localhost:3100').replace(/\/+$/, '');
const jobIdA = process.env.STUDENT_A_JOB_ID?.trim() || '';
const s3KeyA = process.env.STUDENT_A_S3_KEY?.trim() || '';

if (!jobIdA && !s3KeyA) {
  console.error(
    'Error: indica al menos STUDENT_A_JOB_ID o STUDENT_A_S3_KEY para ejecutar el smoke test.'
  );
  process.exit(1);
}

function getProjectRefFromSupabaseUrl(supabaseUrl) {
  try {
    const host = new URL(supabaseUrl).hostname;
    return host.split('.')[0] || '';
  } catch {
    return '';
  }
}

async function signInAndBuildCookie(label, email, password) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const anonKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (!supabaseUrl || !anonKey || !email || !password) {
    throw new Error(
      `Faltan credenciales o variables Supabase para ${label} (o pasa ${label}_COOKIE).`
    );
  }

  const res = await fetch(`${supabaseUrl.replace(/\/+$/, '')}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ email, password }),
  });

  if (!res.ok) {
    throw new Error(`No se pudo autenticar ${label} en Supabase Auth (HTTP ${res.status}).`);
  }

  const session = await res.json();
  const projectRef = getProjectRefFromSupabaseUrl(supabaseUrl);
  const cookieName = `sb-${projectRef}-auth-token`;
  const encoded = `base64-${Buffer.from(JSON.stringify(session), 'utf8').toString('base64url')}`;
  return `${cookieName}=${encoded}`;
}

async function resolveCookie(label) {
  const direct = process.env[`${label}_COOKIE`]?.trim();
  if (direct) return direct;
  return signInAndBuildCookie(
    label,
    process.env[`${label}_EMAIL`]?.trim(),
    process.env[`${label}_PASSWORD`]
  );
}

async function probe(name, url, cookie, acceptedStatuses) {
  const res = await fetch(url, {
    method: 'GET',
    redirect: 'manual',
    headers: { cookie },
  });

  const ok = acceptedStatuses.includes(res.status);
  const icon = ok ? 'PASS' : 'FAIL';
  console.log(`[${icon}] ${name} -> HTTP ${res.status} (esperado: ${acceptedStatuses.join('/')})`);
  return ok;
}

async function main() {
  const cookieA = await resolveCookie('STUDENT_A');
  const cookieB = await resolveCookie('STUDENT_B');

  let allPassed = true;

  if (jobIdA) {
    const jobUrl = `${baseUrl}/api/jobs/${encodeURIComponent(jobIdA)}`;
    const aOk = await probe('Control positivo A -> /api/jobs/[id]', jobUrl, cookieA, [200]);
    const bOk = await probe('Aislamiento B -> /api/jobs/[id] de A', jobUrl, cookieB, [403, 404]);
    allPassed = allPassed && aOk && bOk;
  }

  if (s3KeyA) {
    const viewUrl = `${baseUrl}/api/storage/view?key=${encodeURIComponent(s3KeyA)}`;
    const aOk = await probe('Control positivo A -> /api/storage/view', viewUrl, cookieA, [307]);
    const bOk = await probe(
      'Aislamiento B -> /api/storage/view de A',
      viewUrl,
      cookieB,
      [403, 404]
    );
    allPassed = allPassed && aOk && bOk;
  }

  if (!allPassed) {
    console.error('\nRESULTADO: FALLO de aislamiento horizontal o control positivo.');
    process.exit(1);
  }

  console.log('\nRESULTADO: OK — Aislamiento horizontal verificado (403/404 para sesión B).');
}

main().catch((err) => {
  console.error('Error ejecutando smoke test:', err.message);
  process.exit(1);
});
