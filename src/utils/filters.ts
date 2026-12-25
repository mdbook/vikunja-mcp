/**
 * Zod-based filter validation and parsing system
 * Replaces the complex custom tokenizer/parser with secure Zod schemas
 */

import { z } from 'zod';
import type {
  FilterCondition,
  FilterExpression,
  FilterField,
  FilterGroup,
  FilterOperator,
  FilterValidationResult,
  FilterValidationConfig,
  LogicalOperator,
  ParseResult,
  ParseError,
} from '../types/filters';
import { toVikunjaPercent } from './percent';

/**
 * Security constants
 */
const MAX_FILTER_LENGTH = 1000;
const MAX_VALUE_LENGTH = 200;
const ALLOWED_CHARS = /^[\t\n\r\u0020-\u007D\u00C0-\u017F\u4E00-\u9FFF]*$/;

/** Fields accepted by the simple single-condition filter helper */
const SIMPLE_FILTER_FIELDS = new Set([
  'id', 'title', 'description', 'done', 'priority', 'due_date', 'dueDate',
  'created', 'updated', 'project_id', 'projectId', 'labels', 'assignees',
  'percent_done', 'reminder_dates', 'start_date', 'end_date', 'done_at',
]);

/** Operators accepted by the simple single-condition filter helper */
const SIMPLE_FILTER_OPERATORS = new Set([
  '=', '!=', '>', '>=', '<', '<=', 'like', 'LIKE', 'in', 'not in',
]);

/**
 * Simple single-condition filter used by legacy helpers and tests.
 */
export interface SimpleFilter {
  field: string;
  operator: '=' | '!=' | '>' | '<' | '>=' | '<=' | 'like' | 'in' | 'not in';
  value: unknown;
}

/**
 * Pre-compiled optimized regex patterns for performance and security
 * Using atomic groups, possessive quantifiers, and non-backtracking patterns to prevent ReDoS
 */
const DATE_PATTERNS = {
  // Combined pattern with atomic groups to prevent backtracking
  QUICK_DATE_CHECK: /^(?:(?:\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2})?)|now(?:[+-]\d{1,4}[smhdwMy])?|now\/[smhdwMy])$/,

  // Individual optimized patterns for specific validation
  ISO_DATE: /^\d{4}-\d{2}-\d{2}$/,
  ISO_DATETIME: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/,
  NOW_LITERAL: /^now$/,
  RELATIVE_DATE: /^now([+-]\d{1,4}[smhdwMy])$/,
  PERIOD_DATE: /^now\/([smhdwMy])$/,

  // Fast rejection patterns - optimized for performance
  SECURITY_REJECTION: [
    /\s/,                           // Any spaces
    /now\+\d+day/,                  // "day" instead of "d"
    /now\/day/,                     // "day" instead of "d"
    /\d{4}\/\d{1}\/\d{1}/,          // Missing leading zeros in YYYY/M/D
    /\d{1}-\d{2}-\d{4}/,            // Wrong order D-MM-YYYY
    /now\+\d+\.\d+[a-z]/,           // Decimal numbers
    /now\+\+/,                      // Double operator
    /now\+-/,                       // Conflicting operators
  ],
} as const;

// Repeated character check for DoS prevention - optimized pattern
const REPEATED_CHAR_PATTERN = /(.)\1{20,}/;

/**
 * Zod schemas for validation
 */
const FilterFieldSchema = z.enum([
  'done', 'priority', 'percentDone', 'dueDate', 'assignees',
  'labels', 'created', 'updated', 'title', 'description'
]);

const FilterOperatorSchema = z.enum([
  '=', '!=', '>', '>=', '<', '<=', 'like', 'LIKE', 'in', 'not in'
]);

const LogicalOperatorSchema = z.enum(['&&', '||']);

const FilterValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string()),
  z.array(z.number())
]);

const FilterConditionSchema = z.object({
  field: FilterFieldSchema,
  operator: FilterOperatorSchema,
  value: FilterValueSchema,
}).strict();

const FilterGroupSchema = z.object({
  conditions: z.array(FilterConditionSchema).min(1, 'Group must contain at least one condition'),
  operator: LogicalOperatorSchema.default('&&'),
}).strict();

