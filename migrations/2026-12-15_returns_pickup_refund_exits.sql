-- Returns › Pickup and Refund steps: the two "ways off the list", each recording who, when and why.
-- Additive only (new nullable columns). No existing rows or values change.
--
-- Pickup › "Close with a reason": sets the existing closed_untracked_at, plus these two.
-- Refund › "No refund":           sets refund_status = 'not_needed', plus these three.

alter table public.returns
  add column if not exists closed_reason    text,
  add column if not exists closed_by        text,
  add column if not exists no_refund_reason text,
  add column if not exists no_refund_by     text,
  add column if not exists no_refund_at     timestamptz;
