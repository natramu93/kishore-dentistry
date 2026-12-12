-- A clinical ICD code is optional. Keep signed treatments, the billing
-- center, catalog validation, prices, and the active-invoice uniqueness rule.
do $migration$
declare
  v_patch record;
  v_definition text;
begin
  for v_patch in select * from (values
    ('crm.populate_coded_invoice_item()'::regprocedure, array[
      'or v_treatment.treatment_code is null or v_treatment.case_sheet_id is null',
      'linked clinical invoice line must be a completed coded treatment for this patient',
      $old$new.description := '[' || v_treatment.treatment_code || '] ' || v_treatment.treatment_name$old$
    ], array[
      'or v_treatment.case_sheet_id is null',
      'linked invoice lines require a completed entry for this patient at the billing center',
      $new$new.description := concat_ws(' ', '[' || v_treatment.treatment_code || ']', v_treatment.treatment_name)$new$
    ]),
    ('crm.create_cross_branch_invoice(uuid,uuid,uuid,date,text,text,numeric,numeric,text,text,text,jsonb)'::regprocedure, array[
      $old$  if exists(select 1 from jsonb_array_elements(p_items) e
    where e->>'treatment_id' is not null or e->>'treatment_type_id' is null) then
    raise exception 'Use treatments from the billing branch catalog only' using errcode='22023';
  end if;$old$
    ], array[
      $new$  -- Lock only records for this patient at the authorized billing center.
  -- The line trigger still rejects wrong-center, wrong-patient or unsigned rows.
  perform 1 from crm.treatments t where t.lead_id = p_lead_id and t.branch_id = p_branch_id
    and t.id in (select (e.value->>'treatment_id')::uuid from jsonb_array_elements(p_items) e(value)
      where e.value->>'treatment_id' is not null)
    order by t.id for update;$new$
    ]),
    ('crm.coded_invoice_items_subtotal(jsonb)'::regprocedure, array[
      $old$each invoice line requires a coded treatment or catalog treatment, quantity, and unit price$old$
    ], array[
      $new$each invoice line requires a case-sheet entry or catalog treatment, quantity, and unit price$new$
    ])
  ) as patches(rpc, anchors, replacements) loop
    v_definition := pg_get_functiondef(v_patch.rpc);
    for i in 1..cardinality(v_patch.anchors) loop
      if cardinality(string_to_array(v_definition, v_patch.anchors[i])) <> 2 then
        raise exception 'Unexpected invoice function definition: %', v_patch.rpc;
      end if;
      v_definition := replace(v_definition, v_patch.anchors[i], v_patch.replacements[i]);
    end loop;
    execute v_definition;
  end loop;
end
$migration$;
