const base = new URL('../api/', import.meta.url);

async function request(path, body, timeout = 85_000) {
    let response;
    try {
        response = await fetch(new URL(path, base), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(timeout)
        });
    } catch (error) {
        throw new Error(error.name === 'TimeoutError'
            ? 'The portal timed out. Please try again.'
            : 'The portal backend could not be reached.');
    }

    const data = await response.json().catch(() => null);
    if (!response.ok || !data) {
        const error = new Error(data?.error || 'The portal backend could not complete this request.');
        error.status = response.status;
        throw error;
    }
    return data;
}

function generate(systemPrompt, userQuery, options, format) {
    const { task = 'quick', chatHistory, maxOutputTokens } = options;
    const contents = chatHistory?.length ? chatHistory
        : [{ role: 'user', parts: [{ text: userQuery }] }];
    return request('generate', { task, contents, systemPrompt, format, maxOutputTokens });
}

export async function callGeminiText(systemPrompt, userQuery, options = {}) {
    const response = await generate(systemPrompt, userQuery, options, 'text');
    return response.text;
}

export async function callJournalReport(prompt) {
    const response = await generate('', prompt, { task: 'journal' }, 'journal-report');
    return response.text;
}

export async function callGeminiApi(systemPrompt, userQuery, options = {}) {
    const { text } = await generate(systemPrompt, userQuery, options, 'json');
    try {
        return JSON.parse(text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
    } catch {
        throw new Error('Gemini returned an incomplete or invalid structured response. Please try again.');
    }
}

export function callGeminiVision(prompt, media) {
    const parts = [{ text: prompt }, ...media.map(item => ({
        inlineData: { mimeType: item.mime, data: item.raw }
    }))];
    return request('generate', {
        task: 'vision', contents: [{ role: 'user', parts }], maxOutputTokens: 4096
    });
}

export async function synthesizeSpeech(text) {
    const { audio } = await request('generate', {
        task: 'speech', contents: [{ role: 'user', parts: [{ text }] }]
    }, 125_000);
    return audio;
}

export function fetchJournalSources(topic, club, scope) {
    return request('journal/sources', { topic, club, scope }, 45_000);
}

const htmlEntities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, character => htmlEntities[character]);
}

export function safeHttpUrl(value) {
    try {
        const url = new URL(value);
        if (['https:', 'http:'].includes(url.protocol)) return escapeHtml(url.href);
    } catch {
        // Ignore invalid model-generated reference URLs.
    }
    return 'about:blank';
}

export function renderMarkdown(text, { allowLinks = true } = {}) {
    if (!globalThis.DOMPurify?.isSupported || !globalThis.marked) return escapeHtml(text);
    return globalThis.DOMPurify.sanitize(globalThis.marked.parse(String(text ?? '')), {
        USE_PROFILES: { html: true },
        FORBID_TAGS: allowLinks ? ['style', 'img'] : ['style', 'img', 'a'],
        FORBID_ATTR: ['style']
    });
}
