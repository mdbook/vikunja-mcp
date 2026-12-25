/**
 * Integration coverage for task-list pagination truncation detection.
 *
 * Exercises the REAL wiring end-to-end through the vikunja_task_crud tool:
 *   handler -> TaskFilteringOrchestrator -> FilterExecutor.prepareQueryParameters
 *   -> ClientSideFilteringStrategy -> fetchTaskPages (+ lookahead)
 * Only the Vikunja client, storage, and auth are mocked. This is the test that
 * would have caught the reviewer's live repro: a default sweep
 * (`{ operation: 'list', allProjects: true }`) whose >50 result the server caps
 * to 50 must be flagged possiblyTruncated even though prepareQueryParameters
 * inflated per_page to 1000.
 */

import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AuthManager } from '../../src/auth/AuthManager';
import type { Task, GetTasksParams } from 'node-vikunja';
import { z } from 'zod';

jest.mock('../../src/client', () => ({
  getClientFromContext: jest.fn(),
  setGlobalClientFactory: jest.fn(),
}));

jest.mock('../../src/utils/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../src/storage/index', () => ({
  storageManager: {
    getStorage: jest.fn(async () => ({
      get: jest.fn(),
      list: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      findByName: jest.fn(),
    })),
  },
}));

import { getClientFromContext } from '../../src/client';
import { registerTaskCrudTool } from '../../src/tools/task-crud';
import { registerTasksTool } from '../../src/tools/tasks';

const mockedGetClient = getClientFromContext as jest.MockedFunction<typeof getClientFromContext>;

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ type: 'text'; text: string }> }>;

function makeTasks(count: number, offset = 0): Task[] {
  return Array.from({ length: count }, (_, i) => ({
    id: offset + i + 1,
    title: `Task ${offset + i + 1}`,
    done: false,
  })) as unknown as Task[];
}

/**
 * A faithful Vikunja-like getAllTasks over a fixed N-row store: it honours
 * `page`/`per_page` the way the server does (per_page is capped at MaxItemsPerPage
 * first, then offset = (page-1)*per_page), so the probe's offset math is genuinely exercised — a
 * wrong probe offset would read inside the returned page and false-positive.
 */
function makeOffsetRespectingGetAllTasks(total: number, cap = 50) {
  const store = makeTasks(total);
  return jest.fn((params?: GetTasksParams): Promise<Task[]> => {
    const page = params?.page ?? 1;
    const perPage = params?.per_page ?? cap;
    const limit = Math.min(perPage, cap);
    const offset = (page - 1) * limit;
    return Promise.resolve(store.slice(offset, offset + limit));
  });
}

function captureHandler(
  register: typeof registerTaskCrudTool | typeof registerTasksTool = registerTaskCrudTool,
): Handler {
  const tool = jest.fn();
  const server = { tool } as unknown as McpServer;
  const auth = {
    isAuthenticated: jest.fn().mockReturnValue(true),
    getSession: jest.fn().mockReturnValue({
      apiUrl: 'https://vikunja.example',
      apiToken: 'tk_testtoken12345678',
      userId: 1,
    }),
  };
  register(server, auth as unknown as AuthManager);
  // Parse like the MCP SDK does: arguments missing from the schema are dropped.
  const schema = z.object(tool.mock.calls[0][2] as z.ZodRawShape);
  const handler = tool.mock.calls[0][3] as Handler;
  return (args) => handler(schema.parse(args));
}

describe('task list pagination truncation (integration)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('flags truncation (metadata + summary) on a default sweep with 51 records (cap 50)', async () => {
    const getAllTasks = makeOffsetRespectingGetAllTasks(51);
    mockedGetClient.mockResolvedValue({
      tasks: { getAllTasks, getProjectTasks: jest.fn() },
    } as never);

    const handler = captureHandler();
    const res = await handler({ operation: 'list', allProjects: true });
    const md = res.content[0].text;

    // Human-readable summary carries the truncation warning...
    expect(md).toContain('Found 50 tasks');
    expect(md).toContain('page full');
    expect(md).toContain('allTasks:true');
    // ...and so does the machine-readable metadata.
    expect(md).toContain('possiblyTruncated');

    // Proof of the real wiring: prepareQueryParameters inflated per_page to 1000,
    // and the truncation signal came from an offset-correct probe (page 51 →
    // offset 50, the record right after the returned page) — NOT the requested-
    // size comparison and NOT offset 1.
    expect(getAllTasks).toHaveBeenCalledTimes(2);
    expect(getAllTasks.mock.calls[0][0]).toMatchObject({ per_page: 1000 });
    expect(getAllTasks.mock.calls[1][0]).toMatchObject({ page: 51, per_page: 1 });
  });

  it('does NOT flag when the default sweep returns EXACTLY 50 (cap == total)', async () => {
    // The acceptance criterion the earlier offset bug broke: the probe at
    // offset 50 returns [] → no false positive.
    const getAllTasks = makeOffsetRespectingGetAllTasks(50);
    mockedGetClient.mockResolvedValue({
      tasks: { getAllTasks, getProjectTasks: jest.fn() },
    } as never);

    const handler = captureHandler();
    const res = await handler({ operation: 'list', allProjects: true });
    const md = res.content[0].text;

    expect(md).toContain('Found 50 tasks');
    expect(md).not.toContain('page full');
    expect(md).not.toContain('possiblyTruncated');
    // Data page + one probe; probe at offset 50 (page 51) came back empty.
    expect(getAllTasks).toHaveBeenCalledTimes(2);
    expect(getAllTasks.mock.calls[1][0]).toMatchObject({ page: 51, per_page: 1 });
  });

  it('does NOT flag a small default result (no lookahead, no warning)', async () => {
    const getAllTasks = makeOffsetRespectingGetAllTasks(30);
    mockedGetClient.mockResolvedValue({
      tasks: { getAllTasks, getProjectTasks: jest.fn() },
    } as never);

    const handler = captureHandler();
    const res = await handler({ operation: 'list', allProjects: true });
    const md = res.content[0].text;

    expect(md).toContain('Found 30 tasks');
    expect(md).not.toContain('page full');
    // 30 < 50 → below the cap threshold → single request, no lookahead
    expect(getAllTasks).toHaveBeenCalledTimes(1);
  });

  describe.each([
    ['vikunja_task_crud', registerTaskCrudTool, { operation: 'list' }],
    ['vikunja_tasks', registerTasksTool, { subcommand: 'list' }],
  ] as const)('%s', (_name, register, list) => {
    beforeEach(() => {
      mockedGetClient.mockResolvedValue({
        tasks: { getAllTasks: makeOffsetRespectingGetAllTasks(60), getProjectTasks: jest.fn() },
      } as never);
    });

    it('returns all of 60 tasks with allTasks', async () => {
      const text = (await captureHandler(register)({ ...list, allTasks: true })).content[0].text;
      expect(text).toContain('Found 60 tasks');
      expect(text).toContain('Task 60');
      expect(text).not.toContain('possiblyTruncated');
    });

    it('returns one page without it and says more exist', async () => {
      const text = (await captureHandler(register)({ ...list })).content[0].text;
      expect(text).toContain('Found 50 tasks (page full');
      expect(text).toContain('pass allTasks:true');
    });
  });
});
