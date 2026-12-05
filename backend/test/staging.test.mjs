import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { handleApi, modelLimits } from '../api.mjs';
import { reserveQuota } from '../quota.mjs';
import { smokeJournal } from '../smoke-live.mjs';
import { stagingServer } from '../stage.mjs';
import { fixtureFetch } from './fixtures.mjs';
import { formatJournalEvidenceBrief, groundJournalClaims, journalExportCitations, makeFollowUpPrompt, makeReportPrompt } from '../../js/journal.js';

const sample = {
    task: 'consult', contents: [{ role: 'user', parts: [{ text: 'Fictional testing only' }] }]
};
const post = (path, body, headers = {}) => new Request('http://127.0.0.1:4178' + path, {
    method: 'POST', body: JSON.stringify(body), headers: {
        'Content-Type': 'application/json', ...headers
    }
});

test('uses the approved server-side fallback when Hydrogen receives a quota error', async () => {
    const attempted = [];
    const response = await handleApi(post('/api/generate', { ...sample, tools: [{ google_search: {} }] }), {
        apiKey: 'unit-test-key', takeQuota: async () => ({ allowed: true }),
        fetcher: async (url, options) => {
            attempted.push(new URL(url).pathname);
            assert.equal(new URL(url).search, '');
            assert.equal(options.headers['x-goog-api-key'], 'unit-test-key');
            assert.equal(JSON.parse(options.body).tools, undefined);
            return attempted.length === 1 ? new Response(null, { status: 429 }) : fixtureFetch(url, options);
        }
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).model, 'gemini-3.5-flash-lite');
    assert.deepEqual(attempted, [
        '/v1beta/models/gemini-4-hydrogen:generateContent', '/v1beta/models/gemini-3.5-flash-lite:generateContent'
    ]);
});

test('consult generation moves straight to Flash-Lite after the stronger model times out', async () => {
    const attempted = [];
    const response = await handleApi(post('/api/generate', sample), {
        apiKey: 'unit-test-key',
        takeQuota: () => ({ allowed: true }),
        fetcher: (url, options) => {
            attempted.push(new URL(url).pathname.split('/').at(-1).split(':')[0]);
            if (attempted.length === 1) throw new DOMException('test deadline', 'TimeoutError');
            return fixtureFetch(url, options);
        }
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).model, 'gemini-3.5-flash-lite');
    assert.deepEqual(attempted, ['gemini-4-hydrogen', 'gemini-3.5-flash-lite']);
});

test('journal generation stops after one stronger attempt and one unavailable fallback', async () => {
    const attempted = [];
    const response = await handleApi(post('/api/generate', { ...sample, task: 'journal' }), {
        apiKey: 'unit-test-key',
        takeQuota: () => ({ allowed: true }),
        fetcher: (url, options) => {
            attempted.push(new URL(url).pathname.split('/').at(-1).split(':')[0]);
            assert.ok(options.signal instanceof AbortSignal);
            if (attempted.length === 1) throw new DOMException('test deadline', 'TimeoutError');
            return new Response(null, { status: 503 });
        }
    });
    assert.equal(response.status, 502);
    assert.deepEqual(attempted, ['gemini-4-hydrogen', 'gemini-3.5-flash-lite']);
});

test('a temporary journal provider failure is retryable and consumes at most two attempts', async t => {
    const attempts = [];
    const warnings = t.mock.method(console, 'warn', () => {});
    const response = await handleApi(post('/api/generate', { ...sample, task: 'journal', format: 'journal-report' }), {
        apiKey: 'unit-test-key',
        takeQuota: () => ({ allowed: true }),
        fetcher: url => {
            attempts.push(new URL(url).pathname.split('/').at(-1).split(':')[0]);
            return new Response('Unlogged upstream response body', { status: attempts.length === 1 ? 500 : 503 });
        }
    });
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /Try again/);
    assert.deepEqual(attempts, ['gemini-4-hydrogen', 'gemini-3.5-flash-lite']);
    assert.deepEqual(warnings.mock.calls[0].arguments, ['Journal synthesis failed', {
        attempts: [
            { model: 'gemini-4-hydrogen', outcome: 'upstream-http', status: 500 },
            { model: 'gemini-3.5-flash-lite', outcome: 'upstream-http', status: 503 }
        ]
    }]);
});

