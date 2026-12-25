/**
 * Authentication Tool
 * Handles authentication operations for Vikunja
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { AuthManager } from '../auth/AuthManager';
import { isLoginLocked } from '../auth/environmentLogin';
import type { VikunjaClientFactory } from '../client/VikunjaClientFactory';
import { MCPError, ErrorCode } from '../types/errors';
import { clearGlobalClientFactory, setGlobalClientFactory } from '../client';
import { logger } from '../utils/logger';
import { createSecureConnectionMessage } from '../utils/security';
import { wrapAuthError } from '../utils/error-handler';
import { createStandardResponse } from '../utils/response-factory';
import { formatMcpResponse } from '../utils/simple-response';

interface AuthArgs {
  subcommand: 'connect' | 'status' | 'refresh' | 'disconnect';
  apiUrl?: string | undefined;
  apiToken?: string | undefined;
}

function assertLoginChangeAllowed(subcommand: 'connect' | 'disconnect'): void {
  if (isLoginLocked()) {
    throw new MCPError(
      ErrorCode.PERMISSION_DENIED,
      `vikunja_auth ${subcommand} is disabled: this server logs in from VIKUNJA_URL and VIKUNJA_API_TOKEN. ` +
        'Change those and restart the server, or set VIKUNJA_ALLOW_AUTH_CHANGES=true to allow it.',
    );
  }
}

export function registerAuthTool(server: McpServer, authManager: AuthManager, clientFactory?: VikunjaClientFactory): void {
  server.tool(
    'vikunja_auth',
    'Manage authentication with Vikunja API (connect, status, refresh, disconnect)',
    {
      subcommand: z.enum(['connect', 'status', 'refresh', 'disconnect']),
      apiUrl: z.string().url().optional(),
      apiToken: z.string().optional(),
    },
    async (args: AuthArgs) => {
      try {
        switch (args.subcommand) {
          case 'connect': {
            assertLoginChangeAllowed('connect');

            if (!args.apiUrl || !args.apiToken) {
              throw new MCPError(
                ErrorCode.VALIDATION_ERROR,
                'apiUrl and apiToken are required for connect',
              );
            }

            const secureMessage = createSecureConnectionMessage(args.apiUrl, args.apiToken);
            logger.debug('Auth connect attempt: %s', secureMessage);

            // Same URL and same token: nothing to do. A new token replaces the old one.
            const current = authManager.isAuthenticated() ? authManager.getSession() : null;
            if (current?.apiUrl === args.apiUrl && current.apiToken === args.apiToken) {
              const response = createStandardResponse(
                'auth-connect',
                'Already connected to Vikunja',
                { authenticated: true },
                { apiUrl: args.apiUrl },
              );
              return {
                content: formatMcpResponse(response),
              };
            }

            // Auto-detect auth type will be handled by AuthManager
            logger.info('Attempting to connect to Vikunja');
            authManager.connect(args.apiUrl, args.apiToken);
            if (clientFactory) {
              // disconnect clears the factory, and not every tool sets it again
              await setGlobalClientFactory(clientFactory);
            }
            const detectedAuthType = authManager.getAuthType();
            logger.info('Successfully connected to Vikunja - authType: %s', detectedAuthType);

            const response = createStandardResponse(
              'auth-connect',
              'Successfully connected to Vikunja',
              { authenticated: true },
              { apiUrl: args.apiUrl, authType: authManager.getAuthType() },
            );
            return {
              content: formatMcpResponse(response),
            };
          }

          case 'status': {
            const status = authManager.getStatus();
            const response = createStandardResponse(
              'auth-status',
              status.authenticated ? 'Authentication status retrieved' : 'Not authenticated',
              status,
              status.authenticated ? { apiUrl: status.apiUrl } : undefined,
            );
            return {
              content: formatMcpResponse(response),
            };
          }

          case 'refresh': {
            // For now, tokens don't expire
            const response = createStandardResponse(
              'auth-refresh',
              'Token refresh not required - tokens do not expire',
              { refreshed: false },
              { reason: 'Tokens do not expire' },
            );
            return {
              content: formatMcpResponse(response),
            };
          }

          case 'disconnect': {
            assertLoginChangeAllowed('disconnect');

            authManager.disconnect();
            await clearGlobalClientFactory();
            const response = createStandardResponse(
              'auth-disconnect',
              'Successfully disconnected from Vikunja',
              { authenticated: false },
              { previouslyConnected: true },
            );
            return {
              content: formatMcpResponse(response),
            };
          }

          default:
            throw new MCPError(
              ErrorCode.VALIDATION_ERROR,
              `Unknown subcommand: ${args.subcommand as string}`,
            );
        }
      } catch (error) {
        throw wrapAuthError(error, args.subcommand);
      }
    },
  );
}
