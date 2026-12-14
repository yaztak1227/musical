import { useEffect, useMemo, useRef, useState } from "react";
import Ajv2020 from "ajv/dist/2020.js";
import type { ErrorObject } from "ajv";
import { getInitialLocale, getLocaleLabel, locales, translate, translationKeys, type TranslationKey } from "../i18n";
import { McpSchemaForm } from "./McpSchemaForm";
import { canRenderSchema, parseArguments, updatePath, type FieldPath, type JsonSchema, type JsonValue } from "./mcpSchema";

type McpTool = {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: JsonSchema;
  _meta?: Record<string, unknown>;
};

type McpReply = {
  error?: { message?: string };
  result?: Record<string, unknown>;
};

const endpoint = new URL("/mcp", window.location.href).toString();
const emptySchema: JsonSchema = { type: "object", properties: {}, additionalProperties: false };
const schemaValidator = new Ajv2020({ allErrors: true, strict: false, validateFormats: false });

function issuePath(issue: ErrorObject) {
  const property = issue.keyword === "required" ? issue.params.missingProperty :
    issue.keyword === "additionalProperties" ? issue.params.additionalProperty : null;
  return property ? `${issue.instancePath}/${String(property).replace(/~/g, "~0").replace(/\//g, "~1")}` : issue.instancePath;
}

function issueMessage(issue: ErrorObject, t: (key: TranslationKey) => string) {
  if (issue.keyword === "required") return t("mcp.inspector.required");
  if (issue.keyword === "enum") return `${t("mcp.inspector.invalidValue")}: ${issue.params.allowedValues.join(", ")}`;
  if ("limit" in issue.params) return `${issue.keyword}: ${issue.params.limit}`;
  return `${t("mcp.inspector.invalidValue")} (${issue.keyword})`;
}

async function postMcp(method: string, params: Record<string, unknown>, sessionId?: string) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method, params }),
  });
  const reply = (await response.json()) as McpReply;
  if (!response.ok || reply.error) {
    throw new Error(reply.error?.message ?? `HTTP ${response.status}`);
  }
  return { reply, sessionId: response.headers.get("Mcp-Session-Id") };
}

async function closeSession(sessionId: string) {
  try {
    await fetch(endpoint, { method: "DELETE", headers: { "Mcp-Session-Id": sessionId }, keepalive: true });
  } catch {
    // The app may have exited while the page is closing.
  }
}

