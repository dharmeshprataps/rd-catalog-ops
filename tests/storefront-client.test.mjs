import test from 'node:test';
import assert from 'node:assert/strict';
import { validateStorefront, readStorefrontResponse, StorefrontContractError, STOREFRONT_LIMITS } from '../preview/contract.js';

const media = '/api/platform/media/12345678-1234-4234-8234-123456789abc';
const expected = { mode: 'shop', slug: 'sample-shop' };
const design = { category: 'Dress', colour: 'Pink', silhouette: '', neckline: '', sleeves: '', embroidery: '', motifPlacement: '', hem: '', dupattas: '', uncertainties: [] };
function fixture(mode = 'shop') {
  return {
    schemaVersion: 1, mode,
    shop: { slug: mode === 'shop' ? 'sample-shop' : 'demo', name: 'The store', instagramHandle: 'sample', description: '', whatsappNumber: '' },
    products: [{ id: '12345678-1234-4234-8234-123456789def', title: 'A dress', description: '', price: '', sizes: '', fabric: '', work: '', availability: '', design: structuredClone(design), photos: [mode === 'shop' ? { url: media } : { filename: 'dress.jpg' }], reels: [mode === 'shop' ? { url: 'https://www.instagram.com/reel/AbC_123/', mediaUrl: media, mixedProducts: false } : { url: 'https://www.instagram.com/reel/AbC_123/', filename: 'dress.mp4', mixedProducts: false }] }],
    capabilities: { tryOn: { available: mode === 'shop', reason: 'Ready', requiresSignIn: true, maxPhotoBytes: 8 * 1024 * 1024 } },
  };
}
const rejects = value => assert.throws(() => validateStorefront(value, expected), StorefrontContractError);

test('the read model accepts fixed shop and read-only demo data without a DOM', () => {
  const shop = fixture();
  assert.equal(validateStorefront(shop, expected), shop);
  const demo = fixture('demo');
  assert.equal(validateStorefront(demo, { mode: 'demo' }), demo);
  shop.products[0].title = '<script>alert(1)</script>';
  assert.equal(validateStorefront(shop, expected).products[0].title, '<script>alert(1)</script>', 'text stays text for the fixed frontend renderer');
});

test('URL mode, shop identity and schema version cannot be switched by the server', () => {
  const version = fixture(); version.schemaVersion = 2; rejects(version);
  const mode = fixture(); mode.mode = 'demo'; rejects(mode);
  const slug = fixture(); slug.shop.slug = 'other-shop'; rejects(slug);
  const demo = fixture('demo'); demo.capabilities.tryOn.available = true;
  assert.throws(() => validateStorefront(demo, { mode: 'demo' }), StorefrontContractError);
});

test('unknown fields and server-supplied layout, code or navigation fail closed', () => {
  for (const key of ['html', 'css', 'blocks', 'components', 'script', 'navigation', 'notice']) {
    const value = fixture(); value[key] = 'untrusted'; rejects(value);
  }
  for (const [target, key] of [['shop', 'theme'], ['capabilities', 'layout']]) {
    const value = fixture(); value[target][key] = {}; rejects(value);
  }
  const product = fixture(); product.products[0].component = 'CustomCard'; rejects(product);
  const nested = fixture(); nested.products[0].design.html = '<div>custom</div>'; rejects(nested);
  const capability = fixture(); capability.capabilities.tryOn.endpoint = '/custom-generator'; rejects(capability);
  const missing = fixture(); delete missing.products[0].fabric; rejects(missing);
});

test('types, bounded text, booleans and unique product identities are enforced', () => {
  for (const [key, value] of [['title', 1], ['description', {}], ['price', null], ['sizes', []], ['fabric', false]]) {
    const data = fixture(); data.products[0][key] = value; rejects(data);
  }
  const long = fixture(); long.products[0].description = 'a'.repeat(4001); rejects(long);
  const control = fixture(); control.shop.name = 'name\u0000hidden'; rejects(control);
  const uncertainty = fixture(); uncertainty.products[0].design.uncertainties = ['fine', {}]; rejects(uncertainty);
  const flag = fixture(); flag.capabilities.tryOn.available = 'true'; rejects(flag);
  const upload = fixture(); upload.capabilities.tryOn.maxPhotoBytes = 8 * 1024 * 1024 + 1; rejects(upload);
  const phone = fixture(); phone.shop.whatsappNumber = 'tel:+919876543210'; rejects(phone);
  const duplicate = fixture(); duplicate.products.push(structuredClone(duplicate.products[0])); rejects(duplicate);
});

test('shop media is restricted to same-origin published UUID media paths', () => {
  for (const url of ['https://outside.example/image.png', '//outside.example/image.png', '/private/photo.png', '/api/platform/media/../secret', `${media}?private=1`, `${media}#fragment`, '/api/platform/media/not-a-uuid']) {
    const data = fixture(); data.products[0].photos[0].url = url; rejects(data);
    const reel = fixture(); reel.products[0].reels[0].mediaUrl = url; rejects(reel);
  }
  const filename = fixture(); filename.products[0].photos = [{ filename: 'private.jpg' }]; rejects(filename);
  const external = fixture(); external.products[0].reels[0].url = 'https://www.instagram.com.evil.example/reel/AbC/'; rejects(external);
  const query = fixture(); query.products[0].reels[0].url = 'https://www.instagram.com/reel/AbC/?redirect=1'; rejects(query);
  const noSource = fixture(); noSource.products[0].reels = [{ mixedProducts: false }]; rejects(noSource);
});

