import {
  type AccountSummary,
  accountSummary,
  type Preference,
  type PreferenceSnapshot,
  preferenceSnapshot,
  preferenceState,
} from "@architecture/mcp-execution-contract";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type { ViewBridge } from "./host-bridge.js";
import { messages, viewLanguage } from "./messages.js";
import { approvedContent, knownRefusal } from "./view-result.js";

type Notice =
  ReturnType<typeof knownRefusal> | "unavailable" | "refreshed" | "saved";
type Operation = "account" | "preferences" | "write";
export function AccountAndNotifications({
  bridge,
}: {
  readonly bridge: ViewBridge;
}) {
  const [account, setAccount] = useState<AccountSummary>();
  const [preferences, setPreferences] = useState<PreferenceSnapshot>();
  const [notice, setNotice] = useState<Notice>();
  const [language, setLanguage] = useState(viewLanguage);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uncertainWrite, setUncertainWrite] = useState(false);
  const session = useRef<AbortController | undefined>(undefined);
  const acceptsInitialResult = useRef(true);
  const pending = useRef<Operation | undefined>(undefined);
  const accountHeading = useRef<HTMLHeadingElement>(null);
  const readPreferencesButton = useRef<HTMLButtonElement>(null);
  const focusAfterRemoval = useRef<{
    source: HTMLButtonElement;
    target: HTMLElement;
  } | null>(null);
  const t = messages[language];

  useLayoutEffect(() => {
    const recovery = focusAfterRemoval.current;
    focusAfterRemoval.current = null;
    if (recovery) {
      const { source, target } = recovery;
      const owner = source.ownerDocument;
      // Honor focus that moved within the view or back to the host.
      if (
        !source.isConnected &&
        owner.activeElement === owner.body &&
        owner.hasFocus()
      ) {
        target.focus();
      }
    }
  });

  useEffect(() => {
    const lifetime = new AbortController();
    session.current = lifetime;
    const { connected, unsubscribe } = bridge.open({
      onLocale(locale) {
        if (lifetime.signal.aborted) {
          return;
        }
        const next = viewLanguage(locale);
        document.documentElement.lang = next;
        setLanguage(next);
      },
      onResult(result) {
        if (lifetime.signal.aborted || !acceptsInitialResult.current) {
          return;
        }
        acceptsInitialResult.current = false;
        const content = approvedContent(result);
        const snapshot = preferenceSnapshot.safeParse(content);
        const summary = accountSummary.safeParse(content);
        if (snapshot.success) {
          setPreferences(snapshot.data);
        } else if (summary.success) {
          setAccount(summary.data);
        } else {
          setNotice("unavailable");
        }
      },
      onTeardown() {
        lifetime.abort();
        setReady(false);
        setBusy(false);
        setAccount(undefined);
        setPreferences(undefined);
        if (pending.current === "write") {
          setUncertainWrite(true);
        }
        setNotice("unavailable");
      },
    });
    void connected.then(
      () => {
        if (lifetime.signal.aborted) {
          return;
        }
        setReady(true);
      },
      () => {
        if (!lifetime.signal.aborted) {
          setNotice("unavailable");
        }
      },
    );
    return () => {
      lifetime.abort();
      unsubscribe();
    };
  }, [bridge]);

  const recoverFocusOnRemoval = useCallback(
    (source: HTMLButtonElement, target: HTMLElement | null) => {
      if (target && source.ownerDocument.activeElement === source) {
        focusAfterRemoval.current = { source, target };
      }
    },
    [],
  );
  const trackPreferenceButton = useCallback(
    (button: HTMLButtonElement | null) => {
      if (!button) {
        return undefined;
      }
      // Ref cleanup sees the focused button before its DOM node is removed.
      return () => {
        recoverFocusOnRemoval(button, readPreferencesButton.current);
      };
    },
    [recoverFocusOnRemoval],
  );

  async function run(
    operation: Operation,
    perform: (signal: AbortSignal) => Promise<void>,
  ) {
    const signal = session.current?.signal;
    if (!ready || busy || !signal || signal.aborted || pending.current) {
      return;
    }
    acceptsInitialResult.current = false;
    pending.current = operation;
    setBusy(true);
    try {
      await perform(signal);
    } catch (error) {
      if (signal.aborted) {
        return;
      }
      const refusal = knownRefusal(error);
      if (operation === "write" && !refusal) {
        setUncertainWrite(true);
      }
      if (operation !== "account") {
        setPreferences(undefined);
      }
      setNotice(refusal ?? "unavailable");
    } finally {
      pending.current = undefined;
      if (!signal.aborted) {
        setBusy(false);
      }
    }
  }

  function readAccount(source: HTMLButtonElement) {
    return run("account", async (signal) => {
      const result = await bridge.callServerTool(
        { name: "get_my_account", arguments: {} },
        { signal },
      );
      if (signal.aborted) {
        return;
      }
      const summary = accountSummary.parse(approvedContent(result));
      recoverFocusOnRemoval(source, accountHeading.current);
      setAccount(summary);
      setNotice(undefined);
    });
  }

  function readPreferences() {
    return run("preferences", async (signal) => {
      const result = await bridge.callServerTool(
        { name: "get_notification_preferences", arguments: {} },
        { signal },
      );
      if (signal.aborted) {
        return;
      }
      setPreferences(preferenceSnapshot.parse(approvedContent(result)));
      setUncertainWrite(false);
      setNotice("refreshed");
    });
  }

  function changePreference(desired: Preference) {
    if (!preferences?.canChange) {
      return;
    }
    return run("write", async (signal) => {
      const result = await bridge.callServerTool(
        { name: "set_notification_preference", arguments: desired },
        { signal },
      );
      if (signal.aborted) {
        return;
      }
      const saved = preferenceState.parse(approvedContent(result));
      if (
        saved.channel !== desired.channel ||
        saved.enabled !== desired.enabled
      ) {
        throw new Error("Unexpected preference result");
      }
      setPreferences({
        ...preferences,
        preferences: preferences.preferences.map((item) =>
          item.channel === saved.channel ? saved : item,
        ),
      });
      setNotice("saved");
    });
  }

  const idleFeedback = ready ? "" : t.connecting;
  const feedback = notice ? t[notice] : idleFeedback;
  return (
    <main>
      <h1>{t.title}</h1>
      <section aria-labelledby="account-heading">
        <h2 id="account-heading" ref={accountHeading} tabIndex={-1}>
          {t.account}
        </h2>
        {account ? (
          <dl>
            <dt>{t.identifier}</dt>
            <dd>
              <bdi>{account.identifier}</bdi>
            </dd>
            {account.emailVerified !== undefined && (
              <>
                <dt>{t.verification}</dt>
                <dd>{account.emailVerified ? t.verified : t.unverified}</dd>
              </>
            )}
            <dt>{t.creationDate}</dt>
            <dd>
              <time dateTime={account.creationDate}>
                {account.creationDate}
              </time>
            </dd>
          </dl>
        ) : (
          <button
            type="button"
            disabled={!ready}
            aria-disabled={busy || undefined}
            onClick={(event) => void readAccount(event.currentTarget)}
          >
            {t.loadAccount}
          </button>
        )}
      </section>
      <section aria-labelledby="preferences-heading">
        <h2 id="preferences-heading">{t.preferences}</h2>
        <p>{t.delivery}</p>
        {preferences && (
          <>
            {!preferences.canChange && <p>{t.readonly}</p>}
            <ul>
              {preferences.preferences.map(({ channel, enabled }) => (
                <li key={channel}>
                  {t[channel]} — {enabled ? t.enabled : t.disabled}
                  {preferences.canChange && (
                    <button
                      type="button"
                      ref={trackPreferenceButton}
                      disabled={!ready}
                      aria-disabled={busy || undefined}
                      onClick={() =>
                        void changePreference({
                          channel,
                          enabled: !enabled,
                        })
                      }
                    >
                      {enabled ? t.disable : t.enable} {t[channel]}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
        <button
          type="button"
          ref={readPreferencesButton}
          disabled={!ready}
          aria-disabled={busy || undefined}
          onClick={() => void readPreferences()}
        >
          {t.readPreferences}
        </button>
      </section>
      <output>{busy ? t.busy : feedback}</output>
      {uncertainWrite && <p role="alert">{t.unconfirmed}</p>}
    </main>
  );
}
