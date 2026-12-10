create table if not exists public.products (
  id text primary key,
  category text not null check (category in ('conjuntos','soutias','calcinhas','pijamas','cama','camisas','cuecas','meias')),
  name text not null,
  description text not null default '',
  image_url text not null default '',
  price numeric(10,2) not null check (price >= 0),
  size_stock jsonb not null default '{}'::jsonb,
  active boolean not null default true,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.products enable row level security;
create table if not exists public.store_managers (user_id uuid primary key references auth.users(id) on delete cascade);
alter table public.store_managers enable row level security;
grant select on public.products to anon, authenticated;
grant insert, update, delete on public.products to authenticated;
grant select on public.store_managers to authenticated;
drop policy if exists "Managers read own access" on public.store_managers;
create policy "Managers read own access" on public.store_managers for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "Public reads active products" on public.products;
create policy "Public reads active products" on public.products for select to anon using (active = true);
drop policy if exists "Signed in manager reads products" on public.products;
create policy "Signed in manager reads products" on public.products for select to authenticated using (exists (select 1 from public.store_managers where user_id = (select auth.uid())));
drop policy if exists "Signed in manager adds products" on public.products;
create policy "Signed in manager adds products" on public.products for insert to authenticated with check (exists (select 1 from public.store_managers where user_id = (select auth.uid())));
drop policy if exists "Signed in manager updates products" on public.products;
create policy "Signed in manager updates products" on public.products for update to authenticated using (exists (select 1 from public.store_managers where user_id = (select auth.uid()))) with check (exists (select 1 from public.store_managers where user_id = (select auth.uid())));
drop policy if exists "Signed in manager hides products" on public.products;
create policy "Signed in manager hides products" on public.products for delete to authenticated using (exists (select 1 from public.store_managers where user_id = (select auth.uid())));

create or replace function public.set_products_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end;
$$;
drop trigger if exists products_updated_at on public.products;
create trigger products_updated_at before update on public.products
for each row execute function public.set_products_updated_at();
insert into public.products (id,category,name,description,image_url,price,size_stock,is_demo) values
('paixao-vermelho','conjuntos','Paixão em vermelho','Renda delicada em um vermelho marcante.','images/Gemini_Generated_Image_w28tonw28tonw28t.jpg',79.90,'{"P":2,"M":3,"G":2,"GG":1}',true),
('segredo-preto','conjuntos','Segredo em preto','Renda e tiras para um visual poderoso.','images/Gemini_Generated_Image_yf3xwayf3xwayf3x.jpg',99.90,'{"P":1,"M":2,"G":2,"GG":1}',true),
('encanto-azul','conjuntos','Encanto azul','Um tom elegante com detalhes delicados.','images/Gemini_Generated_Image_5uotiu5uotiu5uot.jpg',89.90,'{"P":2,"M":2,"G":1,"GG":1}',true),
('toque-cor','calcinhas','Toque de cor','Renda e cores para escolher a sua favorita.','images/Gemini_Generated_Image_21ux1i21ux1i21ux.jpg',39.90,'{"P":3,"M":3,"G":2,"GG":1}',true),
('pink-desejo','conjuntos','Pink desejo','Renda pink para trazer cor ao seu momento.','images/Gemini_Generated_Image_1uncn91uncn91unc.jpg',69.90,'{"P":2,"M":3,"G":2,"GG":1}',true),
('doce-momento','soutias','Doce momento','Rosa suave com acabamento delicado.','images/Gemini_Generated_Image_42g59m42g59m42g5.jpg',59.90,'{"40":1,"42":2,"44":2,"46":1}',true)
on conflict (id) do nothing;

insert into storage.buckets (id,name,public) values ('product-photos','product-photos',true)
on conflict (id) do nothing;
drop policy if exists "Public views product photos" on storage.objects;
create policy "Public views product photos" on storage.objects for select to anon, authenticated using (bucket_id = 'product-photos');
drop policy if exists "Manager uploads product photos" on storage.objects;
create policy "Manager uploads product photos" on storage.objects for insert to authenticated with check (bucket_id = 'product-photos' and exists (select 1 from public.store_managers where user_id = (select auth.uid())));
drop policy if exists "Manager updates product photos" on storage.objects;
create policy "Manager updates product photos" on storage.objects for update to authenticated using (bucket_id = 'product-photos' and exists (select 1 from public.store_managers where user_id = (select auth.uid()))) with check (bucket_id = 'product-photos' and exists (select 1 from public.store_managers where user_id = (select auth.uid())));
drop policy if exists "Manager deletes product photos" on storage.objects;
create policy "Manager deletes product photos" on storage.objects for delete to authenticated using (bucket_id = 'product-photos' and exists (select 1 from public.store_managers where user_id = (select auth.uid())));

do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'products') then
    alter publication supabase_realtime add table public.products;
  end if;
end $$;

