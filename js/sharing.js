export function downloadDraft(data, type, filename) {
    const url = URL.createObjectURL(new Blob([data], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function setupManualSoap(header, getState) {
    const vignette = document.getElementById('clinical-vignette');
    if (!vignette) return;

    const details = document.createElement('details');
    details.className = 'mb-6 rounded-lg border border-slate-600 bg-slate-800 p-4 text-slate-200';
    details.innerHTML = `
        <summary class="cursor-pointer font-semibold text-white">Write a manual SOAP note</summary>
        <p class="mt-3 text-sm text-slate-300">Use your fictional case to continue without Gemini. Download the note to save your edits.</p>
        <label class="mt-3 block text-sm font-semibold" for="manual-soap-draft">Manual SOAP note</label>
        <textarea id="manual-soap-draft" rows="12" class="mt-1 w-full rounded-md border border-slate-500 bg-slate-900 p-3 font-mono text-sm text-white"></textarea>
        <button type="button" class="mt-2 rounded-md border border-slate-500 px-4 py-2 text-sm font-semibold hover:bg-slate-700">Download manual note</button>
    `;
    header.after(details);

    const note = details.querySelector('textarea');
    let edited = false;
    note.addEventListener('input', () => { edited = true; });
    details.addEventListener('toggle', () => {
        if (!details.open || edited) return;
        const exported = getState();
        const answers = exported?.appState?.answers ?? exported?.intakeState?.answers ?? [];
        const clarifications = Array.isArray(answers) ? answers.filter(({ a }) => a)
            .map(({ q, a }) => `${q} ${a}`).join('\n') : '';
        note.value = [
            'SUBJECTIVE', vignette.value.trim(), clarifications,
            '\nOBJECTIVE', '\nASSESSMENT', '\nPLAN'
        ].join('\n');
    });
    details.querySelector('button').addEventListener('click', () => {
        downloadDraft(note.value, 'text/plain', 'medcon-manual-soap.txt');
    });
}

function setupWorkflowHeader(header) {
    header.classList.remove('text-center', 'mb-8', 'mb-10', 'pb-6', 'border-slate-800');
    header.classList.add('mb-6', 'border-b', 'border-slate-700', 'pb-4', 'text-left');
    const title = header.querySelector('h1');
    if (title) {
        title.className = 'min-w-0 break-words font-sans text-2xl font-semibold leading-tight tracking-tight text-slate-100 sm:text-3xl';
        if (title.parentElement !== header) {
            title.parentElement.classList.remove('justify-center');
        }
    }
    const subtitle = header.querySelector('p');
    if (subtitle) subtitle.className = 'mt-2 font-sans text-sm leading-relaxed text-slate-300 sm:text-base';

    const actions = document.createElement('div');
    actions.className = 'mb-3 flex flex-wrap items-center justify-between gap-2';
    const back = document.createElement('a');
    back.href = './';
    back.className = 'inline-flex min-h-11 items-center rounded-md text-sm font-medium text-blue-300 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400';
    back.textContent = 'Back to MedCon';
    back.addEventListener('click', event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
            window.frameElement?.id !== 'main-frame' || typeof window.parent.switchView !== 'function') return;
        event.preventDefault();
        window.parent.switchView('dashboard');
        window.parent.document.getElementById('page-title')?.focus();
    });
    actions.append(back);
    header.prepend(actions);
    return actions;
}

export function setupSharing({ getState, journal = false }) {
    const header = document.querySelector('header');
    if (!header) return;
    const actions = setupWorkflowHeader(header);
    const destination = journal ? document.querySelector('[data-report-actions]') : actions;
    if (!destination) return;

    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'share-btn';
    button.className = 'min-h-11 rounded-md border border-slate-600 bg-slate-800 px-3 py-2 text-sm font-medium text-slate-200 hover:bg-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400';
    if (journal) button.classList.add('col-span-2', 'md:col-span-1');
    button.textContent = journal ? 'Download report' : 'Export draft';
    destination.append(button);

    if (!journal) setupManualSoap(header, getState);

    button.addEventListener('click', () => {
        const state = getState();
        if (!state) return;
        const data = journal ? state : JSON.stringify(state, null, 2);
        const type = journal ? 'text/markdown' : 'application/json';
        downloadDraft(data, type, `medcon-${journal ? 'journal-report.md' : 'simulation-draft.json'}`);
    });
}
