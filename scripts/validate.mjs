#!/usr/bin/env node
// Validation evidence for a Scopex release.
//
//   npm run validate -- [--by "Name, role"] [--url https://lab.example.org] [--out folder]
//
// Runs the whole automated test suite, traces each result to the
// requirements in docs/validation/requirements.json, and writes a report
// (Markdown, plus the raw results as JSON) a lab can sign and keep as
// evidence. With --url it also checks a running install: that it answers,
// which version it runs, and its security headers. It never signs in and
// sends no patient data. Exits with 1 if any test or check failed.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir, type as osType, release as osRelease } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { argv, exit, version as nodeVersion } from 'node:process';

const args = {};
for (let i = 2; i < argv.length; i++) if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.resolve(args.out ?? path.join(root, 'validation-reports'));
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const { requirements } = JSON.parse(readFileSync(path.join(root, 'docs/validation/requirements.json'), 'utf8'));
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const git = (...a) => {
    try {
        return execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
        return '';
    }
};

// ---------- 1. The test suite ----------

console.log('Running the test suite (a few minutes)…');
const raw = path.join(tmpdir(), `scopex-validate-${process.pid}.json`);
const run = spawnSync('npx', ['vitest', 'run', '--reporter=json', `--outputFile=${raw}`], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, CI: 'true' }, shell: process.platform === 'win32' });
let suite;
try {
    suite = JSON.parse(readFileSync(raw, 'utf8'));
} catch {
    console.error(`The test suite didn't produce results (exit ${run.status}).`);
    exit(1);
}
const tests = suite.testResults.flatMap((f) =>
    f.assertionResults.map((t) => ({ file: path.relative(root, f.name), name: [...(t.ancestorTitles ?? []), t.title].join(' > '), status: t.status, failure: t.failureMessages?.[0]?.split('\n')[0] })),
);
// A test's name is "describe > … > test".
const matches = (t, ref) => t.file === ref.file && (!ref.match || t.name.includes(ref.match));

const traced = new Set();
const rows = requirements.map((r) => {
    const found = [];
    const unmatched = [];
    for (const ref of r.tests) {
        const hit = tests.filter((t) => matches(t, ref));
        if (!hit.length) unmatched.push(ref);
        for (const t of hit) {
            found.push(t);
            traced.add(t);
        }
    }
    const failed = found.filter((t) => t.status === 'failed');
    const passed = found.filter((t) => t.status === 'passed');
    // A skipped test proves nothing: it fails the requirement too.
    const skipped = found.filter((t) => t.status !== 'passed' && t.status !== 'failed');
    const status = unmatched.length || failed.length || skipped.length || !passed.length ? 'FAIL' : 'PASS';
    return { ...r, status, passed: passed.length, failed, unmatched, skipped };
});
const untraced = tests.filter((t) => !traced.has(t));

// ---------- 2. A running install (optional) ----------

const live = [];
if (args.url) {
    const base = args.url.replace(/\/$/, '');
    const check = async (what, fn) => {
        try {
            const detail = await fn();
            live.push({ what, ok: true, detail });
        } catch (err) {
            live.push({ what, ok: false, detail: err.message });
        }
    };
    const get = async (p) => {
        const res = await fetch(base + p, { redirect: 'manual' });
        return { res, body: await res.text() };
    };
    await check('Answers (GET /api/v1/health)', async () => {
        const { res } = await get('/api/v1/health');
        if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
        return 'HTTP 200';
    });
    await check('Reaches its database (GET /api/v1/health/ready)', async () => {
        const { res } = await get('/api/v1/health/ready');
        if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
        return 'HTTP 200';
    });
    await check(`Runs the version validated here (${pkg.version})`, async () => {
        const { res, body } = await get('/fhir/r4/metadata');
        const running = JSON.parse(body).software?.version;
        if (res.status !== 200 || running !== pkg.version) throw new Error(`it runs ${running ?? 'an unknown version'}`);
        return running;
    });
    await check('Security headers on the API', async () => {
        const { res } = await get('/api/v1/health');
        const csp = res.headers.get('content-security-policy') ?? '';
        const problems = [];
        if (!/frame-ancestors 'none'/.test(csp)) problems.push("CSP with frame-ancestors 'none'");
        if (!/nosniff/.test(res.headers.get('x-content-type-options') ?? '')) problems.push('X-Content-Type-Options');
        if (base.startsWith('https:') && !/max-age=\d+/.test(res.headers.get('strict-transport-security') ?? '')) problems.push('Strict-Transport-Security');
        if (problems.length) throw new Error(`missing: ${problems.join(', ')}`);
        return 'CSP, nosniff' + (base.startsWith('https:') ? ', HSTS' : '');
    });
    await check('The web page can\'t be framed by other sites', async () => {
        const { res } = await get('/');
        const csp = res.headers.get('content-security-policy') ?? '';
        if (!/frame-ancestors 'none'/.test(csp) && !/deny/i.test(res.headers.get('x-frame-options') ?? '')) throw new Error("no frame-ancestors 'none' or X-Frame-Options: DENY");
        return /default-src/.test(csp) ? 'full CSP' : "frame-ancestors 'none'";
    });
    await check('Demo mode is off (no published test accounts)', async () => {
        const { res } = await get('/api/v1/demo/accounts');
        if (res.status === 200) throw new Error('demo mode is ON: test accounts, admin included, are open to anyone');
        return `HTTP ${res.status}`;
    });
    await check('Patient data needs signing in (GET /api/v1/patients)', async () => {
        const { res } = await get('/api/v1/patients');
        if (res.status !== 401) throw new Error(`HTTP ${res.status}`);
        return 'HTTP 401';
    });
}

