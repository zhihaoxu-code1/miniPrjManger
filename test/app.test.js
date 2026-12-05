import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server.js';

test('serves the UI and protects persistent project and task data', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'mini-project-manager-'));
  let server;
  let base;
  async function start() {
    server = createApp({ database: join(folder, 'test.sqlite') });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = 'http://127.0.0.1:' + server.address().port;
  }
  async function stop() {
    if (server?.listening) await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
  t.after(async () => {
    await stop();
    await rm(folder, { recursive: true, force: true });
  });
  await start();
  function client() {
    let cookie = '';
    return async (path, status, method = 'GET', data) => {
      const headers = { cookie };
      if (data !== undefined) headers['Content-Type'] = 'application/json';
      const response = await fetch(base + '/api' + path, {
        method, headers, body: data === undefined ? undefined : JSON.stringify(data),
      });
      assert.equal(response.status, status, method + ' ' + path);
      const update = response.headers.get('Set-Cookie');
      if (update) {
        assert.match(update, /HttpOnly; SameSite=Lax/);
        cookie = update.split(';')[0];
      }
      return status === 204 ? undefined : response.json();
    };
  }
  const alice = client();
  const bob = client();
  const credentials = { email: 'alice@example.test', password: 'test-password' };

  const page = await fetch(base);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Mini Project Manager/);
  await alice('/projects', 401);
  await alice('/register', 201, 'POST', credentials);
  await alice('/register', 409, 'POST', credentials);
  const project = await alice('/projects', 201, 'POST', { name: 'API project' });
  const path = '/projects/' + project.id;
  await alice(path, 200, 'PUT', { name: 'API validation', description: 'Release checks' });
  const fields = { title: 'Verify adapter', priority: 'high', status: 'todo', dueDate: '2027-01-15' };
  await alice(path + '/tasks', 400, 'POST', { ...fields, dueDate: '2027-02-30' });
  const task = await alice(path + '/tasks', 201, 'POST', fields);
  const taskPath = path + '/tasks/' + task.id;
  const doing = await alice(taskPath, 200, 'PATCH', { status: 'doing' });
  assert.equal(doing.dueDate, fields.dueDate);
  assert.equal(doing.status, 'doing');
  const done = await alice(taskPath, 200, 'PUT', { ...fields, status: 'done', notes: 'Verified' });
  assert.equal(done.notes, 'Verified');

  await bob('/register', 201, 'POST', { ...credentials, email: 'bob@example.test' });
  assert.deepEqual(await bob('/projects', 200), []);
  await bob(path + '/tasks', 404);
  await bob(taskPath, 404, 'PATCH', { status: 'todo' });
  await bob(path, 404, 'DELETE');

  await stop();
  await start();
  assert.equal((await alice('/me', 200)).email, credentials.email);
  assert.equal((await alice('/projects', 200))[0].name, 'API validation');
  assert.deepEqual(await alice(path + '/tasks', 200), [done]);
  await alice('/logout', 204, 'POST', {});
  await alice('/me', 401);
  await alice('/login', 401, 'POST', { ...credentials, password: 'incorrect' });
  await alice('/login', 200, 'POST', credentials);
  await alice(taskPath, 204, 'DELETE');
  assert.deepEqual(await alice(path + '/tasks', 200), []);
  await alice(path + '/tasks', 201, 'POST', fields);
  await alice(path, 204, 'DELETE');
  await alice(path + '/tasks', 404);
  assert.deepEqual(await alice('/projects', 200), []);
});
