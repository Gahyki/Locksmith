-- The last TOTP time step accepted for this account, so a code works once.
alter table "twoFactor" add column "lastAcceptedStep" bigint;
