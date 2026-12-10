begin;

-- Call in the existing staff-authority order. The marker versions separately
-- on final close, even though paused intake and final closure share a flag.
create function private.staff_invitation_workspace_is_closed(p_organization_id uuid)
returns boolean language plpgsql set search_path='' as $$
declare v_is_closed boolean;
begin
  select a.is_closed into v_is_closed from private.workspace_work_admission a
    where a.organization_id=p_organization_id for share;
  return coalesce(v_is_closed,true);
end;
$$;
revoke all on function private.staff_invitation_workspace_is_closed(uuid) from public,anon,authenticated,service_role;

do $migration$
declare
  v_invite regprocedure:='public.invite_staff_member(uuid,uuid,text,text,uuid[],timestamptz,timestamptz,boolean,text,text,text,text,text)'::regprocedure;
  v_accept regprocedure:='public.accept_staff_invitation(text)'::regprocedure;
  v_attach regprocedure:='public.attach_invitation_auth_token(uuid,text,uuid,text,text)'::regprocedure;
  v_workspace regprocedure:='public.get_staff_management_workspace(uuid)'::regprocedure;
  v_routine regprocedure;
  v_definition text;
  v_anchor text;
  v_replacement text;
begin
  foreach v_routine in array array[
    v_invite, v_accept, v_attach, v_workspace,
    'public.invite_staff_member(uuid,uuid,text,text,uuid[],timestamptz,timestamptz,boolean,text,text,text,text,text,text)'::regprocedure,
    'public.invite_staff_member(uuid,uuid,text,text,uuid[],timestamptz,timestamptz,boolean,text,text,text,text,text,text,boolean)'::regprocedure
  ] loop
    if v_routine=v_invite then
      v_anchor:=$anchor$  if exists (
    select 1 from public.organization_memberships m
    where m.organization_id=p_organization_id
      and m.user_id=p_invited_user_id$anchor$;
      v_replacement:=$replacement$  if private.staff_invitation_workspace_is_closed(p_organization_id) then
    raise exception using errcode='23514',message='STAFF_INVITATION_WORKSPACE_CLOSED';
  end if;

$replacement$||v_anchor;
    elsif v_routine=v_accept then
      v_anchor:=$anchor$  update public.invitations
  set status='accepted',accepted_at=now()$anchor$;
      v_replacement:=$replacement$  if private.staff_invitation_workspace_is_closed(v_organization_id) then
    raise exception using errcode='23514',message='STAFF_INVITATION_WORKSPACE_CLOSED';
  end if;

$replacement$||v_anchor;
    elsif v_routine=v_attach then
      v_anchor:=$anchor$  v_prefix := case p_invitation_kind$anchor$;
      v_replacement:=$replacement$  -- Do not reopen delivery on a retained staff invitation. Relationship
  -- invitations remain governed by their existing recipient rules.
  if p_invitation_kind='staff' and private.staff_invitation_workspace_is_closed(p_organization_id) then
    return jsonb_build_object('attached',false,'workspaceClosed',true);
  end if;

$replacement$||v_anchor;
    elsif v_routine=v_workspace then
      v_anchor:=$anchor$        'planCode',v_plan_code$anchor$;
      v_replacement:=v_anchor||$replacement$,
        'canInviteStaff',exists(select 1 from private.workspace_work_admission a
          where a.organization_id=o.id and not a.is_closed)$replacement$;
    else
      v_anchor:=$anchor$  v_invitation_id := v_result->>'invitationId';$anchor$;
      v_replacement:=$replacement$  if v_result->>'idempotentReplay'='true' and private.staff_invitation_workspace_is_closed(p_organization_id) then
    return v_result;
  end if;

$replacement$||v_anchor;
    end if;
    v_definition:=pg_get_functiondef(v_routine);
    if length(v_definition)-length(replace(v_definition,v_anchor,''))<>length(v_anchor) then
      raise exception 'Staff invitation fence could not locate its canonical anchor in %',v_routine;
    end if;
    execute replace(v_definition,v_anchor,v_replacement);
  end loop;
end;
$migration$;

commit;
