-- 0010: a quota unit is one unit, and only the server gives one back.
--
-- What was wrong.
--
-- `platform.consume_quota_status` added `p_amount` to the caller's daily counter
-- and to the cross-visitor counter without looking at its sign, and any signed-in
-- session may call it: anonymous ones included, straight from the browser, with no
-- Edge Function in between. `p_amount => -1000` therefore handed the caller a
-- thousand free units and pushed the shared counter a thousand below zero, which
-- is every spending cap in 0008 switched off by one request.
--
-- The refund path is why the sign was never checked. `_shared/quota.ts` returned a
-- unit by calling this same function with a negative amount, as the caller, so the
-- function had to accept one.
--
-- A large positive amount was a smaller version of the same thing: one call for
-- the caller's whole allowance took that much out of the shared ceiling without
-- any work being done.
--
-- What changes.
--
--   1. Consuming takes exactly one unit. Any other amount is an error, raised
--      before a counter is touched. The parameter stays, so the signature every
--      deployed function calls is unchanged.
--   2. Giving a unit back is its own function, `platform.refund_quota`, which only
--      the service role may run. An Edge Function calls it for the user whose
--      session it has just verified; a browser cannot call it at all.
--   3. Neither counter can be stored below zero.
--
-- Order of rollout.
--
-- Safe to apply before the functions are redeployed. Every deployed function
-- consumes with an amount of 1, which still works. The one deployed refund
-- (raglab-embed) starts failing, silently, as it is written to: until that function
-- is redeployed with the new `refundQuota`, a failed embedding costs the visitor
-- the run.
--
-- Not closed by this.
--
-- A signed-in visitor can still call consume directly, one unit at a time, and so
-- use up a day's shared ceiling without doing any work. It costs nothing, but it
-- locks other visitors out until midnight UTC. Closing it means taking consume
-- away from `authenticated` as well and having the functions charge with the
-- service role, which has to ship in the same moment as all five functions. It is
-- left as its own change.

-- No counter was below zero when this was written (checked on the live project,
-- 2026-12-11), but the constraints below would refuse to be added if one were.
update platform.usage_counters  set count = 0 where count < 0;
update platform.global_counters set count = 0 where count < 0;

alter table platform.usage_counters
  add constraint usage_counters_count_not_negative check (count >= 0);
alter table platform.global_counters
  add constraint global_counters_count_not_negative check (count >= 0);

-- The body is 0008's with the amount fixed at one. CREATE OR REPLACE keeps the
-- function's owner and its grants (execute for `authenticated`, nothing for
-- PUBLIC), and `consume_quota`, the boolean wrapper, calls this and needs no change.
create or replace function platform.consume_quota_status(
  p_app text, p_key text, p_amount int default 1
)
returns text
language plpgsql security definer
set search_path = platform, public, pg_temp as $$
declare
  v_uid    uuid := auth.uid();
  v_limit  int;
  v_count  int;
  v_gcap   int;
  v_gcount int;
begin
  -- Before anything else, and an error rather than a status: this is not a
  -- ceiling being reached, it is a call no honest caller makes.
  if p_amount is distinct from 1 then
    raise exception 'A quota is consumed one unit at a time (got %).',
      coalesce(p_amount::text, 'null')
      using errcode = '22023';
  end if;

  if v_uid is null then return 'no_session'; end if;

  select value into v_limit from platform.quota_limits
   where app = p_app and key = p_key and tier = platform.current_tier();
  if v_limit is null then return 'unconfigured'; end if;   -- fail closed

  insert into platform.usage_counters (user_id, app, key, window_start, count)
       values (v_uid, p_app, p_key, current_date, 1)
  on conflict (user_id, app, key, window_start)
    do update set count = platform.usage_counters.count + 1
    returning count into v_count;

  if v_count > v_limit then
    update platform.usage_counters set count = count - 1
     where user_id = v_uid and app = p_app and key = p_key and window_start = current_date;
    return 'user_limit';
  end if;

  -- Global ceiling. Absent means uncapped, which is deliberate: a key with no
  -- row here is one whose marginal cost is zero (nothing today), and inventing a
  -- default would silently throttle a free operation.
  select value into v_gcap from platform.global_limits
   where app = p_app and key = p_key;

  if v_gcap is not null then
    insert into platform.global_counters (app, key, window_start, count)
         values (p_app, p_key, current_date, 1)
    on conflict (app, key, window_start)
      do update set count = platform.global_counters.count + 1
      returning count into v_gcount;

    if v_gcount > v_gcap then
      -- Roll back BOTH meters. Charging the user for a request the platform
      -- refused would spend their daily allowance on nothing.
      update platform.global_counters set count = count - 1
       where app = p_app and key = p_key and window_start = current_date;
      update platform.usage_counters set count = count - 1
       where user_id = v_uid and app = p_app and key = p_key and window_start = current_date;
      return 'global_limit';
    end if;
  end if;

  return 'ok';
end $$;

-- Gives one unit back to `p_user`, on both meters.
--
-- It takes the user as an argument because it does not run as them: the caller
-- is an Edge Function holding the service role, and the id it passes is the one
-- it read from a session it verified, never a field of the request.
--
-- It only ever returns what was taken today. With nothing on the user's counter
-- there is nothing to give back, and the shared counter is left alone too, so a
-- refund with no charge behind it cannot buy the platform headroom. It locks the
-- user's row and then the shared row, the order consume uses.
create or replace function platform.refund_quota(p_user uuid, p_app text, p_key text)
returns void
language plpgsql security definer
set search_path = platform, public, pg_temp as $$
begin
  update platform.usage_counters set count = count - 1
   where user_id = p_user and app = p_app and key = p_key
     and window_start = current_date and count > 0;
  if not found then return; end if;

  update platform.global_counters set count = count - 1
   where app = p_app and key = p_key
     and window_start = current_date and count > 0;
end $$;

-- CREATE FUNCTION grants EXECUTE to PUBLIC, which includes `anon` and
-- `authenticated`. This is the function that must not be reachable from a browser.
revoke all on function platform.refund_quota(uuid, text, text) from public, anon, authenticated;
grant execute on function platform.refund_quota(uuid, text, text) to service_role;
