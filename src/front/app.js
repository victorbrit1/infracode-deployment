const icons = {
  logo: '<path d="m7 7-5 5 5 5m10-10 5 5-5 5M8.5 5.5 12 2l3.5 3.5M12 2v9l-3 4v5"/><circle cx="9" cy="21" r="1.25" fill="currentColor"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.2"/><rect x="14" y="3" width="7" height="7" rx="1.2"/><rect x="3" y="14" width="7" height="7" rx="1.2"/><rect x="14" y="14" width="7" height="7" rx="1.2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  box: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Zm0 9 8-4.5m-8 4.5L4 7.5m8 4.5v9m-4-15.75 8 4.5"/>',
  github: '<path fill="currentColor" stroke="none" d="M12 .75a11.25 11.25 0 0 0-3.56 21.92c.56.1.77-.24.77-.54v-2.1c-3.13.68-3.79-1.33-3.79-1.33-.51-1.3-1.25-1.65-1.25-1.65-1.02-.7.08-.68.08-.68 1.13.08 1.72 1.16 1.72 1.16 1.01 1.72 2.64 1.22 3.28.93.1-.73.39-1.22.71-1.5-2.5-.28-5.13-1.25-5.13-5.56 0-1.23.44-2.23 1.16-3.02-.12-.28-.5-1.43.11-2.98 0 0 .95-.3 3.1 1.15a10.78 10.78 0 0 1 5.63 0c2.15-1.45 3.1-1.15 3.1-1.15.61 1.55.23 2.7.11 2.98.72.79 1.16 1.79 1.16 3.02 0 4.32-2.63 5.27-5.14 5.55.4.35.76 1.03.76 2.08v3.09c0 .3.2.65.77.54A11.25 11.25 0 0 0 12 .75Z"/>',
  external: '<path d="M13 5h6v6m0-6-8 8m-2-8H6a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3"/>',
  right: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  left: '<path d="M19 12H5m6-6-6 6 6 6"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>',
  exit: '<path d="M10 17l5-5-5-5m5 5H3m10-8h6a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  eye: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="2.5"/>',
  eyeOff: '<path d="m3 3 18 18M10.6 6.1A10 10 0 0 1 12 6c6.5 0 10 6 10 6a15 15 0 0 1-3 3.4M6.2 7.8A16 16 0 0 0 2 12s3.5 6 10 6a10 10 0 0 0 3.4-.6"/>',
  code: '<path d="m8 6-6 6 6 6m8-12 6 6-6 6m-2-14-4 16"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
  alert: '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
};

const icon = (name, size = 20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
const brand = () => `<div class="brand">${icon('logo', 30)}<span>Infra<span>Code</span></span></div>`;
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);

const app = document.querySelector('#app');
const demoEmail = 'demo@infracode.dev';
const demoPassword = 'infracode-demo';
let currentUser = null;
let authChecked = false;
let notice = '';
let activePollTimer = null;

function stopPolling() {
  if (activePollTimer) {
    clearTimeout(activePollTimer);
    activePollTimer = null;
  }
}

function generateIdempotencyKey() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return `rb-${globalThis.crypto.randomUUID()}`;
  }
  return `rb-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

function formatDateTime(timestamp) {
  if (!timestamp) return '—';
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      dateStyle: 'short',
      timeStyle: 'medium',
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toISOString();
  }
}

function publicApplicationUrl(port) {
  const url = new URL(location.origin);
  url.protocol = 'http:';
  url.port = String(port);
  url.pathname = '/';
  url.search = '';
  url.hash = '';
  return url.href;
}

function statusMeta(status) {
  switch (status) {
    case 'queued':
      return { label: 'Na fila', tone: 'pending' };
    case 'running':
      return { label: 'Iniciando container', tone: 'pending' };
    case 'verifying':
      return { label: 'Verificando saúde', tone: 'pending' };
    case 'switching':
      return { label: 'Alternando tráfego', tone: 'pending' };
    case 'succeeded':
      return { label: 'Concluído', tone: 'success' };
    case 'failed':
      return { label: 'Falhou', tone: 'danger' };
    case 'canceled':
      return { label: 'Cancelado', tone: 'muted' };
    default:
      return { label: status || 'Desconhecido', tone: 'muted' };
  }
}

async function apiRequest(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok && response.status >= 500 && !data.error) {
    data.error = `A API está indisponível (HTTP ${response.status}). Tente novamente após a recuperação do serviço.`;
  }
  return { ok: response.ok, status: response.status, data };
}

async function restoreSession() {
  try {
    const result = await apiRequest('/api/auth/me', { method: 'GET' });
    currentUser = result.ok && result.data?.authenticated && result.data?.user ? result.data.user : null;
  } catch {
    currentUser = null;
  } finally {
    authChecked = true;
  }
}

function navigate(view) {
  const hash = `#${view}`;
  if (location.hash === hash) render();
  else location.hash = hash;
}

