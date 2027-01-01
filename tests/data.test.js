// Node test of the real app.js and rewards.js against the stand-in client.
// Run: node tests/data.test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const { makeStub, makeData } = require('./stub-supabase');

const root = path.join(__dirname, '..');

function fakeElement() {
    const el = {
        style: {}, dataset: {}, value: '', textContent: '', innerHTML: '', children: [], downloads: [],
        classList: { add() {}, remove() {} },
        appendChild(c) { el.children.push(c); return c; }, removeChild() {}, addEventListener() {},
        querySelector: () => fakeElement(), click() {}, reset() {}
    };
    return el;
}

function load(tables, options) {
    const db = makeStub(tables, options);
    const elements = {};
    const blobs = [];
    const context = {
        supabase: { createClient: () => db.client },
        document: {
            getElementById: id => elements[id] || (elements[id] = fakeElement()),
            createElement: fakeElement, querySelectorAll: () => [], body: fakeElement(), addEventListener() {}
        },
        localStorage: { getItem: () => null, setItem() {} },
        console: { log() {}, warn() {}, error() {} },
        setTimeout: () => 0, setInterval: () => 0, clearInterval() {}, confirm: () => true,
        Blob: function (parts) { blobs.push(parts.join('')); },
        URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} }
    };
    context.window = { addEventListener() {} };
    vm.createContext(context);
    for (const file of ['app.js', 'rewards.js']) vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context);
    const run = code => vm.runInContext(code, context);
    return {
        db, run, elements, blobs,
        async boot() {
            run('soundEnabled = false; currentUser = { id: "u1" };');
            if (!options || !options.realFloor) run('firstSundayWeek = "2020-01-01"');
            await run('loadFamilyMembers()');
            await run('loadAllData()');
        }
    };
}

const countDone = rows => rows.reduce((n, r) => n + r.done, 0);
const weeklyReward = () => ({
    id: 'r1', name: 'Test reward', kind: 'standard', status: 'published', member_name: 'Athena', repeatable: true,
    requirements: [{ kind: 'habit', habit_id: 'h0000', min_count: 7 }], allowance_amount: 0,
    starts_on: '2020-01-01', created_at: '2020-01-01'
});
const writes = (db, table) => db.log.filter(l => l.table === table && l.op !== 'select');

