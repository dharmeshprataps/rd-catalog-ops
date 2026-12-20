import { escape } from './dom.mjs';

export const MEASUREMENT_FIELDS = [
    { key: 'bust', label: 'Bust', max: 120 },
    { key: 'waist', label: 'Waist', max: 120 },
    { key: 'hips', label: 'Hips', max: 120 },
    { key: 'blouseLength', label: 'Blouse length', max: 60 },
    { key: 'skirtLength', label: 'Skirt length', max: 100 },
    { key: 'dupattaLength', label: 'Dupatta length', max: 240 }
];

/** Read old publications safely; unknown measurements stay unknown. */
export function measurementData(value) {
    const data = value && typeof value === 'object' ? value : {}, unit = data.unit === 'cm' ? 'cm' : 'in';
    const values = Object.fromEntries(MEASUREMENT_FIELDS.map(field => {
        const number = data.values?.[field.key], maximum = field.max * (unit === 'cm' ? 2.54 : 1);
        return [field.key, typeof number === 'number' && Number.isFinite(number) && number >= 0.1 && number <= maximum ? number : null];
    }));
    return { unit, status: ['unconfirmed', 'estimated', 'confirmed'].includes(data.status) ? data.status : 'unconfirmed', values, notes: typeof data.notes === 'string' ? data.notes.slice(0, 1000) : '', notesSource: data.notesSource === 'seller' ? 'seller' : 'inferred' };
}

/** Fit-check suggestions use listing text, never a physical size guessed from a photo. */
export function inferredFitChecks(product = {}) {
    const text = [product.title, product.description].filter(value => typeof value === 'string').join('. ');
    const phrases = [
        /\bfull[- ]length(?:\s+(?:sleeves?|blouse|skirt|dupatta|dress|gown|garment|kurta|top|trousers?|pants))?\b/i,
        /\bfloor[- ]length(?:\s+(?:skirt|dupatta|dress|gown|garment|kurta))?\b/i,
        /\bflared(?:\s+(?:skirt|sleeves?|dress|gown|kurta|trousers?|pants))?\b/i,
        /\bshort[- ]sleeves?\b/i,
        /\blong[- ]sleeves?\b/i,
        /\bsleeveless(?:\s+(?:blouse|dress|gown|kurta|top))?\b/i,
        /\bcropped(?:\s+(?:blouse|top|jacket))?\b/i
    ].map(pattern => {
        const match = pattern.exec(text);
        return match && !/\b(?:no|not|without)\s+(?:\w+[ -]+){0,2}$/i.test(text.slice(Math.max(0, match.index - 30), match.index)) ? match[0] : null;
    }).filter(Boolean);
    return phrases.length ? `Listing phrases to check with the seller: ${[...new Set(phrases)].map(phrase => '“' + phrase + '”').join('; ')}. Confirm which garment parts they describe, the fit and physical measurements.` : '';
}

/** Convert as a complete set so a failed unit switch cannot partly change the form. */
export function convertMeasurementValues(values, from, to) {
    if (!['in', 'cm'].includes(from) || !['in', 'cm'].includes(to))
        throw Error('Choose inches or centimetres.');
    const result = {}, factor = from === to ? 1 : to === 'cm' ? 2.54 : 1 / 2.54;
    for (const field of MEASUREMENT_FIELDS) {
        const value = values[field.key];
        if (value === null || value === undefined) {
            result[field.key] = null;
            continue;
        }
        const converted = Math.round(value * factor * 1000) / 1000, maximum = field.max * (to === 'cm' ? 2.54 : 1);
        if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isFinite(converted) || converted < 0.1 || converted > maximum)
            throw Error(`${field.label} would be outside the supported range of 0.1–${maximum} ${to}.`);
        result[field.key] = converted;
    }
    return result;
}

