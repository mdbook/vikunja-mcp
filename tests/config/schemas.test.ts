import { ApplicationConfigSchema, Environment } from '../../src/config/types';

describe('configuration schema defaults', () => {
  it('parses omitted sections through their nested defaults', () => {
    const config = ApplicationConfigSchema.parse({});

    expect(config.environment).toBe(Environment.DEVELOPMENT);
    expect(config.auth).toEqual({});
    expect(config.logging).toEqual({ level: 'info', environment: Environment.DEVELOPMENT });
    expect(ApplicationConfigSchema.parse({ auth: {}, logging: {} })).toEqual(config);
  });
});
