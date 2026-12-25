/**
 * Simple Response Formatter
 * Replaces the over-engineered 2,925-line AORP system with direct, clean responses
 */

import type { ResponseMetadata } from '../types/responses';
import type { Task, Project, Label, User } from '../types/vikunja';
import { fromVikunjaPercent } from './percent';

/**
 * Common data structures that can be passed to response formatters
 */
export interface ResponseData {
  /** Array of items with common identifiers */
  items?: Array<{
    id?: number | string;
    title?: string;
    name?: string;
    [key: string]: unknown;
  }>;
  /** Tasks collection */
  tasks?: Task[];
  /** Projects collection */
  projects?: Project[];
  /** Labels collection */
  labels?: Label[];
  /** Users collection */
  users?: User[];
  /** Generic key-value data */
  [key: string]: unknown;
}

/**
 * Individual data item that can be formatted for display
 */
export interface DataItem {
  id?: number | string;
  title?: string;
  name?: string;
  [key: string]: unknown;
}

/**
 * Simple response structure - replaces complex AORP system
 */
export interface SimpleResponse {
  /** Response content */
  content: string;
  /** Response metadata */
  metadata?: ResponseMetadata;
}

/**
 * Create a simple success response
 * Replaces complex AORP factory with direct formatting
 */
export function createSuccessResponse(
  operation: string,
  message: string,
  data?: ResponseData,
  metadata?: ResponseMetadata
): SimpleResponse {
  const content = formatSuccessMessage(operation, message, data, metadata);

  return {
    content,
    metadata: {
      timestamp: new Date().toISOString(),
      success: true,
      operation,
      ...metadata,
    },
  };
}

/**
 * Create a simple error response
 * Replaces complex AORP error handling with direct formatting
 */
export function createErrorResponse(
  operation: string,
  message: string,
  errorCode: string = 'UNKNOWN_ERROR',
  metadata?: ResponseMetadata
): SimpleResponse {
  const content = formatErrorMessage(operation, message, errorCode, metadata);

  return {
    content,
    metadata: {
      timestamp: new Date().toISOString(),
      success: false,
      operation,
      error: {
        code: errorCode,
        message,
      },
      ...metadata,
    },
  };
}

/**
 * Format success message in clean markdown
 * Replaces complex AORP markdown formatting
 */
export function formatSuccessMessage(
  operation: string,
  message: string,
  data?: ResponseData,
  metadata?: Record<string, unknown>
): string {
  let content = `## ✅ Success\n\n${message}\n\n**Operation:** ${operation}\n\n`;

  // Include metadata first if provided
  if (metadata && typeof metadata === 'object') {
    const metadataEntries = Object.entries(metadata).filter(([_, value]) => value !== undefined && value !== null);
    if (metadataEntries.length > 0) {
      content += formatObjectData(metadata);
    }
  }

  if (data) {
    // A single entity (a task/project object) carries its OWN `.labels`/`.users`
    // arrays, so treating those as the top-level collection rendered a labelled
    // task's labels INSTEAD of the task on get-task (#360). A collection payload is a
    // wrapper ({tasks:[…]}/{labels:[…]}) with no top-level `id`; a single entity has one.
    const isSingleEntity =
      typeof data === 'object' && !Array.isArray(data) && 'id' in data;
    const collection = isSingleEntity
      ? undefined
      : (data.tasks || data.projects || data.labels || data.users || data.items || data.comments);

    if (collection && Array.isArray(collection)) {
      content += `**Results:** ${collection.length} item(s)\n\n`;
      // Always render items — a <=10 cap previously dropped data (#85).
      if (collection.length > 0) {
        content += formatDataItems(collection as DataItem[]);
      }
    } else if (Array.isArray(data)) {
      content += `**Results:** ${data.length} item(s)\n\n`;
      if (data.length > 0) {
        content += formatDataItems(data as DataItem[]);
      }
    } else if (data && typeof data === 'object') {
      content += formatObjectData(data as Record<string, unknown>);
    }
  }

  return content;
}

