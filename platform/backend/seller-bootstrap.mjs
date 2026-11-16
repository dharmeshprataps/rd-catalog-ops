/** Operator-provisioned private shops are assigned only after real Sites sign-in. */
import { createD1Repository } from './repository.mjs';
import { fail, plain, strictObject } from './catalog-commands.mjs';

const SLUG=/^[a-z0-9](?:[a-z0-9-]{1,62}[a-z0-9])$/;
const stamp=now=>new Date(now?.()??Date.now()).toISOString();
const digest=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),byte=>byte.toString(16).padStart(2,'0')).join('');
function normalizedEmail(value){
  if(typeof value!=='string')return null;const email=value.trim().toLowerCase();
  if(email.length>254||!/^[-a-z0-9.!#$%&'*+/=?^_`{|}~]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/.test(email))return null;
  return email;
}
const approved=(env,slug)=>String(env.INSTAGRAM_ALLOWED_SHOPS??'').split(',').map(value=>value.trim()).filter(Boolean).includes(slug);
const shopView=shop=>({id:shop.id,name:shop.name,slug:shop.slug,instagramHandle:shop.instagram_handle,whatsappNumber:shop.whatsapp_number,description:shop.description});
const first=(db,sql,...values)=>db.prepare(sql).bind(...values).first();

/** Call only from the existing authenticated operator bridge; no browser route exposes this. */
export async function provisionSeller({env={},data,now}={}){
  strictObject(data,['ownerEmail','name','slug','instagramHandle']);
  const email=normalizedEmail(data.ownerEmail);if(!email)fail(400,'A valid seller account email is required.');
  const name=plain(data.name,'name',100,{empty:false}),slug=plain(data.slug,'slug',64,{empty:false}),instagramHandle=plain(data.instagramHandle,'instagramHandle',30,{empty:false});
  if(!SLUG.test(slug)||!/^[A-Za-z0-9._]{1,30}$/.test(instagramHandle))fail(400,'Use a valid shop address and Instagram handle.');
  if(!approved(env,slug))fail(403,'This shop has not been approved for Instagram imports.');
  if(!env.DB?.prepare||!env.DB?.batch)fail(503,'Seller storage is unavailable.');
  const db=env.DB,emailHash=await digest(email),configHash=await digest(JSON.stringify({emailHash,name,slug,instagramHandle}));
  let receipt=await first(db,'SELECT b.*,s.name,s.slug,s.instagram_handle,s.whatsapp_number,s.description FROM seller_bootstraps b JOIN shops s ON s.id=b.shop_id WHERE b.owner_email_hash=?',emailHash);
  if(receipt){if(receipt.config_hash!==configHash)fail(409,'This seller already has a different prepared shop.');return {shop:shopView({...receipt,id:receipt.shop_id}),pending:receipt.claimed_user_id===null};}
  const id=crypto.randomUUID(),placeholder=`pending-bootstrap:${crypto.randomUUID()}`,date=stamp(now);
  // Conditional writes share one transaction; retries cannot leave orphan shops.
  await db.batch([
    db.prepare('INSERT INTO shops (id,owner_user_id,slug,name,instagram_handle,whatsapp_number,description,created_at,updated_at) SELECT ?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM seller_bootstraps WHERE owner_email_hash=?) AND NOT EXISTS(SELECT 1 FROM shops WHERE slug=?)').bind(id,placeholder,slug,name,instagramHandle,'','',date,date,emailHash,slug),
    db.prepare('INSERT INTO seller_bootstraps (shop_id,owner_email_hash,placeholder_owner_id,config_hash,created_at) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM shops WHERE id=? AND owner_user_id=?)').bind(id,emailHash,placeholder,configHash,date,id,placeholder)
  ]);
  receipt=await first(db,'SELECT b.*,s.name,s.slug,s.instagram_handle,s.whatsapp_number,s.description FROM seller_bootstraps b JOIN shops s ON s.id=b.shop_id WHERE b.owner_email_hash=?',emailHash);
  if(!receipt||receipt.config_hash!==configHash)fail(409,'This shop address or seller is already assigned.');
  return {shop:shopView({...receipt,id:receipt.shop_id}),pending:receipt.claimed_user_id===null};
}

/** Sites supplies identity headers; email is used once to claim a prepared shop. */
export async function resolveSellerBootstrap(request,env={},repository){
  const userId=request.headers.get('oai-authenticated-user-id');
  if(!userId||userId.length>256||/[\u0000-\u001f\u007f]/.test(userId)||userId.startsWith('pending-bootstrap:'))return null;
  repository??=createD1Repository(env.DB);
  const existing=await repository.getShopByOwner(userId);if(existing)return existing;
  const email=normalizedEmail(request.headers.get('oai-authenticated-user-email'));
  if(!email||!env.DB?.prepare||!env.DB?.batch)return null;
  const emailHash=await digest(email),db=env.DB,date=stamp();
  const pending=await first(db,'SELECT b.shop_id FROM seller_bootstraps b JOIN shops s ON s.id=b.shop_id WHERE b.owner_email_hash=? AND b.claimed_user_id IS NULL AND s.owner_user_id=b.placeholder_owner_id',emailHash);
  if(!pending)return null;
  // Placeholder and existing-owner predicates fence competing first sign-ins.
  await db.batch([
    db.prepare('UPDATE shops SET owner_user_id=?,updated_at=? WHERE id IN (SELECT shop_id FROM seller_bootstraps WHERE owner_email_hash=? AND claimed_user_id IS NULL AND placeholder_owner_id=shops.owner_user_id) AND NOT EXISTS(SELECT 1 FROM shops WHERE owner_user_id=?)').bind(userId,date,emailHash,userId),
    db.prepare('UPDATE seller_bootstraps SET claimed_user_id=?,claimed_at=? WHERE owner_email_hash=? AND claimed_user_id IS NULL AND EXISTS(SELECT 1 FROM shops WHERE id=seller_bootstraps.shop_id AND owner_user_id=?)').bind(userId,date,emailHash,userId)
  ]);
  return repository.getShopByOwner(userId);
}