test('demo media keeps safe filenames and cannot point at private paths', () => {
  for (const filename of ['../photo.jpg', '/private/photo.jpg', 'folder/photo.jpg', 'folder\\photo.jpg', 'page.html', '']) {
    const data = fixture('demo'); data.products[0].photos[0].filename = filename;
    assert.throws(() => validateStorefront(data, { mode: 'demo' }), StorefrontContractError);
  }
  const video = fixture('demo'); video.products[0].reels[0].filename = '../private.mp4';
  assert.throws(() => validateStorefront(video, { mode: 'demo' }), StorefrontContractError);
});

const previewToken='a1'.repeat(32);
const previewExpected={mode:'preview',previewToken};
const previewMedia=`/api/storefront/v1/previews/${previewToken}/media/12345678-1234-4234-8234-123456789abc`;
function previewFixture(){
  const value=fixture();
  value.mode='preview';value.shop.slug='outreach-sample';value.capabilities.tryOn.available=false;
  value.products[0].photos=[{url:previewMedia}];
  value.products[0].reels=[{mediaUrl:previewMedia,url:'https://www.instagram.com/reel/AbC_123/',mixedProducts:false}];
  return value;
}

test('prepared previews require the URL-selected mode and an exact same-preview media scope',()=>{
  const value=previewFixture();
  assert.equal(validateStorefront(value,previewExpected),value);
  for(const previewToken of ['', 'x'.repeat(64), 'A1'.repeat(32), 'a'.repeat(63)])assert.throws(()=>validateStorefront(value,{mode:'preview',previewToken}),StorefrontContractError);
  assert.throws(()=>validateStorefront(value,{mode:'demo'}),StorefrontContractError);
  for(const path of [media, previewMedia.replace('a1','b2'),previewMedia.toUpperCase(),`${previewMedia}?token=other`,`${previewMedia}#fragment`,`https://other.example${previewMedia}`,'/api/storefront/v1/previews/../private/media/12345678-1234-4234-8234-123456789abc']){
    const photo=previewFixture();photo.products[0].photos[0].url=path;
    assert.throws(()=>validateStorefront(photo,previewExpected),StorefrontContractError);
    const reel=previewFixture();reel.products[0].reels[0].mediaUrl=path;
    assert.throws(()=>validateStorefront(reel,previewExpected),StorefrontContractError);
  }
  const filename=previewFixture();filename.products[0].photos=[{filename:'private.jpg'}];
  assert.throws(()=>validateStorefront(filename,previewExpected),StorefrontContractError);
});

test('prepared previews cannot enable contacts, try-on, unconfirmed commerce or extra behavior',()=>{
  const contact=previewFixture();contact.shop.whatsappNumber='919876543210';
  assert.throws(()=>validateStorefront(contact,previewExpected),StorefrontContractError);
  const tryon=previewFixture();tryon.capabilities.tryOn.available=true;
  assert.throws(()=>validateStorefront(tryon,previewExpected),StorefrontContractError);
  for(const key of ['price','sizes','fabric','work','availability']){
    const value=previewFixture();value.products[0][key]='Unverified commercial claim';
    assert.throws(()=>validateStorefront(value,previewExpected),StorefrontContractError);
  }
  const markup=previewFixture();markup.html='<script>custom</script>';
  assert.throws(()=>validateStorefront(markup,previewExpected),StorefrontContractError);
  const empty=previewFixture();empty.products=[];empty.shop.description='The import is queued.';
  assert.equal(validateStorefront(empty,previewExpected),empty,'an in-progress preview may be empty without pretending to be complete');
});

test('resource caps accept 500 products and reject excess products or media references', () => {
  const data = fixture();
  data.products = Array.from({ length: STOREFRONT_LIMITS.products }, (_, index) => ({ ...structuredClone(data.products[0]), id: `product-${index}` }));
  assert.equal(validateStorefront(data, expected).products.length, 500);
  data.products.push({ ...structuredClone(data.products[0]), id: 'overflow' }); rejects(data);
  const photos = fixture(); photos.products[0].photos = Array.from({ length: 25 }, () => ({ url: media })); rejects(photos);
  const reels = fixture(); reels.products[0].reels = Array.from({ length: 13 }, () => ({ mediaUrl: media, mixedProducts: false })); rejects(reels);
  const total = fixture(); total.products = Array.from({ length: 500 }, (_, index) => ({ ...structuredClone(total.products[0]), id: `product-${index}`, photos: Array.from({ length: 24 }, () => ({ url: media })), reels: Array.from({length:12}, () => ({mediaUrl:media,mixedProducts:false})) }));
  assert.equal(validateStorefront(total, expected).products.length, 500);
  total.products[0].reels.push({mediaUrl:media,mixedProducts:false}); rejects(total);
});

test('bounded JSON reader rejects HTML, malformed data and declared or streamed oversized responses', async () => {
  const good = await readStorefrontResponse(Response.json(fixture()), expected);
  assert.equal(good.schemaVersion, 1);
  await assert.rejects(readStorefrontResponse(new Response('<div>layout</div>', { headers: { 'content-type': 'text/html' } }), expected), StorefrontContractError);
  await assert.rejects(readStorefrontResponse(new Response('{broken', { headers: { 'content-type': 'application/json' } }), expected), StorefrontContractError);
  await assert.rejects(readStorefrontResponse(new Response('{}', { headers: { 'content-type': 'application/json', 'content-length': String(STOREFRONT_LIMITS.responseBytes + 1) } }), expected), StorefrontContractError);
  let cancelled = false;
  const stream = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(STOREFRONT_LIMITS.responseBytes)); controller.enqueue(new Uint8Array(1)); }, cancel() { cancelled = true; } });
  await assert.rejects(readStorefrontResponse(new Response(stream, { headers: { 'content-type': 'application/json' } }), expected), StorefrontContractError);
  assert.equal(cancelled, true);
});
