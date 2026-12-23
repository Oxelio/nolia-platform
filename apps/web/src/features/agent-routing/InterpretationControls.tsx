import { useState } from "react";
import { useTranslation } from "react-i18next";

import { buttonStyle } from "./AdvicePanel";
import { controlStyle } from "./TaskDetails";

interface Props {
  available: boolean;
  pending: boolean;
  changed: () => void;
  cancel: () => void;
  request: (selectedText: string) => void;
}

export function InterpretationControls({
  available,
  pending,
  changed,
  cancel,
  request,
}: Readonly<Props>) {
  const { t } = useTranslation();
  const [brief, setBrief] = useState("");
  return (
    <fieldset className="space-y-2">
      <legend>{t("router.interpretation")}</legend>
      <label htmlFor="routing-brief">{t("router.brief")}</label>
      <textarea
        id="routing-brief"
        className={controlStyle}
        autoComplete="off"
        spellCheck={false}
        value={brief}
        onChange={(event) => {
          changed();
          setBrief(event.target.value);
        }}
      />
      <button
        type="button"
        className={buttonStyle}
        onClick={() => request(brief)}
        disabled={!available || !brief.trim()}
      >
        {t("router.interpret")}
      </button>
      {pending && (
        <button type="button" className={buttonStyle} onClick={cancel}>
          {t("router.cancelInterpretation")}
        </button>
      )}
    </fieldset>
  );
}
