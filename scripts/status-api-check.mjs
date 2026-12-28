import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const BASE = 'http://127.0.0.1:8788/api';

async function api(path, method = 'GET', data, token) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token
        ? { Authorization: `Bearer ${token}` }
        : {}),
    },
    ...(data !== undefined
      ? { body: JSON.stringify(data) }
      : {}),
  });

  const text = await response.text();

  return {
    status: response.status,
    data: text ? JSON.parse(text) : null,
  };
}

test('TaskFlow status synchronization', async t => {
  const suffix = randomUUID();
  const password = randomUUID();

  const a = await api('/auth/register', 'POST', {
    email: `auto-a-${suffix}@example.test`,
    password,
  });

  const b = await api('/auth/register', 'POST', {
    email: `auto-b-${suffix}@example.test`,
    password,
  });

  assert.equal(a.status, 201);
  assert.equal(b.status, 201);

  const tokenA = a.data.token;
  const tokenB = b.data.token;

  const created = await api('/tasks', 'POST', {
    title: 'Auto synchronization test',
    description: 'Automated test',
    status: 'todo',
    priority: 'medium',
    projectId: null,
  }, tokenA);

  assert.equal(created.status, 201);

  const id = created.data.id;
  const path = `/tasks/${id}/status`;

  async function getTask() {
    const response = await api('/tasks', 'GET', undefined, tokenA);
    assert.equal(response.status, 200);

    return response.data.find(task => task.id === id);
  }

  try {
    await t.test('Initial version is 0', async () => {
      const task = await getTask();

      assert.equal(task.status_version, 0);
      assert.equal(task.status, 'todo');
    });

    await t.test('Status change returns 200', async () => {
      const result = await api(path, 'PATCH', {
        status: 'in_progress',
        version: 0,
      }, tokenA);

      assert.equal(result.status, 200);

      const task = await getTask();

      assert.equal(task.status, 'in_progress');
      assert.equal(task.status_version, 1);
    });

    await t.test('Repeated PATCH is idempotent', async () => {
      const result = await api(path, 'PATCH', {
        status: 'in_progress',
        version: 0,
      }, tokenA);

      assert.equal(result.status, 200);
      assert.equal((await getTask()).status_version, 1);
    });

    await t.test('Stale version returns 409', async () => {
      const result = await api(path, 'PATCH', {
        status: 'done',
        version: 0,
      }, tokenA);

      assert.equal(result.status, 409);
      assert.equal((await getTask()).status, 'in_progress');
      assert.equal((await getTask()).status_version, 1);
    });

    await t.test('Different owner receives 404', async () => {
      const result = await api(path, 'PATCH', {
        status: 'done',
        version: 1,
      }, tokenB);

      assert.equal(result.status, 404);

      const list = await api('/tasks', 'GET', undefined, tokenB);
      assert.equal(list.status, 200);
      assert.equal(list.data.some(task => task.id === id), false);

      assert.equal((await getTask()).status_version, 1);
    });

    await t.test('Unauthorized request returns 401', async () => {
      const result = await api(path, 'PATCH', {
        status: 'done',
        version: 1,
      });

      assert.equal(result.status, 401);
    });

    await t.test('Invalid status returns 400', async () => {
      const result = await api(path, 'PATCH', {
        status: 'invalid',
        version: 1,
      }, tokenA);

      assert.equal(result.status, 400);
    });

    await t.test('Deleted task returns 404', async () => {
      const deleted = await api(
        `/tasks/${id}`,
        'DELETE',
        undefined,
        tokenA
      );

      assert.ok([200, 204].includes(deleted.status));

      const result = await api(path, 'PATCH', {
        status: 'done',
        version: 1,
      }, tokenA);

      assert.equal(result.status, 404);
    });
  } finally {
    await api(`/tasks/${id}`, 'DELETE', undefined, tokenA);
  }
});