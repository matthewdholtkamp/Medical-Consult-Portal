const pdfJsBuild = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/legacy/build/';
const ignoredWords = new Set('about after also and are ask based before can could detail details does evidence for from has have how into journal military more most operational review should study than that the their them then there these they this through topic use was were what when where which who why will with would'.split(' '));

function searchWords(text) {
    return new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
        .filter(word => word.length >= 3 && !ignoredWords.has(word)));
}

function scorePage(text, topicWords, scopeWords) {
    const frequency = new Map();
    for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
        frequency.set(word, Math.min(4, (frequency.get(word) ?? 0) + 1));
    }
    let score = 0;
    for (const word of topicWords) score += 3 * (frequency.get(word) ?? 0);
    for (const word of scopeWords) if (!topicWords.has(word)) score += frequency.get(word) ?? 0;
    if (/table of contents|^\s*references\b/i.test(text.slice(0, 300))) score *= 0.2;
    return score;
}

async function readPages(pdfjs, record, topicWords, scopeWords, downloadTimeout) {
    const endpoint = new URL('../api/journal/guideline', import.meta.url);
    endpoint.searchParams.set('path', new URL(record.url).pathname);
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(downloadTimeout) });
    if (!response.ok) throw new Error('Guideline PDF could not be downloaded');
    const data = new Uint8Array(await response.arrayBuffer());
    const loadingTask = pdfjs.getDocument({
        data, isEvalSupported: false, useWasm: false, disableFontFace: true
    });
    const timer = setTimeout(() => { loadingTask.destroy().catch(() => {}); }, 12_000);
    try {
        const pdf = await loadingTask.promise;
        const matches = [];
        for (let number = 1; number <= Math.min(pdf.numPages, 100); number++) {
            const page = await pdf.getPage(number);
            const content = await page.getTextContent();
            const text = content.items.map(item => item.str ?? '').join(' ').replace(/\s+/g, ' ').trim();
            page.cleanup();
            if (text.length < 120) continue;
            const score = scorePage(text, topicWords, scopeWords);
            if (score) matches.push({ number, text: text.slice(0, 4800), score });
        }
        return matches.sort((a, b) => b.score - a.score || a.number - b.number)
            .slice(0, 4).sort((a, b) => a.number - b.number)
            .map(({ number, text }) => ({ number, text }));
    } finally {
        clearTimeout(timer);
        await loadingTask.destroy().catch(() => {});
    }
}

export async function readJtsGuidelines(records, topic, scope) {
    const candidates = records.filter(record => record.guidelinePdf).slice(0, 2);
    if (!candidates.length) return records;
    let timer;
    try {
        const pdfjs = await Promise.race([
            import(pdfJsBuild + 'pdf.min.mjs'),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('PDF reader unavailable')), 8000); })
        ]);
        clearTimeout(timer);
        pdfjs.GlobalWorkerOptions.workerSrc = pdfJsBuild + 'pdf.worker.min.mjs';
        const topicWords = searchWords(topic);
        const scopeWords = searchWords(scope);
        // Give the best-matched guideline more time to transfer without letting a secondary PDF delay the report.
        const retrieved = await Promise.allSettled(candidates.map((record, index) =>
            readPages(pdfjs, record, topicWords, scopeWords, index === 0 ? 75_000 : 17_000)));
        const pagesById = new Map(candidates.map((record, i) => [
            record.id, retrieved[i].status === 'fulfilled' ? retrieved[i].value : []
        ]));
        return records.map(record => {
            const pages = pagesById.get(record.id);
            return pages?.length ? { ...record, pages, indexOnly: false } : record;
        });
    } catch {
        return records;
    } finally {
        clearTimeout(timer);
    }
}