export function McpInspector() {
  const [locale, setLocale] = useState(getInitialLocale);
  const t = (key: TranslationKey, values?: Record<string, string | number>) =>
    translate(locale, key, values);
  const sessionRef = useRef<string | null>(null);
  const [tools, setTools] = useState<McpTool[]>([]);
  const [selectedName, setSelectedName] = useState<string | null>(() =>
    new URLSearchParams(window.location.search).get("tool"),
  );
  const [query, setQuery] = useState("");
  const [argumentsText, setArgumentsText] = useState("{}");
  const [inputMode, setInputMode] = useState<"form" | "json">("form");
  const [showValidation, setShowValidation] = useState(false);
  const [resultText, setResultText] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const [runError, setRunError] = useState("");
  const [isConnecting, setIsConnecting] = useState(true);
  const [isRunning, setIsRunning] = useState(false);
  const [promptCopyStatus, setPromptCopyStatus] = useState<"copied" | "error" | null>(null);

  function descriptionFor(tool: McpTool) {
    const key = `mcp.inspector.tool.${tool.name}` as TranslationKey;
    return translationKeys.includes(key) ? t(key) : (tool.description ?? "");
  }

  function navigateToTool(name: string | null) {
    const url = new URL(window.location.href);
    if (name) url.searchParams.set("tool", name);
    else url.searchParams.delete("tool");
    window.history.pushState(null, "", url);
    setSelectedName(name);
    setArgumentsText("{}");
    setInputMode("form");
    setShowValidation(false);
    setResultText("");
    setRunError("");
  }

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(t("mcp.connectionPrompt", { url: endpoint }));
      setPromptCopyStatus("copied");
    } catch {
      setPromptCopyStatus("error");
    }
  }

  useEffect(() => {
    document.title = t("mcp.inspector.title");
    document.documentElement.lang = locale;
  }, [locale]);

  useEffect(() => {
    let disposed = false;
    let ownedSession: string | null = null;
    let sessionClosed = false;

    function disposeSession() {
      if (ownedSession && !sessionClosed) {
        sessionClosed = true;
        void closeSession(ownedSession);
      }
    }

    async function connect() {
      try {
        const initialized = await postMcp("initialize", {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "musical-browser-inspector", version: "1.0" },
        });
        ownedSession = initialized.sessionId;
        if (!ownedSession) throw new Error("Mcp-Session-Id was not returned");
        if (disposed) return;
        sessionRef.current = ownedSession;

        const listed = await postMcp("tools/list", {}, ownedSession);
        if (disposed) return;
        const available = listed.reply.result?.tools;
        if (!Array.isArray(available)) throw new Error("tools/list returned no tool list");
        setTools(available as McpTool[]);
        setSelectedName((current) =>
          available.some((tool: McpTool) => tool.name === current) ? current : null,
        );
      } catch (error) {
        if (!disposed) setConnectionError(error instanceof Error ? error.message : String(error));
      } finally {
        if (!disposed) setIsConnecting(false);
        if (disposed) disposeSession();
      }
    }

    window.addEventListener("pagehide", disposeSession);
    const syncLocation = () => {
      setSelectedName(new URLSearchParams(window.location.search).get("tool"));
      setArgumentsText("{}");
      setInputMode("form");
      setShowValidation(false);
      setResultText("");
      setRunError("");
    };
    window.addEventListener("popstate", syncLocation);
    void connect();
    return () => {
      disposed = true;
      window.removeEventListener("pagehide", disposeSession);
      window.removeEventListener("popstate", syncLocation);
      if (sessionRef.current === ownedSession) sessionRef.current = null;
      disposeSession();
    };
  }, []);

  const filteredTools = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) return tools;
    return tools.filter((tool) =>
      `${tool.name} ${tool.title ?? ""} ${descriptionFor(tool)}`.toLocaleLowerCase().includes(needle),
    );
  }, [tools, query, locale]);
  const selectedTool = tools.find((tool) => tool.name === selectedName);
  const inputSchema = selectedTool?.inputSchema ?? emptySchema;
  const formSupported = canRenderSchema(inputSchema);
  const parsedArguments = useMemo(() => parseArguments(argumentsText), [argumentsText]);
  const validator = useMemo(() => {
    if (!selectedTool) return null;
    try {
      return schemaValidator.compile(inputSchema);
    } catch {
      return null;
    }
  }, [selectedTool]);
  if (validator && parsedArguments) validator(parsedArguments);
  const validationIssues = parsedArguments ? (validator?.errors ?? []) : [];
  const fieldIssues: Record<string, string[]> = {};
  if (showValidation) {
    for (const issue of validationIssues) {
      const path = issuePath(issue);
      (fieldIssues[path] ??= []).push(issueMessage(issue, t));
    }
  }
  const activeMode = formSupported && parsedArguments && inputMode === "form" ? "form" : "json";

  function changeField(path: FieldPath, value?: JsonValue) {
    if (!parsedArguments) return;
    setArgumentsText(JSON.stringify(updatePath(parsedArguments, path, value), null, 2));
    setRunError("");
  }

  function selectTool(tool: McpTool) {
    if (isRunning) return;
    navigateToTool(tool.name);
  }

  async function runTool() {
    if (!selectedTool || !sessionRef.current || isRunning) return;
    setShowValidation(true);
    const args = parseArguments(argumentsText);
    if (!args) {
      setRunError(t("mcp.inspector.invalidJson"));
      return;
    }
    if (validator && !validator(args)) {
      setRunError(t("mcp.inspector.validationFailed"));
      return;
    }

    const risk = selectedTool._meta?.["musical/risk"];
    if (risk !== "read" && !window.confirm(t("mcp.inspector.confirmRun", { name: selectedTool.name }))) {
      return;
    }

    setIsRunning(true);
    setRunError("");
    setResultText("");
    try {
      const response = await postMcp(
        "tools/call",
        { name: selectedTool.name, arguments: args },
        sessionRef.current,
      );
      setResultText(JSON.stringify(response.reply.result, null, 2));
    } catch (error) {
      setRunError(error instanceof Error ? error.message : String(error));
    } finally {
      setIsRunning(false);
    }
  }

  return (
    <main className="mcp-inspector">
      <header className="mcp-inspector-header">
        <div className="mcp-inspector-header-main">
          <p className="mcp-inspector-eyebrow">Musical</p>
          <h1>
            <a
              href="/mcp"
              onClick={(event) => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                navigateToTool(null);
              }}
            >
              {t("mcp.inspector.title")}
            </a>
          </h1>
          <p>{t("mcp.inspector.description")}</p>
        </div>
        <div className="mcp-inspector-header-controls">
          <label>
            <span>{t("language.label")}</span>
            <select
              value={locale}
              onChange={(event) => {
                window.localStorage.setItem("musical.locale", event.target.value);
                setLocale(event.target.value);
              }}
            >
              {locales.map((option) => <option key={option} value={option}>{getLocaleLabel(option)}</option>)}
            </select>
          </label>
          <code className="mcp-inspector-endpoint">{endpoint}</code>
        </div>
      </header>

      {connectionError ? (
        <div className="mcp-inspector-error" role="alert">
          {t("mcp.inspector.connectionError", { message: connectionError })}
        </div>
      ) : null}

      <div className="mcp-inspector-layout">
        <aside className="mcp-inspector-list" aria-label={t("mcp.inspector.tools")}>
          <div className="mcp-inspector-list-header">
            <h2>{t("mcp.inspector.tools")}</h2>
            <span>{isConnecting ? "…" : tools.length}</span>
          </div>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("mcp.inspector.search")}
            aria-label={t("mcp.inspector.search")}
          />
          <div className="mcp-inspector-tools">
            {isConnecting ? <p className="mcp-inspector-muted">{t("mcp.inspector.connecting")}</p> : null}
            {!isConnecting && filteredTools.length === 0 ? (
              <p className="mcp-inspector-muted">{t("mcp.inspector.noTools")}</p>
            ) : null}
            {filteredTools.map((tool) => (
              <button
                className={`mcp-inspector-tool${tool.name === selectedName ? " is-selected" : ""}`}
                type="button"
                key={tool.name}
                onClick={() => selectTool(tool)}
                disabled={isRunning}
                aria-pressed={tool.name === selectedName}
              >
                <strong>{tool.name}</strong>
                <span>{descriptionFor(tool)}</span>
              </button>
            ))}
          </div>
        </aside>

        <section className="mcp-inspector-detail" aria-label={t("mcp.inspector.details")}>
          {selectedTool ? (
            <>
              <div className="mcp-inspector-detail-heading">
                <div>
                  <p className="mcp-inspector-eyebrow">{t("mcp.inspector.details")}</p>
                  <h2>{selectedTool.name}</h2>
                </div>
                <span className="mcp-inspector-risk">
                  {t(`mcp.inspector.risk.${String(selectedTool._meta?.["musical/risk"] ?? "read")}` as TranslationKey)}
                </span>
              </div>
              <p className="mcp-inspector-tool-description">{descriptionFor(selectedTool)}</p>
              <details className="mcp-inspector-schema">
                <summary>{t("mcp.inspector.inputSchema")}</summary>
                <pre>{JSON.stringify(selectedTool.inputSchema ?? {}, null, 2)}</pre>
              </details>
              <div className="mcp-inspector-editor-heading">
                <h3>{t("mcp.inspector.parameters")}</h3>
                <div className="mcp-inspector-editor-tabs" role="tablist" aria-label={t("mcp.inspector.arguments")}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeMode === "form"}
                    disabled={!formSupported || !parsedArguments}
                    onClick={() => setInputMode("form")}
                  >
                    {t("mcp.inspector.formMode")}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeMode === "json"}
                    onClick={() => setInputMode("json")}
                  >
                    JSON
                  </button>
                </div>
              </div>
              <div className="mcp-inspector-editor" role="tabpanel">
                {activeMode === "form" ? (
                  <McpSchemaForm schema={inputSchema} value={parsedArguments!} onChange={changeField} issues={fieldIssues} t={t} />
                ) : (
                  <>
                    {!formSupported ? <p className="mcp-inspector-muted">{t("mcp.inspector.rawOnly")}</p> : null}
                    <label className="mcp-inspector-field-label" htmlFor="mcp-tool-arguments">
                      {t("mcp.inspector.arguments")}
                    </label>
                    <textarea
                      id="mcp-tool-arguments"
                      value={argumentsText}
                      onChange={(event) => { setArgumentsText(event.target.value); setRunError(""); }}
                      spellCheck={false}
                      aria-invalid={showValidation && !parsedArguments}
                    />
                  </>
                )}
                {showValidation && Object.keys(fieldIssues).length ? (
                  <ul className="mcp-schema-errors">
                    {Object.entries(fieldIssues).flatMap(([path, messages]) => messages.map((message, index) => (
                      <li key={`${path}-${index}`}>{path || t("mcp.inspector.arguments")}: {message}</li>
                    )))}
                  </ul>
                ) : null}
              </div>
              <button className="mcp-inspector-run" type="button" disabled={isRunning} onClick={() => void runTool()}>
                {isRunning ? t("mcp.inspector.running") : t("mcp.inspector.run")}
              </button>
              {runError ? <p className="mcp-inspector-error" role="alert">{runError}</p> : null}
              <h3>{t("mcp.inspector.result")}</h3>
              <pre className="mcp-inspector-result" aria-live="polite">
                {resultText || t("mcp.inspector.noResult")}
              </pre>
            </>
          ) : (
            <div className="mcp-inspector-overview">
              <h2>{t("mcp.inspector.title")}</h2>
              <p>{t("mcp.inspector.selectTool")}</p>
              <label className="mcp-inspector-field-label" htmlFor="mcp-connection-prompt">
                {t("mcp.promptPreview")}
              </label>
              <textarea
                id="mcp-connection-prompt"
                className="mcp-inspector-prompt"
                readOnly
                value={t("mcp.connectionPrompt", { url: endpoint })}
              />
              <button className="mcp-inspector-run" type="button" onClick={() => void copyPrompt()}>
                {t("mcp.copyPrompt")}
              </button>
              {promptCopyStatus ? (
                <p role="status">{t(promptCopyStatus === "copied" ? "mcp.promptCopied" : "mcp.promptCopyError")}</p>
              ) : null}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
