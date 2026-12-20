import {escape} from './dom.mjs';

const savedLabel = asset => {
    if (asset.kind === 'video' && asset.validationStatus === 'pending') return 'Saved · video processing';
    if (asset.validationStatus === 'rejected') return 'Saved · unusable media. Choose a different original.';
    return 'Saved to Media';
};

function errorOutcome(error) {
    if ([401, 403, 404].includes(error.status))
        return {state: 'paused', detail: 'Upload paused. Check your shop access before retrying.'};
    if (error.status === 413 || error.status === 415)
        return {state: 'invalid', detail: error.message + ' Choose a replacement file.'};
    if (error.status === 400)
        return {state: 'invalid', detail: error.message + ' Reselect the original file.'};
    return {state: 'failed', detail: error.status ? error.message : 'Save could not be confirmed. Retry with the same file.'};
}

const canRetry = row => ['failed', 'paused'].includes(row.state);
const caption = {queued: 'Waiting', uploading: 'Uploading…'};

/** File handles belong to this one mounted view. Only a confirmed server asset counts as saved. */
export function createUploadBatch({root, upload, isCurrent, canUpload, onSaved, onBusy}) {
    const rows = [];
    let busy = false, disposed = false;
    const current = () => !disposed && isCurrent();

    function render() {
        if (!current()) return;
        const saved = rows.filter(row => row.state === 'saved').length;
        const retryCount = rows.filter(canRetry).length;
        const retryFocused = root.querySelector('[data-retry-uploads]') === root.ownerDocument?.activeElement;
        root.innerHTML = `<p role="status">${saved} of ${rows.length} files saved to Media</p>
            <ul class="upload-outcomes">${rows.map(row => `<li data-upload-result data-upload-index="${row.index}" data-upload-state="${row.state}"><strong>${escape(row.name)}</strong><span>${escape(row.detail || caption[row.state])}</span></li>`).join('')}</ul>
            ${retryCount ? `<button class="button secondary" type="button" data-retry-uploads ${busy ? 'disabled' : ''}>Retry ${retryCount === 1 ? '1 file' : retryCount + ' files'}</button>` : ''}`;
        const retry = root.querySelector('[data-retry-uploads]');
        if (retry) {
            retry.onclick = () => run(rows.filter(canRetry));
            if (retryFocused && !busy) retry.focus();
        }
    }

    async function run(selected) {
        if (busy || !selected.length || !current()) return;
        busy = true;
        try {
            onBusy?.(true);
            render();
            for (const row of selected) {
                if (!current()) return;
                let permitted = false;
                try { permitted = await canUpload(); } catch { /* A retry can recheck access. */ }
                if (!current()) return;
                if (!permitted) {
                    Object.assign(row, {state: 'paused', detail: 'Upload paused. Check your connection and shop access, then retry.'});
                    break;
                }
                row.state = 'uploading';
                row.detail = '';
                render();
                let asset;
                try {
                    asset = await upload(row.file);
                    if (!asset?.id) throw new Error('Missing upload acknowledgement');
                } catch (error) {
                    Object.assign(row, errorOutcome(error));
                    if (row.state === 'invalid') row.file = null;
                    if (row.state === 'paused') break;
                    continue;
                }
                row.state = 'saved';
                row.detail = savedLabel(asset);
                row.file = null;
                if (!current()) return;
                onSaved?.(asset, row.index);
            }
        } finally {
            for (const row of selected) {
                if (row.state === 'queued')
                    Object.assign(row, {state: 'paused', detail: 'Upload paused before this file was sent.'});
            }
            busy = false;
            if (current()) {
                onBusy?.(false);
                render();
            }
        }
    }

    return {
        get busy() { return busy; },
        dispose() {
            disposed = true;
            for (const row of rows) row.file = null;
            rows.length = 0;
            root.replaceChildren();
        },
        add(files) {
            if (busy || !current()) return;
            const start = rows.length;
            const selected = Array.from(files, (file, position) => ({
                name: file.name, file, index: start + position, state: 'queued', detail: ''
            }));
            rows.push(...selected);
            return run(selected);
        },
        retry() { return run(rows.filter(canRetry)); }
    };
}
