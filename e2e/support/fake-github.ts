// A small stand-in for the GitHub REST API, served over real HTTP on a free
// local port. The runner scripts reach it through GITHUB_API_URL, the same
// variable GitHub Actions sets on its own machines, so they run unchanged.

import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Seen {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: http.IncomingHttpHeaders;
  body: any;
}

export interface Reply {
  status?: number;
  json?: unknown;
  text?: string;
  contentType?: string;
}

export type Handler = (request: Seen) => Reply;

export class FakeGitHub {
  readonly seen: Seen[] = [];
  readonly unmatched: Seen[] = [];
  url = '';
  private readonly routes = new Map<string, Handler>();
  private readonly server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const raw = Buffer.concat(chunks).toString('utf8');
      const seen: Seen = { method: req.method ?? 'GET', path: url.pathname, query: url.searchParams, headers: req.headers, body: raw ? JSON.parse(raw) : undefined };
      this.seen.push(seen);
      const handler = this.routes.get(`${seen.method} ${seen.path}`);
      if (!handler) this.unmatched.push(seen);
      const reply = handler ? handler(seen) : { status: 404, json: { message: 'Not Found', documentation_url: 'https://docs.github.com/rest', status: '404' } };
      const status = reply.status ?? 200;
      if (status === 204) {
        res.writeHead(204).end();
        return;
      }
      const body = reply.text ?? JSON.stringify(reply.json ?? null);
      res.writeHead(status, { 'content-type': reply.contentType ?? 'application/json; charset=utf-8' }).end(body);
    });
  });

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  /** Answers `METHOD /path` (the query string is not part of the match). */
  on(method: string, path: string, reply: Reply | Handler): this {
    this.routes.set(`${method} ${path}`, typeof reply === 'function' ? reply : () => reply);
    return this;
  }

  /** Requests made to `METHOD /path`, in order. */
  requests(method: string, path: string): Seen[] {
    return this.seen.filter((s) => s.method === method && s.path === path);
  }

  /** Every request as "METHOD /path", in order. */
  log(): string[] {
    return this.seen.map((s) => `${s.method} ${s.path}`);
  }
}

/** A list endpoint that pages the way GitHub does: `per_page` items per `page`. */
export function paged<T>(items: () => T[]): Handler {
  return ({ query }) => {
    const perPage = Number(query.get('per_page') ?? 30);
    const page = Number(query.get('page') ?? 1);
    return { json: items().slice((page - 1) * perPage, page * perPage) };
  };
}
