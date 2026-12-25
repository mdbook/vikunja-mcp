/**
 * End-to-end checks that task tools send Vikunja exactly what the caller asked for,
 * and report what really happened. Only the Vikunja client, auth and storage are faked;
 * the retry helper is the real one.
 */

import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AuthManager } from '../../src/auth/AuthManager';
import type { GetTasksParams, Task } from 'node-vikunja';

jest.mock('../../src/client', () => ({
  getClientFromContext: jest.fn(),
  setGlobalClientFactory: jest.fn(),
}));

jest.mock('../../src/utils/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../src/storage/index', () => ({
  storageManager: { getStorage: jest.fn(async () => ({})) },
}));

import { getClientFromContext } from '../../src/client';
import { registerTaskBulkTool } from '../../src/tools/task-bulk';
import { registerTaskCrudTool } from '../../src/tools/task-crud';
import { registerTaskRemindersTool } from '../../src/tools/task-reminders';

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>;
type Register = (server: McpServer, auth: AuthManager) => void;

const DUE = '2030-01-15T09:00:00Z';

const tasksApi = {
  createTask: jest.fn<(projectId: number, task: Task) => Promise<Task>>(),
  getTask: jest.fn<(id: number) => Promise<Task>>(),
  updateTask: jest.fn<(id: number, task: Task) => Promise<Task>>(),
  deleteTask: jest.fn<(id: number) => Promise<unknown>>(),
  addLabelToTask: jest.fn<() => Promise<unknown>>(),
  getAllTasks: jest.fn<(params: GetTasksParams) => Promise<Task[]>>(),
};

function run(register: Register, args: Record<string, unknown>): Promise<string> {
  const tool = jest.fn();
  const auth = {
    isAuthenticated: () => true,
    getSession: () => ({ apiUrl: 'https://vikunja.example', apiToken: 'tk_example', userId: 1 }),
  };
  register({ tool } as unknown as McpServer, auth as unknown as AuthManager);
  const handler = tool.mock.calls[0][3] as Handler;
  return handler(args).then((result) => result.content[0].text);
}

const bulk = (args: Record<string, unknown>): Promise<string> => run(registerTaskBulkTool, args);
const crud = (args: Record<string, unknown>): Promise<string> => run(registerTaskCrudTool, args);

function makeTask(overrides: Record<string, unknown> = {}): Task {
  return {
    id: 1,
    project_id: 3,
    title: 'Water the plants',
    description: 'Kitchen first',
    done: false,
    priority: 2,
    due_date: DUE,
    updated: '2030-01-01T00:00:00Z',
    ...overrides,
  } as unknown as Task;
}

