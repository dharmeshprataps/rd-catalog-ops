import {toast} from './dom.mjs';

/** Only the saved membership projection grants editing; absent roles fail closed. */
export const canEditShop = context => ['owner', 'editor'].includes(context?.shop?.membershipRole);
export const readOnlyNotice = '<p class="soft-note" data-read-only-notice>You have read-only access. You can review saved content and previews. An owner or editor can make changes.</p>';

/** Recheck the membership before opening an editor or sending a write. */
export async function requireShopEdit(context) {
    const shopId = context.shop?.id;
    if (!shopId) return false;
    try {
        const current = await context.refreshShop();
        if (current === false || context.shop?.id !== shopId) return false;
        if (canEditShop(context)) return true;
        await context.refresh();
        toast('Your access is read-only. An owner or editor can make changes.');
    } catch (error) {
        if (context.shop?.id === shopId && error.status !== 401) toast('Your access could not be checked. Try again before making changes.');
    }
    return false;
}
