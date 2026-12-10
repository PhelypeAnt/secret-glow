# Configurar o painel de estoque da Secret Glow

O catálogo público fica hospedado no GitHub Pages. Para sincronizar preços e estoque entre o painel e todas as clientes, o site usa uma base Supabase gratuita.

1. Crie um projeto em [supabase.com/dashboard](https://supabase.com/dashboard).
2. Abra **SQL Editor**, crie uma consulta, cole `schema.sql` deste diretório e execute.
3. Em **Project Settings → API**, copie o **Project URL** e a chave pública **Publishable** (ou `anon` legada).
4. Em **Authentication → Users**, crie a conta da responsável. Mantenha os cadastros públicos desativados.
5. No **SQL Editor**, associe o e-mail autorizado à tabela de gerentes, substituindo o endereço no comando abaixo:

   ```sql
   insert into public.store_managers (user_id)
   select id from auth.users where email = 'responsavel@exemplo.com'
   on conflict (user_id) do nothing;
   ```

6. Envie para o Codex o Project URL e a chave pública Publishable/anon. Nunca compartilhe `service_role`, `secret key` ou a senha do banco.

Depois que o site receber esses dois valores, abra `admin.html`, entre com a conta criada e altere preços e quantidade de cada tamanho. O catálogo público reflete alterações em tempo real e também atualiza como reserva a cada minuto.

**Registro de venda:** o pedido do WhatsApp não confirma pagamento nem venda ao site. Depois de confirmar uma venda, a responsável deve clicar em **Vendeu 1** no tamanho correspondente ou editar o estoque. O site não reduz o estoque sozinho ao abrir o WhatsApp.

Os seis itens inseridos pelo SQL têm preços e quantidades demonstrativos. Atualize-os no painel antes de tratar o catálogo como estoque real. Só as contas adicionadas em `store_managers` podem alterar preços, estoque e fotos.

