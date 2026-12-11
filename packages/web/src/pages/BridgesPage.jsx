import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { t } from "../i18n";
import {
  createBridge,
  errorMessage,
  fetchBridges,
  newPairingCode,
  revokeBridge,
} from "../lib/api";
import { formatDateTime } from "../lib/lis";
import { useToast } from "../components/Toast";

// Admin → Lab bridges. A bridge is the small service on the lab network that
// talks to analyzers. Adding one shows a pairing code once; the person
// setting up the bridge types it there.
export default function BridgesPage() {
  const notify = useToast();
  const [bridges, setBridges] = useState(null);
  const [error, setError] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  // The code just made, shown until dismissed: { name, code, expiresAt }.
  const [pairing, setPairing] = useState(null);

  const load = useCallback(
    () => fetchBridges().then(setBridges, () => setError(true)),
    [],
  );
  useEffect(() => {
    load();
  }, [load]);

  const add = async (e) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      const res = await createBridge(name.trim());
      setPairing({
        name: res.bridge.name,
        code: res.code,
        expiresAt: res.expiresAt,
      });
      setName("");
      await load();
    } catch (err) {
      notify(errorMessage(err, t("common.failed")), "error");
    } finally {
      setBusy(false);
    }
  };

  const code = async (bridge) => {
    try {
      const res = await newPairingCode(bridge._id);
      setPairing({ name: bridge.name, ...res });
      await load();
    } catch (err) {
      notify(errorMessage(err, t("common.failed")), "error");
    }
  };

  const revoke = async (bridge) => {
    if (!window.confirm(t("bridges.revokeConfirm", { name: bridge.name })))
      return;
    try {
      await revokeBridge(bridge._id);
      notify(t("bridges.revoked", { name: bridge.name }));
      await load();
    } catch (err) {
      notify(errorMessage(err, t("common.failed")), "error");
    }
  };

  return (
    <>
      <div className="page-header">
        <div>
          <h1>{t("bridges.title")}</h1>
          <p className="page-lede">{t("bridges.lede")}</p>
        </div>
        <Link to="/instruments" className="btn btn-ghost">
          {t("nav.instruments")}
        </Link>
      </div>

      {pairing && (
        <PairingCode pairing={pairing} onDone={() => setPairing(null)} />
      )}

      <form className="card card-pad inline-form" onSubmit={add}>
        <div className="field grow">
          <label htmlFor="bridge-name">{t("bridges.name")}</label>
          <input
            id="bridge-name"
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={80}
            placeholder={t("bridges.namePlaceholder")}
          />
        </div>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={busy || !name.trim()}
        >
          {t("bridges.add")}
        </button>
      </form>

      {error && <p className="banner banner-error">{t("common.failed")}</p>}
      {!bridges && !error && <p className="muted">{t("common.loading")}</p>}
      {bridges?.length === 0 && <p className="empty">{t("bridges.none")}</p>}
      {bridges?.length > 0 && (
        <section className="card table-card">
          <div className="table-scroll">
            <table className="table table-cards">
              <thead>
                <tr>
                  <th scope="col">{t("bridges.name")}</th>
                  <th scope="col">{t("bridges.state")}</th>
                  <th scope="col">{t("bridges.lastSeen")}</th>
                  <th scope="col">{t("bridges.waiting")}</th>
                  <th scope="col">{t("nav.instruments")}</th>
                  <th scope="col">
                    <span className="visually-hidden">
                      {t("common.actions")}
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {bridges.map((b) => (
                  <tr
                    key={b._id}
                    className={b.revokedAt ? "row-muted" : undefined}
                  >
                    <td data-label={t("bridges.name")}>
                      <strong>{b.name}</strong>
                      {b.hostname && (
                        <span className="muted small block mono">
                          {b.hostname}
                        </span>
                      )}
                    </td>
                    <td data-label={t("bridges.state")} className="small">
                      {bridgeState(b)}
                    </td>
                    <td
                      data-label={t("bridges.lastSeen")}
                      className="nowrap small"
                    >
                      {b.lastSeenAt ? formatDateTime(b.lastSeenAt) : "—"}
                    </td>
                    <td data-label={t("bridges.waiting")} className="small">
                      {b.status?.pending ?? "—"}
                    </td>
                    <td data-label={t("nav.instruments")} className="small">
                      {b.instruments}
                    </td>
                    <td>
                      <div className="row-actions">
                        {!b.revokedAt && (
                          <>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() => code(b)}
                            >
                              {t(
                                b.paired ? "bridges.repair" : "bridges.newCode",
                              )}
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm btn-danger-text"
                              onClick={() => revoke(b)}
                            >
                              {t("bridges.revoke")}
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}

function bridgeState(b) {
  if (b.revokedAt)
    return t("bridges.state.revoked", { when: formatDateTime(b.revokedAt) });
  if (!b.paired)
    return b.pairingExpiresAt && new Date(b.pairingExpiresAt) > new Date()
      ? t("bridges.state.waiting")
      : t("bridges.state.expired");
  const seen = b.lastSeenAt
    ? Date.now() - new Date(b.lastSeenAt).getTime()
    : Infinity;
  return seen < 2 * 60_000
    ? t("bridges.state.online")
    : t("bridges.state.offline");
}

function PairingCode({ pairing, onDone }) {
  const origin = window.location.origin;
  return (
    <section
      className="card card-pad stack pairing"
      role="status"
      aria-labelledby="pairing-title"
    >
      <h2 id="pairing-title" className="card-title">
        {t("bridges.codeTitle", { name: pairing.name })}
      </h2>
      <p className="pairing-code mono" aria-label={t("bridges.code")}>
        {pairing.code}
      </p>
      <p className="muted small">
        {t("bridges.codeHelp", { when: formatDateTime(pairing.expiresAt) })}
      </p>
      <div className="stack-sm">
        <span className="small">{t("bridges.onComputer")}</span>
        <code className="code-block">{`npm run bridge -- pair --url ${origin} --code ${pairing.code}`}</code>
        <span className="small">{t("bridges.inDocker")}</span>
        <code className="code-block">{`docker compose run --rm bridge pair --code ${pairing.code}`}</code>
      </div>
      <div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onDone}>
          {t("bridges.codeDone")}
        </button>
      </div>
    </section>
  );
}
