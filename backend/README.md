# InfraCode API: cadastro de aplicações

Back-end do formulário "Nova aplicação" (Express 5 + Sequelize + MySQL).

## Como rodar

1. Deixe o MySQL rodando (XAMPP, MySQL Workbench, serviço do Windows...).
2. Copie `.env.example` para `.env` e ajuste usuário/senha do seu MySQL.
3. No terminal, dentro desta pasta:

```powershell
npm.cmd install
npx.cmd sequelize-cli db:create     # cria o banco definido em DB_NAME
npx.cmd sequelize-cli db:migrate    # cria a tabela applications
npm.cmd start                       # http://127.0.0.1:3000
```

## Endpoints

| Método | Rota                  | O que faz                      |
|--------|-----------------------|--------------------------------|
| POST   | /api/applications     | **Cadastra** uma aplicação     |
| GET    | /api/applications     | Lista (mais recentes primeiro) |
| GET    | /api/applications/:id | Busca uma                      |
| PUT    | /api/applications/:id | Atualiza / vincula repositório |
| GET    | /health               | Healthcheck                    |

### POST /api/applications

```json
{
  "name": "API de pagamentos",
  "description": "Opcional, até 300 caracteres",
  "repositoryUrl": "https://github.com/organizacao/repositorio"
}
```

- **201**: `{ id, name, description, repositoryUrl, createdAt }` (a URL volta normalizada, sem `.git`).
- **400**: `{ "errors": { "name": "...", "repositoryUrl": "..." } }`.

## Testar

```powershell
Invoke-RestMethod http://127.0.0.1:3000/health

Invoke-RestMethod -Method Post http://127.0.0.1:3000/api/applications `
  -ContentType 'application/json' `
  -Body '{"name":"Minha app","description":"teste","repositoryUrl":"https://github.com/org/repo.git"}'

Invoke-RestMethod http://127.0.0.1:3000/api/applications
```

## Ligando o front

No `submit` do formulário (`wireRegistration`, em `app.js`), troque o bloco que monta `record` e chama
`accessApplications(...)` por:

```js
const API = 'http://127.0.0.1:3000/api/applications';
const response = await fetch(application ? `${API}/${application.id}` : API, {
  method: application ? 'PUT' : 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    name: applicationName,
    description: description.value.trim(),
    repositoryUrl: repository.url,
  }),
});
if (!response.ok) throw new Error('Falha ao salvar');
```
