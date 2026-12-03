import { createSmtpHandler } from './handler.mjs';

Deno.serve(createSmtpHandler({
  SMTP_ADMIN_ORIGINS: Deno.env.get('SMTP_ADMIN_ORIGINS'),
  SMTP_ALLOWED_HOSTS: Deno.env.get('SMTP_ALLOWED_HOSTS'),
  SMTP_MANAGEMENT_TOKEN: Deno.env.get('SMTP_MANAGEMENT_TOKEN'),
  SMTP_PROJECT_REF: Deno.env.get('SMTP_PROJECT_REF'),
  SUPABASE_URL: Deno.env.get('SUPABASE_URL'),
  SUPABASE_ANON_KEY: Deno.env.get('SUPABASE_ANON_KEY'),
}));