const tests = {
    async 'weeks run Sunday to Saturday'() {
        const app = load(makeData({ completionCount: 10 }));
        assert.strictEqual(app.run('new Date(getWeekDates(0)[0].iso + "T12:00:00").getDay()'), 0);
        assert.strictEqual(app.run('weekStartOf("2027-01-02")'), '2026-12-27');
        assert.strictEqual(app.run('weekStartOf("2027-01-03")'), '2027-01-03');
        assert.strictEqual(app.run('weekBounds("2027-01-02").end'), '2027-01-02');
    },
    async 'regrouped past weeks get no new automatic awards'() {
        const data = makeData();
        data.rewards = [weeklyReward()];
        const app = load(data, { realFloor: true });
        await app.boot();
        assert.ok(app.db.tables.reward_awards.every(a => a.period_start >= '2026-12-27'));
    },
    async 'a streak ends only after more than the grace days are missed'() {
        const app = load(makeData({ completionCount: 10 }));
        const ago = n => app.run(`shiftIsoDate(isoOf(new Date()), -${n})`);
        const set = (grace, days) => app.run(`gracePeriodDays = ${grace}; allHabitCompletions = []; allCompletions = ${JSON.stringify(days.map(n => ({ habit_id: 'x', completed_date: ago(n) })))}`);
        set(0, [1, 2, 3, 5]); assert.strictEqual(app.run('habitStreak("x")'), 3);
        set(0, [2, 3]); assert.strictEqual(app.run('habitStreak("x")'), 0);
        set(7, [0, 8, 17]); assert.strictEqual(app.run('habitStreak("x")'), 2);
    },
    async 'every completion is read past the 1000-row cap'() {
        const app = load(makeData());
        await app.boot();
        assert.strictEqual(app.run('allHabitCompletions.length'), 1200);
    },
    async 'first lock counts every completion'() {
        const app = load(makeData());
        await app.boot();
        assert.strictEqual(countDone(app.db.tables.week_task_snapshots), 1200);
    },
    async 'snapshots beyond 1000 rows are all read'() {
        const data = makeData();
        data.week_task_snapshots = Array.from({ length: 1500 }, (_, i) => ({ id: 's' + String(i).padStart(5, '0'), habit_id: 'gone' + i, week_start: '2020-01-06', member_name: 'Felix', name: 'x', type: 'chore', target: 1, done: 1 }));
        const app = load(data);
        await app.boot();
        assert.ok(app.run('weekSnapshots.length') >= 1500);
    },
    async 'a failed later page writes no snapshots and no awards'() {
        const data = makeData();
        data.rewards = [weeklyReward()];
        const app = load(data);
        let page = 0;
        app.db.fail = q => (q.table === 'habit_completions' && q.op === 'select' && ++page % 2 === 0) ? { message: 'boom' } : null;
        await app.boot();
        assert.strictEqual(writes(app.db, 'week_task_snapshots').length, 0);
        assert.strictEqual(writes(app.db, 'reward_awards').length, 0);
    },
    async 'failed week history writes no snapshots and no awards'() {
        for (const table of ['habit_revisions', 'week_overrides']) {
            const data = makeData({ completionCount: 200 });
            data.rewards = [weeklyReward()];
            const app = load(data);
            app.db.fail = q => q.table === table ? { message: 'boom' } : null;
            await app.boot();
            assert.strictEqual(writes(app.db, 'week_task_snapshots').length, 0, table);
            assert.strictEqual(writes(app.db, 'reward_awards').length, 0, table);
        }
    },
    async 'without the snapshot table: loads, awards, and deletes as before'() {
        const data = makeData({ completionCount: 200 });
        delete data.week_task_snapshots;
        data.rewards = [weeklyReward()];
        const app = load(data);
        await app.boot();
        assert.ok(app.db.tables.reward_awards.length > 0);
        app.run('habitToDelete = allHabits[1]');
        await app.run('confirmDeleteHabit()');
        assert.strictEqual(app.db.tables.habits.length, 19);
    },
    async 'delete saves the week from a fresh count'() {
        const app = load(makeData({ completionCount: 0 }));
        await app.boot();
        const today = app.run('getWeekDates(0)[0].iso');
        app.db.tables.habit_completions.push({ id: 'z1', habit_id: 'h0001', member_name: 'Felix', completed_date: today });
        app.run('habitToDelete = allHabits.find(h => h.id === "h0001")');
        await app.run('confirmDeleteHabit()');
        const saved = app.db.tables.week_task_snapshots.find(s => s.habit_id === 'h0001' && s.week_start === today);
        assert.strictEqual(saved.done, 1);
    },
    async 'delete is refused when the week cannot be saved'() {
        for (const table of ['habit_completions', 'week_task_snapshots']) {
            const app = load(makeData({ completionCount: 50 }));
            app.db.fail = q => q.table === table && q.op === 'select' ? { message: 'boom' } : null;
            await app.boot();
            app.run('habitToDelete = allHabits[1]');
            await app.run('confirmDeleteHabit()');
            assert.strictEqual(app.db.tables.habits.length, 20, table);
        }
    },
    async 'export holds every completion'() {
        const app = load(makeData());
        await app.boot();
        await app.run('handleExportJSON()');
        const backup = JSON.parse(app.blobs[0]);
        assert.strictEqual(backup.completions.length, 1200);
        assert.strictEqual(backup.habits.length, 20);
    },
    async 'export downloads nothing when a read fails'() {
        const app = load(makeData());
        await app.boot();
        app.db.fail = q => q.table === 'habit_completions' ? { message: 'boom' } : null;
        await app.run('handleExportJSON()');
        assert.strictEqual(app.blobs.length, 0);
    },
    async 'a failed task assignment adds nothing'() {
        const app = load(makeData({ completionCount: 0 }));
        await app.boot();
        app.db.fail = q => q.op === 'insert' ? { message: 'boom' } : null;
        await app.run('assignTaskFromBank(getUniqueBankTasks()[0], "Jimmy")');
        const task = app.run('getUniqueBankTasks()[0].key');
        assert.strictEqual(app.run(`allHabits.filter(h => String(h.id).startsWith('local_')).length`), 0, task);
    }
};

(async () => {
    let failed = 0;
    for (const [name, test] of Object.entries(tests)) {
        try { await test(); console.log('ok   ' + name); }
        catch (e) { failed++; console.log('FAIL ' + name + ': ' + e.message.split('\n')[0]); }
    }
    console.log(`${Object.keys(tests).length - failed}/${Object.keys(tests).length} passed`);
    process.exit(failed ? 1 : 0);
})();
