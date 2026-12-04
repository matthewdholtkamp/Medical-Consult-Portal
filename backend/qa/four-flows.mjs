import assert from 'node:assert/strict';
import { appendFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { guidelines, trials } from '../test/journal-sources.mjs';

const origin = new URL(process.env.MEDCON_PORTAL_ORIGIN);
assert.ok(origin.protocol === 'https:' ||
    (origin.protocol === 'http:' && origin.hostname === '127.0.0.1'), 'Use HTTPS or loopback staging.');
assert.equal(origin.href, origin.origin + '/', 'Supply the portal origin without a path.');
const entry = new URL(process.env.MEDCON_ENTRY_URL || origin);
assert.ok(entry.protocol === 'https:' || entry.origin === origin.origin, 'Use HTTPS for the public entry page.');

const channel = process.env.MEDCON_BROWSER_CHANNEL;
const browser = await chromium.launch(channel ? { channel } : {});
const results = [];
const countWords = text => text.trim().split(/\s+/).filter(Boolean).length;
const general = trials.find(trial => trial.name === 'SELECT2');
const military = guidelines.find(guideline => guideline.name === 'Burn Care');

try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);

    async function open(path) {
        const response = await page.goto(new URL(path, origin).href, { waitUntil: 'domcontentloaded' });
        assert.equal(response?.status(), 200, 'The public portal page returned an error.');
        assert.equal(new URL(page.url()).origin, origin.origin, 'The route redirected off the public portal.');
    }

    async function waitForOutput(output, error, timeout) {
        const result = page.locator(output).first();
        const alert = page.locator(error).first();
        await result.or(alert).first().waitFor({ state: 'visible', timeout });
        if (!(await result.isVisible())) throw new Error(await alert.innerText());
        return result;
    }

    async function check(name, task, run) {
        const result = { name, passed: false, calls: [] };
        const pending = [];
        const recordResponse = response => {
            if (response.url() !== new URL('/api/generate', origin).href || response.request().method() !== 'POST') return;
            const call = { task: response.request().postDataJSON().task, status: response.status() };
            result.calls.push(call);
            pending.push(response.json().then(data => { call.model = data?.model; }).catch(() => {}));
        };
        page.on('response', recordResponse);
        const started = Date.now();
        try {
            result.output = await run();
            await Promise.all(pending);
            assert.ok(result.calls.some(call => call.task === task && call.status === 200 && /^gemini-/.test(call.model)),
                'The displayed result has no successful Gemini response.');
            result.passed = true;
        } catch (error) {
            result.error = error.message.split('\n')[0];
        } finally {
            page.off('response', recordResponse);
            await Promise.all(pending);
            result.seconds = Math.round((Date.now() - started) / 1000);
            results.push(result);
            console.log(JSON.stringify(result));
        }
    }

    await check('Home', 'quick', async () => {
        const response = await page.goto(entry.href, { waitUntil: 'domcontentloaded' });
        assert.equal(response?.status(), 200, 'The public entry page did not load.');
        await page.waitForURL(origin.href);
        await page.waitForFunction(() => typeof window.askDrHoltkamp === 'function');
        const notice = page.locator('#disclaimerModal');
        if (await notice.isVisible()) {
            await page.locator('#ackCheckbox').check();
            await page.locator('#ackBtn').click();
            await notice.waitFor({ state: 'hidden' });
        }
        await page.locator('#sample-case').click();
        assert.match(await page.locator('#chatInput').inputValue(), /fictional/i);
        await page.locator('#askBtn').click();
        const answer = await waitForOutput('#conversationHistory [id^="response-content-"]:visible',
            '#conversationHistory [role="alert"]:visible', 45_000);
        const text = await answer.innerText();
        assert.match(text, /ankle/i);
        assert.ok(countWords(text) >= 20, 'The home answer is empty or incomplete.');
        return { words: countWords(text) };
    });

    await check('Neurology consult', 'consult', async () => {
        await open('/neurology.html');
        await page.locator('#clinical-vignette').fill(
            'Fictional teaching case. A 28-year-old adult reports three gradually developing headaches over two months. ' +
            'Each lasts several hours with light sensitivity and nausea. They feel well between episodes. ' +
            'The fictional exam is nonfocal. No sudden onset or new weakness.'
        );
        await page.locator('#intake-submit-btn').click();
        await waitForOutput('#section-questions:visible', '#error-message-intake:visible', 50_000);
        const questions = await page.locator('#questions-container input[type="text"]').count();
        assert.ok(questions > 0, 'The consult did not return intake questions.');
        await page.locator('#questions-form button[type="submit"]').click();
        await waitForOutput('#section-review:visible', '#error-message-questions:visible', 85_000);
        assert.match(await page.locator('#review-diagnosis').innerText(), /headache|migraine/i);
        await page.locator('#review-continue-btn').click();
        const note = await page.locator('#section-final:visible #final-note-content').innerText();
        assert.match(note, /NEUROLOGY CONSULTATION NOTE[\s\S]+ASSESSMENT & LOCALIZATION:[\s\S]+\bPLAN:/);
        assert.ok(countWords(note) >= 60, 'The displayed consult note is incomplete.');
        return { questions, words: countWords(note) };
    });

    for (const club of [
        { name: 'General Journal Club', path: '/journalclub.html', benchmark: general },
        { name: 'Military Journal Club', path: '/journalclub_mil.html', benchmark: military }
    ]) {
        await check(club.name, 'journal', async () => {
            await open(club.path);
            await page.locator('#initialQuestion').fill(club.benchmark.topic);
            await page.locator('#btnRefine').click();
            await page.locator('#dynamicInputs input').first().fill(club.benchmark.scope, { timeout: 50_000 });
            await page.locator('#btnGenerate').click();
            try {
                await waitForOutput('#results:visible', '#retryJournalRequest:visible', 160_000);
            } catch (error) {
                const status = await page.locator('#generationStatus').textContent().catch(() => '');
                if (status) throw new Error(status);
                throw error;
            }
            assert.equal((await page.locator('#generationStatus').innerText()).trim(), 'Report ready.');
            const summary = await page.locator('#summaryContent:visible').innerText();
            await page.locator('button[data-target="plan"]').click();
            const discussion = await page.locator('#planContent:visible').innerText();
            await page.locator('button[data-target="refs"]').click();
            const refs = await page.locator('#refsContent:visible').innerText();
            assert.ok(countWords(summary) >= 100 && countWords(discussion) >= 35, 'The report is incomplete.');
            const output = { words: countWords(summary) + countWords(discussion) };
            if (club.benchmark === general) {
                assert.ok(refs.includes('PMID:' + general.primary), 'The SELECT2 primary trial was missing.');
            } else {
                const pdf = new URL(military.url);
                pdf.hash = '';
                const links = await page.locator('#summaryContent a[href*="#page="], #planContent a[href*="#page="]')
                    .evaluateAll(anchors => [...new Set(anchors.map(anchor => anchor.href))]);
                output.guidelinePages = links.filter(url => url.startsWith(pdf.href + '#page='));
                assert.ok(output.guidelinePages.length, 'The report was missing a linked Burn Care PDF page.');
            }
            return output;
        });
    }

    const signedOut = !(await context.cookies(origin.href)).some(cookie => /session|identity|auth/i.test(cookie.name));
    const allPassed = signedOut && results.length === 4 && results.every(result => result.passed);
    const headings = ['| Flow | Result | Seconds |', '| --- | --- | --- |'];
    const rows = results.map(result => '| ' + result.name + ' | ' + (result.passed ? 'Pass' : 'Fail') + ' | ' + result.seconds + ' |');
    const summary = (allPassed ? 'All four passed in one signed-out run.' : 'The four-flow run did not pass.') +
        '\n\n' + [...headings, ...rows].join('\n') + '\n';
    console.log(summary);
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
    process.exitCode = allPassed ? 0 : 1;
} finally {
    await browser.close();
}
