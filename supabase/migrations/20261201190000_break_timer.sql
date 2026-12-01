-- Prestávkový časovač: spúšťa sa v Opravovaní, zobrazuje sa na projektore. Čas konca sa nastavuje podľa serverových hodín.
alter table quizzes add column if not exists break_ends_at timestamptz;

create or replace function start_break(p_quiz_id uuid, p_seconds int)
returns timestamptz language plpgsql security definer set search_path = public as $$
declare v timestamptz;
begin
  if not is_admin() then raise exception 'forbidden'; end if;
  update quizzes set break_ends_at = case when p_seconds > 0 then now() + make_interval(secs => p_seconds) else null end
  where id = p_quiz_id returning break_ends_at into v;
  return v;
end $$;
revoke all on function start_break(uuid, int) from public, anon;
grant execute on function start_break(uuid, int) to authenticated;

create or replace function break_state(p_quiz_id uuid default null)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('ends_at', q.break_ends_at, 'now', now())
  from quizzes q
  where (p_quiz_id is not null and q.id = p_quiz_id) or (p_quiz_id is null and q.created_at > '2001-01-01')
  order by q.created_at desc limit 1
$$;
revoke all on function break_state(uuid) from public;
grant execute on function break_state(uuid) to anon, authenticated;
