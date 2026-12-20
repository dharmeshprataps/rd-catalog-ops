/** One publication predicate shared by the seller checklist and publish command. */
export function hasPublishableProductDetails(title,readyPhotoCover) {
 return Boolean(String(title||'').trim() && readyPhotoCover);
}
export function assessPublicationReadiness(snapshot) {
 const shop=snapshot.shop||{},products=snapshot.products||[];
 const named=Boolean(String(shop.name||'').trim()),contact=/^[1-9]\d{7,14}$/.test(shop.whatsappNumber||'');
 const missingCovers=products.filter(product=>!hasPublishableProductDetails(product.title,(product.media||[]).some(asset=>asset.id===product.coverAssetId&&asset.kind==='photo'&&asset.validationStatus==='ready')));
 const invalidBranding=['logo','hero'].filter(kind=>shop[kind+'AssetId']&&!(shop[kind]?.id===shop[kind+'AssetId']&&shop[kind]?.kind==='photo'&&shop[kind]?.validationStatus==='ready'));
 const checks=[
  {id:'shop_name',label:'Shop name',complete:named,detail:named?'Your shop has a name.':'Give customers a name to recognise.',actions:[{view:'settings',field:'name',label:'Add shop name'}]},
  {id:'whatsapp',label:'WhatsApp contact',complete:contact,detail:contact?'Customers can open your product enquiry.':'Add your business number with its country code.',actions:[{view:'settings',field:'whatsappNumber',label:'Add WhatsApp number'}]},
  {id:'products',label:'Ready products',complete:products.length>0,detail:products.length?`${products.length} ${products.length===1?'product is':'products are'} ready for the website.`:'Add a product and mark it ready for your website.',actions:[{view:'collection',label:'Choose a ready product'}]},
  {id:'covers',label:'Product titles and photo covers',complete:missingCovers.length===0,detail:missingCovers.length?'Give each ready product a title and a ready photo cover.':products.length?'Every ready product has a usable photo cover.':'Covers will be checked when a product is ready.',actions:missingCovers.map(product=>({view:'collection',productId:product.id,label:`Edit ${product.title||'product'}`}))},
  {id:'branding',label:'Logo and hero image',complete:invalidBranding.length===0,detail:invalidBranding.length?'Replace or remove the unavailable branding image.':'Selected images are ready. A logo and hero image are optional.',actions:invalidBranding.map(kind=>({view:'website',field:'pick-'+kind,label:`Fix ${kind==='logo'?'logo':'hero image'}`}))},
 ];
 const blockers=[];
 if(!named||!contact)blockers.push({code:'missing_shop_details',message:'Add your shop name and WhatsApp number before publishing.'});
 if(!products.length)blockers.push({code:'no_active_products',message:'Mark at least one product as active before publishing.'});
 for(const product of missingCovers)blockers.push({code:'missing_cover',message:`Choose a ready photo cover for ${product.title||'each active product'}.`});
 if(invalidBranding.length)blockers.push({code:'invalid_branding',message:'Replace the unavailable branding image before publishing.'});
 return{ready:blockers.length===0,checks,blockers,activeProductCount:products.length};
}
