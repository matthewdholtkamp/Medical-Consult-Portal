import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleApi } from '../api.mjs';
import { groundJournalClaims, journalExportCitations, makeReportPrompt } from '../../js/journal.js';
import { guidelines, jtsIndex, trials } from './journal-sources.mjs';

async function loadSources(club, { topic, scope }, fetcher) {
    const response = await handleApi(new Request('http://localhost/api/journal/sources', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ club, topic, scope })
    }), { fetcher });
    assert.equal(response.status, 200);
    const { records, unavailable } = await response.json();
    assert.deepEqual(unavailable, []);
    return records;
}

function pubMedXml(articles) {
    return '<PubmedArticleSet>' + articles.map(({ pmid, title, abstract, year }) => `
        <PubmedArticle><MedlineCitation><PMID>${pmid}</PMID><Article>
            <ArticleTitle>${title}</ArticleTitle>
            <Abstract><AbstractText>${abstract}</AbstractText></Abstract>
            <Journal><JournalIssue><PubDate><Year>${year}</Year></PubDate></JournalIssue></Journal>
            <PublicationTypeList><PublicationType>Randomized Controlled Trial</PublicationType></PublicationTypeList>
        </Article></MedlineCitation></PubmedArticle>`).join('') + '</PubmedArticleSet>';
}

function replayTrial({ name, articles }, provider) {
    const trial = name.toLowerCase();
    return input => {
        const url = new URL(input);
        if (url.hostname === 'eutils.ncbi.nlm.nih.gov') {
            if (provider === 'Europe PMC') {
                return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
            }
            if (url.pathname.endsWith('/esearch.fcgi')) {
                const term = url.searchParams.get('term');
                const results = term.includes(`"${trial}"[tiab]`) ? articles : articles.slice(0, 1);
                return Response.json({ esearchresult: { idlist: results.map(article => article.pmid) } });
            }
            assert.ok(url.pathname.endsWith('/efetch.fcgi'));
            const ids = url.searchParams.get('id').split(',');
            return new Response(pubMedXml(articles.filter(article => ids.includes(article.pmid))));
        }
        assert.equal(provider, 'Europe PMC');
        assert.equal(url.hostname, 'www.ebi.ac.uk');
        const query = url.searchParams.get('query');
        const results = query.includes(`TITLE_ABS:"${trial}"`) ? articles : articles.slice(0, 1);
        return Response.json({
            hitCount: results.length,
            resultList: { result: results.map(({ pmid, title, abstract, year }) => ({
                pmid, title, source: 'MED', pubYear: year, abstractText: abstract,
                pubTypeList: { pubType: ['Randomized Controlled Trial'] }
            })) }
        });
    };
}

function reportSources({ topic, scope }, records, military) {
    const prompt = makeReportPrompt(topic, scope, records, military);
    return JSON.parse(prompt.split('\n').find(line => line.startsWith('[{"id"')));
}

for (const benchmark of trials) {
    test(`saved sources: ${benchmark.name} primary trial leads both providers`, async () => {
        const expected = `PMID:${benchmark.primary}`;
        for (const provider of ['PubMed', 'Europe PMC']) {
            const records = await loadSources('general', benchmark, replayTrial(benchmark, provider));
            assert.equal(records.length, benchmark.articles.length, provider);
            assert.equal(records[0].id, expected, provider);
            assert.equal(records[0].url, `https://pubmed.ncbi.nlm.nih.gov/${benchmark.primary}/`);
            assert.equal(reportSources(benchmark, records, false)[0].id, expected, provider);
            const grounded = groundJournalClaims(`Evidence [${expected}]. Unsupported [PMID:0].`, records);
            assert.ok(grounded.includes(`[${expected}]`));
            assert.doesNotMatch(grounded, /PMID:0/);
        }
    });
}

for (const benchmark of guidelines) {
    test(`saved sources: ${benchmark.name} guideline leads and verifies its quote, page, and date`, async () => {
        const records = await loadSources('military', benchmark, input => {
            const url = new URL(input);
            if (url.hostname === 'jts.health.mil') return new Response(jtsIndex);
            assert.equal(url.hostname, 'eutils.ncbi.nlm.nih.gov');
            assert.ok(url.pathname.endsWith('/esearch.fcgi'));
            return Response.json({ esearchresult: { idlist: [] } });
        });
        const expected = new URL(benchmark.url);
        const page = Number(expected.hash.slice('#page='.length));
        expected.hash = '';
        const lead = records.find(record => record.guidelinePdf);
        assert.equal(lead.id, 'JTS:1');
        assert.equal(lead.url, expected.href);
        // The index omits the leading zero on the Hypothermia PDF's date.
        assert.equal(lead.publicationDate.replace(/^0/, ''), benchmark.pdfDate.replace(/^0/, ''));
        lead.indexOnly = false;
        lead.pages = [{ number: page, text: benchmark.excerpt }];

        const citation = `[JTS:1:p${page}]`;
        const [source] = reportSources(benchmark, records, true);
        assert.equal(source.publicationDate, lead.publicationDate);
        assert.deepEqual(source.guidelinePages, [{ cite: citation, text: benchmark.excerpt }]);

        const wrongPage = `[JTS:1:p${page + 1}]`;
        const unsupported = 'A fabricated recommendation must never appear as a verified guideline quote.';
        const draft = [
            `> "${benchmark.excerpt}" ${citation}`,
            `> "${benchmark.excerpt}" ${wrongPage}`,
            `> "${unsupported}" ${citation}`,
            `The JTS guideline was published in 1900. ${citation}`
        ].join('\n');
        const grounded = groundJournalClaims(draft, records, benchmark.scope, true);
        const rendered = `> “${benchmark.excerpt}” ${citation}\n> — ${lead.title} (${lead.publicationDate})`;
        assert.equal(grounded.trim(), rendered);
        assert.ok(journalExportCitations(grounded, records)
            .includes(`[JTS PDF page ${page}](<${benchmark.url}>)`));
        assert.equal(journalExportCitations(wrongPage, records), '[JTS page citation unverified]');
        assert.match(groundJournalClaims(`> "${unsupported}" ${citation}`, records, benchmark.scope, true),
            /Verified guideline excerpt/);
        assert.ok(groundJournalClaims('', records, benchmark.scope, true).includes(rendered));
    });
}
