import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'crypto';
import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const ALLOWED_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
]);

type LocalPutTicket = {
  key: string;
  contentType: string;
  expiresAt: number;
};

@Injectable()
export class StorageService {
  private readonly s3: S3Client | null;
  private readonly bucket: string;
  private readonly publicBaseUrl: string;
  private readonly publicApiUrl: string;
  private readonly uploadsRoot: string;
  private readonly localTickets = new Map<string, LocalPutTicket>();

  constructor(private readonly config: ConfigService) {
    this.bucket = this.config.get<string>('s3.bucket') ?? '';
    this.publicBaseUrl = this.config.get<string>('s3.publicBaseUrl') ?? '';
    // PUBLIC_API_URL must be set in production (e.g. https://game-api-2.onrender.com).
    // Without it, local mode stores localhost URLs that browsers cannot load.
    this.publicApiUrl =
      this.config.get<string>('publicApiUrl') ||
      `http://localhost:${this.config.get<number>('port') ?? 5000}`;
    this.uploadsRoot = join(process.cwd(), 'uploads');

    const accessKeyId = this.config.get<string>('s3.accessKeyId') ?? '';
    const secretAccessKey =
      this.config.get<string>('s3.secretAccessKey') ?? '';
    const region = this.config.get<string>('s3.region') ?? 'ap-southeast-1';
    const endpoint = this.config.get<string>('s3.endpoint') ?? '';

    if (this.bucket && accessKeyId && secretAccessKey) {
      this.s3 = new S3Client({
        region,
        credentials: { accessKeyId, secretAccessKey },
        ...(endpoint ? { endpoint, forcePathStyle: true } : {}),
      });
    } else {
      this.s3 = null;
    }
  }

  get mode(): 's3' | 'local' {
    return this.s3 ? 's3' : 'local';
  }

  async createPresign(params: {
    contentType: string;
    fileName?: string;
    folder?: string;
  }) {
    const contentType = (params.contentType || '').toLowerCase().trim();
    if (!ALLOWED_TYPES.has(contentType)) {
      throw new BadRequestException(
        'Only JPEG, PNG, WebP, or GIF images are allowed',
      );
    }

    const folder = (params.folder || 'ads').replace(/[^a-z0-9/_-]/gi, '');
    const ext = this.extFor(contentType, params.fileName);
    const key = `${folder}/${Date.now()}-${randomBytes(8).toString('hex')}${ext}`;

    if (this.s3) {
      if (!this.publicBaseUrl) {
        throw new ServiceUnavailableException(
          'S3_PUBLIC_BASE_URL is required when S3 is enabled',
        );
      }
      const command = new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: contentType,
      });
      const uploadUrl = await getSignedUrl(this.s3, command, {
        expiresIn: 300,
      });
      return {
        mode: 's3' as const,
        key,
        contentType,
        uploadUrl,
        publicUrl: `${this.publicBaseUrl}/${key}`,
        expiresInSec: 300,
        headers: { 'Content-Type': contentType },
      };
    }

    const token = createHash('sha256')
      .update(randomBytes(32))
      .digest('hex')
      .slice(0, 40);
    this.pruneLocalTickets();
    this.localTickets.set(token, {
      key,
      contentType,
      expiresAt: Date.now() + 5 * 60_000,
    });

    return {
      mode: 'local' as const,
      key,
      contentType,
      uploadUrl: `${this.publicApiUrl}/admin/uploads/local/${token}`,
      publicUrl: `${this.publicApiUrl}/media/${key}`,
      expiresInSec: 300,
      headers: {},
    };
  }

  putLocalFile(
    token: string,
    file?: { buffer: Buffer; mimetype: string; originalname: string },
  ) {
    const ticket = this.localTickets.get(token);
    if (!ticket) {
      throw new BadRequestException('Upload ticket invalid or expired');
    }
    if (ticket.expiresAt < Date.now()) {
      this.localTickets.delete(token);
      throw new BadRequestException('Upload ticket expired');
    }
    if (!file?.buffer?.length) {
      throw new BadRequestException('File is required');
    }
    const mime = (file.mimetype || '').toLowerCase();
    if (!ALLOWED_TYPES.has(mime)) {
      throw new BadRequestException('Invalid image type');
    }
    if (mime !== ticket.contentType) {
      throw new BadRequestException('Content-Type mismatch');
    }

    const abs = join(this.uploadsRoot, ticket.key);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, file.buffer);
    this.localTickets.delete(token);

    return {
      ok: true,
      key: ticket.key,
      publicUrl: `${this.publicApiUrl}/media/${ticket.key}`,
    };
  }

  /** Direct server-side upload (agent method logos etc.) — S3 or local disk. */
  async uploadImage(
    buffer: Buffer,
    contentType: string,
    fileName: string | undefined,
    folder: string,
  ): Promise<{ publicUrl: string; key: string }> {
    const mime = (contentType || '').toLowerCase().trim();
    if (!buffer?.length) {
      throw new BadRequestException('File is required');
    }
    if (!ALLOWED_TYPES.has(mime)) {
      throw new BadRequestException(
        'Only JPEG, PNG, WebP, or GIF images are allowed',
      );
    }
    const safeFolder = (folder || 'misc').replace(/[^a-z0-9/_-]/gi, '');
    const key = `${safeFolder}/${Date.now()}-${randomBytes(8).toString('hex')}${this.extFor(mime, fileName)}`;

    if (this.s3) {
      if (!this.publicBaseUrl) {
        throw new ServiceUnavailableException(
          'S3_PUBLIC_BASE_URL is required when S3 is enabled',
        );
      }
      await this.s3.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: buffer,
          ContentType: mime,
        }),
      );
      return { publicUrl: `${this.publicBaseUrl}/${key}`, key };
    }

    const abs = join(this.uploadsRoot, key);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, buffer);
    return { publicUrl: `${this.publicApiUrl}/media/${key}`, key };
  }

  ensureUploadsDir() {
    if (!existsSync(this.uploadsRoot)) {
      mkdirSync(this.uploadsRoot, { recursive: true });
    }
    return this.uploadsRoot;
  }

  private pruneLocalTickets() {
    const now = Date.now();
    for (const [k, v] of this.localTickets) {
      if (v.expiresAt < now) this.localTickets.delete(k);
    }
  }

  private extFor(contentType: string, fileName?: string) {
    if (fileName) {
      const m = fileName.toLowerCase().match(/\.(jpe?g|png|webp|gif)$/);
      if (m) return `.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
    }
    if (contentType.includes('png')) return '.png';
    if (contentType.includes('webp')) return '.webp';
    if (contentType.includes('gif')) return '.gif';
    return '.jpg';
  }
}
