-- One-time backfill (applied 2 Dec 2026 via the Supabase connector): 1,218 inspection photos
-- across 401 returns, already in storage, linked into return_photos.
insert into return_photos (return_id, stage, path, slot, uploaded_by, uploaded_at)
select r.id, 'inspection', o.name,
       nullif(regexp_replace(split_part(split_part(o.name,'/',3),'-',1),'\D','','g'),'')::smallint,
       null, o.created_at
from storage.objects o
join returns r on r.id::text = split_part(o.name,'/',2)
where o.bucket_id = 'rto-inspection' and o.name not like 'approval/%'
  and not exists (select 1 from return_photos p where p.path = o.name);
