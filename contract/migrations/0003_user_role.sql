-- Account roles, and which role each sign-in log row is for. The role list and the one-owner index
-- come from the site's config: `locksmith migrate` writes "user_role_check" and "user_one_owner_idx"
-- after the files, so the empty default fails closed under that check.

alter table "user" add column "role" text not null default '';

alter table "authEvent" add column "account" text;
