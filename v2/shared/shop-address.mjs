/** Stable shop addresses are used in bookmarks, seller invitations and product enquiries. */
export const SHOP_ADDRESS_MIN = 3;
export const SHOP_ADDRESS_MAX = 64;
export const SHOP_ADDRESS_PATTERN = `[a-z0-9][a-z0-9\\x2d]{${SHOP_ADDRESS_MIN - 2},${SHOP_ADDRESS_MAX - 2}}[a-z0-9]`;
const address = new RegExp(`^${SHOP_ADDRESS_PATTERN}$`);

export function isShopAddress(value) {
    return typeof value === 'string' && address.test(value);
}

export function shopShellPath(pathname) {
    if (/^\/v2(?:\/seller)?\/?$/.test(pathname)) return true;
    const match = /^\/v2\/(?:s|seller)\/([^/]+)\/?$/.exec(pathname);
    return Boolean(match && isShopAddress(match[1]));
}
