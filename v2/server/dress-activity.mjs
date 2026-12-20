import {first, fail} from './core.mjs';

/** One read fixes the reporting interval, membership, current publication and event totals together. */
export async function dressActivity(env, shopId, accountId, now = Date.now()) {
 const end = new Date(now).toISOString();
 const start = new Date(now - 30 * 86400000).toISOString();
 const row = await first(env, `WITH activity AS MATERIALIZED (
   SELECT product_id,
     SUM(type='page_view') AS visits,
     SUM(type='product_view') AS opens,
     SUM(type='whatsapp_click') AS taps,
     SUM(type='reel_play') AS plays,
     MAX(CASE WHEN type IN ('product_view','whatsapp_click','reel_play')
         THEN created_at || '|' || publication_id END) AS last_event
   FROM v2_metric_events
   WHERE shop_id=? AND created_at>=? AND created_at<=?
   GROUP BY product_id
 ), ranked AS (
   SELECT product_id,opens,taps,plays,substr(last_event,instr(last_event,'|')+1) AS publication_id
   FROM activity WHERE product_id IS NOT NULL AND opens+taps+plays>0
   ORDER BY taps DESC,opens DESC,product_id LIMIT 5
 ), live_revision AS (
   SELECT s.published_revision_id, CASE WHEN json_valid(p.snapshot_json) THEN
     CASE WHEN json_type(p.snapshot_json,'$.products')='array' THEN p.snapshot_json END END AS snapshot
   FROM v2_shops s LEFT JOIN v2_publications p ON p.id=s.published_revision_id AND p.shop_id=s.id
   WHERE s.id=?
 ), live_rows AS (
   SELECT CASE WHEN j.type='object' THEN
     CASE WHEN json_type(j.value,'$.id')='text' THEN json_extract(j.value,'$.id') END END AS id,
     CASE WHEN j.type='object' THEN
     CASE WHEN json_type(j.value,'$.title')='text' THEN NULLIF(trim(json_extract(j.value,'$.title')),'') END END AS title
   FROM live_revision l,json_each(l.snapshot,'$.products') j
 ), live_items AS MATERIALIZED (
   SELECT id, CASE WHEN COUNT(DISTINCT title)=1 THEN MAX(title) END AS title
   FROM live_rows GROUP BY id
 ), named AS (
   SELECT r.*, l.title AS live_title,
     CASE WHEN l.id IS NOT NULL THEN 'true'
          WHEN current.published_revision_id IS NOT NULL AND
            (current.snapshot IS NULL OR EXISTS(SELECT 1 FROM live_items WHERE id IS NULL)) THEN 'null'
          ELSE 'false' END AS published,
     (SELECT CASE WHEN json_type(j.value,'$.title')='text' THEN NULLIF(trim(json_extract(j.value,'$.title')),'') END
      FROM json_each(CASE WHEN json_valid(recorded.snapshot_json) THEN
        CASE WHEN json_type(recorded.snapshot_json,'$.products')='array' THEN recorded.snapshot_json END END,'$.products') j
      WHERE CASE WHEN j.type='object' THEN json_extract(j.value,'$.id') END=r.product_id LIMIT 1) AS recorded_title
   FROM ranked r CROSS JOIN live_revision current LEFT JOIN live_items l ON l.id=r.product_id
   LEFT JOIN v2_publications recorded ON recorded.id=r.publication_id AND recorded.shop_id=?
   ORDER BY r.taps DESC,r.opens DESC,r.product_id
 )
 SELECT (SELECT json_object('visits',COALESCE(SUM(visits),0),'productOpens',COALESCE(SUM(opens),0),
       'whatsappTaps',COALESCE(SUM(taps),0),'reelPlays',COALESCE(SUM(plays),0)) FROM activity) AS summary,
   (SELECT json_group_array(json_object('productId',product_id,
     'title',COALESCE(live_title,recorded_title,'Dress title unavailable'),
     'published',json(published),
     'productOpens',opens,'whatsappTaps',taps,'reelPlays',plays)) FROM named) AS dresses
 FROM v2_memberships WHERE shop_id=? AND account_id=?`,shopId,start,end,shopId,shopId,shopId,accountId);
 if (!row) fail(404,'This shop is not available to your account.','shop_not_found');
 return {summary:JSON.parse(row.summary),topDresses:JSON.parse(row.dresses)};
}
