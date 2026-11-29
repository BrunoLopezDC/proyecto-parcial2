const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
const Database = require('better-sqlite3');

const DB_PATH = path.join(
  os.tmpdir(),
  `parcial2-jest-${process.pid}-${Date.now()}.db`
);

process.env.DB_PATH = DB_PATH;
process.env.JWT_SECRET = 'test-secret';

const app = require('../app');
const db = new Database(DB_PATH);

let counter = 0;

function uniqueEmail() {
  counter += 1;
  return `user${counter}-${Date.now()}@example.com`;
}

async function registerUser(overrides = {}) {
  const payload = {
    name: 'Test User',
    email: uniqueEmail(),
    password: 'secret1',
    ...overrides,
  };
  const response = await request(app).post('/register').send(payload);
  return { response, payload };
}

async function loginAs(email, password = 'secret1') {
  const response = await request(app).post('/login').send({ email, password });
  return response.body.token;
}

async function createAuthenticatedUser() {
  const { payload } = await registerUser();
  const token = await loginAs(payload.email, payload.password);
  return { token, user: payload };
}

beforeEach(() => {
  db.prepare('DELETE FROM users').run();
});

afterAll(() => {
  db.close();
  for (const suffix of ['', '-wal', '-shm']) {
    fs.rmSync(`${DB_PATH}${suffix}`, { force: true });
  }
});

describe('GET /health', () => {
  test('responde 200 con estado ok', async () => {
    const response = await request(app).get('/health');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });
});

describe('POST /register', () => {
  test('registra un usuario y devuelve 201 sin la contraseña', async () => {
    const { response, payload } = await registerUser();

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      id: expect.any(Number),
      name: payload.name,
      email: payload.email,
    });
    expect(response.body.created_at).toEqual(expect.any(String));
    expect(response.body).not.toHaveProperty('password');
  });

  test('devuelve 400 si faltan campos o son inválidos', async () => {
    const missingName = await request(app)
      .post('/register')
      .send({ email: uniqueEmail(), password: 'secret1' });
    expect(missingName.status).toBe(400);

    const invalidEmail = await request(app)
      .post('/register')
      .send({ name: 'Test', email: 'no-es-email', password: 'secret1' });
    expect(invalidEmail.status).toBe(400);

    const shortPassword = await request(app)
      .post('/register')
      .send({ name: 'Test', email: uniqueEmail(), password: '123' });
    expect(shortPassword.status).toBe(400);
  });

  test('devuelve 409 si el email ya está registrado', async () => {
    const { payload } = await registerUser();
    const response = await request(app)
      .post('/register')
      .send({ ...payload, name: 'Otro' });

    expect(response.status).toBe(409);
    expect(response.body).toHaveProperty('error');
  });
});

describe('POST /login', () => {
  test('devuelve 200 con un JWT válido', async () => {
    const { payload } = await registerUser();
    const response = await request(app)
      .post('/login')
      .send({ email: payload.email, password: payload.password });

    expect(response.status).toBe(200);
    expect(typeof response.body.token).toBe('string');
    expect(response.body.token.split('.')).toHaveLength(3);
  });

  test('devuelve 401 con contraseña incorrecta', async () => {
    const { payload } = await registerUser();
    const response = await request(app)
      .post('/login')
      .send({ email: payload.email, password: 'incorrecta' });

    expect(response.status).toBe(401);
  });

  test('devuelve 401 con email inexistente', async () => {
    const response = await request(app)
      .post('/login')
      .send({ email: uniqueEmail(), password: 'secret1' });

    expect(response.status).toBe(401);
  });

  test('devuelve 400 si faltan credenciales', async () => {
    const response = await request(app).post('/login').send({});
    expect(response.status).toBe(400);
  });
});

describe('GET /users', () => {
  test('devuelve 200 con la lista de usuarios sin contraseñas', async () => {
    const { payload } = await registerUser();
    const { token } = await createAuthenticatedUser();

    const response = await request(app)
      .get('/users')
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(200);
    expect(Array.isArray(response.body)).toBe(true);
    expect(response.body).toHaveLength(2);
    expect(response.body.map((user) => user.email)).toContain(payload.email);
    for (const user of response.body) {
      expect(user).not.toHaveProperty('password');
    }
  });

  test('devuelve 401 sin token', async () => {
    const response = await request(app).get('/users');
    expect(response.status).toBe(401);
  });

  test('devuelve 401 con token inválido', async () => {
    const response = await request(app)
      .get('/users')
      .set('Authorization', 'Bearer token-invalido');
    expect(response.status).toBe(401);
  });
});

