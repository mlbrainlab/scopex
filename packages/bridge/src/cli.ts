#!/usr/bin/env node
import os from 'node:os';
import { parseArgs } from 'node:util';
import { generateKeyPairSync } from 'node:crypto';
import { ApiClient, ApiError } from './client.ts';
import { addressProblem, dataDir, ensureDir, loadIdentity, saveIdentity, settings } from './config.ts';
import { createLog } from './log.ts';
import { Queue } from './queue.ts';
import { loadSshKey } from './transports/sftp.ts';
import { BridgeService } from './service.ts';
import { VERSION } from './version.ts';
import path from 'node:path';

// scopex-bridge pair --url https://lab.example.org --code XXXX-XXXX-XXXX
// scopex-bridge run
// scopex-bridge status
// scopex-bridge ssh-key

const USAGE = `Scopex lab bridge ${VERSION}

  pair --url <Scopex address> --code <pairing code>
      Connect this bridge to Scopex, with the code an admin made under
      Admin → Lab bridges. Keeps its key in SCOPEX_BRIDGE_DIR (now ${dataDir()}).
      The address must be https://, except for this computer; --allow-http
      (or SCOPEX_ALLOW_HTTP=true) allows plain HTTP on a trusted network.
  run
      Run the bridge: connect to the instruments, deliver their messages.
  status
      Show which Scopex this bridge is paired with and how many messages wait.
  ssh-key
      Show this bridge's SSH public key, for an EMR's SFTP server to let it
      in (the line for authorized_keys). Made the first time it is needed.
`;

async function pair(args: string[]) {
    const { values } = parseArgs({
        args,
        options: { url: { type: 'string' }, code: { type: 'string' }, force: { type: 'boolean', default: false }, 'allow-http': { type: 'boolean', default: false } },
    });
    const url = values.url ?? process.env.SCOPEX_URL;
    if (!url || !values.code) throw new Error('Give --url (or SCOPEX_URL) and --code');
    const problem = addressProblem(url, values['allow-http'] || process.env.SCOPEX_ALLOW_HTTP === 'true');
    if (problem) throw new Error(problem);
    const dir = dataDir();
    if (loadIdentity(dir) && !values.force) throw new Error(`This bridge is already paired (${path.join(dir, 'bridge.json')}). Add --force to pair it again.`);
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const res = await ApiClient.pair(url, {
        code: values.code,
        publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
        version: VERSION,
        hostname: os.hostname(),
    });
    saveIdentity(dir, { url: new URL(url).origin, bridgeId: res.bridgeId, name: res.name, privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() });
    console.log(`Paired as "${res.name}". Start the bridge with: scopex-bridge run`);
}

async function run() {
    const dir = dataDir();
    const identity = loadIdentity(dir);
    if (!identity) throw new Error(`This bridge isn’t paired yet (no ${path.join(dir, 'bridge.json')}). Run: scopex-bridge pair --url … --code …`);
    ensureDir(dir);
    const service = new BridgeService({ identity, dir, settings: settings(), log: createLog() });
    await service.start();
    let stopping = false;
    const stop = async () => {
        if (stopping) return;
        stopping = true;
        await service.stop();
        process.exit(0);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
}

function status() {
    const dir = dataDir();
    const identity = loadIdentity(dir);
    if (!identity) {
        console.log('Not paired.');
        return;
    }
    console.log(`Paired with ${identity.url} as "${identity.name}" (${identity.bridgeId}).`);
    ensureDir(dir);
    const queue = new Queue(path.join(dir, 'queue.db'));
    const { pending, oldestPendingAt } = queue.stats();
    queue.close();
    console.log(pending ? `${pending} message(s) waiting to be delivered, the oldest from ${oldestPendingAt}.` : 'No messages waiting.');
}

const [command = 'help', ...rest] = process.argv.slice(2);
try {
    if (command === 'pair') await pair(rest);
    else if (command === 'run') await run();
    else if (command === 'status') status();
    else if (command === 'ssh-key') {
        ensureDir(dataDir());
        console.log((await loadSshKey(dataDir())).publicKey);
    }
    else console.log(USAGE);
} catch (err) {
    console.error(err instanceof ApiError ? `Scopex refused: ${err.message}` : (err as Error).message);
    process.exit(1);
}
