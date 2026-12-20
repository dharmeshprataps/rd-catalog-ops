import {shopApi} from './api.mjs';
import {escape} from './dom.mjs';

const dressMetrics = [
    ['whatsappTaps', 'WhatsApp taps'],
    ['productOpens', 'Product opens'],
    ['reelPlays', 'Reel plays']
];
const summaryMetrics = [['visits', 'Visits'], ...dressMetrics.slice(1), dressMetrics[0]];
const count = value => Number.isSafeInteger(value) && value >= 0 ? String(value) : '—';

function dressRow(dress) {
    const counts = dressMetrics.map(([key,label]) => `<div><dt>${label}</dt><dd data-metric="${key}">${count(dress[key])}</dd></div>`).join('');
    let publicationLabel = '';
    if (dress.published === false) publicationLabel = 'Previously published';
    if (dress.published == null) publicationLabel = 'Current publication status unavailable';
    return `<li data-dress-insight="${escape(dress.productId)}"><strong>${escape(dress.title)}</strong>
        ${publicationLabel ? '<span class="helper">' + publicationLabel + '</span>' : ''}
        <dl>${counts}</dl></li>`;
}

export function mountDressInsights(panel, shopId) {
    const controller = new AbortController();
    panel.innerHTML = `<h2>Website insights</h2><p class="helper">Last 30 days</p>
        <div class="insights-grid"></div>
        <section id="dress-insights" aria-labelledby="dress-insights-title"><h3 id="dress-insights-title">Dress activity</h3>
        <div data-dress-results aria-live="polite"></div></section>
        <p class="helper">A WhatsApp tap records an attempt to open the chat. Sending a message or making a purchase is a separate action.</p>`;
    const summary = panel.querySelector('.insights-grid');
    const results = panel.querySelector('[data-dress-results]');
    const renderTotals = values => {
        summary.innerHTML = summaryMetrics.map(([key,label]) => `<div><strong>${count(values?.[key])}</strong><span>${label}</span></div>`).join('');
    };
    async function refresh() {
        results.textContent = 'Loading dress activity…';
        try {
            const data = await shopApi({id:shopId}, 'insights', {signal:controller.signal});
            if (controller.signal.aborted || !panel.isConnected) return;
            renderTotals(data.summary);
            if (!Array.isArray(data.topDresses)) throw Error('Missing dress activity');
            results.innerHTML = data.topDresses.length
                ? '<p class="helper">Up to five dresses, ordered by WhatsApp taps, then product opens.</p><ol>' + data.topDresses.map(dressRow).join('') + '</ol>'
                : '<p>No dress activity recorded in the last 30 days.</p>';
        } catch {
            if (controller.signal.aborted || !panel.isConnected) return;
            results.innerHTML = '<p role="alert">Dress activity is unavailable.</p><button class="quiet-link" type="button">Retry insights</button>';
            results.querySelector('button').onclick = refresh;
        }
    }
    renderTotals(null);
    refresh();
    return () => controller.abort();
}
