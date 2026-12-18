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
  imei text not null unique check (imei ~ '^\d{15}$'),  -- one owner per tracker
  sim_number text not null,
  -- A user can't claim a tracker just by typing its IMEI. The row starts
  -- unverified; only the server (service role) sets verified = true after the
  -- user proves possession: a pairing code sent by SMS to the tracker SIM, or
  -- the vendor's own binding code. /api/tracker serves verified devices only.
  verified boolean not null default false,
  pairing_code_hash text,
  created_at timestamptz default now()
);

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

create policy "own profile" on public.profiles
  for all using (id = auth.uid()) with check (id = auth.uid());

create policy "own devices" on public.devices
  for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- Users may edit name and SIM, never the verification fields.
revoke insert, update on public.devices from authenticated;
grant insert (name, imei, sim_number) on public.devices to authenticated;
grant update (name, sim_number) on public.devices to authenticated;

create policy "clips of own devices" on public.audio_clips
  for all using (exists (select 1 from public.devices d where d.id = device_id and d.owner_id = auth.uid()))
  with check (exists (select 1 from public.devices d where d.id = device_id and d.owner_id = auth.uid()));

-- Private storage bucket for the Opus clips; files live under the owner's folder.
insert into storage.buckets (id, name, public) values ('clips', 'clips', false);

create policy "own clip files" on storage.objects
  for all using (bucket_id = 'clips' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'clips' and (storage.foldername(name))[1] = auth.uid()::text);
