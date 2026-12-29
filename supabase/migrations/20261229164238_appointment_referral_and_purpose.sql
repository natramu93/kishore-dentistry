-- Appointment details are optional and distinct from internal notes and the
-- provider assigned to the visit. Existing appointments keep their values.
alter table crm.appointments
  add column referring_doctor_name text
    check (char_length(btrim(referring_doctor_name)) between 1 and 200),
  add column purpose text
    check (char_length(btrim(purpose)) between 1 and 500);

-- The appointments list can fall back to the names of treatments recorded
-- specifically for that appointment.
create index if not exists treatments_appointment_lookup_idx
  on crm.treatments (appointment_id) where appointment_id is not null;

-- Extend the existing authorized, atomic first/repeat booking rather than
-- writing its details in a second request. Other booking sources may omit them.
do $migration$
declare
  v_definition text := pg_get_functiondef('crm.transition_lead(uuid,crm.lead_status,uuid,jsonb)'::regprocedure);
  v_columns text := E'      duration_minutes,\n      notes,\n      created_by';
  v_values text := $anchor$      (v_payload->>'scheduled_at')::timestamptz,
      coalesce(nullif(v_payload->>'duration_minutes', '')::int, 15),
      nullif(btrim(v_payload->>'notes'), ''),
      p_actor$anchor$;
begin
  if cardinality(string_to_array(v_definition, v_columns)) <> 2
      or cardinality(string_to_array(v_definition, v_values)) <> 2 then
    raise exception 'Unexpected appointment booking function definition';
  end if;
  v_definition := replace(v_definition, v_columns,
    E'      duration_minutes,\n      notes,\n      referring_doctor_name,\n      purpose,\n      created_by');
  v_definition := replace(v_definition, v_values, $updated$      (v_payload->>'scheduled_at')::timestamptz,
      coalesce(nullif(v_payload->>'duration_minutes', '')::int, 15),
      nullif(btrim(v_payload->>'notes'), ''),
      nullif(btrim(v_payload->>'referring_doctor_name'), ''),
      nullif(btrim(v_payload->>'purpose'), ''),
      p_actor$updated$);
  execute v_definition;
end
$migration$;

notify pgrst, 'reload schema';
