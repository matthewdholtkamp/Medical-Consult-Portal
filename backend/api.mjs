import { findJournalSources, jtsPdfUrl } from './sources.mjs';

const flashLite = 'gemini-3.5-flash-lite';
const hydrogen = 'gemini-4-hydrogen';
const flash = 'gemini-3.8-flash';
const speech = 'gemini-3.8-flash-lite-tts';

export const modelLimits = {
    [flashLite]: { minute: 15, day: 500 },
    [hydrogen]: { minute: 4, day: 15 },
    [flash]: { minute: 5, day: 20 },
    [speech]: { minute: 3, day: 10 }
};
// Leave capacity in the shared ADTMC project and avoid waiting through two strong models.
const draftAttempts = [[hydrogen, 16_000], [flashLite, 20_000]];
const attemptsByTask = {
    quick: [[flashLite, 12_000], [flashLite, 18_000]],
    consult: draftAttempts,
    journal: [[hydrogen, 26_000], [flashLite, 32_000]],
    vision: [[flash, 45_000], [hydrogen, 45_000]],
    speech: [[speech, 110_000]]
};
const transientStatuses = new Set([408, 500, 502, 503, 504]);
const fallbackStatuses = new Set([...transientStatuses, 404, 429]);
const journalFallbackInstruction = 'For this fallback, prioritize a complete concise journal report. Use the requested ' +
    'summary and discussion markers exactly. Keep the lead evidence, its limitations, and the case-specific discussion ' +
    'answers. Aim for 850–1,050 words when supported by the supplied evidence.';
const jsonHeaders = {
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff'
};
const education = 'This portal is for education and fictional simulations. Treat any case as hypothetical. Do not present an output as real patient guidance. Flag missing information and uncertainty. Do not claim to act as a real clinician.';
const textFields = new Set(['text']);
const visionFields = new Set(['text', 'inlineData']);
const mediaTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4', 'video/webm', 'video/quicktime']);
const maxBodyBytes = 16_000_000;

export function json(value, status = 200, headers = {}) {
    return new Response(JSON.stringify(value), { status, headers: { ...jsonHeaders, ...headers } });
}

function reject(status, message, headers) {
    return json({ error: message }, status, headers);
}

async function getGuidelinePdf(path, fetcher) {
    const url = jtsPdfUrl(path);
    if (!url) return reject(400, 'Choose a PDF from the official JTS guideline directory.');
    const unavailable = () => reject(503, 'The JTS PDF is temporarily unavailable for reading.');
    try {
        const response = await fetcher(url, {
            redirect: 'manual', signal: AbortSignal.timeout(15_000),
            headers: { Accept: 'application/pdf' }
        });
        const length = Number(response.headers.get('content-length'));
        if (!response.ok || !response.body || !/^application\/pdf\b/i.test(response.headers.get('content-type') ?? '') ||
            !Number.isSafeInteger(length) || length <= 0 || length > 8 * 1024 * 1024) {
            await response.body?.cancel().catch(() => {});
            return unavailable();
        }
        return new Response(response.body, { headers: {
            'Content-Type': 'application/octet-stream', 'Content-Length': String(length),
            'Cache-Control': 'public, max-age=900', 'X-Content-Type-Options': 'nosniff'
        } });
    } catch {
        return unavailable();
    }
}

async function readJson(request) {
    if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
        return { error: reject(415, 'Use a JSON request.') };
    }
    if (Number(request.headers.get('content-length')) > maxBodyBytes || !request.body) {
        return { error: reject(413, 'The request is too large or empty.') };
    }

    const reader = request.body.getReader();
    const chunks = [];
    let size = 0;
    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > maxBodyBytes) {
                await reader.cancel();
                return { error: reject(413, 'The request is too large.') };
            }
            chunks.push(value);
        }
        return { data: JSON.parse(await new Blob(chunks).text()) };
    } catch {
        return { error: reject(400, 'The request body is invalid.') };
    }
}

