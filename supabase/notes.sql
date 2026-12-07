-- CubePlanner: notes on a product.
-- Run once in the Supabase SQL editor, after schema.sql (safe to run
-- again). Until it is run, a product's notes are kept only in the
-- browser they were typed into; afterwards the whole business shares
-- them.
--
-- Who may do what is unchanged: the notes are part of the product, so
-- a member of its business may read and change them, and nobody else.

alter table public.products
  add column if not exists notes text
  check (notes is null or char_length(notes) <= 2000);

comment on column public.products.notes is
  'Anything worth knowing about the product, in the business''s own words. Up to 2,000 characters.';
