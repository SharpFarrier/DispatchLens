-- Returns test: Users toggle + order counts for the return rate (applied 5 Dec 2026 via Supabase)
alter table public.dispatch_user_access
  add column if not exists can_returns_test boolean not null default false;

create or replace function public.returns_order_counts(p_from date)
returns table (m text, plat text, sku text, n bigint)
language sql stable
as $$
  select to_char(order_date, 'YYYY-MM'),
         case when order_id ~ '^OD' then 'Flipkart'
              when order_id ~ '^\d{3}-\d{7}-\d{7}$' then 'Amazon'
              else 'Website' end,
         sku,
         count(distinct order_id)
  from public.dispatch_orders
  where is_dispatched and order_date >= p_from
  group by 1, 2, 3
$$;
grant execute on function public.returns_order_counts(date) to authenticated;
