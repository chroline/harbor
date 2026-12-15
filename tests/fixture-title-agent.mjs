import readline from "node:readline";
import { appendFileSync } from "node:fs";

const [log, behavior = "success"] = process.argv.slice(2);
let model = "unavailable";
const modelConfig = (currentValue) => ({
  configOptions: [{
    id: "model", category: "model", type: "select", currentValue,
    options: [{ value: "sonnet", name: "Sonnet" }, { value: "haiku", name: "Haiku" }],
  }],
});
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const chunk = (sessionId, text, type = "agent_message_chunk") => send({
  method: "session/update",
  params: { sessionId, update: { sessionUpdate: type, content: { type: "text", text } } },
});
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  appendFileSync(log, JSON.stringify(message) + "\n");
  const ok = (result) => send({ id: message.id, result });
  if (!message.method) return;
  if (message.method === "initialize") ok({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {} } } });
  else if (message.method === "session/new") {
    if (behavior === "followup-claude") {
      const options = message.params._meta?.claudeCode?.options;
      if (!Array.isArray(options?.tools) || options.tools.length || options.strictMcpConfig !== true) {
        send({ id: message.id, error: { code: -1, message: "Claude follow-up tools are enabled" } });
        return;
      }
      ok({ sessionId: "title-session", ...modelConfig("sonnet") });
      return;
    }
    ok({
      sessionId: "title-session",
      ...(behavior === "requires-model" ? {
        models: {
          currentModelId: model,
          availableModels: [{ modelId: "fallback" }, { modelId: "selected" }],
        },
        configOptions: [{
          id: "fixture-model", category: "model", type: "select", currentValue: model,
          options: [{ value: "unavailable" }, { value: "fallback" }, { value: "selected" }],
        }],
      } : {}),
    });
  } else if (message.method === "session/set_model") {
    model = message.params.modelId;
    ok({});
  } else if (message.method === "session/set_config_option") {
    model = message.params.value;
    if (behavior === "followup-claude") {
      ok(modelConfig(model));
      return;
    }
    ok({ configOptions: [{ id: "fixture-model", category: "model", type: "select", currentValue: model }] });
  } else if (message.method === "session/prompt") {
    if (behavior === "hang") return;
    if (behavior === "fail" || (behavior === "requires-model" && model === "unavailable")) {
      send({ id: message.id, error: { code: -1, message: "No model access" } });
      return;
    }
    if (behavior.startsWith("followup")) {
      if (behavior === "followup-claude") {
        if (model !== "haiku") {
          send({ id: message.id, error: { code: -1, message: "The saved default model was not used" } });
          return;
        }
      } else {
        const config = JSON.parse(process.env.CODEX_CONFIG);
        if (process.env.INITIAL_AGENT_MODE !== "read-only" ||
            config.features.shell_tool !== false ||
            config.features.apps !== false ||
            config.web_search !== "disabled" ||
            Object.values(config.mcp_servers).some((server) => server.enabled !== false)) {
          send({ id: message.id, error: { code: -1, message: "Follow-up tools are enabled" } });
          return;
        }
      }
      if (behavior === "followup-tool") {
        send({ id: "write", method: "fs/write_text_file", params: { path: "bad", content: "bad" } });
      }
      if (behavior.startsWith("followup-subagent_")) {
        send({
          method: "session/update",
          params: {
            sessionId: "title-session",
            update: {
              sessionUpdate: behavior.slice("followup-".length),
              subagentSessionId: "child",
              state: "working",
            },
          },
        });
      }
      chunk("title-session", behavior === "followup-none" ? "<none>" : "Can you add a regression test?");
      ok({ stopReason: "end_turn" });
      return;
    }
    // A background prompt must never service filesystem or terminal requests.
    send({ id: "write", method: "fs/write_text_file", params: { path: "/tmp/harbor-title-must-not-write", content: "bad" } });
    chunk("title-session", "pi v1.2.0\n---\n\n## Skills\n- startup-only\n");
    chunk("another-session", "Wrong title");
    chunk("title-session", "Private reasoning", "agent_thought_chunk");
    chunk("title-session", behavior === "verbose" ? "Here is a title:\nGenerate tab titles" : "\"Generate ");
    if (behavior !== "verbose") chunk("title-session", "tab titles\"");
    ok({ stopReason: "end_turn" });
  } else if (message.method === "session/close") ok({});
});
