import assert from 'node:assert/strict';
import { handleApi } from './api.mjs';
import { memoryQuota } from './quota.mjs';
import { makeReportPrompt } from '../js/journal.js';

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) {
    throw new Error('Configure the MedCon Gemini credential before running the live smoke tests.');
}

const takeQuota = memoryQuota();

async function observeFetch(input, options) {
    const url = new URL(input);
    if (url.hostname !== 'generativelanguage.googleapis.com') return fetch(input, options);

    const model = url.pathname.split('/').at(-1).split(':')[0];
    const start = performance.now();
    const elapsed = () => Math.round(performance.now() - start);
    try {
        const response = await fetch(input, options);
        console.log(`Gemini ${model}: HTTP ${response.status} in ${elapsed()} ms.`);
        return response;
    } catch (error) {
        const outcome = options.signal?.aborted || error.name === 'TimeoutError' ? 'timed out' : 'network error';
        console.log(`Gemini ${model}: ${outcome} at ${elapsed()} ms.`);
        throw error;
    }
}

async function post(path, body) {
    const response = await handleApi(new Request(`http://127.0.0.1${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    }), { apiKey, takeQuota, fetcher: observeFetch });
    const data = await response.json();
    assert.ok(response.ok, `${path} returned HTTP ${response.status}. ${data.error}`);
    return data;
}

function generate(task, text, { format = 'text' } = {}) {
    return post('/api/generate', {
        task, format, contents: [{ role: 'user', parts: [{ text }] }]
    });
}

async function home() {
    const result = await generate('quick', 'This is a fictional connectivity test. Reply only with READY.');
    assert.match(result.text, /\bREADY\b/i);
    console.log(`Home chat passed with ${result.model}.`);
}

async function consult() {
    const intake = await generate('quick', 'This is a fictional educational vignette about intermittent mild headache. Return one clarifying question as strictly JSON, using the shape {"questions":[{"question":"...","options":["...","..."]}]}.', { format: 'json' });
    assert.ok(JSON.parse(intake.text).questions?.[0]?.question);
    const draft = await generate('consult', 'For this fictional teaching case with intermittent mild headache, return a brief educational case summary and one uncertainty as a JSON object with string keys "summary" and "uncertainty".', { format: 'json' });
    const parsed = JSON.parse(draft.text);
    assert.ok(parsed.summary && parsed.uncertainty);
    console.log(`Consult intake and draft passed with ${intake.model} and ${draft.model}.`);
}

async function journal(club, topic) {
    const { records } = await post('/api/journal/sources', { club, topic });
    const abstracts = records.filter(record => record.abstract);
    assert.ok(abstracts.length, `No PubMed abstracts were returned for the ${club} journal.`);
    if (club === 'military') {
        assert.ok(records.some(record => record.indexOnly), 'No official JTS link was retrieved.');
    }
    const prompt = makeReportPrompt(topic, 'Use an educational scope.', records, club === 'military');
    const report = await generate('journal', prompt, { format: 'journal-report' });
    assert.match(report.text, /\|\|\|SECTION_SUMMARY\|\|\|/);
    assert.match(report.text, /\|\|\|SECTION_REFS\|\|\|/);
    assert.ok(abstracts.some(record => report.text.includes(record.id)), 'The report did not cite a retrieved PubMed identifier.');
    console.log(`${club === 'military' ? 'Military' : 'General'} Journal Club passed with ${report.model} and ${abstracts.length} PubMed abstracts.`);
}

const tests = [
    ['Home', home],
    ['Consult', consult],
    ['General Journal Club', () => journal('general', 'thrombectomy large core ischemic stroke')],
    ['Military Journal Club', () => journal('military', 'heat acclimatization military')]
];
for (const [name, run] of tests) {
    try {
        console.log(`Testing ${name}.`);
        await run();
    } catch (error) {
        // Avoid printing response bodies or prompts, including in failed assertions.
        const message = error.message.split('\n')[0];
        const safeMessage = /^(?:\/api\/|No PubMed|No official JTS|The report did not cite)/.test(message)
            ? message : 'The response did not match the smoke-test contract.';
        console.error(`${name} failed. ${safeMessage}`);
        process.exitCode = 1;
    }
}