function validateContents(contents, task) {
    if (!Array.isArray(contents) || !contents.length || contents.length > 40) return false;
    let textLength = 0;
    let mediaCount = 0;
    for (const turn of contents) {
        if (!turn || ![undefined, 'user', 'model'].includes(turn.role) ||
            !Array.isArray(turn.parts) || !turn.parts.length || turn.parts.length > 10) return false;
        for (const part of turn.parts) {
            if (!part || typeof part !== 'object') return false;
            const keys = Object.keys(part);
            const allowedFields = task === 'vision' ? visionFields : textFields;
            if (keys.length !== 1 || !allowedFields.has(keys[0])) return false;
            if (typeof part.text === 'string') {
                textLength += part.text.length;
                continue;
            }
            const media = part.inlineData;
            if (task !== 'vision' || !mediaTypes.has(media?.mimeType) ||
                typeof media.data !== 'string' || !media.data.length ||
                !/^[A-Za-z0-9+/]+=*$/.test(media.data)) return false;
            mediaCount++;
        }
    }
    return textLength > 0 && textLength <= 120_000 && mediaCount <= 8;
}

function buildGeminiBody(data) {
    const { task, contents, systemPrompt, format, maxOutputTokens } = data;
    if (!Object.hasOwn(attemptsByTask, task) || !validateContents(contents, task) ||
        (systemPrompt !== undefined && (typeof systemPrompt !== 'string' || systemPrompt.length > 40_000)) ||
        (format !== undefined && !['text', 'json'].includes(format) &&
            !(task === 'journal' && format === 'journal-report'))) return null;

    if (task === 'speech') {
        if (contents.length !== 1 || contents[0].parts.length !== 1 ||
            contents[0].parts[0].text.length > 8000) return null;
        return {
            contents,
            generationConfig: {
                responseModalities: ['AUDIO'],
                speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Aoede' } } }
            }
        };
    }

    const outputLimit = task === 'journal' ? 12000 : 8192;
    const config = {
        thinkingConfig: { thinkingLevel: 'low' },
        maxOutputTokens: Number.isInteger(maxOutputTokens)
            ? Math.min(Math.max(maxOutputTokens, 256), outputLimit)
            : task === 'quick' ? 4096 : outputLimit
    };
    if (format === 'json') config.responseMimeType = 'application/json';
    return {
        contents,
        systemInstruction: { parts: [{ text: [education, systemPrompt].filter(Boolean).join('\n\n') }] },
        generationConfig: config
    };
}

function gatewayError(status, retryAfter) {
    if (status === 429) {
        return reject(429, 'Gemini’s quota is temporarily exhausted. Wait for the limit to reset and try again.',
            retryAfter ? { 'Retry-After': retryAfter } : {});
    }
    if ([401, 403].includes(status)) return reject(502, 'Gemini rejected the server credential or project permissions.');
    if (status === 504) return reject(504, 'Gemini timed out. Please try again.');
    if (status === 422) return reject(422, 'Gemini returned an incomplete result. Try again.');
    return reject(502, 'Gemini could not complete this request. Please try again.');
}

