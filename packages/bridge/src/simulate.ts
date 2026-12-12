import { parseArgs } from 'node:util';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fakeSftp } from './fakeSftp.ts';
import { astmOrdersIn, fakeEmr, fakePrinter, hl7Query, workOrderOf, ormMessage, labelCount, astmQuery, astmResults, astmTo, astmWhenConnected, bloodCount, oruMessage, sendTo, sendWhenConnected } from './simulator.ts';

// npm run simulate -- --connect localhost:5100 --sample 261211000101
// npm run simulate -- --listen 6000 --sample 261211000101 --repeat
// npm run simulate -- --astm --connect localhost:5101 --sample 261211000101
// npm run simulate -- --astm --query --connect localhost:5101 --sample 261211000101
// npm run simulate -- --query --connect localhost:5100 --sample 261211000101
// npm run simulate -- --printer 9100 --out ./printed
// npm run simulate -- --emr --connect localhost:6661 --mrn SIM-1 --test CBC --test BIOCHEM [--cancel] [--urgent]
// npm run simulate -- --emr --listen 6662 [--refuse]
// npm run simulate -- --sftp 2222 --out ./sftp --key "ssh-ed25519 AAAA… scopex-bridge" [--user lab]
//
// Sends a synthetic blood count for each sample ID, as an analyzer would:
// HL7 over MLLP, or ASTM with --astm. --connect: to a bridge listening for
// this analyzer (tcp-server). --listen: wait for a bridge that connects to
// this analyzer (tcp-client). --qc sends a quality-control sample; --repeat
// sends each message twice, as an analyzer does when it missed an
// acknowledgement. --query asks which tests to run for the samples instead
// (ASTM Q records, or over HL7 a QBP^Q11), and prints the answer. --printer runs a label printer on that
// port instead: each job's ZPL is saved in --out (default ./printed).
// --emr acts as a hospital EMR instead: it sends one order (ORM^O01) for a
// synthetic patient with the given tests, each with its own placer number
// (--placer prefix, default the MRN); --cancel cancels them instead. With
// --listen it takes results instead (ORU^R01, from a bridge's results out):
// it prints the order and test of each and answers AA, or AE with --refuse.
// --sftp runs an EMR's SFTP server instead: it lets in the bridge's key
// (from scopex-bridge ssh-key; any key without --key), prints its host key
// for Scopex, and keeps the files in --out (default ./sftp), so /inbox is
// <out>/inbox.

const { values } = parseArgs({
    options: {
        connect: { type: 'string' },
        listen: { type: 'string' },
        sample: { type: 'string', multiple: true, default: [] },
        qc: { type: 'boolean', default: false },
        repeat: { type: 'boolean', default: false },
        astm: { type: 'boolean', default: false },
        query: { type: 'boolean', default: false },
        sender: { type: 'string', default: 'SIMULATOR^LAB' },
        printer: { type: 'string' },
        out: { type: 'string', default: 'printed' },
        host: { type: 'string', default: '0.0.0.0' },
        emr: { type: 'boolean', default: false },
        mrn: { type: 'string', default: 'SIM-1' },
        test: { type: 'string', multiple: true, default: [] },
        placer: { type: 'string' },
        cancel: { type: 'boolean', default: false },
        urgent: { type: 'boolean', default: false },
        refuse: { type: 'boolean', default: false },
        sftp: { type: 'string' },
        key: { type: 'string' },
        user: { type: 'string' },
    },
});

if (values.sftp) {
    const out = path.resolve(values.out === 'printed' ? 'sftp' : values.out);
    const server = await fakeSftp(Number(values.sftp), out, {
        host: values.host,
        ...(values.key ? { authorizedKey: values.key } : {}),
        ...(values.user ? { user: values.user } : {}),
        onFile: (name) => console.log(`received ${name}`),
    });
    console.log(`SFTP server on port ${server.port}, files in ${out}${values.key ? '' : ' (any key is let in)'}`);
    console.log(`Host key: ${server.hostKey}`);
    await new Promise(() => {});
}

if (values.emr && values.listen) {
    await fakeEmr(
        Number(values.listen),
        (hl7) => {
            const lines = hl7.split('\r');
            // MSH-1 is the separator itself, so MSH's fields sit one place earlier.
            const field = (seg: string, n: number) => lines.find((l) => l.startsWith(`${seg}|`))?.split('|')[seg === 'MSH' ? n - 1 : n] ?? '';
            const results = lines.filter((l) => l.startsWith('OBX|')).length;
            // No patient details on the screen: the control ID, placer number, test and count.
            console.log(`${field('MSH', 9)} ${field('MSH', 10)}: placer ${field('OBR', 2) || '(none)'}, test ${field('OBR', 4).split('^')[0]}, ${results} result(s), status ${field('OBR', 25)} → ${values.refuse ? 'AE' : 'AA'}`);
        },
        { answer: () => (values.refuse ? 'AE' : 'AA'), host: values.host },
    );
    console.log(`EMR taking results on port ${values.listen}${values.refuse ? ' (refusing them)' : ''}`);
    await new Promise(() => {});
}