/**
 * Format error message in clean markdown
 * Replaces complex AORP error formatting
 */
export function formatErrorMessage(
  operation: string,
  message: string,
  errorCode: string,
  metadata?: ResponseMetadata
): string {
  let output = `## ❌ Error\n\n${message}\n\n**Error Code:** ${errorCode}`;

  // Include important metadata fields in error output
  if (metadata) {
    // Add operation if different from default
    if (metadata.operation && metadata.operation !== operation) {
      output += `\n\n**Operation:** ${metadata.operation}`;
    }

    // Add failed IDs if present
    if (metadata.failedIds && Array.isArray(metadata.failedIds)) {
      output += `\n\n**FailedIds**:\n${JSON.stringify(metadata.failedIds)}`;
    }

    // Add failed count if present
    if (typeof metadata.failedCount === 'number') {
      output += `\n\n**FailedCount**:\n${metadata.failedCount}`;
    }

    // Add failures array if present
    if (metadata.failures && Array.isArray(metadata.failures)) {
      output += `\n\n**Failures**:\n${JSON.stringify(metadata.failures, null, 2)}`;
    }

    // A partly failed bulk job: what was created or deleted, so nothing is lost or redone
    if (Array.isArray(metadata.createdIds)) {
      output += `\n\n**CreatedIds**:\n${JSON.stringify(metadata.createdIds)}`;
    }
    if (Array.isArray(metadata.deletedTaskIds)) {
      output += `\n\n**DeletedTaskIds**:\n${JSON.stringify(metadata.deletedTaskIds)}`;
      output += `\n\n**DeletedTasks**:\n${stringifyForDisplay(metadata.previousState)}`;
    }

    // Add count if present
    if (metadata.count !== undefined) {
      output += `\n\n**count:** ${metadata.count}`;
    }
  }

  output += '\n\n';
  return output;
}

/** Show Vikunja's 0-1 `percent_done` as the 0-100 value callers send; leave the rest alone. */
function toDisplayValue(key: string, value: unknown): unknown {
  return key === 'percent_done' && typeof value === 'number' ? fromVikunjaPercent(value) : value;
}

function stringifyForDisplay(value: unknown): string {
  return JSON.stringify(value, toDisplayValue, 2);
}

/**
 * Format a single Task object with rich details
 */
function formatTaskItem(task: Task, index: number): string {
  const parts: string[] = [];

  // Header with title and ID
  parts.push(`### ${index + 1}. **${task.title}** (ID: ${task.id})`);

  // Status
  const status = task.done ? '✅ Done' : '❌ Not Done';
  parts.push(`- **Status:** ${status}`);

  // Priority (if set)
  if (task.priority !== undefined && task.priority > 0) {
    const stars = '⭐'.repeat(Math.min(task.priority, 5));
    parts.push(`- **Priority:** ${stars} (${task.priority}/5)`);
  }

  // Due date (if set)
  if (task.due_date) {
    parts.push(`- **Due:** ${task.due_date}`);
  }

  // Progress (if set)
  if (task.percent_done !== undefined && task.percent_done > 0) {
    parts.push(`- **Progress:** ${fromVikunjaPercent(task.percent_done)}%`);
  }

  // Project ID (if set)
  if (task.project_id) {
    parts.push(`- **Project:** ${task.project_id}`);
  }

  // Labels (if any)
  if (task.labels && task.labels.length > 0) {
    const labelTitles = task.labels.map(l => l.title).join(', ');
    parts.push(`- **Labels:** ${labelTitles}`);
  }

  // Assignees (if any)
  if (task.assignees && task.assignees.length > 0) {
    const assigneeNames = task.assignees.map(a => {
      const email = a.email ? ` (${a.email})` : '';
      return `${a.username}${email}`;
    }).join(', ');
    parts.push(`- **Assignees:** ${assigneeNames}`);
  }

  // Description (if exists)
  if (task.description) {
    parts.push(`- **Description:** ${task.description}`);
  }

  return parts.join('\n') + '\n';
}

/**
 * Format array data items
 */
