import {first} from './core.mjs';
import {isShopAddress} from '../shared/shop-address.mjs';

// The deployment binds the entry to an immutable shop ID, independent of its address and display name.
export async function publishedEntry(env, shopId) {
  const row = await first(env, `SELECT s.slug FROM v2_shops s
    JOIN v2_publications p ON p.id=s.published_revision_id AND p.shop_id=s.id WHERE s.id=?`, shopId);
  if (!row) return null;
  if (!isShopAddress(row.slug)) throw Error('Invalid published catalogue address.');
  // A relative redirect keeps the storefront on the same host. Browsers carry the original fragment.
  return new Response(null, {status:302, headers:{location:'/v2/s/' + row.slug, 'cache-control':'no-store'}});
}