describe('GET /users/:id', () => {
  test('devuelve 200 con el usuario solicitado', async () => {
    const { token, user } = await createAuthenticatedUser();
    const { body: users } = await request(app)
      .get('/users')
      .set('Authorization', `Bearer ${token}`);
    const target = users.find((item) => item.email === user.email);

    const response = await request(app)
      .get(`/users/${target.id}`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      id: target.id,
      name: user.name,
      email: user.email,
    });
    expect(response.body).not.toHaveProperty('password');
  });

  test('devuelve 404 si el usuario no existe', async () => {
    const { token } = await createAuthenticatedUser();
    const response = await request(app)
      .get('/users/999999')
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(404);
  });

  test('devuelve 400 con un id inválido', async () => {
    const { token } = await createAuthenticatedUser();
    const response = await request(app)
      .get('/users/abc')
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(400);
  });

  test('devuelve 401 sin token', async () => {
    const response = await request(app).get('/users/1');
    expect(response.status).toBe(401);
  });
});

describe('POST /users', () => {
  test('crea un usuario y devuelve 201', async () => {
    const { token } = await createAuthenticatedUser();
    const email = uniqueEmail();

    const response = await request(app)
      .post('/users')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Nuevo', email, password: 'secret1' });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ name: 'Nuevo', email });
    expect(response.body).not.toHaveProperty('password');
  });

  test('devuelve 400 con datos inválidos', async () => {
    const { token } = await createAuthenticatedUser();
    const response = await request(app)
      .post('/users')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: '', email: 'mal', password: '1' });

    expect(response.status).toBe(400);
  });

  test('devuelve 409 si el email ya existe', async () => {
    const { token, user } = await createAuthenticatedUser();
    const response = await request(app)
      .post('/users')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Duplicado', email: user.email, password: 'secret1' });

    expect(response.status).toBe(409);
  });

  test('devuelve 401 sin token', async () => {
    const response = await request(app)
      .post('/users')
      .send({ name: 'Sin Token', email: uniqueEmail(), password: 'secret1' });

    expect(response.status).toBe(401);
  });
});

describe('PUT /users/:id', () => {
  test('actualiza nombre y email y devuelve 200', async () => {
    const { token, user } = await createAuthenticatedUser();
    const { body: users } = await request(app)
      .get('/users')
      .set('Authorization', `Bearer ${token}`);
    const target = users.find((item) => item.email === user.email);
    const newEmail = uniqueEmail();

    const response = await request(app)
      .put(`/users/${target.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Actualizado', email: newEmail });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ id: target.id, name: 'Actualizado', email: newEmail });
  });

  test('actualiza la contraseña y permite iniciar sesión con ella', async () => {
    const { token, user } = await createAuthenticatedUser();
    const { body: users } = await request(app)
      .get('/users')
      .set('Authorization', `Bearer ${token}`);
    const target = users.find((item) => item.email === user.email);

    const response = await request(app)
      .put(`/users/${target.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ password: 'nueva123' });

    expect(response.status).toBe(200);
    const login = await request(app)
      .post('/login')
      .send({ email: user.email, password: 'nueva123' });
    expect(login.status).toBe(200);
  });

  test('devuelve 404 si el usuario no existe', async () => {
    const { token } = await createAuthenticatedUser();
    const response = await request(app)
      .put('/users/999999')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Nadie' });

    expect(response.status).toBe(404);
  });

  test('devuelve 400 si no hay campos para actualizar', async () => {
    const { token, user } = await createAuthenticatedUser();
    const { body: users } = await request(app)
      .get('/users')
      .set('Authorization', `Bearer ${token}`);
    const target = users.find((item) => item.email === user.email);

    const response = await request(app)
      .put(`/users/${target.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({});

    expect(response.status).toBe(400);
  });

  test('devuelve 409 si el email pertenece a otro usuario', async () => {
    const { token, user } = await createAuthenticatedUser();
    const { payload: other } = await registerUser();
    const { body: users } = await request(app)
      .get('/users')
      .set('Authorization', `Bearer ${token}`);
    const target = users.find((item) => item.email === user.email);

    const response = await request(app)
      .put(`/users/${target.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ email: other.email });

    expect(response.status).toBe(409);
  });

  test('devuelve 401 sin token', async () => {
    const response = await request(app).put('/users/1').send({ name: 'X' });
    expect(response.status).toBe(401);
  });
});

describe('DELETE /users/:id', () => {
  test('elimina el usuario y devuelve 200', async () => {
    const { token, user } = await createAuthenticatedUser();
    const { body: users } = await request(app)
      .get('/users')
      .set('Authorization', `Bearer ${token}`);
    const target = users.find((item) => item.email === user.email);

    const response = await request(app)
      .delete(`/users/${target.id}`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(200);

    const after = await request(app)
      .get(`/users/${target.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(after.status).toBe(404);
  });

  test('devuelve 404 si el usuario no existe', async () => {
    const { token } = await createAuthenticatedUser();
    const response = await request(app)
      .delete('/users/999999')
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(404);
  });

  test('devuelve 401 sin token', async () => {
    const response = await request(app).delete('/users/1');
    expect(response.status).toBe(401);
  });
});
