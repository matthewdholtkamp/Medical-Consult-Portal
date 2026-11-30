const pubmed = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/';
const europePmcSearch = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search';
const jtsIndex = 'https://jts.health.mil/index.cfm/CPGs/cpgs';
const retryablePubMedStatuses = new Set([408, 429, 500, 502, 503, 504]);
const retractionTypes = /^(retracted publication|retraction of publication)$/i;
const genericJtsTerms = new Set('care guideline guidelines injury management medical medicine military monitoring operational prevention protocol protocols treatment'.split(' '));
const genericTrialNames = new Set('ASPECTS BP CPG CPGS CKD CT ICU HR JTS K9 MRI PDF PICO PMID RCT RCTS RR TBSA TXA UK US USA'.split(' '));
const secondaryStudy = /\b(baseline characteristics|protocol|study design|rationale and design|subgroup|subanalys[ei]s|substudy|post[ -]hoc|secondary (?:analysis|analyses|outcomes?)|[1-9][ -]year outcomes|cost[ -]effectiveness|meta[ -]analysis|systematic review)\b/i;
const randomizedTrial = /\brandomi[sz]ed controlled trial\b|\brandomly assigned\b/i;
const stopWords = new Set(
    'a an and are as at based by can club comparing compared does for from how in is it journal literature of on or outcomes published review studies study than that the their to trial trials use using versus vs was what when which with would'.split(' ')
);
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const jtsIndexRecord = { id: 'JTS:index', title: 'Joint Trauma System clinical practice guidelines index', url: jtsIndex, indexOnly: true };
let nextPubMedCall = 0;

function cleanText(value) {
    return String(value ?? '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+);/gi, (match, entity) => {
            if (entity.startsWith('#')) {
                const code = Number(entity.slice(1));
                return code >= 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : match;
            }
            return entities[entity.toLowerCase()];
        })
        .replace(/\s+/g, ' ').trim();
}

function topicTerms(topic) {
    return [...new Set(topic.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}-]*/gu) ?? [])]
        .filter(term => (term.length >= 3 || term === 'k9') && !stopWords.has(term)).slice(0, 12);
}

function queryVariants(fields) {
    return [...new Set([
        fields.join(' AND '),
        fields.length > 3 ? fields.slice(0, 2).join(' AND ') + ` AND (${fields.slice(2).join(' OR ')})` : fields.join(' AND '),
        fields.slice(0, 2).join(' AND ')
    ])];
}

function requestedTrials(topic, scope) {
    const found = new Set();
    for (const [index, line] of [topic, ...scope.split('\n')].entries()) {
        for (const match of line.matchAll(/\b[A-Z][A-Z0-9]{2,}(?:-[A-Z][A-Z0-9]{1,})*\b/g)) {
            const name = match[0];
            const before = line.slice(0, match.index);
            const after = line.slice(match.index + name.length);
            const namedInScope = /\b(?:focus on|prioritize|from|named|called)\s+(?:the\s+)?$/i.test(before) ||
                /^\s+(?:(?:primary|main|randomized|original)\s+)*(?:trial|study|primary endpoint)\b/i.test(after);
            if (!genericTrialNames.has(name) && (namedInScope || index === 0 && /[-\d]/.test(name))) {
                found.add(name.toLowerCase());
            }
        }
    }
    return [...found].slice(0, 2);
}

