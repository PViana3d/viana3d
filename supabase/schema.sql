-- Gestão Impressão 3D — base de dados Supabase
-- Cada empresa é um "workspace"; os membros da equipa partilham os mesmos dados.
-- Os registos da aplicação (orçamentos, peças, clientes, bobines, …) ficam na tabela docs como JSON.
-- Pode correr este ficheiro mais do que uma vez sem estragar nada.

create extension if not exists pgcrypto;

-- ---------- tabelas ----------
create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null default 'Oficina 3D',
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.workspace_members (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'membro' check (role in ('dono', 'membro')),
  email text,
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);
create index if not exists workspace_members_user_idx on public.workspace_members(user_id);

create table if not exists public.workspace_invites (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  email text not null,
  role text not null default 'membro' check (role in ('dono', 'membro')),
  invited_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, email)
);

create table if not exists public.docs (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  collection text not null,
  id text not null,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid(),
  primary key (workspace_id, collection, id)
);

create or replace function public.touch_docs() returns trigger language plpgsql set search_path = public as $$
begin new.updated_at := now(); new.updated_by := auth.uid(); return new; end $$;
drop trigger if exists docs_touch on public.docs;
create trigger docs_touch before insert or update on public.docs for each row execute function public.touch_docs();

-- ---------- funções de acesso (fora da API pública) ----------
create schema if not exists private;
grant usage on schema private to authenticated;

create or replace function private.is_member(ws uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.workspace_members where workspace_id = ws and user_id = auth.uid());
$$;

create or replace function private.is_owner(ws uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.workspace_members where workspace_id = ws and user_id = auth.uid() and role = 'dono');
$$;
revoke all on function private.is_member(uuid) from public, anon;
revoke all on function private.is_owner(uuid) from public, anon;
grant execute on function private.is_member(uuid) to authenticated;
grant execute on function private.is_owner(uuid) to authenticated;

-- Chamada pela aplicação depois do login: aceita convites pendentes e, se for a primeira vez, cria a empresa.
create or replace function public.bootstrap() returns json
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  mail text := lower(coalesce(auth.jwt() ->> 'email', ''));
  ws uuid;
  r text;
begin
  if uid is null then raise exception 'Sessão inválida'; end if;

  insert into workspace_members (workspace_id, user_id, role, email)
    select i.workspace_id, uid, i.role, mail from workspace_invites i where lower(i.email) = mail
    on conflict do nothing;
  delete from workspace_invites where lower(email) = mail;
  update workspace_members set email = mail where user_id = uid and email is distinct from mail;

  -- quem foi convidado para uma equipa entra nessa equipa
  select m.workspace_id, m.role into ws, r
    from workspace_members m where m.user_id = uid
    order by (m.role = 'membro') desc, m.created_at desc limit 1;

  if ws is null then
    insert into workspaces (name, created_by) values ('Oficina 3D', uid) returning id into ws;
    insert into workspace_members (workspace_id, user_id, role, email) values (ws, uid, 'dono', mail);
    r := 'dono';
  end if;
  return json_build_object('workspace_id', ws, 'role', r);
end $$;

-- Convidar um colega (só o dono). Se já tiver conta entra logo; se não, fica o convite à espera.
create or replace function public.invite_member(ws uuid, mail text) returns text
language plpgsql security definer set search_path = public as $$
declare u uuid;
begin
  if not private.is_owner(ws) then raise exception 'Só o dono da conta pode convidar pessoas.'; end if;
  mail := lower(trim(mail));
  if mail !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Email inválido.'; end if;
  select id into u from auth.users where lower(email) = mail limit 1;
  if u is not null then
    insert into workspace_members (workspace_id, user_id, role, email) values (ws, u, 'membro', mail) on conflict do nothing;
    return 'added';
  end if;
  insert into workspace_invites (workspace_id, email) values (ws, mail) on conflict do nothing;
  return 'invited';
end $$;

