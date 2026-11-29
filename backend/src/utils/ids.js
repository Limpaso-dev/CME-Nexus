const OBJECT_ID_PATTERN = /^[a-f0-9]{24}$/i;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Record IDs are either legacy MongoDB ObjectIds (24 hex characters, kept on
 * rows migrated from MongoDB) or UUIDs (rows created in PostgreSQL).
 */
export const isValidId = (value) =>
  typeof value === "string" && (OBJECT_ID_PATTERN.test(value) || UUID_PATTERN.test(value));
