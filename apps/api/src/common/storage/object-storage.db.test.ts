import { randomBytes } from 'node:crypto';
import { DeleteBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { describe, expect, it } from 'vitest';
import { ObjectStorage, storageConfigFromEnv } from './object-storage.js';

// The database test files all start the auth app at once, and each makes sure the test bucket
// exists. On an empty store (every CI run) they race to create it; every one must succeed.

describe('ensureBucket', () => {
  it('succeeds for every caller when several create the same new bucket at once', async () => {
    const config = { ...storageConfigFromEnv(), bucket: `race-${randomBytes(4).toString('hex')}` };
    try {
      const results = await Promise.allSettled(
        Array.from({ length: 8 }, () => new ObjectStorage(config).ensureBucket()),
      );
      expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
    } finally {
      const client = new S3Client({
        endpoint: config.endpoint,
        region: config.region,
        forcePathStyle: config.forcePathStyle,
        credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
      });
      await client.send(new DeleteBucketCommand({ Bucket: config.bucket })).catch(() => undefined);
    }
  });
});
