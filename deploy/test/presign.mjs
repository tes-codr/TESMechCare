// Signed links for the local check (deploy/test/local-check.sh): the same kind the API signs
// (common/storage/object-storage.ts), for one object on the files host. Usage:
//   node deploy/test/presign.mjs <secrets dir> <public endpoint> <bucket> <key> get
//   node deploy/test/presign.mjs <secrets dir> <public endpoint> <bucket> <key> put <size>
// Reads the storage keys from the secrets files and prints only the signed URL.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { S3Client, GetObjectCommand, PutObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const [dir, endpoint, bucket, key, method, size] = process.argv.slice(2);
const read = (name) => readFileSync(`${dir}/${name}`, 'utf8').trim();
const client = new S3Client({
  endpoint,
  region: 'ap-south-1',
  forcePathStyle: true,
  credentials: {
    accessKeyId: read('s3_access_key_id'),
    secretAccessKey: read('s3_secret_access_key'),
  },
  // As the app: no SDK checksum of an empty body in an upload link.
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED',
});
const url =
  method === 'put'
    ? await getSignedUrl(
        client,
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          ContentType: 'text/plain',
          ContentLength: Number(size),
        }),
        { expiresIn: 300, signableHeaders: new Set(['content-type', 'content-length']) },
      )
    : await getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: key }), {
        expiresIn: 300,
      });
console.log(url);
