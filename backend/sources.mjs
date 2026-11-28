const pubmed = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/';
const jtsIndex = 'https://jts.health.mil/index.cfm/CPGs/cpgs';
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
        .filter(term => term.length >= 3 && !stopWords.has(term)).slice(0, 12);
}

async function pubMedRequest(path, params, fetcher) {
    const url = new URL(path, pubmed);
    url.search = new URLSearchParams({ db: 'pubmed', ...params });
    for (let attempt = 0; attempt < 2; attempt++) {
        // NCBI allows three requests per second per IP without an API key.
        const start = Math.max(Date.now(), nextPubMedCall);
        nextPubMedCall = start + 350;
        if (start > Date.now()) await new Promise(resolve => setTimeout(resolve, start - Date.now()));
        const response = await fetcher(url, { signal: AbortSignal.timeout(6000) });
        if (response.ok) return response;
        if (attempt || ![429, 503].includes(response.status)) break;
        const requestedDelay = Number(response.headers.get('Retry-After')) || 1.2;
        await new Promise(resolve => setTimeout(resolve, Math.min(requestedDelay, 3) * 1000));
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
            abstract: abstract.slice(0, 3800),
            url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`
        });
    }
    return records;
}

async function getPubMed(terms, fetcher) {
    if (!terms.length) return [];
    const query = terms.map(term => `${term}[Title/Abstract]`);
    const variants = [
        query.join(' AND '),
        query.length > 3 ? query.slice(0, 2).join(' AND ') + ` AND (${query.slice(2).join(' OR ')})` : query.join(' AND '),
        query.slice(0, 2).join(' AND ')
    ];
    const ids = new Set();
    for (const variant of new Set(variants)) {
        const search = await pubMedRequest('esearch.fcgi', {
            term: `(${variant}) NOT (retracted publication[pt] OR retraction of publication[pt])`,
            retmode: 'json', retmax: '12', sort: 'relevance'
        }, fetcher);
        const result = await search.json();
        for (const id of result.esearchresult?.idlist ?? []) if (/^\d{1,12}$/.test(id)) ids.add(id);
        if (ids.size >= 7) break;
    }
    if (!ids.size) return [];
    const response = await pubMedRequest('efetch.fcgi', {
        id: [...ids].slice(0, 12).join(','), rettype: 'abstract', retmode: 'xml'
    }, fetcher);
    return pubMedRecords(await response.text()).slice(0, 10);
}

async function getJts(terms, fetcher) {
    const response = await fetcher(jtsIndex, { signal: AbortSignal.timeout(6500) });
    if (!response.ok) throw new Error('JTS index unavailable');
    const html = await response.text();
    const entries = new Map();
    for (const match of html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
        const title = cleanText(match[2]);
        if (!title || /^(pdf|download|here|view|english)\b/i.test(title)) continue;
        let link;
        try {
            link = new URL(cleanText(match[1]), jtsIndex);
        } catch {
            continue;
        }
        if (link.origin !== 'https://jts.health.mil' || !link.pathname.toLowerCase().endsWith('.pdf')) continue;
        const titleWords = new Set(topicTerms(title));
        let score = 0;
        for (const term of terms) if (titleWords.has(term)) score++;
        if (score && !entries.has(link.href)) entries.set(link.href, { title, url: link.href, score });
    }
    const ranked = [...entries.values()].sort((a, b) => b.score - a.score).slice(0, 3)
        .map(({ title, url }, index) => ({ id: `JTS:${index + 1}`, title, url, indexOnly: true }));
    return ranked.length ? ranked : [jtsIndexRecord];
}

export async function findJournalSources(topic, club, fetcher = fetch) {
    const terms = topicTerms(topic);
    const [pubmed, jts] = await Promise.allSettled([
        getPubMed(terms, fetcher),
        club === 'military' ? getJts(terms.filter(term => !['military', 'operational', 'guideline', 'guidelines'].includes(term)), fetcher)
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
