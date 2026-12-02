# Localizador de Acrônimos com MariaDB

O Node.js serve a interface e a API no mesmo endereço. O MariaDB fica no computador que executa a aplicação. O repositório contém o código e a estrutura do banco.

[Abrir a página do Localizador](https://gbsz-grpc.github.io/base-de-acr-nimos/) · [Abrir a consulta pública pelo túnel atual](https://bc9b707a730e59.app.lhr.life/)

## Executar no computador com o banco

1. Instale Node.js e execute `npm ci`.
2. Crie um arquivo `.env` a partir do `.env.example`. Ajuste `MARIADB_PORT` à porta instalada, preencha as credenciais locais e use um segredo aleatório para `APP_JWT_SECRET`.
3. Para um banco novo, rode `npm run db:init` para criar a estrutura, `npm run db:app-user` para configurar a conta da aplicação e `npm run create:admin` para cadastrar o administrador. Se você já tem a base funcionando, reutilize sua configuração. Os dados do catálogo permanecem na instância MariaDB existente.
4. Execute `npm run start:server` e abra [o Localizador neste computador](http://localhost:3000/).

`npm test` roda os testes do código publicado. Os três testes de bases específicas foram excluídos da configuração deste repositório porque dependem de arquivos locais de dados.

## Acesso de outro computador

Para oferecer consulta pública, execute uma instância separada com `PUBLIC_CONSULTATION=true`, `BIND_HOST=127.0.0.1` e uma porta própria, como `3011`. Essa instância expõe apenas a consulta e os campos públicos do catálogo. Direcione o túnel HTTPS à porta dessa instância. A manutenção e o editor de cadernos continuam na instância local.

Ao usar um proxy HTTPS local, configure `COOKIE_SECURE=true` e `TRUST_LOOPBACK_PROXY=true`. O endereço remoto funciona enquanto o PC, o MariaDB, o Node e o túnel estiverem ativos. Quando o endereço temporário mudar, atualize o botão em `docs/index.html` e o link neste README.
