/**
 * Teams Tool
 * Handles team operations for Vikunja
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { AuthManager } from '../auth/AuthManager';
import type { AuthSession } from '../types';
import type { VikunjaClientFactory } from '../client/VikunjaClientFactory';
import { MCPError, ErrorCode, createStandardResponse } from '../types';
import { getClientFromContext } from '../client';
import { wrapToolError, handleStatusCodeError } from '../utils/error-handler';
import type { Team } from 'node-vikunja';
import { validateAndConvertId } from '../utils/validation';
import { formatAorpAsMarkdown } from '../utils/response-factory';

interface TeamListParams {
  page?: number;
  per_page?: number;
  s?: string;
}

/** A member as Vikunja lists it inside the team object. */
interface TeamMember {
  id: number;
  username: string;
  admin: boolean;
}

type TeamDetails = Team & { is_public?: boolean; members?: TeamMember[] | null };

/**
 * Direct API call for the team routes node-vikunja does not cover.
 */
async function teamRequest<T>(
  session: AuthSession,
  teamId: number,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  action: { operation: string; failure: string },
  body?: Record<string, unknown>,
): Promise<T> {
  const response = await fetch(`${session.apiUrl}/teams/${teamId}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${session.apiToken}`,
      'Content-Type': 'application/json',
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw handleStatusCodeError(
      { statusCode: response.status, message: errorText },
      action.operation,
      teamId,
      `${action.failure}: ${errorText}`,
    );
  }

  return (await response.json()) as T;
}

/**
 * Find a member by username or numeric user ID. Vikunja has no member list
 * route; the members come with the team.
 */
async function findMember(
  session: AuthSession,
  teamId: number,
  wanted: { username?: string | undefined; userId?: number | undefined },
  action: { operation: string; failure: string },
): Promise<TeamMember> {
  const team = await teamRequest<TeamDetails>(session, teamId, 'GET', '', action);
  const member = (team.members ?? []).find((candidate) =>
    wanted.username !== undefined
      ? candidate.username === wanted.username
      : candidate.id === wanted.userId,
  );
  if (!member) {
    const who = wanted.username ?? `with ID ${String(wanted.userId)}`;
    throw new MCPError(ErrorCode.NOT_FOUND, `User ${who} is not a member of team ${teamId}`);
  }
  return member;
}

/** Username or user ID from the arguments; username wins when both are given. */
function getWantedMember(args: {
  username?: string | undefined;
  userId?: string | number | undefined;
}): { username: string; userId?: never } | { username?: never; userId: number } {
  if (args.username !== undefined) {
    return { username: args.username };
  }
  if (args.userId === undefined) {
    throw new MCPError(ErrorCode.VALIDATION_ERROR, 'username or userId is required');
  }
  return { userId: validateAndConvertId(args.userId, 'userId') };
}

