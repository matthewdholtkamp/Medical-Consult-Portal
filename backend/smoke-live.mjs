import { fileURLToPath } from 'node:url';
import { trials } from './test/journal-sources.mjs';

const select2 = trials.find(trial => trial.name === 'SELECT2');
const article = select2.articles.find(({ pmid }) => pmid === select2.primary);
const citation = `[PMID:${article.pmid}]`;
const summaryMarker = '|||SECTION_SUMMARY|||';
const planMarker = '|||SECTION_PLAN|||';

export async function smokeJournal(portalOrigin) {
    const portal = URL.canParse(portalOrigin) ? new URL(portalOrigin) : null;
    const isLocalStaging = portal?.protocol === 'http:' && portal.hostname === '127.0.0.1';
    if (!portal || portal.href !== portal.origin + '/' || (portal.protocol !== 'https:' && !isLocalStaging)) {
        throw new Error('Set MEDCON_PORTAL_ORIGIN to the deployed HTTPS portal origin or local staging.');
    }

    const text = `Write a short educational journal club response based only on this saved trial summary.
${article.title} ${citation}
${article.abstract}

Start with ${summaryMarker} on its own line. Summarize the study design in one sentence and cite ${citation}.
Then put ${planMarker} on its own line and give one discussion question and a brief answer.
Do not infer effect sizes or give patient-specific guidance.`;
    const response = await fetch(new URL('/api/generate', portal), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: portal.origin },
        body: JSON.stringify({
            task: 'journal', format: 'journal-report', maxOutputTokens: 1024,
            contents: [{ role: 'user', parts: [{ text }] }]
        }),
        redirect: 'manual',
        signal: AbortSignal.timeout(85_000)
    });
    if (!response.ok) throw new Error(`Public Gemini gateway returned HTTP ${response.status}.`);

    const result = await response.json().catch(() => null);
    if (!/^gemini-[a-z0-9.-]+$/i.test(result?.model ?? '') || typeof result?.text !== 'string') {
        throw new Error('Public Gemini gateway returned an invalid response.');
    }
    const summaryStart = result.text.indexOf(summaryMarker);
    const planStart = result.text.indexOf(planMarker);
    const summary = result.text.slice(summaryStart + summaryMarker.length, planStart);
    const discussion = result.text.slice(planStart + planMarker.length).split('|||SECTION_REFS|||')[0];
    if (summaryStart < 0 || planStart <= summaryStart || !summary.includes(citation) || !discussion.trim()) {
        throw new Error('The live Journal Club response did not include the saved trial citation and discussion.');
    }
    return result.model;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    try {
        const model = await smokeJournal(process.env.MEDCON_PORTAL_ORIGIN);
        console.log(`Public Journal Club Gemini smoke passed with ${model} (one gateway request).`);
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