const FilterExpressionSchema = z.object({
  groups: z.array(FilterGroupSchema).min(1, 'Expression must contain at least one group'),
  operator: LogicalOperatorSchema.optional(),
}).strict();

/**
 * Security validation functions
 */
export const SecurityValidator = {
  /**
   * Validates input string contains only allowed characters
   */
  validateAllowedChars(input: string): boolean {
    return ALLOWED_CHARS.test(input);
  },

  /**
   * Validates filter string length
   */
  validateLength(input: string): { isValid: boolean; error?: string } {
    if (input.length > MAX_FILTER_LENGTH) {
      return {
        isValid: false,
        error: `Filter string too long. Maximum length is ${MAX_FILTER_LENGTH} characters, got ${input.length}`
      };
    }
    return { isValid: true };
  },

  /**
   * Validates individual value length and safety
   */
  validateValue(value: string): { isValid: boolean; error?: string } {
    if (value.length > MAX_VALUE_LENGTH) {
      return {
        isValid: false,
        error: `Value too long. Maximum length is ${MAX_VALUE_LENGTH} characters`
      };
    }
    return { isValid: true };
  },

  /**
   * Validates filter field names for simple filters
   */
  validateField(field: string): boolean {
    return SIMPLE_FILTER_FIELDS.has(field);
  },

  /**
   * Validates filter operators for simple filters
   */
  validateOperator(operator: string): boolean {
    return SIMPLE_FILTER_OPERATORS.has(operator);
  }
};

/**
 * Parse state for tracking position during parsing
 */
interface ParseState {
  input: string;
  position: number;
  length: number;
}

/**
 * Create parse error with context
 */
function createParseError(message: string, state: ParseState, contextLength = 20): ParseError {
  const start = Math.max(0, state.position - contextLength);
  const end = Math.min(state.length, state.position + contextLength);
  const prefix = start > 0 ? '...' : '';
  const suffix = end < state.length ? '...' : '';
  const context = state.input.substring(start, end);
  const markerPosition = state.position - start + prefix.length;
  const marker = ' '.repeat(markerPosition) + '^';

  return {
    message,
    position: state.position,
    context: `${prefix}${context}${suffix}\n${marker}`
  };
}

/**
 * Skip whitespace in input
 */
function skipWhitespace(state: ParseState): void {
  while (state.position < state.length && state.input[state.position] !== undefined) {
    const char = state.input[state.position];
    if (char && /\s/.test(char)) {
      state.position++;
    } else {
      break;
    }
  }
}

/**
 * Parse quoted string value
 */
function parseQuotedString(state: ParseState): string | null {
  const quote = state.input[state.position];
  if (state.position >= state.length || (quote !== '"' && quote !== "'")) {
    return null;
  }

  state.position++; // Skip opening quote

  let value = '';
  while (state.position < state.length && state.input[state.position] !== quote) {
    const char = state.input[state.position];

    // Handle escaped quotes
    if (char === '\\' && state.position + 1 < state.length && state.input[state.position + 1] === quote) {
      value += quote;
      state.position += 2;
    } else if (char !== undefined) {
      value += char;
      state.position++;
    }

    // Prevent extremely long quoted values
    if (value.length > MAX_VALUE_LENGTH) {
      return null;
    }
  }

  if (state.position >= state.length) {
    return null; // Unclosed quote
  }

  state.position++; // Skip closing quote
  return value;
}

/**
 * Parse unquoted value
 */
function parseUnquotedValue(state: ParseState): string | null {
  const start = state.position;

  while (
    state.position < state.length &&
    state.input[state.position] !== undefined
  ) {
    const char = state.input[state.position];
    if (char && /[^\s(),=!<>&|]/.test(char)) {
      state.position++;
    } else {
      break;
    }
  }

  if (start === state.position) {
    return null;
  }

  return state.input.substring(start, state.position);
}

/**
 * Parse a value (quoted or unquoted)
 */
function parseValue(state: ParseState): string | null {
  const quoted = parseQuotedString(state);
  if (quoted !== null) {
    return quoted;
  }

  return parseUnquotedValue(state);
}

/**
 * Parse operator token
 */
