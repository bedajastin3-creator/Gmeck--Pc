export async function onRequestOptions() {
  return new Response(null, {
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Device-ID',
      'Access-Control-Max-Age': '86400',
    },
  });
}

async function hashPasswordServer(plainText: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(plainText + '_omnibiz_salt_v1');
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

const CORS_HEADERS = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
};

export async function onRequestPost(context: any) {
  const { request, env } = context;

  try {
    const body = await request.json().catch(() => ({}));
    const trimmedUsername = typeof body?.username === 'string' ? body.username.trim() : '';
    const rawPassword = typeof body?.password === 'string' ? body.password : '';

    if (!trimmedUsername || !rawPassword) {
      return new Response(
        JSON.stringify({
          success: false,
          code: 'MISSING_CREDENTIALS',
          error: 'Username and password required',
        }),
        { status: 400, headers: CORS_HEADERS }
      );
    }

    const user = await env.DB.prepare(
      'SELECT * FROM users WHERE LOWER(TRIM(username)) = LOWER(TRIM(?)) LIMIT 1'
    )
      .bind(trimmedUsername)
      .first();

    if (!user) {
      return new Response(
        JSON.stringify({
          success: false,
          code: 'ACCOUNT_NOT_FOUND',
          error: 'Account not found. Please check your username.',
        }),
        { status: 404, headers: CORS_HEADERS }
      );
    }

    if (String(user.status || 'ACTIVE').toUpperCase() !== 'ACTIVE') {
      return new Response(
        JSON.stringify({
          success: false,
          code: 'ACCOUNT_INACTIVE',
          error: 'This account is currently inactive. Please contact the administrator.',
        }),
        { status: 403, headers: CORS_HEADERS }
      );
    }

    const storedHash = String(user.password_hash || '').trim();
    if (storedHash) {
      const computedHash = await hashPasswordServer(rawPassword);
      const matches =
        computedHash === storedHash.toLowerCase() || rawPassword === storedHash;
      if (!matches) {
        return new Response(
          JSON.stringify({
            success: false,
            code: 'INVALID_PASSWORD',
            error: 'Incorrect password. Please try again.',
          }),
          { status: 401, headers: CORS_HEADERS }
        );
      }
    }

    let parsedShopIds: string[] = [];
    try {
      parsedShopIds =
        typeof user.assigned_shop_ids === 'string'
          ? JSON.parse(user.assigned_shop_ids || '[]')
          : user.assigned_shop_ids || [];
    } catch {
      parsedShopIds = [];
    }

    let parsedPermissions: Record<string, any> = {};
    try {
      let rawPerms = user.permissions;
      while (typeof rawPerms === 'string' && rawPerms.trim()) {
        rawPerms = JSON.parse(rawPerms);
      }
      if (rawPerms && typeof rawPerms === 'object' && !Array.isArray(rawPerms)) {
        parsedPermissions = rawPerms;
      }
    } catch {
      parsedPermissions = {};
    }

    return new Response(
      JSON.stringify({
        success: true,
        user: {
          id: user.id,
          username: String(user.username || '').trim(),
          name: user.name,
          role: user.role,
          passwordHash: user.password_hash,
          color: user.color,
          status: user.status,
          assignedShopIds: parsedShopIds,
          avatarUrl: user.avatar_url || null,
          permissions: parsedPermissions,
          created_at: user.created_at,
          updated_at: user.updated_at,
        },
        token: `token_${user.id}_${Date.now()}`,
      }),
      { headers: CORS_HEADERS }
    );
  } catch (error: any) {
    return new Response(
      JSON.stringify({
        success: false,
        code: 'LOGIN_ERROR',
        error: error?.message || 'Login failed',
      }),
      { status: 500, headers: CORS_HEADERS }
    );
  }
}
