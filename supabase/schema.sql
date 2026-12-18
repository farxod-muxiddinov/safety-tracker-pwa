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
-- server-side key. Each issued code allows 3 checks, then it is invalidated.
create table public.device_pairings (
  device_id uuid primary key references public.devices on delete cascade,
  code_hmac text not null,
  attempts int not null default 0 check (attempts <= 3),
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
  kind text not null check (kind in ('sms_sent', 'code_check', 'vendor_check')),
  at timestamptz not null default now()
);
create index pairing_attempts_imei_at on public.pairing_attempts (imei, at desc);
create index pairing_attempts_user_at on public.pairing_attempts (user_id, at desc);

-- Called by the server before it sends an SMS or compares a code. A per-IMEI
-- lock makes check-and-record atomic, and the attempt is recorded before any
-- comparison. Limits per hour (0 = no cap on that axis):
--   kind           per (imei,user)  per imei, all users  per user, all imeis
--   sms_sent              2                  4                    6
--   code_check            5                  0                   20
--   vendor_check          3                  0                   10
-- Only SMS has a shared per-IMEI bucket (cost and flooding control). Code
-- checks need no shared bucket: SMS codes are random, each allows 3 checks,
-- and at most 4 are issued per IMEI per hour, so guesses are already bounded.
-- Leaving the shared bucket off the code paths means strangers' failures can
-- never lock the real owner out, and the vendor binding code stays a working
-- recovery path. Sign-up requires a confirmed email to slow account fan-out.
-- The vendor binding code is static, so it also gets a per-IMEI cap of 20
-- checks per day across all accounts; switching accounts can't avoid it. If
-- that cap is ever hit, the owner recovers through support or a vendor
-- binding reset, which issues a new code.
create function public.reserve_pairing_attempt(p_imei text, p_user uuid, p_kind text)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  lim int[] := case p_kind
    when 'sms_sent'     then array[2, 4, 6]
    when 'code_check'   then array[5, 0, 20]
    when 'vendor_check' then array[3, 0, 10]
  end;
begin
  if lim is null then
    raise exception 'unknown kind %', p_kind;
  end if;
  perform pg_advisory_xact_lock(hashtext(p_imei));
  perform pg_advisory_xact_lock(hashtext(p_user::text));

  if (select count(*) from pairing_attempts where imei = p_imei and user_id = p_user
        and kind = p_kind and at > now() - interval '1 hour') >= lim[1]
  or (lim[2] > 0 and (select count(*) from pairing_attempts where imei = p_imei
        and kind = p_kind and at > now() - interval '1 hour') >= lim[2])
  or (select count(*) from pairing_attempts where user_id = p_user
        and kind = p_kind and at > now() - interval '1 hour') >= lim[3] then
    return false;
  end if;

  if p_kind = 'vendor_check' and (select count(*) from pairing_attempts where imei = p_imei
        and kind = 'vendor_check' and at > now() - interval '1 day') >= 20 then
    return false;
  end if;

  insert into pairing_attempts (imei, user_id, kind) values (p_imei, p_user, p_kind);
  return true;
end $$;

-- Per issued code: count the check atomically; the 4th check deletes the code.
create function public.use_pairing_code(p_device uuid)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  n int;
begin
  update device_pairings set attempts = attempts + 1
   where device_id = p_device and attempts < 3 and expires_at > now()
  returning attempts into n;
  if n is null then
    delete from device_pairings where device_id = p_device;
    return false;
  end if;
  return true;
end $$;

revoke all on function public.reserve_pairing_attempt(text, uuid, text) from public, anon, authenticated;
revoke all on function public.use_pairing_code(uuid) from public, anon, authenticated;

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
