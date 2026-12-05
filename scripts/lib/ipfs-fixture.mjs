// A complete, consistent stand-in for the card set after "npm run ipfs:upload", in a folder of its own, for the
// e2e tests and the rehearsal. It never touches assets/ and never uses the network:
//   <dir>/png            the real pictures (a link to assets/png)
//   <dir>/metadata       the real card files, image lines pointing at ipfs://<imagesCid>/NNN.png (as ipfs:prepare does)
//   <dir>/ipfs-metadata  1.json to 100.json and collection.json, the folder that would go to IPFS
//   <dir>/provenance.json and <dir>/ipfs.json, written the way the upload writes them
// The CIDs are given (the tests use made up ones) or worked out by a function (the rehearsal uses real ones).
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { COLLECTION_IMAGE_CARD, collectionJson } from './collection.mjs';
import { PROVENANCE_METHOD, TOTAL, ipfsRecordCheck, pad, provenanceOf, retarget, sha256 } from './cardset.mjs';

export async function writeIpfsFixture({ sourceAssets, dir, imagesCid, metadataCid, siteUrl }) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'metadata'), { recursive: true });
  mkdirSync(join(dir, 'ipfs-metadata'), { recursive: true });
  symlinkSync(join(sourceAssets, 'png'), join(dir, 'png'), 'dir');
  const imagesCidValue = typeof imagesCid === 'function' ? await imagesCid() : imagesCid;
  for (let n = 1; n <= TOTAL; n++) {
    const { text } = retarget(readFileSync(join(sourceAssets, 'metadata', `${pad(n)}.json`), 'utf8'), n, imagesCidValue);
    writeFileSync(join(dir, 'metadata', `${pad(n)}.json`), text);
    writeFileSync(join(dir, 'ipfs-metadata', `${n}.json`), text);
  }
  writeFileSync(join(dir, 'ipfs-metadata', 'collection.json'), collectionJson({ image: `ipfs://${imagesCidValue}/${COLLECTION_IMAGE_CARD}.png`, externalLink: siteUrl }));
  const provenance = provenanceOf(dir);
  writeFileSync(join(dir, 'provenance.json'), `${JSON.stringify({ provenance, method: PROVENANCE_METHOD }, null, 2)}\n`);

  const list = (folder, names) => names.map((name) => {
    const bytes = readFileSync(join(dir, folder, name));
    return { name, bytes: bytes.length, sha256: sha256(bytes), path: join(dir, folder, name) };
  });
  const images = list('png', Array.from({ length: TOTAL }, (_, i) => `${pad(i + 1)}.png`));
  const metadata = list('ipfs-metadata', [...Array.from({ length: TOTAL }, (_, i) => `${i + 1}.json`), 'collection.json']);
  const metadataCidValue = typeof metadataCid === 'function' ? await metadataCid(metadata) : metadataCid;
  const strip = (files) => files.map(({ name, bytes, sha256: s }) => ({ name, bytes, sha256: s }));
  const record = {
    about: 'A stand-in made by scripts/lib/ipfs-fixture.mjs for the tests or the rehearsal. Not real uploads.',
    images: { status: 'uploaded', cid: imagesCidValue, count: TOTAL, files: strip(images) },
    metadata: { status: 'uploaded', cid: metadataCidValue, count: TOTAL + 1, files: strip(metadata) },
    siteUrl, provenance, baseUri: `ipfs://${metadataCidValue}/`,
  };
  writeFileSync(join(dir, 'ipfs.json'), `${JSON.stringify(record, null, 2)}\n`);
  const { problems } = ipfsRecordCheck({ assetsDir: dir });
  if (problems.length) throw new Error(`the IPFS fixture is not consistent: ${problems.join(' ')}`);
  // Where each file of each folder is, by CID and name, so a fake gateway can serve them.
  const byCid = new Map([[imagesCidValue, new Map(images.map((f) => [f.name, f.path]))], [metadataCidValue, new Map(metadata.map((f) => [f.name, f.path]))]]);
  return { assetsDir: dir, ipfsFile: join(dir, 'ipfs.json'), record, provenance, imagesCid: imagesCidValue, metadataCid: metadataCidValue, byCid };
}

// The card set as it was before any upload, in assetsDir (which must already hold png/): the real pictures and card files with every image line
// back at ipfs://REPLACE_CID/NNN.png (the placeholder the card set is built with), and the fingerprint of exactly
// those files. Only the image line changes (retarget checks that line by line), so it gives the same "before" state
// whether sourceAssets still says REPLACE_CID or already points at a real upload. Never touches sourceAssets.
export const PLACEHOLDER_CID = 'REPLACE_CID';
export function writePreUploadCards({ sourceAssets, assetsDir }) {
  mkdirSync(join(assetsDir, 'metadata'), { recursive: true });
  for (let n = 1; n <= TOTAL; n++) {
    const { text } = retarget(readFileSync(join(sourceAssets, 'metadata', `${pad(n)}.json`), 'utf8'), n, PLACEHOLDER_CID);
    writeFileSync(join(assetsDir, 'metadata', `${pad(n)}.json`), text);
  }
  const provenance = provenanceOf(assetsDir);
  writeFileSync(join(assetsDir, 'provenance.json'), `${JSON.stringify({ provenance, method: PROVENANCE_METHOD }, null, 2)}\n`);
  return { provenance };
}

// The bytes a gateway path /ipfs/<cid>/<name> would give for a fixture, or null.
export function fixtureFile(fixture, cid, name) {
  const path = fixture.byCid.get(cid)?.get(name);
  return path && existsSync(path) ? readFileSync(path) : null;
}