describe('task writes and reads against a fake Vikunja', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    (getClientFromContext as jest.Mock).mockImplementation(async () => ({ tasks: tasksApi }));
  });

  describe('bulk create', () => {
    it('sends due date, repeat and progress in the request body', async () => {
      tasksApi.createTask.mockResolvedValue(makeTask({ id: 10 }));
      tasksApi.getTask.mockResolvedValue(makeTask({ id: 10 }));

      await bulk({
        operation: 'bulk-create',
        projectId: 3,
        tasks: [
          { title: 'A', dueDate: DUE, repeatAfter: 2, repeatMode: 'week', percentDone: 25 },
          { title: 'B', description: 'text', priority: 4 },
        ],
      });

      expect(tasksApi.createTask.mock.calls).toEqual([
        [
          3,
          {
            title: 'A',
            project_id: 3,
            due_date: DUE,
            percent_done: 0.25,
            repeat_after: 2 * 7 * 24 * 3600,
            repeat_mode: 0,
          },
        ],
        [3, { title: 'B', project_id: 3, description: 'text', priority: 4 }],
      ]);
    });

    it('does not repeat a create that may already have been stored', async () => {
      const failure = Object.assign(new Error('Internal Server Error'), { statusCode: 500 });
      tasksApi.createTask.mockRejectedValue(failure);

      await expect(
        bulk({ operation: 'bulk-create', projectId: 3, tasks: [{ title: 'A' }] }),
      ).rejects.toThrow('Bulk create failed');
      expect(tasksApi.createTask).toHaveBeenCalledTimes(1);
    });

    it('repeats a create when the database was locked', async () => {
      tasksApi.createTask
        .mockRejectedValueOnce(new Error('database is locked'))
        .mockResolvedValueOnce(makeTask({ id: 10 }));
      tasksApi.getTask.mockResolvedValue(makeTask({ id: 10 }));

      await bulk({ operation: 'bulk-create', projectId: 3, tasks: [{ title: 'A' }] });
      expect(tasksApi.createTask).toHaveBeenCalledTimes(2);
    });

    it('prints the ids that were created when some items fail', async () => {
      tasksApi.createTask
        .mockResolvedValueOnce(makeTask({ id: 71 }))
        .mockRejectedValueOnce(new Error('bad request'));
      tasksApi.getTask.mockResolvedValue(makeTask({ id: 71 }));

      const text = await bulk({
        operation: 'bulk-create',
        projectId: 3,
        tasks: [{ title: 'A' }, { title: 'B' }],
      });
      expect(text).toContain('**CreatedIds**:\n[71]');
    });

    it('names a half-made task that could not be cleaned up', async () => {
      tasksApi.createTask.mockResolvedValue(makeTask({ id: 72 }));
      tasksApi.addLabelToTask.mockRejectedValue(new Error('label missing'));
      tasksApi.deleteTask.mockRejectedValue(new Error('delete refused'));

      await expect(
        bulk({ operation: 'bulk-create', projectId: 3, tasks: [{ title: 'A', labels: [5] }] }),
      ).rejects.toThrow('task 72 was created and could not be removed');
    });
  });

  describe('bulk update', () => {
    const lostReply = Object.assign(new Error('Gateway Timeout'), { statusCode: 504 });
    const markDone = (): Promise<string> =>
      bulk({ operation: 'bulk-update', taskIds: [1], field: 'done', value: true });

    it('sends the whole task with progress as 0-1', async () => {
      tasksApi.getTask.mockResolvedValue(makeTask());
      tasksApi.updateTask.mockResolvedValue(makeTask());

      await bulk({ operation: 'bulk-update', taskIds: [1], field: 'percent_done', value: '40' });
      expect(tasksApi.updateTask.mock.calls).toEqual([[1, makeTask({ percent_done: 0.4 })]]);
    });

    it('does not send done again when the first write was stored', async () => {
      tasksApi.getTask
        .mockResolvedValueOnce(makeTask())
        .mockResolvedValueOnce(makeTask({ done: true }));
      tasksApi.updateTask.mockRejectedValue(lostReply);

      await markDone();
      expect(tasksApi.updateTask).toHaveBeenCalledTimes(1);
    });

    it('does not send done again when a repeating task was already moved on', async () => {
      tasksApi.getTask
        .mockResolvedValueOnce(makeTask({ repeat_after: 86400 }))
        .mockResolvedValueOnce(
          makeTask({ repeat_after: 86400, done_at: '2030-01-15T10:00:00Z', due_date: '2030-01-16T09:00:00Z' }),
        );
      tasksApi.updateTask.mockRejectedValue(lostReply);

      await markDone();
      expect(tasksApi.updateTask).toHaveBeenCalledTimes(1);
    });

    it('stops and says so when a repeating task changed for an unknown reason', async () => {
      tasksApi.getTask
        .mockResolvedValueOnce(makeTask({ repeat_after: 86400 }))
        .mockResolvedValueOnce(makeTask({ repeat_after: 86400, updated: '2030-01-02T00:00:00Z' }));
      tasksApi.updateTask.mockRejectedValue(lostReply);

      await expect(markDone()).rejects.toThrow('may already have been marked done');
      expect(tasksApi.updateTask).toHaveBeenCalledTimes(1);
    });

    it('retries done on top of the task as it is now when nothing was stored', async () => {
      tasksApi.getTask
        .mockResolvedValueOnce(makeTask())
        .mockResolvedValueOnce(makeTask({ title: 'Renamed meanwhile' }));
      tasksApi.updateTask
        .mockRejectedValueOnce(new Error('database is locked'))
        .mockResolvedValueOnce(makeTask({ done: true }));

      await markDone();
      expect(tasksApi.updateTask).toHaveBeenLastCalledWith(
        1,
        makeTask({ title: 'Renamed meanwhile', done: true }),
      );
    });

    it.each(['day', 'week', 'year'])('refuses repeat_mode %s without an interval', async (value) => {
      await expect(
        bulk({ operation: 'bulk-update', taskIds: [1], field: 'repeat_mode', value }),
      ).rejects.toThrow('needs an interval');
      expect(tasksApi.updateTask).not.toHaveBeenCalled();
    });
  });

  describe('bulk delete', () => {
    it('prints the ids and saved copies of the tasks that were deleted', async () => {
      tasksApi.getTask.mockImplementation(async (id) =>
        makeTask({ id, title: `Copy of ${id}`, percent_done: 0.5 }),
      );
      tasksApi.deleteTask.mockImplementation(async (id) => {
        if (id === 2) throw new Error('delete refused');
        return {};
      });

      const text = await bulk({ operation: 'bulk-delete', taskIds: [1, 2] });
      expect(text).toContain('**DeletedTaskIds**:\n[1]');
      expect(text).toContain('Copy of 1');
      expect(text).toContain('Kitchen first');
      expect(text).toContain('"percent_done": 50');
      expect(text).not.toContain('Copy of 2');
    });
  });

  describe('single task', () => {
    it('creates with progress as 0-1 and shows it as a percentage', async () => {
      tasksApi.createTask.mockResolvedValue(makeTask({ id: 10, percent_done: 0.3 }));
      tasksApi.getTask.mockResolvedValue(makeTask({ id: 10, percent_done: 0.3 }));

      const text = await crud({ operation: 'create', projectId: 3, title: 'A', percentDone: 30 });
      expect(tasksApi.createTask).toHaveBeenCalledWith(3, {
        title: 'A',
        project_id: 3,
        percent_done: 0.3,
      });
      expect(text).toContain('**percent_done:** 30\n');
    });

    it('updates the interval and unit together, keeping every other field', async () => {
      tasksApi.getTask.mockResolvedValue(makeTask());
      tasksApi.updateTask.mockResolvedValue(makeTask());

      await crud({ operation: 'update', id: 1, repeatAfter: 3, repeatMode: 'day', percentDone: 55 });
      expect(tasksApi.updateTask).toHaveBeenCalledWith(
        1,
        makeTask({ repeat_after: 3 * 24 * 3600, repeat_mode: 0, percent_done: 0.55 }),
      );
    });
  });

  it('removes a reminder by date through the reminders tool', async () => {
    const kept = { reminder: '2030-01-14T09:00:00Z', relative_period: -86400, relative_to: 'due_date' };
    tasksApi.getTask
      .mockResolvedValueOnce(makeTask({ reminders: [{ reminder: DUE }, kept] }))
      .mockResolvedValueOnce(makeTask({ reminders: [kept] }));

    await run(registerTaskRemindersTool, {
      operation: 'remove-reminder',
      id: 1,
      reminderDate: DUE,
    });
    expect(tasksApi.updateTask.mock.calls).toEqual([[1, makeTask({ reminders: [kept] })]]);
  });

  describe('list of 60 tasks with one overdue on page 2', () => {
    const store = Array.from({ length: 60 }, (_, i) =>
      makeTask({
        id: i + 1,
        title: `Task ${i + 1}`,
        due_date: i + 1 === 57 ? '2020-01-01T00:00:00Z' : DUE,
      }),
    );

    /** Pages of at most 50, and only Vikunja's own field names. */
    function serve(filterSupported: boolean): void {
      tasksApi.getAllTasks.mockImplementation(async ({ page = 1, per_page = 50, filter }) => {
        let rows = store;
        if (filter) {
          const before = /^due_date < (\S+)$/.exec(filter)?.[1];
          if (!filterSupported || !before) {
            throw Object.assign(new Error(`Invalid filter: ${filter}`), { statusCode: 400 });
          }
          rows = store.filter((t) => Date.parse(t.due_date as string) < Date.parse(before));
        }
        const size = Math.min(per_page, 50);
        return rows.slice((page - 1) * size, page * size);
      });
    }

    it.each(['dueDate', 'due_date'])('finds it with %s through the server filter', async (field) => {
      serve(true);
      const text = await crud({ operation: 'list', filter: `${field} < 2025-01-01` });
      expect(text).toContain('Found 1 tasks (filtered server-side)');
      expect(text).toContain('Task 57');
    });

    it('finds it on page 2 when the server cannot filter, whatever perPage says', async () => {
      serve(false);
      const text = await crud({
        operation: 'list',
        filter: 'due_date < 2025-01-01',
        allTasks: true,
        perPage: 10,
      });
      expect(text).toContain('Found 1 tasks');
      expect(text).toContain('Task 57');
      const pages = tasksApi.getAllTasks.mock.calls.map(([p]) => p).filter((p) => !p.filter);
      expect(pages.map((p) => [p.page, p.per_page])).toEqual([[1, 250], [2, 250]]);
    });
  });

  it('says so when allTasks stops at the page limit', async () => {
    tasksApi.getAllTasks.mockResolvedValue([makeTask()]);
    const text = await crud({ operation: 'list', allTasks: true });
    expect(text).toContain('page limit reached');
    expect(text).toContain('possiblyTruncated');
  });

  it('says Vikunja is unreachable, not that the login is wrong, during an outage', async () => {
    tasksApi.getTask.mockRejectedValue(new Error('fetch failed'));
    const attempt = crud({ operation: 'get', id: 1 });
    await expect(attempt).rejects.toThrow(/Vikunja is unreachable/);
    await expect(attempt).rejects.not.toThrow(/authentication/i);
  });
});