function renderAuth(mode = 'login') {
  const isRegister = mode === 'register';
  const submitLabel = isRegister ? 'Criar conta e entrar' : 'Entrar no workspace';
  app.innerHTML = `
    <main class="login">
      <section class="login-main">
        ${brand()}
        <div class="login-content">
          <div class="login-icon">${icon('logo', 23)}</div>
          <h1>${isRegister ? 'Crie sua conta' : 'Acesse seu workspace'}</h1>
          <p class="muted">${isRegister ? 'Cadastre-se para persistir seu acesso e gerenciar suas aplicações.' : 'Entre para cadastrar e gerenciar suas aplicações.'}</p>
          <form id="login-form">
            ${isRegister ? `
              <label for="name">Nome</label>
              <input id="name" name="name" required minlength="2" maxlength="80" autocomplete="name" placeholder="Seu nome">
            ` : ''}
            <label for="email">E-mail</label>
            <input id="email" name="email" required type="email" autocomplete="username" placeholder="voce@empresa.com">
            <label for="password">Senha</label>
            <div class="password-field">
              <input id="password" name="password" required ${isRegister ? 'minlength="6" maxlength="128" autocomplete="new-password"' : 'autocomplete="current-password"'} type="password" placeholder="${isRegister ? 'Mínimo de 6 caracteres' : 'Digite sua senha'}">
              <button type="button" class="icon-button" id="show-password" aria-label="Mostrar senha">${icon('eye')}</button>
            </div>
            ${isRegister ? '' : `
              <label class="auth-checkbox">
                <input id="remember" name="remember" type="checkbox" checked>
                <span>Manter sessão conectada neste navegador</span>
              </label>
            `}
            <p class="error" id="login-error" role="alert" hidden></p>
            <button class="button primary login-submit" type="submit">${submitLabel} ${icon('right', 18)}</button>
          </form>
          ${isRegister ? '' : `
            <div class="demo-hint">
              <span>Ambiente de demonstração</span>
              <button type="button" class="link-button" id="fill-demo">Usar credenciais demo</button>
            </div>
          `}
          <div class="auth-switch">
            <span>${isRegister ? 'Já possui uma conta?' : 'Ainda não tem conta?'}</span>
            <button type="button" class="link-button" id="switch-auth-mode">${isRegister ? 'Entrar no workspace' : 'Criar conta'}</button>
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
  const submit = form.querySelector('[type="submit"]');
  const name = form.elements.name;
  const email = form.elements.email;
  const password = form.elements.password;
  const remember = form.elements.remember;
  const toggle = document.querySelector('#show-password');
  let submitting = false;

  toggle.addEventListener('click', () => {
    const show = password.type === 'password';
    password.type = show ? 'text' : 'password';
    toggle.innerHTML = icon(show ? 'eyeOff' : 'eye');
    toggle.setAttribute('aria-label', show ? 'Ocultar senha' : 'Mostrar senha');
  });

  document.querySelector('#fill-demo')?.addEventListener('click', () => {
    email.value = demoEmail;
    password.value = demoPassword;
    error.hidden = true;
    submit.focus();
  });

  document.querySelector('#switch-auth-mode').addEventListener('click', () => {
    navigate(isRegister ? 'login' : 'cadastro');
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitting) return;
    error.hidden = true;
    submitting = true;
    submit.disabled = true;
    submit.textContent = isRegister ? 'Criando conta…' : 'Entrando…';

    try {
      const endpoint = isRegister ? '/api/auth/register' : '/api/auth/login';
      const payload = isRegister
        ? { name: name.value.trim(), email: email.value.trim(), password: password.value, remember: true }
        : { email: email.value.trim(), password: password.value, remember: Boolean(remember?.checked) };

      const result = await apiRequest(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      if (!form.isConnected) return;

      if (!result.ok || !result.data?.user) {
        error.textContent = result.data?.error || 'Não foi possível concluir a autenticação.';
        error.hidden = false;
        return;
      }

      currentUser = result.data.user;
      navigate('aplicacoes');
    } catch {
      if (!form.isConnected) return;
      error.textContent = 'Não foi possível conectar ao servidor. Tente novamente.';
      error.hidden = false;
    } finally {
      submitting = false;
      if (form.isConnected) {
        submit.disabled = false;
        submit.innerHTML = `${submitLabel} ${icon('right', 18)}`;
      }
    }
  });
}

function shell(view, content, currentPage) {
  const isNew = view === 'nova-aplicacao';
  const displayName = currentUser?.name || 'Usuário';
  const displayEmail = currentUser?.email || '';
  const avatarLetter = (displayName || displayEmail || 'U').trim().charAt(0).toUpperCase();
  const workspaceBadge = displayEmail === demoEmail ? 'Demonstração' : 'Conta ativa';
  app.innerHTML = `
    <div class="workspace">
      <aside class="sidebar">
        ${brand()}
        <div class="sidebar-body">
          <div class="workspace-id">
            <span class="workspace-avatar">${icon('box', 18)}</span>
            <div><strong>Meu workspace</strong><small>${workspaceBadge}</small></div>
          </div>
          <nav class="sidebar-nav" aria-label="Workspace">
            <span class="nav-label">WORKSPACE</span>
            <a href="#aplicacoes" ${isNew ? '' : 'aria-current="page"'}>${icon('grid', 17)}<span>Aplicações</span></a>
            <a href="#nova-aplicacao" ${isNew ? 'aria-current="page"' : ''}>${icon('plus', 18)}<span>Nova aplicação</span></a>
          </nav>
        </div>
        <div class="account">
          <div class="account-avatar" aria-hidden="true">${escapeHtml(avatarLetter)}</div>
          <div class="account-meta"><strong>${escapeHtml(displayName)}</strong><small>${escapeHtml(displayEmail)}</small></div>
          <button type="button" class="icon-button" id="logout" title="Sair" aria-label="Sair">${icon('exit', 17)}</button>
        </div>
      </aside>
      <div class="workspace-main">
        <header class="topbar">
          <nav class="breadcrumbs" aria-label="Localização">
            ${icon('grid', 16)}
            ${currentPage ? `<a href="#aplicacoes">Aplicações</a>${icon('chevron', 13)}<span aria-current="page">${currentPage}</span>` : '<span aria-current="page">Aplicações</span>'}
          </nav>
          <span class="local-status"><span class="indicator"></span> Ambiente local</span>
        </header>
        <main class="main-content" id="workspace-content">${content}</main>
      </div>
    </div>`;
  document.querySelector('#logout').addEventListener('click', async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // Clear local state even if the network request fails.
    }
    currentUser = null;
    notice = '';
    navigate('login');
  });
}

function renderRegistration(application) {
  const title = application ? 'Editar aplicação' : 'Nova aplicação';
  const submitLabel = application ? 'Salvar alterações' : 'Cadastrar aplicação';
  document.title = `${title} | InfraCode`;
  shell(application ? 'aplicacoes' : 'nova-aplicacao', `
    <header class="page-intro">
      <a class="back-link" href="#aplicacoes">${icon('left', 16)} Voltar para aplicações</a>
      <h1>${title}</h1>
      <p>${application ? 'Atualize o nome, a descrição e o repositório da aplicação.' : 'Preencha os dados da aplicação e vincule um repositório do GitHub.'}</p>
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
              <input id="application-name" name="applicationName" required maxlength="80" value="${escapeHtml(application?.name ?? '')}" placeholder="Ex. API de pagamentos">
            </div>
            <div>
              <label for="description">Descrição <span class="optional">Opcional</span></label>
              <textarea id="description" name="description" maxlength="300" rows="4" placeholder="Descreva brevemente o que sua aplicação faz">${escapeHtml(application?.description ?? '')}</textarea>
              <span class="counter" id="description-count" aria-hidden="true">${application?.description?.length ?? 0} / 300</span>
            </div>
          </div>
        </section>
        <section class="panel repository-panel" aria-labelledby="repository-title">
          <header class="panel-header">
            <div class="panel-icon">${icon('github', 21)}</div>
            <div><h2 id="repository-title">Repositório GitHub</h2><p>Vincule o código-fonte da aplicação.</p></div>
          </header>
          <div class="fields">
            <div>
              <label for="repository-url">URL do repositório <span class="required" aria-hidden="true">*</span></label>
              <input id="repository-url" name="repositoryUrl" type="url" required value="${escapeHtml(application?.repositoryUrl ?? '')}" autocapitalize="none" spellcheck="false" placeholder="https://github.com/organizacao/repositorio" aria-describedby="repository-hint repository-error">
              <p class="field-hint" id="repository-hint">Cole a URL da página principal do repositório.</p>
              <p class="error repository-error" id="repository-error" role="alert" hidden></p>
            </div>
          </div>
        </section>
      </div>
      <footer class="form-actions">
        <p class="field-note"><span class="required" aria-hidden="true">*</span> Nome e URL do repositório são obrigatórios.</p>
        <div class="action-buttons">
          <a class="button secondary" href="#aplicacoes">Cancelar</a>
          <button class="button primary" type="submit">${submitLabel} ${icon('right', 18)}</button>
        </div>
      </footer>
      <p class="error save-error" id="save-error" role="alert" hidden></p>
    </form>`, title);

  wireRegistration(application, submitLabel);
}

function githubRepository(value) {
  if (!value) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || !['github.com', 'www.github.com'].includes(url.host)
    || url.username || url.password) return null;

  const match = url.pathname.match(/^\/([a-z0-9][a-z0-9_-]*)\/([a-z0-9._-]+)\/?$/i);
  if (!match) return null;

  const [, owner, path] = match;
  const repository = path.replace(/(?:\.git)+$/i, '');
  if (!repository || repository === '.' || repository === '..') return null;
  return { url: 'https://github.com/' + owner + '/' + repository, name: owner + '/' + repository };
}

function wireRegistration(application, submitLabel) {
  const form = document.querySelector('#application-form');
  const repositoryError = document.querySelector('#repository-error');
  const saveError = document.querySelector('#save-error');
  const submit = form.querySelector('[type="submit"]');
  const name = form.elements.applicationName;
  const description = form.elements.description;
  const repositoryUrl = form.elements.repositoryUrl;
  let saving = false;

  description.addEventListener('input', () => {
    document.querySelector('#description-count').textContent = description.value.length + ' / 300';
  });
  name.addEventListener('input', () => name.setCustomValidity(''));
  repositoryUrl.addEventListener('input', () => {
    repositoryUrl.removeAttribute('aria-invalid');
    repositoryError.hidden = true;
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return;
    saveError.hidden = true;

    const applicationName = name.value.trim();
    if (!applicationName) {
      name.setCustomValidity('Informe o nome da aplicação.');
      name.reportValidity();
      return;
    }
    const repository = githubRepository(repositoryUrl.value);
    if (!repository) {
      repositoryError.textContent = 'Informe uma URL no formato https://github.com/organizacao/repositorio.';
      repositoryError.hidden = false;
      repositoryUrl.setAttribute('aria-invalid', 'true');
      repositoryUrl.focus();
      return;
    }

    saving = true;
    submit.disabled = true;
    submit.textContent = 'Salvando…';

    try {
      const payload = {
        name: applicationName,
        description: description.value.trim(),
        repositoryUrl: repository.url,
      };
      const result = application
        ? await apiRequest(`/api/applications/${encodeURIComponent(application.id)}`, {
            method: 'PUT',
            body: JSON.stringify(payload),
          })
        : await apiRequest('/api/applications', {
            method: 'POST',
            body: JSON.stringify(payload),
          });

      if (!form.isConnected) return;
      if (!result.ok) {
        saveError.textContent = result.data?.error || 'Não foi possível salvar a aplicação no servidor. Tente novamente.';
        saveError.hidden = false;
        return;
      }

      notice = application ? 'Aplicação atualizada com sucesso.' : 'Aplicação cadastrada com sucesso.';
      navigate('aplicacoes');
    } catch {
      if (!form.isConnected) return;
      saveError.textContent = 'Não foi possível salvar a aplicação no servidor. Tente novamente.';
      saveError.hidden = false;
    } finally {
      saving = false;
      if (form.isConnected) {
        submit.disabled = false;
        submit.innerHTML = submitLabel + ' ' + icon('right', 18);
      }
    }
  });
}

async function renderRepositoryLink(id) {
  const title = 'Editar aplicação';
  document.title = title + ' | InfraCode';
  shell('aplicacoes', '<p class="muted">Carregando aplicação…</p>', title);
  const content = document.querySelector('#workspace-content');
  try {
    const result = await apiRequest(`/api/applications/${encodeURIComponent(id)}`, { method: 'GET' });
    if (!content.isConnected) return;
    if (!result.ok) {
      content.innerHTML = `<p class="error" role="alert">${escapeHtml(result.data?.error || 'Não foi possível carregar a aplicação.')}</p>`;
      return;
    }
    const application = result.data;
    if (application) renderRegistration(application);
    else navigate('aplicacoes');
  } catch {
    if (content.isConnected) content.innerHTML = '<p class="error" role="alert">Não foi possível carregar a aplicação.</p>';
  }
}

async function renderWebhookSettings(id) {
  const section = document.querySelector('#webhook-settings');
  if (!section) return;
  const endpoint = `/api/applications/${encodeURIComponent(id)}/webhook`;
  try {
    const result = await apiRequest(endpoint);
    if (!section.isConnected) return;
    if (!result.ok) throw new Error(result.data?.error || 'Não foi possível carregar o webhook.');
    const config = result.data;
    section.innerHTML = `
      <header class="panel-header"><div class="panel-icon">${icon('github', 21)}</div><div><h2>Deploy automático</h2><p>Publique cada push na branch configurada, após um primeiro deploy manual bem-sucedido.</p></div></header>
      <label class="auth-checkbox"><input id="webhook-enabled" type="checkbox" ${config.enabled ? 'checked' : ''}>Ativar deploy automático pelo GitHub</label>
      <p class="field-hint">Reutiliza as variáveis e o MySQL da versão ativa bem-sucedida. Pushes recebidos durante outra operação aguardam na fila. Desativar descarta pushes pendentes; deploys já enfileirados continuam.</p>
      <label for="webhook-url">Payload URL do webhook</label><input id="webhook-url" readonly value="${escapeHtml(new URL(config.path, location.origin).href)}">
      <ol><li>No repositório GitHub, abra Settings → Webhooks → Add webhook.</li><li>Copie a Payload URL acima e escolha Content type: application/json.</li><li>Use o Secret exibido ao ativar e selecione Just the push event. Mantenha Active marcado.</li></ol>
      <p class="field-hint">Branch: <strong>${escapeHtml(config.branch)}</strong>. O GitHub precisa alcançar esta URL pela internet.</p>
      ${config.configurationChanged ? '<p class="error">Repositório ou branch alterados. Salve novamente o deploy automático para reativar esta configuração.</p>' : ''}
      <p id="webhook-last-delivery" class="field-hint"></p>
      <div id="webhook-secret-box" hidden><label for="webhook-secret">Secret — copie agora para o GitHub; ele não será exibido novamente</label><input id="webhook-secret" readonly autocomplete="off" spellcheck="false"></div>
      <p id="webhook-message" role="status" hidden></p>
      <footer class="form-actions"><button id="save-webhook" type="button" class="button primary">Salvar deploy automático</button><button id="rotate-webhook" type="button" class="button secondary" ${config.secretConfigured ? '' : 'disabled'}>Gerar novo segredo</button></footer>`;
    const checkbox = section.querySelector('#webhook-enabled');
    const save = section.querySelector('#save-webhook');
    const rotate = section.querySelector('#rotate-webhook');
    const message = section.querySelector('#webhook-message');
    const updateDelivery = delivery => {
      const status = { pending: 'aguardando na fila', queued: 'enviado ao worker', ignored: 'ignorado' };
      section.querySelector('#webhook-last-delivery').textContent = delivery
        ? `Último push: ${delivery.commitSha.slice(0, 7)} — ${status[delivery.status] || delivery.status}${delivery.reason ? `. ${delivery.reason}` : ''}. Consulte o Histórico para acompanhar o deploy.`
        : 'Nenhum push recebido ainda.';
    };
    updateDelivery(config.lastDelivery);
    const configure = async rotateSecret => {
      if (save.disabled) return;
      if (rotateSecret && !window.confirm('Gerar outro segredo invalida o anterior e descarta pushes pendentes. Você precisará atualizar o Secret no GitHub. Continuar?')) return;
      save.disabled = true;
      rotate.disabled = true;
      checkbox.disabled = true;
      message.hidden = true;
      try {
        const saved = await apiRequest(endpoint, { method: 'PUT', body: JSON.stringify({ enabled: checkbox.checked, rotateSecret }) });
        if (!section.isConnected) return;
        if (!saved.ok) throw new Error(saved.data?.error || 'Não foi possível salvar o webhook.');
        Object.assign(config, saved.data);
        checkbox.checked = config.enabled;
        if (saved.data.secret) {
          section.querySelector('#webhook-secret').value = saved.data.secret;
          section.querySelector('#webhook-secret-box').hidden = false;
          delete config.secret;
        }
        updateDelivery(config.lastDelivery);
        message.className = 'success';
        message.textContent = config.enabled ? 'Deploy automático ativado. Configure o webhook no GitHub com a URL e o segredo.' : 'Deploy automático desativado.';
      } catch (failure) {
        if (!section.isConnected) return;
        message.className = 'error';
        message.textContent = failure.message;
      } finally {
        if (section.isConnected) {
          save.disabled = false;
          rotate.disabled = !config.secretConfigured;
          checkbox.disabled = false;
          message.hidden = false;
        }
      }
    };
    save.addEventListener('click', () => configure(false));
    rotate.addEventListener('click', () => configure(true));
  } catch (failure) {
    if (section.isConnected) section.innerHTML = `<p class="error" role="alert">${escapeHtml(failure.message)}</p>`;
  }
}

async function renderDeploy(id) {
  document.title = 'Configurar deploy | InfraCode';
  shell('aplicacoes', '<p class="muted">Carregando configuração…</p>', 'Deploy');
  const content = document.querySelector('#workspace-content');
  try {
    const result = await apiRequest(`/api/applications/${encodeURIComponent(id)}`);
    if (!content.isConnected) return;
    if (!result.ok) throw new Error(result.data?.error || 'Não foi possível carregar a aplicação.');
    const application = result.data;
    const repository = githubRepository(application.repositoryUrl);
    if (!repository) {
      content.innerHTML = '<p class="error" role="alert">Vincule um repositório GitHub antes de configurar o deploy.</p><a class="button secondary" href="#aplicacoes">Voltar</a>';
      return;
    }
    content.innerHTML = `
      <header class="page-intro">
        <a class="back-link" href="#aplicacoes">${icon('left', 16)} Voltar para aplicações</a>
        <h1>Configurar deploy</h1>
        <p>${escapeHtml(application.name)} · ${escapeHtml(repository.name)}</p>
      </header>
      <form id="deploy-form">
        <section class="panel details-panel">
          <header class="panel-header"><div class="panel-icon">${icon('box', 21)}</div><div><h2>Configuração da aplicação</h2><p>O repositório deverá conter um Dockerfile na raiz.</p></div></header>
          <div class="fields">
            <div><label for="deploy-branch">Branch</label><input id="deploy-branch" name="branch" required maxlength="255" spellcheck="false" autocapitalize="none" value="${escapeHtml(application.deploymentBranch || 'main')}" placeholder="main"></div>
            <div><label for="deploy-port">Porta interna da aplicação</label><input id="deploy-port" name="port" type="number" min="1" max="65535" step="1" required value="${escapeHtml(application.deploymentPort || 3000)}" aria-describedby="deploy-port-hint"><p class="field-hint" id="deploy-port-hint">Porta em que a aplicação escuta dentro do container. A porta pública será definida na etapa de publicação.</p></div>
          </div>
        </section>
        <label class="auth-checkbox"><input type="checkbox" name="useMysql" id="use-mysql">Provisionar MySQL privado para esta aplicação</label>
        <div id="mysql-settings" hidden>
          <label for="mysql-name">Nome do banco</label><input id="mysql-name" name="mysqlName" value="app" pattern="[a-zA-Z][a-zA-Z0-9_]{0,39}">
          <label for="mysql-mapping">Mapeamento de variáveis MySQL (JSON, opcional)</label><textarea id="mysql-mapping" name="mysqlMapping" placeholder='{"host":"DB_HOST","port":"DB_PORT","database":"DB_NAME","user":"DB_USER","password":"DB_PASSWORD"}'></textarea>
          <label for="mysql-migration">Comando de migração (array JSON, opcional)</label><textarea id="mysql-migration" name="mysqlMigration" placeholder='["./node_modules/.bin/sequelize-cli","db:migrate"]'></textarea>
          <p class="field-hint">Credenciais são geradas automaticamente. Migrações rodam antes da publicação e não são desfeitas no rollback. Se o Dockerfile já executa migrações ao iniciar, deixe o comando vazio.</p>
        </div>
        <label for="deploy-env">Outras variáveis de ambiente (objeto JSON)</label><textarea id="deploy-env" name="env" rows="4" spellcheck="false" placeholder='{"NODE_ENV":"production"}'></textarea>
        <p class="field-hint">${escapeHtml(application.name)}${application.publicPort ? ` :${application.publicPort}` : ' — porta pública atribuída no primeiro deploy'}. O projeto será servido na raiz /.</p>
        <p class="error save-error" id="deploy-error" role="alert" hidden></p>
        <button class="button primary" type="button" id="start-deploy">Iniciar deploy</button>
        <footer class="form-actions"><a class="button secondary" href="#aplicacoes">Cancelar</a><button class="button primary" type="submit">Salvar configuração</button></footer>
      </form>
      <section id="webhook-settings" class="panel details-panel"><p class="muted">Carregando deploy automático…</p></section>`;
    const form = document.querySelector('#deploy-form');
    const button = form.querySelector('[type="submit"]');
    const error = document.querySelector('#deploy-error');
    const startDeploy = document.querySelector('#start-deploy');
    if (application.mysql) {
      form.elements.useMysql.checked = true;
      document.querySelector('#mysql-settings').hidden = false;
      form.elements.mysqlName.value = application.mysql.database;
      form.elements.mysqlMapping.value = JSON.stringify(application.mysql.mapping);
      form.elements.mysqlMigration.value = JSON.stringify(application.mysql.migrationCommand);
    }
    const updateMysqlFields = () => {
      document.querySelector('#mysql-settings').hidden = !form.elements.useMysql.checked;
      for (const name of ['mysqlName', 'mysqlMapping', 'mysqlMigration']) form.elements[name].disabled = !form.elements.useMysql.checked;
    };
    updateMysqlFields();
    form.elements.useMysql.addEventListener('change', updateMysqlFields);
    try {
      const readiness = await apiRequest('/api/deploy-readiness');
      if (!form.isConnected) return;
      if (!readiness.ok || !readiness.data.ready) {
        startDeploy.disabled = true;
        error.textContent = `Deploy indisponível: ${(readiness.data.reasons || ['Não foi possível verificar o serviço.']).join(' ')}`;
        error.hidden = false;
      }
    } catch {
      startDeploy.disabled = true;
      error.textContent = 'Não foi possível verificar o serviço de deploy. Atualize a página para tentar novamente.';
      error.hidden = false;
    }
    let deployKey = generateIdempotencyKey();
    startDeploy.addEventListener('click', async () => {
      if (!form.reportValidity() || startDeploy.disabled) return;
      startDeploy.disabled = true;
      startDeploy.textContent = 'Solicitando deploy…';
      error.hidden = true;
      try {
        const env = JSON.parse(form.elements.env.value || '{}');
        const mysql = form.elements.useMysql.checked ? {
          database: form.elements.mysqlName.value,
          mapping: JSON.parse(form.elements.mysqlMapping.value || '{}'),
          migrationCommand: JSON.parse(form.elements.mysqlMigration.value || '[]'),
        } : null;
        const saved = await apiRequest(`/api/applications/${encodeURIComponent(id)}/deploy-config`, {
          method: 'PUT', body: JSON.stringify({ branch: form.elements.branch.value.trim(), port: Number(form.elements.port.value) }),
        });
        if (!saved.ok) throw new Error(saved.data.error || 'Configuração inválida.');
        const requested = await apiRequest(`/api/applications/${encodeURIComponent(id)}/deployments`, {
          method: 'POST', headers: { 'Idempotency-Key': deployKey }, body: JSON.stringify({ env, mysql }),
        });
        if (!requested.ok) throw new Error(requested.data.error || 'Não foi possível iniciar deploy.');
        navigate(`historico/${id}`);
      } catch (failure) {
        error.textContent = failure.message;
        error.hidden = false;
        error.scrollIntoView({ block: 'nearest' });
      }
      finally { startDeploy.disabled = false; startDeploy.textContent = 'Iniciar deploy'; }
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (button.disabled) return;
      button.disabled = true;
      button.textContent = 'Salvando…';
      error.hidden = true;
      try {
        const saved = await apiRequest(`/api/applications/${encodeURIComponent(id)}/deploy-config`, {
          method: 'PUT',
          body: JSON.stringify({ branch: form.elements.branch.value.trim(), port: Number(form.elements.port.value) }),
        });
        if (!form.isConnected) return;
        if (!saved.ok) throw new Error(saved.data?.error || Object.values(saved.data?.errors || {}).join(' ') || 'Não foi possível salvar a configuração.');
        notice = 'Configuração de deploy salva com sucesso.';
        navigate('aplicacoes');
      } catch (failure) {
        if (form.isConnected) {
          error.textContent = failure.message || 'Não foi possível conectar ao servidor.';
          error.hidden = false;
        }
      } finally {
        if (form.isConnected) {
          button.disabled = false;
          button.textContent = 'Salvar configuração';
        }
      }
    });
    await renderWebhookSettings(id);
  } catch (failure) {
    if (content.isConnected) content.innerHTML = `<p class="error" role="alert">${escapeHtml(failure.message)}</p><a class="button secondary" href="#aplicacoes">Voltar</a>`;
  }
}

async function renderApplications() {
  shell('aplicacoes', `
    <header class="page-intro list-intro">
      <div><h1>Aplicações</h1><p>Consulte os projetos cadastrados no workspace.</p></div>
      <a class="button primary" href="#nova-aplicacao">${icon('plus', 18)} Nova aplicação</a>
    </header>
    <p class="success" role="status" ${notice ? '' : 'hidden'}>${icon('check', 18)} ${escapeHtml(notice)}</p>
    <p class="error application-error" id="application-error" role="alert" hidden></p>
    <div id="application-list" aria-live="polite"><p class="muted">Carregando aplicações…</p></div>`);
  notice = '';
  const list = document.querySelector('#application-list');

  try {
    const result = await apiRequest('/api/applications', { method: 'GET' });
    if (!list.isConnected) return;
    if (!result.ok) {
      list.innerHTML = `<p class="error" role="alert">${escapeHtml(result.data?.error || 'Não foi possível carregar as aplicações do servidor.')}</p>`;
      return;
    }

    const applications = Array.isArray(result.data) ? result.data : [];
    if (!applications.length) {
      list.innerHTML = `
        <div class="panel empty-state">
          <span class="empty-icon">${icon('box', 27)}</span>
          <h2>Nenhuma aplicação cadastrada</h2>
          <p>Adicione seu primeiro projeto ao workspace.</p>
          <a class="button secondary" href="#nova-aplicacao">${icon('plus', 18)} Cadastrar aplicação</a>
        </div>`;
      return;
    }

    applications.sort((first, second) => new Date(second.createdAt) - new Date(first.createdAt));
    list.innerHTML = `<ul class="application-list">${applications.map((application) => {
      const repository = githubRepository(application.repositoryUrl);
      return `
        <li class="panel application-row">
          <span class="panel-icon">${icon('github', 21)}</span>
          <div class="application-info">
            <h2>${escapeHtml(application.name)}</h2>
            ${application.publicPort ? `<a class="link-button" href="${escapeHtml(publicApplicationUrl(application.publicPort))}" target="_blank" rel="noopener">${escapeHtml(application.name)} :${application.publicPort} ${icon('external', 16)}</a>` : ''}
            ${application.description ? `<p>${escapeHtml(application.description)}</p>` : ''}
            <small>${repository ? escapeHtml(repository.name) : 'Repositório GitHub pendente'}</small>
          </div>
          <div class="application-actions">
          ${repository ? `<a class="button primary" href="#deploy/${encodeURIComponent(application.id)}">Deploy ${icon('right', 17)}</a>` : '<button class="button primary" type="button" disabled title="Vincule um repositório GitHub primeiro">Deploy</button>'}
          <a class="button secondary" href="#historico/${encodeURIComponent(application.id)}">${icon('history', 16)} Histórico</a>
          ${repository
            ? `<a class="button secondary repository-action" href="${escapeHtml(repository.url)}" target="_blank" rel="noopener noreferrer">Ver no GitHub ${icon('external', 17)}</a>`
            : `<a class="button secondary repository-action" href="#repositorio/${encodeURIComponent(application.id)}">Vincular GitHub ${icon('right', 17)}</a>`}
          <a class="button secondary" href="#editar-aplicacao/${encodeURIComponent(application.id)}">Editar</a>
          <button type="button" class="button danger" data-delete-id="${escapeHtml(application.id)}">Apagar</button>
          </div>
        </li>`;
    }).join('')}</ul>`;
    list.querySelectorAll('[data-delete-id]').forEach((button) => {
      button.addEventListener('click', async () => {
        const application = applications.find((item) => String(item.id) === button.dataset.deleteId);
        if (!application || button.disabled) return;
        if (!window.confirm(`Apagar a aplicação "${application.name}"? Esta ação não pode ser desfeita.`)) return;
        const error = document.querySelector('#application-error');
        error.hidden = true;
        button.disabled = true;
        button.textContent = 'Apagando…';
        try {
          const result = await apiRequest(`/api/applications/${encodeURIComponent(application.id)}`, { method: 'DELETE' });
          if (!list.isConnected) return;
          if (!result.ok) throw new Error(result.data?.error || 'Não foi possível apagar a aplicação.');
          notice = 'Aplicação apagada com sucesso.';
          await renderApplications();
        } catch (failure) {
          if (list.isConnected) {
            error.textContent = failure.message || 'Não foi possível conectar ao servidor.';
            error.hidden = false;
          }
        } finally {
          if (button.isConnected) {
            button.disabled = false;
            button.textContent = 'Apagar';
          }
        }
      });
    });
  } catch {
    if (list.isConnected) list.innerHTML = '<p class="error" role="alert">Não foi possível carregar as aplicações do servidor.</p>';
  }
}

async function renderHistory(id) {
  stopPolling();
  document.title = 'Histórico e rollback | InfraCode';
  shell('aplicacoes', '<p class="muted">Carregando histórico de versões…</p>', 'Histórico e rollback');
  const content = document.querySelector('#workspace-content');
  let selectedTarget = null;
  let currentIdempotencyKey = null;
  let historyNotice = '';
  let historyError = '';
  let submittingRollback = false;
  let latestPayload = null;

  async function loadAndRender({ preserveNotice = true } = {}) {
    stopPolling();
    if (!preserveNotice) {
      historyNotice = '';
      historyError = '';
    }
    try {
      const result = await apiRequest(`/api/applications/${encodeURIComponent(id)}/deployments`, { method: 'GET' });
      if (!content.isConnected) return;
      if (!result.ok) {
        content.innerHTML = `<p class="error" role="alert">${escapeHtml(result.data?.error || 'Não foi possível carregar o histórico de versões.')}</p><a class="button secondary" href="#aplicacoes">Voltar</a>`;
        return;
      }

      latestPayload = result.data;
      paintHistory();

      if (latestPayload?.application?.hasActiveOperation && content.isConnected) {
        activePollTimer = setTimeout(() => {
          if (content.isConnected && !selectedTarget) {
            loadAndRender({ preserveNotice: true });
          }
        }, 2500);
      }
    } catch {
      if (content.isConnected) {
        content.innerHTML = '<p class="error" role="alert">Não foi possível conectar ao servidor para consultar o histórico.</p><a class="button secondary" href="#aplicacoes">Voltar</a>';
      }
    }
  }

  function renderConfirmationModal() {
    if (!selectedTarget) return '';
    const incompatible = Boolean(selectedTarget.schemaIncompatible);
    const reasons = Array.isArray(selectedTarget.schemaIncompatibilityReasons)
      ? selectedTarget.schemaIncompatibilityReasons
      : [];
    return `
      <div class="modal-backdrop" id="rollback-modal" role="dialog" aria-modal="true" aria-labelledby="rollback-modal-title">
        <div class="panel modal-card">
          <header class="panel-header">
            <div class="panel-icon">${icon('history', 21)}</div>
            <div>
              <h2 id="rollback-modal-title">Confirmar rollback</h2>
              <p>A versão selecionada será iniciada a partir da imagem Docker existente, sem reconstruir o código.</p>
            </div>
          </header>
          <div class="modal-body">
            <dl class="meta-grid">
              <div><dt>Versão de destino</dt><dd><code>${escapeHtml(selectedTarget.id)}</code></dd></div>
              <div><dt>Branch / Commit</dt><dd><code>${escapeHtml(selectedTarget.branch)}</code> · <code>${escapeHtml(selectedTarget.shortCommitSha)}</code></dd></div>
              <div><dt>Imagem</dt><dd><code>${escapeHtml(selectedTarget.imageTag)}</code></dd></div>
              <div><dt>Referência exata</dt><dd><code>${escapeHtml(selectedTarget.imageRef)}</code></dd></div>
            </dl>
            <div class="callout warning-callout" role="note">
              ${icon('alert', 18)}
              <div>
                <strong>Atenção sobre banco de dados</strong>
                <p>${escapeHtml(latestPayload.databaseWarning || 'O rollback restaura apenas a imagem e o container da aplicação. Migrações e dados do banco não são revertidos automaticamente.')}</p>
              </div>
            </div>
            ${incompatible ? `
              <div class="callout danger-callout" role="alert">
                ${icon('alert', 18)}
                <div>
                  <strong>Incompatibilidade de schema detectada</strong>
                  <ul>${reasons.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>
                  <p>Para prosseguir, descreva o procedimento manual de recuperação/compatibilidade do banco e confirme abaixo.</p>
                </div>
              </div>
            ` : ''}
            <form id="rollback-confirm-form">
              <label class="auth-checkbox">
                <input id="ack-db-warning" name="ackDbWarning" type="checkbox" required>
                <span>Entendo que migrações e dados do banco de dados não serão revertidos pelo rollback.</span>
              </label>
              ${incompatible ? `
                <div class="recovery-field">
                  <label for="recovery-procedure">Procedimento explícito de recuperação do banco <span class="required" aria-hidden="true">*</span></label>
                  <textarea id="recovery-procedure" name="recoveryProcedure" required minlength="10" maxlength="500" rows="3" placeholder="Descreva o backup, restauração manual ou compatibilidade validada antes de confirmar"></textarea>
                </div>
                <label class="auth-checkbox">
                  <input id="ack-schema-recovery" name="ackSchemaRecovery" type="checkbox" required>
                  <span>Confirmo que o procedimento de recuperação do schema foi planejado e assumo o rollback desta versão.</span>
                </label>
              ` : ''}
              <p class="error" id="rollback-modal-error" role="alert" hidden></p>
              <footer class="form-actions modal-actions">
                <button type="button" class="button secondary" id="cancel-rollback">Cancelar</button>
                <button type="submit" class="button primary" id="confirm-rollback">${submittingRollback ? 'Enfileirando…' : 'Confirmar rollback'}</button>
              </footer>
            </form>
          </div>
        </div>
      </div>`;
  }

  function paintHistory() {
    if (!content.isConnected || !latestPayload) return;
    const { application, activeDeployment, activeOperation, deployments = [] } = latestPayload;
    const repository = githubRepository(application.repositoryUrl);

    content.innerHTML = `
      <header class="page-intro list-intro">
        <div>
          <a class="back-link" href="#aplicacoes">${icon('left', 16)} Voltar para aplicações</a>
          <h1>Histórico e rollback</h1>
          <p>${escapeHtml(application.name)}${repository ? ` · ${escapeHtml(repository.name)}` : ''}</p>
        </div>
        <div class="action-buttons">
          <button type="button" class="button secondary" id="refresh-history">Atualizar</button>
          ${repository ? `<a class="button secondary" href="#deploy/${encodeURIComponent(application.id)}">Configurar deploy</a>` : ''}
        </div>
      </header>
      <p class="success" role="status" ${historyNotice ? '' : 'hidden'}>${icon('check', 18)} ${escapeHtml(historyNotice)}</p>
      <p class="error application-error" role="alert" ${historyError ? '' : 'hidden'}>${escapeHtml(historyError)}</p>
      <div class="callout warning-callout history-warning" role="note">
        ${icon('alert', 18)}
        <div>
          <strong>Limitação importante:</strong> ${escapeHtml(latestPayload.databaseWarning || 'Rollback de container não reverte migrações ou dados do banco.')}
        </div>
      </div>
      ${activeOperation ? `
        <section class="panel operation-banner" aria-live="polite">
          <div class="operation-banner-head">
            <span class="badge badge-pending"><span class="indicator"></span> ${escapeHtml(statusMeta(activeOperation.status).label)}</span>
            <strong>${activeOperation.operationType === 'rollback' ? 'Rollback em andamento' : 'Deploy em andamento'}</strong>
            <small>Commit <code>${escapeHtml(activeOperation.shortCommitSha)}</code> · Branch <code>${escapeHtml(activeOperation.branch)}</code></small>
          </div>
          <p class="muted">A operação está sendo processada pelo worker dedicado. O status só será marcado como concluído após healthcheck e troca de tráfego bem-sucedidos.</p>
          ${activeOperation.logs ? `<pre class="log-box">${escapeHtml(activeOperation.logs)}</pre>` : ''}
        </section>
      ` : ''}
      <section class="panel details-panel active-version-panel">
        <header class="panel-header">
          <div class="panel-icon">${icon('box', 21)}</div>
          <div>
            <h2>Versão atualmente ativa</h2>
            <p>${activeDeployment ? 'Versão confirmada em atendimento no proxy.' : 'Nenhuma versão ativa registrada para esta aplicação.'}</p>
          </div>
        </header>
        ${activeDeployment ? `
          ${application.publicPort ? `<a class="button secondary" href="${escapeHtml(publicApplicationUrl(application.publicPort))}" target="_blank" rel="noopener">${escapeHtml(application.name)} :${application.publicPort} ${icon('external', 16)}</a>` : ''}
          <dl class="meta-grid active-meta">
            <div><dt>Operação</dt><dd>${activeDeployment.operationType === 'rollback' ? 'Rollback' : 'Deploy'} · <code>${escapeHtml(activeDeployment.id.slice(0, 8))}</code></dd></div>
            <div><dt>Branch / Commit</dt><dd><code>${escapeHtml(activeDeployment.branch)}</code> · <code title="${escapeHtml(activeDeployment.commitSha)}">${escapeHtml(activeDeployment.shortCommitSha)}</code></dd></div>
            <div><dt>Imagem</dt><dd><code>${escapeHtml(activeDeployment.imageTag)}</code></dd></div>
            <div><dt>Container</dt><dd><code>${escapeHtml(activeDeployment.containerName || '—')}</code></dd></div>
            <div><dt>Concluído em</dt><dd>${escapeHtml(formatDateTime(activeDeployment.finishedAt || activeDeployment.createdAt))}</dd></div>
          </dl>
        ` : `
          <p class="muted active-empty">Assim que deploys bem-sucedidos com imagem Docker forem registrados pelo fluxo de deploy, a versão ativa e o histórico elegível para rollback aparecerão aqui.</p>
        `}
      </section>
      <section class="history-section">
        <h2 class="section-title">Histórico de versões (${deployments.length})</h2>
        ${deployments.length === 0 ? `
          <div class="panel empty-state">
            <span class="empty-icon">${icon('history', 27)}</span>
            <h2>Nenhuma versão registrada</h2>
            <p>O histórico de deploys desta aplicação ainda está vazio. Nenhuma operação de rollback pode ser iniciada até existir ao menos uma versão anterior concluída com sucesso.</p>
          </div>
        ` : `
          <ul class="deployment-list">
            ${deployments.map((item) => {
              const meta = statusMeta(item.status);
              return `
                <li class="panel deployment-row">
                  <div class="deployment-main">
                    <div class="deployment-badges">
                      ${item.isActive ? '<span class="badge badge-active">Ativa</span>' : ''}
                      <span class="badge badge-${meta.tone}">${escapeHtml(meta.label)}</span>
                      <span class="badge badge-muted">${item.operationType === 'rollback' ? 'Rollback' : 'Deploy'}</span>
                      ${item.schemaIncompatible ? '<span class="badge badge-danger">Schema incompatível</span>' : ''}
                    </div>
                    <div class="deployment-meta">
                      <strong><code>${escapeHtml(item.branch)}</code> · <code title="${escapeHtml(item.commitSha)}">${escapeHtml(item.shortCommitSha)}</code></strong>
                      <small>Imagem: <code>${escapeHtml(item.imageTag)}</code></small>
                      <small>Registrado em ${escapeHtml(formatDateTime(item.createdAt))}${item.sourceDeploymentId ? ` · Origem: <code>${escapeHtml(item.sourceDeploymentId.slice(0, 8))}</code>` : ''}</small>
                      ${item.errorMessage ? `<p class="error deployment-error">${escapeHtml(item.errorCode ? `[${item.errorCode}] ` : '')}${escapeHtml(item.errorMessage)}</p>` : ''}
                    </div>
                    ${item.logs ? `
                      <details class="log-details">
                        <summary>Ver logs sanitizados</summary>
                        <pre class="log-box">${escapeHtml(item.logs)}</pre>
                      </details>
                    ` : ''}
                  </div>
                  <div class="deployment-actions">
                    ${item.rollbackEligible
                      ? `<button type="button" class="button primary" data-rollback-id="${escapeHtml(item.id)}">${icon('history', 16)} Fazer rollback</button>`
                      : `<button type="button" class="button secondary" disabled title="${escapeHtml(item.rollbackBlockedReason || 'Indisponível para rollback')}">${item.isActive ? 'Versão ativa' : 'Indisponível'}</button>`}
                  </div>
                </li>`;
            }).join('')}
          </ul>
        `}
      </section>
      ${renderConfirmationModal()}`;

    document.querySelector('#refresh-history')?.addEventListener('click', () => {
      loadAndRender({ preserveNotice: false });
    });

    content.querySelectorAll('[data-rollback-id]').forEach((button) => {
      button.addEventListener('click', () => {
        const found = deployments.find((item) => item.id === button.dataset.rollbackId);
        if (!found) return;
        selectedTarget = found;
        currentIdempotencyKey = generateIdempotencyKey();
        paintHistory();
      });
    });

    document.querySelector('#cancel-rollback')?.addEventListener('click', () => {
      if (submittingRollback) return;
      selectedTarget = null;
      currentIdempotencyKey = null;
      paintHistory();
      if (latestPayload?.application?.hasActiveOperation) {
        loadAndRender({ preserveNotice: true });
      }
    });

    const confirmForm = document.querySelector('#rollback-confirm-form');
    if (confirmForm && selectedTarget) {
      confirmForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (submittingRollback) return;
        const modalError = document.querySelector('#rollback-modal-error');
        const submitBtn = document.querySelector('#confirm-rollback');
        const ackDb = confirmForm.elements.ackDbWarning?.checked === true;
        const ackSchema = confirmForm.elements.ackSchemaRecovery?.checked === true;
        const recoveryProcedure = confirmForm.elements.recoveryProcedure?.value?.trim() || '';

        modalError.hidden = true;
        if (!ackDb) {
          modalError.textContent = 'Confirme ciência sobre a limitação de banco de dados antes de continuar.';
          modalError.hidden = false;
          return;
        }
        if (selectedTarget.schemaIncompatible && (!ackSchema || recoveryProcedure.length < 10)) {
          modalError.textContent = 'Informe o procedimento de recuperação (mínimo 10 caracteres) e marque a confirmação.';
          modalError.hidden = false;
          return;
        }

        submittingRollback = true;
        submitBtn.disabled = true;
        submitBtn.textContent = 'Enfileirando…';

        try {
          const response = await apiRequest(`/api/applications/${encodeURIComponent(application.id)}/rollbacks`, {
            method: 'POST',
            headers: {
              'Idempotency-Key': currentIdempotencyKey,
            },
            body: JSON.stringify({
              targetDeploymentId: selectedTarget.id,
              confirmed: true,
              databaseWarningAcknowledged: true,
              ...(selectedTarget.schemaIncompatible
                ? {
                    databaseRecoveryAcknowledged: true,
                    recoveryProcedure,
                  }
                : {}),
            }),
          });

          if (!content.isConnected) return;
          if (!response.ok) {
            modalError.textContent = response.data?.error || 'Não foi possível solicitar o rollback.';
            modalError.hidden = false;
            return;
          }

          selectedTarget = null;
          currentIdempotencyKey = null;
          historyError = '';
          historyNotice = response.data?.message || 'Rollback enfileirado. Aguardando validação e troca pelo worker.';
          await loadAndRender({ preserveNotice: true });
        } catch {
          if (content.isConnected) {
            modalError.textContent = 'Não foi possível conectar ao servidor para registrar o rollback.';
            modalError.hidden = false;
          }
        } finally {
          submittingRollback = false;
          if (submitBtn?.isConnected) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Confirmar rollback';
          }
        }
      });
    }
  }

  await loadAndRender({ preserveNotice: false });
}

function render() {
  stopPolling();
  if (!authChecked) {
    app.innerHTML = '<main class="auth-loading"><p class="muted">Verificando sessão…</p></main>';
    return;
  }

  const view = location.hash.slice(1);
  if (!currentUser) {
    if (view === 'cadastro') {
      document.title = 'Criar conta | InfraCode';
      renderAuth('register');
    } else {
      document.title = 'Entrar | InfraCode';
      renderAuth('login');
    }
    return;
  }

  if (view === 'login' || view === 'cadastro') {
    navigate('aplicacoes');
    return;
  }

  if (view === 'nova-aplicacao') {
    renderRegistration();
  } else if (view.startsWith('deploy/')) {
    renderDeploy(view.slice('deploy/'.length));
  } else if (view.startsWith('historico/')) {
    renderHistory(view.slice('historico/'.length));
  } else if (view.startsWith('repositorio/')) {
    renderRepositoryLink(view.slice('repositorio/'.length));
  } else if (view.startsWith('editar-aplicacao/')) {
    renderRepositoryLink(view.slice('editar-aplicacao/'.length));
  } else {
    document.title = 'Aplicações | InfraCode';
    renderApplications();
  }
}

window.addEventListener('hashchange', () => {
  render();
  window.scrollTo(0, 0);
});

render();
restoreSession().then(() => render());
