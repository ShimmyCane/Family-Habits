// In-memory stand-in for the Supabase client, used by the tests. It mimics the
// project's 1000-row cap per request. Loads in Node (require) and in a browser.
(function (root) {
    function makeStub(tables, options = {}) {
        const cap = options.cap || 1000;
        const db = { tables, log: [], fail: null, session: options.session === undefined ? { user: { id: 'u1', email: 'test@example.invalid' } } : options.session };
        let nextId = 0;

        function builder(table) {
            const q = { table, op: 'select', filters: [], orders: [], from: 0, to: null, max: null, single: false, payload: null, opts: {} };
            const api = {
                select() { return api; },
                insert(rows) { q.op = 'insert'; q.payload = [].concat(rows); return api; },
                upsert(rows, opts) { q.op = 'upsert'; q.payload = [].concat(rows); q.opts = opts || {}; return api; },
                update(patch) { q.op = 'update'; q.payload = patch; return api; },
                delete() { q.op = 'delete'; return api; },
                eq(c, v) { q.filters.push(r => r[c] === v); return api; },
                gt(c, v) { q.filters.push(r => r[c] > v); return api; },
                gte(c, v) { q.filters.push(r => r[c] >= v); return api; },
                lt(c, v) { q.filters.push(r => r[c] < v); return api; },
                lte(c, v) { q.filters.push(r => r[c] <= v); return api; },
                in(c, list) { q.filters.push(r => list.includes(r[c])); return api; },
                order(c, o) { q.orders.push([c, !o || o.ascending !== false]); return api; },
                limit(n) { q.max = n; return api; },
                range(a, b) { q.from = a; q.to = b; return api; },
                maybeSingle() { q.single = true; return api; },
                then(resolve, reject) { return Promise.resolve().then(run).then(resolve, reject); }
            };
            function run() {
                db.log.push({ table, op: q.op, payload: q.payload });
                const failure = db.fail && db.fail(q);
                if (failure) return { data: null, error: failure };
                if (!db.tables[table]) return { data: null, error: { code: 'PGRST205', message: `Could not find the table 'public.${table}' in the schema cache` } };
                const all = db.tables[table];
                const match = r => q.filters.every(f => f(r));
                if (q.op === 'select') {
                    let rows = all.filter(match);
                    if (q.orders.length) rows = rows.slice().sort((a, b) => {
                        for (const [c, asc] of q.orders) {
                            if (a[c] !== b[c]) return (a[c] < b[c] ? -1 : 1) * (asc ? 1 : -1);
                        }
                        return 0;
                    });
                    let n = cap;
                    if (q.max !== null) n = Math.min(n, q.max);
                    if (q.to !== null) n = Math.min(n, q.to - q.from + 1);
                    rows = rows.slice(q.from, q.from + n);
                    return { data: q.single ? rows[0] || null : rows.map(r => ({ ...r })), error: null };
                }
                if (q.op === 'insert' || q.op === 'upsert') {
                    const added = [];
                    for (const row of q.payload) {
                        const keys = q.opts.onConflict ? q.opts.onConflict.split(',') : null;
                        const old = keys && all.find(r => keys.every(k => r[k] === row[k]));
                        if (old) { if (!q.opts.ignoreDuplicates) Object.assign(old, row); continue; }
                        const full = { id: 'new-' + String(++nextId).padStart(6, '0'), created_at: new Date().toISOString(), ...row };
                        all.push(full);
                        added.push({ ...full });
                    }
                    return { data: added, error: null };
                }
                if (q.op === 'update') { all.filter(match).forEach(r => Object.assign(r, q.payload)); return { data: null, error: null }; }
                db.tables[table] = all.filter(r => !match(r));
                return { data: null, error: null };
            }
            return api;
        }

        db.client = {
            from: builder,
            auth: {
                getSession: async () => ({ data: { session: db.session } }),
                signInWithPassword: async () => ({ data: { session: db.session }, error: null }),
                signOut: async () => ({ error: null })
            }
        };
        return db;
    }

    // Made-up data: `habitCount` daily chores and `completionCount` ticks, ending last week.
    function makeData({ habitCount = 20, completionCount = 1200, today = new Date() } = {}) {
        const pad = n => String(n).padStart(4, '0');
        const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const names = ['Athena', 'Felix', 'Ying', 'Jimmy'];
        // ticks end where this week starts (Monday before 2027-01-03, Sunday after, as in app.js)
        const sundays = iso(today) >= '2027-01-03';
        const weekStart = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (sundays ? today.getDay() : (today.getDay() + 6) % 7));
        const habits = Array.from({ length: habitCount }, (_, i) => ({
            id: 'h' + pad(i), member_name: names[i % 4], name: 'Task number ' + i + (i === 0 ? ' with a rather long descriptive name to check wrapping' : ''),
            emoji: '🧪', type: 'chore', description: '', target_frequency: 'daily', target_count: 7, is_active: true,
            created_at: '2020-01-01T00:00:00Z'
        }));
        const completions = [];
        for (let back = 1; completions.length < completionCount; back++) {
            const d = new Date(weekStart); d.setDate(weekStart.getDate() - back);
            for (const h of habits) {
                if (completions.length >= completionCount) break;
                completions.push({ id: 'c' + pad(completions.length), habit_id: h.id, member_name: h.member_name, completed_date: iso(d) });
            }
        }
        return {
            family_members: names.map((name, i) => ({ id: 'm' + i, name, avatar: '🐯', color: '#4cc9f0', role: i < 2 ? 'kid' : 'parent', display_order: i })),
            habits,
            habit_completions: completions.reverse(),
            habit_revisions: [], week_overrides: [], week_task_snapshots: [],
            family_reflections: [], rewards: [], reward_awards: []
        };
    }

    const out = { makeStub, makeData };
    if (typeof module !== 'undefined') module.exports = out;
    else Object.assign(root, out);
})(typeof window !== 'undefined' ? window : globalThis);
