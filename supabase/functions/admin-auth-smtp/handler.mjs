const hostPattern = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const emailPattern = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;
const ports = ['465', '587'];
const col = (value) => typeof value === 'string' ? value.trim() : '';

function readSettings(data) {
  const settings = {
    host: col(data.smtp_host), port: col(String(data.smtp_port ?? '')),
    username: col(data.smtp_user), senderEmail: col(data.smtp_admin_email), senderName: col(data.smtp_sender_name)
  };
  return { ...settings, configured: Boolean(settings.host && settings.port && settings.username && settings.senderEmail) };
}

function validateUpdate(body, allowedHosts) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const host = col(body.host).toLowerCase(), port = col(body.port);
  const user = col(body.username), senderEmail = col(body.senderEmail), senderName = col(body.senderName);
  const password = col(body.password);
  if (!hostPattern.test(host) || !allowedHosts.has(host) || !ports.includes(port) ||
    !user || user.length > 254 || !emailPattern.test(senderEmail) || senderEmail.length > 254 ||
    !senderName || senderName.length > 80 || password.length > 512 ||
    [user, senderEmail, senderName, password].some(value => /[\x00-\x1f\x7f]/.test(value)) ||
    (body.password !== undefined && typeof body.password !== 'string')) return null;
  return {
    smtp_host: host, smtp_port: port, smtp_user: user, smtp_admin_email: senderEmail,
    smtp_sender_name: senderName, ...(password ? { smtp_pass: password } : {})
  };
}

export function createSmtpHandler(env, request = fetch) {
  const origins = new Set(col(env.SMTP_ADMIN_ORIGINS).split(',').map(col).filter(Boolean));
  const hosts = new Set(col(env.SMTP_ALLOWED_HOSTS).toLowerCase().split(',').map(col).filter(Boolean));
  const url = col(env.SUPABASE_URL).replace(/\/+$/, '');
  const anonKey = col(env.SUPABASE_ANON_KEY);
  const mgmtToken = col(env.SMTP_MANAGEMENT_TOKEN);
  const ref = col(env.SMTP_PROJECT_REF);
  const configPath = `https://api.supabase.com/v1/projects/${ref}/config/auth`;
  const send = (endpoint, options) => request(endpoint, {
    ...options, redirect: 'error', signal: AbortSignal.timeout(8000)
  });
  const manage = (options) => send(configPath, {
    ...options, headers: { Authorization: `Bearer ${mgmtToken}`, 'Content-Type': 'application/json' }
  });

  return async (req) => {
    const origin = req.headers.get('origin');
    const headers = new Headers({ 'Cache-Control': 'no-store', Vary: 'Origin' });
    if (origin && origins.has(origin)) {
      headers.set('Access-Control-Allow-Origin', origin);
      headers.set('Access-Control-Allow-Headers', 'authorization, apikey, content-type');
      headers.set('Access-Control-Allow-Methods', 'GET, PATCH, OPTIONS');
    }
    function json(status, payload) {
      return new Response(JSON.stringify(payload), { status, headers: { ...Object.fromEntries(headers), 'Content-Type': 'application/json' } });
    }
    if (origin && !origins.has(origin)) return json(403, { error: 'origin_denied' });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (req.method !== 'GET' && req.method !== 'PATCH') return json(405, { error: 'method_denied' });
    const bearer = req.headers.get('authorization') || '';
    if (!/^Bearer [^\s]+$/i.test(bearer)) return json(401, { error: 'reauthenticate' });
    if (!url || !anonKey || !mgmtToken || !/^[a-z0-9]{20}$/.test(ref) || !hosts.size || !origins.size) {
      return json(503, { error: 'not_deployed' });
    }
    const authHeaders = { Authorization: bearer, apikey: anonKey };
    try {
      const user = await send(`${url}/auth/v1/user`, { headers: authHeaders });
      if (!user.ok) return json(user.status >= 500 ? 502 : 401, { error: user.status >= 500 ? 'upstream_error' : 'reauthenticate' });
      if (!(await user.json()).email_confirmed_at) return json(403, { error: 'admin_only' });
      const gate = await send(`${url}/rest/v1/rpc/can_manage_auth_smtp`, {
        method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' }, body: '{}'
      });
      if (!gate.ok) return json(502, { error: 'upstream_error' });
      if (await gate.json() !== true) return json(403, { error: 'admin_only' });
      if (req.method === 'GET') {
        const reply = await manage({ method: 'GET' });
        if (!reply.ok) return json(502, { error: 'upstream_error' });
        return json(200, { ...readSettings(await reply.json()), allowedHosts: [...hosts] });
      }
      if (!(req.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) {
        return json(400, { error: 'invalid_settings' });
      }
      let patch;
      try {
        if (Number(req.headers.get('content-length')) > 4096) return json(400, { error: 'invalid_settings' });
        const text = await req.text();
        patch = text.length <= 4096 ? validateUpdate(JSON.parse(text), hosts) : null;
      } catch { /* do not return request content or the provider's error body */ }
      if (!patch) return json(400, { error: 'invalid_settings' });
      if (!patch.smtp_pass) {
        const reply = await manage({ method: 'GET' });
        if (!reply.ok) return json(502, { error: 'upstream_error' });
        const current = readSettings(await reply.json());
        if (!current.configured || current.host.toLowerCase() !== patch.smtp_host ||
          Number(current.port) !== Number(patch.smtp_port) || current.username !== patch.smtp_user) {
          return json(400, { error: 'password_required' });
        }
        // An edit without a password updates only display fields; it never re-points an existing credential.
        delete patch.smtp_host;
        delete patch.smtp_port;
        delete patch.smtp_user;
      }
      const upstream = await manage({ method: 'PATCH', body: JSON.stringify(patch) });
      return upstream.ok ? json(200, { saved: true }) : json(502, { error: 'upstream_error' });
    } catch {
      return json(502, { error: 'upstream_error' });
    }
  };
}
