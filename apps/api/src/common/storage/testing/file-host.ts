import {
  type IncomingMessage,
  type Server,
  type ServerResponse,
  createServer,
  request,
} from 'node:http';
import type { AddressInfo } from 'node:net';

// Test stand-in for the reverse proxy's file host (D-074, plan M2-5 section 6): a separate host
// name in front of SeaweedFS's S3 port that passes only signed requests for objects in the one
// bucket. Unsigned requests, bucket listing and anything outside the bucket are refused with
// 403, as the real proxy is configured to do (M2-13). The Host header is kept, because the S3
// signature covers it. It answers CORS for the web app's origin, as a browser needs.

export class FileHost {
  private server: Server | undefined;
  /** Requests refused here, for tests that check the rules. */
  refused = 0;
  url = '';

  constructor(
    private readonly target: URL,
    private readonly bucket: string,
    private readonly allowedOrigin: string,
  ) {}

  private cors(response: ServerResponse): void {
    response.setHeader('Access-Control-Allow-Origin', this.allowedOrigin);
    response.setHeader('Access-Control-Allow-Methods', 'GET, PUT');
    response.setHeader('Access-Control-Allow-Headers', 'content-type');
    response.setHeader('Vary', 'Origin');
  }

  private refuse(response: ServerResponse): void {
    this.refused += 1;
    this.cors(response);
    response.writeHead(403, { 'content-type': 'text/plain' }).end('Forbidden');
  }

  private handle(incoming: IncomingMessage, response: ServerResponse): void {
    const url = new URL(incoming.url ?? '/', 'http://file-host');
    if (incoming.method === 'OPTIONS') {
      this.cors(response);
      response.writeHead(204).end();
      return;
    }
    const signed =
      url.searchParams.has('X-Amz-Signature') || Boolean(incoming.headers['authorization']);
    const prefix = `/${this.bucket}/`;
    const objectKey = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : '';
    const listing =
      objectKey === '' || url.searchParams.has('list-type') || url.searchParams.has('prefix');
    if (!signed || listing || !['GET', 'PUT', 'HEAD'].includes(incoming.method ?? '')) {
      this.refuse(response);
      return;
    }
    const upstream = request(
      {
        host: this.target.hostname,
        port: this.target.port,
        method: incoming.method,
        path: incoming.url,
        headers: incoming.headers,
      },
      (answer) => {
        this.cors(response);
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      },
    );
    upstream.on('error', () => response.writeHead(502).end());
    incoming.pipe(upstream);
  }

  /** Listens on localhost (a different host name from the internal 127.0.0.1 endpoint). */
  async start(): Promise<void> {
    this.server = createServer((incoming, response) => this.handle(incoming, response));
    await new Promise<void>((resolve) => this.server?.listen(0, '127.0.0.1', resolve));
    this.url = `http://localhost:${(this.server?.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
  }
}
