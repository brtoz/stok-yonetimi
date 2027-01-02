-- Giriş hesapları. Sunucuda yalnızca bunlar durur; stok, satış ve müşteriler telefonda kalır.
-- Supabase panelinde SQL Editor'e olduğu gibi yapıştırılıp bir kez çalıştırılır.
-- İkinci kez çalıştırılırsa "already exists" hatası verir ve hiçbir şeyi değiştirmez.

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  name text not null check (name = btrim(name) and char_length(name) between 1 and 60),
  username text not null unique check (username ~ '^[a-z0-9][a-z0-9._-]{1,28}[a-z0-9]$'),
  role text not null default 'staff' check (role in ('admin', 'staff')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- En çok bir yönetici olur.
create unique index profiles_one_admin on public.profiles (role) where role = 'admin';

create function public.profiles_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;
revoke all on function public.profiles_touch() from public, anon, authenticated;

create trigger profiles_touch before update on public.profiles
for each row execute function public.profiles_touch();

-- "private" şeması API'ye açık değildir. Kural kendi tablosunu sorgulayamadığı için ayrı fonksiyondur.
create schema if not exists private;
grant usage on schema private to authenticated;

create function private.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()) and role = 'admin')
$$;
revoke all on function private.is_admin() from public, anon;
grant execute on function private.is_admin() to authenticated;

-- Okuma: herkes kendi satırını, yönetici hepsini görür. Yazma kuralı ve izni hiç yoktur;
-- kayıtları yalnızca "profiles" fonksiyonu gizli anahtarla yazar.
alter table public.profiles enable row level security;

create policy "kendi profili ya da yönetici" on public.profiles
for select to authenticated
using (id = (select auth.uid()) or (select private.is_admin()));

revoke all on table public.profiles from public, anon, authenticated, service_role;
grant select on table public.profiles to authenticated;
grant select, insert, update on table public.profiles to service_role;

-- Profili olmayan hesap: yarıda kalmış ekleme ya da dışarıdan açılmış kayıt. Kullanıcı adını boşuna tutar.
-- Son bir dakikada açılanlar sayılmaz; o sırada eklenmekte olan bir profil olabilir.
create function public.orphan_account(address text) returns uuid
language sql stable security definer set search_path = '' as $$
  select u.id from auth.users u
  where u.email = address and u.created_at < now() - interval '1 minute'
    and not exists (select 1 from public.profiles p where p.id = u.id)
  limit 1
$$;
revoke all on function public.orphan_account(text) from public, anon, authenticated;
grant execute on function public.orphan_account(text) to service_role;
