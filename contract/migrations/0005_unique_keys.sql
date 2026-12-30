-- One factor per user, one user per Google account, and one Google account per user. The first and the
-- third cover the plain userId indexes 0001 made, so those go.

create unique index "twoFactor_userId_key" on "twoFactor" ("userId");

create unique index "account_providerId_accountId_key" on "account" ("providerId", "accountId");

create unique index "account_userId_providerId_key" on "account" ("userId", "providerId");

drop index "twoFactor_userId_idx";

drop index "account_userId_idx";
