// Fails if any production dependency has a license that can't be combined
// with Scopex's AGPL-3.0. Dev-only tools (build, test) are not distributed,
// so they are not checked.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ALLOWED = new Set([
    'MIT', 'MIT-0', 'ISC', '0BSD', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'Zlib',
    'BlueOak-1.0.0', 'CC0-1.0', 'Unlicense', 'Python-2.0', 'MPL-2.0', 'CC-BY-4.0',
    'LGPL-2.1-or-later', 'LGPL-3.0-only', 'LGPL-3.0-or-later',
    'GPL-3.0-only', 'GPL-3.0-or-later', 'AGPL-3.0-only', 'AGPL-3.0-or-later',
]);

// "(MIT OR Apache-2.0)" passes if any branch is allowed; "A AND B" needs both.
function isAllowed(expr) {
    const e = expr.trim().replace(/^\((.*)\)$/, '$1');
    if (/ OR /i.test(e)) return e.split(/ OR /i).some(isAllowed);
    if (/ AND /i.test(e)) return e.split(/ AND /i).every(isAllowed);
    return ALLOWED.has(e.replace(/[()]/g, '').trim());
}

const root = process.cwd();
const tree = JSON.parse(
    execFileSync('npm', ['ls', '--omit=dev', '--all', '--json', '--long'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }),
);

const seen = new Map();
(function walk(deps = {}) {
    for (const [name, info] of Object.entries(deps)) {
        const key = `${name}@${info.version}`;
        if (seen.has(key) || !info.path) continue;
        let license = info.license;
        if (!license) {
            try {
                const pkg = JSON.parse(readFileSync(join(info.path, 'package.json'), 'utf8'));
                // Older packages use the deprecated "licenses": [{ type }] array.
                license = pkg.license ?? (Array.isArray(pkg.licenses) ? pkg.licenses.map((l) => l.type ?? l).join(' AND ') : undefined);
            } catch {
                /* missing package.json is reported as UNKNOWN below */
            }
        }
        if (license && typeof license === 'object') license = license.type;
        seen.set(key, license ?? 'UNKNOWN');
        walk(info.dependencies);
    }
})(tree.dependencies);

const bad = [...seen].filter(([, lic]) => !isAllowed(String(lic)));
if (bad.length) {
    console.error('Dependencies with licenses not on the AGPL-compatible allowlist:');
    for (const [pkg, lic] of bad) console.error(`  ${pkg}: ${lic}`);
    console.error('\nIf a license is compatible, add it to ALLOWED in scripts/check-licenses.mjs with a note in the pull request.');
    process.exit(1);
}
console.log(`License check passed: ${seen.size} production packages.`);
