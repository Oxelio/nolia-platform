import type { App } from "@modelcontextprotocol/ext-apps";
import type { CallToolResult } from "@modelcontextprotocol/server";

interface ViewEvents {
  onLocale(locale?: string): void;
  onResult(result: CallToolResult): void;
  onTeardown(): void;
}

export interface ViewBridge {
  open(events: ViewEvents): {
    connected: Promise<void>;
    unsubscribe: () => void;
  };
  callServerTool: App["callServerTool"];
}

export function bindViewBridge(
  app: App,
  connect: () => Promise<void>,
): ViewBridge {
  return {
    open({ onLocale, onResult, onTeardown }) {
      app.ontoolresult = onResult;
      app.onhostcontextchanged = ({ locale }) => {
        if (locale !== undefined) {
          onLocale(locale);
        }
      };
      app.onteardown = () => {
        onTeardown();
        return {};
      };
      return {
        connected: connect().then(() => onLocale(app.getHostContext()?.locale)),
        unsubscribe: () => {
          app.ontoolresult = undefined;
          app.onhostcontextchanged = undefined;
          app.onteardown = undefined;
        },
      };
    },
    callServerTool: (params, options) => app.callServerTool(params, options),
  };
}
