const icons = {
  logo: '<path d="m7 7-5 5 5 5m10-10 5 5-5 5M8.5 5.5 12 2l3.5 3.5M12 2v9l-3 4v5"/><circle cx="9" cy="21" r="1.25" fill="currentColor"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.2"/><rect x="14" y="3" width="7" height="7" rx="1.2"/><rect x="3" y="14" width="7" height="7" rx="1.2"/><rect x="14" y="14" width="7" height="7" rx="1.2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  box: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Zm0 9 8-4.5m-8 4.5L4 7.5m8 4.5v9m-4-15.75 8 4.5"/>',
  upload: '<path d="M12 15V3m-4 4 4-4 4 4M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
  right: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  left: '<path d="M19 12H5m6-6-6 6 6 6"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>',
  exit: '<path d="M10 17l5-5-5-5m5 5H3m10-8h6a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6"/>',
  file: '<path d="M13 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10l-7-7Zm0 0v7h7M8 15h8m-8 3h5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  download: '<path d="M12 3v12m-4-4 4 4 4-4M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
  eye: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="2.5"/>',
  eyeOff: '<path d="m3 3 18 18M10.6 6.1A10 10 0 0 1 12 6c6.5 0 10 6 10 6a15 15 0 0 1-3 3.4M6.2 7.8A16 16 0 0 0 2 12s3.5 6 10 6a10 10 0 0 0 3.4-.6"/>',
  code: '<path d="m8 6-6 6 6 6m8-12 6 6-6 6m-2-14-4 16"/>',
};

const icon = (name, size = 20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
const brand = () => `<div class="brand">${icon('logo', 30)}<span>Infra<span>Code</span></span></div>`;
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);

const app = document.querySelector('#app');
const sessionKey = 'infracode-demo-session';
const demoEmail = 'demo@infracode.dev';
const demoPassword = 'infracode-demo';
const maxFileSize = 50 * 1024 * 1024;
let databasePromise;
let notice = '';

