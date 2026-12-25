/**
 * Reminder operations for tasks
 */

import type { Task, VikunjaClient } from 'node-vikunja';
import type { TaskReminder } from '../../types';
import { MCPError, ErrorCode } from '../../types';
import { getClientFromContext } from '../../client';
import { validateId, validateDateString } from './validation';
import { formatAorpAsMarkdown, createAorpFromData } from '../../utils/response-factory';

/** node-vikunja types this field as `reminder_date`; the API sends and reads `reminder`. */
function remindersOf(task: Task): TaskReminder[] {
  return (task.reminders ?? []) as unknown as TaskReminder[];
}

/** Vikunja may return the same moment in another timezone, so compare whole seconds. */
function toSeconds(date: string): number {
  return Math.floor(Date.parse(date) / 1000);
}

function describeReminder(reminder: TaskReminder): string {
  return reminder.relative_to
    ? `${reminder.reminder} (${reminder.relative_period ?? 0}s from ${reminder.relative_to})`
    : reminder.reminder;
}

function describeReminders(reminders: TaskReminder[]): string {
  return reminders.length > 0 ? reminders.map(describeReminder).join(', ') : 'none';
}

/**
 * Write the full reminder list, then read the task back and check it was stored.
 */
async function saveReminders(
  client: VikunjaClient,
  taskId: number,
  currentTask: Task,
  reminders: TaskReminder[],
): Promise<TaskReminder[]> {
  await client.tasks.updateTask(taskId, {
    ...currentTask,
    reminders: reminders as unknown as NonNullable<Task['reminders']>,
  });

  const saved = remindersOf(await client.tasks.getTask(taskId));
  const expectedTimes = new Set(reminders.map((r) => toSeconds(r.reminder)));
  const savedTimes = new Set(saved.map((r) => toSeconds(r.reminder)));
  if (
    expectedTimes.size !== savedTimes.size ||
    [...expectedTimes].some((time) => !savedTimes.has(time))
  ) {
    throw new MCPError(
      ErrorCode.API_ERROR,
      `Vikunja did not store the reminders of task ${taskId} as sent. ` +
        `Expected: ${describeReminders(reminders)}. Task now has: ${describeReminders(saved)}`,
    );
  }
  return saved;
}

function reminderResponse(
  operation: string,
  message: string,
): { content: Array<{ type: 'text'; text: string }> } {
  return {
    content: [
      {
        type: 'text' as const,
        text: formatAorpAsMarkdown(createAorpFromData(operation, message)),
      },
    ],
  };
}

/**
 * Add a reminder to a task
 */
export async function addReminder(args: {
  id?: number;
  reminderDate?: string;
}): Promise<{ content: Array<{ type: 'text'; text: string }> }> {
  try {
    if (!args.id) {
      throw new MCPError(
        ErrorCode.VALIDATION_ERROR,
        'Task id is required for add-reminder operation',
      );
    }
    validateId(args.id, 'id');

    if (!args.reminderDate) {
      throw new MCPError(
        ErrorCode.VALIDATION_ERROR,
        'reminderDate is required for add-reminder operation',
      );
    }
    validateDateString(args.reminderDate, 'reminderDate');
    const reminderDate = args.reminderDate;

    const client = await getClientFromContext();
    const currentTask = await client.tasks.getTask(args.id);
    const existing = remindersOf(currentTask);

    // Vikunja keeps one reminder per moment. Sending a second one could replace a
    // relative reminder with a fixed one, so an existing date is left alone.
    if (existing.some((r) => toSeconds(r.reminder) === toSeconds(reminderDate))) {
      return reminderResponse(
        'add-reminder',
        `Task already has a reminder for ${reminderDate}. Reminders: ${describeReminders(existing)}`,
      );
    }

    const saved = await saveReminders(client, args.id, currentTask, [
      ...existing,
      { reminder: reminderDate },
    ]);

    return reminderResponse(
      'add-reminder',
      `Reminder added successfully for ${reminderDate}. Reminders: ${describeReminders(saved)}`,
    );
  } catch (error) {
    if (error instanceof MCPError) {
      throw error;
    }
    throw new MCPError(
      ErrorCode.API_ERROR,
      `Failed to add reminder: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Remove a reminder from a task, by date. Vikunja does not return reminder ids;
 * reminderId is still accepted for servers that do.
 */
export async function removeReminder(args: {
  id?: number;
  reminderId?: number;
  reminderDate?: string;
}): Promise<{ content: Array<{ type: 'text'; text: string }> }> {
  try {
    if (!args.id) {
      throw new MCPError(
        ErrorCode.VALIDATION_ERROR,
        'Task id is required for remove-reminder operation',
      );
    }
    validateId(args.id, 'id');

    const { reminderDate, reminderId } = args;
    if (reminderDate) {
      validateDateString(reminderDate, 'reminderDate');
    } else if (reminderId) {
      validateId(reminderId, 'reminderId');
    } else {
      throw new MCPError(
        ErrorCode.VALIDATION_ERROR,
        'reminderDate is required for remove-reminder operation (list-reminders shows the dates)',
      );
    }

    const client = await getClientFromContext();
    const currentTask = await client.tasks.getTask(args.id);
    const existing = remindersOf(currentTask);

    if (existing.length === 0) {
      throw new MCPError(ErrorCode.VALIDATION_ERROR, 'Task has no reminders to remove');
    }

    const remaining = existing.filter((r) =>
      reminderDate
        ? toSeconds(r.reminder) !== toSeconds(reminderDate)
        : r.id !== reminderId,
    );

    if (remaining.length === existing.length) {
      throw new MCPError(
        ErrorCode.VALIDATION_ERROR,
        `Reminder with ${reminderDate ? `date ${reminderDate}` : `id ${reminderId}`} not found in task. ` +
          `Pass reminderDate to remove one of: ${describeReminders(existing)}`,
      );
    }

    const saved = await saveReminders(client, args.id, currentTask, remaining);

    return reminderResponse(
      'remove-reminder',
      `Reminder ${reminderDate || reminderId} removed successfully. Reminders: ${describeReminders(saved)}`,
    );
  } catch (error) {
    if (error instanceof MCPError) {
      throw error;
    }
    throw new MCPError(
      ErrorCode.API_ERROR,
      `Failed to remove reminder: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * List all reminders for a task
 */
export async function listReminders(args: {
  id?: number;
}): Promise<{ content: Array<{ type: 'text'; text: string }> }> {
  try {
    if (!args.id) {
      throw new MCPError(
        ErrorCode.VALIDATION_ERROR,
        'Task id is required for list-reminders operation',
      );
    }
    validateId(args.id, 'id');

    const client = await getClientFromContext();

    // Get task with reminders
    const task = await client.tasks.getTask(args.id);
    const reminders = remindersOf(task);

    return reminderResponse(
      'list-reminders',
      [
        `Found ${reminders.length} reminder(s) for task "${task.title}"`,
        ...reminders.map((r) => `- ${describeReminder(r)}`),
      ].join('\n'),
    );
  } catch (error) {
    if (error instanceof MCPError) {
      throw error;
    }
    throw new MCPError(
      ErrorCode.API_ERROR,
      `Failed to list reminders: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