function parseOperator(state: ParseState): FilterOperator | null {
  const operators = ['>=', '<=', '!=', '>', '<', '=', 'like', 'in', 'not in'];
  for (const op of operators.sort((a, b) => b.length - a.length)) {
    const substr = state.input.substring(state.position, state.position + op.length);
    if (substr.toLowerCase() === op.toLowerCase()) {
      state.position += op.length;
      // Preserve original case
      return substr as FilterOperator;
    }
  }

  return null;
}

/** Vikunja's own spelling of the fields this server names differently. */
const VIKUNJA_FIELD_NAMES: Partial<Record<FilterField, string>> = {
  dueDate: 'due_date',
  percentDone: 'percent_done',
};

/** Accept Vikunja's spelling (`due_date`) as well as ours (`dueDate`). */
export function normalizeFilterField(field: string): string {
  const match = Object.entries(VIKUNJA_FIELD_NAMES).find(([, name]) => name === field);
  return match ? match[0] : field;
}

/**
 * Parse field name
 */
function parseField(state: ParseState): FilterField | null {
  const fields = ['done', 'priority', 'percentDone', 'dueDate', 'assignees',
                  'labels', 'created', 'updated', 'title', 'description',
                  ...Object.values(VIKUNJA_FIELD_NAMES)];

  for (const field of fields) {
    const substr = state.input.substring(state.position, state.position + field.length);
    if (substr === field &&
        (state.position + field.length >= state.length ||
         /[\s=!<>]/.test(state.input[state.position + field.length] || ''))) {
      state.position += field.length;
      return normalizeFilterField(field) as FilterField;
    }
  }

  return null;
}

/**
 * Parse logical operator
 */
function parseLogicalOperator(state: ParseState): LogicalOperator | null {
  if (state.input.substring(state.position, state.position + 2) === '&&') {
    state.position += 2;
    return '&&';
  }
  if (state.input.substring(state.position, state.position + 2) === '||') {
    state.position += 2;
    return '||';
  }
  return null;
}

/**
 * Parse comma-separated values for IN/NOT IN operators
 */
function parseArrayValues(state: ParseState): string[] | null {
  const values: string[] = [];

  const firstValue = parseValue(state);
  if (firstValue === null) {
    return null;
  }
  values.push(firstValue);

  while (state.position < state.length) {
    skipWhitespace(state);

    if (state.position >= state.length || state.input[state.position] !== ',') {
      break;
    }

    state.position++; // Skip comma
    skipWhitespace(state);

    const nextValue = parseValue(state);
    if (nextValue === null) {
      return null;
    }
    values.push(nextValue);
  }

  return values;
}

/**
 * Convert string value to appropriate type based on field
 */
function convertValue(value: string, field: FilterField, operator: FilterOperator): string | number | boolean | string[] {
  if (operator === 'in' || operator === 'not in') {
    return value.split(',').map(v => v.trim());
  }

  const fieldType = {
    done: 'boolean',
    priority: 'number',
    percentDone: 'number',
    dueDate: 'date',
    assignees: 'array',
    labels: 'array',
    created: 'date',
    updated: 'date',
    title: 'string',
    description: 'string',
  }[field];

  if (fieldType === 'boolean') {
    return value === 'true';
  } else if (fieldType === 'number') {
    const num = Number(value);
    if (isNaN(num)) {
      throw new Error(`Invalid number: ${value}`);
    }
    return num;
  }

  return value;
}

/**
 * Parse a single condition
 */
function parseCondition(state: ParseState): FilterCondition | null {
  const field = parseField(state);
  if (field === null) {
    return null;
  }

  skipWhitespace(state);
  const operator = parseOperator(state);
  if (operator === null) {
    throw new Error('Expected operator');
  }

  skipWhitespace(state);
  let rawValue: string | string[];

  if (operator === 'in' || operator === 'not in') {
    const values = parseArrayValues(state);
    if (values === null) {
      throw new Error('Expected value(s) for IN/NOT IN operator');
    }
    rawValue = values.join(',');
  } else {
    const value = parseValue(state);
    if (value === null) {
      throw new Error('Expected value');
    }
    rawValue = value;
  }

  // Vikunja compares usernames, so an id would silently match nobody
  const userId = field === 'assignees' && rawValue.split(',').find(name => /^\s*\d+\s*$/.test(name));
  if (userId) {
    throw new Error(`Assignee filters take usernames, not user ids (got ${userId.trim()})`);
  }

  try {
    const convertedValue = convertValue(rawValue, field, operator);
    return { field, operator, value: convertedValue };
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : 'Invalid value');
  }
}

