-- The site row: one per database. "secretCheck" tells whether a shell's secret is the site's.

create table "locksmithSite" ("id" integer not null primary key check ("id" = 1), "secretCheck" text not null, "siteName" text not null, "createdAt" timestamptz default CURRENT_TIMESTAMP not null);