test('journal fallback waits for a short provider backoff and recovers a complete Markdown report', async () => {
    const attempts = [];
    const raw = [
        '# Journal Club Summary',
        'The primary trial [PMID:36762865] compared two groups for an educational discussion.',
        '## Discussion',
        'This discussion is part of the summary.',
        '# Discussion and application',
        '## What limits applicability?',
        'Compare the trial population with the proposed setting before applying the evidence.',
        '# References',
        'References are rendered from retrieved sources.'
    ].join('\n');
    const response = await handleApi(post('/api/generate', { ...sample, task: 'journal', format: 'journal-report' }), {
        apiKey: 'unit-test-key',
        takeQuota: () => ({ allowed: true }),
        fetcher: (input, { body }) => {
            const model = new URL(input).pathname.split('/').at(-1).split(':')[0];
            const payload = JSON.parse(body);
            attempts.push({ model, at: performance.now(), payload });
            if (attempts.length === 1) return new Response(null, { status: 503, headers: { 'Retry-After': '3' } });
            return Response.json({ candidates: [{ content: { parts: [{ text: raw }] }, finishReason: 'STOP' }] });
        }
    });
    assert.equal(response.status, 200);
    const { model, text } = await response.json();
    assert.equal(model, 'gemini-3.5-flash-lite');
    assert.deepEqual(attempts.map(attempt => attempt.model), ['gemini-4-hydrogen', 'gemini-3.5-flash-lite']);
    assert.ok(attempts[1].at - attempts[0].at >= 2_950, 'the fallback should honor the provider delay');
    assert.deepEqual(attempts[1].payload.contents, attempts[0].payload.contents);
    assert.match(attempts[1].payload.systemInstruction.parts[0].text, /complete concise journal report/);
    assert.match(text, /SECTION_SUMMARY\|\|\|[\s\S]*part of the summary[\s\S]*SECTION_PLAN\|\|\|[\s\S]*limits applicability/);
    assert.doesNotMatch(text, /References are rendered/);
});

test('journal recovery rejects headings-only and token-truncated replies', async t => {
    const headings = '# Journal Club Summary\n# Discussion and application\n## What is missing?';
    const warns = t.mock.method(console, 'warn', () => {});
    const original = headings.replace('\n# Discussion', '\nA study abstract was available.\n# Discussion') + '\nA partial answer follows.';
    const statuses = [];
    const response = await handleApi(post('/api/generate', { ...sample, task: 'journal', format: 'journal-report' }), {
        apiKey: 'unit-test-key',
        takeQuota: () => ({ allowed: true }),
        fetcher: () => {
            const first = statuses.length === 0;
            const finishReason = first ? 'STOP' : 'MAX_TOKENS';
            statuses.push(finishReason);
            return Response.json({ candidates: [{ content: { parts: [{ text: first ? headings : original }] }, finishReason }] });
        }
    });
    assert.equal(response.status, 422);
    assert.deepEqual(statuses, ['STOP', 'MAX_TOKENS']);
    assert.deepEqual(warns.mock.calls[0].arguments[1].attempts.map(attempt => attempt.outcome),
        ['report-format', 'output-limit']);
});

