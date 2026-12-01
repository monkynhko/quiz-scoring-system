-- Bonusová otázka (rozstrel pri rovnosti bodov): správna hodnota kvízu + tip každého tímu. Zadáva sa v Opravovaní.
alter table quizzes add column if not exists bonus_answer numeric;
alter table teams add column if not exists bonus_guess numeric;

create or replace function set_bonus_answer(p_quiz_id uuid, p_answer numeric)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'forbidden'; end if;
  update quizzes set bonus_answer = p_answer where id = p_quiz_id;
end $$;
revoke all on function set_bonus_answer(uuid, numeric) from public, anon;
grant execute on function set_bonus_answer(uuid, numeric) to authenticated;

create or replace function set_bonus_guess(p_team_id uuid, p_guess numeric)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'forbidden'; end if;
  update teams set bonus_guess = p_guess where id = p_team_id;
end $$;
revoke all on function set_bonus_guess(uuid, numeric) from public, anon;
grant execute on function set_bonus_guess(uuid, numeric) to authenticated;

-- teams má stĺpcové oprávnenia (view_token ostáva skrytý) → tip a správna hodnota sú verejne čitateľné pre poradie
grant select (bonus_guess) on teams to anon, authenticated;
notify pgrst, 'reload schema';
