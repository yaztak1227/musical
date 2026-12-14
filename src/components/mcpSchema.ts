export type JsonSchema = {
  type?: string | string[];
  title?: string;
  description?: string;
  default?: unknown;
  enum?: unknown[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  additionalProperties?: boolean | JsonSchema;
  anyOf?: JsonSchema[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  pattern?: string;
  format?: string;
  [key: string]: unknown;
};

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type FieldPath = Array<string | number>;

export function fieldSchema(schema: JsonSchema): { schema: JsonSchema; nullable: boolean } {
  if (Array.isArray(schema.anyOf) && schema.anyOf.length === 2) {
    const nonNull = schema.anyOf.filter((option) => option.type !== "null");
    if (nonNull.length === 1 && schema.anyOf.some((option) => option.type === "null")) {
      return { schema: { ...schema, ...nonNull[0], anyOf: undefined }, nullable: true };
    }
  }
  if (Array.isArray(schema.type) && schema.type.length === 2 && schema.type.includes("null")) {
    return { schema: { ...schema, type: schema.type.find((type) => type !== "null") }, nullable: true };
  }
  return { schema, nullable: false };
}

export function canRenderSchema(source: JsonSchema): boolean {
  const { schema } = fieldSchema(source);
  if (schema.anyOf || schema.oneOf || schema.allOf || schema.$ref) return false;
  if (schema.enum) return true;
  switch (schema.type) {
    case "string":
    case "number":
    case "integer":
    case "boolean":
      return true;
    case "array":
      return !!schema.items && canRenderSchema(schema.items);
    case "object":
      return !!schema.properties && schema.additionalProperties !== true &&
        (schema.additionalProperties === undefined || schema.additionalProperties === false) &&
        Object.values(schema.properties).every(canRenderSchema);
    default:
      return false;
  }
}

export function initialValue(source: JsonSchema): JsonValue {
  const { schema } = fieldSchema(source);
  if (schema.default !== undefined) return structuredClone(schema.default) as JsonValue;
  if (schema.enum?.length) return structuredClone(schema.enum[0]) as JsonValue;
  switch (schema.type) {
    case "string": return "";
    case "boolean": return false;
    case "number":
    case "integer": {
      const minimum = Number.isFinite(schema.minimum) ? schema.minimum! : -Infinity;
      const maximum = Number.isFinite(schema.maximum) ? schema.maximum! : Infinity;
      return Math.min(maximum, Math.max(minimum, 0));
    }
    case "array": return [];
    case "object": return {};
    default: return null;
  }
}

export function readPath(root: JsonValue, path: FieldPath): JsonValue | undefined {
  let current: JsonValue | undefined = root;
  for (const part of path) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string | number, JsonValue>)[part];
  }
  return current;
}

export function updatePath(root: Record<string, JsonValue>, path: FieldPath, value?: JsonValue): Record<string, JsonValue> {
  if (path.length === 0) return root;
  const next = structuredClone(root);
  let current: Record<string | number, JsonValue> | JsonValue[] = next;
  for (let index = 0; index < path.length - 1; index += 1) {
    const part = path[index];
    const child = (current as Record<string | number, JsonValue>)[part];
    if (child === null || typeof child !== "object") {
      (current as Record<string | number, JsonValue>)[part] = typeof path[index + 1] === "number" ? [] : {};
    }
    current = (current as Record<string | number, JsonValue>)[part] as typeof current;
  }
  const last = path[path.length - 1];
  if (value === undefined) {
    if (Array.isArray(current) && typeof last === "number") current.splice(last, 1);
    else delete (current as Record<string | number, JsonValue>)[last];
  } else {
    (current as Record<string | number, JsonValue>)[last] = value;
  }
  return next;
}

export function parseArguments(text: string): Record<string, JsonValue> | null {
  try {
    const value: unknown = JSON.parse(text);
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, JsonValue>;
    }
  } catch {
    // The raw editor can hold an unfinished JSON document.
  }
  return null;
}

export function schemaHints(schema: JsonSchema): string[] {
  const hints: string[] = [];
  for (const key of ["minLength", "maxLength", "minimum", "maximum", "minItems", "maxItems", "format", "pattern"] as const) {
    const value = schema[key];
    if (value !== undefined) hints.push(`${key}: ${value}`);
  }
  return hints;
}
