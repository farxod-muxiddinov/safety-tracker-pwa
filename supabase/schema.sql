-- SafeTrack schema for Supabase (free tier).
-- Every table has row-level security: a user only ever sees their own rows.

create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  full_name text,
  emergency_phone text,
  created_at timestamptz default now()
);

create table public.devices (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users on delete cascade default auth.uid(),
  name text not null,
  imei text not null check (imei ~ '^\d{15}$'),
  sim_number text not null,
  -- A user can't claim a tracker just by typing its IMEI. The row starts
  -- unverified; only the server (service role) sets verified = true after the
  -- user proves possession: the vendor's binding code, or a pairing code sent
  -- by SMS to the SIM the vendor has on record for this IMEI (never to a
  -- number the user typed). /api/tracker serves verified devices only.
  verified boolean not null default false,
  created_at timestamptz default now(),
  unique (owner_id, imei)
);

-- Several users may have a pending claim, but only one can own a tracker,
-- so nobody can block a real owner by claiming an IMEI first.
create unique index devices_one_verified_owner on public.devices (imei) where verified;

-- Pairing secrets live apart from devices, readable by the service role only
-- (RLS on, no policies, no grants). Store an HMAC of the code with a
-- server-side key, expire it, and cap attempts.
create table public.device_pairings (
  device_id uuid primary key references public.devices on delete cascade,
  code_hmac text not null,
  expires_at timestamptz not null default now() + interval '15 minutes'
);

-- Rate limits survive deleting and re-adding a device: every pairing SMS and
-- every code check is logged per IMEI and per user. Limits are checked and the
-- attempt recorded atomically by reserve_pairing_attempt() below, before any
-- code is compared. Service role only.
create table public.pairing_attempts (
  id bigint generated always as identity primary key,
  imei text not null,
  user_id uuid not null,
  kind text not null check (kind in ('sms_sent', 'code_check', 'vendor_check', 'check_ok')),
  at timestamptz not null default now()
);
create index pairing_attempts_imei_at on public.pairing_attempts (imei, at desc);

-- Called by the server before it sends an SMS or compares a code. Takes a
-- per-IMEI lock, so parallel requests can't slip past the limits, and records
-- the attempt first (the server later marks it 'check_ok' on success).
-- Limits per hour:
--   * per (imei, user): 5 checks, 3 SMS: one claimant can't brute-force
--   * per imei, all users: 50 checks: a high global ceiling, so a stranger
--     can't lock the real owner out with a handful of failures
-- The vendor binding-code path uses its own kind and per-user bucket only.
create function public.reserve_pairing_attempt(p_imei text, p_user uuid, p_kind text)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  mine int;
  everyone int;
begin
  perform pg_advisory_xact_lock(hashtext(p_imei));

  select count(*) into mine from pairing_attempts
   where imei = p_imei and user_id = p_user and kind = p_kind and at > now() - interval '1 hour';
  if mine >= (case when p_kind = 'sms_sent' then 3 else 5 end) then
    return false;
  end if;

  if p_kind = 'code_check' then
    select count(*) into everyone from pairing_attempts
     where imei = p_imei and kind = 'code_check' and at > now() - interval '1 hour';
    if everyone >= 50 then
      return false;
    end if;
  end if;

  insert into pairing_attempts (imei, user_id, kind) values (p_imei, p_user, p_kind);
  return true;
end $$;

revoke all on function public.reserve_pairing_attempt(text, uuid, text) from public, anon, authenticated;

create table public.audio_clips (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.devices on delete cascade,
  storage_path text not null,          -- object in bucket "clips": <owner_id>/<device_id>/<file>.opus
  duration_s int,
  recorded_at timestamptz default now()
);

alter table public.profiles enable row level security;
alter table public.devices enable row level security;
alter table public.audio_clips enable row level security;
alter table public.device_pairings enable row level security;
revoke all on public.device_pairings from anon, authenticated;
alter table public.pairing_attempts enable row level security;
revoke all on public.pairing_attempts from anon, authenticated;

create policy "own profile" on public.profiles
  for all using (id = auth.uid()) with check (id = auth.uid());

create policy "own devices" on public.devices
  for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- Users may set name, IMEI and SIM on insert, rename later, never verify.
revoke insert, update on public.devices from authenticated;
grant insert (name, imei, sim_number) on public.devices to authenticated;
grant update (name, sim_number) on public.devices to authenticated;

-- Changing the SIM number drops verification until the device is re-paired.
create function public.devices_reset_verified() returns trigger
language plpgsql as $$
begin
  if new.sim_number is distinct from old.sim_number or new.imei is distinct from old.imei then
    new.verified := false;
  end if;
  return new;
end $$;

create trigger devices_reset_verified before update on public.devices
  for each row execute function public.devices_reset_verified();

create policy "clips of own devices" on public.audio_clips
  for all using (exists (select 1 from public.devices d where d.id = device_id and d.owner_id = auth.uid()))
  with check (exists (select 1 from public.devices d where d.id = device_id and d.owner_id = auth.uid()));

-- Private storage bucket for the Opus clips; files live under the owner's folder.
insert into storage.buckets (id, name, public) values ('clips', 'clips', false);

create policy "own clip files" on storage.objects
  for all using (bucket_id = 'clips' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'clips' and (storage.foldername(name))[1] = auth.uid()::text);
