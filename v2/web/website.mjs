import { shopApi } from './api.mjs';
import { $, $$, escape, icon, assetUrl, setError, toast, buttonBusy, date } from './dom.mjs';
import { openMediaPicker } from './products.mjs';
import { renderStorefront } from './storefront.mjs';
import { canEditShop, requireShopEdit, readOnlyNotice } from './permissions.mjs';
import { mountPublicationChanges } from './publication-changes.mjs';
import { mountPublicationReadiness } from './readiness.mjs';
const SECTION_LABELS = { hero: 'Welcome / hero', featured: 'Featured pieces', collections: 'Collections', products: 'All products', reels: 'Reels & videos', about: 'About & contact' };
const SHOP_FIELDS = ['name', 'description', 'logoAssetId', 'heroAssetId'];
export async function renderWebsite(root, context) {
    const selectedShop = {id: context.shop.id};
    const [shopData, previewData, assetsData, history] = await Promise.all([shopApi(selectedShop, ''), shopApi(selectedShop, 'preview'), shopApi(selectedShop, 'assets'), shopApi(selectedShop, 'publications')]);
    if (!root.isConnected || context.shop?.id !== selectedShop.id) return;
    let shop = { ...shopData.shop }, theme = shopData.theme || ((await shopApi(selectedShop, 'theme')).theme), snapshot = previewData.storefront, assets = assetsData.assets || [], sections = structuredClone(theme.config.sections), logoAssetId = shop.logoAssetId || null, heroAssetId = shop.heroAssetId || null, dirty = false, saving = false, previewMode = 'phone', cleanup;
    if (!canEditShop(context)) return renderSavedWebsite(root, context, {shop, theme, snapshot, assets, history});
    const baseline = Object.fromEntries(SHOP_FIELDS.map(key => [key, shop[key] ?? null]));
    root.innerHTML = `<div class="page-heading"><div><p class="eyebrow">YOUR WEBSITE</p><h1>Make it feel like you.</h1><p class="page-description">A few thoughtful choices. Your own place on the internet.</p></div><button class="button primary" id="save-website">Save draft ${icon('check')}</button></div><section id="publication-changes" class="panel publication-changes" aria-labelledby="publication-changes-title"></section><div class="website-workbench"><section class="appearance-controls"><section class="panel publication-readiness" id="publication-readiness" aria-label="Publication checklist"></section><form id="appearance-form"><div class="panel"><p class="eyebrow">THE FIRST IMPRESSION</p><h2>Your identity</h2><label class="field">Shop name<input name="name" required maxlength="100" value="${escape(shop.name)}"></label><label class="field">Short introduction<textarea name="description" rows="3" maxlength="2000">${escape(shop.description)}</textarea></label><div class="brand-media-pair"><div><label class="field-label">Logo</label><button type="button" class="brand-asset" id="pick-logo"></button><button type="button" class="quiet-link" id="clear-logo">Remove</button></div><div><label class="field-label">Hero image</label><button type="button" class="brand-asset hero-asset" id="pick-hero"></button><button type="button" class="quiet-link" id="clear-hero">Remove</button></div></div><p class="helper">Choose original images from your media library. Add new files in Media.</p></div><div class="panel"><p class="eyebrow">A LITTLE PERSONALITY</p><h2>Choose your look</h2><label class="field">Layout<select name="layout">${['boutique', 'editorial', 'minimal'].map(value => `<option value="${value}" ${theme.config.layout === value ? 'selected' : ''}>${value[0].toUpperCase() + value.slice(1)}</option>`).join('')}</select></label><fieldset class="palette-picker"><legend>Colour palette</legend>${[['rose', 'Rose'], ['sand', 'Sand'], ['ink', 'Ink'], ['sage', 'Sage']].map(([value, label]) => `<label class="palette-option palette-${value}"><input name="palette" type="radio" value="${value}" ${theme.config.palette === value ? 'checked' : ''}><span class="palette-swatch"></span><span>${label}</span></label>`).join('')}</fieldset><div class="form-pair"><label class="field">Typography<select name="font"><option value="serif" ${theme.config.font === 'serif' ? 'selected' : ''}>Classic serif</option><option value="sans" ${theme.config.font === 'sans' ? 'selected' : ''}>Modern sans</option></select></label><label class="field">Products per row<select name="gridColumns">${[1, 2, 3].map(value => `<option value="${value}" ${theme.config.gridColumns === value ? 'selected' : ''}>${value}</option>`).join('')}</select></label></div><div class="form-pair"><label class="field">Image shape<select name="imageAspect"><option value="portrait" ${theme.config.imageAspect === 'portrait' ? 'selected' : ''}>Portrait</option><option value="square" ${theme.config.imageAspect === 'square' ? 'selected' : ''}>Square</option></select></label><label class="field">Image fit<select name="imageFit"><option value="contain" ${theme.config.imageFit === 'contain' ? 'selected' : ''}>Show full image</option><option value="cover" ${theme.config.imageFit === 'cover' ? 'selected' : ''}>Fill the frame</option></select></label></div><p class="helper">Show full image preserves the complete garment in your product cards.</p></div><div class="panel"><p class="eyebrow">YOUR WELCOME</p><h2>The words at the top</h2><label class="field">Headline<input name="headline" maxlength="120" value="${escape(theme.config.headline)}"></label><label class="field">Supporting text<textarea name="subheading" maxlength="300" rows="3">${escape(theme.config.subheading)}</textarea></label></div><div class="panel"><p class="eyebrow">ARRANGE YOUR PAGE</p><h2>Sections</h2><p class="muted">Choose what appears, then put it in your order.</p><div id="section-order"></div></div><div class="panel"><p class="eyebrow">SELECTED BY YOU</p><h2>Featured pieces</h2><div class="product-checklist">${context.products.filter(p => p.status !== 'archived').map(p => `<label><input name="featured" type="checkbox" value="${escape(p.id)}" ${theme.config.featuredProductIds.includes(p.id) ? 'checked' : ''}><span>${escape(p.title)}</span></label>`).join('') || '<p class="muted">Add products to choose your favourites.</p>'}</div></div><p id="website-error" class="form-error" role="alert" hidden></p></form><section class="panel publication-history"><div class="panel-heading"><div><p class="eyebrow">KEEP THE GOOD VERSIONS</p><h2>Published history</h2></div></div>${history.publications?.length ? history.publications.map(p => `<div class="publication-row"><span><strong>Version ${p.revision}</strong><small>${escape(date(p.createdAt))} · ${p.productCount} pieces</small></span><button class="quiet-link" data-rollback="${escape(p.id)}">Restore</button></div>`).join('') : '<p class="muted">Your published versions will appear here.</p>'}</section></section><section class="appearance-preview"><div class="preview-toolbar"><div><span class="preview-dot"></span><strong id="preview-label">Your draft preview</strong></div><div class="preview-size-controls" role="group" aria-label="Preview size"><button type="button" data-preview-mode="phone" class="selected">Phone</button><button type="button" data-preview-mode="desktop">Desktop</button></div></div><div class="preview-stage is-phone"><div class="preview-frame"><div id="website-preview"></div></div></div><p class="preview-help">Only you can see this draft. Publish when it feels right.</p></section></div>`;
    const form = $('#appearance-form', root);
    const changes = mountPublicationChanges($('#publication-changes', root), context);
    const checklist = mountPublicationReadiness($('#publication-readiness', root), context);
    context.publicationChanges = changes;
    checklist.refresh();
    const config = () => ({ ...theme.config, layout: form.elements.layout.value, palette: form.elements.palette.value, font: form.elements.font.value, gridColumns: Number(form.elements.gridColumns.value), imageFit: form.elements.imageFit.value, imageAspect: form.elements.imageAspect.value, headline: form.elements.headline.value, subheading: form.elements.subheading.value, featuredProductIds: $$('[name=featured]:checked', form).map(input => input.value), sections });
    const drawBrand = () => { for (const [id, value, label] of [['pick-logo', logoAssetId, 'Choose logo'], ['pick-hero', heroAssetId, 'Choose hero image']]) {
        const asset = assets.find(a => a.id === value);
        $('#' + id, root).innerHTML = assetUrl(asset) ? `<img src="${escape(assetUrl(asset))}" alt="${label}">` : `${icon('plus')}<span>${label}</span>`;
    } };
    const drawPreview = () => { cleanup?.(); const nextShop = { ...snapshot.shop, ...shop, name: form.elements.name.value, description: form.elements.description.value, logoAssetId, heroAssetId, logo: assets.find(a => a.id === logoAssetId) || null, hero: assets.find(a => a.id === heroAssetId) || null }; cleanup = renderStorefront($('#website-preview', root), { ...snapshot, shop: nextShop, theme: config(), assets }, { preview: true }); $('#preview-label', root).textContent = dirty ? 'Unsaved preview' : 'Your saved draft'; };
    const drawSections = () => { $('#section-order', root).innerHTML = sections.map((s, i) => `<div class="section-order-row"><label><input type="checkbox" data-section="${escape(s.id)}" ${s.enabled ? 'checked' : ''}><span>${SECTION_LABELS[s.id]}</span></label><button type="button" class="icon-button" data-section-move="${i}" data-direction="-1" aria-label="Move ${SECTION_LABELS[s.id]} earlier" ${!i ? 'disabled' : ''}>${icon('arrowUp')}</button><button type="button" class="icon-button" data-section-move="${i}" data-direction="1" aria-label="Move ${SECTION_LABELS[s.id]} later" ${i === sections.length - 1 ? 'disabled' : ''}>${icon('arrowDown')}</button></div>`).join(''); };
    drawBrand();
    drawSections();
    drawPreview();
    let timer;
    form.addEventListener('input', () => { dirty = true; context.setDirty(true); clearTimeout(timer); timer = setTimeout(drawPreview, 180); });
    $('#section-order', root).onchange = e => { if (e.target.dataset.section) {
        sections.find(s => s.id === e.target.dataset.section).enabled = e.target.checked;
        dirty = true;
        context.setDirty(true);
        drawPreview();
    } };
    $('#section-order', root).onclick = e => { const button = e.target.closest('[data-section-move]'); if (!button)
        return; const i = Number(button.dataset.sectionMove), j = i + Number(button.dataset.direction); if (j < 0 || j >= sections.length)
        return; [sections[i], sections[j]] = [sections[j], sections[i]]; dirty = true; context.setDirty(true); drawSections(); drawPreview(); };
    for (const [kind, id] of [['logo', 'pick-logo'], ['hero', 'pick-hero']])
        $('#' + id, root).onclick = () => openMediaPicker(context, { single: true, kind: 'photo', onChoose: selected => { if (kind === 'logo')
                logoAssetId = selected[0]?.id || null;
            else
                heroAssetId = selected[0]?.id || null; dirty = true; context.setDirty(true); drawBrand(); drawPreview(); } });
    $('#clear-logo', root).onclick = () => { logoAssetId = null; dirty = true; context.setDirty(true); drawBrand(); drawPreview(); };
    $('#clear-hero', root).onclick = () => { heroAssetId = null; dirty = true; context.setDirty(true); drawBrand(); drawPreview(); };
    for (const button of $$('[data-preview-mode]', root))
        button.onclick = () => { previewMode = button.dataset.previewMode; $$('[data-preview-mode]', root).forEach(b => b.classList.toggle('selected', b === button)); $('.preview-stage', root).classList.toggle('is-phone', previewMode === 'phone'); };
    const save = async () => { if (saving || !form.reportValidity()) return false; saving = true; const button = $('#save-website', root); buttonBusy(button, true); setError($('#website-error', root), ''); try {
        if (!await requireShopEdit(context) || !root.isConnected) return false;
        const latest = (await shopApi(selectedShop, '')).shop;
        if (!root.isConnected || context.shop?.id !== selectedShop.id) return false;
        for (const key of SHOP_FIELDS)
            if ((latest[key] ?? null) !== baseline[key])
                throw Error('Your shop details changed in another session. Reload before saving these changes.');
        const updated = await shopApi(selectedShop, '', { method: 'PATCH', data: { expectedVersion: latest.draftVersion, name: form.elements.name.value.trim(), description: form.elements.description.value.trim(), logoAssetId, heroAssetId } });
        if (!root.isConnected || context.shop?.id !== selectedShop.id) return false;
        shop = updated.shop;
        const result = await shopApi(selectedShop, 'theme', { method: 'PATCH', data: { expectedVersion: theme.version, config: config() } });
        if (!root.isConnected || context.shop?.id !== selectedShop.id) return false;
        theme = result.theme;
        for (const key of SHOP_FIELDS)
            baseline[key] = shop[key] ?? null;
        dirty = false;
        context.setDirty(false);
        await context.refreshShop();
        const preview = await shopApi(selectedShop, 'preview');
        if (!root.isConnected || context.shop?.id !== selectedShop.id) return false;
        snapshot = preview.storefront;
        await Promise.all([checklist.refresh(), changes.refresh()]);
        toast('Your website draft is saved. Publish to update the live site.');
        drawPreview();
        return true;
    }
    catch (error) {
        setError($('#website-error', root), error);
        return false;
    }
    finally {
        saving = false; buttonBusy(button, false);
    } };
    $('#save-website', root).onclick = save;
    context.saveWebsite = save;
    for (const button of $$('[data-rollback]', root))
        button.onclick = async () => { if (!await requireShopEdit(context)) return; if (dirty && !confirm('Your draft appearance has unsaved changes. Restore a published version anyway?'))
            return; if (!confirm('Make this earlier published version your live website? Your current draft stays saved.'))
            return; buttonBusy(button, true, 'Restoring…'); try {
            const latest = (await shopApi(selectedShop, '')).shop;
            if (!root.isConnected || context.shop?.id !== selectedShop.id) return;
            await shopApi(selectedShop, 'publications/rollback', { method: 'POST', data: { publicationId: button.dataset.rollback, expectedVersion: latest.draftVersion } });
            if (!root.isConnected || context.shop?.id !== selectedShop.id) return;
            context.setDirty(false);
            toast('The earlier version is live again.');
            await context.refresh();
        }
        catch (error) {
            setError($('#website-error', root), error);
        }
        finally {
            buttonBusy(button, false);
        } };
    return () => { clearTimeout(timer); cleanup?.(); checklist.dispose(); changes.dispose(); context.publicationChanges = null; context.saveWebsite = null; };
}