const MIXED_OPERATORS_ERROR =
  'Cannot mix && and || without brackets. Group them, for example: (a && b) || c';

/**
 * Parse a group (conditions optionally in parentheses)
 */
function parseGroup(state: ParseState): FilterGroup {
  const conditions: FilterCondition[] = [];
  let operator: LogicalOperator = '&&';
  let hasParens = false;

  skipWhitespace(state);

  if (state.position < state.length && state.input[state.position] === '(') {
    hasParens = true;
    state.position++; // Skip opening parenthesis
    skipWhitespace(state);
  }

  // Parse first condition
  const firstCondition = parseCondition(state);
  if (firstCondition === null) {
    throw new Error('Expected condition');
  }
  conditions.push(firstCondition);

  skipWhitespace(state);

  // Parse additional conditions with logical operators
  while (state.position < state.length) {
    // Check for closing parenthesis
    if (hasParens && state.position < state.length && state.input[state.position] === ')') {
      state.position++;
      break;
    }

    // Check for logical operator
    const logicalOp = parseLogicalOperator(state);
    if (logicalOp === null) {
      break;
    }

    if (conditions.length > 1 && logicalOp !== operator) {
      throw new Error(MIXED_OPERATORS_ERROR);
    }
    operator = logicalOp;
    skipWhitespace(state);

    // Parse next condition
    const nextCondition = parseCondition(state);
    if (nextCondition === null) {
      throw new Error('Expected condition after logical operator');
    }
    conditions.push(nextCondition);

    skipWhitespace(state);
  }

  // If we had parentheses but didn't find closing one, it's an error
  if (hasParens && state.position <= state.length && state.input[state.position - 1] !== ')') {
    throw new Error('Expected closing parenthesis');
  }

  return { conditions, operator };
}

/**
 * Parse complete filter expression
 */
function parseExpression(state: ParseState): FilterExpression {
  const groups: FilterGroup[] = [];
  let groupOperator: LogicalOperator | undefined;

  // Parse first group
  const firstGroup = parseGroup(state);
  groups.push(firstGroup);

  skipWhitespace(state);

  // Parse additional groups with logical operators
  while (state.position < state.length) {
    const logicalOp = parseLogicalOperator(state);
    if (logicalOp === null) {
      break;
    }

    if (groupOperator && logicalOp !== groupOperator) {
      throw new Error(MIXED_OPERATORS_ERROR);
    }
    groupOperator = logicalOp;

    skipWhitespace(state);
    const hasParens = state.input[state.position] === '(';
    const nextGroup = parseGroup(state);
    // `(a || b) && c || d`: the tail is not a group of its own
    if (!hasParens && nextGroup.conditions.length > 1 && nextGroup.operator !== groupOperator) {
      throw new Error(MIXED_OPERATORS_ERROR);
    }
    groups.push(nextGroup);

    skipWhitespace(state);
  }

  const expression = groupOperator
    ? { groups, operator: groupOperator } as FilterExpression
    : { groups } as FilterExpression;

  return expression;
}

/**
 * Main filter string parsing function
 * Replaces the complex tokenizer/parser system with Zod validation
 */
