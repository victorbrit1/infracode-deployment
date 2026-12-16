require('dotenv').config();

const express = require('express');
const cors = require('cors');
const { sequelize } = require('./models');
const applicationRoutes = require('./routes/applicationRoutes');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors({ origin: process.env.FRONTEND_ORIGIN || 'http://127.0.0.1:5173' }));
app.use(express.json({ limit: '10kb' }));

app.get('/health', (req, res) => res.json({ status: 'ok' }));
app.use('/api/applications', applicationRoutes);

app.use((req, res) => res.status(404).json({ error: 'Rota não encontrada.' }));

app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') {
        return res.status(400).json({ error: 'JSON inválido.' });
    }
    console.error(err);
    return res.status(500).json({ error: 'Erro interno ao processar a requisição.' });
});

sequelize.authenticate()
    .then(() => {
        app.listen(PORT, () => {
            console.log(`InfraCode API disponível em http://127.0.0.1:${PORT}`);
        });
    })
    .catch((error) => {
        console.error('Não foi possível conectar ao MySQL. Confira o .env e se o MySQL está rodando.');
        console.error(error.message);
        process.exit(1);
    });