test('structured drafts fall back on malformed, empty, or incomplete replies', async () => {
    const report = '|||SECTION_SUMMARY|||Summary\n|||SECTION_PLAN|||Plan\n|||SECTION_REFS|||[PMID:12345678]';
    for (const [task, format, first, recovered] of [
        ['consult', 'json', 'Invalid JSON', '{"summary":"A fictional consult draft"}'],
        ['journal', 'journal-report', '|||SECTION_SUMMARY|||Only a summary', report],
        ['journal', 'journal-report', '', report]
    ]) {
        const calls = [];
        const response = await handleApi(post('/api/generate', { ...sample, task, format }), {
            apiKey: 'unit-test-key', takeQuota: () => ({ allowed: true }),
            fetcher: url => {
                calls.push(new URL(url).pathname.split('/').at(-1).split(':')[0]);
                const text = calls.length === 1 ? first : recovered;
                return Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
            }
        });
        assert.deepEqual(calls, ['gemini-4-hydrogen', 'gemini-3.5-flash-lite']);
        assert.deepEqual(await response.json(), { text: recovered, model: 'gemini-3.5-flash-lite' });
    }
});

test('a complete journal summary and discussion is usable when the model omits the optional references marker', async () => {
    const text = '|||SECTION_SUMMARY|||Evidence appraisal [PMID:12345678].\n|||SECTION_PLAN|||Discussion questions and answers.';
    const response = await handleApi(post('/api/generate', { ...sample, task: 'journal', format: 'journal-report' }), {
        apiKey: 'unit-test-key', takeQuota: async () => ({ allowed: true }),
        fetcher: () => Response.json({ candidates: [{ content: { parts: [{ text }] } }] })
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).text, text);
});

test('quick generation retries a gateway error once and keeps its configured model', async () => {
    let calls = 0;
    const response = await handleApi(post('/api/generate', { ...sample, task: 'quick' }), {
        apiKey: 'unit-test-key',
        takeQuota: () => ({ allowed: true }),
        fetcher: (url, options) => {
            assert.match(url, /gemini-3\.5-flash-lite:generateContent$/);
            return ++calls === 1 ? new Response(null, { status: 502 }) : fixtureFetch(url, options);
        }
    });
    assert.equal(response.status, 200);
    assert.equal(calls, 2);
});

test('an output-limit error falls back, while a credential rejection stops immediately', async () => {
    let calls = 0;
    const run = fetcher => handleApi(post('/api/generate', { ...sample, task: 'journal' }), {
        apiKey: 'unit-test-key', takeQuota: () => ({ allowed: true }), fetcher
    });
    const recovered = await run((url, options) => ++calls === 1
        ? Response.json({ candidates: [{ finishReason: 'MAX_TOKENS' }] })
        : fixtureFetch(url, options));
    assert.equal(recovered.status, 200);
    assert.equal((await recovered.json()).model, 'gemini-3.5-flash-lite');

    calls = 0;
    const rejected = await run(() => {
        calls++;
        return new Response(null, { status: 403 });
    });
    assert.equal(rejected.status, 502);
    assert.match((await rejected.json()).error, /credential/);
    assert.equal(calls, 1);
});

test('military reports send five whole abstracts and retain official JTS index entries', () => {
    const abstracts = Array.from({ length: 10 }, (_, index) => ({
        id: `PMID:${100 + index}`, title: `Record ${index}`, abstract: `Full abstract ${index}`
    }));
    const records = [...abstracts, { id: 'JTS:1', title: 'Heat Injury', indexOnly: true }];
    const prompt = makeReportPrompt('heat acclimatization', '', records, true);
    assert.match(prompt, /"id":"PMID:104".*"abstract":"Full abstract 4"/);
    assert.doesNotMatch(prompt, /"id":"PMID:105"/);
    assert.match(prompt, /"id":"JTS:1"/);
    assert.equal(records.length, 11);
});