export function parseFilterString(filterStr: string): ParseResult {
  // Input validation
  if (typeof filterStr !== 'string') {
    return {
      expression: null,
      error: {
        message: 'Filter input must be a string',
        position: 0,
      },
    };
  }

  if (!filterStr || filterStr.trim().length === 0) {
    return {
      expression: null,
      error: {
        message: 'Filter string cannot be empty',
        position: 0,
      },
    };
  }

  // Security validation
  if (!SecurityValidator.validateAllowedChars(filterStr)) {
    return {
      expression: null,
      error: {
        message: 'Filter string contains invalid characters',
        position: 0,
        context: 'Only alphanumeric characters, common punctuation, and international characters are allowed'
      },
    };
  }

  const lengthValidation = SecurityValidator.validateLength(filterStr);
  if (!lengthValidation.isValid) {
    return {
      expression: null,
      error: {
        message: lengthValidation.error || 'Filter string too long',
        position: 0,
      },
    };
  }

  // Parse the filter string
  const state: ParseState = {
    input: filterStr.trim(),
    position: 0,
    length: filterStr.trim().length
  };

  try {
    const expression = parseExpression(state);

    // Check if we consumed the entire input
    skipWhitespace(state);
    if (state.position < state.length) {
      const remainingChar = state.input[state.position];
      // Handle specific cases that should return "Invalid filter syntax"
      if (remainingChar === '&' || remainingChar === '|' || remainingChar === '!' ||
          remainingChar === '(' || remainingChar === ')') {
        return {
          expression: null,
          error: {
            message: 'Invalid filter syntax',
            position: state.position,
            context: state.input.substring(state.position, Math.min(state.position + 40, state.length))
          }
        };
      }

      return {
        expression: null,
        error: createParseError(`Unexpected token: ${state.input.substring(state.position, Math.min(state.position + 20, state.length))}`, state)
      };
    }

    // Validate with Zod schema
    const validationResult = FilterExpressionSchema.safeParse(expression);
    if (!validationResult.success) {
      return {
        expression: null,
        error: {
          message: 'Invalid filter structure',
          position: 0,
          context: validationResult.error.issues.map(e => e.message).join(', ')
        }
      };
    }

    return { expression: validationResult.data as FilterExpression };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Parse error';

    // Handle specific parsing errors that should return "Invalid filter syntax"
    if (message.includes('Expected value') || message.includes('Unclosed quote')) {
      return {
        expression: null,
        error: {
          message: 'Invalid filter syntax',
          position: state.position,
          context: state.input.substring(Math.max(0, state.position - 20), Math.min(state.position + 20, state.length))
        }
      };
    }

    return {
      expression: null,
      error: createParseError(message, state)
    };
  }
}

/**
 * Enhanced validation with field type checking and value validation
 */
function validateFieldTypeAndValue(field: FilterField, operator: FilterOperator, value: unknown): string[] {
  const errors: string[] = [];
  const fieldType = {
    done: 'boolean',
    priority: 'number',
    percentDone: 'number',
    dueDate: 'date',
    assignees: 'array',
    labels: 'array',
    created: 'date',
    updated: 'date',
    title: 'string',
    description: 'string',
  }[field];

  // Basic field validation
  if (!Object.keys({
    done: 'boolean',
    priority: 'number',
    percentDone: 'number',
    dueDate: 'date',
    assignees: 'array',
    labels: 'array',
    created: 'date',
    updated: 'date',
    title: 'string',
    description: 'string',
  }).includes(field)) {
    return ['Invalid field name'];
  }

  // Operator validation for field types
  if (fieldType === 'boolean' && !['=', '!='].includes(operator)) {
    errors.push(`Invalid operator '${operator}' for boolean field '${field}'. Only = and != are allowed.`);
  }

  if (fieldType === 'array' && !['=', '!=', 'in', 'not in'].includes(operator)) {
    errors.push(`Invalid operator '${operator}' for array field '${field}'. Only =, !=, in, and not in are allowed.`);
  }

  // Value type validation
  if (fieldType === 'boolean') {
    if (typeof value === 'string' && (value === 'true' || value === 'false')) {
      // String boolean values are acceptable
    } else if (typeof value !== 'boolean') {
      errors.push(`Field "${field}" requires a boolean value`);
    }
  }

  if (fieldType === 'number' && (typeof value !== 'number' || isNaN(Number(value)))) {
    errors.push(`Field "${field}" requires a numeric value`);
  }

  if (fieldType === 'array' && !Array.isArray(value) && typeof value !== 'string') {
    errors.push(`Field "${field}" requires an array or comma-separated string`);
  }

  // Date validation (optimized for performance and security)
  if (fieldType === 'date' && typeof value === 'string') {
    // Security check: reject extremely long values that could cause DoS
    if (value.length > 50) {
      errors.push(`Field "${field}" requires a valid date value`);
      return errors;
    }

    // Fast security check: prevent repeated characters that could indicate attacks
    if (REPEATED_CHAR_PATTERN.test(value)) {
      errors.push(`Field "${field}" requires a valid date value`);
      return errors;
    }

    // Fast rejection: check against known invalid patterns first (optimized)
    for (const pattern of DATE_PATTERNS.SECURITY_REJECTION) {
      if (pattern.test(value)) {
        errors.push(`Field "${field}" requires a valid date value`);
        return errors;
      }
    }

    // Quick validation: use combined pattern for fast acceptance (prevents backtracking)
    if (!DATE_PATTERNS.QUICK_DATE_CHECK.test(value)) {
      errors.push(`Field "${field}" requires a valid date value`);
      return errors;
    }

    // Specific validation: only run additional checks if needed
    // This minimizes regex operations for common cases
    if (DATE_PATTERNS.ISO_DATE.test(value)) {
      // Validate actual calendar date only for ISO date format
      const dateMatch = value.match(DATE_PATTERNS.ISO_DATE);
      if (dateMatch) {
        const [yearStr, monthStr, dayStr] = dateMatch[0].split('-');
        if (!yearStr || !monthStr || !dayStr) {
          errors.push(`Field "${field}" requires a valid date in YYYY-MM-DD format`);
          return errors;
        }

        const year = parseInt(yearStr, 10);
        const month = parseInt(monthStr, 10);
        const day = parseInt(dayStr, 10);

        const date = new Date(year, month - 1, day);

        // Check if the date is valid (month and day within bounds)
        if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
          errors.push(`Field "${field}" requires a valid date value`);
          return errors;
        }
      }
    }
    // No additional validation needed for other formats - they were validated by QUICK_DATE_CHECK
  }

  return errors;
}

