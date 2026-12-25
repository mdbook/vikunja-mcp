import * as middleware from '../../src/middleware/index';
import { applyPermissions } from '../../src/middleware/direct-middleware';

describe('Middleware Index Exports', () => {
  it('exports only the permission check', () => {
    expect(middleware).toEqual({ applyPermissions });
  });
});
