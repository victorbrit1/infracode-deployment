// Mesma regra do front (githubRepository em app.js): só aceita
// https://github.com/<dono>/<repo> e normaliza a URL.
function parseGithubRepository(value) {
    if (typeof value !== 'string' || !value.trim()) return null;

    let url;
    try {
        url = new URL(value.trim());
    } catch {
        return null;
    }

    if (
        url.protocol !== 'https:' ||
        !['github.com', 'www.github.com'].includes(url.host) ||
        url.username ||
        url.password
    ) return null;

    const match = url.pathname.match(/^\/([a-z0-9][a-z0-9_-]*)\/([a-z0-9._-]+)\/?$/i);
    if (!match) return null;

    const [, owner, path] = match;
    const repository = path.replace(/(?:\.git)+$/i, '');
    if (!repository || repository === '.' || repository === '..') return null;

    return { url: `https://github.com/${owner}/${repository}`, name: `${owner}/${repository}` };
}

// Valida o corpo de POST/PUT. Retorna { errors, data }.
function validateApplication(body) {
    const errors = {};
    const input = body && typeof body === 'object' ? body : {};

    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name) errors.name = 'Informe o nome da aplicação.';
    else if (name.length > 80) errors.name = 'O nome deve ter no máximo 80 caracteres.';

    const description = typeof input.description === 'string' ? input.description.trim() : '';
    if (description.length > 300) errors.description = 'A descrição deve ter no máximo 300 caracteres.';

    const repository = parseGithubRepository(input.repositoryUrl);
    if (!repository) {
        errors.repositoryUrl = 'Informe uma URL no formato https://github.com/organizacao/repositorio.';
    }

    return {
        errors,
        data: { name, description, repositoryUrl: repository ? repository.url : undefined }
    };
}

module.exports = { parseGithubRepository, validateApplication };
