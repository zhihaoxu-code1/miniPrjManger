import { createServer } from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createHash, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const digest = token => createHash('sha256').update(token).digest('hex');
const sessionSeconds = 7 * 86400;
const dummyHash = Buffer.alloc(64);
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
].map(([path, [file, type]]) => [path, [readFileSync(new URL('./public/' + file, import.meta.url)), type]]));

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readBody(req) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new HttpError(415, '请使用 JSON 请求');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16384) throw new HttpError(413, '请求内容过长');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new HttpError(400, 'JSON 格式无效');
  }
}

function field(value, max, label, required = false) {
  if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim())) {
    throw new HttpError(400, label + '格式无效');
  }
  return value.trim();
}

function taskFields(body) {
  const title = field(body.title, 100, '任务标题', true);
  const notes = field(body.notes ?? '', 2000, '备注');
  const { status, priority } = body;
  if (!['todo', 'doing', 'done'].includes(status) || !['low', 'medium', 'high'].includes(priority)) {
    throw new HttpError(400, '请选择有效的状态和优先级');
  }
  const date = body.dueDate || null;
  if (date !== null && (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      date.startsWith('0000') || Number.isNaN(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date)) {
    throw new HttpError(400, '截止日期无效');
  }
  return [title, notes, status, priority, date];
}

export function createApp({ database = ':memory:', secureCookies = false } = {}) {
  if (database !== ':memory:') mkdirSync(dirname(resolve(database)), { recursive: true });
  const db = new DatabaseSync(database);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL, description TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      title TEXT NOT NULL, notes TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('todo','doing','done')),
      priority TEXT NOT NULL CHECK(priority IN ('low','medium','high')), due_date TEXT
    );
    CREATE INDEX IF NOT EXISTS projects_owner ON projects(user_id);
    CREATE INDEX IF NOT EXISTS tasks_project ON tasks(project_id);
  `);
  const sql = statement => db.prepare(statement);
  const cookie = (value, age) => 'session=' + value + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + age +
    (secureCookies ? '; Secure' : '');
  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    res.setHeader('Referrer-Policy', 'same-origin');
    const send = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(data === undefined ? undefined : JSON.stringify(data));
    };
    try {
      const path = new URL(req.url, 'http://localhost').pathname;
      const method = req.method;
      if (method === 'GET' && assets.has(path)) {
        const [bytes, type] = assets.get(path);
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
        return res.end(bytes);
      }
      if (req.headers['sec-fetch-site'] === 'cross-site' && method !== 'GET') {
        throw new HttpError(403, '跨站请求已拒绝');
      }
      if (method === 'POST' && ['/api/register', '/api/login'].includes(path)) {
        const body = await readBody(req);
        const email = field(body.email, 254, '邮箱', true).toLowerCase();
        const password = body.password;
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
            typeof password !== 'string' || password.length < 8 || password.length > 128) {
          throw new HttpError(400, '请输入有效邮箱和 8–128 位密码');
        }
        let user = sql('SELECT * FROM users WHERE email = ?').get(email);
        const salt = user?.salt ?? randomBytes(16).toString('hex');
        if (path === '/api/register' && user) throw new HttpError(409, '该邮箱已注册');
        const hash = await derive(password, salt, 64);
        if (path === '/api/register') {
          const result = sql('INSERT INTO users(email,salt,hash) VALUES(?,?,?) ON CONFLICT(email) DO NOTHING')
            .run(email, salt, hash.toString('hex'));
          if (!result.changes) throw new HttpError(409, '该邮箱已注册');
          user = { id: result.lastInsertRowid };
        } else if (!timingSafeEqual(hash, user ? Buffer.from(user.hash, 'hex') : dummyHash) || !user) {
          throw new HttpError(401, '邮箱或密码错误');
        }
        const token = randomBytes(32).toString('hex');
        const now = Date.now();
        sql('DELETE FROM sessions WHERE expires <= ?').run(now);
        sql('INSERT INTO sessions VALUES(?,?,?)').run(digest(token), user.id, now + sessionSeconds * 1000);
        res.setHeader('Set-Cookie', cookie(token, sessionSeconds));
        return send(path === '/api/register' ? 201 : 200, { email });
      }
      if (!path.startsWith('/api/')) throw new HttpError(404, '页面不存在');
      const token = req.headers.cookie?.match(/(?:^|;\s*)session=([a-f0-9]{64})(?:;|$)/)?.[1];
      if (path === '/api/logout' && method === 'POST') {
        await readBody(req);
        if (token) sql('DELETE FROM sessions WHERE token = ?').run(digest(token));
        res.setHeader('Set-Cookie', cookie('', 0));
        return send(204);
      }
      const user = token && sql(`SELECT users.id, email FROM sessions
        JOIN users ON users.id = sessions.user_id WHERE token = ? AND expires > ?`).get(digest(token), Date.now());
      if (!user) throw new HttpError(401, '请登录');
      if (path === '/api/me' && method === 'GET') return send(200, { email: user.email });
      if (path === '/api/projects') {
        if (method === 'GET') return send(200, sql('SELECT id,name,description FROM projects WHERE user_id = ? ORDER BY id').all(user.id));
        if (method === 'POST') {
          const body = await readBody(req);
          const name = field(body.name, 80, '项目名称', true);
          const description = field(body.description ?? '', 500, '项目说明');
          const { lastInsertRowid: id } = sql('INSERT INTO projects(user_id,name,description) VALUES(?,?,?)').run(user.id, name, description);
          return send(201, { id, name, description });
        }
      }
      const route = path.match(/^\/api\/projects\/(\d+)(?:\/(tasks)(?:\/(\d+))?)?$/);
      if (!route) throw new HttpError(404, '接口不存在');
      const [, projectId, tasks, taskId] = route;
      // Read the request before checking ownership so all related SQL runs without an async gap.
      const body = ['POST', 'PUT', 'PATCH'].includes(method) ? await readBody(req) : null;
      const project = sql('SELECT id FROM projects WHERE id = ? AND user_id = ?').get(projectId, user.id);
      if (!project) throw new HttpError(404, '项目不存在');
      if (!tasks && method === 'PUT') {
        const name = field(body.name, 80, '项目名称', true);
        const description = field(body.description ?? '', 500, '项目说明');
        sql('UPDATE projects SET name = ?, description = ? WHERE id = ?').run(name, description, project.id);
        return send(200, { id: project.id, name, description });
      }
      if (!tasks && method === 'DELETE') {
        sql('DELETE FROM projects WHERE id = ?').run(project.id);
        return send(204);
      }
      const taskColumns = 'id,title,notes,status,priority,due_date AS dueDate';
      if (tasks && !taskId && method === 'GET') {
        return send(200, sql('SELECT ' + taskColumns + ' FROM tasks WHERE project_id = ? ORDER BY id').all(project.id));
      }
      if (tasks && !taskId && method === 'POST') {
        const { lastInsertRowid: id } = sql('INSERT INTO tasks(project_id,title,notes,status,priority,due_date) VALUES(?,?,?,?,?,?)')
          .run(project.id, ...taskFields(body));
        return send(201, sql('SELECT ' + taskColumns + ' FROM tasks WHERE id = ?').get(id));
      }
      if (taskId) {
        const task = sql('SELECT ' + taskColumns + ' FROM tasks WHERE id = ? AND project_id = ?').get(taskId, project.id);
        if (!task) throw new HttpError(404, '任务不存在');
        if (method === 'DELETE') {
          sql('DELETE FROM tasks WHERE id = ?').run(task.id);
          return send(204);
        }
        if (method === 'PUT' || method === 'PATCH') {
          const fields = method === 'PATCH' ? { ...task, status: body.status } : body;
          sql('UPDATE tasks SET title=?,notes=?,status=?,priority=?,due_date=? WHERE id=?').run(...taskFields(fields), task.id);
          return send(200, sql('SELECT ' + taskColumns + ' FROM tasks WHERE id = ?').get(task.id));
        }
      }
      throw new HttpError(405, '操作不受支持');
    } catch (error) {
      if (!(error instanceof HttpError)) console.error(error);
      send(error.status ?? 500, { error: error.status ? error.message : '服务器暂时无法处理请求' });
    }
  });
  server.on('close', () => db.close());
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT ?? 3000);
  createApp({
    database: process.env.DB_PATH ?? 'data/projects.sqlite',
    secureCookies: process.env.SECURE_COOKIES === '1',
  }).listen(port, process.env.HOST ?? '127.0.0.1', () => console.log('Mini Project Manager listening on port ' + port));
}
