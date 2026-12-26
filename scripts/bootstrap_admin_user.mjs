#!/usr/bin/env node
/**
 * Script puntual e idempotente para dar de alta / sincronizar el usuario admin en Supabase Auth
 * y su fila correspondiente en public.profiles (app_metadata.role = 'admin').
 *
 * Modos:
 *   node scripts/bootstrap_admin_user.mjs                    # --dry-run (por defecto)
 *   node scripts/bootstrap_admin_user.mjs --apply            # Crea o actualiza el usuario admin
 *   node scripts/bootstrap_admin_user.mjs --apply --recovery-link  # Genera enlace de recuperación sin fijar clave
 *
 * Variables de entorno requeridas (sin valores hardcodeados ni impresión en logs):
 *   - SUPABASE_URL o NEXT_PUBLIC_SUPABASE_URL
 *   - SUPABASE_SERVICE_ROLE_KEY (o SUPABASE_SECRET_KEY)
 *   - BOOTSTRAP_ADMIN_EMAIL (por defecto: director@agencialquimia.com)
 *   - BOOTSTRAP_ADMIN_PASSWORD (obligatoria para alta nueva sin --recovery-link)
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";

const ENV_LOCAL_PATH = path.resolve(process.cwd(), ".env.local");

function loadEnvLocal() {
  if (!fs.existsSync(ENV_LOCAL_PATH)) return;
  const lines = fs.readFileSync(ENV_LOCAL_PATH, "utf-8").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const eqIdx = line.indexOf("=");
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}

async function findUserByEmail(supabase, targetEmail) {
  let page = 1;
  const perPage = 100;
  while (true) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage });
    if (error) throw error;
    const users = data?.users || [];
    const match = users.find((u) => (u.email || "").toLowerCase() === targetEmail);
    if (match) return match;
    if (users.length < perPage) return null;
    page += 1;
  }
}

async function run() {
  loadEnvLocal();

  const args = new Set(process.argv.slice(2));
  const isApply = args.has("--apply");
  const wantRecoveryLink = args.has("--recovery-link");
  const mode = isApply ? "apply" : "dry-run";

  const targetEmail = (process.env.BOOTSTRAP_ADMIN_EMAIL || "director@agencialquimia.com")
    .trim()
    .toLowerCase();
  const displayName = (process.env.BOOTSTRAP_ADMIN_NAME || "Director Alquimia").trim();
  const initialPassword = process.env.BOOTSTRAP_ADMIN_PASSWORD || "";
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;

  console.log(`[bootstrap_admin_user] mode=${mode} target=${targetEmail} role=admin`);
  console.log(
    `[bootstrap_admin_user] supabase_url_configured=${Boolean(supabaseUrl)} service_role_configured=${Boolean(serviceRoleKey)} password_env_set=${Boolean(initialPassword)} recovery_link=${wantRecoveryLink}`
  );

  if (mode === "dry-run") {
    console.log(
      "DRY-RUN: no se han realizado cambios en Supabase Auth ni en public.profiles."
    );
    console.log(
      "Pasos que ejecutaría --apply:\n" +
        `  1. Buscar ${targetEmail} en auth.users.\n` +
        "  2. Si no existe: crear usuario confirmado con app_metadata={ role: 'admin' }.\n" +
        "  3. Si existe: actualizar app_metadata={ role: 'admin' } sin sobrescribir otros campos.\n" +
        "  4. Hacer upsert sincronizado en public.profiles (role='admin').\n" +
        "  5. Si --recovery-link: generar enlace de recuperación (sin imprimir contraseñas)."
    );
    return;
  }

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error(
      "Faltan SUPABASE_URL/NEXT_PUBLIC_SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY."
    );
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  let user = await findUserByEmail(supabase, targetEmail);

  if (!user) {
    const passwordToUse =
      initialPassword || (wantRecoveryLink ? `${crypto.randomBytes(24).toString("base64url")}!A1` : "");
    if (!passwordToUse) {
      throw new Error(
        "Para crear el usuario admin nuevo debes definir BOOTSTRAP_ADMIN_PASSWORD o pasar --recovery-link."
      );
    }

    const { data, error } = await supabase.auth.admin.createUser({
      email: targetEmail,
      password: passwordToUse,
      email_confirm: true,
      app_metadata: { role: "admin" },
      user_metadata: { full_name: displayName },
    });
    if (error || !data?.user) {
      throw error || new Error("No se pudo crear el usuario en auth.users.");
    }
    user = data.user;
    console.log(`[bootstrap_admin_user] CREATED auth.users id=${user.id}`);
  } else {
    const mergedAppMeta = { ...(user.app_metadata || {}), role: "admin" };
    const { data, error } = await supabase.auth.admin.updateUserById(user.id, {
      app_metadata: mergedAppMeta,
      ...(initialPassword ? { password: initialPassword } : {}),
    });
    if (error || !data?.user) {
      throw error || new Error("No se pudo actualizar app_metadata del usuario.");
    }
    user = data.user;
    console.log(`[bootstrap_admin_user] UPDATED auth.users id=${user.id} role=admin`);
  }

  const { error: profileError } = await supabase
    .from("profiles")
    .upsert(
      {
        id: user.id,
        email: targetEmail,
        display_name: displayName,
        role: "admin",
      },
      { onConflict: "id" }
    );
  if (profileError) {
    throw new Error(
      `No se pudo sincronizar public.profiles (¿ya aplicaste 2026122601_user_profiles_rbac.sql?): ${profileError.message}`
    );
  }
  console.log(`[bootstrap_admin_user] SYNCED public.profiles id=${user.id} role=admin`);

  if (wantRecoveryLink) {
    const { data: linkData, error: linkError } = await supabase.auth.admin.generateLink({
      type: "recovery",
      email: targetEmail,
    });
    if (linkError) throw linkError;
    console.log(
      `[bootstrap_admin_user] RECOVERY_LINK_GENERATED=true (action_link_length=${linkData?.properties?.action_link?.length || 0})`
    );
    console.log(linkData?.properties?.action_link || "");
  }
}

run().catch((err) => {
  console.error("[bootstrap_admin_user] ERROR:", err?.message || err);
  process.exit(1);
});