function renderSavedWebsite(root, context, {shop, theme, snapshot, assets, history}) {
    const config = theme.config, selected = new Set(config.featuredProductIds || []);
    const facts = [['Layout', config.layout], ['Colour palette', config.palette], ['Typography', config.font === 'sans' ? 'Modern sans' : 'Classic serif'], ['Products per row', config.gridColumns], ['Image shape', config.imageAspect], ['Image fit', config.imageFit === 'contain' ? 'Show full image' : 'Fill the frame'], ['Headline', config.headline], ['Supporting text', config.subheading]];
    const brand = (id, label) => { const asset = assets.find(item => item.id === id), src = assetUrl(asset); return `<div><h3>${label}</h3>${src ? `<img class="saved-brand-image" src="${escape(src)}" alt="Saved ${label.toLowerCase()}">` : '<p class="muted">Not selected</p>'}</div>`; };
    root.innerHTML = `<div class="page-heading"><div><p class="eyebrow">YOUR WEBSITE</p><h1>Your saved website.</h1><p class="page-description">Review the saved appearance and preview the current draft.</p></div></div>${readOnlyNotice}<section id="publication-changes" class="panel publication-changes" aria-labelledby="publication-changes-title"></section><div class="website-workbench"><section class="appearance-controls"><section class="panel publication-readiness" id="publication-readiness" aria-label="Publication checklist"></section><section class="panel" data-saved-appearance><h2>Saved appearance</h2><dl class="saved-facts">${facts.map(([label, value]) => `<div><dt>${escape(label)}</dt><dd>${escape(value === '' || value === undefined ? 'Not provided' : value)}</dd></div>`).join('')}</dl><div class="brand-media-pair">${brand(shop.logoAssetId, 'Logo')}${brand(shop.heroAssetId, 'Hero image')}</div></section><section class="panel"><h2>Sections in order</h2><ol class="saved-section-list">${(config.sections || []).map(section => `<li>${escape(SECTION_LABELS[section.id] || section.id)} · ${section.enabled ? 'Shown' : 'Hidden'}</li>`).join('')}</ol><h3>Featured pieces</h3><ul>${context.products.filter(product => selected.has(product.id)).map(product => `<li>${escape(product.title)}</li>`).join('') || '<li>None selected</li>'}</ul></section><section class="panel publication-history"><h2>Published history</h2>${history.publications?.length ? history.publications.map(publication => `<div class="publication-row"><span><strong>Version ${publication.revision}</strong><small>${escape(date(publication.createdAt))} · ${publication.productCount} pieces</small></span></div>`).join('') : '<p class="muted">No published versions yet.</p>'}${shop.publishedRevisionId ? `<a class="button secondary" href="/v2/s/${escape(shop.slug)}" target="_blank" rel="noopener noreferrer">Open published website ${icon('external')}</a>` : '<p class="helper">This saved draft has not been published.</p>'}</section></section><section class="appearance-preview"><div class="preview-toolbar"><div><span class="preview-dot"></span><strong>Your saved draft</strong></div><div class="preview-size-controls" role="group" aria-label="Preview size"><button type="button" data-preview-mode="phone" class="selected">Phone</button><button type="button" data-preview-mode="desktop">Desktop</button></div></div><div class="preview-stage is-phone"><div class="preview-frame"><div id="website-preview"></div></div></div><p class="preview-help">Private saved draft. Only assigned collaborators can open it.</p></section></div>`;
    const changes = mountPublicationChanges($('#publication-changes', root), context);
    const checklist = mountPublicationReadiness($('#publication-readiness', root), context); checklist.refresh();
    const dispose = renderStorefront($('#website-preview', root), snapshot, {preview: true});
    for (const button of $$('[data-preview-mode]', root)) button.onclick = () => { $$('[data-preview-mode]', root).forEach(item => item.classList.toggle('selected', item === button)); $('.preview-stage', root).classList.toggle('is-phone', button.dataset.previewMode === 'phone'); };
    return () => { checklist.dispose(); changes.dispose(); dispose?.(); context.saveWebsite = null; };
}
