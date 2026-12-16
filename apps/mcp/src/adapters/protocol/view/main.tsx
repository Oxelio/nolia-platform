import { App, PostMessageTransport } from "@modelcontextprotocol/ext-apps";
import { createRoot } from "react-dom/client";

import { AccountAndNotifications } from "./account-and-notifications.js";
import { bindViewBridge } from "./host-bridge.js";

const element = document.getElementById("root");
if (element && window.parent !== window) {
  const app = new App({ name: "Architecture Web", version: "1.0.0" });
  const bridge = bindViewBridge(app, () =>
    app.connect(new PostMessageTransport(window.parent, window.parent)),
  );
  createRoot(element).render(<AccountAndNotifications bridge={bridge} />);
}