/**
 * Validate a filter condition using enhanced validation
 */
export function validateCondition(condition: FilterCondition): string[] {
  // Check if condition has valid structure first
  const result = FilterConditionSchema.safeParse(condition);
  if (!result.success) {
    const errors = result.error.issues.map(e => e.message);

    // Convert Zod enum error to more user-friendly message
    if (result.error.issues.some(issue => issue.code === 'invalid_value')) {
      return ['Invalid field name'];
    }

    return errors;
  }

  const { field, operator, value } = condition;

  // Enhanced field and value validation
  const fieldValidationErrors = validateFieldTypeAndValue(field, operator, value);

  return fieldValidationErrors;
}

/**
 * Validate filter expression using Zod
 */
export function validateFilterExpression(
  expression: FilterExpression,
  config: FilterValidationConfig = {},
): FilterValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  // Zod schema validation
  const schemaResult = FilterExpressionSchema.safeParse(expression);
  if (!schemaResult.success) {
    errors.push(...schemaResult.error.issues.map(e => e.message));
  }

  // Custom validation
  if (Array.isArray(expression.groups)) {
    expression.groups.forEach((group, groupIndex) => {
      if (!group.conditions || group.conditions.length === 0) {
        errors.push(`Group ${groupIndex + 1} must contain at least one condition`);
      }

      group.conditions.forEach((condition, conditionIndex) => {
        const conditionErrors = validateCondition(condition);
        conditionErrors.forEach(errorMessage => {
          errors.push(`Group ${groupIndex + 1}, Condition ${conditionIndex + 1}: ${errorMessage}`);
        });
      });
    });

    // Performance warnings
    const totalConditions = expression.groups.reduce(
      (sum, group) => sum + group.conditions.length,
      0,
    );

    const threshold = config.performanceWarningThreshold ?? 10;
    if (totalConditions > threshold) {
      warnings.push(
        `Complex filters with many conditions (${totalConditions}) may impact performance`,
      );
    }
  }

  const result: FilterValidationResult = {
    valid: errors.length === 0,
    errors,
  };

  if (warnings.length > 0) {
    result.warnings = warnings;
  }

  return result;
}

/**
 * Convert condition to string representation
 */
