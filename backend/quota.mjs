const pacificDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit'
});

export function reserveQuota(previous, limits, now = Date.now()) {
    const day = pacificDate.format(now);
    const count = previous?.day === day ? previous.count : 0;
    const starts = (previous?.starts ?? []).filter(start => start > now - 60_000);
    if (count >= limits.day) return { allowed: false };
    if (starts.length >= limits.minute) {
        return { allowed: false, retryAfter: Math.max(1, Math.ceil((starts[0] + 60_000 - now) / 1000)) };
    }
    return { allowed: true, state: { day, count: count + 1, starts: [...starts, now] } };
}

export function memoryQuota() {
    const models = new Map();
    return (model, limits) => {
        const outcome = reserveQuota(models.get(model), limits);
        if (outcome.allowed) models.set(model, outcome.state);
        return outcome;
    };
}
