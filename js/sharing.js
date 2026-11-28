export function setupSharing({ getState, journal = false }) {
    const header = document.querySelector('header');
    if (!header) return;
    if (getComputedStyle(header).position === 'static') header.style.position = 'relative';

    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'share-btn';
    button.className = 'absolute top-0 right-0 mt-4 mr-4 bg-slate-800 hover:bg-slate-700 text-slate-200 px-4 py-2 rounded-md border border-slate-600 text-sm font-medium z-10';
    button.textContent = journal ? 'Download report' : 'Export draft';
    header.append(button);

    button.addEventListener('click', () => {
        const state = getState();
        if (!state) return;
        const data = journal ? state : JSON.stringify(state, null, 2);
        const type = journal ? 'text/markdown' : 'application/json';
        const url = URL.createObjectURL(new Blob([data], { type }));
        const link = document.createElement('a');
        link.href = url;
        link.download = `medcon-${journal ? 'journal-report.md' : 'simulation-draft.json'}`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
}
