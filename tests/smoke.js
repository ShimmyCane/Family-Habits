// Browser smoke test: the real pages with the stand-in client, all outside
// network blocked, at 375, 768 and 1180 px. Run: node tests/smoke.js
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const root = path.join(__dirname, '..');
const stub = fs.readFileSync(path.join(__dirname, 'stub-supabase.js'), 'utf8');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json' };
const fakeClient = `${stub}
    const data = makeData();
    data.rewards = [{ id: 'r1', name: 'A reward with a fairly long name for the card', emoji: '🎁', kind: 'standard', status: 'published', pinned: true,
        member_name: 'Athena', repeatable: true, requirements: [{ kind: 'habit', habit_id: 'h0000', min_count: 7 }],
        allowance_amount: 1, starts_on: '2020-01-01', created_at: '2020-01-01' }];
    if (location.search.includes('nosnap')) delete data.week_task_snapshots;
    window.stubDb = makeStub(data);
    window.supabase = { createClient: () => window.stubDb.client };`;

let problems = 0;
const check = (ok, label) => { if (!ok) { problems++; console.log('FAIL ' + label); } };

(async () => {
    const browser = await chromium.launch();
    for (const width of [375, 768, 1180]) {
        for (const query of ['', '?nosnap']) {
            const label = `${width}px${query}`;
            const page = await browser.newPage({ viewport: { width, height: 800 } });
            const errors = [];
            page.on('pageerror', e => errors.push(e.message));
            page.on('dialog', d => d.accept());
            await page.route('**/*', route => {
                const url = new URL(route.request().url());
                if (url.href.includes('supabase-js')) return route.fulfill({ contentType: 'text/javascript', body: fakeClient });
                if (url.host !== 'app.test') return route.abort();
                const file = path.join(root, url.pathname);
                return route.fulfill({ contentType: types[path.extname(file)], body: fs.readFileSync(file) });
            });
            const noScroll = async where => {
                const extra = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
                check(extra <= 0, `${label} ${where} scrolls sideways by ${extra}px`);
            };
            const shot = async name => process.env.SHOTS && page.screenshot({ path: path.join(process.env.SHOTS, `${name}-${width}.png`) });

            await page.goto('http://app.test/index.html' + query);
            await page.waitForSelector('.family-member-card');
            await page.waitForSelector('#home-rewards .reward-card');
            await noScroll('home'); await shot('home');
            check(await page.evaluate(() => allHabitCompletions.length === 1200), `${label} all completions loaded`);

            await page.click('.family-member-card');
            await page.waitForSelector('.habit-card');
            await noScroll('member'); await shot('member');
            const bubble = page.locator('.check-bubble').first();
            await bubble.click();
            check(await page.locator('.check-bubble.checked').count() === 1, `${label} a tick shows`);

            await page.click('#floating-gear-btn');
            const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export-json-btn')]);
            const backup = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
            check(backup.completions.length === 1201, `${label} backup completions ${backup.completions.length}`);
            await page.click('#settings-rewards-btn');
            await noScroll('rewards'); await shot('rewards');

            await page.click('#home-nav-title');
            await page.click('#home-archive-btn');
            await page.waitForSelector('#archive-list .card');
            await page.click('#close-archive-modal');
            await page.click('#home-bank-btn');
            await noScroll('task bank'); await shot('bank');
            await page.click('#close-bank-modal');

            await page.click('#start-meeting-btn');
            await page.waitForSelector('.reel-scene');
            await noScroll('reel');
            await page.click('#reel-skip-all-btn');
            await noScroll('leaderboard'); await shot('board');

            await page.goto('http://app.test/changelog.html');
            await page.waitForSelector('#todo .card');
            await noScroll('change log');

            check(errors.length === 0, `${label} page errors: ${errors.join('; ')}`);
            await page.close();
        }
    }
    await browser.close();
    console.log(problems ? `${problems} problems` : 'smoke ok');
    process.exit(problems ? 1 : 0);
})();