test('reports and follow-ups carry extracted JTS PDF pages and preserve journal club appraisal', () => {
    const records = [{
        id: 'JTS:1', title: 'Staging document', url: 'https://jts.health.mil/assets/docs/cpgs/test.pdf',
        pages: [{ number: 5, text: 'Retrieved text from physical PDF page five.' }]
    }, { id: 'JTS:2', title: 'Index only', indexOnly: true }];
    const draft = makeReportPrompt('training topic', '', records, true);
    const followUp = makeFollowUpPrompt('What could change practice?', 'Previous draft', records);
    for (const prompt of [draft, followUp]) {
        assert.match(prompt, /"cite":"\[JTS:1:p5\]","text":"Retrieved text from physical PDF page five."/);
        assert.match(prompt, /"id":"JTS:2","title":"Index only","note":"Official index entry only/);
        assert.doesNotMatch(prompt, /test\.pdf/);
    }
    assert.match(draft, /Critical appraisal/);
    assert.match(draft, /practice change/);
    assert.match(draft, /extrapolations/);
    assert.match(draft, /questions with reasoned answers/);
    assert.equal(
        journalExportCitations('Verified [JTS:1:p5]. Fabricated [JTS:1:p99].', records),
        'Verified [JTS PDF page 5](<https://jts.health.mil/assets/docs/cpgs/test.pdf#page=5>). Fabricated [JTS page citation unverified].'
    );
});

test('the offline evidence brief preserves retrieved text, source links and verified JTS page references', () => {
    const records = [{
        id: 'PMID:12345678', title: 'Research fixture', journal: 'Test Journal', year: '2025',
        abstract: 'Retrieved study abstract.', url: 'https://pubmed.ncbi.nlm.nih.gov/12345678/'
    }, {
        id: 'JTS:1', title: 'Guideline fixture', url: 'https://jts.health.mil/assets/docs/cpgs/test.pdf',
        pages: [{ number: 5, text: 'Retrieved text from PDF page five.' }]
    }, {
        id: 'JTS:index', title: 'Guidelines directory', url: 'https://jts.health.mil/index.cfm/CPGs/cpgs', indexOnly: true
    }];
    const brief = formatJournalEvidenceBrief('Public training question', 'Eligibility and follow-up', {
        records, unavailable: ['PubMed page lookup']
    });
    assert.match(brief, /Topic\nPublic training question\n\nScope\nEligibility and follow-up/);
    assert.match(brief, /Sources temporarily unavailable\nPubMed page lookup/);
    assert.match(brief, /PubMed abstract as retrieved\nRetrieved study abstract\./);
    assert.match(brief, /JTS PDF page 5\nhttps:\/\/jts.health.mil\/assets\/docs\/cpgs\/test.pdf#page=5\nRetrieved text from PDF page five\./);
    assert.match(brief, /Guidelines directory[\s\S]*This lookup contains the link only/);
    assert.match(brief, /Discussion prompts/);
});

test('guideline grounding preserves exact qualifiers and dates and replaces unsupported page claims', () => {
    const records = [{ id: 'JTS:1', title: 'Official guideline', publicationDate: '17 Feb 2026',
        pages: [{ number: 9, text: 'Continuous temperature monitoring is preferred when clinically feasible.' }] }];
    const draft = [
        '|||SECTION_SUMMARY|||', 'JTS (2023) mandates continuous monitoring. [JTS:1:p9]',
        '> "Continuous temperature monitoring is preferred" [JTS:1:p9]',
        '> "Continuous temperature monitoring is mandatory." [JTS:1:p9]',
        'Wrong page [JTS:1:p99]', '|||SECTION_PLAN|||', 'What limits generalizability?'
    ].join('\n');
    const grounded = groundJournalClaims(draft, records, 'monitoring', true);
    assert.match(grounded, /“Continuous temperature monitoring is preferred when clinically feasible\.” \[JTS:1:p9\]/);
    assert.match(grounded, /Official guideline \(17 Feb 2026\)/);
    assert.match(grounded, /What limits generalizability\?/);
    assert.match(grounded, /Facilitator questions/);
    assert.doesNotMatch(grounded, /critical|mandates|mandatory|2023|p99/);
    assert.match(groundJournalClaims('JTS (2023) mandates monitoring.', records, 'monitoring', true),
        /Verified guideline excerpt[\s\S]*preferred when clinically feasible/);
});

test('the Military report separates verified guidance from setting-specific appraisal', () => {
    const raw = [
        '## Critical appraisal',
        'The JTS mandates an unsupported protocol. **Evidence limits:** The excerpt contains no comparative outcome data.',
        'The JTS mandates another unsupported protocol. **Applicability:** Equipment availability changes how feasible monitoring would be.',
        'Applicability breaks down when transport capacity differs. The JTS mandates an unsupported intervention.',
        '## What could change practice?',
        'The evidence needs a comparable transfer population and relevant patient outcomes.'
    ].join('\n');
    const grounded = groundJournalClaims(raw, [], '', true);
    assert.doesNotMatch(grounded, /mandates|unsupported protocol/);
    assert.match(grounded, /\*\*Evidence limits:\*\* The excerpt contains no comparative outcome data\./);
    assert.match(grounded, /\*\*Applicability:\*\* Equipment availability/);
    assert.match(grounded, /Applicability breaks down when transport capacity differs\./);
    assert.match(grounded, /## What could change practice\?/);
    const prompt = makeReportPrompt('public teaching topic', 'transport setting', [], true);
    assert.match(prompt, /### Guideline evidence/);
    assert.match(prompt, /### Applicability and evidence limits/);
    assert.match(prompt, /direct answer, explain its evidence/);
    assert.doesNotMatch(makeReportPrompt('public teaching topic', '', [], false), /### Guideline evidence/);
});

test('a fallback excerpt excludes PDF list fragments and the repeated guideline title', () => {
    const title = 'Example Guide to Monitoring and Transport';
    const grounded = groundJournalClaims('', [{
        id: 'JTS:1', title, publicationDate: '17 Feb 2026',
        pages: [{ number: 3, text: title + '. Incomplete side column ▪ Disconnected list entry ' +
            '▪ The document describes monitoring limits in the setting evaluated.' }]
    }], 'example guide monitoring transport', true);
    assert.match(grounded, /“The document describes monitoring limits in the setting evaluated\.” \[JTS:1:p3\]/);
    assert.doesNotMatch(grounded, /“Example Guide|Incomplete side column|Disconnected list entry/);
});

test('a named primary trial and the title-matched JTS guideline lead their results', async () => {
    const idList = Response.json({ esearchresult: { idlist: ['98765431', '98765432'] } });
    let sawTrialQuery = false;
    const response = await handleApi(post('/api/journal/sources', {
        club: 'military', topic: 'burn care resuscitation thermal injury', scope: 'Focus on the EXAMPLE2 primary trial.'
    }), { fetcher: async input => {
        const url = new URL(input);
        if (url.hostname === 'jts.health.mil') return new Response(`
            <a href="/assets/docs/cpgs/Damage_Control_Resuscitation.pdf">Damage Control Resuscitation</a>, 03 Feb 2025
            <a href="/assets/docs/cpgs/Burn_Care.pdf">Burn Care</a>, 10 June 2025`);
        if (url.pathname.endsWith('esearch.fcgi')) {
            if (url.searchParams.get('term').includes('"example2"[tiab]')) sawTrialQuery = true;
            return idList.clone();
        }
        return new Response(`<PubmedArticleSet>
          <PubmedArticle><PMID>98765431</PMID><ArticleTitle>Resuscitation in thermal injury: An EXAMPLE2 subanalysis</ArticleTitle><AbstractText>This was a randomized controlled trial involving burn care resuscitation and thermal injury.</AbstractText></PubmedArticle>
          <PubmedArticle><PMID>98765432</PMID><ArticleTitle>Primary outcomes in the intervention trial</ArticleTitle><AbstractText>In the EXAMPLE2 trial, we randomly assigned eligible participants.</AbstractText></PubmedArticle>
        </PubmedArticleSet>`);
    } });
    const { records } = await response.json();
    assert.ok(sawTrialQuery);
    assert.equal(records[0].id, 'PMID:98765432');
    assert.equal(records.find(record => record.guidelinePdf).title, 'Burn Care');
    assert.equal(records.find(record => record.guidelinePdf).publicationDate, '10 June 2025');
});

test('Europe PMC searches the named trial with topic title terms and enough results to rank primary studies', async () => {
    const response = await handleApi(post('/api/journal/sources', {
        club: 'general', topic: 'therapy kidney disease',
        scope: 'Compare criteria from ICU and other settings. Focus on the EXAMPLE2 trial.'
    }), { fetcher: async input => {
        const url = new URL(input);
        if (url.hostname === 'eutils.ncbi.nlm.nih.gov') {
            assert.match(url.searchParams.get('term'), /"example2"\[tiab\]/);
            assert.doesNotMatch(url.searchParams.get('term'), /"icu"\[tiab\]/);
            return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
        }
        assert.equal(url.hostname, 'www.ebi.ac.uk');
        assert.match(url.searchParams.get('query'), /TITLE_ABS:"example2".*TITLE:"therapy".*TITLE:"kidney"/);
        assert.equal(url.searchParams.get('pageSize'), '24');
        return Response.json({ hitCount: 2, resultList: { result: [
            { pmid: '98765431', source: 'MED', title: 'An EXAMPLE2 secondary analysis', abstractText: 'Supplementary outcome analysis.' },
            { pmid: '98765432', source: 'MED', title: 'Therapy for kidney disease', abstractText: 'In EXAMPLE2, we randomly assigned participants.' }
        ] } });
    } });
    const { records } = await response.json();
    assert.equal(response.status, 200);
    assert.equal(records[0].id, 'PMID:98765432');
});

test('guideline PDF requests stay inside the official directory and accept only bounded PDF responses', async () => {
    const request = path => new Request('http://localhost/api/journal/guideline?' + new URLSearchParams({ path }));
    const invalidPaths = ['https://example.test/test.pdf', '/assets/docs/private/test.pdf',
        '/assets/docs/cpgs/%2e%2e%2Ftest.pdf', '/assets/docs/cpgs/test.pdf?next=other', '/assets/docs/cpgs/notes.html'];
    for (const path of invalidPaths) {
        assert.equal((await handleApi(request(path), {
            fetcher: () => assert.fail('Invalid URLs must not reach the upstream')
        })).status, 400);
    }
    const path = '/assets/docs/cpgs/Training%20Guideline.pdf';
    const pdf = '%PDF-test';
    const response = await handleApi(request(path), { fetcher: (url, options) => {
        assert.equal(url.href, 'https://jts.health.mil' + path);
        assert.equal(options.redirect, 'manual');
        return new Response(pdf, { headers: { 'Content-Type': 'application/pdf', 'Content-Length': String(pdf.length) } });
    } });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), pdf);
    assert.equal((await handleApi(request(path), { fetcher: () =>
        Response.redirect('https://example.test/not-an-official-guideline.pdf')
    })).status, 503);
    assert.equal((await handleApi(request(path), { fetcher: () => new Response('html', {
        headers: { 'Content-Type': 'text/html', 'Content-Length': '4' }
    }) })).status, 503);
});

test('a local minute cap consumes no upstream call and returns Retry-After', async () => {
    const response = await handleApi(post('/api/generate', sample), {
        apiKey: 'unit-test-key', takeQuota: async () => ({ allowed: false, retryAfter: 12 }),
        fetcher: () => assert.fail('Quota enforcement must occur before calling Google')
    });
    assert.equal(response.status, 429);
    assert.equal(response.headers.get('Retry-After'), '12');
});

test('the daily rate limit resets at midnight Pacific and preserves the rolling minute', () => {
    const now = Date.parse('2026-11-29T07:59:59Z');
    const limits = modelLimits['gemini-4-hydrogen'];
    const cap = { day: '2026-11-28', count: limits.day, starts: [now - 2000] };
    assert.equal(reserveQuota(cap, limits, now).allowed, false);
    const afterMidnight = reserveQuota(cap, limits, now + 2000);
    assert.equal(afterMidnight.state.count, 1);
    assert.deepEqual(afterMidnight.state.starts, [now - 2000, now + 2000]);
});

test('blocked origin and missing secret are explicit and make no upstream call', async () => {
    const settings = { fetcher: () => assert.fail('Must not call the provider') };
    const crossOrigin = await handleApi(post('/api/generate', sample, { Origin: 'https://example.test' }), settings);
    assert.equal(crossOrigin.status, 403);
    const missingKey = await handleApi(post('/api/generate', sample), settings);
    assert.equal(missingKey.status, 503);
    assert.match((await missingKey.json()).error, /credential/);
});

test('both journal source routes return canonical PubMed links and include JTS only for military', async () => {
    for (const club of ['general', 'military']) {
        const request = post('/api/journal/sources', { club, topic: 'heat acclimatization' });
        const response = await handleApi(request, { fetcher: fixtureFetch });
        assert.equal(response.status, 200);
        const { records } = await response.json();
        assert.equal(records[0].url, 'https://pubmed.ncbi.nlm.nih.gov/12345678/');
        assert.equal(records[0].year, '2025');
        assert.equal(records[0].abstract, 'This is a synthetic fixture for testing the portal.');
        assert.equal(records.some(record => record.indexOnly), club === 'military');
        assert.equal(records.some(record => record.url.endsWith('/Hosted_Heat.pdf')), false);
        assert.equal(records.some(record => record.url.endsWith('/K9_Heat_Fixture.pdf')), false);
    }
    const canine = await handleApi(post('/api/journal/sources', {
        club: 'military', topic: 'K9 heat acclimatization'
    }), { fetcher: fixtureFetch });
    const { records } = await canine.json();
    assert.ok(records.some(record => record.url.endsWith('/K9_Heat_Fixture.pdf')));
    assert.equal(records.some(record => record.url.endsWith('/Heat_Fixture.pdf')), false);
});

test('sources recover from PubMed gateway errors and network timeouts before using the fallback', async () => {
    const calls = [];
    const response = await handleApi(post('/api/journal/sources', {
        club: 'general', topic: 'heat acclimatization'
    }), {
        fetcher: (url, options) => {
            assert.equal(url.hostname, 'eutils.ncbi.nlm.nih.gov');
            const step = url.pathname.split('/').at(-1);
            calls.push(step);
            if (calls.length === 1) return new Response(null, { status: 502, headers: { 'Retry-After': '0' } });
            if (calls.length === 3) throw new DOMException('test deadline', 'TimeoutError');
            return fixtureFetch(url, options);
        }
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).records[0].id, 'PMID:12345678');
    assert.deepEqual(calls, ['esearch.fcgi', 'esearch.fcgi', 'efetch.fcgi', 'efetch.fcgi']);
});

test('both clubs can use Europe PMC when PubMed is unavailable and retain canonical citations', async () => {
    const article = {
        source: 'MED', pmid: '87654321', title: 'Heat &amp; exercise',
        pubYear: '2025', journalInfo: { journal: { title: 'Fixture Journal' } },
        abstractText: '<p>Evidence from a test fixture.</p>'
    };
    for (const club of ['general', 'military']) {
        let pubMedCalls = 0;
        const response = await handleApi(post('/api/journal/sources', {
            club, topic: 'heat acclimatization'
        }), {
            fetcher: (input, options) => {
                const url = new URL(input);
                if (url.hostname === 'eutils.ncbi.nlm.nih.gov') {
                    pubMedCalls++;
                    return club === 'general'
                        ? new Response(null, { status: 429, headers: { 'Retry-After': '60' } })
                        : url.pathname.endsWith('esearch.fcgi') ? fixtureFetch(url, options)
                            : new Response('Malformed result', { status: 200 });
                }
                if (url.hostname === 'jts.health.mil') return fixtureFetch(url, options);
                assert.equal(url.hostname, 'www.ebi.ac.uk');
                assert.match(url.searchParams.get('query'), /SRC:MED AND HAS_ABSTRACT:y/);
                assert.match(url.searchParams.get('query'), /NOT \(PUB_TYPE:"retracted publication"/);
                assert.equal(url.searchParams.get('resultType'), 'core');
                return Response.json({ hitCount: 4, resultList: { result: [
                    article, article,
                    { ...article, pmid: '87654322', pubTypeList: { pubType: ['Retracted Publication'] } },
                    { ...article, pmid: '87654323', source: 'PPR' }
                ] } });
            }
        });
        assert.equal(response.status, 200);
        const { records, unavailable } = await response.json();
        assert.deepEqual(unavailable, []);
        assert.equal(pubMedCalls, club === 'general' ? 1 : 2);
        assert.deepEqual(records.filter(record => !record.indexOnly), [{
            id: 'PMID:87654321', title: 'Heat & exercise', year: '2025', journal: 'Fixture Journal',
            abstract: 'Evidence from a test fixture.', url: 'https://pubmed.ncbi.nlm.nih.gov/87654321/'
        }]);
        assert.equal(records.some(record => record.indexOnly), club === 'military');
    }
});

test('source lookup distinguishes no matches from an outage and preserves available JTS links', async () => {
    const run = (club, fetcher) => handleApi(post('/api/journal/sources', {
        club, topic: 'heat acclimatization'
    }), { fetcher });
    const noMatches = await run('general', url => {
        assert.equal(url.hostname, 'eutils.ncbi.nlm.nih.gov');
        return Response.json({ esearchresult: { idlist: [] } });
    });
    assert.equal(noMatches.status, 200);
    assert.deepEqual(await noMatches.json(), { records: [], unavailable: [] });

    const unavailable = (input, options) => new URL(input).hostname === 'jts.health.mil'
        ? fixtureFetch(input, options) : new Response(null, { status: 503, headers: { 'Retry-After': '60' } });
    const general = await run('general', unavailable);
    assert.equal(general.status, 503);
    assert.match(general.headers.get('Retry-After'), /^\d+$/);
    const military = await run('military', unavailable);
    assert.equal(military.status, 200);
    const { records, unavailable: providers } = await military.json();
    assert.deepEqual(providers, ['PubMed']);
    assert.ok(records.length && records.every(record => record.indexOnly));
});

test('staging serves all public page routes and excludes archives and credentials', async t => {
    const server = stagingServer({ apiKey: 'unit-test-key', fetcher: fixtureFetch });
    t.after(() => server.close());
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    const pages = (await readdir(new URL('../../', import.meta.url)))
        .filter(name => name.endsWith('.html') && name !== 'debug_key.html');
    assert.equal(pages.length, 34);
    for (const page of ['/', ...pages]) {
        const response = await fetch(new URL(page, base), { method: 'HEAD' });
        assert.equal(response.status, 200, page);
        assert.match(response.headers.get('Content-Type'), /^text\/html/);
    }
    for (const path of ['/archive/Baseindex.html', '/backend/api.mjs', '/debug_key.html', '/js/config.js', '/.env']) {
        assert.equal((await fetch(base + path, { method: 'HEAD' })).status, 404, path);
    }
});

test('the post-deploy smoke makes one journal request through the staging gateway', async t => {
    let requests = 0;
    const server = stagingServer({
        apiKey: 'unit-test-key',
        fetcher: (input, { body }) => {
            requests++;
            assert.equal(new URL(input).hostname, 'generativelanguage.googleapis.com');
            assert.match(JSON.parse(body).contents[0].parts[0].text, /\[PMID:36762865\]/);
            const text = '|||SECTION_SUMMARY|||A randomized trial [PMID:36762865].\n' +
                '|||SECTION_PLAN|||What limits applicability? Compare the trial population with the group under discussion.';
            return Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
        }
    });
    t.after(() => server.close());
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    assert.match(await smokeJournal(origin), /^gemini-/);
    assert.equal(requests, 1);
});
