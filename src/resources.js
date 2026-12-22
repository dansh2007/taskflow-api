import { HttpError, json, body, text } from './http.js';

const statuses = ['todo', 'in_progress', 'done'];
const priorities = ['low', 'medium', 'high'];

const resources = {
  projects: ['name', 'description'],
  tasks: [
    'title',
    'description',
    'status',
    'priority',
    'projectId'
  ],
};

function choice(value, values) {
  if (!values.includes(value)) {
    throw new HttpError(400, 'Invalid value');
  }

  return value;
}

async function values(db, table, data, owner) {
  const description = text(
    data.description ?? '',
    2000,
    false
  );

  if (table === 'projects') {
    return [
      text(data.name, 100),
      description
    ];
  }

  const projectId = data.projectId ?? null;

  if (projectId !== null) {
    if (
      typeof projectId !== 'string' ||
      !projectId.trim()
    ) {
      throw new HttpError(400, 'Invalid project');
    }

    const row = await db.prepare(`
      SELECT id FROM projects
      WHERE id = ? AND owner_id = ?
    `).bind(projectId, owner).first();

    if (!row) {
      throw new HttpError(404, 'Project not found');
    }
  }

  return [
    text(data.title, 150),
    description,
    choice(data.status ?? 'todo', statuses),
    choice(data.priority ?? 'medium', priorities),
    projectId
  ];
}

export async function resourceRoute(
  request,
  db,
  path,
  owner
) {
  const match = path.match(
    /^\/api\/(tasks|projects)(?:\/([^/]+))?\/?$/
  );

  if (!match) {
    throw new HttpError(404, 'Not found');
  }

  const [, table, rawId] = match;
  const id = rawId ?? null;
  const method = request.method;
  const fields = resources[table];

  // Отримання списку власних записів

  if (method === 'GET' && id === null) {
    const filters = ['owner_id = ?'];
    const params = [owner];

    if (table === 'tasks') {
      const url = new URL(request.url);

      const status = url.searchParams.get('status');
      const q = (url.searchParams.get('q') ?? '').trim();

      if (status !== null) {
        choice(status, statuses);
        filters.push('status = ?');
        params.push(status);
      }

      if (q) {
        const search = q.replace(/[!%_]/g, c => '!' + c);

        filters.push("title LIKE ? ESCAPE '!'");
        params.push(`%${search}%`);
      }
    }

    const { results } = await db.prepare(`
      SELECT * FROM ${table}
      WHERE ${filters.join(' AND ')}
      ORDER BY createdAt DESC, id DESC
    `).bind(...params).all();

    return json(results);
  }

  // Отримання одного власного запису

  if (method === 'GET' && id !== null) {
    const row = await db.prepare(`
      SELECT * FROM ${table}
      WHERE id = ? AND owner_id = ?
    `).bind(id, owner).first();

    if (!row) {
      throw new HttpError(404, 'Not found');
    }

    return json(row);
  }

  // Створення запису

  if (method === 'POST' && id === null) {
    const v = await values(
      db,
      table,
      await body(request),
      owner
    );

    const now = new Date().toISOString();

    const columns = [
      'id',
      ...fields,
      'owner_id',
      'createdAt',
      'updatedAt'
    ];

    const placeholders =
      columns.map(() => '?').join(', ');

    const row = await db.prepare(`
      INSERT INTO ${table}
      (${columns.join(', ')})
      VALUES (${placeholders})
      RETURNING *
    `).bind(
      crypto.randomUUID(),
      ...v,
      owner,
      now,
      now
    ).first();

    return json(row, 201);
  }

  // Редагування власного запису

  if (method === 'PUT' && id !== null) {
    const v = await values(
      db,
      table,
      await body(request),
      owner
    );

    const assignments = fields
      .map(field => `${field} = ?`)
      .join(', ');

    const row = await db.prepare(`
      UPDATE ${table}
      SET ${assignments}, updatedAt = ?
      WHERE id = ? AND owner_id = ?
      RETURNING *
    `).bind(
      ...v,
      new Date().toISOString(),
      id,
      owner
    ).first();

    if (!row) {
      throw new HttpError(404, 'Not found');
    }

    return json(row);
  }

  // Видалення власного запису

  if (method === 'DELETE' && id !== null) {
    if (table === 'projects') {
      const task = await db.prepare(`
        SELECT id FROM tasks
        WHERE projectId = ?
          AND owner_id = ?
        LIMIT 1
      `).bind(id, owner).first();

      if (task) {
        throw new HttpError(409, 'Project is not empty');
      }
    }

    const result = await db.prepare(`
      DELETE FROM ${table}
      WHERE id = ? AND owner_id = ?
    `).bind(id, owner).run();

    if (!result.meta.changes) {
      throw new HttpError(404, 'Not found');
    }

    return json({ ok: true });
  }

  throw new HttpError(405, 'Method not allowed');
}