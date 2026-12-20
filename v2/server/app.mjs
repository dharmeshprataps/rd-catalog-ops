/** Independent v2 HTTP application, mounted beside the existing catalogue. */
import {json,fail,errorResponse,sameOrigin,readJson,strictObject,textField,first,run,uuid,nowIso} from './core.mjs';
import {handleAuthRequest,requireUser,requireMembership,resolveUser,createShop,listShops,onboardingDirectory} from './auth.mjs';
import {handleProductMerge} from './product-merges.mjs';
import {handleCatalog} from './catalog.mjs';
import {handleStorefront} from './storefront.mjs';
import {handleMedia} from './media.mjs';
import {handleJobs,handleOperator,requireOperator,insights,recordMetric,listSources} from './jobs.mjs';
import {migrateOwner,bootstrapPreview} from '../migrations/from-v1.mjs';
import {productFromSource,attachSourceToProduct,correctSourceProduct} from './source-products.mjs';
import {supplySourcePhoto} from './source-photos.mjs';
import {readOnboarding} from './onboarding.mjs';
import {isShopAddress} from '../shared/shop-address.mjs';

export async function handleV2(request,env={}){
 try{
  const path=new URL(request.url).pathname.replace(/^\/api\/v2\/?/,'').replace(/\/$/,'');
  if(path==='health'&&request.method==='GET')return json({application:'rd.ai catalogue',version:2,storage:!!env.DB&&!!env.BUCKET});
  if(path==='session'||path.startsWith('auth/'))return await handleAuthRequest(request,env);
  if(!env.DB?.prepare||!env.BUCKET)fail(503,'The catalogue is temporarily unavailable.','storage_unavailable');
  if(path==='operator/migrate-owner'&&request.method==='POST'){await requireOperator(request,env);return json(await migrateOwner(env,await readJson(request)),201);}
  if(path==='operator/bootstrap-preview'&&request.method==='POST'){await requireOperator(request,env);return json(await bootstrapPreview(env,await readJson(request)),201);}
  if(path.startsWith('operator/'))return await handleOperator(request,env,path.slice(9));
  if(!['GET','HEAD'].includes(request.method))sameOrigin(request);
  const media=/^media\/([^/]+)$/.exec(path);if(media)return await handleMedia(request,env,media[1],await resolveUser(request,env));
  const publicRoute=/^storefront\/([^/]+)(\/events)?$/.exec(path);
  if(path==='storefront'||path.startsWith('storefront/')){
   if(!publicRoute||!isShopAddress(publicRoute[1]))fail(404,'Shop not found.','not_found');
   if(publicRoute[2]&&request.method==='POST')return await recordMetric(request,env,publicRoute[1]);return await handleStorefront(request,env,publicRoute[1]);
  }
  const user=await requireUser(request,env);
  if(path==='shops/onboarding-directory'){
   if(request.method!=='GET')fail(405,'Use GET to read your shops.','method_not_allowed');
   return json(await onboardingDirectory(env,user.id,new URL(request.url).searchParams));
  }
  if(path==='shops'&&request.method==='GET')return json({shops:await listShops(env,user.id)});
  if(path==='shops'&&request.method==='POST')return json({shop:await createShop(env,user.id,await readJson(request))},201);
  const match=/^shops\/([^/]+)(?:\/(.*))?$/.exec(path);if(!match)fail(404,'This catalogue action is unavailable.','not_found');
  const shopId=match[1],tail=match[2]||'';await requireMembership(env,user.id,shopId);
  if(tail==='onboarding'){if(request.method!=='GET')fail(405,'Use GET to read your setup overview.','method_not_allowed');return json({onboarding:await readOnboarding(env,user,shopId)});}
  if(tail==='insights'&&request.method==='GET')return json(await insights(env,shopId,user.id));
  const source=/^sources\/([^/]+)\/(product|attach|correct|photo)$/.exec(tail);
  if(source&&request.method==='POST'){
   const handler={product:productFromSource,attach:attachSourceToProduct,correct:correctSourceProduct,photo:supplySourcePhoto}[source[2]];
   return await handler(request,env,user,shopId,source[1]);
  }
  if(tail==='sources'||tail==='imports'||tail.startsWith('imports/'))return await handleJobs(request,env,user,shopId,tail);
  if(tail==='product-merges'||tail==='product-merges/preview')return await handleProductMerge(request,env,user,shopId,tail.endsWith('/preview'));
  return await handleCatalog(request,env,user,shopId,tail);
 }catch(error){return errorResponse(error);}
}