function database() {
  databasePromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('infracode', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('applications', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch((error) => {
    databasePromise = undefined;
    throw error;
  });
  return databasePromise;
}

async function accessApplications(mode, action) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('applications', mode);
    const request = action(transaction.objectStore('applications'));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

function navigate(view) {
  const hash = `#${view}`;
  if (location.hash === hash) render();
  else location.hash = hash;
}

function renderLogin() {
  app.innerHTML = `
    <main class="login">
      <section class="login-main">
        ${brand()}
        <div class="login-content">
          <div class="login-icon">${icon('logo', 23)}</div>
          <h1>Acesse seu workspace</h1>
          <p class="muted">Entre para cadastrar e gerenciar suas aplicações.</p>
          <form id="login-form">
            <label for="email">E-mail</label>
            <input id="email" name="email" required type="email" autocomplete="username" placeholder="voce@empresa.com">
            <label for="password">Senha</label>
            <div class="password-field">
              <input id="password" name="password" required type="password" autocomplete="current-password" placeholder="Digite sua senha">
              <button type="button" class="icon-button" id="show-password" aria-label="Mostrar senha">${icon('eye')}</button>
            </div>
            <p class="error" id="login-error" role="alert" hidden></p>
            <button class="button primary login-submit" type="submit">Entrar no workspace ${icon('right', 18)}</button>
          </form>
          <div class="demo-hint">
            <span>Ambiente de demonstração</span>
            <button type="button" class="link-button" id="fill-demo">Usar credenciais demo</button>
          </div>
        </div>
        <footer class="login-footer">InfraCode <span>·</span> Workspace de aplicações</footer>
      </section>
      <aside class="login-visual" aria-hidden="true">
        <div class="visual-diagram">
          <div class="diagram-track"></div>
          <div class="diagram-node side-node">${icon('code', 26)}</div>
          <div class="diagram-node center-node">${icon('logo', 55)}</div>
          <div class="diagram-node side-node">${icon('box', 26)}</div>
        </div>
        <div class="visual-caption">
          <div class="eyebrow"><span class="indicator"></span> WORKSPACE INFRACODE</div>
          <p>Seus projetos.<br><span>Em um só lugar.</span></p>
        </div>
      </aside>
    </main>`;

  const form = document.querySelector('#login-form');
  const error = document.querySelector('#login-error');
  const email = form.elements.email;
  const password = form.elements.password;
  const toggle = document.querySelector('#show-password');
  toggle.addEventListener('click', () => {
    const show = password.type === 'password';
    password.type = show ? 'text' : 'password';
    toggle.innerHTML = icon(show ? 'eyeOff' : 'eye');
    toggle.setAttribute('aria-label', show ? 'Ocultar senha' : 'Mostrar senha');
  });
  document.querySelector('#fill-demo').addEventListener('click', () => {
    email.value = demoEmail;
    password.value = demoPassword;
    error.hidden = true;
    form.querySelector('[type="submit"]').focus();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (email.value.trim().toLowerCase() !== demoEmail || password.value !== demoPassword) {
      error.textContent = 'Credenciais inválidas. Use as credenciais de demonstração para entrar.';
      error.hidden = false;
      return;
    }
    sessionStorage.setItem(sessionKey, 'active');
    navigate('nova-aplicacao');
  });
}

function shell(view, content) {
  const isNew = view === 'nova-aplicacao';
  app.innerHTML = `
    <div class="workspace">
      <aside class="sidebar">
        ${brand()}
        <div class="sidebar-body">
          <div class="workspace-id">
            <span class="workspace-avatar">${icon('box', 18)}</span>
            <div><strong>Meu workspace</strong><small>Demonstração</small></div>
          </div>
          <nav class="sidebar-nav" aria-label="Workspace">
            <span class="nav-label">WORKSPACE</span>
            <a href="#aplicacoes" ${isNew ? '' : 'aria-current="page"'}>${icon('grid', 17)}<span>Aplicações</span></a>
            <a href="#nova-aplicacao" ${isNew ? 'aria-current="page"' : ''}>${icon('plus', 18)}<span>Nova aplicação</span></a>
          </nav>
        </div>
        <div class="account">
          <div class="account-avatar" aria-hidden="true">D</div>
          <div><strong>Conta demo</strong><small>${demoEmail}</small></div>
          <button type="button" class="icon-button" id="logout" title="Sair" aria-label="Sair">${icon('exit', 17)}</button>
        </div>
      </aside>
      <div class="workspace-main">
        <header class="topbar">
          <nav class="breadcrumbs" aria-label="Localização">
            ${icon('grid', 16)}
            ${isNew ? `<a href="#aplicacoes">Aplicações</a>${icon('chevron', 13)}<span aria-current="page">Nova aplicação</span>` : '<span aria-current="page">Aplicações</span>'}
          </nav>
          <span class="local-status"><span class="indicator"></span> Ambiente local</span>
        </header>
        <main class="main-content" id="workspace-content">${content}</main>
      </div>
    </div>`;
  document.querySelector('#logout').addEventListener('click', () => {
    sessionStorage.removeItem(sessionKey);
    notice = '';
    navigate('login');
  });
}

function renderRegistration() {
  shell('nova-aplicacao', `
    <header class="page-intro">
      <a class="back-link" href="#aplicacoes">${icon('left', 16)} Voltar para aplicações</a>
      <h1>Nova aplicação</h1>
      <p>Preencha os dados da aplicação e adicione o arquivo do projeto.</p>
    </header>
    <form id="application-form">
      <div class="form-grid">
        <section class="panel details-panel" aria-labelledby="details-title">
          <header class="panel-header">
            <div class="panel-icon">${icon('box', 21)}</div>
            <div><h2 id="details-title">Dados da aplicação</h2><p>Identifique seu projeto no workspace.</p></div>
          </header>
          <div class="fields">
            <div>
              <label for="application-name">Nome da aplicação <span class="required" aria-hidden="true">*</span></label>
              <input id="application-name" name="applicationName" required maxlength="80" placeholder="Ex. API de pagamentos">
            </div>
            <div>
              <label for="description">Descrição <span class="optional">Opcional</span></label>
              <textarea id="description" name="description" maxlength="300" rows="4" placeholder="Descreva brevemente o que sua aplicação faz"></textarea>
              <span class="counter" id="description-count" aria-hidden="true">0 / 300</span>
            </div>
          </div>
        </section>
        <section class="panel upload-panel" aria-labelledby="upload-title">
          <header class="panel-header">
            <div class="panel-icon">${icon('upload', 21)}</div>
            <div><h2 id="upload-title">Arquivo do projeto</h2><p>Envie o código-fonte em um arquivo ZIP.</p></div>
          </header>
          <input id="project-file" type="file" accept=".zip,application/zip" hidden>
          <div class="upload-widget">
            <button class="dropzone" type="button" id="choose-file" aria-describedby="upload-limits upload-error">
              <span class="drop-icon">${icon('upload', 26)}</span>
              <strong>Arraste o arquivo ZIP aqui</strong>
              <span class="muted">ou <span class="file-trigger">selecione um arquivo</span></span>
              <span class="upload-limits" id="upload-limits">.ZIP <span>·</span> ATÉ 50 MB</span>
            </button>
            <div class="selected-file" id="selected-file" hidden>
              <span class="drop-icon">${icon('file', 26)}</span>
              <strong id="file-name"></strong>
              <span class="muted" id="file-size"></span>
              <button class="link-button" type="button" id="remove-file">${icon('close', 15)} Remover arquivo</button>
            </div>
          </div>
          <p class="error" id="upload-error" role="alert" hidden></p>
        </section>
      </div>
      <footer class="form-actions">
        <p class="field-note"><span class="required" aria-hidden="true">*</span> Nome e arquivo são obrigatórios.</p>
        <div class="action-buttons">
          <a class="button secondary" href="#aplicacoes">Cancelar</a>
          <button class="button primary" type="submit">Cadastrar aplicação ${icon('right', 18)}</button>
        </div>
      </footer>
      <p class="error save-error" id="save-error" role="alert" hidden></p>
    </form>`);

  wireRegistration();
}

function wireRegistration() {
  const form = document.querySelector('#application-form');
  const fileInput = document.querySelector('#project-file');
  const dropzone = document.querySelector('#choose-file');
  const selected = document.querySelector('#selected-file');
  const uploadError = document.querySelector('#upload-error');
  const saveError = document.querySelector('#save-error');
  const submit = form.querySelector('[type="submit"]');
  const name = form.elements.applicationName;
  const description = form.elements.description;
  let projectFile = null;
  let selectionVersion = 0;
  let validating = false;
  let saving = false;

  description.addEventListener('input', () => {
    document.querySelector('#description-count').textContent = `${description.value.length} / 300`;
  });
  name.addEventListener('input', () => name.setCustomValidity(''));
  dropzone.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    setFile(fileInput.files);
    fileInput.value = '';
  });
  for (const eventName of ['dragover', 'dragleave', 'drop']) {
    dropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      dropzone.classList.toggle('dragging', event.type === 'dragover');
      if (event.type === 'drop') setFile(event.dataTransfer.files);
    });
  }
  document.querySelector('#remove-file').addEventListener('click', () => {
    if (saving) return;
    projectFile = null;
    selected.hidden = true;
    dropzone.hidden = false;
    dropzone.focus();
  });

  async function setFile(files) {
    if (!files.length || saving) return;
    const version = ++selectionVersion;
    const file = files[0];
    validating = true;
    submit.disabled = true;
    uploadError.hidden = true;
    let error;

    try {
      if (files.length !== 1) error = 'Selecione apenas um arquivo ZIP.';
      else if (!file.name.toLowerCase().endsWith('.zip')) error = 'Selecione um arquivo com extensão .zip.';
      else if (file.size > maxFileSize) error = 'O arquivo deve ter até 50 MB.';
      else {
        const bytes = new Uint8Array(await file.slice(0, 4).arrayBuffer());
        const signature = bytes[2] * 256 + bytes[3];
        if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || ![0x0304, 0x0506].includes(signature)) {
          error = 'O arquivo selecionado não parece ser um ZIP válido.';
        }
      }
    } catch {
      error = 'Não foi possível ler o arquivo. Selecione-o novamente.';
    }
    if (version !== selectionVersion) return;
    validating = false;
    submit.disabled = false;
    if (error) {
      uploadError.textContent = error;
      uploadError.hidden = false;
      return;
    }

    projectFile = file;
    const focusedDropzone = document.activeElement === dropzone;
    document.querySelector('#file-name').textContent = file.name;
    document.querySelector('#file-size').textContent = formatSize(file.size);
    selected.hidden = false;
    dropzone.hidden = true;
    if (focusedDropzone) document.querySelector('#remove-file').focus();
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (validating || saving) return;
    saveError.hidden = true;
    const applicationName = name.value.trim();
    if (!applicationName) {
      name.setCustomValidity('Informe o nome da aplicação.');
      name.reportValidity();
      return;
    }
    if (!projectFile) {
      uploadError.textContent = 'Adicione o arquivo ZIP do projeto.';
      uploadError.hidden = false;
      dropzone.focus();
      return;
    }

    saving = true;
    submit.disabled = true;
    submit.textContent = 'Cadastrando…';
    try {
      await accessApplications('readwrite', (store) => store.add({
        id: crypto.randomUUID(),
        name: applicationName,
        description: description.value.trim(),
        file: projectFile,
        createdAt: Date.now(),
      }));
      if (!form.isConnected) return;
      notice = 'Aplicação cadastrada com sucesso.';
      navigate('aplicacoes');
    } catch {
      saveError.textContent = 'Não foi possível salvar a aplicação neste navegador. Verifique o espaço disponível e tente novamente.';
      saveError.hidden = false;
    } finally {
      saving = false;
      submit.disabled = false;
      submit.innerHTML = `Cadastrar aplicação ${icon('right', 18)}`;
    }
  });
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const formatter = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });
  if (bytes < 1024 * 1024) return `${formatter.format(bytes / 1024)} KB`;
  return `${formatter.format(bytes / (1024 * 1024))} MB`;
}

