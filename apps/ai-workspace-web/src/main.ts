import "./style.css";

import { mountPrivatePage } from "./private-page.js";
const host = document.querySelector<HTMLElement>("#workspace");
if (host) {
  mountPrivatePage(host, {
    read: () => ({ revision: "empty-1", profiles: [], evidence: [] }),
  });
}
