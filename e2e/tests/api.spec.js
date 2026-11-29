const { test, expect } = require('@playwright/test');

const PASSWORD = 'secret1';

function uniqueEmail(prefix = 'api') {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`;
}

async function registerViaApi(request, email) {
  const response = await request.post('/api/register', {
    data: { name: 'API User', email, password: PASSWORD },
  });
  expect(response.status()).toBe(201);
  return response;
}

async function tokenFor(request, email) {
  await registerViaApi(request, email);
  const response = await request.post('/api/login', {
    data: { email, password: PASSWORD },
  });
  expect(response.status()).toBe(200);
  return (await response.json()).token;
}

function authHeaders(token) {
  return { Authorization: `Bearer ${token}` };
}

test('POST /api/register devuelve 201', async ({ request }) => {
  const email = uniqueEmail('register');
  const response = await request.post('/api/register', {
    data: { name: 'API User', email, password: PASSWORD },
  });

  expect(response.status()).toBe(201);
  const body = await response.json();
  expect(body).toMatchObject({ name: 'API User', email });
  expect(body).not.toHaveProperty('password');
});

test('POST /api/register devuelve 409 con email duplicado', async ({ request }) => {
  const email = uniqueEmail('register-dup');
  await registerViaApi(request, email);

  const response = await request.post('/api/register', {
    data: { name: 'Otro', email, password: PASSWORD },
  });

  expect(response.status()).toBe(409);
});

test('POST /api/login devuelve 200 y un JWT', async ({ request }) => {
  const email = uniqueEmail('login');
  await registerViaApi(request, email);

  const response = await request.post('/api/login', {
    data: { email, password: PASSWORD },
  });

  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(typeof body.token).toBe('string');
  expect(body.token.split('.')).toHaveLength(3);
});

test('POST /api/login devuelve 401 con credenciales inválidas', async ({ request }) => {
  const email = uniqueEmail('login-fail');
  await registerViaApi(request, email);

  const response = await request.post('/api/login', {
    data: { email, password: 'incorrecta' },
  });

  expect(response.status()).toBe(401);
});

test('GET /api/users devuelve 200 con token', async ({ request }) => {
  const email = uniqueEmail('list');
  const token = await tokenFor(request, email);

  const response = await request.get('/api/users', { headers: authHeaders(token) });

  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(Array.isArray(body)).toBe(true);
  expect(body.some((user) => user.email === email)).toBe(true);
});

test('GET /api/users devuelve 401 sin token', async ({ request }) => {
  const response = await request.get('/api/users');
  expect(response.status()).toBe(401);
});

test('GET /api/users/:id devuelve 200', async ({ request }) => {
  const email = uniqueEmail('get');
  const token = await tokenFor(request, email);

  const list = await request.get('/api/users', { headers: authHeaders(token) });
  const users = await list.json();
  const target = users.find((user) => user.email === email);

  const response = await request.get(`/api/users/${target.id}`, {
    headers: authHeaders(token),
  });

  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ id: target.id, email });
});

test('GET /api/users/:id devuelve 404 si no existe', async ({ request }) => {
  const token = await tokenFor(request, uniqueEmail('get-404'));

  const response = await request.get('/api/users/999999', {
    headers: authHeaders(token),
  });

  expect(response.status()).toBe(404);
});

test('POST /api/users devuelve 201', async ({ request }) => {
  const token = await tokenFor(request, uniqueEmail('create'));
  const email = uniqueEmail('created');

  const response = await request.post('/api/users', {
    headers: authHeaders(token),
    data: { name: 'Creado', email, password: PASSWORD },
  });

  expect(response.status()).toBe(201);
  expect(await response.json()).toMatchObject({ name: 'Creado', email });
});

test('POST /api/users devuelve 401 sin token', async ({ request }) => {
  const response = await request.post('/api/users', {
    data: { name: 'Sin Token', email: uniqueEmail('create-401'), password: PASSWORD },
  });

  expect(response.status()).toBe(401);
});

test('PUT /api/users/:id devuelve 200', async ({ request }) => {
  const email = uniqueEmail('update');
  const token = await tokenFor(request, email);

  const list = await request.get('/api/users', { headers: authHeaders(token) });
  const users = await list.json();
  const target = users.find((user) => user.email === email);
  const newEmail = uniqueEmail('updated');

  const response = await request.put(`/api/users/${target.id}`, {
    headers: authHeaders(token),
    data: { name: 'Actualizado', email: newEmail },
  });

  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ id: target.id, name: 'Actualizado', email: newEmail });
});

test('DELETE /api/users/:id devuelve 200 y luego 404', async ({ request }) => {
  const email = uniqueEmail('delete');
  const token = await tokenFor(request, email);

  const list = await request.get('/api/users', { headers: authHeaders(token) });
  const users = await list.json();
  const target = users.find((user) => user.email === email);

  const response = await request.delete(`/api/users/${target.id}`, {
    headers: authHeaders(token),
  });
  expect(response.status()).toBe(200);

  const after = await request.get(`/api/users/${target.id}`, {
    headers: authHeaders(token),
  });
  expect(after.status()).toBe(404);
});
