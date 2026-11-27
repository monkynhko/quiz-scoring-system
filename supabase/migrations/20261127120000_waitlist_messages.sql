-- Opakovaná registrácia tímu, ktorý je na čakacej listine: samostatná chyba (team_name_waitlist),
-- aby človek nepochopil, že je už zaregistrovaný. Inak funkcia ostáva rovnaká.
create or replace function register_team(
  p_event_id uuid, p_team_name text, p_email text, p_team_size int, p_teaser_answer int default null
) returns table (registration_id uuid, status text, manage_token uuid)
language plpgsql security definer set search_path = public as $$
declare
  e events%rowtype;
  v_taken int;
  v_status text;
  v_reg registrations%rowtype;
begin
  select * into e from events where id = p_event_id for update;
  if not found then raise exception 'event_not_found'; end if;
  if not e.registration_open or (e.registration_closes_at is not null and now() >= e.registration_closes_at) then
    raise exception 'registration_closed';
  end if;
  if p_team_size < e.min_team_size or p_team_size > e.max_team_size then
    raise exception 'invalid_team_size';
  end if;

  select count(*) into v_taken from registrations r where r.event_id = p_event_id and r.status = 'confirmed';
  v_status := case when v_taken < e.capacity_teams then 'confirmed' else 'waitlist' end;

  begin
    insert into registrations (event_id, team_name, email, team_size, status, amount_cents, variable_symbol, teaser_answer)
    values (p_event_id, btrim(p_team_name), lower(btrim(p_email)), p_team_size, v_status,
            p_team_size * e.price_per_person_cents,
            to_char(now(), 'YY') || lpad(nextval('registration_vs_seq')::text, 6, '0'),
            p_teaser_answer)
    returning * into v_reg;
  exception when unique_violation then
    if exists (select 1 from registrations r where r.event_id = p_event_id
               and lower(btrim(r.team_name)) = lower(btrim(p_team_name)) and r.status = 'waitlist') then
      raise exception 'team_name_waitlist';
    end if;
    raise exception 'team_name_taken';
  end;

  if v_status = 'confirmed' then
    insert into tickets (registration_id, seat_no, code)
    select v_reg.id, s, random_ticket_code() from generate_series(1, p_team_size) s;
  end if;

  return query select v_reg.id, v_reg.status, v_reg.manage_token;
end $$;
