import test from 'node:test';
import assert from 'node:assert/strict';
import { app } from './server.js';
import db from './db.js';
import bcrypt from 'bcryptjs';

let server;
let baseUrl;

test.before(async () => {
  server = app.listen(0);
  const { port } = server.address();
  baseUrl = `http://localhost:${port}`;
});

test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

test('POST /api/login succeeds with valid admin credentials', async () => {
  const res = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@campusspace.local', password: 'Admin@123' }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.role, 'admin');
  assert.equal(body.email, 'admin@campusspace.local');
  const setCookie = res.headers.get('set-cookie');
  assert.ok(setCookie && setCookie.includes('token='));
});

test('POST /api/login succeeds with valid student credentials', async () => {
  const res = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'student@campusspace.local', password: 'Student@123' }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.role, 'student');
  assert.equal(body.email, 'student@campusspace.local');
});

test('Google OAuth start validates portal and reports missing provider configuration', async () => {
  const saved = {
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    redirectUri: process.env.GOOGLE_OAUTH_REDIRECT_URI,
  };
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
  delete process.env.GOOGLE_OAUTH_REDIRECT_URI;

  try {
    const invalidPortal = await fetch(`${baseUrl}/api/auth/google?portal=unknown`);
    assert.equal(invalidPortal.status, 400);

    const start = await fetch(`${baseUrl}/api/auth/google?portal=student`, { redirect: 'manual' });
    assert.equal(start.status, 303);
    assert.equal(
      start.headers.get('location'),
      '/login-student.html?google_error=not_configured'
    );
  } finally {
    if (saved.clientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = saved.clientId;
    if (saved.clientSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
    else process.env.GOOGLE_CLIENT_SECRET = saved.clientSecret;
    if (saved.redirectUri === undefined) delete process.env.GOOGLE_OAUTH_REDIRECT_URI;
    else process.env.GOOGLE_OAUTH_REDIRECT_URI = saved.redirectUri;
  }
});

test('Google OAuth validates state and signs in an existing user using verified Google email', async () => {
  const saved = {
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    redirectUri: process.env.GOOGLE_OAUTH_REDIRECT_URI,
  };
  process.env.GOOGLE_CLIENT_ID = 'test-client-id';
  process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret';
  process.env.GOOGLE_OAUTH_REDIRECT_URI = `${baseUrl}/api/auth/google/callback`;
  const originalFetch = globalThis.fetch;
  let googleEmail = 'admin@campusspace.local';

  try {
    const start = await originalFetch(`${baseUrl}/api/auth/google?portal=staff`, { redirect: 'manual' });
    assert.equal(start.status, 302);
    const authorizationUrl = new URL(start.headers.get('location'));
    assert.equal(authorizationUrl.origin, 'https://accounts.google.com');
    assert.equal(authorizationUrl.searchParams.get('client_id'), 'test-client-id');
    assert.equal(authorizationUrl.searchParams.get('scope'), 'openid email profile');

    const setCookies = start.headers.get('set-cookie');
    const state = /google_oauth_state=([^;,]+)/.exec(setCookies)?.[1];
    assert.ok(state);
    assert.equal(state.length, 64);
    const cookie = [
      `google_oauth_state=${state}`,
      'google_oauth_portal=staff',
      'google_oauth_next=',
    ].join('; ');

    const invalidState = await originalFetch(
      `${baseUrl}/api/auth/google/callback?code=test-code&state=invalid`,
      { headers: { Cookie: cookie }, redirect: 'manual' }
    );
    assert.equal(invalidState.status, 303);
    assert.equal(invalidState.headers.get('location'), '/login.html?google_error=invalid_state');

    globalThis.fetch = async (input, options) => {
      const requestUrl = String(input);
      if (requestUrl === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'test-access-token' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (requestUrl === 'https://openidconnect.googleapis.com/v1/userinfo') {
        assert.equal(options.headers.Authorization, 'Bearer test-access-token');
        return new Response(JSON.stringify({
          email: googleEmail,
          email_verified: true,
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return originalFetch(input, options);
    };

    const callback = await originalFetch(
      `${baseUrl}/api/auth/google/callback?code=test-code&state=${state}`,
      { headers: { Cookie: cookie }, redirect: 'manual' }
    );
    assert.equal(callback.status, 303);
    assert.equal(callback.headers.get('location'), '/admin.html');
    assert.match(callback.headers.get('set-cookie'), /token=/);

    googleEmail = 'student@campusspace.local';
    const studentStart = await originalFetch(
      `${baseUrl}/api/auth/google?portal=student&next=find-classroom.html`,
      { redirect: 'manual' }
    );
    const studentState = /google_oauth_state=([^;,]+)/.exec(
      studentStart.headers.get('set-cookie')
    )?.[1];
    const studentCookie = [
      `google_oauth_state=${studentState}`,
      'google_oauth_portal=student',
      'google_oauth_next=find-classroom.html',
    ].join('; ');
    const studentCallback = await originalFetch(
      `${baseUrl}/api/auth/google/callback?code=test-code&state=${studentState}`,
      { headers: { Cookie: studentCookie }, redirect: 'manual' }
    );
    assert.equal(studentCallback.status, 303);
    assert.equal(studentCallback.headers.get('location'), '/find-classroom.html');

    googleEmail = 'admin@campusspace.local';
    const mismatchStart = await originalFetch(
      `${baseUrl}/api/auth/google?portal=student`,
      { redirect: 'manual' }
    );
    const mismatchState = /google_oauth_state=([^;,]+)/.exec(
      mismatchStart.headers.get('set-cookie')
    )?.[1];
    const mismatchCallback = await originalFetch(
      `${baseUrl}/api/auth/google/callback?code=test-code&state=${mismatchState}`,
      {
        headers: {
          Cookie: [
            `google_oauth_state=${mismatchState}`,
            'google_oauth_portal=student',
            'google_oauth_next=',
          ].join('; '),
        },
        redirect: 'manual',
      }
    );
    assert.equal(mismatchCallback.status, 303);
    assert.equal(
      mismatchCallback.headers.get('location'),
      '/login-student.html?google_error=role_mismatch'
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (saved.clientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = saved.clientId;
    if (saved.clientSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
    else process.env.GOOGLE_CLIENT_SECRET = saved.clientSecret;
    if (saved.redirectUri === undefined) delete process.env.GOOGLE_OAUTH_REDIRECT_URI;
    else process.env.GOOGLE_OAUTH_REDIRECT_URI = saved.redirectUri;
  }
});

test('POST /api/login rejects invalid password', async () => {
  const res = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@campusspace.local', password: 'WrongPassword999' }),
  });
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.equal(body.message, 'Invalid credentials');
});

test('POST /api/login rejects nonexistent user', async () => {
  const res = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'nonexistent@campusspace.local', password: 'SomePassword' }),
  });
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.equal(body.message, 'Invalid credentials');
});

test('POST /api/login rejects missing or non-string inputs', async () => {
  const emptyRes = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(emptyRes.status, 400);

  const invalidTypeRes = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 12345, password: true }),
  });
  assert.equal(invalidTypeRes.status, 400);
});