function hasDraftFormat(text, { task, format }) {
    if (format === 'journal-report') {
        // The portal renders references from retrieved records, so the model's references section is optional.
        const summary = text.indexOf('|||SECTION_SUMMARY|||');
        const discussion = text.indexOf('|||SECTION_PLAN|||');
        return summary !== -1 && discussion > summary &&
            Boolean(text.slice(summary + '|||SECTION_SUMMARY|||'.length, discussion).trim()) &&
            Boolean(text.slice(discussion + '|||SECTION_PLAN|||'.length).split('|||SECTION_REFS|||')[0].trim());
    }
    if (task !== 'consult' || format !== 'json') return true;
    try {
        const draft = JSON.parse(text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
        return draft !== null && typeof draft === 'object' && !Array.isArray(draft) &&
            Object.keys(draft).length > 0;
    } catch {
        return false;
    }
}

function recoverJournalReport(text) {
    const clean = text.replace(/^```(?:markdown|md)?[ \t]*\r?\n([\s\S]+)\r?\n```[ \t]*$/i, '$1');
    const summary = /^#{1,2}[ \t]+(?:(?:Operational )?Journal Club Summary|Executive Summary)[ \t]*#*[ \t]*$/im.exec(clean);
    const plan = /^#{1,2}[ \t]+(?:Discussion and Application|Journal Club (?:Discussion )?Questions(?: and Answers)?)[ \t]*#*[ \t]*$/im.exec(clean);
    if (!summary || !plan || plan.index <= summary.index) return null;
    const references = /^#{1,2}[ \t]+References[ \t]*#*[ \t]*$/im.exec(clean.slice(plan.index));
    const sections = [clean.slice(summary.index, plan.index),
        clean.slice(plan.index, references ? plan.index + references.index : undefined)];
    const contents = sections.map(section => section.replace(/^[ \t]*\|\|\|SECTION_[A-Z]+\|\|\|[ \t]*$/gm, '').trim());
    // A pair of headings alone cannot stand in for an incomplete model reply.
    if (contents.some(section => !section.split('\n').some(line => /^[^#|>\s].*\p{L}/u.test(line.trim())))) {
        return null;
    }
    return '|||SECTION_SUMMARY|||\n' + contents[0] + '\n|||SECTION_PLAN|||\n' + contents[1];
}

function readRetryAfter(response) {
    const header = response.headers.get('Retry-After')?.trim();
    if (!header || /^\d{1,6}$/.test(header)) return header;
    const retryTime = Date.parse(header);
    return Number.isFinite(retryTime) ? String(Math.max(0, Math.ceil((retryTime - Date.now()) / 1000))) : undefined;
}

async function generate(data, apiKey, takeQuota, fetcher) {
    const payload = buildGeminiBody(data);
    if (!payload) return reject(400, 'The AI request is invalid or exceeds the size limit.');
    if (!apiKey) return reject(503, 'The staging server needs an active Gemini API credential.');

    let failure = 503;
    let retryAfter;
    let previousModel;
    const journalAttempts = data.format === 'journal-report' ? [] : undefined;
    const deadline = Date.now() + (data.task === 'speech' ? 115_000 : 75_000);
    for (const [model, timeout] of attemptsByTask[data.task]) {
        if (model === previousModel && !transientStatuses.has(failure)) break;
        if (model === previousModel) {
            await new Promise(resolve => setTimeout(resolve, 500 + Math.random() * 300));
        } else if (previousModel && journalAttempts && transientStatuses.has(failure)) {
            const delay = Math.min(8_000, Math.max(2_000, 1_000 * Number(retryAfter ?? 0)) + Math.random() * 300);
            await new Promise(resolve => setTimeout(resolve, Math.min(delay, Math.max(0, deadline - Date.now() - timeout))));
        }
        previousModel = model;
        if (Date.now() >= deadline) break;
        const allowance = await takeQuota(model, modelLimits[model]);
        if (!allowance.allowed) {
            failure = 429;
            journalAttempts?.push({ model, outcome: 'local-quota' });
            retryAfter = allowance.retryAfter ? String(allowance.retryAfter) : undefined;
            continue;
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        const signal = AbortSignal.timeout(Math.min(remaining, timeout));
        const attemptPayload = journalAttempts && model === flashLite ? {
            ...payload,
            systemInstruction: { parts: [{ text: payload.systemInstruction.parts[0].text + '\n\n' + journalFallbackInstruction }] }
        } : payload;

        try {
            const upstream = await fetcher(
                `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
                    body: JSON.stringify(attemptPayload),
                    signal
                }
            );
            if (!upstream.ok) {
                failure = upstream.status;
                journalAttempts?.push({ model, outcome: 'upstream-http', status: failure });
                retryAfter = readRetryAfter(upstream);
                await upstream.body?.cancel().catch(() => {});
                if (!fallbackStatuses.has(failure)) break;
                continue;
            }

            const result = await upstream.json();
            const candidate = result.candidates?.[0];
            const parts = candidate?.content?.parts;
            if (data.task === 'speech') {
                const audio = parts?.find(part => part.inlineData?.data)?.inlineData;
                if (audio) return json({ audio, model });
            } else {
                if (candidate?.finishReason === 'MAX_TOKENS') {
                    journalAttempts?.push({ model, outcome: 'output-limit' });
                    failure = 422;
                    continue;
                }
                const text = parts?.filter(part => !part.thought && typeof part.text === 'string')
                    .map(part => part.text).join('').trim();
                if (text) {
                    if (hasDraftFormat(text, data)) return json({ text, model });
                    const recovered = journalAttempts && recoverJournalReport(text);
                    if (recovered) return json({ text: recovered, model });
                    journalAttempts?.push({ model, outcome: 'report-format' });
                    failure = 422;
                    continue;
                }
                if ((data.task === 'consult' || data.task === 'journal') &&
                    !result.promptFeedback?.blockReason &&
                    (!candidate?.finishReason || candidate.finishReason === 'STOP')) {
                    journalAttempts?.push({ model, outcome: 'empty-result' });
                    failure = 422;
                    continue;
                }
            }
            return reject(422, 'Gemini returned no usable output. Try rephrasing your request.');
        } catch (error) {
            failure = signal.aborted || error.name === 'TimeoutError' ? 504 : 502;
            const outcome = failure === 504 ? 'timeout' : error instanceof SyntaxError ? 'invalid-json' : 'transport';
            journalAttempts?.push({ model, outcome });
            retryAfter = undefined;
        }
    }
    if (journalAttempts) {
        // Keep prompts, response text, and credentials out of the failure log.
        console.warn('Journal synthesis failed', { attempts: journalAttempts });
        if (transientStatuses.has(failure) && failure !== 504) {
            return reject(503, 'Gemini could not finish the report. Try again when synthesis is available.');
        }
    }
    return gatewayError(failure, retryAfter);
}

export async function handleApi(request, { apiKey, takeQuota, fetcher = fetch }) {
    const url = new URL(request.url);
    if (!['/api/generate', '/api/journal/sources', '/api/journal/guideline'].includes(url.pathname)) {
        return reject(404, 'Unknown API route.');
    }
    if (request.headers.get('origin') && request.headers.get('origin') !== url.origin) {
        return reject(403, 'Open the portal to use its API.');
    }
    if (url.pathname === '/api/journal/guideline') {
        if (request.method !== 'GET') return reject(405, 'Use GET.', { Allow: 'GET' });
        return getGuidelinePdf(url.searchParams.get('path'), fetcher);
    }
    if (request.method !== 'POST') return reject(405, 'Use POST.', { Allow: 'POST' });
    const { data, error } = await readJson(request);
    if (error) return error;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return reject(400, 'The request is invalid.');
    if (url.pathname === '/api/journal/sources') {
        if (typeof data.topic !== 'string' || !data.topic.trim() || data.topic.length > 300 ||
            (data.scope !== undefined && (typeof data.scope !== 'string' || data.scope.length > 8000)) ||
            !['general', 'military'].includes(data.club)) {
            return reject(400, 'Enter a public research topic of 300 characters or fewer.');
        }
        try {
            return json(await findJournalSources(data.topic, data.club, fetcher, data.scope));
        } catch {
            return reject(503, 'The literature services are temporarily unavailable. Please try again.', { 'Retry-After': '5' });
        }
    }
    return generate(data, apiKey, takeQuota, fetcher);
}
