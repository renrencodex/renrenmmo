import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join } from 'node:path';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';

interface StaticFile {
  body: Buffer;
  /** gzip 压缩后的内容。不值得压缩的文件为 null。 */
  gzip: Buffer | null;
  /** 文本资源的 brotli 压缩内容，比 gzip 更小；模型等二进制不做 brotli。 */
  br: Buffer | null;
  type: string;
  etag: string;
  /** 文件名里带内容哈希，内容永远不变，浏览器可以一直缓存。 */
  immutable: boolean;
}

/** 请求路径（比如 `/assets/index-abc.js`）到文件内容的映射。 */
export type StaticFiles = ReadonlyMap<string, StaticFile>;

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.glb': 'model/gltf-binary',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
};
/** 这些类型压缩后明显变小；图片、字体本身已经压缩过，不用再压。 */
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.map', '.txt', '.svg', '.glb', '.wasm']);
/** 文本资源额外生成 brotli；模型体积大，只在启动时做 gzip，避免拖慢服务启动。 */
const BROTLI_TYPES = new Set(['.html', '.js', '.css', '.json', '.map', '.txt', '.svg']);
const BROTLI_MAX_BYTES = 4 * 1024 * 1024;
/** Vite 构建时把带内容哈希的文件放在这个目录下。 */
const HASHED_PREFIX = '/assets/';

/**
 * 把构建好的客户端（packages/client/dist）整个读进内存。
 *
 * 音乐分段与其他资源共用哈希缓存，已编码文件不再 gzip。请求来了直接按路径查表，
 * 不会根据请求去拼文件系统路径，所以不存在用 `..` 读到目录外面的问题。
 */
export function loadStaticFiles(dir: string): StaticFiles {
  const files = new Map<string, StaticFile>();
  const walk = (current: string, urlPrefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const fullPath = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, `${urlPrefix}${entry.name}/`);
      } else if (entry.isFile()) {
        const url = `${urlPrefix}${entry.name}`;
        const ext = extname(entry.name).toLowerCase();
        const body = readFileSync(fullPath);
        const compressible = COMPRESSIBLE.has(ext);
        // 大模型用 gzip 6 级，启动更快且体积接近 9 级；文本仍用 9 级加 brotli。
        const compressed = compressible ? gzipSync(body, { level: ext === '.glb' ? 6 : 9 }) : null;
        const brotli = compressible && BROTLI_TYPES.has(ext) && body.length <= BROTLI_MAX_BYTES
          ? brotliCompressSync(body, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 } })
          : null;
        files.set(url, {
          body,
          gzip: compressed && compressed.length < body.length * 0.9 ? compressed : null,
          br: brotli && brotli.length < body.length * 0.9 ? brotli : null,
          type: CONTENT_TYPES[ext] ?? 'application/octet-stream',
          etag: `"${createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`,
          immutable: url.startsWith(HASHED_PREFIX),
        });
      }
    }
  };
  walk(dir, '/');

  const index = files.get('/index.html');
  if (!index) throw new Error(`${dir} 里没有 index.html，请先执行 pnpm build。`);
  files.set('/', index);
  return files;
}

/** 请求的是已知的静态文件时把它发回去并返回 true，否则什么都不做、返回 false。 */
export function serveStatic(files: StaticFiles, req: IncomingMessage, res: ServerResponse): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  let path: string;
  try {
    path = decodeURIComponent((req.url ?? '').split('?', 1)[0]);
  } catch {
    return false;
  }
  const file = files.get(path);
  if (!file) return false;

  const headers: Record<string, string | number> = {
    'content-type': file.type,
    etag: file.etag,
    // 入口页面每次都要问一下有没有新版本，否则发版后玩家还在用旧的页面。
    'cache-control': file.immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    'x-content-type-options': 'nosniff',
  };
  if (file.br || file.gzip) headers.vary = 'accept-encoding';

  if (req.headers['if-none-match'] === file.etag) {
    res.writeHead(304, headers);
    res.end();
    return true;
  }

  const accept = String(req.headers['accept-encoding'] ?? '');
  const encoding = file.br && /\bbr\b/.test(accept) ? 'br' : file.gzip && /\bgzip\b/.test(accept) ? 'gzip' : null;
  const body = encoding === 'br' ? (file.br as Buffer) : encoding === 'gzip' ? (file.gzip as Buffer) : file.body;
  if (encoding) headers['content-encoding'] = encoding;
  headers['content-length'] = body.length;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}
