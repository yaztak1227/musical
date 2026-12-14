import { useEffect, useRef, useState } from "react";
import type { TranslationKey } from "../i18n";
import {
  fieldSchema,
  initialValue,
  readPath,
  schemaHints,
  type FieldPath,
  type JsonSchema,
  type JsonValue,
} from "./mcpSchema";

type Translate = (key: TranslationKey, values?: Record<string, string | number>) => string;
type Change = (path: FieldPath, value?: JsonValue) => void;

function pointer(path: FieldPath) {
  return path.length ? `/${path.map((part) => String(part).replace(/~/g, "~0").replace(/\//g, "~1")).join("/")}` : "";
}

function NumberField({
  id, value, schema, invalid, onChange, onRemove,
}: {
  id: string;
  value: number | undefined;
  schema: JsonSchema;
  invalid: boolean;
  onChange: (value: number) => void;
  onRemove: () => void;
}) {
  const [draft, setDraft] = useState(value === undefined ? "" : String(value));
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setDraft(value === undefined ? "" : String(value));
  }, [value]);

  function update(text: string) {
    setDraft(text);
    if (text === "") {
      onRemove();
    } else if (/^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) {
      const number = Number(text);
      if (Number.isFinite(number)) onChange(number);
    }
  }

  return (
    <input
      id={id}
      type="number"
      inputMode={schema.type === "integer" ? "numeric" : "decimal"}
      step={schema.type === "integer" ? 1 : "any"}
      min={schema.minimum}
      max={schema.maximum}
      value={draft}
      aria-invalid={invalid}
      onFocus={() => { editing.current = true; }}
      onChange={(event) => update(event.target.value)}
      onBlur={() => {
        editing.current = false;
        if (draft !== "" && !Number.isFinite(Number(draft))) {
          setDraft(value === undefined ? "" : String(value));
        }
      }}
    />
  );
}