revoke all on function public.bootstrap() from public, anon;
revoke all on function public.invite_member(uuid, text) from public, anon;
grant execute on function public.bootstrap() to authenticated;
grant execute on function public.invite_member(uuid, text) to authenticated;
-- ---------- regras de segurança (RLS) ----------
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.workspace_invites enable row level security;
alter table public.docs enable row level security;

drop policy if exists "ver empresa" on public.workspaces;
create policy "ver empresa" on public.workspaces for select to authenticated using (private.is_member(id));
drop policy if exists "dono altera empresa" on public.workspaces;
create policy "dono altera empresa" on public.workspaces for update to authenticated using (private.is_owner(id)) with check (private.is_owner(id));

drop policy if exists "ver equipa" on public.workspace_members;
create policy "ver equipa" on public.workspace_members for select to authenticated using (private.is_member(workspace_id));
drop policy if exists "dono remove membros" on public.workspace_members;
create policy "dono remove membros" on public.workspace_members for delete to authenticated using (private.is_owner(workspace_id) and user_id <> auth.uid());

drop policy if exists "ver convites" on public.workspace_invites;
create policy "ver convites" on public.workspace_invites for select to authenticated using (private.is_member(workspace_id));
drop policy if exists "dono cancela convites" on public.workspace_invites;
create policy "dono cancela convites" on public.workspace_invites for delete to authenticated using (private.is_owner(workspace_id));

drop policy if exists "equipa le docs" on public.docs;
create policy "equipa le docs" on public.docs for select to authenticated using (private.is_member(workspace_id));
drop policy if exists "equipa cria docs" on public.docs;
create policy "equipa cria docs" on public.docs for insert to authenticated with check (private.is_member(workspace_id));
drop policy if exists "equipa altera docs" on public.docs;
create policy "equipa altera docs" on public.docs for update to authenticated using (private.is_member(workspace_id)) with check (private.is_member(workspace_id));
drop policy if exists "equipa apaga docs" on public.docs;
create policy "equipa apaga docs" on public.docs for delete to authenticated using (private.is_member(workspace_id));

revoke all on public.workspaces, public.workspace_members, public.workspace_invites, public.docs from anon;

-- ---------- tempo real (alterações aparecem nos outros aparelhos) ----------
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'docs') then
    alter publication supabase_realtime add table public.docs;
  end if;
end $$;

-- ============================================================
-- Aceitação online de orçamentos (link enviado ao cliente)
-- O cliente não tem conta: só consegue ler a cópia preparada
-- (data.share.snap) e marcar o orçamento como aceite.
-- ============================================================
create index if not exists docs_quote_share_token on public.docs ((data->'share'->>'token')) where collection = 'quotes';