function rankAbstracts(records, trials, terms) {
    if (!trials.length) return records.slice(0, 10);
    const score = record => {
        const content = `${record.title} ${record.abstract}`.toLowerCase();
        const named = trials.some(trial => new RegExp(`\\b${trial}\\b`, 'i').test(content));
        const primary = randomizedTrial.test(record.abstract) ||
            (record.types ?? []).some(type => randomizedTrial.test(type));
        const enrolled = /\bwe randomly assigned\b/i.test(record.abstract);
        const secondary = secondaryStudy.test(record.title) ||
            /\b(?:this|a|an) (?:pre[ -]?specified |post[ -]?hoc )?(?:secondary|subgroup) analys[ei]s\b/i.test(record.abstract);
        const topic = terms.filter(term => !trials.includes(term));
        const title = new Set(topicTerms(record.title));
        const context = topic.reduce((total, term) => total +
            (title.has(term) ? 1.5 : Number(new RegExp(`\\b${term}\\b`, 'i').test(content)) * 0.5), 0);
        return Number(named) * 5 + Number(primary) * 2 + Number(enrolled) * 2 - Number(secondary) * 10 + context;
    };
    return records.map(record => ({ record, score: score(record) })).sort((a, b) => b.score - a.score)
        .slice(0, 10).map(({ record }) => record);
}

function retryDelay(header) {
    if (!header) return 1000;
    const seconds = Number(header);
    const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
    return Number.isFinite(delay) ? Math.max(0, delay) : 1000;
}

async function pubMedRequest(path, params, fetcher, deadline) {
    const url = new URL(path, pubmed);
    url.search = new URLSearchParams({ db: 'pubmed', ...params });
    let retryAt = 0;
    for (let attempt = 0; attempt < 2; attempt++) {
        // NCBI allows three requests per second per IP without an API key.
        const now = Date.now();
        const start = Math.max(now, nextPubMedCall, retryAt);
        if (start >= deadline) break;
        nextPubMedCall = start + 350;
        if (start > now) await new Promise(resolve => setTimeout(resolve, start - now));
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        let response;
        try {
            response = await fetcher(url, { signal: AbortSignal.timeout(Math.min(6000, remaining)) });
        } catch {
            retryAt = Date.now() + retryDelay();
            continue;
        }
        if (response.ok) return response;
        await response.body?.cancel().catch(() => {});
        if (!retryablePubMedStatuses.has(response.status)) break;
        retryAt = Date.now() + retryDelay(response.headers.get('Retry-After'));
        // Leave longer provider cooldowns to the fallback instead of keeping the browser waiting.
        if (retryAt - Date.now() > 3000) break;
    }
    throw new Error('PubMed unavailable');
}