test('POST /api/login rejects inactive accounts', async () => {
  // Add a temporary inactive user
  const tempInactive = {
    id: 'inactive-test-user-id',
    email: 'inactive@campusspace.local',
    passwordHash: await bcrypt.hash('InactivePass123', 10),
    role: 'student',
    active: false,
  };
  await db.mutate('users.json', (users) => {
    users.push(tempInactive);
    return { changed: true, value: null };
  });

  try {
    const res = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'inactive@campusspace.local', password: 'InactivePass123' }),
    });
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.match(body.message, /deactivated/i);
  } finally {
    await db.mutate('users.json', (users) => {
      const idx = users.findIndex((u) => u.id === 'inactive-test-user-id');
      if (idx >= 0) users.splice(idx, 1);
      return { changed: true, value: null };
    });
  }
});

test('POST /api/login handles malformed user records safely without crashing', async () => {
  const malformedUser = {
    id: 'malformed-user-id',
    email: 'malformed@campusspace.local',
    // Missing passwordHash
    role: 'student',
  };
  await db.mutate('users.json', (users) => {
    users.push(malformedUser);
    return { changed: true, value: null };
  });

  try {
    const res = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'malformed@campusspace.local', password: 'AnyPassword' }),
    });
    assert.equal(res.status, 401);
  } finally {
    await db.mutate('users.json', (users) => {
      const idx = users.findIndex((u) => u.id === 'malformed-user-id');
      if (idx >= 0) users.splice(idx, 1);
      return { changed: true, value: null };
    });
  }
});

test('Role-based access control protects admin and student endpoints', async () => {
  // 1. Login as admin
  const adminLogin = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@campusspace.local', password: 'Admin@123' }),
  });
  const adminCookie = adminLogin.headers.get('set-cookie');

  // 2. Login as student
  const studentLogin = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'student@campusspace.local', password: 'Student@123' }),
  });
  const studentCookie = studentLogin.headers.get('set-cookie');

  // Unauthenticated requests
  const noAuthAdmin = await fetch(`${baseUrl}/api/admin/stats`);
  assert.equal(noAuthAdmin.status, 401);

  const noAuthStudent = await fetch(`${baseUrl}/api/student/dashboard`);
  assert.equal(noAuthStudent.status, 401);

  // Student trying to access admin endpoint -> 403 Forbidden
  const studentAtAdmin = await fetch(`${baseUrl}/api/admin/stats`, {
    headers: { Cookie: studentCookie },
  });
  assert.equal(studentAtAdmin.status, 403);

  // Admin accessing admin endpoint -> 200 OK
  const adminAtAdmin = await fetch(`${baseUrl}/api/admin/stats`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(adminAtAdmin.status, 200);

  // Student accessing student dashboard -> 200 OK
  const studentAtStudent = await fetch(`${baseUrl}/api/student/dashboard`, {
    headers: { Cookie: studentCookie },
  });
  assert.equal(studentAtStudent.status, 200);

  // Admin trying to access student dashboard -> 403 Forbidden
  const adminAtStudent = await fetch(`${baseUrl}/api/student/dashboard`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(adminAtStudent.status, 403);
});

test('Authorization: Bearer <token> header is supported', async () => {
  const adminLogin = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@campusspace.local', password: 'Admin@123' }),
  });
  const cookieHeader = adminLogin.headers.get('set-cookie');
  const tokenMatch = /token=([^;]+)/.exec(cookieHeader);
  assert.ok(tokenMatch);
  const token = tokenMatch[1];

  const res = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.user.email, 'admin@campusspace.local');
  assert.equal(body.user.role, 'admin');
});

test('POST /api/logout clears authentication cookie', async () => {
  const res = await fetch(`${baseUrl}/api/logout`, { method: 'POST' });
  assert.equal(res.status, 200);
  const cookie = res.headers.get('set-cookie');
  assert.ok(cookie && (cookie.includes('token=;') || cookie.includes('Max-Age=0') || cookie.includes('Expires=')));
});
