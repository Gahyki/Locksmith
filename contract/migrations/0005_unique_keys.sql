-- One factor per user, one user per Google account, and one Google account per user.

create unique index "twoFactor_userId_key" on "twoFactor" ("userId");

create unique index "account_providerId_accountId_key" on "account" ("providerId", "accountId");

create unique index "account_userId_providerId_key" on "account" ("userId", "providerId");
