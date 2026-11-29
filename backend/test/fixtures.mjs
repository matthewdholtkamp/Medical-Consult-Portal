const id = '12345678';
const pubMed = `<PubmedArticleSet><PubmedArticle><MedlineCitation>
    <PMID Version="1">${id}</PMID><Article><Journal><JournalIssue><PubDate><Year>2025</Year></PubDate>
    </JournalIssue><Title>Simulated Journal</Title></Journal>
    <ArticleTitle>Educational browser-test record</ArticleTitle>
    <Abstract><AbstractText Label="RESULTS">This is a synthetic fixture for testing the portal.</AbstractText></Abstract>
    </Article></MedlineCitation></PubmedArticle></PubmedArticleSet>`;
const jts = `<a href="/assets/docs/cpgs/Heat_Fixture.pdf">Heat acclimatization fixture</a>
    <a href="/assets/docs/cpgs/K9_Heat_Fixture.pdf">Heat acclimatization fixture</a>
    <b>HOSTED GUIDELINES</b><ul><li><a href="/assets/docs/cpgs/Hosted_Heat.pdf">Heat acclimatization hosted guideline</a></li></ul>`;

export function fixtureFetch(input, options) {
    const url = new URL(input);
    if (url.hostname === 'eutils.ncbi.nlm.nih.gov') {
        return Promise.resolve(url.pathname.endsWith('esearch.fcgi')
            ? Response.json({ esearchresult: { idlist: [id] } }) : new Response(pubMed));
    }
    if (url.hostname === 'jts.health.mil') return Promise.resolve(new Response(jts));
    const payload = JSON.parse(options.body);
    const system = payload.systemInstruction?.parts[0].text ?? '';
    const question = payload.contents.at(-1).parts[0].text;
    if (payload.generationConfig.responseModalities?.includes('AUDIO')) {
        return Promise.resolve(Response.json({
            candidates: [{ content: { parts: [{ inlineData: { data: 'AAAAAA==', mimeType: 'audio/pcm' } }] } }]
        }));
    }
    let text = 'Fixture response for fictional testing.';
    if (payload.generationConfig.responseMimeType === 'application/json') {
        if (/follow-up questions|multiple-choice options/i.test(system) && !/OUTPUT JSON SCHEMA/i.test(system)) {
            text = JSON.stringify({ questions: [
                { question: 'When did the fictional symptom begin?', options: ['Yesterday', 'Last week'] }
            ] });
        } else {
            const item = { intervention: 'Discuss the fictional case', is_primary: true, rationale: 'Browser test fixture' };
            text = JSON.stringify({
                thinking_process: 'Educational fixture.',
                subjective: { hpi_paragraph: 'Fictional history for the browser test.', ros_bullets: [] },
                red_flags: [],
                assessment: {
                    synthesis_statement: 'Example training assessment.',
                    ddx: [{ name: 'Sample option', icd10: 'R51', desc: 'Fictional', likelihood: 'Low' }]
                },
                plan: {
                    disposition: [item], workup: [item], treatment: [item],
                    profile: {
                        days: 0, limitations: [], instructions: [], commander_limitations: [], soldier_instructions: []
                    }
                },
                references: []
            });
        }
    } else if (system.includes('route the user to the correct specialist')) {
        text = 'This fictional test routes to a specialty.\n[RECOMMENDED_CONSULT: Neurology]';
    } else if (question.startsWith('Create an educational')) {
        const military = question.startsWith('Create an educational operational');
        text = `|||SECTION_THOUGHTS|||
Training fixture. One abstract.
|||SECTION_SUMMARY|||
# ${military ? 'Operational Journal Club Summary' : 'Journal Club Summary'}

## Executive Summary
[CONSENSUS: EVOLVING] Browser-test report supported by [PMID:${id}].

## Evidence Matrix
| Study | Finding |
| --- | --- |
| Fixture | Evidence linked |

<script>window.invalidMarkup = true</script>
[Unverified model link](https://example.invalid)
|||SECTION_PLAN|||
# Discussion and application
Review the abstract.
|||SECTION_REFS|||
[PMID:${id}]`;
    } else if (/clarifying|refinement|operational context/i.test(question)) {
        text = 'Which public study population should this review cover?';
    }
    return Promise.resolve(Response.json({ candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }] }));
}