export function measurementEditor(product = {}) {
    const data = measurementData(product.measurements), notes = data.notes || (data.notesSource === 'inferred' ? inferredFitChecks(product) : '');
    return `<section class="measurement-editor" id="product-measurements" aria-labelledby="product-measurements-heading"><h3 id="product-measurements-heading" tabindex="-1">Measurements</h3><p class="helper" id="measurement-guidance">Enter measured values or a reliable size chart. Leave unknown numbers blank; photos alone do not establish physical measurements.</p><div class="form-pair"><label class="field">Measurement unit<select name="measurementUnit"><option value="in" ${data.unit === 'in' ? 'selected' : ''}>Inches (in)</option><option value="cm" ${data.unit === 'cm' ? 'selected' : ''}>Centimetres (cm)</option></select></label><label class="field">Measurement status<select name="measurementStatus"><option value="unconfirmed" ${data.status === 'unconfirmed' ? 'selected' : ''}>Unconfirmed</option><option value="estimated" ${data.status === 'estimated' ? 'selected' : ''}>Estimated</option><option value="confirmed" ${data.status === 'confirmed' ? 'selected' : ''}>Seller confirmed</option></select></label></div><p class="helper" id="measurement-unit-status" role="status" hidden></p><div class="measurement-inputs">${MEASUREMENT_FIELDS.map(field => `<label class="field" for="measurement-${field.key}">${field.label} <span class="measurement-unit-label">(${data.unit})</span><input id="measurement-${field.key}" name="measurement_${field.key}" type="number" min="0.1" max="${field.max * (data.unit === 'cm' ? 2.54 : 1)}" step="any" inputmode="decimal" value="${data.values[field.key] ?? ''}" placeholder="Unconfirmed" aria-describedby="measurement-guidance"></label>`).join('')}</div><label class="field">Fit notes<textarea name="measurementNotes" rows="4" maxlength="1000" aria-describedby="measurement-notes-guidance">${escape(notes)}</textarea><small id="measurement-notes-guidance">Inferred notes are suggested fit checks, not confirmed measurements. Edit these notes to add details from the seller.</small></label><label class="field">Fit notes source<select name="measurementNotesSource"><option value="inferred" ${data.notesSource === 'inferred' ? 'selected' : ''}>Inferred fit checks</option><option value="seller" ${data.notesSource === 'seller' ? 'selected' : ''}>Provided by seller</option></select></label><p class="helper">Numeric confirmation and the source of fit notes are recorded separately. Saved changes appear on the customer website after publication.</p></section>`;
}

export function readMeasurementEditor(form) {
    const unit = form.elements.measurementUnit.value, values = {};
    for (const field of MEASUREMENT_FIELDS) {
        const raw = form.elements['measurement_' + field.key].value.trim(), number = raw === '' ? null : Number(raw), maximum = field.max * (unit === 'cm' ? 2.54 : 1);
        if (number !== null && (!Number.isFinite(number) || number < 0.1 || number > maximum))
            throw Error(`Enter ${field.label.toLowerCase()} between 0.1 and ${maximum} ${unit}, or leave it blank.`);
        values[field.key] = number;
    }
    return { unit, status: form.elements.measurementStatus.value, values, notes: form.elements.measurementNotes.value.trim(), notesSource: form.elements.measurementNotesSource.value };
}

export function customerMeasurements(product, { askUrl = '' } = {}) {
    const data = measurementData(product?.measurements), known = Object.values(data.values).some(value => value !== null);
    const status = !known ? 'Measurements are unconfirmed. Ask the seller for the values you need.' : data.status === 'estimated' ? 'Estimated measurements. Confirm these values with the seller before choosing a size.' : data.status === 'confirmed' ? 'Measurements confirmed by the seller.' : 'These measurements have not been confirmed by the seller.';
    const notes = data.notes || (data.notesSource === 'inferred' ? inferredFitChecks(product) : '');
    const format = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 10 });
    return `<section class="measurement-details" data-product-measurements aria-labelledby="customer-measurements-heading"><h2 id="customer-measurements-heading">Measurements</h2><p class="measurement-status helper" data-measurement-status>${escape(status)}</p><dl class="measurement-values">${MEASUREMENT_FIELDS.map(field => {
        const number = data.values[field.key], text = number === null ? 'Unconfirmed' : `${data.status === 'estimated' ? 'Approx. ' : ''}${format.format(number)} ${data.unit}${data.status === 'unconfirmed' ? ' · Unconfirmed' : data.status === 'estimated' ? ' · Estimated' : ''}`;
        return `<div data-measurement-value="${field.key}"><dt>${field.label}</dt><dd>${escape(text)}</dd></div>`;
    }).join('')}</dl>${notes ? `<div class="measurement-fit-notes"><h3>${data.notesSource === 'inferred' ? 'Inferred fit notes' : 'Fit notes from the seller'}</h3><p>${escape(notes)}</p>${data.notesSource === 'inferred' ? '<p class="helper">Inferred fit checks need confirmation from the seller.</p>' : ''}</div>` : ''}${askUrl ? `<a class="sf-button full" href="${escape(askUrl)}" target="_blank" rel="noopener noreferrer" data-ask-measurements>Ask for measurements</a>` : '<p class="helper">Contact the seller to confirm measurements.</p>'}</section>`;
}