async function renderApplications() {
  shell('aplicacoes', `
    <header class="page-intro list-intro">
      <div><h1>Aplicações</h1><p>Consulte os projetos cadastrados neste navegador.</p></div>
      <a class="button primary" href="#nova-aplicacao">${icon('plus', 18)} Nova aplicação</a>
    </header>
    <p class="success" role="status" ${notice ? '' : 'hidden'}>${icon('check', 18)} ${escapeHtml(notice)}</p>
    <div id="application-list" aria-live="polite"><p class="muted">Carregando aplicações…</p></div>`);
  notice = '';
  const list = document.querySelector('#application-list');

  try {
    const applications = await accessApplications('readonly', (store) => store.getAll());
    if (!list.isConnected) return;
    if (!applications.length) {
      list.innerHTML = `
        <div class="panel empty-state">
          <span class="drop-icon">${icon('box', 27)}</span>
          <h2>Nenhuma aplicação cadastrada</h2>
          <p>Adicione seu primeiro projeto ao workspace.</p>
          <a class="button secondary" href="#nova-aplicacao">${icon('plus', 18)} Cadastrar aplicação</a>
        </div>`;
      return;
    }

    applications.sort((first, second) => second.createdAt - first.createdAt);
    list.innerHTML = `<ul class="application-list">${applications.map((application) => `
      <li class="panel application-row">
        <span class="panel-icon">${icon('box', 21)}</span>
        <div class="application-info">
          <h2>${escapeHtml(application.name)}</h2>
          ${application.description ? `<p>${escapeHtml(application.description)}</p>` : ''}
          <small>${escapeHtml(application.file.name)} · ${formatSize(application.file.size)}</small>
        </div>
        <button class="button secondary download-button" type="button" data-download="${escapeHtml(application.id)}">${icon('download', 17)} Baixar ZIP</button>
      </li>`).join('')}</ul>`;

    list.addEventListener('click', (event) => {
      const button = event.target.closest('[data-download]');
      if (!button) return;
      const application = applications.find(({ id }) => id === button.dataset.download);
      if (!application) return;
      const link = document.createElement('a');
      link.href = URL.createObjectURL(application.file);
      link.download = application.file.name;
      list.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    });
  } catch {
    list.innerHTML = '<p class="error" role="alert">Não foi possível carregar as aplicações neste navegador.</p>';
  }
}

function render() {
  const view = location.hash.slice(1);
  if (!sessionStorage.getItem(sessionKey) || view === 'login') {
    document.title = 'Entrar | InfraCode';
    renderLogin();
  } else if (view === 'aplicacoes') {
    document.title = 'Aplicações | InfraCode';
    renderApplications();
  } else {
    document.title = 'Nova aplicação | InfraCode';
    renderRegistration();
  }
}

window.addEventListener('hashchange', () => {
  render();
  window.scrollTo(0, 0);
});
render();
