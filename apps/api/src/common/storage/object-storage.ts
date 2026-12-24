import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { requireEnv } from '../env.js';

// The only storage service (architecture 2, 7; trade-off 14; D-074): standard S3 calls to
// SeaweedFS. Two endpoints: the API reads and removes objects over the internal one, and signs
// links for the public one, the host name the reverse proxy exposes for signed links, because a
// signature covers the host. Only this folder uses the AWS SDK (ESLint).

export interface StorageConfig {
  /** Internal address, such as http://seaweedfs:8333 on the server or 127.0.0.1:8333 locally. */
  endpoint: string;
  /** Address in signed links, such as https://files.example.com; the internal one if unset. */
  publicEndpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
  /** How long a signed link works, in seconds (architecture 7.1: minutes). */
  linkSeconds: number;
}

export function storageConfigFromEnv(env: NodeJS.ProcessEnv = process.env): StorageConfig {
  const endpoint = requireEnv('S3_ENDPOINT', env);
  return {
    endpoint,
    publicEndpoint: env['S3_PUBLIC_ENDPOINT'] || endpoint,
    region: requireEnv('S3_REGION', env),
    bucket: requireEnv('S3_BUCKET', env),
    accessKeyId: requireEnv('S3_ACCESS_KEY_ID', env),
    secretAccessKey: requireEnv('S3_SECRET_ACCESS_KEY', env),
    forcePathStyle: (env['S3_FORCE_PATH_STYLE'] ?? 'true') === 'true',
    linkSeconds: 300,
  };
}

export interface SignedLink {
  url: string;
  expiresAt: Date;
}

export class ObjectStorage {
  private readonly internal: S3Client;
  private readonly signer: S3Client;

  constructor(readonly config: StorageConfig) {
    const client = (endpoint: string) =>
      new S3Client({
        endpoint,
        region: config.region,
        forcePathStyle: config.forcePathStyle,
        credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
        // A signed upload link must not carry the SDK's own checksum of an empty body, or the
        // real upload never matches it; checksums only where an operation requires one.
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
      });
    this.internal = client(config.endpoint);
    this.signer = client(config.publicEndpoint);
  }

  private expires(): Date {
    return new Date(Date.now() + this.config.linkSeconds * 1_000);
  }

  /** A PUT link for exactly this key, content type and size. */
  async uploadLink(key: string, contentType: string, size: number): Promise<SignedLink> {
    const url = await getSignedUrl(
      this.signer,
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        ContentType: contentType,
        ContentLength: size,
      }),
      {
        expiresIn: this.config.linkSeconds,
        signableHeaders: new Set(['content-type', 'content-length']),
      },
    );
    return { url, expiresAt: this.expires() };
  }

  /** A GET link; documents are always downloaded, photos may be shown (architecture 7.1). */
  async downloadLink(
    key: string,
    filename: string,
    /** null keeps the stored type (the public card's logo, M2-9). */
    contentType: string | null,
    inline: boolean,
  ): Promise<SignedLink> {
    const safe = filename.replace(/["\\\r\n]/g, '_');
    const url = await getSignedUrl(
      this.signer,
      new GetObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        ...(contentType !== null && { ResponseContentType: contentType }),
        ResponseContentDisposition: `${inline ? 'inline' : 'attachment'}; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      }),
      { expiresIn: this.config.linkSeconds },
    );
    return { url, expiresAt: this.expires() };
  }

  /** The stored object's size, or undefined when there is none. */
  async size(key: string): Promise<number | undefined> {
    try {
      const head = await this.internal.send(
        new HeadObjectCommand({ Bucket: this.config.bucket, Key: key }),
      );
      return head.ContentLength;
    } catch (error) {
      if (
        (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404
      ) {
        return undefined;
      }
      throw error;
    }
  }

  /** The object's bytes, as a stream, over the internal endpoint. */
  async read(key: string): Promise<AsyncIterable<Uint8Array>> {
    const object = await this.internal.send(
      new GetObjectCommand({ Bucket: this.config.bucket, Key: key }),
    );
    if (!object.Body) throw new Error('storage returned no body');
    return object.Body as AsyncIterable<Uint8Array>;
  }

  async remove(key: string): Promise<void> {
    await this.internal.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key: key }));
  }

  /** Local, test and CI only: creates the bucket if it is missing. Servers have it made once (M2-13). */
  async ensureBucket(): Promise<void> {
    if (await this.bucketExists()) return;
    try {
      await this.internal.send(new CreateBucketCommand({ Bucket: this.config.bucket }));
    } catch (error) {
      // Database test files start together; on an empty store another one may have made it.
      if (!(await this.bucketExists())) throw error;
    }
  }

  private async bucketExists(): Promise<boolean> {
    try {
      await this.internal.send(new HeadBucketCommand({ Bucket: this.config.bucket }));
      return true;
    } catch {
      return false;
    }
  }
}