export function conditionToString(condition: FilterCondition): string {
  const { field, operator, value } = condition;

  let valueStr: string;
  if (Array.isArray(value)) {
    valueStr = value.join(', ');
  } else if (typeof value === 'string' && operator === 'like') {
    valueStr = `"${value}"`;
  } else if (typeof value === 'boolean') {
    valueStr = value.toString();
  } else {
    valueStr = String(value);
  }

  if (operator === 'in' || operator === 'not in') {
    return `${field} ${operator} ${valueStr}`;
  }

  return `${field} ${operator} ${valueStr}`;
}

/**
 * Convert group to string representation
 */
export function groupToString(group: FilterGroup): string {
  const conditions = group.conditions.map(conditionToString);
  return conditions.length > 1
    ? `(${conditions.join(` ${group.operator} `)})`
    : conditions[0] || '';
}

/**
 * Convert expression to string representation
 */
export function expressionToString(expression: FilterExpression): string {
  const groups = expression.groups.map(groupToString);
  const operator = expression.operator || '&&';
  return groups.join(` ${operator} `);
}

/** Quote a value for Vikunja unless every character in it is safe to leave bare. */
function quoteUnless(safe: RegExp, value: string): string {
  return safe.test(value) ? value : `"${value.replace(/"/g, '\\"')}"`;
}

