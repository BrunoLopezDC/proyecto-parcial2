const TOKEN_KEY = 'token';

const loginView = document.getElementById('login-view');
const registerView = document.getElementById('register-view');
const usersView = document.getElementById('users-view');

const loginForm = document.getElementById('login-form');
const loginError = document.getElementById('login-error');
const loginMessage = document.getElementById('login-message');

const registerForm = document.getElementById('register-form');
const registerError = document.getElementById('register-error');

const createForm = document.getElementById('create-form');
const createError = document.getElementById('create-error');
const usersError = document.getElementById('users-error');
const usersList = document.getElementById('users-list');

let editingId = null;
let currentUsers = [];

function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}

function setToken(token) {
  localStorage.setItem(TOKEN_KEY, token);
}

function clearToken() {
  localStorage.removeItem(TOKEN_KEY);
}

function showView(view) {
  loginView.hidden = view !== 'login';
  registerView.hidden = view !== 'register';
  usersView.hidden = view !== 'users';
}

function showLogin(message = '') {
  loginError.textContent = '';
  loginMessage.textContent = message;
  showView('login');
}

function showRegister() {
  registerError.textContent = '';
  showView('register');
}

async function api(path, options = {}) {
  const headers = {};
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const token = getToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(`/api${path}`, { ...options, headers });

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (response.status === 401 && token) {
    clearToken();
    editingId = null;
    showLogin('Tu sesión expiró. Inicia sesión de nuevo.');
    throw new Error('No autorizado');
  }

  if (!response.ok) {
    throw new Error((data && data.error) || 'Error de la petición');
  }

  return data;
}

function field(label, value, testid) {
  const wrapper = document.createElement('span');
  const text = document.createElement('span');
  text.textContent = `${label}: ${value}`;
  text.dataset.testid = testid;
  wrapper.appendChild(text);
  return wrapper;
}

function actionButton(label, testid, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.dataset.testid = testid;
  button.addEventListener('click', onClick);
  return button;
}

function renderUsers(users) {
  usersList.textContent = '';

  if (users.length === 0) {
    const empty = document.createElement('li');
    empty.dataset.testid = 'users-empty';
    empty.textContent = 'No hay usuarios.';
    usersList.appendChild(empty);
    return;
  }

  for (const user of users) {
    const item = document.createElement('li');
    item.dataset.testid = `user-row-${user.id}`;

    if (editingId === user.id) {
      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.value = user.name;
      nameInput.dataset.testid = `edit-name-${user.id}`;

      const emailInput = document.createElement('input');
      emailInput.type = 'email';
      emailInput.value = user.email;
      emailInput.dataset.testid = `edit-email-${user.id}`;

      const save = actionButton('Guardar', `save-user-${user.id}`, () => saveUser(user.id));
      const cancel = actionButton('Cancelar', `cancel-user-${user.id}`, () => {
        editingId = null;
        loadUsers();
      });

      item.append(nameInput, emailInput, save, cancel);
    } else {
      item.appendChild(field('Nombre', user.name, `user-name-${user.id}`));
      item.appendChild(field('Email', user.email, `user-email-${user.id}`));

      const edit = actionButton('Editar', `edit-user-${user.id}`, () => {
        editingId = user.id;
        renderUsers(currentUsers);
      });
      const remove = actionButton('Eliminar', `delete-user-${user.id}`, () => deleteUser(user.id));

      item.append(edit, remove);
    }

    usersList.appendChild(item);
  }
}

async function loadUsers() {
  usersError.textContent = '';
  try {
    const users = await api('/users');
    currentUsers = users;
    renderUsers(users);
  } catch (error) {
    usersError.textContent = error.message;
  }
}

async function saveUser(id) {
  const name = document.querySelector(`[data-testid="edit-name-${id}"]`).value;
  const email = document.querySelector(`[data-testid="edit-email-${id}"]`).value;

  try {
    await api(`/users/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ name, email }),
    });
    editingId = null;
    await loadUsers();
  } catch (error) {
    usersError.textContent = error.message;
  }
}

async function deleteUser(id) {
  try {
    await api(`/users/${id}`, { method: 'DELETE' });
    if (editingId === id) {
      editingId = null;
    }
    await loadUsers();
  } catch (error) {
    usersError.textContent = error.message;
  }
}

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  loginError.textContent = '';

  const email = document.getElementById('login-email').value;
  const password = document.getElementById('login-password').value;

  try {
    const data = await api('/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    setToken(data.token);
    loginForm.reset();
    showView('users');
    await loadUsers();
  } catch (error) {
    loginError.textContent = error.message;
  }
});

registerForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  registerError.textContent = '';

  const name = document.getElementById('register-name').value;
  const email = document.getElementById('register-email').value;
  const password = document.getElementById('register-password').value;

  try {
    await api('/register', {
      method: 'POST',
      body: JSON.stringify({ name, email, password }),
    });
    registerForm.reset();
    showLogin('Cuenta creada. Inicia sesión.');
  } catch (error) {
    registerError.textContent = error.message;
  }
});

createForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  createError.textContent = '';

  const name = document.getElementById('create-name').value;
  const email = document.getElementById('create-email').value;
  const password = document.getElementById('create-password').value;

  try {
    await api('/users', {
      method: 'POST',
      body: JSON.stringify({ name, email, password }),
    });
    createForm.reset();
    await loadUsers();
  } catch (error) {
    createError.textContent = error.message;
  }
});

document.getElementById('go-register').addEventListener('click', showRegister);
document.getElementById('go-login').addEventListener('click', () => showLogin());

document.getElementById('logout').addEventListener('click', () => {
  clearToken();
  editingId = null;
  currentUsers = [];
  usersList.textContent = '';
  showLogin();
});

if (getToken()) {
  showView('users');
  loadUsers();
} else {
  showLogin();
}