export function registerTeamsTool(server: McpServer, authManager: AuthManager, _clientFactory?: VikunjaClientFactory): void {
  server.tool(
    'vikunja_teams',
    'Manage teams and team memberships for collaborative project management',
    {
      // List all teams
      subcommand: z.enum(['list', 'create', 'get', 'update', 'delete', 'members']).default('list'),

      // List parameters
      page: z.number().positive().optional(),
      perPage: z.number().positive().max(100).optional(),
      search: z.string().optional(),

      // Team fields for create/update
      id: z.union([z.string(), z.number()]).optional(),
      name: z.string().optional(),
      description: z.string().optional(),

      // Member operations
      memberSubcommand: z.enum(['list', 'add', 'remove', 'update']).optional(),
      username: z
        .string()
        .min(1)
        .optional()
        .describe('Member to add, remove or update. Required for add: Vikunja adds members by username.'),
      userId: z
        .union([z.string(), z.number()])
        .optional()
        .describe('Numeric user ID of an existing member, instead of username, for remove and update.'),
      admin: z.boolean().optional(),
    },
    async (args) => {
      if (!authManager.isAuthenticated()) {
        throw new MCPError(
          ErrorCode.AUTH_REQUIRED,
          'Authentication required. Please use vikunja_auth.connect first.',
        );
      }

      const client = await getClientFromContext();
      const subcommand = args.subcommand ?? 'list';

      try {

        switch (subcommand) {
          case 'list': {
            const params: TeamListParams = {};
            if (args.page !== undefined) params.page = args.page;
            if (args.perPage !== undefined) params.per_page = args.perPage;
            if (args.search !== undefined) params.s = args.search;

            const teams = await client.teams.getTeams(params);

            const response = createStandardResponse(
              'list-teams',
              `Retrieved ${teams.length} team${teams.length !== 1 ? 's' : ''}`,
              { teams },
              { count: teams.length, params },
            );

            return {
              content: [
                {
                  type: 'text',
                  text: formatAorpAsMarkdown(response),
                },
              ],
            };
          }

          case 'create': {
            if (!args.name) {
              throw new MCPError(ErrorCode.VALIDATION_ERROR, 'Team name is required');
            }

            const teamData: Partial<Team> = {
              name: args.name,
            };
            if (args.description !== undefined) {
              teamData.description = args.description;
            }

            const team = await client.teams.createTeam(teamData as Team);

            const response = createStandardResponse(
              'create-team',
              `Team "${team.name}" created successfully`,
              { team },
              { affectedFields: Object.keys(teamData).filter(key => typeof key === 'string') },
            );

            return {
              content: [
                {
                  type: 'text',
                  text: formatAorpAsMarkdown(response),
                },
              ],
            };
          }

          case 'get': {
            if (args.id === undefined) {
              throw new MCPError(ErrorCode.VALIDATION_ERROR, 'Team ID is required');
            }

            const teamId = validateAndConvertId(args.id, 'id');
            const session = authManager.getSession();

            const team = await teamRequest<Team>(session, teamId, 'GET', '', {
              operation: 'get team',
              failure: `Failed to get team ${teamId}`,
            });

            const standardResponse = createStandardResponse(
              'get-team',
              `Retrieved team "${team.name}"`,
              { team },
              { teamId },
            );

            return {
              content: [
                {
                  type: 'text',
                  text: formatAorpAsMarkdown(standardResponse),
                },
              ],
            };
          }

          case 'update': {
            if (args.id === undefined) {
              throw new MCPError(ErrorCode.VALIDATION_ERROR, 'Team ID is required');
            }

            const teamId = validateAndConvertId(args.id, 'id');

            if (!args.name && !args.description) {
              throw new MCPError(
                ErrorCode.VALIDATION_ERROR,
                'At least one field to update is required',
              );
            }

            const session = authManager.getSession();
            const updateData: Partial<Team> = {};
            if (args.name !== undefined) updateData.name = args.name;
            if (args.description !== undefined) updateData.description = args.description;

            // The update route requires a name and resets is_public when it is left
            // out, so start from the current team.
            const action = { operation: 'update team', failure: `Failed to update team ${teamId}` };
            const current = await teamRequest<TeamDetails>(session, teamId, 'GET', '', action);
            const team = await teamRequest<Team>(session, teamId, 'POST', '', action, {
              name: current.name,
              description: current.description,
              is_public: current.is_public,
              ...updateData,
            });

            const standardResponse = createStandardResponse(
              'update-team',
              `Team "${team.name}" updated successfully`,
              { team },
              { teamId, affectedFields: Object.keys(updateData) },
            );

            return {
              content: [
                {
                  type: 'text',
                  text: formatAorpAsMarkdown(standardResponse),
                },
              ],
            };
          }

          case 'delete': {
            if (args.id === undefined) {
              throw new MCPError(ErrorCode.VALIDATION_ERROR, 'Team ID is required');
            }

            const teamId = validateAndConvertId(args.id, 'id');

            // Check if deleteTeam method exists and is a function
            if (!client.teams.deleteTeam || typeof client.teams.deleteTeam !== 'function') {
              // Fallback: Make direct API call if method doesn't exist
              const session = authManager.getSession();
              const response = await fetch(`${session.apiUrl}/teams/${teamId}`, {
                method: 'DELETE',
                headers: {
                  Authorization: `Bearer ${session.apiToken}`,
                  'Content-Type': 'application/json',
                },
              });

              if (!response.ok) {
                const errorText = await response.text();
                throw handleStatusCodeError(
                  { statusCode: response.status, message: errorText },
                  'leave team',
                  teamId,
                  `Failed to leave team ${teamId}: ${errorText}`
                );
              }

              const result = (await response.json()) as { message: string };

              const standardResponse = createStandardResponse(
                'delete-team',
                `Team deleted successfully`,
                { message: result.message },
                { teamId },
              );

              return {
                content: [
                  {
                    type: 'text',
                    text: formatAorpAsMarkdown(standardResponse),
                  },
                ],
              };
            }

            // Use the existing method if available
            const result = await client.teams.deleteTeam(teamId);

            const response = createStandardResponse(
              'delete-team',
              `Team deleted successfully`,
              { message: result.message },
              { teamId },
            );

            return {
              content: [
                {
                  type: 'text',
                  text: formatAorpAsMarkdown(response),
                },
              ],
            };
          }

          case 'members': {
            if (args.id === undefined) {
              throw new MCPError(ErrorCode.VALIDATION_ERROR, 'Team ID is required');
            }

            const teamId = validateAndConvertId(args.id, 'id');
            const session = authManager.getSession();
            const memberSubcommand = args.memberSubcommand || 'list';

            switch (memberSubcommand) {
              case 'list': {
                const team = await teamRequest<TeamDetails>(session, teamId, 'GET', '', {
                  operation: 'list team members',
                  failure: `Failed to list members for team ${teamId}`,
                });
                const members = team.members ?? [];

                const standardResponse = createStandardResponse(
                  'list-team-members',
                  `Retrieved ${members.length} member${members.length !== 1 ? 's' : ''}`,
                  { members },
                  { teamId, count: members.length },
                );

                return {
                  content: [
                    {
                      type: 'text',
                      text: formatAorpAsMarkdown(standardResponse),
                    },
                  ],
                };
              }

              case 'add': {
                const { username } = args;
                if (username === undefined) {
                  throw new MCPError(
                    ErrorCode.VALIDATION_ERROR,
                    'username is required to add a member: Vikunja adds team members by username, not by user ID',
                  );
                }

                const member = await teamRequest<unknown>(
                  session,
                  teamId,
                  'PUT',
                  '/members',
                  {
                    operation: 'add team member',
                    failure: `Failed to add user ${username} to team ${teamId}`,
                  },
                  { username, ...(args.admin !== undefined && { admin: args.admin }) },
                );

                const standardResponse = createStandardResponse(
                  'add-team-member',
                  `User ${username} added to team successfully`,
                  { member },
                  { teamId, username, admin: args.admin },
                );

                return {
                  content: [
                    {
                      type: 'text',
                      text: formatAorpAsMarkdown(standardResponse),
                    },
                  ],
                };
              }

              case 'remove': {
                const wanted = getWantedMember(args);
                const action = {
                  operation: 'remove team member',
                  failure: `Failed to remove user ${wanted.username ?? wanted.userId} from team ${teamId}`,
                };

                const username =
                  wanted.username ?? (await findMember(session, teamId, wanted, action)).username;
                const result = await teamRequest<unknown>(
                  session,
                  teamId,
                  'DELETE',
                  `/members/${encodeURIComponent(username)}`,
                  action,
                );

                const standardResponse = createStandardResponse(
                  'remove-team-member',
                  `User ${username} removed from team successfully`,
                  { message: result },
                  { teamId, username },
                );

                return {
                  content: [
                    {
                      type: 'text',
                      text: formatAorpAsMarkdown(standardResponse),
                    },
                  ],
                };
              }

              case 'update': {
                const wanted = getWantedMember(args);
                if (args.admin === undefined) {
                  throw new MCPError(ErrorCode.VALIDATION_ERROR, 'Admin flag is required for updating member');
                }
                const action = {
                  operation: 'update team member',
                  failure: `Failed to update user ${wanted.username ?? wanted.userId} in team ${teamId}`,
                };

                // The route takes no body and flips the admin flag, so only call it
                // when the flag has to change.
                let member = await findMember(session, teamId, wanted, action);
                const { username } = member;
                if (member.admin !== args.admin) {
                  await teamRequest<unknown>(
                    session,
                    teamId,
                    'POST',
                    `/members/${encodeURIComponent(username)}/admin`,
                    action,
                  );
                  // Read back: a change made at the same time would flip it the wrong way.
                  member = await findMember(session, teamId, { username }, action);
                  if (member.admin !== args.admin) {
                    throw new MCPError(
                      ErrorCode.API_ERROR,
                      `${action.failure}: admin is still ${member.admin} after the change`,
                    );
                  }
                }

                const standardResponse = createStandardResponse(
                  'update-team-member',
                  `User ${username} updated in team successfully`,
                  { member },
                  { teamId, username, admin: args.admin },
                );

                return {
                  content: [
                    {
                      type: 'text',
                      text: formatAorpAsMarkdown(standardResponse),
                    },
                  ],
                };
              }

              default:
                throw new MCPError(
                  ErrorCode.VALIDATION_ERROR,
                  `Invalid member subcommand: ${String(memberSubcommand)}`,
                );
            }
          }

          default:
            throw new MCPError(
              ErrorCode.VALIDATION_ERROR,
              `Invalid subcommand: ${String(subcommand)}`,
            );
        }
      } catch (error) {
        throw wrapToolError(error, 'vikunja_teams', `${subcommand} team`, args.id);
      }
    },
  );
}
