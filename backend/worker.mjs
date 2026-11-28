import { handleApi, json, modelLimits } from './api.mjs';
import { reserveQuota } from './quota.mjs';

export class GeminiQuota {
    constructor(state) {
        this.storage = state.storage;
    }

    async fetch(request) {
        const model = new URL(request.url).pathname.slice(1);
        if (request.method !== 'POST' || !Object.hasOwn(modelLimits, model)) {
            return json({ error: 'Invalid quota reservation.' }, 400);
        }
        const outcome = this.storage.transactionSync(() => {
            const previous = this.storage.kv.get(model);
            const result = reserveQuota(previous, modelLimits[model]);
            if (result.allowed) this.storage.kv.put(model, result.state);
            return result;
        });
        return json({ allowed: outcome.allowed, retryAfter: outcome.retryAfter });
    }
}

export default {
    async fetch(request, env, ctx) {
        const { pathname } = new URL(request.url);
        if (!pathname.startsWith('/api/')) {
            return env.ASSETS.fetch(pathname === '/' ? new Request(new URL('/index.html', request.url), request) : request);
        }

        // Access must protect this Worker at the Worker level, including preview URLs.
        // The runtime provides this identity only after Cloudflare validates the request.
        const identity = await ctx.access?.getIdentity().catch(() => null);
        if (!identity?.email) return json({ error: 'Sign in to use the MedCon API.' }, 401);

        return handleApi(request, {
            apiKey: env.GEMINI_API_KEY,
            takeQuota: async model => {
                const quota = env.GEMINI_QUOTA.getByName('gemini-project');
                const response = await quota.fetch(`https://quota.internal/${model}`, { method: 'POST' });
                if (!response.ok) return { allowed: false };
                return response.json();
            }
        });
    }
};