function SchemaField({
  name, source, path, root, required, onChange, issues, t,
}: {
  name: string;
  source: JsonSchema;
  path: FieldPath;
  root: Record<string, JsonValue>;
  required: boolean;
  onChange: Change;
  issues: Record<string, string[]>;
  t: Translate;
}) {
  const { schema, nullable } = fieldSchema(source);
  const value = readPath(root, path);
  const present = value !== undefined;
  const label = source.title ?? name;
  const id = `mcp-arg-${path.map(String).join("-")}`;
  const error = issues[pointer(path)];

  if (!required && !present) {
    return (
      <div className="mcp-schema-field mcp-schema-field-absent">
        <div>
          <strong>{label}</strong>
          {source.description ? <p>{source.description}</p> : null}
        </div>
        <button type="button" onClick={() => onChange(path, initialValue(source))}>
          {t("mcp.inspector.addField")}
        </button>
      </div>
    );
  }

  let control;
  if (schema.enum) {
    control = (
      <select
        id={id}
        value={present ? JSON.stringify(value) : ""}
        onChange={(event) => {
          if (event.target.value === "") onChange(path);
          else onChange(path, JSON.parse(event.target.value) as JsonValue);
        }}
        aria-invalid={!!error}
      >
        {!present ? <option value="">{t("mcp.inspector.chooseValue")}</option> : null}
        {schema.enum.map((option) => (
          <option key={JSON.stringify(option)} value={JSON.stringify(option)}>{String(option)}</option>
        ))}
      </select>
    );
  } else if (schema.type === "boolean") {
    control = (
      <select
        id={id}
        value={present ? String(value) : ""}
        onChange={(event) => {
          if (event.target.value === "") onChange(path);
          else onChange(path, event.target.value === "true");
        }}
        aria-invalid={!!error}
      >
        {!present ? <option value="">{t("mcp.inspector.chooseValue")}</option> : null}
        <option value="true">true</option>
        <option value="false">false</option>
      </select>
    );
  } else if (schema.type === "number" || schema.type === "integer") {
    control = (
      <NumberField
        id={id}
        value={typeof value === "number" ? value : undefined}
        schema={schema}
        invalid={!!error}
        onChange={(number) => onChange(path, number)}
        onRemove={() => onChange(path)}
      />
    );
  } else if (schema.type === "string") {
    control = (
      <input
        id={id}
        type="text"
        value={typeof value === "string" ? value : ""}
        minLength={schema.minLength}
        maxLength={schema.maxLength}
        onChange={(event) => onChange(path, event.target.value)}
        aria-invalid={!!error}
      />
    );
  } else if (schema.type === "array") {
    const items = Array.isArray(value) ? value : [];
    control = (
      <div className="mcp-schema-array">
        {items.map((_, index) => (
          <div className="mcp-schema-array-item" key={index}>
            <SchemaField
              name={`${name}[${index + 1}]`}
              source={schema.items!}
              path={[...path, index]}
              root={root}
              required
              onChange={onChange}
              issues={issues}
              t={t}
            />
            <button type="button" onClick={() => onChange([...path, index])}>
              {t("mcp.inspector.removeItem")}
            </button>
          </div>
        ))}
        <button
          type="button"
          disabled={schema.maxItems !== undefined && items.length >= schema.maxItems}
          onClick={() => onChange(path, [...items, initialValue(schema.items!)])}
        >
          {t("mcp.inspector.addItem")}
        </button>
      </div>
    );
  } else if (schema.type === "object") {
    control = (
      <div className="mcp-schema-nested">
        {Object.entries(schema.properties ?? {}).map(([childName, childSchema]) => (
          <SchemaField
            key={childName}
            name={childName}
            source={childSchema}
            path={[...path, childName]}
            root={root}
            required={schema.required?.includes(childName) ?? false}
            onChange={onChange}
            issues={issues}
            t={t}
          />
        ))}
      </div>
    );
  }

  return (
    <div className="mcp-schema-field">
      <div className="mcp-schema-field-heading">
        {schema.type === "array" || schema.type === "object" ? <strong>{label}</strong> : <label htmlFor={id}>{label}</label>}
        {required ? <span className="mcp-schema-required">{t("mcp.inspector.required")}</span> : (
          <button type="button" onClick={() => onChange(path)}>{t("mcp.inspector.removeField")}</button>
        )}
      </div>
      {source.description ? <p className="mcp-schema-description">{source.description}</p> : null}
      {nullable ? (
        <label className="mcp-schema-null">
          <input
            type="checkbox"
            checked={value === null}
            onChange={(event) => onChange(path, event.target.checked ? null : initialValue(schema))}
          />
          null
        </label>
      ) : null}
      {value !== null ? control : null}
      {schemaHints(schema).length ? <small className="mcp-schema-hints">{schemaHints(schema).join(" · ")}</small> : null}
      {error?.map((message, index) => <small className="mcp-schema-error" key={index}>{message}</small>)}
    </div>
  );
}

export function McpSchemaForm({
  schema, value, onChange, issues, t,
}: {
  schema: JsonSchema;
  value: Record<string, JsonValue>;
  onChange: Change;
  issues: Record<string, string[]>;
  t: Translate;
}) {
  const properties = Object.entries(schema.properties ?? {});
  const required = properties.filter(([name]) => schema.required?.includes(name));
  const optional = properties.filter(([name]) => !schema.required?.includes(name));

  if (properties.length === 0) return <p className="mcp-schema-empty">{t("mcp.inspector.noArguments")}</p>;

  return (
    <div className="mcp-schema-form">
      {required.map(([name, field]) => (
        <SchemaField key={name} name={name} source={field} path={[name]} root={value} required onChange={onChange} issues={issues} t={t} />
      ))}
      {optional.length ? (
        <details className="mcp-schema-optional" open>
          <summary>{t("mcp.inspector.optionalFields", { count: optional.length })}</summary>
          {optional.map(([name, field]) => (
            <SchemaField key={name} name={name} source={field} path={[name]} root={value} required={false} onChange={onChange} issues={issues} t={t} />
          ))}
        </details>
      ) : null}
    </div>
  );
}
