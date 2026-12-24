import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { buttonStyle } from "./AdvicePanel";
import type { ManagedInterpreter } from "./managed-interpreter";
import { controlStyle } from "./TaskDetails";
interface Props {
  port: ManagedInterpreter;
  available: boolean;
  pending: boolean;
  changed: () => void;
  cancel: () => void;
  request: (text: string) => void;
}
export function ManagedControls({
  port,
  available,
  pending,
  changed,
  cancel,
  request,
}: Readonly<Props>) {
  const { t } = useTranslation();
  const [text, setText] = useState(""),
    [receipt, setReceipt] = useState(""),
    [status, setStatus] = useState("");
  const [display, setDisplay] = useState(port.preview);
  const preview = display === port.preview ? display : null;
  useEffect(() => {
    if (!preview) {
      return;
    }
    const timer = setTimeout(
      () => {
        if (port.preview === preview) {
          port.invalidate();
          setDisplay(null);
          setStatus("managedExpired");
        }
      },
      Math.max(0, preview.until - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [port, preview]);
  function edit(update: () => void) {
    changed();
    setDisplay(null);
    setStatus("");
    update();
  }
  async function prepare() {
    setStatus("");
    const ok = await port.prepare(text, receipt);
    setDisplay(port.preview);
    if (!ok) {
      setStatus("managedDenied");
    }
  }
  return (
    <fieldset className="space-y-3 rounded-xl border border-slate-700 p-4">
      <legend>{t("router.managedTitle")}</legend>
      <p>{t("router.managedHelp")}</p>
      <label htmlFor="routing-brief">{t("router.brief")}</label>
      <textarea
        id="routing-brief"
        className={controlStyle}
        autoComplete="off"
        spellCheck={false}
        value={text}
        onChange={(e) => edit(() => setText(e.target.value))}
      />
      <label htmlFor="routing-proof">{t("router.managedProof")}</label>
      <textarea
        id="routing-proof"
        className={controlStyle}
        autoComplete="off"
        spellCheck={false}
        value={receipt}
        onChange={(e) => edit(() => setReceipt(e.target.value))}
      />
      <button
        type="button"
        className={buttonStyle}
        disabled={!available || !text || !receipt}
        onClick={() => {
          void prepare();
        }}
      >
        {t("router.managedPreview")}
      </button>
      {preview && (
        <div className="space-y-3">
          <p>{t("router.managedPurpose")}</p>
          <p>
            {t("router.managedFirst")}{" "}
            <strong>
              {port.config.installation}: {port.config.origin}
            </strong>
          </p>
          <pre className="overflow-auto whitespace-pre-wrap break-all">
            {preview.browser}
          </pre>
          <p>
            {t("router.managedSecond")}{" "}
            <strong>
              {port.config.installation}: Ollama / {port.config.model}
            </strong>
          </p>
          <pre className="overflow-auto whitespace-pre-wrap break-all">
            {preview.provider}
          </pre>
          <button
            type="button"
            className={buttonStyle}
            onClick={() => {
              if (port.preview !== preview) {
                return;
              }
              request(text);
              setDisplay(null);
            }}
          >
            {t("router.managedConfirm")}
          </button>
          <button
            type="button"
            className={buttonStyle}
            onClick={() => edit(() => setStatus("managedRefused"))}
          >
            {t("router.managedRefuse")}
          </button>
        </div>
      )}
      {pending && (
        <button type="button" className={buttonStyle} onClick={cancel}>
          {t("router.cancelInterpretation")}
        </button>
      )}
      {status && <output>{t("router." + status)}</output>}
    </fieldset>
  );
}