function conditionToVikunja({ field, operator, value }: FilterCondition): string {
  const toServerValue = (v: string | number | boolean): string =>
    String(field === 'percentDone' ? toVikunjaPercent(Number(v)) : v);
  const valueStr = Array.isArray(value)
    ? quoteUnless(/^[^&|()"']*$/, value.map(toServerValue).join(', '))
    : quoteUnless(/^[\w.:+/%-]+$/, toServerValue(value));
  return `${VIKUNJA_FIELD_NAMES[field] ?? field} ${operator.toLowerCase()} ${valueStr}`;
}

/** True when a field has another name (or unit) in Vikunja, so the filter must be rewritten. */
export function needsVikunjaNames(expression: FilterExpression): boolean {
  return expression.groups.some((group) =>
    group.conditions.some((condition) => condition.field in VIKUNJA_FIELD_NAMES),
  );
}

/**
 * Serialise an expression for Vikunja's `filter` query parameter: its field names, and
 * percent_done as 0-1. expressionToString keeps the spelling this server's callers use.
 */
export function toVikunjaFilter(expression: FilterExpression): string {
  return expression.groups
    .map((group) => {
      const conditions = group.conditions.map(conditionToVikunja).join(` ${group.operator} `);
      return expression.groups.length > 1 && group.conditions.length > 1
        ? `(${conditions})`
        : conditions;
    })
    .join(` ${expression.operator || '&&'} `);
}

/**
 * Filter builder class for fluent construction
 */
export class FilterBuilder {
  private expression: FilterExpression;
  private currentGroup: FilterGroup;

  constructor() {
    this.currentGroup = {
      conditions: [],
      operator: '&&',
    };
    this.expression = {
      groups: [this.currentGroup],
    };
  }

  where(field: FilterField, operator: FilterOperator, value: unknown): FilterBuilder {
    this.currentGroup.conditions.push({
      field,
      operator,
      value: value as string | number | boolean | string[] | number[],
    });
    return this;
  }

  and(): FilterBuilder {
    this.currentGroup.operator = '&&';
    return this;
  }

  or(): FilterBuilder {
    this.currentGroup.operator = '||';
    return this;
  }

  group(operator: LogicalOperator = '&&'): FilterBuilder {
    this.currentGroup = {
      conditions: [],
      operator,
    };
    this.expression.groups.push(this.currentGroup);
    return this;
  }

  groupOperator(operator: LogicalOperator): FilterBuilder {
    this.expression.operator = operator;
    return this;
  }

  build(): FilterExpression {
    this.expression.groups = this.expression.groups.filter((g) => g.conditions.length > 0);
    return this.expression;
  }

  toString(): string {
    return expressionToString(this.build());
  }

  validate(config?: FilterValidationConfig): FilterValidationResult {
    return validateFilterExpression(this.build(), config);
  }
}

/**
 * Parse a simple single-condition filter ("field operator value").
 * Returns null when the input is empty, too long, or not a valid simple expression.
 */
export function parseSimpleFilter(filterStr: string): SimpleFilter | null {
  if (typeof filterStr !== 'string' || filterStr.length === 0 || filterStr.length > 200) {
    return null;
  }

  const match = filterStr.match(/^(\w+)\s*(=|!=|>=|<=|>|<|like|in|not in)\s*(.+)$/i);
  if (!match) {
    return null;
  }

  const field = match[1];
  const operator = match[2];
  const valueStr = match[3];

  if (
    !field ||
    !operator ||
    !valueStr ||
    !SIMPLE_FILTER_FIELDS.has(field) ||
    !SIMPLE_FILTER_OPERATORS.has(operator)
  ) {
    return null;
  }

  let value: unknown;
  try {
    value = JSON.parse(valueStr);
  } catch {
    value = valueStr;
  }

  return {
    field,
    operator: operator.toLowerCase() === 'like' ? 'like' : (operator as SimpleFilter['operator']),
    value,
  };
}

type TaskLike = Record<string, unknown>;

function getTaskPropertyValue(
  task: TaskLike,
  field: string,
): string | number | boolean | string[] | number[] | null | undefined {
  const value = task[field];

  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value === null ||
    value === undefined
  ) {
    return value;
  }

  if (Array.isArray(value)) {
    if (value.every((item): item is string => typeof item === 'string')) {
      return value;
    }
    if (value.every((item): item is number => typeof item === 'number')) {
      return value;
    }
  }

  return undefined;
}

function compareScalarValues(
  taskValue: string | number | boolean | string[] | number[] | null | undefined,
  filterValue: unknown,
  operator: '>' | '>=' | '<' | '<=',
): boolean {
  if (Array.isArray(taskValue)) {
    return false;
  }
  if (typeof taskValue === 'number' && typeof filterValue === 'number') {
    switch (operator) {
      case '>': return taskValue > filterValue;
      case '>=': return taskValue >= filterValue;
      case '<': return taskValue < filterValue;
      case '<=': return taskValue <= filterValue;
    }
  }

  if (typeof taskValue === 'string' && (typeof filterValue === 'string' || typeof filterValue === 'number')) {
    const taskTime = Date.parse(taskValue);
    const filterTime = Date.parse(String(filterValue));
    if (!Number.isNaN(taskTime) && !Number.isNaN(filterTime)) {
      switch (operator) {
        case '>': return taskTime > filterTime;
        case '>=': return taskTime >= filterTime;
        case '<': return taskTime < filterTime;
        case '<=': return taskTime <= filterTime;
      }
    }
  }

  return false;
}

/**
 * Apply a simple filter to an in-memory task list.
 */
export function applyClientSideFilter<T extends TaskLike>(
  tasks: T[],
  filter: SimpleFilter | null,
): T[] {
  if (!filter) {
    return tasks;
  }

  return tasks.filter((task) => {
    const taskValue = getTaskPropertyValue(task, filter.field);
    const filterValue = filter.value;

    switch (filter.operator) {
      case '=':
        return taskValue === filterValue;
      case '!=':
        return taskValue !== filterValue;
      case '>':
        return compareScalarValues(taskValue, filterValue, '>');
      case '>=':
        return compareScalarValues(taskValue, filterValue, '>=');
      case '<':
        return compareScalarValues(taskValue, filterValue, '<');
      case '<=':
        return compareScalarValues(taskValue, filterValue, '<=');
      case 'like':
        return (
          typeof taskValue === 'string' &&
          typeof filterValue === 'string' &&
          taskValue.toLowerCase().includes(filterValue.toLowerCase())
        );
      case 'in':
        if (!Array.isArray(filterValue)) {
          return false;
        }
        if (Array.isArray(taskValue)) {
          return filterValue.some((value) => taskValue.includes(value as never));
        }
        return filterValue.includes(taskValue);
      case 'not in':
        if (!Array.isArray(filterValue)) {
          return true;
        }
        if (Array.isArray(taskValue)) {
          return !filterValue.some((value) => taskValue.includes(value as never));
        }
        return !filterValue.includes(taskValue);
      default:
        return true;
    }
  });
}