create or replace function public.quote_public(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare d jsonb;
begin
  if p_token is null or length(p_token) < 16 then return null; end if;
  select data into d from public.docs where collection = 'quotes' and data->'share'->>'token' = p_token limit 1;
  if d is null then return null; end if;
  return jsonb_build_object('snap', d->'share'->'snap', 'status', d->>'status', 'accepted', d->'acceptedOnline');
end $$;

create or replace function public.quote_accept(p_token text, p_name text, p_note text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r record; vu text;
begin
  if p_token is null or length(p_token) < 16 then raise exception 'link inválido'; end if;
  if p_name is null or length(btrim(p_name)) < 2 then raise exception 'indique o nome'; end if;
  select workspace_id, id, data into r from public.docs where collection = 'quotes' and data->'share'->>'token' = p_token limit 1 for update;
  if not found then raise exception 'link inválido'; end if;
  if r.data ? 'acceptedOnline' then return jsonb_build_object('ok', true, 'accepted', r.data->'acceptedOnline'); end if;
  if r.data->>'status' = 'recusado' then raise exception 'este orçamento já não está disponível'; end if;
  vu := r.data->'share'->'snap'->>'validUntil';
  if vu is not null and vu <> '' and vu::date < current_date then raise exception 'este orçamento expirou'; end if;
  update public.docs set data = data || jsonb_build_object('status', 'aceite', 'acceptedOnline',
      jsonb_build_object('name', left(btrim(p_name), 120), 'note', left(coalesce(p_note, ''), 1000), 'at', to_char(now() at time zone 'Europe/Lisbon', 'YYYY-MM-DD"T"HH24:MI'))),
    updated_at = now()
  where workspace_id = r.workspace_id and collection = 'quotes' and id = r.id;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.quote_public(text) from public;
revoke all on function public.quote_accept(text, text, text) from public;
grant execute on function public.quote_public(text) to anon, authenticated;
grant execute on function public.quote_accept(text, text, text) to anon, authenticated;

-- ============================================================
-- Cópia semanal por email (função Edge "backup-email" + Resend)
-- Configurada pelo dono em Definições; a chave do Resend fica em
-- private.backup_mail e nunca volta para a aplicação.
-- O pg_cron chama a função todos os dias às 06:23 UTC com um
-- segredo guardado no Vault; a função só envia no dia escolhido
-- (ou se a última cópia tiver mais de 8 dias).
-- ============================================================
-- (ver a migração "backup_by_email": extensões pg_cron e pg_net, tabela
--  private.backup_mail, funções backup_mail_get/set (app), backup_mail_targets,
--  backup_mail_done e backup_cron_ok (só service_role), segredo
--  'backup_cron_secret' no Vault e tarefa cron 'copia-semanal-email')

-- ---------------------------------------------------------------
-- Ficheiros do catálogo (STL, 3MF…): bucket privado "ficheiros"
-- caminho: <workspace_id>/<id da peça>/<nome>; só membros da empresa
-- ---------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit)
values ('ficheiros', 'ficheiros', false, 52428800)
on conflict (id) do nothing;

create or replace function private.ws_of_path(p text) returns uuid
language sql immutable as $$
  select case when split_part(p, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              then split_part(p, '/', 1)::uuid end
$$;

create policy "ficheiros: membros leem" on storage.objects for select to authenticated
  using (bucket_id = 'ficheiros' and private.is_member(private.ws_of_path(name)));
create policy "ficheiros: membros enviam" on storage.objects for insert to authenticated
  with check (bucket_id = 'ficheiros' and private.is_member(private.ws_of_path(name)));
create policy "ficheiros: membros alteram" on storage.objects for update to authenticated
  using (bucket_id = 'ficheiros' and private.is_member(private.ws_of_path(name)))
  with check (bucket_id = 'ficheiros' and private.is_member(private.ws_of_path(name)));
create policy "ficheiros: membros apagam" on storage.objects for delete to authenticated
  using (bucket_id = 'ficheiros' and private.is_member(private.ws_of_path(name)));

-- ---------------------------------------------------------------
-- Página pública da encomenda (#pedido=TOKEN) e encomenda criada no servidor ao aceitar o orçamento (01/12/2026)
-- A app guarda em quotes.data.share.orderDraft o rascunho da encomenda; quote_accept insere-a (id 'o_<id do orçamento>').
-- Ver a definição completa aplicada na migração "order_public_and_server_order".
-- ---------------------------------------------------------------
create index if not exists docs_order_share_token on public.docs (((data->'share'->>'token'))) where collection = 'orders';

create or replace function public.order_public(p_token text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare d jsonb;
begin
  if p_token is null or length(p_token) < 16 then return null; end if;
  select data into d from public.docs where collection = 'orders' and data->'share'->>'token' = p_token limit 1;
  if d is null then return null; end if;
  return jsonb_build_object('snap', d->'share'->'snap');
end $$;
grant execute on function public.order_public(text) to anon, authenticated;

-- ---------------------------------------------------------------
-- Notificações (Web Push), 01/12/2026: tabelas private.push_subs e private.push_sent,
-- chaves VAPID no Vault (vapid_public / vapid_private), RPCs push_subscribe, push_unsubscribe, push_status (utilizadores)
-- e push_keys, push_drop, push_user_subs, push_collect (só service_role). Função Edge: supabase/functions/push-notify.
-- pg_cron "notificacoes" chama a função a cada 5 minutos (cabeçalho x-cron-secret = backup_cron_secret).
-- Ver a migração "push_notifications".
-- ---------------------------------------------------------------
