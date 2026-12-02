# Localizador de Acrônimos com MariaDB

O Node.js serve a interface e a API no mesmo endereço. O MariaDB fica no computador que executa a aplicação. O repositório contém o código e a estrutura do banco.

## Executar no computador com o banco

1. Instale Node.js e execute `npm ci`.
2. Crie um arquivo `.env` a partir do `.env.example`. Ajuste `MARIADB_PORT` à porta instalada, preencha as credenciais locais e use um segredo aleatório para `APP_JWT_SECRET`.
3. Para um banco novo, rode `npm run db:init` para criar a estrutura, `npm run db:app-user` para configurar a conta da aplicação e `npm run create:admin` para cadastrar o administrador. Se você já tem a base funcionando, reutilize sua configuração. Os dados do catálogo permanecem na instância MariaDB existente.
4. Execute `npm run start:server` e abra [o Localizador neste computador](http://localhost:3000/).

`npm test` roda os testes do código publicado. Os três testes de bases específicas foram excluídos da configuração deste repositório porque dependem de arquivos locais de dados.

## Acesso de outro computador

Use um túnel HTTPS com autenticação, direcionado ao serviço Node em `http://127.0.0.1:3000`. A consulta do catálogo pode responder sem login da aplicação, então controle o acesso também na entrada do túnel. Mantenha a porta do MariaDB restrita à máquina.

Ao usar um proxy HTTPS local, configure `COOKIE_SECURE=true` e `TRUST_LOOPBACK_PROXY=true`. O endereço remoto funciona enquanto o PC, o MariaDB, o Node e o túnel estiverem ativos. O link HTTPS pode ser adicionado a este README depois da configuração. GitHub Pages pode hospedar uma página de entrada estática.
