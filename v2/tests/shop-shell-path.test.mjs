import test from 'node:test';
import assert from 'node:assert/strict';
import {isShopAddress, SHOP_ADDRESS_PATTERN, shopShellPath} from '../shared/shop-address.mjs';

test('seller and shopper shells accept the exact same saved addresses as the HTML form', () => {
    const form = new RegExp(`^(?:${SHOP_ADDRESS_PATTERN})$`, 'v');
    for (const slug of ['a-b', '123', 'a--b', 'a---b', 'x'.repeat(60), 'a' + '-'.repeat(62) + '9']) {
        assert.ok(isShopAddress(slug));
        assert.ok(form.test(slug));
        for (const page of ['seller', 's']) {
            const link = new URL(`https://example.test/v2/${page}/${slug}/?product=one#detail`);
            assert.ok(shopShellPath(link.pathname), link.pathname);
        }
    }
    for (const slug of ['a', 'ab', 'x'.repeat(65), '-abc', 'abc-', 'A-B', 'a.b', 'a_b', 'abc\n', 'हिन्दी', 'ab cd']) {
        assert.equal(isShopAddress(slug), false);
        assert.equal(form.test(slug), false);
        assert.equal(shopShellPath('/v2/s/' + slug), false);
        assert.equal(shopShellPath('/v2/seller/' + slug), false);
    }
    for (const value of [null, undefined, 123, ['abc']]) assert.equal(isShopAddress(value), false);
});

test('only shop pages and the generic seller entry use the application shell', () => {
    for (const entry of ['/v2', '/v2/', '/v2/seller', '/v2/seller/']) assert.ok(shopShellPath(entry));
    for (const path of ['/v2/s', '/v2/s/', '/v2/s//', '/v2/seller//', '/v2/s/a/b', '/v2/s/a%2Fb', '/v2/other', '/v2/shared/shop-address.mjs']) {
        assert.equal(shopShellPath(path), false, path);
    }
});
