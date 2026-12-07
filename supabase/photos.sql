-- CubePlanner: carton photos.
-- Run once in the Supabase SQL editor, after schema.sql (safe to run
-- again). Until it is run the website draws every product as a plain
-- coloured carton, and the iPhone app sends no photos.
--
-- The iPhone app photographs a carton's top, side and end as it
-- measures it. With this installed it sends a small copy of each
-- (about 320 pixels on the long edge) with the carton, and the website
-- draws the product's carton from them.
--
-- They are kept in a table of their own, one row per product, so the
-- list of products stays quick to load. A product's photos are removed
-- with the product.
--
-- Who may do what: a member of the product's business may see, add and
-- replace its photos. Nobody else can see or touch them.

create table if not exists public.product_photos (
  product_id  uuid primary key references public.products (id) on delete cascade,
  -- JPEG pictures as base64 text. The top's width runs along the
  -- carton's length; the side is length by height, the end width by
  -- height. Any of them may be missing.
  top_jpeg    text check (top_jpeg  is null or char_length(top_jpeg)  <= 200000),
  side_jpeg   text check (side_jpeg is null or char_length(side_jpeg) <= 200000),
  end_jpeg    text check (end_jpeg  is null or char_length(end_jpeg)  <= 200000),
  updated_at  timestamptz not null default now()
);

-- The business a product belongs to. "security definer" so the
-- policies below can ask it whatever the caller may read of products.
create or replace function public.product_business(product uuid)
returns uuid language sql stable security definer set search_path = public as $$
  select p.business_id from public.products p where p.id = product;
$$;

drop trigger if exists product_photos_touch on public.product_photos;
create trigger product_photos_touch before update on public.product_photos for each row execute function public.touch_updated_at();

alter table public.product_photos enable row level security;

drop policy if exists product_photos_read   on public.product_photos;
drop policy if exists product_photos_add    on public.product_photos;
drop policy if exists product_photos_change on public.product_photos;
create policy product_photos_read   on public.product_photos for select to authenticated
  using (public.is_member(public.product_business(product_id)));
create policy product_photos_add    on public.product_photos for insert to authenticated
  with check (public.is_member(public.product_business(product_id)));
create policy product_photos_change on public.product_photos for update to authenticated
  using (public.is_member(public.product_business(product_id)))
  with check (public.is_member(public.product_business(product_id)));

revoke all on public.product_photos from anon;
revoke all on public.product_photos from authenticated;
grant select, insert, update on public.product_photos to authenticated;

revoke all on function public.product_business(uuid) from public, anon;
grant execute on function public.product_business(uuid) to authenticated;
