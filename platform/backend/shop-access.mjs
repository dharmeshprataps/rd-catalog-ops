/** Resolve the selected database shop independently of the seller's login method. */
import { createD1Repository } from './repository.mjs';
import { resolveSellerBootstrap } from './seller-bootstrap.mjs';
import { resolveSellerIdentity } from './seller-auth.mjs';
import { fail } from './catalog-commands.mjs';

const SLUG=/^[a-z0-9](?:[a-z0-9-]{1,62}[a-z0-9])$/;
export function selectedShopSlug(request){
  const value=request.headers.get('x-catalog-shop');
  if(value===null)return null;
  if(!SLUG.test(value))fail(400,'Use a valid shop address.');
  return value;
}
async function identity(request,env,options){
  return Object.hasOwn(options,'user')?options.user:resolveSellerIdentity(request,env,options);
}
async function ownerShop(request,env,repository,user){
  // Only genuine Sites identity may claim the legacy email-bound bootstrap.
  // A password account's email has not been verified and is never ownership proof.
  return user.method==='sites'?resolveSellerBootstrap(request,env,repository):repository.getShopByOwner(user.id);
}
async function memberShop(env,userId,slug){
  if(!env.DB?.prepare)return null;
  const sql=slug
    ?"SELECT s.* FROM shop_memberships m JOIN shops s ON s.id=m.shop_id WHERE m.user_id=? AND m.role='owner' AND s.slug=? LIMIT 1"
    :"SELECT s.* FROM shop_memberships m JOIN shops s ON s.id=m.shop_id WHERE m.user_id=? AND m.role='owner' ORDER BY m.created_at,s.slug,s.id LIMIT 1";
  return env.DB.prepare(sql).bind(...(slug?[userId,slug]:[userId])).first();
}
export async function listAccessibleShops(request,env={},repository=createD1Repository(env.DB),options={}){
  const user=await identity(request,env,options);if(!user)return[];
  const owned=await ownerShop(request,env,repository,user),shops=owned?[owned]:[];
  if(env.DB?.prepare){
    const members=(await env.DB.prepare("SELECT s.* FROM shop_memberships m JOIN shops s ON s.id=m.shop_id WHERE m.user_id=? AND m.role='owner' ORDER BY m.created_at,s.slug,s.id LIMIT 100").bind(user.id).all()).results||[];
    for(const shop of members)if(!shops.some(existing=>existing.id===shop.id))shops.push(shop);
  }
  return shops;
}
export async function resolveAccessibleShop(request,env={},repository=createD1Repository(env.DB),options={}){
  const slug=Object.hasOwn(options,'slug')?options.slug:selectedShopSlug(request);
  if(slug!==null&&slug!==undefined&&!SLUG.test(slug))fail(400,'Use a valid shop address.');
  const user=await identity(request,env,options);if(!user)return null;
  const owned=await ownerShop(request,env,repository,user);
  if(owned&&(!slug||owned.slug===slug))return owned;
  const member=await memberShop(env,user.id,slug);
  if(member)return member;
  if(slug)fail(404,'This shop is not available to your account.');
  return null;
}
export async function canAccessShop(request,env={},repository=createD1Repository(env.DB),shopId,options={}){
  const user=await identity(request,env,options);if(!user)return false;
  const owned=await ownerShop(request,env,repository,user);
  if(owned?.id===shopId)return true;
  if(!env.DB?.prepare)return false;
  return Boolean(await env.DB.prepare("SELECT shop_id FROM shop_memberships WHERE shop_id=? AND user_id=? AND role='owner'").bind(shopId,user.id).first());
}
