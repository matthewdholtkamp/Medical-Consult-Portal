function downloadDraft(data, type, filename) {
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

    if (!journal) setupManualSoap(header, getState);

    button.addEventListener('click', () => {
        const state = getState();
        if (!state) return;
        const data = journal ? state : JSON.stringify(state, null, 2);
        const type = journal ? 'text/markdown' : 'application/json';
        downloadDraft(data, type, `medcon-${journal ? 'journal-report.md' : 'simulation-draft.json'}`);
    });
}