// ---------- 3. The report ----------

const commit = git('rev-parse', 'HEAD');
const dirty = git('status', '--porcelain', '--untracked-files=no');
const totals = { tests: tests.length, passed: tests.filter((t) => t.status === 'passed').length, failed: tests.filter((t) => t.status === 'failed').length };
const ok = totals.failed === 0 && rows.every((r) => r.status === 'PASS') && live.every((c) => c.ok);
const esc = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');

const md = [
    `# Scopex validation report`,
    ``,
    `**Result: ${ok ? 'PASS' : 'FAIL'}**`,
    ``,
    `| | |`,
    `|---|---|`,
    `| Date | ${new Date().toISOString()} |`,
    `| Scopex version | ${pkg.version} |`,
    `| Source commit | ${commit || 'unknown (not a git checkout)'}${dirty ? ' **with local changes**' : ''} |`,
    `| Node.js | ${nodeVersion} |`,
    `| Operating system | ${osType()} ${osRelease()} |`,
    `| Run by | ${esc(args.by ?? '(not given: use --by "Name, role")')} |`,
    ...(args.url ? [`| Install checked | ${esc(args.url)} |`] : []),
    ``,
    `Tests run: ${totals.tests}. Passed: ${totals.passed}. Failed: ${totals.failed}.`,
    ``,
    `## Requirements`,
    ``,
    `| ID | Area | Requirement | Tests passed | Result |`,
    `|---|---|---|---:|---|`,
    ...rows.map((r) => `| ${r.id} | ${r.area} | ${esc(r.text)} | ${r.passed} | ${r.status} |`),
    ``,
    ...rows
        .filter((r) => r.status === 'FAIL')
        .flatMap((r) => [
            `### ${r.id}: what failed`,
            ``,
            ...r.failed.map((t) => `- Test failed: \`${t.file}\`: ${esc(t.name)}${t.failure ? `: ${esc(t.failure)}` : ''}`),
            ...r.skipped.map((t) => `- Test not run (${t.status}): \`${t.file}\`: ${esc(t.name)}`),
            ...r.unmatched.map((ref) => `- No test found for \`${ref.file}\`${ref.match ? ` matching "${esc(ref.match)}"` : ''}`),
            ...(r.passed || r.failed.length || r.unmatched.length ? [] : ['- No test passed']),
            ``,
        ]),
    ...(live.length
        ? [`## The running install`, ``, `| Check | Result | Detail |`, `|---|---|---|`, ...live.map((c) => `| ${esc(c.what)} | ${c.ok ? 'PASS' : 'FAIL'} | ${esc(c.detail)} |`), ``]
        : []),
    `## Tests not traced to a requirement`,
    ``,
    `${untraced.length} of ${tests.length} tests check details below the requirements above (their results are in the JSON file).${totals.failed ? ` Failed among them: ${untraced.filter((t) => t.status === 'failed').length}.` : ''}`,
    ``,
    `## Sign-off`,
    ``,
    `This report shows that the automated tests shipped with this Scopex version passed on the computer named above. It is not a certification. The lab's own validation (its tests, reference ranges, analyzers, interfaces, labels and procedures) is recorded separately; see docs/validation/README.md.`,
    ``,
    `| | Name | Signature | Date |`,
    `|---|---|---|---|`,
    `| Performed by | | | |`,
    `| Reviewed by | | | |`,
    `| Approved by (laboratory director) | | | |`,
    ``,
].join('\n');

mkdirSync(outDir, { recursive: true });
const base = path.join(outDir, `scopex-${pkg.version}-validation-${stamp}`);
writeFileSync(`${base}.md`, md);
writeFileSync(`${base}.json`, JSON.stringify({ version: pkg.version, commit, localChanges: Boolean(dirty), node: nodeVersion, at: new Date().toISOString(), by: args.by ?? null, ok, totals, requirements: rows.map(({ failed, unmatched, skipped, ...r }) => ({ ...r, failed: failed.map((t) => t.name), skipped: skipped.map((t) => t.name), unmatched })), live, tests }, null, 2));
console.log(`\n${ok ? 'PASS' : 'FAIL'}: ${totals.passed}/${totals.tests} tests passed; ${rows.filter((r) => r.status === 'PASS').length}/${rows.length} requirements met${live.length ? `; ${live.filter((c) => c.ok).length}/${live.length} install checks passed` : ''}.`);
console.log(`Report: ${base}.md`);
exit(ok ? 0 : 1);
