-- Lets a pasted announcement remember the link it came from. Safe to run more than once.
alter table source_changes add column if not exists origin_url text;
