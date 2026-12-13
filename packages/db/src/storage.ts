import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

/**
 * S3-compatible storage: Cloudflare R2 in production, MinIO locally.
 * Two clients: `internal` for server-to-storage calls (e.g. http://minio:9000 inside Docker)
 * and `signer` for URLs handed to phones and agents (e.g. http://localhost:9000).
 */
export interface StorageConfig {
  endpoint: string;
  publicEndpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  forcePathStyle: boolean;
}

export function storageConfigFromEnv(env: NodeJS.ProcessEnv = process.env): StorageConfig {
  const required = (name: string): string => {
    const v = env[name];
    if (!v) throw new Error(`Missing environment variable ${name}`);
    return v;
  };
  const endpoint = required('S3_ENDPOINT');
  return {
    endpoint,
    publicEndpoint: env.S3_PUBLIC_ENDPOINT || endpoint,
    region: env.S3_REGION || 'auto',
    accessKeyId: required('S3_ACCESS_KEY_ID'),
    secretAccessKey: required('S3_SECRET_ACCESS_KEY'),
    bucket: required('S3_BUCKET'),
    forcePathStyle: env.S3_FORCE_PATH_STYLE === 'true',
  };
}

/** Signed URLs are valid for 5 minutes (Security and privacy). */
export const SIGNED_URL_TTL_SECONDS = 5 * 60;

export class Storage {
  readonly internal: S3Client;
  readonly signer: S3Client;
  readonly bucket: string;

  constructor(config: StorageConfig = storageConfigFromEnv()) {
    const base = {
      region: config.region,
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
      forcePathStyle: config.forcePathStyle,
      // R2 and MinIO don't need the newer default checksums, and they break presigned PUTs from browsers.
      requestChecksumCalculation: 'WHEN_REQUIRED' as const,
      responseChecksumValidation: 'WHEN_REQUIRED' as const,
      // Without these a stalled connection to R2 waits forever (seen from Nepal under load).
      // The SDK retries a timed-out request (3 attempts in all).
      requestHandler: { connectionTimeout: 5_000, requestTimeout: 30_000 },
    };
    this.internal = new S3Client({ ...base, endpoint: config.endpoint });
    this.signer = new S3Client({ ...base, endpoint: config.publicEndpoint });
    this.bucket = config.bucket;
  }

  uploadUrl(key: string, contentType: string, ttl = SIGNED_URL_TTL_SECONDS): Promise<string> {
    return getSignedUrl(this.signer, new PutObjectCommand({ Bucket: this.bucket, Key: key, ContentType: contentType }), {
      expiresIn: ttl,
    });
  }

  downloadUrl(key: string, ttl = SIGNED_URL_TTL_SECONDS): Promise<string> {
    return getSignedUrl(this.signer, new GetObjectCommand({ Bucket: this.bucket, Key: key }), { expiresIn: ttl });
  }

  async head(key: string): Promise<{ size: number; contentType?: string } | null> {
    try {
      const res = await this.internal.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { size: res.ContentLength ?? 0, contentType: res.ContentType };
    } catch (err) {
      const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      if (status === 404) return null;
      throw err;
    }
  }

  async getBuffer(key: string, range?: string): Promise<Buffer> {
    const res = await this.internal.send(new GetObjectCommand({ Bucket: this.bucket, Key: key, Range: range }));
    if (!res.Body) throw new Error(`Empty body for ${key}`);
    return Buffer.from(await res.Body.transformToByteArray());
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.internal.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType }));
  }

  /** Keys under a prefix last written before `before` (paged, at most `limit`). */
  async listOlderThan(prefix: string, before: Date, limit = 10_000): Promise<string[]> {
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const page = await this.internal.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token }));
      for (const o of page.Contents ?? []) if (o.Key && o.LastModified && o.LastModified < before) keys.push(o.Key);
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token && keys.length < limit);
    return keys.slice(0, limit);
  }

  async deleteMany(keys: string[]): Promise<void> {
    const unique = [...new Set(keys.filter(Boolean))];
    for (let i = 0; i < unique.length; i += 1000) {
      const chunk = unique.slice(i, i + 1000);
      await this.internal.send(
        new DeleteObjectsCommand({ Bucket: this.bucket, Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true } }),
      );
    }
  }
}

/** Storage key layout. Customer files live under orders/ so a lifecycle rule can expire them after 24 hours. */
export const storageKeys = {
  upload: (orderId: string, fileId: string) => `orders/${orderId}/${fileId}/original`,
  /** The back of an ID card copy (the front is `upload`). */
  back: (orderId: string, fileId: string) => `orders/${orderId}/${fileId}/back`,
  print: (orderId: string, fileId: string, ext: string) => `orders/${orderId}/${fileId}/print.${ext}`,
  thumbnail: (orderId: string, fileId: string) => `orders/${orderId}/${fileId}/thumb.jpg`,
  /** A photo layout (passport sheet, two-up) and its preview. `tag` is new per build, so two builds never overwrite each other. */
  sheet: (orderId: string, fileId: string, tag: string) => `orders/${orderId}/${fileId}/sheet-${tag}.pdf`,
  sheetPreview: (orderId: string, fileId: string, tag: string) => `orders/${orderId}/${fileId}/sheet-${tag}.jpg`,
  shopQr: (shopId: string, qrId: string, ext: string) => `shops/${shopId}/qr/${qrId}.${ext}`,
};

/** Every stored object of an order file: the upload(s), what prints, and the thumbnail. */
export function fileKeys(f: { storageKey: string | null; backKey?: string | null; printKey: string | null; thumbnailKey: string | null }): string[] {
  return [f.storageKey, f.backKey ?? null, f.printKey, f.thumbnailKey].filter((k): k is string => !!k);
}