function formatDataItems(items: DataItem[]): string {
  return items.map((item, index) => {
    if (typeof item === 'object' && item !== null) {
      // Check if this is a Task object with rich data
      const task = item as unknown as Task;
      if (task.title && (task.description || task.priority !== undefined ||
          task.due_date || task.labels || task.assignees || task.done !== undefined)) {
        return formatTaskItem(task, index);
      }

      // A TaskComment has no title/name, so the generic fallback below used to
      // JSON.stringify() the whole item as the "title" — which re-escapes any
      // quote/newline already inside the comment's HTML (e.g. a <pre><code>
      // block) into literal `\"` / `\n` text in the rendered response (#454).
      // Render its own text field directly instead.
      if (isTaskCommentLike(item)) {
        return formatCommentItem(item as unknown as TaskCommentLike, index);
      }

      // Fallback to simple formatting for other object types
      const id = item.id || index + 1;
      const title = item.title || item.name || JSON.stringify(item);
      return `${index + 1}. **${title}** (ID: ${id})`;
    }
    return `${index + 1}. ${JSON.stringify(item)}`;
  }).join('\n') + '\n\n';
}

/**
 * Minimal shape of a TaskComment for display purposes
 */
interface TaskCommentLike {
  id?: number | string;
  comment: string;
  author?: User;
  [key: string]: unknown;
}

/**
 * A TaskComment is identified by its own `.comment` string field and the
 * absence of a `.title`/`.name` (which would route it through formatTaskItem
 * or the generic name/title fallback instead).
 */
function isTaskCommentLike(item: DataItem): boolean {
  return typeof item.comment === 'string' && !item.title && !item.name;
}

/**
 * Scripts split comment lists on `### N. Comment (ID: x)`. Escape that heading inside
 * user text so a comment cannot pass itself off as another one.
 */
function escapeCommentHeading(text: string): string {
  return text.replace(/###(?=\s*\d+\.\s*Comment)/gi, '\\#\\#\\#');
}

/**
 * Format a single TaskComment with its text rendered verbatim (no
 * JSON.stringify — see #454), apart from imitated comment headings.
 */
function formatCommentItem(comment: TaskCommentLike, index: number): string {
  const parts: string[] = [`### ${index + 1}. Comment (ID: ${comment.id ?? index + 1})`];
  if (comment.author) {
    parts.push(`- **Author:** ${escapeCommentHeading(comment.author.username)} (ID: ${comment.author.id})`);
  }
  if (comment.created) {
    parts.push(`- **Created:** ${String(comment.created)}`);
  }
  parts.push(`- **Text:**\n${escapeCommentHeading(comment.comment)}`);
  return parts.join('\n') + '\n';
}

/**
 * Format object data
 */
function formatObjectData(data: Record<string, unknown>): string {
  const entries = Object.entries(data);
  if (entries.length === 0) return '';

  return entries
    .filter(([_, value]) => value !== undefined && value !== null)
    .map(([key, value]) => {
      let formattedValue: string;
      if (typeof value === 'object' && value !== null && !Array.isArray(value) && isTaskCommentLike(value as DataItem)) {
        // A create/update-comment response nests the TaskComment under this
        // key. JSON.stringify()-ing it re-escapes its own `.comment` text
        // (quotes/newlines inside e.g. a <pre><code> block) into literal
        // `\"` / `\n` in the rendered response (#454) — render it plainly.
        formattedValue = `\n${escapeCommentHeading((value as TaskCommentLike).comment)}`;
      } else if (typeof value === 'object' && value !== null) {
        formattedValue = stringifyForDisplay(value);
      } else {
        formattedValue = String(toDisplayValue(key, value));
      }
      return `**${key}:** ${formattedValue}`;
    })
    .join('\n') + '\n\n';
}

/**
 * Format response as MCP content array
 * Direct replacement for AORP formatting
 */
export function formatMcpResponse(response: SimpleResponse): Array<{ type: 'text'; text: string }> {
  return [{
    type: 'text' as const,
    text: response.content,
  }];
}

// Note: ResponseData and DataItem are exported from types/index.ts