-- The language a tracking link opens in (app/t), chosen when sharing it
-- (Board -> Share tracking): English or French. Null for links made before
-- the choice existed: the page then follows the link's ?lang= or the
-- visitor's browser, as before. The visitor can still switch on the page.
alter table public.trip_links
  add column lang text check (lang is null or lang in ('en', 'fr'));
