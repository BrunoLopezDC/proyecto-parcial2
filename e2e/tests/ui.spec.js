const { test, expect } = require('@playwright/test');

const PASSWORD = 'secret1';

function uniqueEmail(prefix = 'ui') {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`;
}

async function registerViaApi(request, email, name = 'UI User') {
  const response = await request.post('/api/register', {
    data: { name, email, password: PASSWORD },
  });
  expect(response.status()).toBe(201);
}

async function loginViaUi(page, email, password = PASSWORD) {
  await page.goto('/');
  await expect(page.getByTestId('login-submit')).toBeVisible();
  await page.getByTestId('login-email').fill(email);
  await page.getByTestId('login-password').fill(password);
  await page.getByTestId('login-submit').click();
  await expect(page.getByTestId('create-submit')).toBeVisible();
}

async function rowIdByText(page, text) {
  const row = page.locator('[data-testid^="user-row-"]').filter({ hasText: text });
  await expect(row).toHaveCount(1);
  const testid = await row.getAttribute('data-testid');
  return testid.replace('user-row-', '');
}

test('registro: crea la cuenta y permite iniciar sesión', async ({ page }) => {
  const email = uniqueEmail('registro');

  await page.goto('/');
  await expect(page.getByTestId('login-submit')).toBeVisible();

  await page.getByTestId('go-register').click();
  await expect(page.getByTestId('register-submit')).toBeVisible();

  await page.getByTestId('register-name').fill('Nuevo Usuario');
  await page.getByTestId('register-email').fill(email);
  await page.getByTestId('register-password').fill(PASSWORD);
  await page.getByTestId('register-submit').click();

  await expect(page.getByTestId('login-message')).toContainText('Cuenta creada');
  await expect(page.getByTestId('login-submit')).toBeVisible();

  await page.getByTestId('login-email').fill(email);
  await page.getByTestId('login-password').fill(PASSWORD);
  await page.getByTestId('login-submit').click();

  await expect(page.getByTestId('users-list')).toBeVisible();
});

test('login: autentica y guarda el JWT en localStorage', async ({ page, request }) => {
  const email = uniqueEmail('login');
  await registerViaApi(request, email);

  await loginViaUi(page, email);

  await expect(page.getByTestId('users-list')).toBeVisible();
  const token = await page.evaluate(() => localStorage.getItem('token'));
  expect(token).toBeTruthy();
  expect(token.split('.')).toHaveLength(3);
});

test('login: muestra error con credenciales inválidas', async ({ page, request }) => {
  const email = uniqueEmail('login-fail');
  await registerViaApi(request, email);

  await page.goto('/');
  await page.getByTestId('login-email').fill(email);
  await page.getByTestId('login-password').fill('incorrecta');
  await page.getByTestId('login-submit').click();

  await expect(page.getByTestId('login-error')).toContainText('Invalid credentials');
  await expect(page.getByTestId('users-view')).toBeHidden();
});

test('sin sesión: redirige a la vista de login', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();

  await expect(page.getByTestId('login-submit')).toBeVisible();
  await expect(page.getByTestId('users-view')).toBeHidden();
});

test('CRUD: crea, edita y elimina un usuario desde la UI', async ({ page, request }) => {
  const email = uniqueEmail('crud');
  await registerViaApi(request, email);
  await loginViaUi(page, email);

  const createdEmail = uniqueEmail('creado');
  await page.getByTestId('create-name').fill('Usuario Creado');
  await page.getByTestId('create-email').fill(createdEmail);
  await page.getByTestId('create-password').fill(PASSWORD);
  await page.getByTestId('create-submit').click();

  const id = await rowIdByText(page, createdEmail);
  await expect(page.getByTestId(`user-name-${id}`)).toContainText('Usuario Creado');

  await page.getByTestId(`edit-user-${id}`).click();
  await page.getByTestId(`edit-name-${id}`).fill('Usuario Editado');
  await page.getByTestId(`save-user-${id}`).click();
  await expect(page.getByTestId(`user-name-${id}`)).toContainText('Usuario Editado');

  await page.getByTestId(`delete-user-${id}`).click();
  await expect(page.getByTestId(`user-row-${id}`)).toHaveCount(0);
});
