begin;

-- Keep legacy application claims mandatory, with the same workspace on each
-- row of the claim, application-link, and agreement chain.
alter table private.rental_agreements
  add constraint rental_agreements_workspace_identity unique (organization_id,id);

alter table private.rental_agreement_application_links
  add constraint rental_agreement_application_links_workspace_identity unique (organization_id,agreement_id),
  add constraint rental_agreement_application_links_workspace_fk
    foreign key (organization_id,agreement_id)
    references private.rental_agreements(organization_id,id) on delete restrict not valid;

alter table private.rental_agreement_signer_claims
  add constraint rental_agreement_signer_claims_workspace_fk
    foreign key (organization_id,agreement_id)
    references private.rental_agreement_application_links(organization_id,agreement_id) on delete restrict not valid;

-- Reject inconsistent historical bindings without choosing a replacement.
alter table private.rental_agreement_application_links
  validate constraint rental_agreement_application_links_workspace_fk;
alter table private.rental_agreement_signer_claims
  validate constraint rental_agreement_signer_claims_workspace_fk;

alter table private.rental_agreement_signer_claims
  drop constraint rental_agreement_signer_claims_agreement_id_fkey;
alter table private.rental_agreement_application_links
  drop constraint rental_agreement_application_links_agreement_id_fkey;

commit;
