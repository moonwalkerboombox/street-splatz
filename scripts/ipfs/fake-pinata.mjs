// A stand in for Pinata and for public IPFS gateways, for the tests of the IPFS scripts. Nothing leaves this computer.
// It speaks the same endpoints the scripts use:
//   POST /pinning/pinFileToIPFS   multipart form: "file" fields named <folder>/<name>, pinataMetadata, pinataOptions
//   GET  /data/pinList?cid=...    { count, rows: [{ ipfs_pin_hash, size, date_pinned, metadata: { name } }] }
//   GET  /data/testAuthentication
//   GET  /ipfs/<cid>/<name>       the file, like a path gateway
// The CIDs it answers with are real: worked out from the uploaded bytes with the same importer the scripts use.
import { createServer } from 'node:http';
import { folderCid } from './lib.mjs';

export async function startFakePinata(opts = {}) {
  const o = {
    profile: 'kubo', // how this "Pinata" chunks folders
    cidOverride: null, // answer with this CID instead of the real one
    dropResponseOnce: false, // pin the folder, then cut the connection before answering (a crash mid upload)
    corrupt: null, // { cid, name }: serve other bytes for this file
    down: false, // every gateway request fails with 504
    busyFirst: 0, // the first N gateway requests get 429
    busyAlways: false, // every gateway request gets 429 (a rate limited public gateway)
    pinListStatus: 200, // answer pinList with this status (403: a key without the Data permission)
    pins: new Map(), // shared between servers to act as several gateways onto one network
    ...opts,
  };
  const log = { posts: [], authHeaders: 0, gets: [], pinListCalls: 0 };
  let busyLeft = o.busyFirst;
  let dropped = false;

  const server = createServer(async (req, res) => {
    if (req.headers.authorization) log.authHeaders++;
    const url = new URL(req.url, 'http://fake');
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, { 'content-type': type });
      res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };
    try {
      if (req.method === 'POST' && url.pathname === '/pinning/pinFileToIPFS') {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const form = await new Request('http://fake/', { method: 'POST', headers: { 'content-type': req.headers['content-type'] }, body: Buffer.concat(chunks) }).formData();
        const files = [];
        for (const [key, value] of form) if (key === 'file') files.push({ path: value.name, content: new Uint8Array(await value.arrayBuffer()) });
        const options = JSON.parse(form.get('pinataOptions') || '{}');
        const metadata = JSON.parse(form.get('pinataMetadata') || '{}');
        const folders = new Set(files.map((f) => f.path.split('/')[0]));
        const entry = { fileNames: files.map((f) => f.path), options, metadata, folders: [...folders] };
        log.posts.push(entry);
        if (!files.length || folders.size !== 1 || files.some((f) => f.path.split('/').length !== 2)) return send(400, { error: 'files must be <folder>/<name>' });
        if (options.cidVersion !== 1) return send(400, { error: 'this test expects cidVersion 1' });
        const named = files.map((f) => ({ name: f.path.split('/')[1], content: f.content }));
        const real = await folderCid(named, o.profile);
        const cid = o.cidOverride || real;
        const isDuplicate = o.pins.has(cid);
        o.pins.set(cid, { name: metadata.name, files: new Map(named.map((f) => [f.name, Buffer.from(f.content)])), size: named.reduce((s, f) => s + f.content.length, 0), at: new Date().toISOString() });
        if (o.dropResponseOnce && !dropped) { dropped = true; req.socket.destroy(); return undefined; }
        return send(200, { IpfsHash: cid, PinSize: o.pins.get(cid).size, Timestamp: o.pins.get(cid).at, isDuplicate });
      }
      if (req.method === 'GET' && url.pathname === '/data/pinList') {
        log.pinListCalls++;
        if (o.pinListStatus !== 200) return send(o.pinListStatus, { error: 'NOT_AUTHORIZED' });
        log.pinListCids = [...(log.pinListCids || []), url.searchParams.get('cid')];
        const want = url.searchParams.get('cid');
        const rows = [...o.pins.entries()].filter(([cid]) => !want || cid === want)
          .map(([cid, p]) => ({ ipfs_pin_hash: cid, size: p.size, date_pinned: p.at, metadata: { name: p.name } }));
        return send(200, { count: rows.length, rows });
      }
      if (req.method === 'GET' && url.pathname === '/data/testAuthentication') return send(200, { message: 'Congratulations! You are communicating with the Pinata API!' });
      if (req.method === 'GET' && url.pathname.startsWith('/ipfs/')) {
        log.gets.push(url.pathname);
        if (o.down) return send(504, 'gateway timeout', 'text/plain');
        if (o.busyAlways) return send(429, 'too many requests', 'text/plain');
        if (busyLeft > 0) { busyLeft--; return send(429, 'too many requests', 'text/plain'); }
        const [, , cid, name] = url.pathname.split('/');
        const file = o.pins.get(cid)?.files.get(name);
        if (!file) return send(404, 'not found', 'text/plain');
        if (o.corrupt && o.corrupt.cid === cid && o.corrupt.name === name) return send(200, Buffer.concat([file, Buffer.from('x')]), 'application/octet-stream');
        return send(200, file, 'application/octet-stream');
      }
      return send(404, { error: 'no such endpoint' });
    } catch (err) {
      return send(500, { error: err.message });
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, gateway: `${url}/ipfs/`, log, opts: o, close: () => new Promise((r) => server.close(r)) };
}
