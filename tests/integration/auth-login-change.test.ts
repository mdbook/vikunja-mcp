import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { VikunjaClient } from 'node-vikunja';
import { AuthManager } from '../../src/auth/AuthManager';
import { VikunjaClientFactory, clearGlobalClientFactory, getClientFromContext } from '../../src/client';
import { registerAuthTool } from '../../src/tools/auth';
import { ErrorCode } from '../../src/types';

const API_URL = 'https://vikunja.example/api/v1';

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>;

class FakeClient {
  constructor(
    readonly url: string,
    readonly token: string,
  ) {}
}

describe('vikunja_auth login changes', () => {
  const originalEnv = process.env;
  let auth: AuthManager;
  let call: Handler;

  /** The token the other tools would send. */
  const tokenInUse = async (): Promise<string> =>
    ((await getClientFromContext()) as unknown as FakeClient).token;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.VIKUNJA_URL;
    delete process.env.VIKUNJA_API_TOKEN;
    delete process.env.VIKUNJA_ALLOW_AUTH_CHANGES;
    auth = new AuthManager();
    const factory = new VikunjaClientFactory(
      auth,
      FakeClient as unknown as new (url: string, token?: string) => VikunjaClient,
    );
    const tool = jest.fn();
    registerAuthTool({ tool } as unknown as McpServer, auth, factory);
    call = tool.mock.calls[0]?.[3] as Handler;
  });

  afterEach(async () => {
    process.env = originalEnv;
    await clearGlobalClientFactory();
  });

  it('uses a new token given for the same URL', async () => {
    await call({ subcommand: 'connect', apiUrl: API_URL, apiToken: 'tk_old' });
    expect(await tokenInUse()).toBe('tk_old');

    const result = await call({ subcommand: 'connect', apiUrl: API_URL, apiToken: 'tk_new' });
    expect(result.content[0]?.text).toContain('Successfully connected');
    expect(await tokenInUse()).toBe('tk_new');
  });

  it('works again after disconnect and connect', async () => {
    await call({ subcommand: 'connect', apiUrl: API_URL, apiToken: 'tk_one' });
    await call({ subcommand: 'disconnect' });
    await expect(getClientFromContext()).rejects.toThrow();

    await call({ subcommand: 'connect', apiUrl: API_URL, apiToken: 'tk_two' });
    expect(await tokenInUse()).toBe('tk_two');
  });

  describe('when the login comes from the environment', () => {
    beforeEach(() => {
      process.env.VIKUNJA_URL = API_URL;
      process.env.VIKUNJA_API_TOKEN = 'tk_env';
      auth.connect(API_URL, 'tk_env');
    });

    it.each([
      { subcommand: 'connect', apiUrl: API_URL, apiToken: 'tk_other' },
      { subcommand: 'disconnect' },
    ])('refuses $subcommand and keeps the login', async (args) => {
      await expect(call(args)).rejects.toMatchObject({
        code: ErrorCode.PERMISSION_DENIED,
        message: expect.stringContaining('VIKUNJA_ALLOW_AUTH_CHANGES=true'),
      });
      expect(auth.getSession().apiToken).toBe('tk_env');
    });

    it('still reports status', async () => {
      const result = await call({ subcommand: 'status' });
      expect(result.content[0]?.text).toContain('Authentication status retrieved');
    });

    it('allows both with VIKUNJA_ALLOW_AUTH_CHANGES=true', async () => {
      process.env.VIKUNJA_ALLOW_AUTH_CHANGES = 'true';
      await call({ subcommand: 'connect', apiUrl: API_URL, apiToken: 'tk_other' });
      expect(await tokenInUse()).toBe('tk_other');
      await call({ subcommand: 'disconnect' });
      expect(auth.isAuthenticated()).toBe(false);
    });
  });
});
