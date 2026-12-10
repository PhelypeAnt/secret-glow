# Secret Glow na Cloudflare

- Vitrine: https://secret-glow.secret-glow-phelype.workers.dev/
- Painel: https://secret-glow.secret-glow-phelype.workers.dev/admin.html
- Worker: `secret-glow`. Banco: `secret-glow-catalog`, vinculado como `DB`.
- A migração SQL está em `migrations/0001_catalog.sql`. O catálogo copiado é o conjunto visível que a API pública do Supabase fornecia. Produtos ocultos, se existirem, precisam de uma exportação autenticada e migração separada; não rode uma nova cópia por cima de preços ou estoques já alterados no D1.
- O checkout consulta o estoque atual e abre uma mensagem no WhatsApp com os itens e as URLs das fotos. Ele não registra pagamento nem dá baixa automática.
- O Supabase Auth e a lista de gerentes continuam autorizando o painel. O catálogo, preços, tamanhos, estoque e novas fotos ficam no D1. O painel antigo no GitHub Pages continua usando o banco antigo; altere o catálogo pelo painel da Cloudflare para refletir as mudanças no novo site.
- No Supabase, verifique se o URL do painel da Cloudflare está na lista de URLs de redirecionamento antes de usar recuperação de senha ou convites na nova origem. Não retire a URL anterior enquanto houver usuários nela. A versão de teste pede aos buscadores para não indexar.
- A vitrine consulta o D1 ao carregar, a cada minuto e antes de abrir o pedido; não usa mais a conexão Realtime do Supabase. Fotos novas aceitam JPG, PNG e WebP de até 1 MB; para catálogos maiores, considere Cloudflare R2.
- Rode `node --test cloudflare/worker.test.mjs` com Node compatível com `node:sqlite` (Node 22.13+). O teste usa SQLite em memória e simula o serviço de autenticação, sem mexer no estoque publicado.
- Para publicar uma atualização, use os [uploads diretos de arquivos estáticos do Cloudflare Workers](https://developers.cloudflare.com/workers/static-assets/direct-upload/) e a [API de upload do Worker](https://developers.cloudflare.com/workers/configuration/multipart-upload-metadata/). Inclua apenas `index.html`, `admin.html`, `supabase-config.js`, `robots.txt` e `images/` nos arquivos públicos. Carregue `cloudflare/worker.mjs` como módulo, vincule `DB` ao banco existente, `ASSETS` aos arquivos estáticos e preserve os bindings `AUTH_URL` e `AUTH_PUBLISHABLE_KEY`. Não use chave privada do Supabase nem token da Cloudflare no repositório.