if (values.emr) {
    if (!values.connect || !values.test.length) {
        console.log('Usage: simulate --emr --connect host:port --mrn <id> --test <code> [--test …] [--placer <prefix>] [--cancel] [--urgent]');
        console.log('       simulate --emr --listen <port> [--refuse]');
        process.exit(1);
    }
    const [h = 'localhost', p = '6661'] = values.connect.includes(':') ? values.connect.split(':') : ['localhost', values.connect];
    const prefix = values.placer ?? values.mrn;
    const message = ormMessage({
        patient: { mrn: values.mrn, family: 'Simulated', given: 'Patient', dob: '19800101', sex: 'U' },
        tests: values.test.map((code, i) => ({ placer: `${prefix}-${i + 1}`, code })),
        control: values.cancel ? 'CA' : 'NW',
        urgent: values.urgent,
    });
    const [code] = await sendTo(h, Number(p), [message]);
    console.log(`${values.cancel ? 'Cancel' : 'Order'} for ${values.mrn} (${values.test.join(', ')}): ${code}`);
    process.exit(code === 'AA' ? 0 : 1);
}

if (values.printer) {
    const dir = path.resolve(values.out);
    mkdirSync(dir, { recursive: true });
    let n = 0;
    await fakePrinter(
        Number(values.printer),
        (zpl) => {
            const file = path.join(dir, `job-${Date.now()}-${++n}.zpl`);
            writeFileSync(file, zpl);
            console.log(`${labelCount(zpl)} label(s), ${Buffer.byteLength(zpl)} bytes → ${file}`);
        },
        values.host,
    );
    console.log(`Label printer listening on port ${values.printer}; saving jobs in ${dir}`);
    await new Promise(() => {});
}

const qcId = `QC-${Date.now().toString().slice(-6)}`;
const samples = [...values.sample, ...(values.qc ? [qcId] : [])];
if (values.query && !values.astm && values.connect && samples.length) {
    const [h = 'localhost', p = '5100'] = values.connect.includes(':') ? values.connect.split(':') : ['localhost', values.connect];
    for (const sampleId of samples) {
        const { status, orders } = await hl7Query(h, Number(p), sampleId);
        const work = orders.map(workOrderOf);
        console.log(`${sampleId}: ${status}${work.length ? ` → ${work.map((w) => `${w.tests.join(', ')}${w.priority === 'S' ? ' (urgent)' : ''}`).join('; ')}` : ''}`);
    }
    process.exit(0);
}

if (!samples.length || (!values.connect && !values.listen) || (values.query && !values.astm && !values.connect)) {
    console.log('Usage: simulate [--astm] [--query] (--connect host:port | --listen port) --sample <barcode> [--sample …] [--qc] [--repeat]');
    process.exit(1);
}
const [host = 'localhost', port = '5100'] = values.connect?.includes(':') ? values.connect.split(':') : ['localhost', values.connect ?? values.listen];
if (values.listen) console.log(`Waiting for the bridge to connect on port ${values.listen}…`);

if (values.astm) {
    const messages = values.query
        ? [astmQuery(samples)]
        : samples.flatMap((sampleId) => {
              const m = astmResults({ sampleId, results: bloodCount(), qc: sampleId === qcId });
              return values.repeat ? [m, m] : [m];
          });
    const options = { answers: values.query ? 1 : 0 };
    const { delivered, received } = values.connect ? await astmTo(host, Number(port), messages, options) : await astmWhenConnected(Number(values.listen), messages, options);
    if (values.query) {
        for (const o of astmOrdersIn(received[0] ?? 'H|\\^&\rL|1|I')) console.log(`${o.sampleId}: ${o.reportType === 'Y' ? 'no order' : o.tests.join(', ')}`);
    } else {
        messages.forEach((m, i) => console.log(`${m.split('\r')[2]?.split('|')[2]}: ${delivered[i] ? 'accepted' : 'not accepted'}`));
    }
} else {
    const messages = samples.flatMap((sampleId) => {
        const m = oruMessage({ sampleId, results: bloodCount(), sender: values.sender });
        return values.repeat ? [m, m] : [m];
    });
    const codes = values.connect ? await sendTo(host, Number(port), messages) : await sendWhenConnected(Number(values.listen), messages);
    messages.forEach((m, i) => console.log(`${m.split('\r')[1]?.split('|')[3]}: ${codes[i]}`));
}
