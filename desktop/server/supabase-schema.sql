-- Dead Strike: One (formerly Rift Strike: One and Combat Horizens): player accounts, cloud saves and a leaderboard.
-- Players never touch the tables directly. Every table has row level security
-- turned on with no policies, so the public key can only call the ch_* functions
-- below. Passwords and recovery codes are stored as bcrypt hashes.

create extension if not exists pgcrypto with schema extensions;

create table public.players (
  id          uuid primary key default gen_random_uuid(),
  username    text not null,
  pw_hash     text not null,
  rec_hash    text,
  save        jsonb not null default '{}'::jsonb,
  rev         integer not null default 0,
  level       integer not null default 1,
  total_xp    bigint not null default 0,
  kills       integer not null default 0,
  wins        integer not null default 0,
  matches     integer not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index players_username_key on public.players (lower(username));

create table public.sessions (
  token_hash  text primary key,
  player_id   uuid not null references public.players(id) on delete cascade,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default now() + interval '180 days'
);
create index sessions_player_idx on public.sessions (player_id);

create table public.login_failures (
  id          bigint generated always as identity primary key,
  username    text not null,
  at          timestamptz not null default now()
);
create index login_failures_idx on public.login_failures (lower(username), at);

alter table public.players        enable row level security;
alter table public.sessions       enable row level security;
alter table public.login_failures enable row level security;
revoke all on public.players, public.sessions, public.login_failures from anon, authenticated;

-- ---------- helpers (not callable by players) ----------

create function public.ch_new_session(p_player uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare t text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  insert into public.sessions (token_hash, player_id)
  values (encode(extensions.digest(t, 'sha256'), 'hex'), p_player);
  return t;
end $$;

create function public.ch_player_for(p_token text)
returns uuid language sql stable security definer set search_path = '' as $$
  select s.player_id from public.sessions s
  where s.token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex')
    and s.expires_at > now();
$$;

create function public.ch_too_many_fails(p_username text)
returns boolean language sql stable security definer set search_path = '' as $$
  select count(*) >= 10 from public.login_failures
  where lower(username) = lower(p_username) and at > now() - interval '15 minutes';
$$;

-- Copies the leaderboard numbers out of a save and drops fields that must stay on the device.
create function public.ch_clean_save(p_save jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(p_save, '{}'::jsonb) - 'pw' - 'rec' - 'av' - 'age' - 'cloud' - 'stay' - 'acctId';
$$;

create function public.ch_apply_save(p_player uuid, p_save jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare s jsonb := public.ch_clean_save(p_save); r integer;
begin
  if octet_length(s::text) > 600000 then
    raise exception 'save too large' using errcode = '22023';
  end if;
  update public.players set
    save = s,
    rev = rev + 1,
    level    = greatest(1, least(1000, coalesce((s->>'level')::int, 1))),
    total_xp = greatest(0, coalesce((s->>'totalXp')::bigint, 0)),
    kills    = greatest(0, coalesce((s->>'kills')::int, 0)),
    wins     = greatest(0, coalesce((s->>'wins')::int, 0)),
    matches  = greatest(0, coalesce((s->>'matches')::int, 0)),
    updated_at = now()
  where id = p_player
  returning rev into r;
  return r;
end $$;

-- ---------- functions the game calls ----------

create function public.ch_register(p_username text, p_password text, p_recovery text default null, p_save jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare pid uuid; r integer;
begin
  p_username := btrim(regexp_replace(coalesce(p_username, ''), '\s+', ' ', 'g'));
  if p_username !~ '^[A-Za-z0-9_ .-]{3,14}$' then
    return jsonb_build_object('error', 'bad_username');
  end if;
  if length(coalesce(p_password, '')) < 6 then
    return jsonb_build_object('error', 'bad_password');
  end if;
  if exists (select 1 from public.players where lower(username) = lower(p_username)) then
    return jsonb_build_object('error', 'name_taken');
  end if;
  insert into public.players (username, pw_hash, rec_hash)
  values (
    p_username,
    extensions.crypt(p_password, extensions.gen_salt('bf', 10)),
    case when p_recovery is null then null
         else extensions.crypt(upper(regexp_replace(p_recovery, '[^A-Za-z0-9]', '', 'g')), extensions.gen_salt('bf', 10)) end
  )
  returning id into pid;
  r := public.ch_apply_save(pid, p_save);
  return jsonb_build_object('token', public.ch_new_session(pid), 'username', p_username, 'rev', r);
exception when unique_violation then
  return jsonb_build_object('error', 'name_taken');
end $$;

create function public.ch_login(p_username text, p_password text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare p public.players;
begin
  p_username := btrim(regexp_replace(coalesce(p_username, ''), '\s+', ' ', 'g'));
  if public.ch_too_many_fails(p_username) then
    return jsonb_build_object('error', 'locked');
  end if;
  select * into p from public.players where lower(username) = lower(p_username);
  if p.id is null or p.pw_hash <> extensions.crypt(coalesce(p_password, ''), p.pw_hash) then
    insert into public.login_failures (username) values (p_username);
    return jsonb_build_object('error', 'wrong');
  end if;
  delete from public.login_failures where lower(username) = lower(p_username);
  return jsonb_build_object('token', public.ch_new_session(p.id), 'username', p.username,
                            'save', p.save, 'rev', p.rev);
end $$;

create function public.ch_reset_password(p_username text, p_recovery text, p_new_password text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare p public.players;
begin
  p_username := btrim(regexp_replace(coalesce(p_username, ''), '\s+', ' ', 'g'));
  if public.ch_too_many_fails(p_username) then
    return jsonb_build_object('error', 'locked');
  end if;
  if length(coalesce(p_new_password, '')) < 6 then
    return jsonb_build_object('error', 'bad_password');
  end if;
  select * into p from public.players where lower(username) = lower(p_username);
  if p.id is null or p.rec_hash is null
     or p.rec_hash <> extensions.crypt(upper(regexp_replace(coalesce(p_recovery, ''), '[^A-Za-z0-9]', '', 'g')), p.rec_hash) then
    insert into public.login_failures (username) values (p_username);
    return jsonb_build_object('error', 'wrong');
  end if;
  update public.players set pw_hash = extensions.crypt(p_new_password, extensions.gen_salt('bf', 10)) where id = p.id;
  delete from public.sessions where player_id = p.id;
  return jsonb_build_object('token', public.ch_new_session(p.id), 'username', p.username,
                            'save', p.save, 'rev', p.rev);
end $$;

create function public.ch_save(p_token text, p_save jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare pid uuid := public.ch_player_for(p_token);
begin
  if pid is null then return jsonb_build_object('error', 'signed_out'); end if;
  return jsonb_build_object('rev', public.ch_apply_save(pid, p_save));
end $$;

create function public.ch_load(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare pid uuid := public.ch_player_for(p_token); p public.players;
begin
  if pid is null then return jsonb_build_object('error', 'signed_out'); end if;
  select * into p from public.players where id = pid;
  return jsonb_build_object('username', p.username, 'save', p.save, 'rev', p.rev);
end $$;

-- Changes password and/or recovery code for a signed-in player.
create function public.ch_update_secrets(p_token text, p_new_password text default null, p_recovery text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare pid uuid := public.ch_player_for(p_token);
begin
  if pid is null then return jsonb_build_object('error', 'signed_out'); end if;
  if p_new_password is not null then
    if length(p_new_password) < 6 then return jsonb_build_object('error', 'bad_password'); end if;
    update public.players set pw_hash = extensions.crypt(p_new_password, extensions.gen_salt('bf', 10)) where id = pid;
  end if;
  if p_recovery is not null then
    update public.players set rec_hash = extensions.crypt(upper(regexp_replace(p_recovery, '[^A-Za-z0-9]', '', 'g')), extensions.gen_salt('bf', 10)) where id = pid;
  end if;
  return jsonb_build_object('ok', true);
end $$;

create function public.ch_logout(p_token text)
returns void language sql security definer set search_path = '' as $$
  delete from public.sessions
  where token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex');
$$;

create function public.ch_name_free(p_username text)
returns boolean language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.players
                     where lower(username) = lower(btrim(regexp_replace(coalesce(p_username, ''), '\s+', ' ', 'g'))));
$$;

create function public.ch_leaderboard(p_limit integer default 50)
returns table (rank bigint, username text, level integer, total_xp bigint, kills integer, wins integer)
language sql stable security definer set search_path = '' as $$
  select row_number() over (order by total_xp desc, kills desc), username, level, total_xp, kills, wins
  from public.players
  order by total_xp desc, kills desc
  limit least(greatest(coalesce(p_limit, 50), 1), 100);
$$;

-- Only the game-facing functions are callable with the public key.
revoke execute on function
  public.ch_new_session(uuid),
  public.ch_player_for(text),
  public.ch_too_many_fails(text),
  public.ch_clean_save(jsonb),
  public.ch_apply_save(uuid, jsonb),
  public.ch_register(text, text, text, jsonb),
  public.ch_login(text, text),
  public.ch_reset_password(text, text, text),
  public.ch_save(text, jsonb),
  public.ch_load(text),
  public.ch_update_secrets(text, text, text),
  public.ch_logout(text),
  public.ch_name_free(text),
  public.ch_leaderboard(integer)
from public, anon, authenticated;
grant execute on function
  public.ch_register(text, text, text, jsonb),
  public.ch_login(text, text),
  public.ch_reset_password(text, text, text),
  public.ch_save(text, jsonb),
  public.ch_load(text),
  public.ch_update_secrets(text, text, text),
  public.ch_logout(text),
  public.ch_name_free(text),
  public.ch_leaderboard(integer)
to anon, authenticated;

-- ---------- added later ----------

-- Gives the game its own sign-in from the Dead Strike: One Client's sign-in,
-- so signing out in the game does not sign the player out of the client.
create function public.ch_fork_session(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare pid uuid := public.ch_player_for(p_token); u text; t text;
begin
  if pid is null then return jsonb_build_object('error', 'signed_out'); end if;
  -- tidy up: expired sessions go, and a player keeps at most 20 live sessions
  delete from public.sessions where player_id = pid and expires_at <= now();
  delete from public.sessions where token_hash in (
    select token_hash from public.sessions where player_id = pid
    order by created_at desc offset 19);
  t := public.ch_new_session(pid);
  select username into u from public.players where id = pid;
  return jsonb_build_object('token', t, 'username', u);
end $$;
revoke execute on function public.ch_fork_session(text) from public, anon, authenticated;
grant execute on function public.ch_fork_session(text) to anon, authenticated;

-- Sign in with Google: a Supabase Auth (Google) user is linked to one game player.
alter table public.players add column if not exists auth_uid uuid;
create unique index if not exists players_auth_uid_key on public.players (auth_uid) where auth_uid is not null;
-- ch_google_session(p_username text default null): called with the player's Supabase access token.
-- Returns a game session for the linked player; the first time it returns {need_username, suggest}
-- and then creates the player with the chosen name. See migration "ch_google_session".
