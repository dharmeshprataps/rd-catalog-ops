import { escape } from './dom.mjs';
const app = document.getElementById('app');
try {
    if (/^\/v2\/s\/[^/]+\/?$/.test(location.pathname)) {
        const { startStorefront } = await import('./storefront.mjs');
        await startStorefront(app);
    }
    else {
        const { startSeller } = await import('./seller.mjs');
        await startSeller(app);
    }
}
catch (error) {
    app.innerHTML = `<main id="main" class="initial-state"><h1>We couldn’t open this page.</h1><p>${escape(error.message)}</p><a class="button primary" href="${location.pathname.startsWith('/v2/s/') ? escape(location.pathname) : '/v2/seller'}">Try again</a></main>`;
}