function pubMedRecords(xml) {
    const read = (content, tag) => cleanText(content.match(
        new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i')
    )?.[1]);
    const records = [];
    for (const match of xml.matchAll(/<PubmedArticle>([\s\S]*?)<\/PubmedArticle>/g)) {
        const article = match[1];
        const pmid = read(article, 'PMID');
        const title = read(article, 'ArticleTitle');
        const journal = article.match(/<Journal>([\s\S]*?)<\/Journal>/)?.[1] ?? '';
        const pubDate = journal.match(/<PubDate>([\s\S]*?)<\/PubDate>/)?.[1] ?? '';
        const abstract = [...article.matchAll(/<AbstractText(?:\s[^>]*)?>([\s\S]*?)<\/AbstractText>/g)]
            .map(part => cleanText(part[1])).filter(Boolean).join(' ');
        if (!/^\d{1,12}$/.test(pmid) || !title || !abstract ||
            />\s*(?:Retracted Publication|Retraction of Publication)\s*</i.test(article)) continue;
        records.push({
            id: `PMID:${pmid}`,
            title,
            year: read(pubDate, 'Year') || read(pubDate, 'MedlineDate').match(/\b\d{4}\b/)?.[0] || '',
            journal: read(journal, 'Title'),
            types: [...article.matchAll(/<PublicationType(?:\s[^>]*)?>([^<]+)<\/PublicationType>/g)].map(part => part[1]),
            abstract: abstract.slice(0, 3800),
            url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`
        });
    }
    return records;
}

async function getPubMed(terms, trials, fetcher) {
    const deadline = Date.now() + 16_000;
    const ids = new Set();
    const queries = queryVariants(terms.map(term => `${term}[Title/Abstract]`));
    if (trials.length) queries.unshift(`(${trials.map(trial => `"${trial}"[tiab]`).join(' OR ')}) AND randomized controlled trial[pt]`);
    for (const [index, variant] of queries.entries()) {
        const trialSearch = trials.length && index === 0;
        const search = await pubMedRequest('esearch.fcgi', {
            term: `(${variant}) NOT (retracted publication[pt] OR retraction of publication[pt])`,
            retmode: 'json', retmax: trialSearch ? '10' : '12', sort: 'relevance'
        }, fetcher, deadline);
        const { esearchresult } = await search.json();
        if (!Array.isArray(esearchresult?.idlist)) throw new Error('Invalid PubMed search result');
        for (const id of esearchresult.idlist) if (/^\d{1,12}$/.test(id)) ids.add(id);
        if (!trialSearch && ids.size >= 7) break;
    }
    if (!ids.size) return [];
    const response = await pubMedRequest('efetch.fcgi', {
        id: [...ids].slice(0, trials.length ? 17 : 12).join(','), rettype: 'abstract', retmode: 'xml'
    }, fetcher, deadline);
    const xml = await response.text();
    if (!/<PubmedArticleSet\b/i.test(xml)) throw new Error('Invalid PubMed abstract result');
    return rankAbstracts(pubMedRecords(xml), trials, terms);
}

async function getIndexedAbstracts(terms, trials, fetcher) {
    if (!terms.length) return [];
    try {
        return await getPubMed(terms, trials, fetcher);
    } catch {
        // Europe PMC can return PubMed-indexed abstracts directly, without a second fetch.
        const signal = AbortSignal.timeout(10_000);
        const variants = queryVariants(terms.map(term => `TITLE_ABS:"${term}"`));
        if (trials.length) {
            const titleTerms = terms.filter(term => !trials.includes(term)).slice(0, 2);
            variants.unshift(`(${trials.map(trial => `TITLE_ABS:"${trial}"`).join(' OR ')}) AND ` +
                ['PUB_TYPE:"randomized controlled trial"', ...titleTerms.map(term => `TITLE:"${term}"`)].join(' AND '));
        }
        for (const [index, variant] of variants.entries()) {
            const namedSearch = trials.length && index === 0;
            const url = new URL(europePmcSearch);
            url.search = new URLSearchParams({
                query: `SRC:MED AND HAS_ABSTRACT:y AND (${variant}) AND NOT (PUB_TYPE:"retracted publication" OR PUB_TYPE:"retraction of publication")`,
                format: 'json', resultType: 'core', pageSize: namedSearch ? '24' : '12'
            });
            const response = await fetcher(url, { signal });
            if (!response.ok) throw new Error('Europe PMC unavailable');
            const { hitCount, resultList } = await response.json();
            const articles = resultList?.result;
            if (!Array.isArray(articles)) throw new Error('Invalid Europe PMC search result');
            const records = new Map();
            for (const article of articles) {
                const { pmid, source } = article;
                const title = cleanText(article.title);
                const abstract = cleanText(article.abstractText);
                if (source !== 'MED' || !/^\d{1,12}$/.test(pmid) || !title || !abstract ||
                    article.pubTypeList?.pubType?.some(type => retractionTypes.test(type)) || records.has(pmid)) continue;
                records.set(pmid, {
                    id: `PMID:${pmid}`,
                    title,
                    year: cleanText(article.pubYear),
                    journal: cleanText(article.journalInfo?.journal?.title),
                    types: article.pubTypeList?.pubType,
                    abstract: abstract.slice(0, 3800),
                    url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`
                });
            }
            if (records.size) return rankAbstracts([...records.values()], trials, terms);
            if (hitCount > 0 && !articles.length) throw new Error('Incomplete Europe PMC search result');
        }
        return [];
    }
}

