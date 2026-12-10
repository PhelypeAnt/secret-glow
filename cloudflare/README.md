# Secret Glow na Cloudflare

- Vitrine: <https://secret-glow.secret-glow-phelype.workers.dev/>
- Painel: <https://secret-glow.secret-glow-phelype.workers.dev/painel>
- Worker: `secret-glow`. Banco D1: `secret-glow-catalog`. Use `node --test cloudflare/worker.test.mjs` com Node 22.13 ou mais novo para validar usando um banco de teste em memória.

## Banco e operação

Aplique as migrações SQL em ordem: `0001_catalog.sql` (catálogo e fotos), `0002_orders.sql` (pedidos, concorrência e validação) e `0003_managers.sql` (lista de gerentes). No D1 existente, não reaplique as primeiras migrações nem copie dados demonstrativos por cima do estoque vigente. A cópia inicial trouxe os seis produtos visíveis no catálogo anterior; registros privados, se existirem, exigem exportação separada autorizada. Não houve migração de senhas, contas ou segredos.

O checkout registra um pedido pendente no D1 e inclui o código, valores e links das fotos na mensagem do WhatsApp. Abrir o WhatsApp não significa venda, não dispara uma mensagem por conta própria e não reserva estoque. Pendentes expiram após 24 horas. Ao confirmar a venda no painel, o D1 confere e baixa todos os itens de forma atômica. Se faltar uma peça, nada é baixado. Para vendas fora do site, use **Vendeu 1**.

Fotos novas são restritas a JPG/PNG/WebP de até 1 MB e só ficam públicas enquanto ligadas a um produto ativo. Fotos originais são arquivos estáticos públicos. A API do painel não tem rota de exclusão.

## Acesso e implantação

O Cloudflare Access protege o caminho `/painel` e suas subrotas. O Worker valida a assinatura, emissor, audiência e validade do token do Access e confere a lista `managers` do D1. Para permitir um gerente, autorize apenas o e-mail confirmado na política de Access e no D1; para revogar, desabilite primeiro no D1 e retire da política. Nunca publique e-mails de gerentes ou tokens no GitHub. O login é pelo código do Cloudflare Access, sem SMTP próprio ou armazenamento de senha. O endereço antigo `/admin` redireciona para o painel novo na versão migrada.

Para publicar via [Workers API](https://developers.cloudflare.com/workers/static-assets/direct-upload/), vincule `DB` ao D1 existente, `ASSETS` aos arquivos estáticos e `ORDER_RATE` à política de limite de pedidos já configurada. Configure `ACCESS_ISSUER` (URL HTTPS do time `cloudflareaccess.com`, sem barra final) e `ACCESS_AUD` (a audiência do aplicativo de Access). Publique apenas `index.html`, `admin.html` com caminho público `/painel.html`, `robots.txt` e `images/`. Aplique a migração de permissões e valide o Access antes de promover a versão do Worker. Mantenha a vitrine pública; não aplique Access ao domínio inteiro.