export function jtsPdfUrl(path) {
    if (typeof path !== 'string' || !path.startsWith('/assets/docs/cpgs/')) return null;
    try {
        const name = decodeURIComponent(path.slice('/assets/docs/cpgs/'.length));
        if (!/^[\w(),.+&' -]{1,240}\.pdf$/i.test(name)) return null;
        return new URL('/assets/docs/cpgs/' + encodeURIComponent(name), jtsIndex);
    } catch {
        return null;
    }
}

async function getJtsIndex(fetcher) {
    for (let attempt = 0; attempt < 2; attempt++) {
        let response;
        try {
            response = await fetcher(jtsIndex, { signal: AbortSignal.timeout(6500) });
            if (response.ok) return await response.text();
        } catch {
            continue;
        }
        await response.body?.cancel().catch(() => {});
        if (response.status < 500) break;
    }
    throw new Error('JTS index unavailable');
}

async function getJts(topic, terms, fetcher) {
    const html = (await getJtsIndex(fetcher))
        .replace(/<b>\s*(?:HOSTED GUIDELINES|FORMS|INFOGRAPHICS)\s*<\/b>\s*<ul\b[^>]*>[\s\S]*?<\/ul>/gi, '');
    const anchors = terms.filter(term => !genericJtsTerms.has(term));
    const animalTerm = /\b(?:k9|mwd|canine|dogs?)\b/i;
    const animalTopic = terms.some(term => animalTerm.test(term));
    const topicWords = topic.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');
    const entries = new Map();
    for (const match of html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>(?:\s*,?\s*(\d{1,2}\s+[a-z]{3,9}\s+(20\d{2})))?/gi)) {
        const title = cleanText(match[2]);
        if (!title || /^(pdf|download|here|view|english)\b/i.test(title)) continue;
        let link;
        try {
            link = new URL(cleanText(match[1]), jtsIndex);
        } catch {
            continue;
        }
        if (link.origin !== 'https://jts.health.mil' || link.search || !jtsPdfUrl(link.pathname) ||
            /\b(?:index file|author guidance|infographic|checklist|worksheet|handouts?|forms?)\b/i.test(title)) continue;
        const filename = decodeURIComponent(link.pathname.split('/').at(-1)).replace(/[_-]/g, ' ');
        if ((animalTerm.test(title) || animalTerm.test(filename)) !== animalTopic) continue;
        const titleWords = new Set(topicTerms(title));
        const filenames = new Set(topicTerms(filename));
        const hits = anchors.filter(term => titleWords.has(term) || filenames.has(term));
        const matchesOpening = anchors[0] && (titleWords.has(anchors[0]) || filenames.has(anchors[0]));
        const titlePhrase = title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
        const exactTopicTitle = titlePhrase.includes(' ') && ` ${topicWords} `.includes(` ${titlePhrase} `);
        const score = hits.reduce((sum, term) => sum + (titleWords.has(term) ? 2 : 1), 0) +
            (matchesOpening ? 4 : 0) + (exactTopicTitle ? 8 : 0);
        if (score && (!entries.has(link.href) || match[3])) {
            entries.set(link.href, { title, url: link.href, score, publicationDate: match[3], year: match[4] });
        }
    }
    const ranked = [...entries.values()].sort((a, b) => b.score - a.score).slice(0, 3)
        .map(({ title, url, publicationDate, year }, index) => ({
            id: `JTS:${index + 1}`, title, url, publicationDate, year, indexOnly: true, guidelinePdf: true
        }));
    return ranked.length ? ranked : [jtsIndexRecord];
}

export async function findJournalSources(topic, club, fetcher = fetch, scope = '') {
    const terms = topicTerms(topic);
    const [pubmed, jts] = await Promise.allSettled([
        getIndexedAbstracts(terms, requestedTrials(topic, scope), fetcher),
        club === 'military' ? getJts(topic, terms, fetcher)
            : Promise.resolve([])
    ]);
    if (pubmed.status === 'rejected' && (jts.status === 'rejected' || !jts.value.length)) {
        throw new Error('No evidence providers available');
    }
    return {
        records: [
            ...(pubmed.status === 'fulfilled' ? pubmed.value : []),
            ...(jts.status === 'fulfilled' ? jts.value : [])
        ],
        unavailable: [pubmed.status === 'rejected' && 'PubMed', jts.status === 'rejected' && 'JTS'].filter(Boolean)
    };
}
